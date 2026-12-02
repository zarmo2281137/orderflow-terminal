import type {
  ConnectionStatus,
  FootprintBar,
  HeatmapColumn,
  Instrument,
  OrderBookLevel,
  OrderBookState,
  OrderBubble,
  Timeframe,
  TradeTick,
} from '../types/market';
import { quantizePrice, TIMEFRAME_MS } from './instruments';
import { applyTradeToBar, synthesizeBarClusters } from './orderflowEngine';

export interface FeedCallbacks {
  onBars: (bars: FootprintBar[]) => void;
  onOrderBook: (book: OrderBookState | null) => void;
  onTrades: (trades: TradeTick[]) => void;
  onHeatmap: (cols: HeatmapColumn[]) => void;
  onBubbles: (bubbles: OrderBubble[]) => void;
  onStatus: (status: ConnectionStatus, note?: string) => void;
  onMarketState?: (state: 'LIVE' | 'CLOSED' | 'SIMULATED') => void;
}

export class MarketFeedManager {
  private ws: WebSocket | null = null;
  private simTimer: number | null = null;
  private pollTimer: number | null = null;
  private disposed = false;

  private bars: FootprintBar[] = [];
  private trades: TradeTick[] = [];
  private heatmapCols: HeatmapColumn[] = [];
  private bubbles: OrderBubble[] = [];
  private bubbleBuckets = new Map<
    number,
    { buyVol: number; sellVol: number; sumPriceVol: number; totalVol: number }
  >();

  private instrument: Instrument;
  private timeframe: Timeframe;
  private priceStep: number;
  private forceSim: boolean;
  private polygonKey: string;
  private callbacks: FeedCallbacks;

  private simPrice: number;
  private simTrend = 0;
  private lastHeatmapEmit = 0;

  constructor(
    instrument: Instrument,
    timeframe: Timeframe,
    priceStep: number,
    callbacks: FeedCallbacks,
    options?: { forceSim?: boolean; polygonKey?: string }
  ) {
    this.instrument = instrument;
    this.timeframe = timeframe;
    this.priceStep = priceStep;
    this.callbacks = callbacks;
    this.forceSim = options?.forceSim ?? false;
    this.polygonKey = options?.polygonKey?.trim() ?? '';
    this.simPrice = instrument.basePrice;
  }

  public start(): void {
    this.disposed = false;
    if (this.forceSim) {
      this.startSimulatorFeed('Practice / Replay Simulator');
      return;
    }
    if (this.instrument.source === 'binance' && this.instrument.binanceSymbol) {
      this.startBinanceFeed(this.instrument.binanceSymbol);
    } else if (this.instrument.source === 'yahoo' && this.instrument.yahooSymbol) {
      this.startYahooFeed(this.instrument.yahooSymbol);
    } else {
      this.startSimulatorFeed();
    }
  }

