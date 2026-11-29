import type { GexStrike, GexSummary, Instrument } from '../types/market';

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function blackScholesGamma(spot: number, strike: number, tYears: number, iv: number): number {
  if (spot <= 0 || strike <= 0 || tYears <= 0 || iv <= 0) return 0;
  const sqrtT = Math.sqrt(tYears);
  const d1 = (Math.log(spot / strike) + 0.5 * iv * iv * tYears) / (iv * sqrtT);
  return normPdf(d1) / (spot * iv * sqrtT);
}

function buildGexSummary(
  symbol: string,
  source: GexSummary['source'],
  spotPrice: number,
  strikes: GexStrike[]
): GexSummary {
  const sorted = [...strikes].sort((a, b) => a.strike - b.strike);
  let totalNetGex = 0;
  let callWall = spotPrice;
  let putWall = spotPrice;
  let maxCallGex = -Infinity;
  let maxPutAbsGex = -Infinity;

  for (const s of sorted) {
    totalNetGex += s.netGex;
    if (s.callGex > maxCallGex) {
      maxCallGex = s.callGex;
      callWall = s.strike;
    }
    if (Math.abs(s.putGex) > maxPutAbsGex) {
      maxPutAbsGex = Math.abs(s.putGex);
      putWall = s.strike;
    }
  }

  // Zero Gamma Flip: strike closest to spot where netGex crosses 0
  let zeroGamma = spotPrice;
  let bestDist = Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if ((prev.netGex <= 0 && curr.netGex >= 0) || (prev.netGex >= 0 && curr.netGex <= 0)) {
      const mid = (prev.strike + curr.strike) / 2;
      const dist = Math.abs(mid - spotPrice);
      if (dist < bestDist) {
        bestDist = dist;
        zeroGamma = mid;
      }
    }
  }

  return {
    symbol,
    source,
    spotPrice,
    totalNetGex,
    zeroGamma,
    callWall,
    putWall,
    regime: totalNetGex >= 0 ? 'POSITIVE_GAMMA' : 'NEGATIVE_GAMMA',
    strikes: sorted,
    lastUpdate: Date.now(),
  };
}

