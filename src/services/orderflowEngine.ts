import type {
  AmtAnalysis,
  ClusterCell,
  FootprintBar,
  VolumeProfileResult,
  VwapPoint,
} from '../types/market';
import { quantizePrice } from './instruments';

export function synthesizeBarClusters(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  buyVol: number,
  priceStep: number,
  prevCumDelta: number
): FootprintBar {
  const clusters = new Map<number, ClusterCell>();
  const qLow = quantizePrice(low, priceStep);
  const qHigh = quantizePrice(high, priceStep);

  const levels: number[] = [];
  const maxLevels = 60;
  const rawSteps = Math.max(1, Math.round((qHigh - qLow) / priceStep) + 1);
  const effectiveStep = rawSteps > maxLevels ? priceStep * Math.ceil(rawSteps / maxLevels) : priceStep;

  for (let p = qLow; p <= qHigh + effectiveStep * 0.001; p += effectiveStep) {
    levels.push(quantizePrice(p, priceStep));
  }
  if (levels.length === 0) {
    levels.push(quantizePrice(close, priceStep));
  }

  // Weight distribution centered near body midpoint / close
  const center = (open + close * 2) / 3;
  const span = Math.max(effectiveStep, qHigh - qLow);
  const weights = levels.map((p) => {
    const dist = Math.abs(p - center) / span;
    return Math.exp(-dist * dist * 3.2) + 0.15;
  });
  const weightSum = weights.reduce((a, b) => a + b, 0);

  const sellVol = Math.max(0, volume - buyVol);
  let pocPrice = levels[0];
  let maxCellVol = -1;

  levels.forEach((p, idx) => {
    const w = weights[idx] / weightSum;
    // Slight directional tilt along the bar
    const posRatio = levels.length > 1 ? idx / (levels.length - 1) : 0.5;
    const askBias = 0.65 + 0.7 * posRatio;
    const bidBias = 1.35 - 0.7 * posRatio;

    const askVol = buyVol * w * askBias;
    const bidVol = sellVol * w * bidBias;
    const totalVol = askVol + bidVol;
    const delta = askVol - bidVol;

    clusters.set(p, {
      price: p,
      bidVol,
      askVol,
      totalVol,
      delta,
    });

    if (totalVol > maxCellVol) {
      maxCellVol = totalVol;
      pocPrice = p;
    }
  });

  const delta = buyVol - sellVol;
  return {
    time,
    open,
    high,
    low,
    close,
    volume,
    buyVol,
    sellVol,
    delta,
    cumDelta: prevCumDelta + delta,
    pocPrice,
    clusters,
  };
}

export function applyTradeToBar(
  bar: FootprintBar,
  price: number,
  size: number,
  side: 'buy' | 'sell',
  priceStep: number,
  prevCumDelta: number
): FootprintBar {
  const qPrice = quantizePrice(price, priceStep);
  const existing = bar.clusters.get(qPrice) ?? {
    price: qPrice,
    bidVol: 0,
    askVol: 0,
    totalVol: 0,
    delta: 0,
  };

  const askAdd = side === 'buy' ? size : 0;
  const bidAdd = side === 'sell' ? size : 0;

  const updatedCell: ClusterCell = {
    price: qPrice,
    bidVol: existing.bidVol + bidAdd,
    askVol: existing.askVol + askAdd,
    totalVol: existing.totalVol + size,
    delta: existing.askVol + askAdd - (existing.bidVol + bidAdd),
  };

  const nextClusters = new Map(bar.clusters);
  nextClusters.set(qPrice, updatedCell);

  let pocPrice = bar.pocPrice;
  let maxVol = -1;
  for (const cell of nextClusters.values()) {
    if (cell.totalVol > maxVol) {
      maxVol = cell.totalVol;
      pocPrice = cell.price;
    }
  }

  const buyVol = bar.buyVol + askAdd;
  const sellVol = bar.sellVol + bidAdd;
  const delta = buyVol - sellVol;

  return {
    time: bar.time,
    open: bar.open,
    high: Math.max(bar.high, price),
    low: Math.min(bar.low, price),
    close: price,
    volume: bar.volume + size,
    buyVol,
    sellVol,
    delta,
    cumDelta: prevCumDelta + delta,
    pocPrice,
    clusters: nextClusters,
  };
}

