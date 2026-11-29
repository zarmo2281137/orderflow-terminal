import type {
  AmtAnalysis,
  FootprintBar,
  GexSummary,
  HeatmapColumn,
  Instrument,
  OrderBookState,
  TradeTick,
  VolumeProfileResult,
} from '../types/market';

export interface ScalpSignal {
  action: 'STRONG LONG' | 'LONG' | 'WAIT' | 'SHORT' | 'STRONG SHORT';
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  riskReward: string;
  confidence: number; // 0..100%
  trigger: string;
  invalidation: string;
  orderFlowScore: number; // -100 to +100
  checklist: {
    rule: string;
    passed: boolean;
    bias: 'BULL' | 'BEAR' | 'NEUTRAL';
  }[];
}

export function generateScalpSetup(
  lastPrice: number,
  bars: FootprintBar[],
  book: OrderBookState | null,
  trades: TradeTick[],
  heatmapCols: HeatmapColumn[],
  vp: VolumeProfileResult,
  amt: AmtAnalysis,
  gex: GexSummary | null,
  instrument: Instrument
): ScalpSignal {
  const dec = instrument.priceDecimals;
  if (!lastPrice || bars.length === 0) {
    return {
      action: 'WAIT',
      entryPrice: 0,
      stopLoss: 0,
      takeProfit1: 0,
      takeProfit2: 0,
      riskReward: '—',
      confidence: 0,
      trigger: 'Awaiting market data feed…',
      invalidation: '—',
      orderFlowScore: 0,
      checklist: [],
    };
  }

  const lastBar = bars[bars.length - 1];
  const cvd = lastBar.cumDelta;
  const delta = lastBar.delta;
  const vwap = amt.currentVwap || lastPrice;
  const poc = vp.pocPrice || lastPrice;
  const vah = vp.vah || lastPrice;
  const val = vp.val || lastPrice;

  let bullPoints = 0;
  let bearPoints = 0;
  const checklist: ScalpSignal['checklist'] = [];

  // 1. AMT Value Area & Price Location
  if (lastPrice >= vwap) {
    bullPoints += 20;
    checklist.push({ rule: 'Ціна вище VWAP (покупці контролюють середню)', passed: true, bias: 'BULL' });
  } else {
    bearPoints += 20;
    checklist.push({ rule: 'Ціна нижче VWAP (продавці контролюють середню)', passed: true, bias: 'BEAR' });
  }

  // 2. Bar Delta & CVD Momentum
  if (delta > 0 && cvd > 0) {
    bullPoints += 25;
    checklist.push({ rule: 'Кумулятивна дельта (CVD) зростає — активні ринкові покупки', passed: true, bias: 'BULL' });
  } else if (delta < 0 && cvd < 0) {
    bearPoints += 25;
    checklist.push({ rule: 'Кумулятивна дельта (CVD) падає — активні ринкові продажі', passed: true, bias: 'BEAR' });
  } else {
    checklist.push({ rule: 'Дельта / CVD нейтральні або розходяться', passed: false, bias: 'NEUTRAL' });
  }

  // 3. Order Book Pressure (DOM Bid vs Ask ratio)
  if (book && book.bids.length > 0 && book.asks.length > 0) {
    const topBidsVol = book.bids.slice(0, 5).reduce((s, b) => s + b.size, 0);
    const topAsksVol = book.asks.slice(0, 5).reduce((s, a) => s + a.size, 0);
    const total = topBidsVol + topAsksVol;
    const bidRatio = total > 0 ? topBidsVol / total : 0.5;

    if (bidRatio >= 0.58) {
      bullPoints += 20;
      checklist.push({ rule: `Перевага покупців у стакані DOM (${Math.round(bidRatio * 100)}% Bids)`, passed: true, bias: 'BULL' });
    } else if (bidRatio <= 0.42) {
      bearPoints += 20;
      checklist.push({ rule: `Перевага продавців у стакані DOM (${Math.round((1 - bidRatio) * 100)}% Asks)`, passed: true, bias: 'BEAR' });
    } else {
      checklist.push({ rule: 'Баланс заявок у стакані DOM (спред утримується)', passed: true, bias: 'NEUTRAL' });
    }
  }

  // 4. Large Tape Prints (Whale Aggressors)
  const recentWhales = trades.filter((t) => t.isWhale).slice(0, 8);
  if (recentWhales.length > 0) {
    const buyWhales = recentWhales.filter((t) => t.side === 'buy').length;
    const sellWhales = recentWhales.filter((t) => t.side === 'sell').length;
    if (buyWhales > sellWhales) {
      bullPoints += 15;
      checklist.push({ rule: `Великі принти в стрічці (Whales): перевага покупок (${buyWhales} vs ${sellWhales})`, passed: true, bias: 'BULL' });
    } else if (sellWhales > buyWhales) {
      bearPoints += 15;
      checklist.push({ rule: `Великі принти в стрічці (Whales): перевага продажів (${sellWhales} vs ${buyWhales})`, passed: true, bias: 'BEAR' });
    }
  }

  // 5. GEX / Options Gamma Boundary & Heatmap Walls
  const latestHeat = heatmapCols[heatmapCols.length - 1];
  if (latestHeat && latestHeat.levels.size > 0) {
    let askWallVol = 0;
    let bidWallVol = 0;
    for (const [p, sz] of latestHeat.levels.entries()) {
      if (p > lastPrice && sz > askWallVol) askWallVol = sz;
      if (p < lastPrice && sz > bidWallVol) bidWallVol = sz;
    }
    if (askWallVol > bidWallVol * 1.5) {
      checklist.push({ rule: 'Велика лімітна стіна вище ціни на Heatmap (опір)', passed: true, bias: 'BEAR' });
    } else if (bidWallVol > askWallVol * 1.5) {
      checklist.push({ rule: 'Велика лімітна стіна нижче ціни на Heatmap (підтримка)', passed: true, bias: 'BULL' });
    }
  }

  if (gex) {
    if (gex.regime === 'POSITIVE_GAMMA') {
      checklist.push({ rule: '+GEX (Positive Gamma): очікується відбій до POC / VWAP', passed: true, bias: 'NEUTRAL' });
    } else {
      checklist.push({ rule: '-GEX (Negative Gamma): очікується висока волатильність і пробій', passed: true, bias: delta >= 0 ? 'BULL' : 'BEAR' });
      if (delta >= 0) bullPoints += 10;
      else bearPoints += 10;
    }
  }

  // Determine Direction
  const netScore = bullPoints - bearPoints;
  const tick = instrument.tickSize;
  const defStep = instrument.defaultPriceStep;

  let action: ScalpSignal['action'] = 'WAIT';
  let stopLoss = 0;
  let takeProfit1 = 0;
  let takeProfit2 = 0;
  let trigger = '';
  let invalidation = '';
  let confidence = Math.min(95, Math.max(50, 50 + Math.abs(netScore) * 0.5));

  // Minimum stop buffer in price terms (e.g., 2-4 ticks or sub-level)
  const scalpStopDist = Math.max(tick * 4, defStep * 1.5);

  if (netScore >= 35) {
    action = netScore >= 60 ? 'STRONG LONG' : 'LONG';
    // Long setup: Entry at current price, Stop below nearest support / bar low / VWAP
    const rawSl = Math.min(lastBar.low - tick * 2, vwap - tick * 2, lastPrice - scalpStopDist);
    stopLoss = Number(rawSl.toFixed(dec));
    const risk = Math.max(tick * 3, lastPrice - stopLoss);

    // Targets: TP1 = nearest VAH / GEX Wall / 1.5R, TP2 = 2.5R
    const potTp1 = lastPrice < poc ? poc : lastPrice < vah ? vah : lastPrice + risk * 1.5;
    takeProfit1 = Number(Math.max(lastPrice + risk * 1.2, potTp1).toFixed(dec));
    takeProfit2 = Number((lastPrice + risk * 2.5).toFixed(dec));

    trigger = `Вхід у BUY по маркету/на відкаті до VWAP (${vwap.toFixed(dec)}). Захист під лімітними бід-стінами.`;
    invalidation = `Закриття 1m бару нижче ${stopLoss.toFixed(dec)} або різкий сплеск від'ємної дельти.`;
  } else if (netScore <= -35) {
    action = netScore <= -60 ? 'STRONG SHORT' : 'SHORT';
    // Short setup: Entry at current price, Stop above nearest resistance / bar high / VWAP
    const rawSl = Math.max(lastBar.high + tick * 2, vwap + tick * 2, lastPrice + scalpStopDist);
    stopLoss = Number(rawSl.toFixed(dec));
    const risk = Math.max(tick * 3, stopLoss - lastPrice);

    // Targets: TP1 = nearest VAL / POC / 1.5R, TP2 = 2.5R
    const potTp1 = lastPrice > poc ? poc : lastPrice > val ? val : lastPrice - risk * 1.5;
    takeProfit1 = Number(Math.min(lastPrice - risk * 1.2, potTp1).toFixed(dec));
    takeProfit2 = Number((lastPrice - risk * 2.5).toFixed(dec));

    trigger = `Вхід у SELL по маркету/на тесті опору знизу (${vwap.toFixed(dec)}). Захист за лімітними аск-стінами.`;
    invalidation = `Закриття 1m бару вище ${stopLoss.toFixed(dec)} або імпульс покупок по стрічці.`;
  } else {
    action = 'WAIT';
    confidence = 45;
    stopLoss = Number((lastPrice - scalpStopDist).toFixed(dec));
    takeProfit1 = Number((lastPrice + scalpStopDist * 1.5).toFixed(dec));
    takeProfit2 = Number((lastPrice + scalpStopDist * 2.5).toFixed(dec));
    trigger = 'Сигнали розходяться (ринок у балансі біля POC). Чекаємо тесту меж VAH/VAL або сплеску дельти.';
    invalidation = 'Не відкривати позицій у середині балансу без підтвердження стрічки.';
  }

  const risk = Math.abs(lastPrice - stopLoss);
  const reward = Math.abs(takeProfit1 - lastPrice);
  const rrRatio = risk > 0 ? (reward / risk).toFixed(1) : '1.5';

  return {
    action,
    entryPrice: lastPrice,
    stopLoss,
    takeProfit1,
    takeProfit2,
    riskReward: `1 : ${rrRatio}`,
    confidence: Math.round(confidence),
    trigger,
    invalidation,
    orderFlowScore: netScore,
    checklist,
  };
}
