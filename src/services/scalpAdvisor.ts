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
  status: 'PENDING' | 'TRIGGERED' | 'INVALIDATED';
  volumeCriteria: string;
}

export interface ScalpReactionBoard {
  marketStatusNote: string;
  activeSetups: PendingSetup[];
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
      activeSetups: [],
    };
  }

  const setups: PendingSetup[] = [];
  const tick = instrument.tickSize;
  const defStep = instrument.defaultPriceStep;
  const buffer = Math.max(tick * 3, defStep * 0.8);

  // 1. Locate Nearest Major Resistance Above Price
  // Candidates: VAH, GEX Call Wall, IB High, Ask Liquidity Wall
  let upperLevel = vp.vah > lastPrice ? vp.vah : lastPrice + defStep * 4;
  let upperName = 'VAH (Опір зони вартості)';
  if (gex && gex.callWall > lastPrice && (gex.callWall < upperLevel || upperLevel <= lastPrice)) {
    upperLevel = gex.callWall;
    upperName = 'GEX Call Wall (Гамма опір)';
  } else if (amt.ibHigh > lastPrice && amt.ibHigh < upperLevel) {
    upperLevel = amt.ibHigh;
    upperName = 'IB High (Максимум 1-ї години)';
  }

  // Check top Heatmap Ask wall
  const latestCol = heatmapCols[heatmapCols.length - 1];
  if (latestCol) {
    for (const [p, sz] of latestCol.levels.entries()) {
      if (p > lastPrice + buffer && sz > instrument.whaleThreshold * 5) {
        if (p < upperLevel || upperLevel <= lastPrice) {
          upperLevel = p;
          upperName = `Ask Wall (Лімітна стіна ${sz.toFixed(instrument.volDecimals)})`;
          break;
        }
      }
    }
  }

  // 2. Locate Nearest Major Support Below Price
  // Candidates: VAL, GEX Put Wall, IB Low, Bid Liquidity Wall
  let lowerLevel = vp.val < lastPrice && vp.val > 0 ? vp.val : lastPrice - defStep * 4;
  let lowerName = 'VAL (Підтримка зони вартості)';
  if (gex && gex.putWall < lastPrice && gex.putWall > lowerLevel) {
    lowerLevel = gex.putWall;
    lowerName = 'GEX Put Wall (Гамма підтримка)';
  } else if (amt.ibLow < lastPrice && amt.ibLow > lowerLevel) {
    lowerLevel = amt.ibLow;
    lowerName = 'IB Low (Мінімум 1-ї години)';
  }

  // Check top Heatmap Bid wall
  if (latestCol) {
    for (const [p, sz] of latestCol.levels.entries()) {
      if (p < lastPrice - buffer && sz > instrument.whaleThreshold * 5) {
        if (p > lowerLevel) {
          lowerLevel = p;
          lowerName = `Bid Wall (Лімітна стіна ${sz.toFixed(instrument.volDecimals)})`;
          break;
        }
      }
    }
  }

  // Target Magnet between levels (POC / VWAP)
  const meanTarget = amt.currentVwap || vp.pocPrice || (upperLevel + lowerLevel) / 2;

  // SETUP 1: REVERSAL SHORT ON TEST OF UPPER RESISTANCE
  if (upperLevel > lastPrice) {
    const trigger = upperLevel;
    const sl = Number((trigger + buffer * 1.5).toFixed(dec));
    const tp1 = Number(meanTarget.toFixed(dec));
    const tp2 = Number(lowerLevel.toFixed(dec));
    const risk = Math.max(tick * 3, sl - trigger);
    const reward = Math.max(tick * 3, trigger - tp1);
    const distPct = ((trigger - lastPrice) / lastPrice) * 100;

    setups.push({
      id: 'rev-short-upper',
      type: 'REVERSAL_BOUNCE',
      direction: 'SHORT',
      levelName: upperName,
      triggerPrice: trigger,
      condition: `Чекати підходу ціни до ${trigger.toFixed(dec)}. Якщо у стакані з'являється лімітний опір, а свічка закривається тінню зверху.`,
      executionTrigger: `Вхід у SHORT на розвороті дельти (від'ємна дельта при тесті рівня).`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      status: Math.abs(distPct) < 0.08 ? 'TRIGGERED' : 'PENDING',
      volumeCriteria: `Поглинання (Absorption): великий об'єм без просування ціни вище.`,
    });
  }

  // SETUP 2: BREAKOUT LONG ON ABSORPTION & BREAK OF UPPER RESISTANCE
  if (upperLevel > lastPrice) {
    const trigger = upperLevel;
    const sl = Number((trigger - buffer * 1.2).toFixed(dec));
    const tp1 = Number((trigger + (trigger - sl) * 1.8).toFixed(dec));
    const tp2 = Number((trigger + (trigger - sl) * 2.8).toFixed(dec));
    const risk = Math.max(tick * 3, trigger - sl);
    const reward = Math.max(tick * 3, tp1 - trigger);
    const distPct = ((trigger - lastPrice) / lastPrice) * 100;

    setups.push({
      id: 'brk-long-upper',
      type: 'BREAKOUT_IMPULSE',
      direction: 'LONG',
      levelName: upperName,
      triggerPrice: trigger,
      condition: `Якщо лімітну стіну ${trigger.toFixed(dec)} розбирають маркет-покупками, і свічка закривається вище рівня.`,
      executionTrigger: `Вхід у LONG на пробої/ретесті зверху при позитивній дельті.`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      status: 'PENDING',
      volumeCriteria: `Stacked Imbalances: не менше 3 рівнів покупок у кластері або принт Whales.`,
    });
  }

  // SETUP 3: REVERSAL LONG ON TEST OF LOWER SUPPORT
  if (lowerLevel < lastPrice) {
    const trigger = lowerLevel;
    const sl = Number((trigger - buffer * 1.5).toFixed(dec));
    const tp1 = Number(meanTarget.toFixed(dec));
    const tp2 = Number(upperLevel.toFixed(dec));
    const risk = Math.max(tick * 3, trigger - sl);
    const reward = Math.max(tick * 3, tp1 - trigger);
    const distPct = ((trigger - lastPrice) / lastPrice) * 100;

    setups.push({
      id: 'rev-long-lower',
      type: 'REVERSAL_BOUNCE',
      direction: 'LONG',
      levelName: lowerName,
      triggerPrice: trigger,
      condition: `Чекати тесту ${trigger.toFixed(dec)}. Якщо бід-стіна утримує ціну, а дельта стає позитивною.`,
      executionTrigger: `Вхід у LONG на відбої від рівня з ціллю повернення до VWAP/POC.`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      status: Math.abs(distPct) < 0.08 ? 'TRIGGERED' : 'PENDING',
      volumeCriteria: `Delta Divergence: ціна оновлює мінімум, але дельта не падає.`,
    });
  }

  // SETUP 4: BREAKOUT SHORT ON BREAK OF LOWER SUPPORT
  if (lowerLevel < lastPrice) {
    const trigger = lowerLevel;
    const sl = Number((trigger + buffer * 1.2).toFixed(dec));
    const tp1 = Number((trigger - (sl - trigger) * 1.8).toFixed(dec));
    const tp2 = Number((trigger - (sl - trigger) * 2.8).toFixed(dec));
    const risk = Math.max(tick * 3, sl - trigger);
    const reward = Math.max(tick * 3, trigger - tp1);
    const distPct = ((trigger - lastPrice) / lastPrice) * 100;

    setups.push({
      id: 'brk-short-lower',
      type: 'BREAKOUT_IMPULSE',
      direction: 'SHORT',
      levelName: lowerName,
      triggerPrice: trigger,
      condition: `Якщо покупці в стакані ${trigger.toFixed(dec)} поглинаються і бари закріплюються нижче.`,
      executionTrigger: `Вхід у SHORT на пробої/ретесті знизу при стрімкому падінні CVD.`,
      stopLoss: sl,
      takeProfit1: tp1,
      takeProfit2: tp2,
      riskReward: `1 : ${(reward / risk).toFixed(1)}`,
      distancePct: distPct,
      status: 'PENDING',
      volumeCriteria: `Агресивні ринкові продажі: CVD оновлює мінімум сесії.`,
    });
  }

  // Sort setups by proximity to current price
  setups.sort((a, b) => Math.abs(a.distancePct) - Math.abs(b.distancePct));

  return {
    marketStatusNote: `Поточна ціна: ${lastPrice.toFixed(dec)}. Не відкривайте позицію «навмання» всередині каналу. Очікуйте підходу до одного з 4 сценаріїв нижче.`,
    activeSetups: setups,
  };
}
