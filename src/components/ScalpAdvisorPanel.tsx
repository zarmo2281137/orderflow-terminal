import React, { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Clock, ShieldAlert, Target, Zap } from 'lucide-react';
import type { Instrument } from '../types/market';
import type { ScalpReactionBoard } from '../services/scalpAdvisor';

interface ScalpAdvisorPanelProps {
  board: ScalpReactionBoard;
  instrument: Instrument;
}

export const ScalpAdvisorPanel: React.FC<ScalpAdvisorPanelProps> = ({
  board,
  instrument,
}) => {
  const dec = instrument.priceDecimals;
  const [filter, setFilter] = useState<'ALL' | 'REVERSAL' | 'BREAKOUT'>('ALL');

  const filtered = board.activeSetups.filter((s) => {
    if (filter === 'REVERSAL') return s.type === 'REVERSAL_BOUNCE';
    if (filter === 'BREAKOUT') return s.type === 'BREAKOUT_IMPULSE';
    return true;
  });

  return (
    <div className="scalp-advisor-card">
      <div className="scalp-header">
        <div className="scalp-title-wrap">
          <Zap size={13} className="scalp-icon" />
          <span className="scalp-title">КАРТА СЦЕНАРІЇВ РЕАКЦІЇ (PENDING SETUPS — ДЕ ЧЕКАТИ СИГНАЛУ)</span>
        </div>
        <div className="scalp-filter-group">
          <span className="filter-lbl">РЕЖИМ:</span>
          <button
            type="button"
            className={`filter-tab ${filter === 'ALL' ? 'active' : ''}`}
            onClick={() => setFilter('ALL')}
          >
            Всі (4)
          </button>
          <button
            type="button"
            className={`filter-tab ${filter === 'REVERSAL' ? 'active' : ''}`}
            onClick={() => setFilter('REVERSAL')}
          >
            Відбій (Reversal)
          </button>
          <button
            type="button"
            className={`filter-tab ${filter === 'BREAKOUT' ? 'active' : ''}`}
            onClick={() => setFilter('BREAKOUT')}
          >
            Пробій (Breakout)
          </button>
        </div>
      </div>

      <div className="scalp-subhead">
        <span className="subhead-note">{board.marketStatusNote}</span>
      </div>

      <div className="setups-grid">
        {filtered.map((s) => {
          const isLong = s.direction === 'LONG';
          const isReversal = s.type === 'REVERSAL_BOUNCE';

          return (
            <div key={s.id} className={`setup-card ${isLong ? 'bull' : 'bear'}`}>
              <div className="card-top">
                <div className="card-badge-wrap">
                  <span className={`badge-type ${isReversal ? 'rev' : 'brk'}`}>
                    {isReversal ? 'ВІДБІЙ (REVERSAL)' : 'ПРОБІЙ (BREAKOUT)'}
                  </span>
                  <span className={`badge-dir ${isLong ? 'bull-text' : 'bear-text'}`}>
                    {isLong ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                    {s.direction}
                  </span>
                </div>
                <div className="card-dist">
                  <Clock size={11} />
                  <span>
                    {s.distancePct >= 0 ? '+' : ''}
                    {s.distancePct.toFixed(2)}% від поточної
                  </span>
                </div>
              </div>

              <div className="card-level">
                <span className="level-name">{s.levelName}</span>
                <span className="level-price">{s.triggerPrice.toFixed(dec)}</span>
              </div>

              <div className="card-body">
                <div className="card-clause">
                  <span className="clause-lbl">УМОВА АКТИВАЦІЇ:</span>
                  <p className="clause-txt">{s.condition}</p>
                </div>
                <div className="card-clause highlight">
                  <span className="clause-lbl">СИГНАЛ НА ВХІД:</span>
                  <p className="clause-txt">{s.executionTrigger}</p>
                </div>
                <div className="card-clause criteria">
                  <span className="clause-lbl">ОБ'ЄМ / ДЕЛЬТА:</span>
                  <p className="clause-txt">{s.volumeCriteria}</p>
                </div>
              </div>

              <div className="card-footer-params">
                <div className="param-item">
                  <span className="p-lbl"><ShieldAlert size={9} /> SL</span>
                  <span className="p-val bear-text">{s.stopLoss.toFixed(dec)}</span>
                </div>
                <div className="param-item">
                  <span className="p-lbl"><Target size={9} /> TP1</span>
                  <span className="p-val bull-text">{s.takeProfit1.toFixed(dec)}</span>
                </div>
                <div className="param-item">
                  <span className="p-lbl"><Target size={9} /> TP2</span>
                  <span className="p-val bull-text">{s.takeProfit2.toFixed(dec)}</span>
                </div>
                <div className="param-item rr">
                  <span className="p-lbl">R:R</span>
                  <span className="p-val">{s.riskReward}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