export function computeVolumeProfile(
  bars: FootprintBar[],
  priceStep: number
): VolumeProfileResult {
  const map = new Map<number, { bidVol: number; askVol: number; totalVol: number }>();

  for (const bar of bars) {
    for (const cell of bar.clusters.values()) {
      const q = quantizePrice(cell.price, priceStep);
      const prev = map.get(q) ?? { bidVol: 0, askVol: 0, totalVol: 0 };
      map.set(q, {
        bidVol: prev.bidVol + cell.bidVol,
        askVol: prev.askVol + cell.askVol,
        totalVol: prev.totalVol + cell.totalVol,
      });
    }
  }

  const sortedPrices = Array.from(map.keys()).sort((a, b) => a - b);
  if (sortedPrices.length === 0) {
    return { levels: [], pocPrice: 0, vah: 0, val: 0, maxVol: 0, totalVolume: 0 };
  }

  let pocIdx = 0;
  let maxVol = -1;
  let totalVolume = 0;

  sortedPrices.forEach((p, idx) => {
    const v = map.get(p)!.totalVol;
    totalVolume += v;
    if (v > maxVol) {
      maxVol = v;
      pocIdx = idx;
    }
  });

  // 70% Value Area calculation expanding outward from POC
  const targetVol = totalVolume * 0.7;
  let accVol = map.get(sortedPrices[pocIdx])!.totalVol;
  let lowIdx = pocIdx;
  let highIdx = pocIdx;

  while (accVol < targetVol && (lowIdx > 0 || highIdx < sortedPrices.length - 1)) {
    const lowerVol = lowIdx > 0 ? map.get(sortedPrices[lowIdx - 1])!.totalVol : -1;
    const upperVol =
      highIdx < sortedPrices.length - 1 ? map.get(sortedPrices[highIdx + 1])!.totalVol : -1;

    if (upperVol >= lowerVol) {
      highIdx++;
      accVol += upperVol;
    } else {
      lowIdx--;
      accVol += lowerVol;
    }
  }

  const pocPrice = sortedPrices[pocIdx];
  const val = sortedPrices[lowIdx];
  const vah = sortedPrices[highIdx];

  const levels = sortedPrices.map((p, idx) => {
    const entry = map.get(p)!;
    return {
      price: p,
      bidVol: entry.bidVol,
      askVol: entry.askVol,
      totalVol: entry.totalVol,
      isPoc: idx === pocIdx,
      inValueArea: idx >= lowIdx && idx <= highIdx,
    };
  });

  return { levels, pocPrice, vah, val, maxVol, totalVolume };
}

