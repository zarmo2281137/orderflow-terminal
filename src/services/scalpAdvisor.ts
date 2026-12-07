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

export interface PendingSetup {
  id: string;
  grade: 'A+' | 'A' | 'B';
  type: 'REVERSAL_BOUNCE' | 'BREAKOUT_IMPULSE';
  direction: 'LONG' | 'SHORT';
  levelName: string;
  triggerPrice: number;
  condition: string;
  executionTrigger: string;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  riskReward: string;
  distancePct: number;
  distancePts: number;
  status: 'PENDING' | 'TESTING' | 'CONFIRMED' | 'INVALIDATED';
  volumeCriteria: string;
  confluenceReason: string;
}

export interface ScalpReactionBoard {
  marketStatusNote: string;
  primaryBias: string;
  activeSetups: PendingSetup[];
  lastCalculated: number;
}

export function generatePendingSetups(
  lastPrice: number,
  bars: FootprintBar[],
  _book: OrderBookState | null,
  _trades: TradeTick[],
  heatmapCols: HeatmapColumn[],
  vp: VolumeProfileResult,
  amt: AmtAnalysis,
  gex: GexSummary | null,
  instrument: Instrument
): ScalpReactionBoard {
  const dec = instrument.priceDecimals;
  if (!lastPrice || bars.length === 0) {
    return {
      marketStatusNote: 'Очікування ринкових даних…',
      primaryBias: 'NEUTRAL',
      activeSetups: [],
      lastCalculated: Date.now(),
    };
  }

  const setups: PendingSetup[] = [];
  const tick = instrument.tickSize;
  const defStep = instrument.defaultPriceStep;
  const buffer = Math.max(tick * 4, defStep * 1.2);

  // 0. EXTRACT STRONGEST HEATMAP LIQUIDITY WALLS (RESTING LIMIT ORDERS)
  let hmAskWall: { price: number; size: number } | null = null;
  let hmBidWall: { price: number; size: number } | null = null;
  const latestCol = heatmapCols.length > 0 ? heatmapCols[heatmapCols.length - 1] : null;
  if (latestCol && latestCol.levels.size > 0) {
    const minDist = lastPrice * 0.001; // Ignore micro-noise < 0.1% from current price
    for (const [p, sz] of latestCol.levels.entries()) {
      if (p > lastPrice + minDist) {
        if (!hmAskWall || sz > hmAskWall.size) hmAskWall = { price: p, size: sz };
      } else if (p < lastPrice - minDist && p > 0) {
        if (!hmBidWall || sz > hmBidWall.size) hmBidWall = { price: p, size: sz };
      }
    }
  }
  const isLiveL2 = instrument.source === 'binance';

  // 1. ANCHOR MAJOR STRUCTURAL RESISTANCE (Above Current Price)
  // High quality priority: GEX Call Wall, Session VAH, IB High
  let upperLevel = lastPrice + defStep * 6;
  let upperName = 'Опір денного діапазону';
  let upperConfluence = 'Стандартний опір';
  let upperGrade: 'A+' | 'A' | 'B' = 'B';

  const hasCallWall = gex && gex.callWall > lastPrice;
  const hasVah = vp.vah > lastPrice;
  const hasIbHigh = amt.ibHigh > lastPrice;

  if (hasCallWall && hasVah && Math.abs(gex.callWall - vp.vah) / lastPrice < 0.008) {
    // Super-confluence: Call Wall aligned with VAH!
    upperLevel = (gex.callWall + vp.vah) / 2;
    upperName = 'GEX Call Wall + VAH (Подвійний опір)';
    upperConfluence = 'Збіг опціонного бар\'єра Call Wall та межі аукціону VAH';
    upperGrade = 'A+';
  } else if (hasCallWall) {
    upperLevel = gex.callWall;
    upperName = 'GEX Call Wall (Гамма опір)';
    upperConfluence = 'Найбільший відкритий інтерес за Call-опціонами (дилерський бар\'єр)';
    upperGrade = 'A';
  } else if (hasVah) {
    upperLevel = vp.vah;
    upperName = 'VAH (Верхня межа зони вартості)';
    upperConfluence = 'Межа 70% обсягу профілю сесії (Auction Market Theory)';
    upperGrade = 'A';
  } else if (hasIbHigh) {
    upperLevel = amt.ibHigh;
    upperName = 'IB High (Максимум першої години)';
    upperConfluence = 'Initial Balance High американської сесії';
    upperGrade = 'B';
  }

  // 2. ANCHOR MAJOR STRUCTURAL SUPPORT (Below Current Price)
  let lowerLevel = lastPrice - defStep * 6;
  let lowerName = 'Підтримка денного діапазону';
  let lowerConfluence = 'Стандартна підтримка';
  let lowerGrade: 'A+' | 'A' | 'B' = 'B';

  const hasPutWall = gex && gex.putWall < lastPrice && gex.putWall > 0;
  const hasVal = vp.val < lastPrice && vp.val > 0;
  const hasIbLow = amt.ibLow < lastPrice && amt.ibLow > 0;

  if (hasPutWall && hasVal && Math.abs(gex.putWall - vp.val) / lastPrice < 0.008) {
    // Super-confluence: Put Wall aligned with VAL!
    lowerLevel = (gex.putWall + vp.val) / 2;
    lowerName = 'GEX Put Wall + VAL (Подвійна підтримка)';
    lowerConfluence = 'Збіг опціонного бар\'єра Put Wall та межі аукціону VAL';
    lowerGrade = 'A+';
  } else if (hasPutWall) {
    lowerLevel = gex.putWall;
    lowerName = 'GEX Put Wall (Гамма підтримка)';
    lowerConfluence = 'Найбільший відкритий інтерес за Put-опціонами (дилерська підлога)';
    lowerGrade = 'A';
  } else if (hasVal) {
    lowerLevel = vp.val;
    lowerName = 'VAL (Нижня межа зони вартості)';
    lowerConfluence = 'Нижня межа 70% обсягу профілю сесії';
    lowerGrade = 'A';
  } else if (hasIbLow) {
    lowerLevel = amt.ibLow;
    lowerName = 'IB Low (Мінімум першої години)';
    lowerConfluence = 'Initial Balance Low американської сесії';
    lowerGrade = 'B';
  }

  // Confluence boost if Heatmap resting wall or IV Wall aligns with major GEX/AMT level
  if (hmAskWall && Math.abs(hmAskWall.price - upperLevel) / lastPrice < 0.0035) {
    upperGrade = 'A+';
    upperConfluence += ` + Стіна ліквідності Heatmap (${Math.round(hmAskWall.size)})`;
  }
  if (gex?.ivUpper1 && Math.abs(gex.ivUpper1 - upperLevel) / lastPrice < 0.0045) {
    upperGrade = 'A+';
    upperConfluence += ` + IV +1σ Wall (${gex.impliedVolPct ?? 0}%)`;
  }
  if (hmBidWall && Math.abs(hmBidWall.price - lowerLevel) / lastPrice < 0.0035) {
    lowerGrade = 'A+';
    lowerConfluence += ` + Стіна ліквідності Heatmap (${Math.round(hmBidWall.size)})`;
  }
  if (gex?.ivLower1 && Math.abs(gex.ivLower1 - lowerLevel) / lastPrice < 0.0045) {
    lowerGrade = 'A+';
    lowerConfluence += ` + IV -1σ Wall (${gex.impliedVolPct ?? 0}%)`;
  }

  // Primary Center Magnet (POC or VWAP)
  const centerTarget = vp.pocPrice > 0 ? vp.pocPrice : (upperLevel + lowerLevel) / 2;

  // Determine market regime boost
  const isPosGamma = gex ? gex.regime === 'POSITIVE_GAMMA' : true;

  // HELPER FOR STABLE STATUS
  const getStatus = (distPct: number): PendingSetup['status'] => {
    if (distPct > 0.25) return 'PENDING';
    if (distPct > -0.06 && distPct <= 0.25) return 'TESTING';
    return 'CONFIRMED';
  };

  // =========================================================================
  // SETUP 1: REVERSAL SHORT ON TEST OF UPPER RESISTANCE (GEX CW / VAH)
  // =========================================================================
  if (upperLevel > lastPrice) {
    const trigger = Number(upperLevel.toFixed(dec));
    const sl = Number((trigger + buffer * 1.5).toFixed(dec));
    const tp1 = Number(centerTarget.toFixed(dec));
    const tp2 = Number((lowerLevel + buffer).toFixed(dec));
    const risk = Math.max(tick * 3, sl - trigger);
    const reward = Math.max(tick * 3, trigger - tp1);
    const distPts = trigger - lastPrice;
    const distPct = (distPts / lastPrice) * 100;

    setups.push({
      id: 'rev-short-upper',
      grade: isPosGamma ? (upperGrade === 'A+' ? 'A+' : 'A') : 'B',
      type: 'REVERSAL_BOUNCE',
      direction: 'SHORT',
      levelName: upperName,
      triggerPrice: trigger,
      condition: `Очікувати підходу до зони ${trigger.toFixed(dec)}. У зоні потрібне виснаження покупців та захист рівня лімітними айсбергами.`,
      executionTrigger: `Вхід у SHORT на свічці з верхнім гнітом і розворотом дельти у від'ємну зону.`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      distancePts: distPts,
      status: getStatus(distPct),
      volumeCriteria: `Поглинання (Absorption): високий об'єм без зростання ціни вище рівня.`,
      confluenceReason: upperConfluence,
    });
  }

  // =========================================================================
  // SETUP 2: BREAKOUT LONG ON IMPULSE ABOVE UPPER RESISTANCE
  // =========================================================================
  if (upperLevel > lastPrice) {
    const trigger = Number(upperLevel.toFixed(dec));
    const sl = Number((trigger - buffer * 1.2).toFixed(dec));
    const tp1 = Number((trigger + buffer * 3.0).toFixed(dec));
    const tp2 = Number((trigger + buffer * 5.5).toFixed(dec));
    const risk = Math.max(tick * 3, trigger - sl);
    const reward = Math.max(tick * 3, tp1 - trigger);
    const distPts = trigger - lastPrice;
    const distPct = (distPts / lastPrice) * 100;

    setups.push({
      id: 'brk-long-upper',
      grade: !isPosGamma ? 'A+' : 'A',
      type: 'BREAKOUT_IMPULSE',
      direction: 'LONG',
      levelName: upperName,
      triggerPrice: trigger,
      condition: `Пробиття зони ${trigger.toFixed(dec)} повнотілою 5m свічкою без відкату, закриття вище опору.`,
      executionTrigger: `Вхід у LONG на ретесті пробитого рівня зверху при підтвердженні позитивною дельтою.`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      distancePts: distPts,
      status: getStatus(distPct),
      volumeCriteria: `Агресивні ринкові покупки (Delta > 0), кумулятивна дельта (CVD) оновлює максимуми.`,
      confluenceReason: `${upperConfluence} + пробій імпульсу експансії`,
    });
  }

  // =========================================================================
  // SETUP 3: REVERSAL LONG ON TEST OF LOWER SUPPORT (GEX PW / VAL)
  // =========================================================================
  if (lowerLevel < lastPrice) {
    const trigger = Number(lowerLevel.toFixed(dec));
    const sl = Number((trigger - buffer * 1.5).toFixed(dec));
    const tp1 = Number(centerTarget.toFixed(dec));
    const tp2 = Number((upperLevel - buffer).toFixed(dec));
    const risk = Math.max(tick * 3, trigger - sl);
    const reward = Math.max(tick * 3, tp1 - trigger);
    const distPts = lastPrice - trigger;
    const distPct = (distPts / lastPrice) * 100;

    setups.push({
      id: 'rev-long-lower',
      grade: isPosGamma ? (lowerGrade === 'A+' ? 'A+' : 'A') : 'B',
      type: 'REVERSAL_BOUNCE',
      direction: 'LONG',
      levelName: lowerName,
      triggerPrice: trigger,
      condition: `Очікувати тесту підтримки ${trigger.toFixed(dec)}. Зняття локальних мінімумів (Sweep) і повернення вище рівня.`,
      executionTrigger: `Вхід у LONG при поглинанні продажів та розвороті дельти в плюс (Bullish Rejection).`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      distancePts: distPts,
      status: getStatus(distPct),
      volumeCriteria: `Зниження агресії продавців, поява лімітних айсбергів у Bid-стакані.`,
      confluenceReason: lowerConfluence,
    });
  }

  // =========================================================================
  // SETUP 4: BREAKOUT SHORT ON IMPULSE BELOW LOWER SUPPORT
  // =========================================================================
  if (lowerLevel < lastPrice) {
    const trigger = Number(lowerLevel.toFixed(dec));
    const sl = Number((trigger + buffer * 1.2).toFixed(dec));
    const tp1 = Number((trigger - buffer * 3.0).toFixed(dec));
    const tp2 = Number((trigger - buffer * 5.5).toFixed(dec));
    const risk = Math.max(tick * 3, sl - trigger);
    const reward = Math.max(tick * 3, trigger - tp1);
    const distPts = lastPrice - trigger;
    const distPct = (distPts / lastPrice) * 100;

    setups.push({
      id: 'brk-short-lower',
      grade: !isPosGamma ? 'A+' : 'A',
      type: 'BREAKOUT_IMPULSE',
      direction: 'SHORT',
      levelName: lowerName,
      triggerPrice: trigger,
      condition: `Пробиття та закріплення під рівнем ${trigger.toFixed(dec)} великими маркет-продажами.`,
      executionTrigger: `Вхід у SHORT на ретесті рівня знизу, дельта різко від'ємна.`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      distancePts: distPts,
      status: getStatus(distPct),
      volumeCriteria: `Каскад спрацювання Stop Loss лонгістів, розрив ліквідності у стакані.`,
      confluenceReason: `${lowerConfluence} + пробій імпульсу вниз`,
    });
  }

  // =========================================================================
  // SETUP 5: HEATMAP RESTING ASK WALL (LIQUIDITY ABSORPTION / SHORT)
  // =========================================================================
  if (
    hmAskWall &&
    Math.abs(hmAskWall.price - upperLevel) / lastPrice >= 0.002
  ) {
    const trigger = Number(hmAskWall.price.toFixed(dec));
    const sl = Number((trigger + buffer * 1.4).toFixed(dec));
    const tp1 = Number(centerTarget.toFixed(dec));
    const tp2 = Number((lowerLevel + buffer).toFixed(dec));
    const risk = Math.max(tick * 3, sl - trigger);
    const reward = Math.max(tick * 3, trigger - tp1);
    const distPts = trigger - lastPrice;
    const distPct = (distPts / lastPrice) * 100;
    const wallSizeFmt = hmAskWall.size >= 1000 ? `${(hmAskWall.size / 1000).toFixed(1)}K` : hmAskWall.size.toFixed(instrument.volDecimals);

    setups.push({
      id: 'hm-ask-wall',
      grade: isLiveL2 ? 'A' : 'B',
      type: 'REVERSAL_BOUNCE',
      direction: 'SHORT',
      levelName: `Heatmap Ask Стіна (${wallSizeFmt})`,
      triggerPrice: trigger,
      condition: `Підхід ціни до великого скупчення лімітних ордерів на продаж (${wallSizeFmt}) на Heatmap.`,
      executionTrigger: `Вхід у SHORT при поглинанні маркет-покупок (утримання стіни в DOM без проїдання).`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      distancePts: distPts,
      status: getStatus(distPct),
      volumeCriteria: `Великий кластер лімітів на продаж, кульмінація дельти на підході.`,
      confluenceReason: isLiveL2
        ? `Реальний L2 стакан Binance: скупчення лімітних ордерів Ask (${wallSizeFmt})`
        : `Теплова карта ліквідності (магніт ціни та зона лімітного опору)`,
    });
  }

  // =========================================================================
  // SETUP 6: HEATMAP RESTING BID WALL (LIQUIDITY ABSORPTION / LONG)
  // =========================================================================
  if (
    hmBidWall &&
    Math.abs(hmBidWall.price - lowerLevel) / lastPrice >= 0.002
  ) {
    const trigger = Number(hmBidWall.price.toFixed(dec));
    const sl = Number((trigger - buffer * 1.4).toFixed(dec));
    const tp1 = Number(centerTarget.toFixed(dec));
    const tp2 = Number((upperLevel - buffer).toFixed(dec));
    const risk = Math.max(tick * 3, trigger - sl);
    const reward = Math.max(tick * 3, tp1 - trigger);
    const distPts = lastPrice - trigger;
    const distPct = (distPts / lastPrice) * 100;
    const wallSizeFmt = hmBidWall.size >= 1000 ? `${(hmBidWall.size / 1000).toFixed(1)}K` : hmBidWall.size.toFixed(instrument.volDecimals);

    setups.push({
      id: 'hm-bid-wall',
      grade: isLiveL2 ? 'A' : 'B',
      type: 'REVERSAL_BOUNCE',
      direction: 'LONG',
      levelName: `Heatmap Bid Стіна (${wallSizeFmt})`,
      triggerPrice: trigger,
      condition: `Спуск ціни до великого скупчення лімітних ордерів на покупку (${wallSizeFmt}) на Heatmap.`,
      executionTrigger: `Вхід у LONG при поглинанні агресивних продажів об стіну в DOM.`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      distancePts: distPts,
      status: getStatus(distPct),
      volumeCriteria: `Великий кластер лімітів на покупку, позитивна реакція дельти.`,
      confluenceReason: isLiveL2
        ? `Реальний L2 стакан Binance: скупчення лімітних ордерів Bid (${wallSizeFmt})`
        : `Теплова карта ліквідності (магніт ціни та зона лімітної підтримки)`,
    });
  }

  // Sort setups by highest quality grade first (A+ -> A -> B) then by closeness to level
  setups.sort((a, b) => {
    const gradeWeight = { 'A+': 3, 'A': 2, 'B': 1 };
    if (gradeWeight[b.grade] !== gradeWeight[a.grade]) {
      return gradeWeight[b.grade] - gradeWeight[a.grade];
    }
    return Math.abs(a.distancePct) - Math.abs(b.distancePct);
  });

  const primaryBias =
    amt.marketState === 'IMBALANCED_UP'
      ? 'BULLISH'
      : amt.marketState === 'IMBALANCED_DOWN'
      ? 'BEARISH'
      : 'ROTATION';

  const statusNote = `Рівні стабілізовано за GEX та AMT аукціоном (${isPosGamma ? '+GEX низька волатильність' : '-GEX трендовий режим'}). POC магніт: ${centerTarget.toFixed(dec)}.`;

  return {
    marketStatusNote: statusNote,
    primaryBias,
    activeSetups: setups,
    lastCalculated: Date.now(),
  };
}
