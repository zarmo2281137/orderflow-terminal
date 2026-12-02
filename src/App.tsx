import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Layers,
  Play,
  Radio,
  Settings,
  TrendingUp,
  Zap,
} from 'lucide-react';
import { INSTRUMENTS } from './services/instruments';
import { MarketFeedManager } from './services/marketFeed';
import { computeAmtAnalysis, computeVolumeProfile } from './services/orderflowEngine';
import { fetchGexForInstrument } from './services/gexService';
import type {
  ConnectionStatus,
  FootprintBar,
  FootprintMode,
  GexSummary,
  HeatmapColumn,
  OrderBookState,
  OrderBubble,
  Timeframe,
  TradeTick,
} from './types/market';
import { FootprintChart } from './components/FootprintChart';
import { DomPanel } from './components/DomPanel';
import { SmartTapePanel } from './components/SmartTapePanel';
import { AmtGexPanel } from './components/AmtGexPanel';
import { FeedSettingsModal } from './components/FeedSettingsModal';
import { ScalpAdvisorPanel } from './components/ScalpAdvisorPanel';
import { generatePendingSetups, type ScalpReactionBoard } from './services/scalpAdvisor';

const TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h'];
const STEP_MULTIPLIERS = [0.5, 1, 2, 5];

type ChartPreset = 'footprint' | 'heatmap' | 'amtGex' | 'custom';

