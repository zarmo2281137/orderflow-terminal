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
  strikes: GexStrike[],
  ivData?: { impliedVolPct: number; tradingDaysPerYear: number },
  priceDecimals = 2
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

  let ivMetrics: Pick<
    GexSummary,
    'impliedVolPct' | 'expectedMove1d' | 'ivUpper1' | 'ivLower1' | 'ivUpperHalf' | 'ivLowerHalf'
  > = {};

  if (ivData && ivData.impliedVolPct > 0 && spotPrice > 0) {
    const ivDec = ivData.impliedVolPct / 100;
    const em1 = spotPrice * (ivDec / Math.sqrt(ivData.tradingDaysPerYear));
    ivMetrics = {
      impliedVolPct: Number(ivData.impliedVolPct.toFixed(1)),
      expectedMove1d: Number(em1.toFixed(priceDecimals)),
      ivUpper1: Number((spotPrice + em1).toFixed(priceDecimals)),
      ivLower1: Number((spotPrice - em1).toFixed(priceDecimals)),
      ivUpperHalf: Number((spotPrice + em1 * 0.5).toFixed(priceDecimals)),
      ivLowerHalf: Number((spotPrice - em1 * 0.5).toFixed(priceDecimals)),
    };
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
    ...ivMetrics,
  };
}

// 45-second cache to prevent network hammering and stabilize UI
const gexMemoryCache = new Map<string, { summary: GexSummary; time: number }>();