  public stop(): void {
    this.disposed = true;
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
    if (this.simTimer !== null) {
      window.clearInterval(this.simTimer);
      this.simTimer = null;
    }
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private seedHeatmapAndBubblesFromBars(bars: FootprintBar[]): void {
    const cols: HeatmapColumn[] = [];
    const bubbles: OrderBubble[] = [];
    const avgVol =
      bars.reduce((a, b) => a + b.volume, 0) / Math.max(1, bars.length);

    const sessionLow = Math.min(...bars.map((b) => b.low));
    const sessionHigh = Math.max(...bars.map((b) => b.high));
    const qSessionLow = quantizePrice(sessionLow - this.priceStep * 8, this.priceStep);
    const qSessionHigh = quantizePrice(sessionHigh + this.priceStep * 8, this.priceStep);

    // Build persistent institutional resting walls above & below current price
    const persistentWalls = new Map<number, number>();
    const isLiveBinance = this.instrument.source === 'binance';
    let idxCounter = 0;
    for (let p = qSessionLow; p <= qSessionHigh + this.priceStep * 0.001; p += this.priceStep) {
      const qp = quantizePrice(p, this.priceStep);
      idxCounter++;
      if (isLiveBinance) {
        // For live Binance L2 feeds (PAXGUSDT, BTCUSDT), only seed sparse round-number anchor walls
        // so real L2 depth walls stand out clearly without clutter
        if (Math.round(qp) % 5 === 0) {
          persistentWalls.set(qp, avgVol * (0.45 + Math.random() * 0.55));
        }
      } else if (idxCounter % 3 === 0 || Math.round(qp) % 5 === 0) {
        persistentWalls.set(qp, avgVol * (0.55 + Math.random() * 0.75));
      } else {
        persistentWalls.set(qp, avgVol * (0.12 + Math.random() * 0.18));
      }
    }

    for (const bar of bars) {
      const levels = new Map<number, number>();

      for (let p = qSessionLow; p <= qSessionHigh + this.priceStep * 0.001; p += this.priceStep) {
        const qp = quantizePrice(p, this.priceStep);
        const cell = bar.clusters.get(qp);
        const wallLiq = persistentWalls.get(qp) ?? 0;

        // If price traded through a resting wall, reduce it slightly
        if (qp >= bar.low && qp <= bar.high && wallLiq > 0) {
          persistentWalls.set(qp, wallLiq * 0.72);
        }

        const baseLiq = cell ? cell.totalVol * 1.15 : avgVol * 0.05;
        const totalLiq = baseLiq + wallLiq;
        if (totalLiq > avgVol * 0.08) {
          levels.set(qp, totalLiq);
        }

      }
      cols.push({ time: bar.time, levels });

      // Seed 30-second net-delta bubbles along the bar's price path
      const tfMs = TIMEFRAME_MS[this.timeframe];
      const subCount = Math.min(10, Math.max(2, Math.floor(tfMs / 30_000)));
      const barCells = Array.from(bar.clusters.values());
      for (let s = 0; s < subCount; s++) {
        const subTime = bar.time + Math.floor((s / subCount) * tfMs);
        const frac = s / Math.max(1, subCount - 1);
        const interpPrice = bar.open + (bar.close - bar.open) * frac;
        const cell = barCells[s % Math.max(1, barCells.length)];
        const netDiff = cell ? cell.askVol - cell.bidVol : bar.delta / subCount;
        const absDiff = Math.abs(netDiff);
        if (absDiff > 0) {
          bubbles.push({
            id: `seed-${subTime}-${s}`,
            time: subTime,
            price: quantizePrice(
              Math.min(bar.high, Math.max(bar.low, interpPrice)),
              this.priceStep
            ),
            size: absDiff,
            side: netDiff >= 0 ? 'buy' : 'sell',
            isWhale: absDiff >= this.instrument.whaleThreshold,
          });
        }
      }
    }

    this.heatmapCols = cols;
    this.bubbles = bubbles;
    this.callbacks.onHeatmap([...this.heatmapCols]);
    this.callbacks.onBubbles([...this.bubbles]);
  }

  private updateHeatmapWithBook(
    bids: OrderBookLevel[],
    asks: OrderBookLevel[],
    allBids?: [string, string][],
    allAsks?: [string, string][]
  ): void {
    const lastBar = this.bars[this.bars.length - 1];
    if (!lastBar) return;

    // Preserve any far-away historical levels (or carry forward from previous bar) and overlay fresh deep order book buckets
    const prevCol =
      this.heatmapCols.find((c) => c.time === lastBar.time) ??
      this.heatmapCols[this.heatmapCols.length - 1];
    const levels = new Map<number, number>(prevCol ? prevCol.levels : []);

    const bidSource = allBids
      ? allBids.map(([p, q]) => ({ price: parseFloat(p), size: parseFloat(q) }))
      : bids;
    const askSource = allAsks
      ? allAsks.map(([p, q]) => ({ price: parseFloat(p), size: parseFloat(q) }))
      : asks;

    const bucketTotals = new Map<number, number>();
    for (const b of bidSource) {
      const qp = quantizePrice(b.price, this.priceStep);
      bucketTotals.set(qp, (bucketTotals.get(qp) ?? 0) + b.size);
    }
    for (const a of askSource) {
      const qp = quantizePrice(a.price, this.priceStep);
      bucketTotals.set(qp, (bucketTotals.get(qp) ?? 0) + a.size);
    }
    for (const [qp, sz] of bucketTotals.entries()) {
      // Scale derived book size up if historical bar volume is much larger (e.g. QQQ/SPY shares)
      const prevLiq = levels.get(qp) ?? 0;
      levels.set(qp, Math.max(sz, prevLiq * 0.85));
    }

    const existingIdx = this.heatmapCols.findIndex((c) => c.time === lastBar.time);
    if (existingIdx >= 0) {
      this.heatmapCols[existingIdx] = { time: lastBar.time, levels };
    } else {
      this.heatmapCols = [...this.heatmapCols.slice(-59), { time: lastBar.time, levels }];
    }

    const now = Date.now();
    if (now - this.lastHeatmapEmit >= 500) {
      this.lastHeatmapEmit = now;
      this.callbacks.onHeatmap([...this.heatmapCols]);
    }
  }

  private async startYahooFeed(yahooSym: string): Promise<void> {
    this.callbacks.onStatus('connecting');
    // Always fetch 5d so weekend/pre-market sessions still have the last real trading session bars
    const range = '5d';

    const fetchChart = async (): Promise<{
      bars: FootprintBar[];
      marketState: string;
      isOpen: boolean;
      livePrice: number | null;
    }> => {
      const res = await fetch(
        `/api/yahoo/chart?symbol=${encodeURIComponent(yahooSym)}&interval=${encodeURIComponent(
          this.timeframe
        )}&range=${range}&_t=${Date.now()}`,
        { cache: 'no-store' }
      );
      if (!res.ok) throw new Error('Yahoo proxy error');
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) throw new Error('Empty Yahoo result');

      const meta = result.meta ?? {};
      const regularMarketTime = Number(meta.regularMarketTime ?? 0);
      const secondsSinceLastTrade = regularMarketTime > 0 ? Date.now() / 1000 - regularMarketTime : Infinity;
      const rawMarketState: string = meta.marketState ?? '';
      const isOpen =
        rawMarketState === 'REGULAR' ||
        rawMarketState === 'PRE' ||
        rawMarketState === 'POST' ||
        secondsSinceLastTrade < 20 * 60;
      const marketState = rawMarketState || (isOpen ? 'REGULAR' : 'CLOSED');
      const livePrice =
        typeof meta.regularMarketPrice === 'number' && Number.isFinite(meta.regularMarketPrice)
          ? meta.regularMarketPrice
          : null;

      const timestamps: number[] = result.timestamp ?? [];
      const quote = result.indicators?.quote?.[0] ?? {};
      const opens: number[] = quote.open ?? [];
      const highs: number[] = quote.high ?? [];
      const lows: number[] = quote.low ?? [];
      const closes: number[] = quote.close ?? [];
      const volumes: number[] = quote.volume ?? [];

      const parsed: FootprintBar[] = [];
      let cumDelta = 0;

      for (let i = 0; i < timestamps.length; i++) {
        const o = opens[i];
        const h = highs[i];
        const l = lows[i];
        const c = closes[i];
        if (o == null || h == null || l == null || c == null || !Number.isFinite(c)) {
          continue;
        }
        const rawVol =
          volumes[i] && volumes[i] > 0 ? volumes[i] : this.instrument.whaleThreshold * 12;
        const rangeBar = Math.max(this.instrument.tickSize, h - l);
        const closePos = (c - l) / rangeBar;
        const buyVol = rawVol * (0.35 + 0.35 * closePos);

        const bar = synthesizeBarClusters(
          timestamps[i] * 1000,
          o,
          h,
          l,
          c,
          rawVol,
          buyVol,
          this.priceStep,
          cumDelta
        );
        cumDelta = bar.cumDelta;
        parsed.push(bar);
      }
      if (livePrice !== null && parsed.length > 0) {
        const last = parsed[parsed.length - 1];
        last.close = livePrice;
        if (livePrice > last.high) last.high = livePrice;
        if (livePrice < last.low) last.low = livePrice;
      }
      return { bars: parsed.slice(-55), marketState, isOpen, livePrice };
    };

    try {
      const { bars: initialBars, marketState, isOpen, livePrice } = await fetchChart();
      if (this.disposed || initialBars.length === 0) {
        if (!this.disposed) this.startSimulatorFeed('Yahoo returned empty bars — Simulator');
        return;
      }

      this.bars = initialBars;
      this.simPrice = livePrice ?? initialBars[initialBars.length - 1].close;
      this.callbacks.onBars([...this.bars]);
      this.seedHeatmapAndBubblesFromBars(this.bars);

      if (!isOpen) {
        // Weekend / Market Closed: show real last session data honestly, NO fake ticks!
        this.callbacks.onMarketState?.('CLOSED');
        this.callbacks.onStatus(
          'simulated',
          `${yahooSym} Market Closed (${marketState}) — Showing Last Session`
        );
        this.callbacks.onOrderBook(null);
        this.callbacks.onTrades([]);
        return;
      }

      this.callbacks.onMarketState?.('LIVE');
      this.callbacks.onStatus('live', `Yahoo ${marketState} (${yahooSym})`);
      this.emitDerivedBook(this.simPrice);

      // Optional Polygon.io live WebSocket if user configured a key
      if (this.polygonKey && !yahooSym.includes('=')) {
        this.connectPolygonWs(yahooSym, this.polygonKey);
      }

      // Poll Yahoo every 1.5s during open session for fast candle & DOM updates
      this.pollTimer = window.setInterval(async () => {
        if (this.disposed) return;
        try {
          const fresh = await fetchChart();
          if (this.disposed || fresh.bars.length === 0) return;
          const nextPrice = fresh.livePrice ?? fresh.bars[fresh.bars.length - 1].close;
          const prevPrice = this.simPrice;
          this.simPrice = nextPrice;
          this.bars = fresh.bars;
          this.callbacks.onBars([...this.bars]);
          this.emitDerivedBook(nextPrice);

          // Emit a live trade tick on price change so T&S tape & 30s bubbles update in real-time
          if (nextPrice !== prevPrice) {
            const side = nextPrice >= prevPrice ? 'buy' : 'sell';
            const size = this.randomSimSize(Math.random() < 0.15);
            this.ingestTrade({
              id: `yh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              time: Date.now(),
              price: nextPrice,
              size,
              side,
              isWhale: size >= this.instrument.whaleThreshold,
            });
          }
        } catch {
          // Keep existing bars on transient poll error
        }
      }, 1500);
    } catch {
      if (!this.disposed) {
        this.startSimulatorFeed('Yahoo unreachable — using Simulator');
      }
    }
  }

  private connectPolygonWs(symbol: string, apiKey: string): void {
    try {
      const ws = new WebSocket('wss://socket.polygon.io/stocks');
      this.ws = ws;
      ws.onopen = () => {
        ws.send(JSON.stringify({ action: 'auth', params: apiKey }));
        ws.send(JSON.stringify({ action: 'subscribe', params: `T.${symbol},Q.${symbol}` }));
      };
      ws.onmessage = (ev) => {
        if (this.disposed) return;
        try {
          const arr = JSON.parse(ev.data);
          if (!Array.isArray(arr)) return;
          for (const msg of arr) {
            if (msg.ev === 'T') {
              const price = Number(msg.p);
              const size = Number(msg.s);
              const time = Number(msg.t);
              this.ingestTrade({
                id: `poly-${time}-${Math.random().toString(36).slice(2, 6)}`,
                time,
                price,
                size,
                side: price >= this.simPrice ? 'buy' : 'sell',
                isWhale: size >= this.instrument.whaleThreshold,
              });
              this.simPrice = price;
            }
          }
        } catch {
          // ignore
        }
      };
    } catch {
      // ignore
    }
  }

  private async startBinanceFeed(binanceSym: string): Promise<void> {
    this.callbacks.onStatus('connecting');
    const upperSym = binanceSym.toUpperCase();

    try {
      const [klinesRes, depthRes, tradesRes] = await Promise.all([
        fetch(
          `https://api.binance.com/api/v3/klines?symbol=${upperSym}&interval=${this.timeframe}&limit=45`
        ),
        fetch(`https://api.binance.com/api/v3/depth?symbol=${upperSym}&limit=500`),
        fetch(`https://api.binance.com/api/v3/aggTrades?symbol=${upperSym}&limit=60`),
      ]);

      if (!klinesRes.ok || !depthRes.ok || !tradesRes.ok) {
        throw new Error('Binance REST returned non-200');
      }

      if (this.disposed) return;

      const klinesData: any[][] = await klinesRes.json();
      const depthData: { bids: [string, string][]; asks: [string, string][] } =
        await depthRes.json();
      const tradesData: any[] = await tradesRes.json();

      let cumDelta = 0;
      this.bars = klinesData.map((k) => {
        const time = Number(k[0]);
        const open = parseFloat(k[1]);
        const high = parseFloat(k[2]);
        const low = parseFloat(k[3]);
        const close = parseFloat(k[4]);
        const volume = parseFloat(k[5]);
        const buyVol = parseFloat(k[9]);
        const bar = synthesizeBarClusters(
          time,
          open,
          high,
          low,
          close,
          volume,
          buyVol,
          this.priceStep,
          cumDelta
        );
        cumDelta = bar.cumDelta;
        return bar;
      });

      this.callbacks.onBars([...this.bars]);
      this.seedHeatmapAndBubblesFromBars(this.bars);
      this.emitBinanceDepth(depthData.bids, depthData.asks);

      this.trades = tradesData
        .slice()
        .reverse()
        .map((t) => {
          const size = parseFloat(t.q);
          return {
            id: String(t.a),
            time: Number(t.T),
            price: parseFloat(t.p),
            size,
            side: t.m ? 'sell' : 'buy',
            isWhale: size >= this.instrument.whaleThreshold,
          };
        });
      this.callbacks.onTrades([...this.trades]);

      const streamUrl = `wss://stream.binance.com:9443/stream?streams=${binanceSym}@aggTrade/${binanceSym}@depth20@100ms`;
      const ws = new WebSocket(streamUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (!this.disposed) {
          this.callbacks.onMarketState?.('LIVE');
          this.callbacks.onStatus('live', 'Binance 24/7 Live L2 + Ticks');
        }
      };

      ws.onmessage = (ev) => {
        if (this.disposed) return;
        try {
          const msg = JSON.parse(ev.data);
          const stream: string = msg.stream ?? '';
          const data = msg.data;
          if (!data) return;

          if (stream.endsWith('@aggTrade')) {
            const price = parseFloat(data.p);
            const size = parseFloat(data.q);
            const time = Number(data.T);
            const side: 'buy' | 'sell' = data.m ? 'sell' : 'buy';

            this.ingestTrade({
              id: `${data.a}-${time}`,
              time,
              price,
              size,
              side,
              isWhale: size >= this.instrument.whaleThreshold,
            });
          } else if (stream.includes('@depth20')) {
            this.emitBinanceDepth(data.bids, data.asks);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onerror = () => {
        if (!this.disposed) {
          this.stop();
          this.startSimulatorFeed('Binance WS unavailable — using Simulator');
        }
      };

      ws.onclose = () => {
        if (!this.disposed) {
          this.callbacks.onStatus('error', 'Stream closed');
        }
      };
    } catch {
      if (!this.disposed) {
        this.startSimulatorFeed('Binance unreachable — using Simulator');
      }
    }
  }

  private emitBinanceDepth(rawBids: [string, string][], rawAsks: [string, string][]): void {
    let bidTotal = 0;
    const bids: OrderBookLevel[] = rawBids.slice(0, 18).map(([p, q]) => {
      const size = parseFloat(q);
      bidTotal += size;
      return { price: parseFloat(p), size, total: bidTotal };
    });

    let askTotal = 0;
    const asks: OrderBookLevel[] = rawAsks.slice(0, 18).map(([p, q]) => {
      const size = parseFloat(q);
      askTotal += size;
      return { price: parseFloat(p), size, total: askTotal };
    });

    const bestBid = bids[0]?.price ?? 0;
    const bestAsk = asks[0]?.price ?? 0;
    const midPrice = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : bestBid || bestAsk;
    const spread = bestBid && bestAsk ? Math.max(0, bestAsk - bestBid) : 0;

    this.callbacks.onOrderBook({
      bids,
      asks,
      midPrice,
      spread,
      lastUpdate: Date.now(),
    });
    this.updateHeatmapWithBook(bids, asks, rawBids, rawAsks);
  }

  private ingestTrade(tick: TradeTick): void {
    this.trades = [tick, ...this.trades].slice(0, 120);
    this.callbacks.onTrades(this.trades);

    const tfMs = TIMEFRAME_MS[this.timeframe];
    const barTime = Math.floor(tick.time / tfMs) * tfMs;
    const lastBar = this.bars[this.bars.length - 1];

    if (!lastBar || barTime > lastBar.time) {
      const prevCumDelta = lastBar ? lastBar.cumDelta : 0;
      const open = lastBar ? lastBar.close : tick.price;
      const newBar = synthesizeBarClusters(
        barTime,
        open,
        Math.max(open, tick.price),
        Math.min(open, tick.price),
        tick.price,
        0,
        0,
        this.priceStep,
        prevCumDelta
      );
      const updated = applyTradeToBar(
        newBar,
        tick.price,
        tick.size,
        tick.side,
        this.priceStep,
        prevCumDelta
      );
      this.bars = [...this.bars.slice(-59), updated];
    } else {
      const prevCumDelta =
        this.bars.length >= 2 ? this.bars[this.bars.length - 2].cumDelta : 0;
      const updated = applyTradeToBar(
        lastBar,
        tick.price,
        tick.size,
        tick.side,
        this.priceStep,
        prevCumDelta
      );
      this.bars = [...this.bars.slice(0, -1), updated];
    }

    // Aggregate into 30-second bubbles: net difference between buy and sell orders
    const bucketTime = Math.floor(tick.time / 30_000) * 30_000;
    const bucket = this.bubbleBuckets.get(bucketTime) ?? {
      buyVol: 0,
      sellVol: 0,
      sumPriceVol: 0,
      totalVol: 0,
    };
    if (tick.side === 'buy') bucket.buyVol += tick.size;
    else bucket.sellVol += tick.size;
    bucket.sumPriceVol += tick.price * tick.size;
    bucket.totalVol += tick.size;
    this.bubbleBuckets.set(bucketTime, bucket);

    // Keep only recent 120 30s buckets
    if (this.bubbleBuckets.size > 120) {
      const oldestKey = this.bubbleBuckets.keys().next().value;
      if (oldestKey !== undefined) this.bubbleBuckets.delete(oldestKey);
    }

    const netDiff = bucket.buyVol - bucket.sellVol;
    const absDiff = Math.abs(netDiff);
    const bubblePrice =
      bucket.totalVol > 0 ? bucket.sumPriceVol / bucket.totalVol : tick.price;
    const bubbleId = `b30s-${bucketTime}`;
    const updatedBubble: OrderBubble = {
      id: bubbleId,
      time: bucketTime,
      price: quantizePrice(bubblePrice, this.priceStep),
      size: absDiff > 0 ? absDiff : bucket.totalVol,
      side: netDiff >= 0 ? 'buy' : 'sell',
      isWhale: absDiff >= this.instrument.whaleThreshold,
    };

    const existingBubbleIdx = this.bubbles.findIndex((b) => b.id === bubbleId);
    if (existingBubbleIdx >= 0) {
      this.bubbles[existingBubbleIdx] = updatedBubble;
      this.bubbles = [...this.bubbles];
    } else {
      this.bubbles = [...this.bubbles.slice(-399), updatedBubble];
    }
    this.callbacks.onBubbles(this.bubbles);

    this.callbacks.onBars(this.bars);
  }

  private startSimulatorFeed(note?: string): void {
    this.callbacks.onMarketState?.('SIMULATED');
    this.callbacks.onStatus('simulated', note ?? 'Order-Flow Simulator');
    const tfMs = TIMEFRAME_MS[this.timeframe];
    const now = Date.now();
    const currentBarStart = Math.floor(now / tfMs) * tfMs;
    const barCount = 42;

    let price = this.instrument.basePrice;
    let cumDelta = 0;
    const histBars: FootprintBar[] = [];

    for (let i = barCount - 1; i >= 0; i--) {
      const t = currentBarStart - i * tfMs;
      const open = price;
      const volScale = this.instrument.whaleThreshold * 8;
      const drift = (Math.random() - 0.49) * this.priceStep * 4.5;
      const close = quantizePrice(open + drift, this.instrument.tickSize);
      const wickUp = Math.random() * this.priceStep * 3.5;
      const wickDown = Math.random() * this.priceStep * 3.5;
      const high = quantizePrice(Math.max(open, close) + wickUp, this.instrument.tickSize);
      const low = quantizePrice(Math.min(open, close) - wickDown, this.instrument.tickSize);
      const volume = volScale * (0.6 + Math.random() * 1.4);
      const bullRatio = close >= open ? 0.52 + Math.random() * 0.16 : 0.32 + Math.random() * 0.16;
      const buyVol = volume * bullRatio;

      const bar = synthesizeBarClusters(
        t,
        open,
        high,
        low,
        close,
        volume,
        buyVol,
        this.priceStep,
        cumDelta
      );
      cumDelta = bar.cumDelta;
      histBars.push(bar);
      price = close;
    }

    this.simPrice = price;
    this.bars = histBars;
    this.callbacks.onBars([...this.bars]);
    this.seedHeatmapAndBubblesFromBars(this.bars);

    const seedTrades: TradeTick[] = [];
    for (let i = 0; i < 40; i++) {
      const side: 'buy' | 'sell' = Math.random() > 0.48 ? 'buy' : 'sell';
      const isWhale = Math.random() > 0.9;
      const size = this.randomSimSize(isWhale);
      seedTrades.push({
        id: `sim-init-${i}`,
        time: now - i * 450,
        price: quantizePrice(
          this.simPrice + (Math.random() - 0.5) * this.priceStep * 2,
          this.instrument.tickSize
        ),
        size,
        side,
        isWhale,
      });
    }
    this.trades = seedTrades;
    this.callbacks.onTrades(this.trades);
    this.emitSimOrderBook();

    this.simTimer = window.setInterval(() => {
      if (this.disposed) return;

      if (Math.random() < 0.08) {
        this.simTrend = (Math.random() - 0.5) * 0.35;
      }

      const side: 'buy' | 'sell' =
        Math.random() < 0.5 + this.simTrend ? 'buy' : 'sell';
      const isWhale = Math.random() > 0.92;
      const size = this.randomSimSize(isWhale);

      const moveSteps = isWhale
        ? (side === 'buy' ? 1 : -1) * (1 + Math.floor(Math.random() * 2))
        : Math.random() < 0.35
        ? side === 'buy'
          ? 1
          : -1
        : 0;

      this.simPrice = quantizePrice(
        Math.max(this.instrument.tickSize, this.simPrice + moveSteps * this.instrument.tickSize),
        this.instrument.tickSize
      );

      this.ingestTrade({
        id: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        time: Date.now(),
        price: this.simPrice,
        size,
        side,
        isWhale,
      });

      this.emitSimOrderBook();
    }, 220);
  }

  private randomSimSize(isWhale: boolean): number {
    const base = this.instrument.whaleThreshold;
    const raw = isWhale
      ? base * (1.1 + Math.random() * 2.2)
      : base * (0.04 + Math.random() * 0.45);
    const factor = Math.pow(10, this.instrument.volDecimals);
    return Math.max(1 / factor, Math.round(raw * factor) / factor);
  }

  private emitDerivedBook(mid: number): void {
    this.simPrice = mid;
    this.emitSimOrderBook();
  }

  private emitSimOrderBook(): void {
    const tick = this.instrument.tickSize;
    const mid = this.simPrice;
    const baseSize = this.instrument.whaleThreshold * 0.8;

    const bids: OrderBookLevel[] = [];
    const asks: OrderBookLevel[] = [];
    let bidTotal = 0;
    let askTotal = 0;

    for (let i = 1; i <= 18; i++) {
      const bidPrice = quantizePrice(mid - i * tick, tick);
      const askPrice = quantizePrice(mid + i * tick, tick);

      const bidWall = Math.round(bidPrice) % 5 === 0 ? 2.6 : 1;
      const askWall = Math.round(askPrice) % 5 === 0 ? 2.6 : 1;

      const factor = Math.pow(10, this.instrument.volDecimals);
      const bSize = Math.round(baseSize * (0.3 + Math.random() * 1.4) * bidWall * factor) / factor;
      const aSize = Math.round(baseSize * (0.3 + Math.random() * 1.4) * askWall * factor) / factor;

      bidTotal += bSize;
      askTotal += aSize;

      bids.push({ price: bidPrice, size: bSize, total: bidTotal });
      asks.push({ price: askPrice, size: aSize, total: askTotal });
    }

    this.callbacks.onOrderBook({
      bids,
      asks,
      midPrice: mid,
      spread: tick * 2,
      lastUpdate: Date.now(),
    });
    this.updateHeatmapWithBook(bids, asks);
  }
}
