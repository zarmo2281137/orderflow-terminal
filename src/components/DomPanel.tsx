import React, { useMemo } from 'react';
import type { Instrument, OrderBookState } from '../types/market';

interface DomPanelProps {
  book: OrderBookState | null;
  instrument: Instrument;
  marketState?: 'LIVE' | 'CLOSED' | 'SIMULATED';
}

export const DomPanel: React.FC<DomPanelProps> = ({ book, instrument, marketState }) => {
  const { asksDesc, bids, maxSize, bidPct } = useMemo(() => {
    if (!book) {
      return { asksDesc: [], bids: [], maxSize: 1, bidPct: 50 };
    }
    const visibleAsks = book.asks.slice(0, 14).reverse();
    const visibleBids = book.bids.slice(0, 14);
    let maxS = 0.0001;
    let totalBid = 0;
    let totalAsk = 0;

    for (const a of visibleAsks) {
      if (a.size > maxS) maxS = a.size;
      totalAsk += a.size;
    }
    for (const b of visibleBids) {
      if (b.size > maxS) maxS = b.size;
      totalBid += b.size;
    }
    const sum = totalBid + totalAsk;
    const pct = sum > 0 ? Math.round((totalBid / sum) * 100) : 50;
    return { asksDesc: visibleAsks, bids: visibleBids, maxSize: maxS, bidPct: pct };
  }, [book]);

  const fmtVol = (v: number) =>
    v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(instrument.volDecimals);

  return (
    <div className="panel dom-panel">
      <div className="panel-header">
        <span className="panel-title">DOM / ORDER BOOK</span>
        <span className="panel-meta">
          {book ? `Spread ${book.spread.toFixed(instrument.priceDecimals)}` : '—'}
        </span>
      </div>

      {!book && marketState === 'CLOSED' ? (
        <div className="closed-placeholder">
          <div className="closed-title">MARKET CLOSED</div>
          <div className="closed-sub">
            Біржі США зараз закриті (вихідні / поза сесією). L2 стакан недоступний — увімкніть{' '}
            <b>Replay</b> або оберіть <b>PAXGUSDT / BTCUSDT</b> (24/7).
          </div>
        </div>
      ) : (
        <>
          <div className="pressure-bar-wrap" title={`Bids ${bidPct}% / Asks ${100 - bidPct}%`}>
            <div className="pressure-labels">
              <span className="bull-text">BID {bidPct}%</span>
              <span className="bear-text">ASK {100 - bidPct}%</span>
            </div>
            <div className="pressure-track">
              <div className="pressure-fill-bid" style={{ width: `${bidPct}%` }} />
            </div>
          </div>

          <div className="dom-cols-head">
            <span>PRICE</span>
            <span>SIZE</span>
            <span>TOTAL</span>
          </div>

          <div className="dom-ladder">
            <div className="dom-side asks">
              {asksDesc.map((lvl) => {
                const pct = Math.min(100, (lvl.size / maxSize) * 100);
                const isWall = lvl.size >= maxSize * 0.68;
                return (
                  <div key={`a-${lvl.price}`} className={`dom-row ask ${isWall ? 'wall' : ''}`}>
                    <div className="dom-bar ask-bar" style={{ width: `${pct}%` }} />
                    <span className="dom-price bear-text">
                      {lvl.price.toFixed(instrument.priceDecimals)}
                    </span>
                    <span className="dom-size">{fmtVol(lvl.size)}</span>
                    <span className="dom-total">{fmtVol(lvl.total)}</span>
                  </div>
                );
              })}
            </div>

            <div className="dom-mid-bar">
              <span className="mid-label">MID</span>
              <span className="mid-price">
                {book ? book.midPrice.toFixed(instrument.priceDecimals) : '—'}
              </span>
            </div>

            <div className="dom-side bids">
              {bids.map((lvl) => {
                const pct = Math.min(100, (lvl.size / maxSize) * 100);
                const isWall = lvl.size >= maxSize * 0.68;
                return (
                  <div key={`b-${lvl.price}`} className={`dom-row bid ${isWall ? 'wall' : ''}`}>
                    <div className="dom-bar bid-bar" style={{ width: `${pct}%` }} />
                    <span className="dom-price bull-text">
                      {lvl.price.toFixed(instrument.priceDecimals)}
                    </span>
                    <span className="dom-size">{fmtVol(lvl.size)}</span>
                    <span className="dom-total">{fmtVol(lvl.total)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