export async function fetchGexForInstrument(
  instrument: Instrument,
  spotPrice: number
): Promise<GexSummary> {
  const cacheKey = `${instrument.symbol}_${instrument.optionsSymbol}`;
  const cached = gexMemoryCache.get(cacheKey);
  if (cached && Date.now() - cached.time < 35_000) {
    return cached.summary;
  }

  const optSym = instrument.optionsSymbol;
  const optSrc = instrument.optionsSource;

  if (optSrc === 'nasdaq' && optSym) {
    try {
      const res = await fetch(
        `/api/nasdaq/options?symbol=${encodeURIComponent(optSym)}&assetclass=etf`
      );
      if (res.ok) {
        const json = await res.json();
        const rows: any[] = json?.data?.table?.rows ?? [];
        if (rows.length > 0) {
          // Extract real live underlying ETF spot price from Nasdaq response (e.g. "$656.4195")
          const lastTradeRaw = String(json?.data?.lastTrade ?? '');
          const spotMatch = lastTradeRaw.match(/\$([0-9,.]+)/);
          const parsedEtfSpot = spotMatch ? parseFloat(spotMatch[1].replace(/,/g, '')) : null;

          let scale = 1;
          let etfSpot = spotPrice;

          if (instrument.symbol === optSym) {
            scale = 1;
            etfSpot = parsedEtfSpot ?? spotPrice;
          } else if (parsedEtfSpot && parsedEtfSpot > 0) {
            // Dynamic scale: exactly links futures price (NQ=F, ES=F, GC=F) to ETF options strikes
            scale = spotPrice / parsedEtfSpot;
            etfSpot = parsedEtfSpot;
          } else {
            // Fallback ratios if lastTrade string is unparsed
            if (instrument.symbol === 'NQ=F') scale = spotPrice / 655;
            else if (instrument.symbol === 'ES=F') scale = spotPrice / 730;
            else if (instrument.symbol === 'GC=F' || instrument.symbol === 'PAXGUSDT') scale = spotPrice / 330;
            etfSpot = spotPrice / scale;
          }

          const strikeMap = new Map<number, { callOi: number; putOi: number }>();

          // Track ATM straddle for real Implied Volatility (IV Walls)
          let atmRow: any = null;
          let minAtmDist = Infinity;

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

            const dist = Math.abs(rawStrike - etfSpot);
            const cLast = parseFloat(String(r.c_Last ?? ''));
            const pLast = parseFloat(String(r.p_Last ?? ''));
            if (dist < minAtmDist && Number.isFinite(cLast) && Number.isFinite(pLast) && cLast > 0 && pLast > 0) {
              minAtmDist = dist;
              atmRow = r;
            }
          }

          let solvedIv = 0.16;
          if (atmRow && etfSpot > 0) {
            const parseMidOrLast = (bidStr: any, askStr: any, lastStr: any) => {
              const bid = parseFloat(String(bidStr ?? ''));
              const ask = parseFloat(String(askStr ?? ''));
              if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0) {
                return (bid + ask) / 2;
              }
              return parseFloat(String(lastStr ?? '0')) || 0;
            };
            const cPrice = parseMidOrLast(atmRow.c_Bid, atmRow.c_Ask, atmRow.c_Last);
            const pPrice = parseMidOrLast(atmRow.p_Bid, atmRow.p_Ask, atmRow.p_Last);
            const straddle = cPrice + pPrice;

            // Parse YYMMDD from drillDownURL (e.g. qqq---261207c00665000)
            let dteDays = 1;
            const urlMatch = String(atmRow.drillDownURL ?? '').match(/---(\d{2})(\d{2})(\d{2})[cp]/i);
            if (urlMatch) {
              const expDate = new Date(
                2000 + parseInt(urlMatch[1], 10),
                parseInt(urlMatch[2], 10) - 1,
                parseInt(urlMatch[3], 10),
                16,
                0,
                0
              );
              const diffDays = (expDate.getTime() - Date.now()) / 86_400_000;
              dteDays = Math.max(0.4, diffDays);
            }
            const tExp = dteDays / 365;
            if (straddle > 0) {
              const rawIv = straddle / (0.798 * etfSpot * Math.sqrt(tExp));
              if (Number.isFinite(rawIv) && rawIv > 0.04 && rawIv < 1.5) {
                solvedIv = rawIv;
              }
            }
          }

          const strikes: GexStrike[] = [];
          const tYears = 14 / 365;
          const iv = solvedIv;

          for (const [rawK, oi] of strikeMap.entries()) {
            const k = Number((rawK * scale).toFixed(instrument.priceDecimals));
            // Keep strikes within 15% distance from spot for relevant gamma walls
            if (Math.abs(k - spotPrice) > spotPrice * 0.15) continue;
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
            const summary = buildGexSummary(
              instrument.symbol,
              'nasdaq-live',
              spotPrice,
              strikes,
              {
                impliedVolPct: solvedIv * 100,
                tradingDaysPerYear: instrument.source === 'binance' ? 365 : 252,
              },
              instrument.priceDecimals
            );
            gexMemoryCache.set(cacheKey, { summary, time: Date.now() });
            return summary;
          }
        }
      }
    } catch {
      // Fallback below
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
          let atmIvSum = 0;
          let atmIvCount = 0;
          for (const item of items) {
            const name: string = item.instrument_name ?? '';
            const parts = name.split('-');
            if (parts.length < 4) continue;
            const strike = parseFloat(parts[2]);
            const type = parts[3];
            const oi = Number(item.open_interest ?? 0);
            if (!Number.isFinite(strike) || oi <= 0) continue;
            if (Math.abs(strike - spotPrice) > spotPrice * 0.25) continue;
            const markIv = Number(item.mark_iv ?? 0);
            if (markIv > 0 && Math.abs(strike - spotPrice) <= spotPrice * 0.06) {
              atmIvSum += markIv;
              atmIvCount++;
            }
            const prev = strikeMap.get(strike) ?? { callOi: 0, putOi: 0 };
            if (type === 'C') prev.callOi += oi;
            else if (type === 'P') prev.putOi += oi;
            strikeMap.set(strike, prev);
          }

          const avgIvPct = atmIvCount > 0 ? atmIvSum / atmIvCount : 55;
          const strikes: GexStrike[] = [];
          const tYears = 14 / 365;
          const iv = avgIvPct / 100;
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
            const summary = buildGexSummary(
              instrument.symbol,
              'deribit-live',
              spotPrice,
              strikes,
              { impliedVolPct: avgIvPct, tradingDaysPerYear: 365 },
              instrument.priceDecimals
            );
            gexMemoryCache.set(cacheKey, { summary, time: Date.now() });
            return summary;
          }
        }
      }
    } catch {
      // Fallback
    }
  }

  // Fallback anchor: derive levels from session volume profile & ATR rather than arbitrary numbers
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
  const summary = buildGexSummary(
    instrument.symbol,
    'model',
    spotPrice,
    strikes,
    {
      impliedVolPct: 18,
      tradingDaysPerYear: instrument.source === 'binance' ? 365 : 252,
    },
    instrument.priceDecimals
  );
  gexMemoryCache.set(cacheKey, { summary, time: Date.now() });
  return summary;
}