export function computeAmtAnalysis(
  bars: FootprintBar[],
  vp: VolumeProfileResult,
  priceStep: number
): AmtAnalysis {
  if (bars.length === 0) {
    return {
      ibHigh: 0,
      ibLow: 0,
      ibExtHigh15: 0,
      ibExtLow15: 0,
      vwapPoints: [],
      currentVwap: 0,
      poorHigh: null,
      poorLow: null,
      singlePrints: [],
      nakedPocs: [],
      marketState: 'BALANCED',
      amtSignal: 'Awaiting session auction data…',
      stackedImbalances: [],
      absorptions: [],
    };
  }

  // Initial Balance: first 60 minutes from session start (or first 25% of bars)
  const firstTime = bars[0].time;
  const ibCutoff = firstTime + 60 * 60_000;
  let ibBars = bars.filter((b) => b.time <= ibCutoff);
  if (ibBars.length < 2) {
    ibBars = bars.slice(0, Math.max(2, Math.floor(bars.length * 0.25)));
  }

  const ibHigh = Math.max(...ibBars.map((b) => b.high));
  const ibLow = Math.min(...ibBars.map((b) => b.low));
  const ibRange = Math.max(priceStep, ibHigh - ibLow);
  const ibExtHigh15 = ibHigh + ibRange * 0.5;
  const ibExtLow15 = ibLow - ibRange * 0.5;

  // VWAP + StdDev Bands
  let cumPV = 0;
  let cumV = 0;
  let cumPV2 = 0;
  const vwapPoints: VwapPoint[] = bars.map((b) => {
    const tp = (b.high + b.low + b.close) / 3;
    const v = Math.max(0.0001, b.volume);
    cumPV += tp * v;
    cumV += v;
    cumPV2 += tp * tp * v;
    const vwap = cumPV / cumV;
    const variance = Math.max(0, cumPV2 / cumV - vwap * vwap);
    const sd = Math.sqrt(variance);
    return {
      time: b.time,
      vwap,
      upper1: vwap + sd,
      lower1: vwap - sd,
      upper2: vwap + sd * 2,
      lower2: vwap - sd * 2,
    };
  });
  const currentVwap = vwapPoints[vwapPoints.length - 1].vwap;

  // Poor High / Poor Low (no excess tail: >=2 bars share session extreme within 0.5*step)
  const sessionHigh = Math.max(...bars.map((b) => b.high));
  const sessionLow = Math.min(...bars.map((b) => b.low));
  const highTouches = bars.filter((b) => Math.abs(b.high - sessionHigh) <= priceStep * 0.5).length;
  const lowTouches = bars.filter((b) => Math.abs(b.low - sessionLow) <= priceStep * 0.5).length;
  const poorHigh = highTouches >= 2 ? sessionHigh : null;
  const poorLow = lowTouches >= 2 ? sessionLow : null;

  // Single Prints (low volume pockets inside VA range)
  const singlePrints: { low: number; high: number }[] = [];
  if (vp.levels.length > 4 && vp.maxVol > 0) {
    const threshold = vp.maxVol * 0.14;
    let runStart: number | null = null;
    let runEnd: number | null = null;
    for (const lvl of vp.levels) {
      if (lvl.totalVol <= threshold) {
        if (runStart === null) runStart = lvl.price;
        runEnd = lvl.price;
      } else {
        if (runStart !== null && runEnd !== null && runEnd > runStart) {
          singlePrints.push({ low: runStart, high: runEnd });
        }
        runStart = null;
        runEnd = null;
      }
    }
  }

  // Naked POCs (bar POCs not touched by any later bar)
  const nakedPocs: number[] = [];
  for (let i = 0; i < bars.length - 3; i++) {
    const poc = bars[i].pocPrice;
    let touched = false;
    for (let j = i + 1; j < bars.length; j++) {
      if (bars[j].low <= poc && bars[j].high >= poc) {
        touched = true;
        break;
      }
    }
    if (!touched && !nakedPocs.some((p) => Math.abs(p - poc) < priceStep)) {
      nakedPocs.push(poc);
    }
  }

  // Stacked Imbalances & Absorption
  const stackedImbalances: { time: number; price: number; side: 'buy' | 'sell'; count: number }[] = [];
  const absorptions: { time: number; price: number; side: 'buy' | 'sell' }[] = [];
  const avgVol = bars.reduce((a, b) => a + b.volume, 0) / bars.length;

  for (const bar of bars) {
    const sorted = Array.from(bar.clusters.values()).sort((a, b) => a.price - b.price);
    let buyRun = 0;
    let sellRun = 0;
    for (const cell of sorted) {
      const isBuyImb = cell.askVol > cell.bidVol * 2.5 && cell.askVol > avgVol * 0.04;
      const isSellImb = cell.bidVol > cell.askVol * 2.5 && cell.bidVol > avgVol * 0.04;
      buyRun = isBuyImb ? buyRun + 1 : 0;
      sellRun = isSellImb ? sellRun + 1 : 0;

      if (buyRun === 3) {
        stackedImbalances.push({ time: bar.time, price: cell.price, side: 'buy', count: 3 });
      }
      if (sellRun === 3) {
        stackedImbalances.push({ time: bar.time, price: cell.price, side: 'sell', count: 3 });
      }
    }

    // Absorption: high volume + delta divergence against close
    if (bar.volume > avgVol * 1.35) {
      const body = Math.abs(bar.close - bar.open);
      const range = Math.max(priceStep, bar.high - bar.low);
      if (bar.delta > 0 && bar.close < bar.open && body / range < 0.45) {
        absorptions.push({ time: bar.time, price: bar.high, side: 'sell' });
      } else if (bar.delta < 0 && bar.close > bar.open && body / range < 0.45) {
        absorptions.push({ time: bar.time, price: bar.low, side: 'buy' });
      }
    }
  }

  // AMT Market State
  const lastClose = bars[bars.length - 1].close;
  let marketState: AmtAnalysis['marketState'] = 'BALANCED';
  let amtSignal = 'Rotational Balance inside Value Area (Mean Reversion)';

  if (vp.vah > 0 && lastClose > vp.vah && lastClose > ibHigh) {
    marketState = 'IMBALANCED_UP';
    amtSignal = 'Initiative Buying — Price Discovery above VAH & IBH';
  } else if (vp.val > 0 && lastClose < vp.val && lastClose < ibLow) {
    marketState = 'IMBALANCED_DOWN';
    amtSignal = 'Initiative Selling — Price Discovery below VAL & IBL';
  } else if (vp.pocPrice > 0 && Math.abs(lastClose - vp.pocPrice) <= priceStep * 1.5) {
    amtSignal = 'Fair Value Equilibrium at Session POC';
  } else if (lastClose > currentVwap && lastClose < vp.vah) {
    amtSignal = 'Bullish Rotation above VWAP toward VAH';
  } else if (lastClose < currentVwap && lastClose > vp.val) {
    amtSignal = 'Bearish Rotation below VWAP toward VAL';
  }

  return {
    ibHigh,
    ibLow,
    ibExtHigh15,
    ibExtLow15,
    vwapPoints,
    currentVwap,
    poorHigh,
    poorLow,
    singlePrints: singlePrints.slice(0, 6),
    nakedPocs: nakedPocs.slice(-5),
    marketState,
    amtSignal,
    stackedImbalances: stackedImbalances.slice(-12),
    absorptions: absorptions.slice(-8),
  };
}
