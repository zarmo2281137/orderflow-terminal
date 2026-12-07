import React, { useMemo } from 'react';
import type {
  AmtAnalysis,
  GexSummary,
  HeatmapColumn,
  Instrument,
  VolumeProfileResult,
} from '../types/market';

interface AmtGexPanelProps {
  amt: AmtAnalysis;
  vp: VolumeProfileResult;
  gex: GexSummary | null;
  heatmapCols: HeatmapColumn[];
  lastPrice: number;
  instrument: Instrument;
}

interface ReactionZone {
  id: string;
  price: number;
  label: string;
  kind: 'resist' | 'support' | 'magnet';
  distPct: number;
}

function fmtGex(val: number): string {
  const abs = Math.abs(val);
  const sign = val >= 0 ? '+' : '-';
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  return `${sign}${abs.toFixed(0)}`;
}

export const AmtGexPanel: React.FC<AmtGexPanelProps> = ({
  amt,
  vp,
  gex,
  heatmapCols,
  lastPrice,
  instrument,
}) => {
  const dec = instrument.priceDecimals;
  const maxStrikeGex = gex
    ? Math.max(1, ...gex.strikes.map((s) => Math.abs(s.netGex)))
    : 1;

  const reactionZones = useMemo(() => {
    if (!lastPrice || lastPrice <= 0) return [];
    const zones: ReactionZone[] = [];
    const add = (id: string, price: number, label: string, kind: ReactionZone['kind']) => {
      if (!Number.isFinite(price) || price <= 0) return;
      const distPct = ((price - lastPrice) / lastPrice) * 100;
      zones.push({ id, price, label, kind, distPct });
    };

    if (vp.pocPrice > 0) add('poc', vp.pocPrice, 'Session POC (Magnet)', 'magnet');
    if (vp.vah > 0) add('vah', vp.vah, 'VAH (Value High)', 'resist');
    if (vp.val > 0) add('val', vp.val, 'VAL (Value Low)', 'support');
    if (amt.currentVwap > 0) add('vwap', amt.currentVwap, 'VWAP (Mean)', 'magnet');
    if (amt.ibHigh > 0) add('ibh', amt.ibHigh, 'IB High (Break/Fade)', 'resist');
    if (amt.ibLow > 0) add('ibl', amt.ibLow, 'IB Low (Break/Fade)', 'support');
    if (amt.poorHigh !== null) add('ph', amt.poorHigh, 'Poor High (Sweep)', 'resist');
    if (amt.poorLow !== null) add('pl', amt.poorLow, 'Poor Low (Sweep)', 'support');
    amt.nakedPocs.slice(-2).forEach((p, idx) => add(`npoc-${idx}`, p, 'Naked POC', 'magnet'));

    if (gex) {
      add('cw', gex.callWall, 'GEX Call Wall', 'resist');
      add('pw', gex.putWall, 'GEX Put Wall', 'support');
      add('zg', gex.zeroGamma, 'Zero Gamma Flip', 'magnet');
      if (gex.ivUpper1) add('iv-u1', gex.ivUpper1, 'IV +1σ Wall (Exp Move)', 'resist');
      if (gex.ivLower1) add('iv-l1', gex.ivLower1, 'IV -1σ Wall (Exp Move)', 'support');
    }

    // Top Heatmap resting walls above & below current price
    const latestCol = heatmapCols[heatmapCols.length - 1];
    if (latestCol) {
      const above: [number, number][] = [];
      const below: [number, number][] = [];
      for (const [p, sz] of latestCol.levels.entries()) {
        if (p > lastPrice + instrument.tickSize) above.push([p, sz]);
        else if (p < lastPrice - instrument.tickSize) below.push([p, sz]);
      }
      above.sort((a, b) => b[1] - a[1]);
      below.sort((a, b) => b[1] - a[1]);

      above.slice(0, 2).forEach(([p, sz], idx) =>
        add(
          `hm-ask-${idx}`,
          p,
          `Ask Wall (${sz >= 1000 ? `${(sz / 1000).toFixed(1)}k` : sz.toFixed(instrument.volDecimals)})`,
          'resist'
        )
      );
      below.slice(0, 2).forEach(([p, sz], idx) =>
        add(
          `hm-bid-${idx}`,
          p,
          `Bid Wall (${sz >= 1000 ? `${(sz / 1000).toFixed(1)}k` : sz.toFixed(instrument.volDecimals)})`,
          'support'
        )
      );
    }

    // Deduplicate very close levels and sort descending by price
    zones.sort((a, b) => b.price - a.price);
    // Keep only the most relevant 6 key reaction levels closest to price to eliminate cognitive overload
    return zones.slice(0, 6);
  }, [amt, vp, gex, heatmapCols, lastPrice, instrument]);

  return (
    <div className="panel amtgex-panel">
      <div className="panel-header">
        <span className="panel-title">REACTION ZONES, AMT &amp; GEX</span>
        {gex && (
          <span className={`gex-source-pill ${gex.source.includes('live') ? 'live' : 'model'}`}>
            {gex.source === 'nasdaq-live'
              ? '● NASDAQ LIVE OI'
              : gex.source === 'deribit-live'
              ? '● DERIBIT LIVE OI'
              : '○ MODEL GEX'}
          </span>
        )}
      </div>

      <div className="amtgex-scroll">
        {/* Key Reaction Zones */}
        <div className="ag-section">
          <div className="ag-section-title">ЦІНИ МОЖЛИВИХ РЕАКЦІЙ</div>
          <div className="reaction-list">
            {reactionZones.length === 0 ? (
              <div className="tape-empty">Calculating reaction levels…</div>
            ) : (
              reactionZones.map((z) => (
                <div key={z.id} className={`reaction-row ${z.kind}`}>
                  <span className="reaction-price">{z.price.toFixed(dec)}</span>
                  <span className="reaction-label">{z.label}</span>
                  <span
                    className={`reaction-dist ${
                      z.distPct >= 0 ? 'bear-text' : 'bull-text'
                    }`}
                  >
                    {z.distPct >= 0 ? '+' : ''}
                    {z.distPct.toFixed(2)}%
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* AMT Auction State */}
        <div className="ag-section">
          <div className="ag-section-title">AUCTION MARKET THEORY (AMT)</div>
          <div
            className={`amt-state-badge ${
              amt.marketState === 'IMBALANCED_UP'
                ? 'bull'
                : amt.marketState === 'IMBALANCED_DOWN'
                ? 'bear'
                : 'neutral'
            }`}
          >
            {amt.marketState.replace('_', ' ')}
          </div>
          <div className="amt-signal-text">{amt.amtSignal}</div>

          <div className="ag-grid">
            <div className="ag-cell">
              <span className="ag-lbl">POC</span>
              <span className="ag-val gold-text">{vp.pocPrice.toFixed(dec)}</span>
            </div>
            <div className="ag-cell">
              <span className="ag-lbl">VWAP</span>
              <span className="ag-val">{amt.currentVwap.toFixed(dec)}</span>
            </div>
            <div className="ag-cell">
              <span className="ag-lbl">VAH</span>
              <span className="ag-val accent-text">{vp.vah.toFixed(dec)}</span>
            </div>
            <div className="ag-cell">
              <span className="ag-lbl">VAL</span>
              <span className="ag-val accent-text">{vp.val.toFixed(dec)}</span>
            </div>
            <div className="ag-cell">
              <span className="ag-lbl">IB HIGH</span>
              <span className="ag-val purple-text">{amt.ibHigh.toFixed(dec)}</span>
            </div>
            <div className="ag-cell">
              <span className="ag-lbl">IB LOW</span>
              <span className="ag-val purple-text">{amt.ibLow.toFixed(dec)}</span>
            </div>
          </div>

          <div className="amt-tags">
            {amt.poorHigh !== null && (
              <span className="amt-tag warn">Poor High @ {amt.poorHigh.toFixed(dec)}</span>
            )}
            {amt.poorLow !== null && (
              <span className="amt-tag warn">Poor Low @ {amt.poorLow.toFixed(dec)}</span>
            )}
            {amt.singlePrints.length > 0 && (
              <span className="amt-tag info">
                Single Prints: {amt.singlePrints.length} zones
              </span>
            )}
            {amt.nakedPocs.length > 0 && (
              <span className="amt-tag gold">nPOCs: {amt.nakedPocs.length}</span>
            )}
            {amt.stackedImbalances.length > 0 && (
              <span className="amt-tag info">
                Stacked Imb: {amt.stackedImbalances.length}
              </span>
            )}
            {amt.absorptions.length > 0 && (
              <span className="amt-tag warn">
                Absorptions: {amt.absorptions.length}
              </span>
            )}
          </div>
        </div>

        {/* GEX Section */}
        <div className="ag-section">
          <div className="ag-section-title">GAMMA EXPOSURE (GEX)</div>
          {gex ? (
            <>
              <div
                className={`amt-state-badge ${
                  gex.regime === 'POSITIVE_GAMMA' ? 'bull' : 'bear'
                }`}
              >
                {gex.regime === 'POSITIVE_GAMMA'
                  ? '+GAMMA (LOW VOL / PINNING)'
                  : '-GAMMA (HIGH VOL / TREND)'}
              </div>

              <div className="ag-grid">
                <div className="ag-cell">
                  <span className="ag-lbl">NET GEX</span>
                  <span
                    className={`ag-val ${
                      gex.totalNetGex >= 0 ? 'bull-text' : 'bear-text'
                    }`}
                  >
                    {fmtGex(gex.totalNetGex)}
                  </span>
                </div>
                <div className="ag-cell">
                  <span className="ag-lbl">ZERO γ</span>
                  <span className="ag-val magenta-text">
                    {gex.zeroGamma.toFixed(dec)}
                  </span>
                </div>
                <div className="ag-cell">
                  <span className="ag-lbl">CALL WALL</span>
                  <span className="ag-val bull-text">{gex.callWall.toFixed(dec)}</span>
                </div>
                <div className="ag-cell">
                  <span className="ag-lbl">PUT WALL</span>
                  <span className="ag-val bear-text">{gex.putWall.toFixed(dec)}</span>
                </div>
                {gex.ivUpper1 && (
                  <div className="ag-cell">
                    <span className="ag-lbl">IV +1σ WALL</span>
                    <span className="ag-val accent-text">{gex.ivUpper1.toFixed(dec)}</span>
                  </div>
                )}
                {gex.ivLower1 && (
                  <div className="ag-cell">
                    <span className="ag-lbl">IV -1σ WALL</span>
                    <span className="ag-val accent-text">{gex.ivLower1.toFixed(dec)}</span>
                  </div>
                )}
                {gex.impliedVolPct && (
                  <div className="ag-cell">
                    <span className="ag-lbl">IMPLIED VOL</span>
                    <span className="ag-val gold-text">{gex.impliedVolPct.toFixed(1)}%</span>
                  </div>
                )}
                {gex.expectedMove1d && (
                  <div className="ag-cell">
                    <span className="ag-lbl">1D EXP MOVE</span>
                    <span className="ag-val">±{gex.expectedMove1d.toFixed(dec)}</span>
                  </div>
                )}
              </div>

              <div className="gex-bars">
                {gex.strikes
                  .slice()
                  .reverse()
                  .slice(0, 14)
                  .map((s) => {
                    const pct = Math.min(100, (Math.abs(s.netGex) / maxStrikeGex) * 100);
                    return (
                      <div key={s.strike} className="gex-row">
                        <span className="gex-strike">{s.strike.toFixed(dec)}</span>
                        <div className="gex-bar-track">
                          <div
                            className={`gex-bar-fill ${
                              s.netGex >= 0 ? 'pos' : 'neg'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span
                          className={`gex-val ${
                            s.netGex >= 0 ? 'bull-text' : 'bear-text'
                          }`}
                        >
                          {fmtGex(s.netGex)}
                        </span>
                      </div>
                    );
                  })}
              </div>
            </>
          ) : (
            <div className="tape-empty">Loading option chain GEX…</div>
          )}
        </div>
      </div>
    </div>
  );
};
