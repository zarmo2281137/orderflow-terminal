export type MarketSource = 'binance' | 'yahoo' | 'simulator';

export type Timeframe = '1m' | '5m' | '15m' | '1h';

export type FootprintMode = 'bidAsk' | 'volume' | 'delta';

export interface Instrument {
  symbol: string;
  name: string;
  category: 'US Indices & ETFs' | 'Gold & Futures' | 'Crypto';
  source: MarketSource;
  binanceSymbol?: string;
  yahooSymbol?: string;
  optionsSymbol?: string;
  optionsSource?: 'nasdaq' | 'deribit';
  basePrice: number;
  tickSize: number;
  defaultPriceStep: number;
  priceDecimals: number;
  volDecimals: number;
  whaleThreshold: number;
}

export interface ClusterCell {
  price: number;
  bidVol: number;
  askVol: number;
  totalVol: number;
  delta: number;
}

export interface FootprintBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVol: number;
  sellVol: number;
  delta: number;
  cumDelta: number;
  pocPrice: number;
  clusters: Map<number, ClusterCell>;
}

export interface OrderBookLevel {
  price: number;
  size: number;
  total: number;
}

export interface OrderBookState {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  midPrice: number;
  spread: number;
  lastUpdate: number;
}

export interface TradeTick {
  id: string;
  time: number;
  price: number;
  size: number;
  side: 'buy' | 'sell';
  isWhale: boolean;
}

export interface VolumeProfileResult {
  levels: {
    price: number;
    bidVol: number;
    askVol: number;
    totalVol: number;
    isPoc: boolean;
    inValueArea: boolean;
  }[];
  pocPrice: number;
  vah: number;
  val: number;
  maxVol: number;
  totalVolume: number;
}

export interface HeatmapColumn {
  time: number;
  levels: Map<number, number>; // quantized price -> resting liquidity size
}

export interface OrderBubble {
  id: string;
  time: number;
  price: number;
  size: number;
  side: 'buy' | 'sell';
  isWhale: boolean;
}

export interface VwapPoint {
  time: number;
  vwap: number;
  upper1: number;
  lower1: number;
  upper2: number;
  lower2: number;
}

export interface AmtAnalysis {
  ibHigh: number;
  ibLow: number;
  ibExtHigh15: number;
  ibExtLow15: number;
  vwapPoints: VwapPoint[];
  currentVwap: number;
  poorHigh: number | null;
  poorLow: number | null;
  singlePrints: { low: number; high: number }[];
  nakedPocs: number[];
  marketState: 'BALANCED' | 'IMBALANCED_UP' | 'IMBALANCED_DOWN';
  amtSignal: string;
  stackedImbalances: { time: number; price: number; side: 'buy' | 'sell'; count: number }[];
  absorptions: { time: number; price: number; side: 'buy' | 'sell' }[];
}

export interface GexStrike {
  strike: number;
  callGex: number;
  putGex: number;
  netGex: number;
  callOi: number;
  putOi: number;
}

export interface GexSummary {
  symbol: string;
  source: 'nasdaq-live' | 'deribit-live' | 'model';
  spotPrice: number;
  totalNetGex: number;
  zeroGamma: number;
  callWall: number;
  putWall: number;
  regime: 'POSITIVE_GAMMA' | 'NEGATIVE_GAMMA';
  strikes: GexStrike[];
  lastUpdate: number;
  impliedVolPct?: number;
  expectedMove1d?: number;
  ivUpper1?: number;
  ivLower1?: number;
  ivUpperHalf?: number;
  ivLowerHalf?: number;
}

export type ConnectionStatus = 'connecting' | 'live' | 'simulated' | 'error';