export const App: React.FC = () => {
  // Default to PAXGUSDT (24/7 Live Binance Gold) so terminal is always live even on weekends
  const [symbol, setSymbol] = useState<string>('PAXGUSDT');
  const [timeframe, setTimeframe] = useState<Timeframe>('5m');
  const [mode, setMode] = useState<FootprintMode>('bidAsk');
  const [stepMult, setStepMult] = useState<number>(1);
  const [preset, setPreset] = useState<ChartPreset>('footprint');
  const [layersOpen, setLayersOpen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [forceSim, setForceSim] = useState<boolean>(false);
  const [polygonKey, setPolygonKey] = useState<string>(
    () => localStorage.getItem('qf_polygon_key') ?? ''
  );

  // Layer states (controlled cleanly by presets or custom popover)
  const [showClusters, setShowClusters] = useState<boolean>(true);
  const [showVP, setShowVP] = useState<boolean>(true);
  const [showImbalances, setShowImbalances] = useState<boolean>(true);
  const [showCvd, setShowCvd] = useState<boolean>(true);
  const [showHeatmap, setShowHeatmap] = useState<boolean>(false);
  const [showBubbles, setShowBubbles] = useState<boolean>(false);
  const [showAmt, setShowAmt] = useState<boolean>(false);
  const [showGex, setShowGex] = useState<boolean>(true);

  const [bars, setBars] = useState<FootprintBar[]>([]);
  const [book, setBook] = useState<OrderBookState | null>(null);
  const [trades, setTrades] = useState<TradeTick[]>([]);
  const [heatmapCols, setHeatmapCols] = useState<HeatmapColumn[]>([]);
  const [bubbles, setBubbles] = useState<OrderBubble[]>([]);
  const [gex, setGex] = useState<GexSummary | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [statusNote, setStatusNote] = useState<string>('');
  const [marketState, setMarketState] = useState<'LIVE' | 'CLOSED' | 'SIMULATED'>('LIVE');
  const [mobileTab, setMobileTab] = useState<'chart' | 'setups' | 'dom' | 'tape' | 'amtGex'>('chart');

  const applyPreset = (p: ChartPreset) => {
    setPreset(p);
    if (p === 'footprint') {
      setShowClusters(true);
      setShowVP(true);
      setShowImbalances(true);
      setShowCvd(true);
      setShowHeatmap(false);
      setShowBubbles(false);
      setShowAmt(false);
    } else if (p === 'heatmap') {
      setShowClusters(false);
      setShowVP(true);
      setShowImbalances(false);
      setShowCvd(true);
      setShowHeatmap(true);
      setShowBubbles(true);
      setShowAmt(false);
    } else if (p === 'amtGex') {
      setShowClusters(false);
      setShowVP(true);
      setShowImbalances(false);
      setShowCvd(true);
      setShowHeatmap(false);
      setShowBubbles(false);
      setShowAmt(true);
      setShowGex(true);
    }
  };

  const instrument = useMemo(
    () => INSTRUMENTS.find((i) => i.symbol === symbol) ?? INSTRUMENTS[0],
    [symbol]
  );

  const priceStep = useMemo(
    () => Number((instrument.defaultPriceStep * stepMult).toFixed(4)),
    [instrument, stepMult]
  );

  const lastSpotRef = useRef<number>(instrument.basePrice);
  useEffect(() => {
    if (bars.length > 0) {
      lastSpotRef.current = bars[bars.length - 1].close;
    } else {
      lastSpotRef.current = instrument.basePrice;
    }
  }, [bars, instrument.basePrice]);

  useEffect(() => {
    setBars([]);
    setBook(null);
    setTrades([]);
    setHeatmapCols([]);
    setBubbles([]);
    setGex(null);
    setStatus('connecting');
    setStatusNote('');

    const feed = new MarketFeedManager(
      instrument,
      timeframe,
      priceStep,
      {
        onBars: setBars,
        onOrderBook: setBook,
        onTrades: setTrades,
        onHeatmap: setHeatmapCols,
        onBubbles: setBubbles,
        onStatus: (s, note) => {
          setStatus(s);
          if (note) setStatusNote(note);
        },
        onMarketState: setMarketState,
      },
      { forceSim, polygonKey }
    );
    feed.start();
    return () => feed.stop();
  }, [instrument, timeframe, priceStep, forceSim, polygonKey]);

  useEffect(() => {
    let cancelled = false;
    const loadGex = async () => {
      const spot = lastSpotRef.current || instrument.basePrice;
      const summary = await fetchGexForInstrument(instrument, spot);
      if (!cancelled) setGex(summary);
    };
    const initialTimer = window.setTimeout(loadGex, 800);
    const interval = window.setInterval(loadGex, 30_000);
    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [instrument]);

  const vp = useMemo(
    () => computeVolumeProfile(bars, priceStep),
    [bars, priceStep]
  );

  const amt = useMemo(
    () => computeAmtAnalysis(bars, vp, priceStep),
    [bars, vp, priceStep]
  );

  const lastBar = bars[bars.length - 1];
  const firstBar = bars[0];
  const lastPrice = lastBar?.close ?? book?.midPrice ?? instrument.basePrice;

  const [scalpBoard, setScalpBoard] = useState<ScalpReactionBoard>(() =>
    generatePendingSetups(lastPrice, bars, null, [], heatmapCols, vp, amt, gex, instrument)
  );

  useEffect(() => {
    // Immediate calculation on instrument switch or structure change
    setScalpBoard(
      generatePendingSetups(lastPrice, bars, null, [], heatmapCols, vp, amt, gex, instrument)
    );
  }, [instrument.symbol, bars.length, vp.pocPrice, vp.vah, vp.val, gex?.callWall, gex?.putWall]);

  useEffect(() => {
    // Smooth, stable polling interval (every 4s) to update distances without micro-tick jitter
    const timer = window.setInterval(() => {
      setScalpBoard(
        generatePendingSetups(lastPrice, bars, null, [], heatmapCols, vp, amt, gex, instrument)
      );
    }, 4000);
    return () => window.clearInterval(timer);
  }, [lastPrice, bars, heatmapCols, vp, amt, gex, instrument]);
  const sessionChangePct =
    firstBar && lastBar && firstBar.open > 0
      ? ((lastBar.close - firstBar.open) / firstBar.open) * 100
      : 0;
  const sessionVol = useMemo(
    () => bars.reduce((acc, b) => acc + b.volume, 0),
    [bars]
  );

  return (
    <div className="terminal-root">
      <header className="terminal-header">
        <div className="header-left">
          <div className="brand">
            <Activity size={16} className="brand-icon" />
            <span>QUANTFLOW</span>
          </div>

          <select
            className="instrument-select"
            value={symbol}
            onChange={(e) => {
              setSymbol(e.target.value);
              setStepMult(1);
              setForceSim(false);
            }}
            aria-label="Select Instrument"
          >
            {(['US Indices & ETFs', 'Gold & Futures', 'Crypto'] as const).map((cat) => (
              <optgroup key={cat} label={cat}>
                {INSTRUMENTS.filter((i) => i.category === cat).map((inst) => (
                  <option key={inst.symbol} value={inst.symbol}>
                    {inst.symbol} ({inst.name.split(' ')[0]})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>

          <div className="ticker-kpis">
            <div className="kpi">
              <span className="kpi-label">LAST</span>
              <span className={`kpi-val ${sessionChangePct >= 0 ? 'bull-text' : 'bear-text'}`}>
                {lastPrice.toFixed(instrument.priceDecimals)}
              </span>
            </div>
            <div className="kpi">
              <span className="kpi-label">CHG</span>
              <span className={`kpi-val ${sessionChangePct >= 0 ? 'bull-text' : 'bear-text'}`}>
                {sessionChangePct >= 0 ? '+' : ''}
                {sessionChangePct.toFixed(2)}%
              </span>
            </div>
            <div className="kpi kpi-desktop-only">
              <span className="kpi-label">VOL</span>
              <span className="kpi-val">
                {sessionVol >= 1_000_000
                  ? `${(sessionVol / 1_000_000).toFixed(2)}M`
                  : sessionVol >= 1000
                  ? `${(sessionVol / 1000).toFixed(1)}K`
                  : sessionVol.toFixed(1)}
              </span>
            </div>
            <div className="kpi kpi-desktop-only">
              <span className="kpi-label">CVD</span>
              <span
                className={`kpi-val ${
                  (lastBar?.cumDelta ?? 0) >= 0 ? 'bull-text' : 'bear-text'
                }`}
              >
                {(lastBar?.cumDelta ?? 0) >= 0 ? '+' : ''}
                {Math.abs(lastBar?.cumDelta ?? 0) >= 1000
                  ? `${((lastBar?.cumDelta ?? 0) / 1000).toFixed(1)}K`
                  : (lastBar?.cumDelta ?? 0).toFixed(1)}
              </span>
            </div>
          </div>
        </div>

        <div className="header-controls">
          <div className="btn-group">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                className={`tb-btn ${timeframe === tf ? 'active' : ''}`}
                onClick={() => setTimeframe(tf)}
              >
                {tf}
              </button>
            ))}
          </div>

          {/* Clean View Presets */}
          <div className="btn-group">
            <button
              type="button"
              className={`tb-btn ${preset === 'footprint' ? 'active' : ''}`}
              onClick={() => applyPreset('footprint')}
            >
              Footprint
            </button>
            <button
              type="button"
              className={`tb-btn ${preset === 'heatmap' ? 'active' : ''}`}
              onClick={() => applyPreset('heatmap')}
            >
              Heatmap + Bubbles
            </button>
            <button
              type="button"
              className={`tb-btn ${preset === 'amtGex' ? 'active' : ''}`}
              onClick={() => applyPreset('amtGex')}
            >
              AMT + GEX
            </button>
          </div>

          {/* Footprint Sub-mode (only relevant when clusters active) */}
          {showClusters && (
            <div className="btn-group">
              <button
                type="button"
                className={`tb-btn ${mode === 'bidAsk' ? 'active' : ''}`}
                onClick={() => setMode('bidAsk')}
              >
                Bid×Ask
              </button>
              <button
                type="button"
                className={`tb-btn ${mode === 'volume' ? 'active' : ''}`}
                onClick={() => setMode('volume')}
              >
                Vol
              </button>
              <button
                type="button"
                className={`tb-btn ${mode === 'delta' ? 'active' : ''}`}
                onClick={() => setMode('delta')}
              >
                Delta
              </button>
            </div>
          )}

          {/* Aggregation Step */}
          <div className="btn-group" title="Cluster Price Step">
            <span className="group-label">STEP</span>
            {STEP_MULTIPLIERS.map((m) => (
              <button
                key={m}
                type="button"
                className={`tb-btn ${stepMult === m ? 'active' : ''}`}
                onClick={() => setStepMult(m)}
              >
                {(instrument.defaultPriceStep * m).toFixed(
                  instrument.defaultPriceStep * m < 1 ? 2 : 1
                )}
              </button>
            ))}
          </div>

          {/* Direct GEX Toggle */}
          <button
            type="button"
            className={`tb-btn btn-bordered ${showGex ? 'active' : ''}`}
            onClick={() => {
              setPreset('custom');
              setShowGex((v) => !v);
            }}
            title="Перемикач рівнів гамми опціонів (GEX Call Wall, Put Wall, Zero Gamma Flip, GEX Profile)"
          >
            <Activity size={12} className={showGex ? 'text-emerald-400' : ''} />
            <span style={{ fontWeight: 600 }}>GEX</span>
          </button>

          {/* Layers Popover */}
          <div className="layers-popover-wrap">
            <button
              type="button"
              className={`tb-btn btn-bordered ${layersOpen ? 'active' : ''}`}
              onClick={() => setLayersOpen((o) => !o)}
            >
              <Layers size={12} />
              <span>Layers</span>
            </button>
            {layersOpen && (
              <div className="layers-popover">
                {[
                  { label: 'Footprint Clusters', val: showClusters, set: setShowClusters },
                  { label: 'Volume Profile (POC/VA)', val: showVP, set: setShowVP },
                  { label: 'Bid/Ask Imbalances', val: showImbalances, set: setShowImbalances },
                  { label: 'Liquidity Heatmap (Sizes)', val: showHeatmap, set: setShowHeatmap },
                  { label: 'Open Order & Trade Bubbles', val: showBubbles, set: setShowBubbles },
                  { label: 'AMT (IB, VWAP, nPOC)', val: showAmt, set: setShowAmt },
                  { label: 'GEX (Call/Put Wall, ZG)', val: showGex, set: setShowGex },
                  { label: 'Delta & CVD Sub-chart', val: showCvd, set: setShowCvd },
                ].map((item) => (
                  <label key={item.label} className="layer-check">
                    <input
                      type="checkbox"
                      checked={item.val}
                      onChange={(e) => {
                        setPreset('custom');
                        item.set(e.target.checked);
                      }}
                    />
                    <span>{item.label}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          {/* Replay / Sim toggle when market is closed */}
          {(marketState === 'CLOSED' || forceSim) && (
            <button
              type="button"
              className={`tb-btn btn-bordered ${forceSim ? 'active' : ''}`}
              onClick={() => setForceSim((v) => !v)}
              title="Toggle Practice Replay Simulator"
            >
              <Play size={12} />
              <span>{forceSim ? 'Stop Replay' : 'Replay'}</span>
            </button>
          )}

          {/* Settings */}
          <button
            type="button"
            className="tb-btn btn-bordered"
            onClick={() => setSettingsOpen(true)}
            title="Data Feed & API Settings"
          >
            <Settings size={13} />
          </button>

          {/* Status Pill */}
          <div
            className={`status-pill ${
              marketState === 'CLOSED' ? 'closed' : status
            }`}
            title={statusNote}
          >
            <Radio size={12} />
            <span>
              {marketState === 'CLOSED'
                ? 'MARKET CLOSED'
                : status === 'live'
                ? instrument.source === 'yahoo'
                  ? 'LIVE US'
                  : 'LIVE 24/7'
                : status === 'simulated'
                ? 'REPLAY SIM'
                : status === 'connecting'
                ? 'CONNECTING'
                : 'RECONNECTING'}
            </span>
          </div>
        </div>
      </header>

      {/* Actionable Executive Trade Bias Banner */}
      <div className="trade-bias-strip">
        <div className="bias-badge-group">
          <span className="bias-label">BIAS:</span>
          <span
            className={`bias-tag ${
              amt.marketState === 'IMBALANCED_UP'
                ? 'bull'
                : amt.marketState === 'IMBALANCED_DOWN'
                ? 'bear'
                : 'neutral'
            }`}
          >
            <span className="bias-txt-desktop">
              {amt.marketState === 'IMBALANCED_UP'
                ? '▲ BULLISH INITIATIVE (LOOK FOR PULLBACK LONGS)'
                : amt.marketState === 'IMBALANCED_DOWN'
                ? '▼ BEARISH INITIATIVE (LOOK FOR RALLY SHORTS)'
                : '◆ RANGE / ROTATION (FADE VALUE EDGES: VAH ↔ VAL)'}
            </span>
            <span className="bias-txt-mobile">
              {amt.marketState === 'IMBALANCED_UP'
                ? '▲ BULLISH'
                : amt.marketState === 'IMBALANCED_DOWN'
                ? '▼ BEARISH'
                : '◆ RANGE'}
            </span>
          </span>
        </div>
        <div className="bias-context">
          <span className="context-item">
            POC: <b>{vp.pocPrice > 0 ? vp.pocPrice.toFixed(instrument.priceDecimals) : '—'}</b>
          </span>
          <span className="context-item">
            VWAP: <b>{amt.currentVwap > 0 ? amt.currentVwap.toFixed(instrument.priceDecimals) : '—'}</b>
          </span>
          <span className="context-item bias-regime-desktop">
            REGIME: <b>{gex ? (gex.regime === 'POSITIVE_GAMMA' ? '+GAMMA' : '-GAMMA') : '—'}</b>
          </span>
        </div>
      </div>

      {/* Live Scalper Execution Table */}
      <div className={`scalp-board-wrap ${mobileTab === 'setups' ? 'mobile-visible-full' : 'mobile-docked'}`}>
        <ScalpAdvisorPanel board={scalpBoard} instrument={instrument} />
      </div>

      <main className={`terminal-grid-pro ${mobileTab === 'setups' ? 'mobile-hidden' : ''}`}>
        <section className={`chart-area panel ${mobileTab === 'chart' ? 'mobile-active' : 'mobile-hidden'}`}>
          <FootprintChart
            bars={bars}
            book={book}
            heatmapCols={heatmapCols}
            bubbles={bubbles}
            vp={vp}
            amt={amt}
            gex={gex}
            instrument={instrument}
            priceStep={priceStep}
            mode={mode}
            showClusters={showClusters}
            showVolumeProfile={showVP}
            showImbalances={showImbalances}
            showCvd={showCvd}
            showHeatmap={showHeatmap}
            showBubbles={showBubbles}
            showAmt={showAmt}
            showGex={showGex}
          />
        </section>

        <div className={`mobile-panel-wrap ${mobileTab === 'dom' ? 'mobile-active' : 'mobile-hidden'}`}>
          <DomPanel book={book} instrument={instrument} marketState={marketState} />
        </div>
        <div className={`mobile-panel-wrap ${mobileTab === 'tape' ? 'mobile-active' : 'mobile-hidden'}`}>
          <SmartTapePanel trades={trades} instrument={instrument} marketState={marketState} />
        </div>
        <div className={`mobile-panel-wrap ${mobileTab === 'amtGex' ? 'mobile-active' : 'mobile-hidden'}`}>
          <AmtGexPanel
            amt={amt}
            vp={vp}
            gex={gex}
            heatmapCols={heatmapCols}
            lastPrice={lastPrice}
            instrument={instrument}
          />
        </div>
      </main>

      {/* Mobile Bottom Navigation Bar (Visible on mobile/tablets <= 960px) */}
      <nav className="mobile-tab-bar" aria-label="Mobile Navigation">
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === 'chart' ? 'active' : ''}`}
          onClick={() => setMobileTab('chart')}
        >
          <TrendingUp size={16} />
          <span>Графік</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === 'setups' ? 'active' : ''}`}
          onClick={() => setMobileTab('setups')}
        >
          <Zap size={16} />
          <span>Сетапи</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === 'dom' ? 'active' : ''}`}
          onClick={() => setMobileTab('dom')}
        >
          <Layers size={16} />
          <span>Стакан</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === 'tape' ? 'active' : ''}`}
          onClick={() => setMobileTab('tape')}
        >
          <Radio size={16} />
          <span>Стрічка</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === 'amtGex' ? 'active' : ''}`}
          onClick={() => setMobileTab('amtGex')}
        >
          <Activity size={16} />
          <span>GEX</span>
        </button>
      </nav>

      {settingsOpen && (
        <FeedSettingsModal
          polygonKey={polygonKey}
          onSave={(k) => {
            localStorage.setItem('qf_polygon_key', k);
            setPolygonKey(k);
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
};

export default App;
