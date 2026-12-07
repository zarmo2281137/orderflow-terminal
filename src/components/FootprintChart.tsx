import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AmtAnalysis,
  FootprintBar,
  FootprintMode,
  GexSummary,
  HeatmapColumn,
  Instrument,
  OrderBookState,
  OrderBubble,
  VolumeProfileResult,
} from '../types/market';
import { quantizePrice } from '../services/instruments';

interface FootprintChartProps {
  bars: FootprintBar[];
  book: OrderBookState | null;
  heatmapCols: HeatmapColumn[];
  bubbles: OrderBubble[];
  vp: VolumeProfileResult;
  amt: AmtAnalysis;
  gex: GexSummary | null;
  instrument: Instrument;
  priceStep: number;
  mode: FootprintMode;
  showClusters: boolean;
  showVolumeProfile: boolean;
  showImbalances: boolean;
  showCvd: boolean;
  showHeatmap: boolean;
  showBubbles: boolean;
  showAmt: boolean;
  showGex: boolean;
}

function formatCompact(val: number, decimals: number): string {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (abs >= 1000) return `${(val / 1000).toFixed(1)}k`;
  if (abs >= 100) return val.toFixed(0);
  if (decimals === 0) return Math.round(val).toString();
  return val.toFixed(Math.min(decimals, 2));
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function heatmapColor(intensity: number): string {
  // High-contrast Bookmap colormap: hide noise, make major liquidity walls pop
  const t = Math.min(1, Math.max(0, intensity));
  if (t < 0.42) {
    const a = (t - 0.25) / 0.17;
    return `rgba(30, 58, 138, ${0.12 + Math.max(0, a) * 0.22})`;
  }
  if (t < 0.65) {
    const a = (t - 0.42) / 0.23;
    return `rgba(14, 165, 233, ${0.32 + a * 0.28})`;
  }
  if (t < 0.85) {
    const a = (t - 0.65) / 0.2;
    return `rgba(250, 204, 21, ${0.65 + a * 0.25})`;
  }
  const a = (t - 0.85) / 0.15;
  return `rgba(249, 115, 22, ${0.85 + a * 0.15})`;
}

export const FootprintChart: React.FC<FootprintChartProps> = ({
  bars,
  book,
  heatmapCols,
  bubbles,
  vp,
  amt,
  gex,
  instrument,
  priceStep,
  mode,
  showClusters,
  showVolumeProfile,
  showImbalances,
  showCvd,
  showHeatmap,
  showBubbles,
  showAmt,
  showGex,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [size, setSize] = useState({ width: 900, height: 560 });
  const [barWidth, setBarWidth] = useState(74);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [priceScaleZoom, setPriceScaleZoom] = useState(1.0); // <1 = zoom out, >1 = zoom in
  const [priceOffset, setPriceOffset] = useState(0); // vertical pan in price units
  const [cursorStyle, setCursorStyle] = useState<'crosshair' | 'ns-resize' | 'ew-resize' | 'grabbing'>('crosshair');
  const [mousePos, setMousePos] = useState<{ x: number; y: number } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    bar: FootprintBar;
    price: number;
    restingLiq: number | null;
  } | null>(null);

  const dragRef = useRef<{
    mode: 'none' | 'pan' | 'priceZoom' | 'timeZoom';
    startX: number;
    startY: number;
    startOffset: number;
    startPriceOffset: number;
    startPriceZoom: number;
    startBarWidth: number;
    priceRangeAtStart: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startOffset: 0,
    startPriceOffset: 0,
    startPriceZoom: 1,
    startBarWidth: 74,
    priceRangeAtStart: 10,
  });

  const touchRef = useRef<{
    startX: number;
    startY: number;
    startOffset: number;
    startPriceOffset: number;
    priceRangeAtStart: number;
    initialDistance: number | null;
    startBarWidth: number;
    startPriceZoom: number;
  }>({
    startX: 0,
    startY: 0,
    startOffset: 0,
    startPriceOffset: 0,
    priceRangeAtStart: 10,
    initialDistance: null,
    startBarWidth: 74,
    startPriceZoom: 1,
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setSize({ width: Math.floor(width), height: Math.floor(height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset vertical pan/zoom when switching instruments
  useEffect(() => {
    setPriceScaleZoom(1.0);
    setPriceOffset(0);
    setScrollOffset(0);
  }, [instrument.symbol]);

  const heatmapMap = useMemo(() => {
    const map = new Map<number, Map<number, number>>();
    const allVals: number[] = [];
    for (const col of heatmapCols) {
      map.set(col.time, col.levels);
      for (const v of col.levels.values()) {
        if (v > 0) allVals.push(v);
      }
    }
    // Use 96th percentile as maxLiq so single-tick flash orders don't cause global brightness flicker
    let maxLiq = 1;
    if (allVals.length > 0) {
      allVals.sort((a, b) => a - b);
      const idx = Math.min(allVals.length - 1, Math.floor(allVals.length * 0.96));
      maxLiq = Math.max(1, allVals[idx]);
    }
    return { map, maxLiq };
  }, [heatmapCols]);

  const layout = useMemo(() => {
    const W = size.width;
    const H = size.height;
    const priceAxisW = 78;
    const timeAxisH = 24;
    const cvdPaneH = showCvd ? 102 : 0;
    const mainH = Math.max(120, H - timeAxisH - cvdPaneH);
    const vpWidth = showVolumeProfile ? Math.min(105, Math.floor((W - priceAxisW) * 0.14)) : 0;
    const gexWidth = showGex && gex ? 68 : 0;
    const openOrdersReserve = showBubbles ? 52 : 0;
    const plotW = Math.max(100, W - priceAxisW - vpWidth - gexWidth - openOrdersReserve);
    return { W, H, priceAxisW, timeAxisH, cvdPaneH, mainH, vpWidth, gexWidth, openOrdersReserve, plotW };
  }, [size, showCvd, showVolumeProfile, showGex, gex, showBubbles]);

  const computePriceBounds = (visibleBars: FootprintBar[]) => {
    let minP = Infinity;
    let maxP = -Infinity;
    for (const b of visibleBars) {
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP)) {
      return { minP: 0, maxP: 1, priceRange: 1 };
    }
    const basePad = showHeatmap
      ? Math.max(priceStep * 6, (maxP - minP) * 0.25)
      : Math.max(priceStep * 2, (maxP - minP) * 0.14);
    const rawMin = minP - basePad;
    const rawMax = maxP + basePad;
    const mid = (rawMin + rawMax) / 2 + priceOffset;
    const halfSpan = ((rawMax - rawMin) / 2) / Math.max(0.2, priceScaleZoom);
    const adjMin = mid - halfSpan;
    const adjMax = mid + halfSpan;
    return {
      minP: adjMin,
      maxP: adjMax,
      priceRange: Math.max(priceStep, adjMax - adjMin),
    };
  };

  // Resize canvas buffer ONLY when container dimensions change (prevents flicker!)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.width * dpr;
    canvas.height = size.height * dpr;
  }, [size]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { W, H, priceAxisW, timeAxisH, cvdPaneH, mainH, vpWidth, gexWidth, openOrdersReserve, plotW } =
      layout;

    ctx.fillStyle = '#090d14';
    ctx.fillRect(0, 0, W, H);

    if (bars.length === 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '13px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Loading market data…', W / 2, H / 2);
      return;
    }

    const visibleCount = Math.max(3, Math.floor(plotW / barWidth));
    const maxOffset = Math.max(0, bars.length - visibleCount);
    const clampedOffset = Math.min(maxOffset, Math.max(0, scrollOffset));
    const endIdx = bars.length - clampedOffset;
    const startIdx = Math.max(0, endIdx - visibleCount);
    const visibleBars = bars.slice(startIdx, endIdx);

    let maxCellVol = 1;
    for (const b of visibleBars) {
      for (const c of b.clusters.values()) {
        if (c.totalVol > maxCellVol) maxCellVol = c.totalVol;
      }
    }

    const { minP, priceRange } = computePriceBounds(visibleBars);
    const priceToY = (p: number) => mainH - ((p - minP) / priceRange) * mainH;
    const yToPrice = (y: number) => minP + ((mainH - y) / mainH) * priceRange;
    const stepPx = Math.max(6, Math.abs(priceToY(minP) - priceToY(minP + priceStep)));

    // 1. Liquidity Heatmap (including levels above & below current price)
    if (showHeatmap && heatmapMap.map.size > 0) {
      const cellH = Math.max(4, stepPx);
      const labeledLevels = new Set<string>();

      visibleBars.forEach((bar, i) => {
        const levels = heatmapMap.map.get(bar.time);
        if (!levels) return;
        const x = i * barWidth;
        for (const [p, liq] of levels.entries()) {
          const y = priceToY(p) - cellH / 2;
          if (y + cellH < 0 || y > mainH) continue;
          const intensity = liq / heatmapMap.maxLiq;
          if (intensity < 0.26) continue;

          ctx.fillStyle = heatmapColor(intensity);
          ctx.fillRect(x, y, barWidth, cellH);

          if (intensity >= 0.56 && cellH >= 10 && barWidth >= 38) {
            const key = `${Math.floor(i / 2)}-${p}`;
            if (!labeledLevels.has(key)) {
              labeledLevels.add(key);
              ctx.fillStyle = intensity >= 0.76 ? '#fef08a' : '#e0f2fe';
              ctx.font = 'bold 9px JetBrains Mono, monospace';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(
                formatCompact(liq, instrument.volDecimals),
                x + barWidth / 2,
                y + cellH / 2
              );
            }
          }
        }
      });
    }

    // 2. Grid lines & Price Axis
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
    ctx.lineWidth = 1;
    const gridSteps = 8;
    for (let i = 0; i <= gridSteps; i++) {
      const p = minP + (priceRange * i) / gridSteps;
      const y = Math.round(priceToY(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W - priceAxisW, y);
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.font = '11px JetBrains Mono, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(p.toFixed(instrument.priceDecimals), W - priceAxisW + 8, y + 3);
    }

    // 3. Volume Profile Value Area & POC
    if (showVolumeProfile && vp.levels.length > 0) {
      const yVah = priceToY(vp.vah);
      const yVal = priceToY(vp.val);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.045)';
      ctx.fillRect(0, yVah, W - priceAxisW, Math.max(2, yVal - yVah));

      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.beginPath();
      ctx.moveTo(0, yVah);
      ctx.lineTo(W - priceAxisW, yVah);
      ctx.moveTo(0, yVal);
      ctx.lineTo(W - priceAxisW, yVal);
      ctx.stroke();

      const yPoc = priceToY(vp.pocPrice);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.7)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, yPoc);
      ctx.lineTo(W - priceAxisW, yPoc);
      ctx.stroke();
      ctx.restore();
    }

    // 4. AMT Overlays
    if (showAmt && amt.ibHigh > 0) {
      ctx.save();
      const yIbh = priceToY(amt.ibHigh);
      const yIbl = priceToY(amt.ibLow);
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(168, 85, 247, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, yIbh);
      ctx.lineTo(W - priceAxisW, yIbh);
      ctx.moveTo(0, yIbl);
      ctx.lineTo(W - priceAxisW, yIbl);
      ctx.stroke();

      ctx.fillStyle = '#c084fc';
      ctx.font = '10px JetBrains Mono, monospace';
      ctx.textAlign = 'left';
      if (yIbh > 12 && yIbh < mainH - 10) ctx.fillText('IBH', 6, yIbh - 4);
      if (yIbl > 12 && yIbl < mainH - 10) ctx.fillText('IBL', 6, yIbl + 11);

      ctx.fillStyle = 'rgba(168, 85, 247, 0.08)';
      for (const sp of amt.singlePrints) {
        const yTop = priceToY(sp.high);
        const yBot = priceToY(sp.low);
        ctx.fillRect(0, yTop, plotW, Math.max(3, yBot - yTop));
      }

      ctx.setLineDash([2, 4]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
      for (const npoc of amt.nakedPocs) {
        const yN = priceToY(npoc);
        if (yN > 4 && yN < mainH - 4) {
          ctx.beginPath();
          ctx.moveTo(0, yN);
          ctx.lineTo(plotW, yN);
          ctx.stroke();
        }
      }
      ctx.restore();

      const vwapSlice = amt.vwapPoints.slice(startIdx, endIdx);
      if (vwapSlice.length > 1) {
        ctx.save();
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        vwapSlice.forEach((pt, i) => {
          const x = i * barWidth + barWidth / 2;
          const y = priceToY(pt.vwap);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();

        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        vwapSlice.forEach((pt, i) => {
          const x = i * barWidth + barWidth / 2;
          const y = priceToY(pt.upper1);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.beginPath();
        vwapSlice.forEach((pt, i) => {
          const x = i * barWidth + barWidth / 2;
          const y = priceToY(pt.lower1);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5. GEX Levels (Call Wall, Put Wall, Zero Gamma Flip)
    if (showGex && gex) {
      const drawGexLine = (price: number, color: string, label: string, axisTag: string) => {
        const y = priceToY(price);
        if (y < 6 || y > mainH - 6) {
          // Off-screen indicator arrows
          if (y <= 6) {
            ctx.save();
            ctx.fillStyle = color;
            ctx.font = 'bold 9px JetBrains Mono, monospace';
            ctx.textAlign = 'left';
            ctx.fillText(`▲ ${label} ${price.toFixed(instrument.priceDecimals)}`, 10, 16);
            ctx.restore();
          } else if (y >= mainH - 6) {
            ctx.save();
            ctx.fillStyle = color;
            ctx.font = 'bold 9px JetBrains Mono, monospace';
            ctx.textAlign = 'left';
            ctx.fillText(`▼ ${label} ${price.toFixed(instrument.priceDecimals)}`, 10, mainH - 8);
            ctx.restore();
          }
          return;
        }

        ctx.save();
        ctx.setLineDash([6, 3]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W - priceAxisW, y);
        ctx.stroke();

        // Left-side framed pill over chart
        const text = `${label}: ${price.toFixed(instrument.priceDecimals)}`;
        ctx.font = 'bold 10px JetBrains Mono, monospace';
        const txtWidth = ctx.measureText(text).width;
        ctx.fillStyle = 'rgba(10, 15, 26, 0.9)';
        ctx.fillRect(8, y - 10, txtWidth + 12, 16);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.strokeRect(8, y - 10, txtWidth + 12, 16);

        ctx.fillStyle = color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, 14, y - 2);

        // Price Axis Tag on right scale
        ctx.fillStyle = color;
        ctx.fillRect(W - priceAxisW + 1, y - 7, priceAxisW - 2, 14);
        ctx.fillStyle = '#0a0f1a';
        ctx.font = 'bold 9px JetBrains Mono, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${axisTag} ${price.toFixed(instrument.priceDecimals)}`, W - priceAxisW + 3, y);
        ctx.restore();
      };

      drawGexLine(gex.callWall, '#10b981', 'GEX CALL WALL', 'CW');
      drawGexLine(gex.putWall, '#ef4444', 'GEX PUT WALL', 'PW');
      drawGexLine(gex.zeroGamma, '#c084fc', 'ZERO GAMMA FLIP', '0γ');
      if (gex.ivUpper1) {
        drawGexLine(gex.ivUpper1, '#38bdf8', `IV +1σ WALL (${gex.impliedVolPct ?? 0}%)`, '+1σ');
      }
      if (gex.ivLower1) {
        drawGexLine(gex.ivLower1, '#38bdf8', `IV -1σ WALL (${gex.impliedVolPct ?? 0}%)`, '-1σ');
      }
    }

    // 6. Candlesticks + Footprint Clusters (OR Bookmap Price Line in Heatmap + Bubbles mode)
    const isBookmapMode = showHeatmap && showBubbles && !showClusters;
    const showText = showClusters && barWidth >= 62 && stepPx >= 14;

    if (isBookmapMode && visibleBars.length > 0) {
      // Draw continuous 10-second resolution Bookmap-style price line
      const tfMs =
        visibleBars.length >= 2
          ? Math.max(10_000, visibleBars[1].time - visibleBars[0].time)
          : 60_000;
      const stepsPerBar = Math.min(30, Math.max(6, Math.round(tfMs / 10_000)));

      ctx.save();
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      visibleBars.forEach((bar, i) => {
        const isBull = bar.close >= bar.open;
        const p1 = isBull ? bar.low : bar.high;
        const p2 = isBull ? bar.high : bar.low;
        for (let s = 0; s < stepsPerBar; s++) {
          const frac = s / stepsPerBar;
          let p: number;
          if (frac < 0.25) {
            p = bar.open + (p1 - bar.open) * (frac / 0.25);
          } else if (frac < 0.75) {
            p = p1 + (p2 - p1) * ((frac - 0.25) / 0.5);
          } else {
            p = p2 + (bar.close - p2) * ((frac - 0.75) / 0.25);
          }
          const x = i * barWidth + frac * barWidth;
          const y = priceToY(p);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        // Connect to bar.close at the end of the bar
        const endX = (i + 1) * barWidth;
        const endY = priceToY(bar.close);
        ctx.lineTo(endX, endY);
      });
      ctx.stroke();
      ctx.restore();
    }

    visibleBars.forEach((bar, i) => {
      const slotX = i * barWidth;
      const candleW = showClusters
        ? Math.min(8, Math.max(4, Math.floor(barWidth * 0.12)))
        : Math.min(18, Math.max(6, Math.floor(barWidth * 0.45)));
      const candleX = showClusters ? slotX + 4 : slotX + (barWidth - candleW) / 2;
      const clusterX = candleX + candleW + 3;
      const clusterW = Math.max(12, barWidth - candleW - 10);

      if (!isBookmapMode) {
        const isBull = bar.close >= bar.open;
        const barCol = isBull ? '#26a69a' : '#ef5350';

        const yHigh = priceToY(bar.high);
        const yLow = priceToY(bar.low);
        const yOpen = priceToY(bar.open);
        const yClose = priceToY(bar.close);
        if (yLow >= 0 && yHigh <= mainH) {
          ctx.strokeStyle = barCol;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(candleX + candleW / 2, Math.max(0, yHigh));
          ctx.lineTo(candleX + candleW / 2, Math.min(mainH, yLow));
          ctx.stroke();

          const bTop = Math.max(0, Math.min(yOpen, yClose));
          const bBot = Math.min(mainH, Math.max(yOpen, yClose));
          if (bBot > bTop) {
            ctx.fillStyle = barCol;
            ctx.fillRect(candleX, bTop, candleW, Math.max(2, bBot - bTop));
          }
        }
      }

      if (showClusters) {
        const cellH = Math.max(3, stepPx - 1.5);
        for (const cell of bar.clusters.values()) {
          const cy = priceToY(cell.price) - cellH / 2;
          if (cy + cellH < 0 || cy > mainH) continue;

          const intensity = Math.min(1, cell.totalVol / maxCellVol);
          const isPoc = Math.abs(cell.price - bar.pocPrice) < priceStep * 0.25;

          if (mode === 'bidAsk') {
            const halfW = clusterW / 2;
            const askImb =
              showImbalances && cell.askVol > cell.bidVol * 2.5 && cell.askVol > maxCellVol * 0.15;
            const bidImb =
              showImbalances && cell.bidVol > cell.askVol * 2.5 && cell.bidVol > maxCellVol * 0.15;

            ctx.fillStyle = bidImb
              ? 'rgba(239, 68, 68, 0.55)'
              : `rgba(239, 68, 68, ${0.12 + intensity * 0.28})`;
            ctx.fillRect(clusterX, cy, halfW - 1, cellH);

            ctx.fillStyle = askImb
              ? 'rgba(16, 185, 129, 0.55)'
              : `rgba(16, 185, 129, ${0.12 + intensity * 0.28})`;
            ctx.fillRect(clusterX + halfW, cy, halfW - 1, cellH);

            if (isPoc) {
              ctx.strokeStyle = '#f59e0b';
              ctx.lineWidth = 1.2;
              ctx.strokeRect(clusterX, cy, clusterW - 1, cellH);
            }

            if (showText) {
              ctx.font = '10px JetBrains Mono, monospace';
              ctx.textBaseline = 'middle';
              ctx.fillStyle = bidImb ? '#fecaca' : '#cbd5e1';
              ctx.textAlign = 'right';
              ctx.fillText(
                formatCompact(cell.bidVol, instrument.volDecimals),
                clusterX + halfW - 3,
                cy + cellH / 2
              );

              ctx.fillStyle = askImb ? '#a7f3d0' : '#cbd5e1';
              ctx.textAlign = 'left';
              ctx.fillText(
                formatCompact(cell.askVol, instrument.volDecimals),
                clusterX + halfW + 2,
                cy + cellH / 2
              );
            }
          } else if (mode === 'volume') {
            const w = Math.max(2, clusterW * intensity);
            ctx.fillStyle = isPoc
              ? 'rgba(245, 158, 11, 0.55)'
              : `rgba(56, 189, 248, ${0.18 + intensity * 0.45})`;
            ctx.fillRect(clusterX, cy, w, cellH);
            if (showText) {
              ctx.font = '10px JetBrains Mono, monospace';
              ctx.textBaseline = 'middle';
              ctx.textAlign = 'left';
              ctx.fillStyle = '#e2e8f0';
              ctx.fillText(
                formatCompact(cell.totalVol, instrument.volDecimals),
                clusterX + 3,
                cy + cellH / 2
              );
            }
          } else {
            const d = cell.delta;
            const absD = Math.min(1, Math.abs(d) / (maxCellVol * 0.6));
            ctx.fillStyle =
              d >= 0
                ? `rgba(16, 185, 129, ${0.15 + absD * 0.55})`
                : `rgba(239, 68, 68, ${0.15 + absD * 0.55})`;
            ctx.fillRect(clusterX, cy, clusterW - 1, cellH);
            if (isPoc) {
              ctx.strokeStyle = '#f59e0b';
              ctx.lineWidth = 1;
              ctx.strokeRect(clusterX, cy, clusterW - 1, cellH);
            }
            if (showText) {
              ctx.font = '10px JetBrains Mono, monospace';
              ctx.textBaseline = 'middle';
              ctx.textAlign = 'center';
              ctx.fillStyle = d >= 0 ? '#a7f3d0' : '#fecaca';
              ctx.fillText(
                `${d > 0 ? '+' : ''}${formatCompact(d, instrument.volDecimals)}`,
                clusterX + clusterW / 2,
                cy + cellH / 2
              );
            }
          }
        }
      }

      if (i % Math.max(1, Math.floor(75 / barWidth)) === 0) {
        ctx.fillStyle = '#64748b';
        ctx.font = '10px JetBrains Mono, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(formatTime(bar.time), slotX + barWidth / 2, H - timeAxisH + 6);
      }
    });

    // 7. Order Bubbles (10-second Net Buy/Sell Imbalance + Live Resting Open Orders)
    if (showBubbles) {
      const tfMs =
        visibleBars.length >= 2
          ? Math.max(10_000, visibleBars[1].time - visibleBars[0].time)
          : 60_000;
      const maxBubbleSize = Math.max(
        1,
        ...bubbles.map((b) => b.size),
        instrument.whaleThreshold * 2
      );

      for (const b of bubbles) {
        // Find which visible bar contains this 10s bubble timestamp
        let barIdx = -1;
        for (let idx = 0; idx < visibleBars.length; idx++) {
          const bt = visibleBars[idx].time;
          if (b.time >= bt && b.time < bt + tfMs) {
            barIdx = idx;
            break;
          }
        }
        if (barIdx === -1) continue;

        const frac = (b.time - visibleBars[barIdx].time) / tfMs;
        const cx = barIdx * barWidth + frac * barWidth;
        const cy = priceToY(b.price);
        if (cy < 12 || cy > mainH - 12 || cx < 0 || cx > plotW) continue;

        const r = Math.min(32, Math.max(13, 13 + Math.sqrt(b.size / maxBubbleSize) * 19));
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);

        // 3D glossy sphere gradient (Bookmap-style)
        const grad = ctx.createRadialGradient(
          cx - r * 0.3,
          cy - r * 0.3,
          r * 0.1,
          cx,
          cy,
          r
        );
        if (b.side === 'buy') {
          grad.addColorStop(0, 'rgba(110, 231, 183, 0.92)');
          grad.addColorStop(0.55, 'rgba(16, 185, 129, 0.78)');
          grad.addColorStop(1, 'rgba(6, 95, 70, 0.85)');
        } else {
          grad.addColorStop(0, 'rgba(252, 165, 165, 0.92)');
          grad.addColorStop(0.55, 'rgba(239, 68, 68, 0.78)');
          grad.addColorStop(1, 'rgba(127, 29, 29, 0.85)');
        }
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = b.side === 'buy' ? '#34d399' : '#f87171';
        ctx.stroke();

        const label = formatCompact(b.size, instrument.volDecimals);
        ctx.font = `bold ${r >= 20 ? 11 : 10}px JetBrains Mono, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.strokeText(label, cx, cy);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(label, cx, cy);
        ctx.restore();
      }

      if (book && !isBookmapMode) {
        const bubbleX = plotW + openOrdersReserve / 2;
        const topAsks = [...book.asks].sort((a, b) => b.size - a.size).slice(0, 4);
        const topBids = [...book.bids].sort((a, b) => b.size - a.size).slice(0, 4);
        const maxBookSize = Math.max(
          0.0001,
          ...topAsks.map((x) => x.size),
          ...topBids.map((x) => x.size)
        );

        const drawOpenBubble = (price: number, sz: number, isBid: boolean) => {
          const cy = priceToY(price);
          if (cy < 14 || cy > mainH - 14) return;
          const r = Math.min(18, Math.max(10, 9 + (sz / maxBookSize) * 9));
          ctx.save();
          ctx.beginPath();
          ctx.arc(bubbleX, cy, r, 0, Math.PI * 2);
          ctx.fillStyle = isBid
            ? 'rgba(16, 185, 129, 0.24)'
            : 'rgba(245, 158, 11, 0.24)';
          ctx.fill();
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = isBid ? '#10b981' : '#f59e0b';
          ctx.stroke();

          ctx.fillStyle = isBid ? '#a7f3d0' : '#fde68a';
          ctx.font = 'bold 9px JetBrains Mono, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(formatCompact(sz, instrument.volDecimals), bubbleX, cy);
          ctx.restore();
        };

        topAsks.forEach((a) => drawOpenBubble(a.price, a.size, false));
        topBids.forEach((b) => drawOpenBubble(b.price, b.size, true));
      }
    }

    // 8. Docked Volume Profile
    if (showVolumeProfile && vp.levels.length > 0 && vp.maxVol > 0) {
      const vpX = plotW + openOrdersReserve + 4;
      const maxBarW = vpWidth - 10;
      const vpBarH = Math.max(2, stepPx - 1);

      for (const lvl of vp.levels) {
        const y = priceToY(lvl.price) - vpBarH / 2;
        if (y + vpBarH < 0 || y > mainH) continue;

        const totalW = (lvl.totalVol / vp.maxVol) * maxBarW;
        const bidW = (lvl.bidVol / Math.max(0.0001, lvl.totalVol)) * totalW;
        const askW = totalW - bidW;
        const rightEdge = vpX + maxBarW;

        ctx.fillStyle = lvl.isPoc
          ? 'rgba(245, 158, 11, 0.85)'
          : lvl.inValueArea
          ? 'rgba(56, 189, 248, 0.45)'
          : 'rgba(100, 116, 139, 0.35)';
        ctx.fillRect(rightEdge - totalW, y, bidW, vpBarH);

        ctx.fillStyle = lvl.isPoc
          ? 'rgba(251, 191, 36, 0.95)'
          : lvl.inValueArea
          ? 'rgba(16, 185, 129, 0.45)'
          : 'rgba(100, 116, 139, 0.25)';
        ctx.fillRect(rightEdge - askW, y, askW, vpBarH);
      }
    }

    // 9. Docked GEX Profile Bars
    if (showGex && gex && gex.strikes.length > 0 && gexWidth > 0) {
      const gexX = plotW + openOrdersReserve + vpWidth + 4;
      const maxGex = Math.max(1, ...gex.strikes.map((s) => Math.abs(s.netGex)));
      const barH = Math.max(4, Math.min(14, mainH / gex.strikes.length - 2));
      const midGexX = gexX + gexWidth / 2;

      ctx.save();
      // Background strip and vertical borders
      ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
      ctx.fillRect(gexX, 0, gexWidth - 4, mainH);
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gexX, 0);
      ctx.lineTo(gexX, mainH);
      ctx.stroke();

      // Zero axis line
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(midGexX, 16);
      ctx.lineTo(midGexX, mainH);
      ctx.stroke();
      ctx.setLineDash([]);

      // Column header
      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 8px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('GEX Δγ', midGexX, 11);

      for (const s of gex.strikes) {
        const y = priceToY(s.strike) - barH / 2;
        if (y + barH < 0 || y > mainH) continue;
        const w = (Math.abs(s.netGex) / maxGex) * (gexWidth / 2 - 4);
        ctx.fillStyle = s.netGex >= 0 ? 'rgba(16, 185, 129, 0.8)' : 'rgba(239, 68, 68, 0.8)';
        if (s.netGex >= 0) ctx.fillRect(midGexX, y, w, barH);
        else ctx.fillRect(midGexX - w, y, w, barH);
      }
      ctx.restore();
    }

    // 10. Delta & CVD sub-pane
    if (showCvd && cvdPaneH > 0) {
      const paneTop = mainH;
      ctx.fillStyle = '#0c1018';
      ctx.fillRect(0, paneTop, W - priceAxisW, cvdPaneH);
      ctx.strokeStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(0, paneTop + 0.5);
      ctx.lineTo(W, paneTop + 0.5);
      ctx.stroke();

      let maxAbsDelta = 1;
      let minCvd = Infinity;
      let maxCvd = -Infinity;
      for (const b of visibleBars) {
        if (Math.abs(b.delta) > maxAbsDelta) maxAbsDelta = Math.abs(b.delta);
        if (b.cumDelta < minCvd) minCvd = b.cumDelta;
        if (b.cumDelta > maxCvd) maxCvd = b.cumDelta;
      }

      const midY = paneTop + cvdPaneH / 2;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.15)';
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(W - priceAxisW, midY);
      ctx.stroke();

      visibleBars.forEach((b, i) => {
        const x = i * barWidth + 4;
        const w = Math.max(4, barWidth - 8);
        const h = (Math.abs(b.delta) / maxAbsDelta) * (cvdPaneH * 0.42);
        ctx.fillStyle = b.delta >= 0 ? 'rgba(16, 185, 129, 0.5)' : 'rgba(239, 68, 68, 0.5)';
        if (b.delta >= 0) ctx.fillRect(x, midY - h, w, h);
        else ctx.fillRect(x, midY, w, h);
      });

      const cvdSpan = Math.max(1, maxCvd - minCvd);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      visibleBars.forEach((b, i) => {
        const x = i * barWidth + barWidth / 2;
        const y = paneTop + cvdPaneH - 12 - ((b.cumDelta - minCvd) / cvdSpan) * (cvdPaneH - 24);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = '10px JetBrains Mono, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const lastBar = visibleBars[visibleBars.length - 1];
      ctx.fillText(
        `DELTA: ${lastBar.delta >= 0 ? '+' : ''}${formatCompact(lastBar.delta, instrument.volDecimals)}  |  CVD: ${formatCompact(lastBar.cumDelta, instrument.volDecimals)}`,
        8,
        paneTop + 5
      );
    }

    // Current Price Tag
    const lastBar = bars[bars.length - 1];
    if (lastBar) {
      const yLast = priceToY(lastBar.close);
      if (yLast >= 0 && yLast <= mainH) {
        const isUp = lastBar.close >= lastBar.open;
        ctx.strokeStyle = isUp ? 'rgba(16, 185, 129, 0.5)' : 'rgba(239, 68, 68, 0.5)';
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(0, yLast);
        ctx.lineTo(W - priceAxisW, yLast);
        ctx.stroke();
        ctx.setLineDash([]);

      // Current session price line across chart
      ctx.save();
      ctx.setLineDash([2, 4]);
      ctx.strokeStyle = isUp ? 'rgba(38, 166, 154, 0.4)' : 'rgba(239, 83, 80, 0.4)';
      ctx.beginPath();
      ctx.moveTo(0, yLast);
      ctx.lineTo(W - priceAxisW, yLast);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = isUp ? '#26a69a' : '#ef5350';
      ctx.fillRect(W - priceAxisW + 1, yLast - 8, priceAxisW - 2, 16);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px JetBrains Mono, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(lastBar.close.toFixed(instrument.priceDecimals), W - priceAxisW + 6, yLast);
      }
    }

    // Axes Borders
    ctx.strokeStyle = '#1e293b';
    ctx.beginPath();
    ctx.moveTo(W - priceAxisW + 0.5, 0);
    ctx.lineTo(W - priceAxisW + 0.5, H - timeAxisH);
    ctx.moveTo(0, H - timeAxisH + 0.5);
    ctx.lineTo(W, H - timeAxisH + 0.5);
    ctx.stroke();

    // Crosshair
    if (mousePos && mousePos.x < W - priceAxisW && mousePos.y < H - timeAxisH) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mousePos.x, 0);
      ctx.lineTo(mousePos.x, H - timeAxisH);
      ctx.moveTo(0, mousePos.y);
      ctx.lineTo(W - priceAxisW, mousePos.y);
      ctx.stroke();
      ctx.restore();

      if (mousePos.y < mainH) {
        const hoverPrice = yToPrice(mousePos.y);
        ctx.fillStyle = '#334155';
        ctx.fillRect(W - priceAxisW + 2, mousePos.y - 9, priceAxisW - 4, 18);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '11px JetBrains Mono, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(hoverPrice.toFixed(instrument.priceDecimals), W - priceAxisW + 7, mousePos.y);
      }
    }
  }, [
    bars,
    book,
    heatmapMap,
    bubbles,
    vp,
    amt,
    gex,
    layout,
    size,
    barWidth,
    scrollOffset,
    priceScaleZoom,
    priceOffset,
    mousePos,
    instrument,
    priceStep,
    mode,
    showClusters,
    showVolumeProfile,
    showImbalances,
    showCvd,
    showHeatmap,
    showBubbles,
    showAmt,
    showGex,
  ]);

  const getCurrentVisibleBars = () => {
    const { plotW } = layout;
    const visibleCount = Math.max(3, Math.floor(plotW / barWidth));
    const maxOffset = Math.max(0, bars.length - visibleCount);
    const clampedOffset = Math.min(maxOffset, Math.max(0, scrollOffset));
    const endIdx = bars.length - clampedOffset;
    const startIdx = Math.max(0, endIdx - visibleCount);
    return bars.slice(startIdx, endIdx);
  };

  const computeHoverHud = (x: number, y: number) => {
    if (bars.length === 0) {
      setHoverInfo(null);
      return;
    }
    const { mainH } = layout;
    const visibleBars = getCurrentVisibleBars();

    const barIdx = Math.min(visibleBars.length - 1, Math.max(0, Math.floor(x / barWidth)));
    const bar = visibleBars[barIdx];
    if (!bar) return;

    const { minP, priceRange } = computePriceBounds(visibleBars);
    const price = minP + ((mainH - y) / mainH) * priceRange;
    const qp = quantizePrice(price, priceStep);
    const col = heatmapMap.map.get(bar.time);
    const restingLiq = col?.get(qp) ?? null;
    setHoverInfo({ bar, price, restingLiq });
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const onPriceAxis = x >= layout.W - layout.priceAxisW;

    if (e.shiftKey || onPriceAxis) {
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setPriceScaleZoom((z) => Math.min(4.0, Math.max(0.25, z * factor)));
    } else if (Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      const delta = e.deltaY < 0 ? 8 : -8;
      setBarWidth((w) => Math.min(160, Math.max(16, w + delta)));
    } else {
      setScrollOffset((off) => Math.max(0, off + (e.deltaX > 0 ? -1 : 1)));
    }
  };

  const resetView = () => {
    setPriceScaleZoom(1.0);
    setPriceOffset(0);
    setScrollOffset(0);
  };

  const isCustomView = scrollOffset !== 0 || priceScaleZoom !== 1.0 || priceOffset !== 0;

  return (
    <div
      ref={containerRef}
      className="chart-canvas-wrap"
      style={{ cursor: cursorStyle }}
      onWheel={handleWheel}
      onDoubleClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        if (e.clientX - rect.left >= layout.W - layout.priceAxisW) {
          resetView();
        }
      }}
      onMouseDown={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        const visibleCount = Math.max(3, Math.floor(layout.plotW / barWidth));
        const maxOffset = Math.max(0, bars.length - visibleCount);
        const clampedOffset = Math.min(maxOffset, Math.max(0, scrollOffset));
        const endIdx = bars.length - clampedOffset;
        const startIdx = Math.max(0, endIdx - visibleCount);
        const visibleBars = bars.slice(startIdx, endIdx);
        const { priceRange } = computePriceBounds(visibleBars);

        if (x >= layout.W - layout.priceAxisW && y < layout.mainH) {
          dragRef.current = {
            mode: 'priceZoom',
            startX: e.clientX,
            startY: e.clientY,
            startOffset: scrollOffset,
            startPriceOffset: priceOffset,
            startPriceZoom: priceScaleZoom,
            startBarWidth: barWidth,
            priceRangeAtStart: priceRange,
          };
          setCursorStyle('ns-resize');
        } else if (y >= layout.H - layout.timeAxisH) {
          dragRef.current = {
            mode: 'timeZoom',
            startX: e.clientX,
            startY: e.clientY,
            startOffset: scrollOffset,
            startPriceOffset: priceOffset,
            startPriceZoom: priceScaleZoom,
            startBarWidth: barWidth,
            priceRangeAtStart: priceRange,
          };
          setCursorStyle('ew-resize');
        } else {
          dragRef.current = {
            mode: 'pan',
            startX: e.clientX,
            startY: e.clientY,
            startOffset: scrollOffset,
            startPriceOffset: priceOffset,
            startPriceZoom: priceScaleZoom,
            startBarWidth: barWidth,
            priceRangeAtStart: priceRange,
          };
          setCursorStyle('grabbing');
        }
      }}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        setMousePos({ x, y });
        computeHoverHud(x, y);

        const d = dragRef.current;
        if (d.mode === 'none') {
          if (x >= layout.W - layout.priceAxisW && y < layout.mainH) {
            setCursorStyle('ns-resize');
          } else if (y >= layout.H - layout.timeAxisH) {
            setCursorStyle('ew-resize');
          } else {
            setCursorStyle('crosshair');
          }
          return;
        }

        if (d.mode === 'pan') {
          const dx = e.clientX - d.startX;
          const dy = e.clientY - d.startY;
          const barDelta = Math.round(dx / Math.max(10, barWidth));
          setScrollOffset(Math.max(0, d.startOffset + barDelta));
          const pricePerPx = d.priceRangeAtStart / Math.max(100, layout.mainH);
          setPriceOffset(d.startPriceOffset + dy * pricePerPx);
        } else if (d.mode === 'priceZoom') {
          const dy = e.clientY - d.startY;
          const zoomFactor = Math.exp(-dy * 0.008);
          setPriceScaleZoom(Math.min(4.0, Math.max(0.25, d.startPriceZoom * zoomFactor)));
        } else if (d.mode === 'timeZoom') {
          const dx = e.clientX - d.startX;
          setBarWidth(Math.min(160, Math.max(16, d.startBarWidth + Math.round(dx * 0.25))));
        }
      }}
      onMouseUp={() => {
        dragRef.current.mode = 'none';
        setCursorStyle('crosshair');
      }}
      onMouseLeave={() => {
        dragRef.current.mode = 'none';
        setCursorStyle('crosshair');
        setMousePos(null);
        setHoverInfo(null);
      }}
      onTouchStart={(e) => {
        if (e.touches.length === 1) {
          const t = e.touches[0];
          const rect = e.currentTarget.getBoundingClientRect();
          const x = t.clientX - rect.left;
          const y = t.clientY - rect.top;
          setMousePos({ x, y });
          computeHoverHud(x, y);

          const vb = getCurrentVisibleBars();
          const { priceRange } = computePriceBounds(vb);
          touchRef.current = {
            startX: t.clientX,
            startY: t.clientY,
            startOffset: scrollOffset,
            startPriceOffset: priceOffset,
            priceRangeAtStart: priceRange,
            initialDistance: null,
            startBarWidth: barWidth,
            startPriceZoom: priceScaleZoom,
          };
        } else if (e.touches.length === 2) {
          const t1 = e.touches[0];
          const t2 = e.touches[1];
          const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
          const vb = getCurrentVisibleBars();
          const { priceRange } = computePriceBounds(vb);
          touchRef.current = {
            startX: (t1.clientX + t2.clientX) / 2,
            startY: (t1.clientY + t2.clientY) / 2,
            startOffset: scrollOffset,
            startPriceOffset: priceOffset,
            priceRangeAtStart: priceRange,
            initialDistance: Math.max(10, dist),
            startBarWidth: barWidth,
            startPriceZoom: priceScaleZoom,
          };
        }
      }}
      onTouchMove={(e) => {
        if (e.touches.length === 1 && touchRef.current.initialDistance === null) {
          const t = e.touches[0];
          const rect = e.currentTarget.getBoundingClientRect();
          const x = t.clientX - rect.left;
          const y = t.clientY - rect.top;
          setMousePos({ x, y });
          computeHoverHud(x, y);

          const dx = t.clientX - touchRef.current.startX;
          const dy = t.clientY - touchRef.current.startY;
          const barDelta = Math.round(dx / Math.max(10, barWidth));
          setScrollOffset(Math.max(0, touchRef.current.startOffset + barDelta));
          const pricePerPx = touchRef.current.priceRangeAtStart / Math.max(100, layout.mainH);
          setPriceOffset(touchRef.current.startPriceOffset + dy * pricePerPx);
        } else if (e.touches.length === 2 && touchRef.current.initialDistance) {
          const t1 = e.touches[0];
          const t2 = e.touches[1];
          const currentDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
          const ratio = currentDist / touchRef.current.initialDistance;
          const newBarW = Math.min(160, Math.max(16, Math.round(touchRef.current.startBarWidth * ratio)));
          setBarWidth(newBarW);
        }
      }}
      onTouchEnd={() => {
        touchRef.current.initialDistance = null;
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ display: 'block', width: '100%', height: '100%', touchAction: 'none' }}
      />

      {/* Top-left Legends & Hover OHLCV/Liquidity HUD */}
      <div className="vp-legend">
        {vp.pocPrice > 0 && showVolumeProfile && (
          <>
            <span className="tag-poc">POC {vp.pocPrice.toFixed(instrument.priceDecimals)}</span>
            <span className="tag-va">VAH {vp.vah.toFixed(instrument.priceDecimals)}</span>
            <span className="tag-va">VAL {vp.val.toFixed(instrument.priceDecimals)}</span>
          </>
        )}
        {showAmt && amt.currentVwap > 0 && (
          <span className="tag-vwap">VWAP {amt.currentVwap.toFixed(instrument.priceDecimals)}</span>
        )}
        {showGex && gex && (
          <span
            className={gex.regime === 'POSITIVE_GAMMA' ? 'tag-gex-pos' : 'tag-gex-neg'}
            title={`GEX Regime: ${gex.regime} (${gex.totalNetGex >= 0 ? 'Нижча' : 'Вища'} волатильність)\nCall Wall: ${gex.callWall}\nPut Wall: ${gex.putWall}\nZero Gamma Flip: ${gex.zeroGamma}`}
          >
            <span className="gex-tag-desktop">
              {gex.regime === 'POSITIVE_GAMMA' ? '+GEX' : '-GEX'} | CW: {gex.callWall.toFixed(instrument.priceDecimals)} | PW: {gex.putWall.toFixed(instrument.priceDecimals)}
              {gex.impliedVolPct ? ` | IV: ${gex.impliedVolPct.toFixed(1)}%` : ''}
            </span>
            <span className="gex-tag-mobile">
              {gex.regime === 'POSITIVE_GAMMA' ? '+GEX' : '-GEX'}
            </span>
          </span>
        )}
        {hoverInfo && (
          <span className="tag-hud">
            C {hoverInfo.bar.close.toFixed(instrument.priceDecimals)} | Δ{' '}
            {hoverInfo.bar.delta >= 0 ? '+' : ''}
            {formatCompact(hoverInfo.bar.delta, instrument.volDecimals)}
            {hoverInfo.restingLiq !== null &&
              ` | Rest @ ${quantizePrice(hoverInfo.price, priceStep).toFixed(
                instrument.priceDecimals
              )}: ${formatCompact(hoverInfo.restingLiq, instrument.volDecimals)}`}
          </span>
        )}
      </div>

      {/* Bottom-right Interactive Zoom & Auto-Fit Controls */}
      <div className="chart-zoom-controls">
        <button
          type="button"
          className="zoom-btn"
          onClick={() => setBarWidth((w) => Math.min(160, w + 12))}
          title="Розширити бари (Horizontal Zoom In)"
        >
          ↔+
        </button>
        <button
          type="button"
          className="zoom-btn"
          onClick={() => setBarWidth((w) => Math.max(16, w - 12))}
          title="Звузити бари (Horizontal Zoom Out)"
        >
          ↔−
        </button>
        <button
          type="button"
          className="zoom-btn"
          onClick={() => setPriceScaleZoom((z) => Math.min(4.0, z * 1.2))}
          title="Збільшити шкалу цін (Vertical Zoom In)"
        >
          ↕+
        </button>
        <button
          type="button"
          className="zoom-btn"
          onClick={() => setPriceScaleZoom((z) => Math.max(0.25, z * 0.82))}
          title="Стиснути шкалу цін (побачити ордери вище/нижче)"
        >
          ↕−
        </button>
        {isCustomView && (
          <button
            type="button"
            className="zoom-btn latest"
            onClick={resetView}
            title="Auto-Fit & Latest"
          >
            Auto ↺
          </button>
        )}
      </div>
    </div>
  );
};