export async function fetchGexForInstrument(
  instrument: Instrument,
  spotPrice: number
): Promise<GexSummary> {
  const optSym = instrument.optionsSymbol;
  const optSrc = instrument.optionsSource;

  // Determine scale factor if futures (e.g., ES=F ~ 10x SPY, NQ=F ~ 41x QQQ, GC=F ~ 10.8x GLD)
  let scale = 1;
  if (instrument.symbol === 'ES=F') scale = spotPrice / 600;
  else if (instrument.symbol === 'NQ=F') scale = spotPrice / 510;
  else if (instrument.symbol === 'GC=F' || instrument.symbol === 'PAXGUSDT') scale = spotPrice / 245;

  if (optSrc === 'nasdaq' && optSym) {
    try {
      const res = await fetch(`/api/nasdaq/options?symbol=${encodeURIComponent(optSym)}&assetclass=etf`);
      if (res.ok) {
        const json = await res.json();
        const rows: any[] = json?.data?.table?.rows ?? [];
        if (rows.length > 0) {
          const etfSpot = spotPrice / scale;
          const strikeMap = new Map<number, { callOi: number; putOi: number }>();

          for (const r of rows) {
            const rawStrike = parseFloat(String(r.strike ?? '').replace(/,/g, ''));
            if (!Number.isFinite(rawStrike)) continue;
            const cOi = parseInt(String(r.c_Openinterest ?? '0').replace(/,/g, ''), 10) || 0;
            const pOi = parseInt(String(r.p_Openinterest ?? '0').replace(/,/g, ''), 10) || 0;
            const prev = strikeMap.get(rawStrike) ?? { callOi: 0, putOi: 0 };
            strikeMap.set(rawStrike, {
              callOi: prev.callOi + cOi,
              putOi: prev.putOi + pOi,
            });
          }

          const strikes: GexStrike[] = [];
          const tYears = 14 / 365;
          const iv = 0.16;

          for (const [rawK, oi] of strikeMap.entries()) {
            const k = Number((rawK * scale).toFixed(instrument.priceDecimals));
            if (Math.abs(k - spotPrice) > spotPrice * 0.12) continue;
            const gamma = blackScholesGamma(etfSpot, rawK, tYears, iv);
            const callGex = gamma * oi.callOi * 100 * etfSpot * etfSpot * 0.01;
            const putGex = -gamma * oi.putOi * 100 * etfSpot * etfSpot * 0.01;
            strikes.push({
              strike: k,
              callGex,
              putGex,
              netGex: callGex + putGex,
              callOi: oi.callOi,
              putOi: oi.putOi,
            });
          }

          if (strikes.length >= 4) {
            return buildGexSummary(instrument.symbol, 'nasdaq-live', spotPrice, strikes);
          }
        }
      }
    } catch {
      // Fallback to model below
    }
  }

  if (optSrc === 'deribit' && optSym) {
    try {
      const res = await fetch(`/api/deribit/options?currency=${encodeURIComponent(optSym)}`);
      if (res.ok) {
        const json = await res.json();
        const items: any[] = json?.result ?? [];
        if (items.length > 0) {
          const strikeMap = new Map<number, { callOi: number; putOi: number }>();
          for (const item of items) {
            const name: string = item.instrument_name ?? '';
            const parts = name.split('-');
            if (parts.length < 4) continue;
            const strike = parseFloat(parts[2]);
            const type = parts[3]; // C or P
            const oi = Number(item.open_interest ?? 0);
            if (!Number.isFinite(strike) || oi <= 0) continue;
            if (Math.abs(strike - spotPrice) > spotPrice * 0.25) continue;
            const prev = strikeMap.get(strike) ?? { callOi: 0, putOi: 0 };
            if (type === 'C') prev.callOi += oi;
            else if (type === 'P') prev.putOi += oi;
            strikeMap.set(strike, prev);
          }

          const strikes: GexStrike[] = [];
          const tYears = 14 / 365;
          const iv = 0.55;
          for (const [k, oi] of strikeMap.entries()) {
            const gamma = blackScholesGamma(spotPrice, k, tYears, iv);
            const callGex = gamma * oi.callOi * spotPrice * spotPrice * 0.01;
            const putGex = -gamma * oi.putOi * spotPrice * spotPrice * 0.01;
            strikes.push({
              strike: k,
              callGex,
              putGex,
              netGex: callGex + putGex,
              callOi: Math.round(oi.callOi),
              putOi: Math.round(oi.putOi),
            });
          }

          if (strikes.length >= 4) {
            return buildGexSummary(instrument.symbol, 'deribit-live', spotPrice, strikes);
          }
        }
      }
    } catch {
      // Fallback to model below
    }
  }

  // Fallback synthetic GEX around spot
  const step = Math.max(instrument.defaultPriceStep * 2, spotPrice * 0.005);
  const roundedSpot = Math.round(spotPrice / step) * step;
  const strikes: GexStrike[] = [];
  for (let i = -8; i <= 8; i++) {
    const k = Number((roundedSpot + i * step).toFixed(instrument.priceDecimals));
    const gamma = blackScholesGamma(spotPrice, k, 10 / 365, 0.18);
    const callOi = Math.round((i >= 0 ? 1800 : 600) * Math.exp(-Math.abs(i - 2) * 0.25));
    const putOi = Math.round((i <= 0 ? 2100 : 500) * Math.exp(-Math.abs(i + 2) * 0.25));
    const callGex = gamma * callOi * 100 * spotPrice * spotPrice * 0.01;
    const putGex = -gamma * putOi * 100 * spotPrice * spotPrice * 0.01;
    strikes.push({
      strike: k,
      callGex,
      putGex,
      netGex: callGex + putGex,
      callOi,
      putOi,
    });
  }
  return buildGexSummary(instrument.symbol, 'model', spotPrice, strikes);
}
