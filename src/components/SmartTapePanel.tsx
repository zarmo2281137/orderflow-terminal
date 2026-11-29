import React, { useMemo, useState } from 'react';
import { Filter } from 'lucide-react';
import type { Instrument, TradeTick } from '../types/market';

interface SmartTapePanelProps {
  trades: TradeTick[];
  instrument: Instrument;
  marketState?: 'LIVE' | 'CLOSED' | 'SIMULATED';
}

function formatTickTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export const SmartTapePanel: React.FC<SmartTapePanelProps> = ({
  trades,
  instrument,
  marketState,
}) => {
  const [whalesOnly, setWhalesOnly] = useState(false);

  const filtered = useMemo(() => {
    if (!whalesOnly) return trades.slice(0, 70);
    return trades.filter((t) => t.isWhale).slice(0, 70);
  }, [trades, whalesOnly]);

  const stats = useMemo(() => {
    let buy = 0;
    let sell = 0;
    for (const t of trades) {
      if (t.side === 'buy') buy += t.size;
      else sell += t.size;
    }
    return { buy, sell, net: buy - sell };
  }, [trades]);

  return (
    <div className="panel tape-panel">
      <div className="panel-header">
        <span className="panel-title">SMART TAPE (T&amp;S)</span>
        <button
          type="button"
          className={`filter-btn ${whalesOnly ? 'active' : ''}`}
          onClick={() => setWhalesOnly((v) => !v)}
          title={`Filter orders >= ${instrument.whaleThreshold}`}
        >
          <Filter size={12} />
          <span>Whales ≥ {instrument.whaleThreshold}</span>
        </button>
      </div>

      {trades.length === 0 && marketState === 'CLOSED' ? (
        <div className="closed-placeholder">
          <div className="closed-title">NO LIVE TICKS</div>
          <div className="closed-sub">
            Стрічка угод неактивна під час закриття ринку.
          </div>
        </div>
      ) : (
        <>
          <div className="tape-summary">
            <span className="bull-text">Buy {stats.buy.toFixed(instrument.volDecimals)}</span>
            <span className={stats.net >= 0 ? 'bull-text' : 'bear-text'}>
              Net {stats.net >= 0 ? '+' : ''}
              {stats.net.toFixed(instrument.volDecimals)}
            </span>
            <span className="bear-text">Sell {stats.sell.toFixed(instrument.volDecimals)}</span>
          </div>

          <div className="tape-cols-head">
            <span>TIME</span>
            <span>PRICE</span>
            <span>SIZE</span>
          </div>

          <div className="tape-list">
            {filtered.length === 0 ? (
              <div className="tape-empty">No matching prints yet…</div>
            ) : (
              filtered.map((t) => (
                <div
                  key={t.id}
                  className={`tape-row ${t.side} ${t.isWhale ? 'whale' : ''}`}
                >
                  <span className="tape-time">{formatTickTime(t.time)}</span>
                  <span className={`tape-price ${t.side === 'buy' ? 'bull-text' : 'bear-text'}`}>
                    {t.price.toFixed(instrument.priceDecimals)}
                  </span>
                  <span className="tape-size">
                    {t.isWhale && <span className="whale-dot">●</span>}
                    {t.size.toFixed(instrument.volDecimals)}
                  </span>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
};
