import React from 'react';
import { ArrowDownRight, ArrowUpRight, CheckCircle2, ShieldAlert, Target, Zap } from 'lucide-react';
import type { Instrument } from '../types/market';
import type { ScalpSignal } from '../services/scalpAdvisor';

interface ScalpAdvisorPanelProps {
  signal: ScalpSignal;
  instrument: Instrument;
}

export const ScalpAdvisorPanel: React.FC<ScalpAdvisorPanelProps> = ({
  signal,
  instrument,
}) => {
  const dec = instrument.priceDecimals;
  const isLong = signal.action.includes('LONG');
  const isShort = signal.action.includes('SHORT');

  return (
    <div className="scalp-advisor-card">
      <div className="scalp-header">
        <div className="scalp-title-wrap">
          <Zap size={13} className="scalp-icon" />
          <span className="scalp-title">SCALPING EXECUTION SETUP (LIVE AI/ORDERFLOW)</span>
        </div>
        <div className="scalp-meta">
          <span className="conf-label">SCORE:</span>
          <span className={`conf-val ${signal.orderFlowScore >= 0 ? 'bull-text' : 'bear-text'}`}>
            {signal.orderFlowScore > 0 ? '+' : ''}{signal.orderFlowScore}
          </span>
          <span className="conf-label" style={{ marginLeft: 6 }}>CONFIDENCE:</span>
          <span className="conf-val">{signal.confidence}%</span>
        </div>
      </div>

      <div className="scalp-body">
        {/* Left: Action badge & Core Execution Parameters */}
        <div className="scalp-action-box">
          <div className={`action-badge ${isLong ? 'bull' : isShort ? 'bear' : 'wait'}`}>
            {isLong && <ArrowUpRight size={16} />}
            {isShort && <ArrowDownRight size={16} />}
            <span>{signal.action}</span>
          </div>

          <div className="param-grid">
            <div className="param-cell entry">
              <span className="param-lbl">ENTRY (MARKET / LIMIT)</span>
              <span className="param-val">{signal.entryPrice.toFixed(dec)}</span>
            </div>
            <div className="param-cell stop">
              <span className="param-lbl"><ShieldAlert size={10} /> STOP LOSS (SL)</span>
              <span className="param-val bear-text">{signal.stopLoss.toFixed(dec)}</span>
            </div>
            <div className="param-cell tp1">
              <span className="param-lbl"><Target size={10} /> TAKE PROFIT 1 (TP1)</span>
              <span className="param-val bull-text">{signal.takeProfit1.toFixed(dec)}</span>
            </div>
            <div className="param-cell tp2">
              <span className="param-lbl"><Target size={10} /> TAKE PROFIT 2 (TP2)</span>
              <span className="param-val bull-text">{signal.takeProfit2.toFixed(dec)}</span>
            </div>
          </div>

          <div className="rr-pill">
            <span>R:R RATIO: <b>{signal.riskReward}</b></span>
          </div>
        </div>

        {/* Right: Triggers, Checklist & Invalidation */}
        <div className="scalp-details-box">
          <div className="strategy-note">
            <span className="note-label">ТАКТИКА ВХОДУ:</span>
            <span className="note-text">{signal.trigger}</span>
          </div>
          <div className="strategy-note invalid">
            <span className="note-label">СКАСУВАННЯ СЕНАРИЮ:</span>
            <span className="note-text">{signal.invalidation}</span>
          </div>

          <div className="checklist-wrap">
            <span className="checklist-title">ФАКТОРИ ПІДТВЕРДЖЕННЯ:</span>
            <div className="checklist-items">
              {signal.checklist.map((c, i) => (
                <div key={i} className={`check-item ${c.passed ? 'passed' : 'dim'}`}>
                  <CheckCircle2 size={11} className={c.bias === 'BULL' ? 'bull-text' : c.bias === 'BEAR' ? 'bear-text' : 'gold-text'} />
                  <span>{c.rule}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
