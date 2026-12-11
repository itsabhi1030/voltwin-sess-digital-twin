/**
 * WaveformCharts.tsx - Time-Proportional Interactive SVG Charts
 * Supports labeled axes, Zoom In/Out/Reset, Drag-to-Zoom, Time-Range filtering,
 * and accurate offline gap breaks + shaded downtime bands.
 */

import React, { useState, useRef, useMemo, useEffect, useId } from 'react';
import { createPortal } from 'react-dom';
import { ZoomIn, ZoomOut, RotateCcw, Maximize2, X, Check, Columns2, Crosshair } from 'lucide-react';
import { TelemetryRecord, PackConfigSpec, HistoryGap } from '../types';
import { TimeRangeBar, TimeFilterValue } from './TimeRangeBar';

type ChannelId = 'voltage' | 'soc' | 'thermal' | 'current' | 'lux';
const ALL_CHANNELS: ChannelId[] = ['voltage', 'soc', 'thermal', 'current', 'lux'];

interface WaveformChartsProps {
  history: TelemetryRecord[];
  packConfig: PackConfigSpec;
  gaps?: HistoryGap[];
  windowStartMs?: number;
  windowEndMs?: number;
  timeFilter?: TimeFilterValue;
  onTimeFilterChange?: (next: TimeFilterValue) => void;
  includeLivePreset?: boolean;
  isLoadingHistory?: boolean;
  isHistoryMode?: boolean;
}

interface SeriesSpec {
  id: string;
  color: string;
  fillGradient?: boolean;
  dashed?: boolean;
  label?: string;
  getValue: (pt: TelemetryRecord) => number;
}

interface DataPoint {
  ts: number;
  timeStr: string;
  vals: number[];
}

const GAP_BREAK_MS = 30_000;

const formatTimeTick = (ms: number, spanMs: number): string => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  if (spanMs > 18 * 3600_000) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[d.getMonth()]} ${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return hms;
};

interface InteractiveChartProps {
  title: React.ReactNode;
  yAxisLabel: string;
  unit: string;
  headerRight: React.ReactNode;
  points: DataPoint[];
  series: SeriesSpec[];
  baseStartMs: number;
  baseEndMs: number;
  gaps: HistoryGap[];
  minBound?: number;
  maxBound?: number;
  formatTick?: (v: number) => string;
  emptyOverlay?: string | null;
  onExpand?: () => void;
  isModalCard?: boolean;
  plotHeightClass?: string;
  externalHoverMs?: number | null;
  onHoverMsChange?: (ms: number | null) => void;
  className?: string;
}

const formatSpanBadge = (ms: number): string => {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  if (ms < 3600_000) return `${(ms / 60_000).toFixed(1)}m`;
  if (ms < 48 * 3600_000) return `${(ms / 3600_000).toFixed(1)}h`;
  return `${(ms / 86_400_000).toFixed(1)}d`;
};

const MIN_ZOOM_SPAN_MS = 1_000;

const InteractiveChartCard: React.FC<InteractiveChartProps> = ({
  title,
  yAxisLabel,
  unit,
  headerRight,
  points,
  series,
  baseStartMs,
  baseEndMs,
  gaps,
  minBound,
  maxBound,
  formatTick = (v) => v.toFixed(1),
  emptyOverlay = null,
  onExpand,
  isModalCard = false,
  plotHeightClass = 'h-[145px]',
  externalHoverMs,
  onHoverMsChange,
  className = '',
}) => {
  const gradUid = useId().replace(/:/g, '');
  const [zoomTimeRange, setZoomTimeRange] = useState<[number, number] | null>(null);
  const [dragPct, setDragPct] = useState<[number, number] | null>(null);
  const [localHoverMs, setLocalHoverMs] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const hoverMs = externalHoverMs !== undefined ? externalHoverMs : localHoverMs;
  const setHover = (ms: number | null) => {
    setLocalHoverMs(ms);
    if (onHoverMsChange) onHoverMsChange(ms);
  };

  const viewStartMs = zoomTimeRange ? zoomTimeRange[0] : baseStartMs;
  const viewEndMs = zoomTimeRange ? zoomTimeRange[1] : baseEndMs;
  const viewSpanMs = Math.max(1000, viewEndMs - viewStartMs);
  const isZoomed = zoomTimeRange !== null;

  const visiblePoints = useMemo(
    () => points.filter((p) => p.ts >= viewStartMs && p.ts <= viewEndMs),
    [points, viewStartMs, viewEndMs]
  );

  const visibleGaps = useMemo(
    () =>
      gaps
        .map((g) => ({
          ...g,
          cStart: Math.max(viewStartMs, g.startMs),
          cEnd: Math.min(viewEndMs, g.endMs),
        }))
        .filter((g) => g.cEnd > g.cStart),
    [gaps, viewStartMs, viewEndMs]
  );

  // Split visible points into contiguous online segments (breaking lines across offline gaps >30s)
  const segments = useMemo(() => {
    const segs: DataPoint[][] = [];
    if (visiblePoints.length === 0) return segs;
    let curr: DataPoint[] = [visiblePoints[0]];
    for (let i = 1; i < visiblePoints.length; i++) {
      if (visiblePoints[i].ts - visiblePoints[i - 1].ts > GAP_BREAK_MS) {
        segs.push(curr);
        curr = [visiblePoints[i]];
      } else {
        curr.push(visiblePoints[i]);
      }
    }
    segs.push(curr);
    return segs;
  }, [visiblePoints]);

  const allVals = visiblePoints.flatMap((p) => p.vals);
  const rawMin = allVals.length ? Math.min(...allVals) : 0;
  const rawMax = allVals.length ? Math.max(...allVals) : 1;

  let yMin = minBound !== undefined ? Math.min(minBound, rawMin) : rawMin;
  let yMax = maxBound !== undefined ? Math.max(maxBound, rawMax) : rawMax;
  if (minBound !== undefined && maxBound === undefined) {
    yMax = yMax - yMin < 0.01 ? yMin + 100 : yMax + (yMax - yMin) * 0.2;
  } else if (yMax - yMin < 0.01) {
    yMin -= 1;
    yMax += 1;
  } else if (minBound === undefined && maxBound === undefined) {
    const pad = (yMax - yMin) * 0.12;
    yMin -= pad;
    yMax += pad;
  }

  const svgW = isModalCard ? 860 : 520;
  const svgH = isModalCard ? 280 : 140;

  const buildSegmentPaths = (seg: DataPoint[], seriesIdx: number) => {
    const ySpan = yMax - yMin || 1;
    const coords = seg.map((p) => {
      const x = ((p.ts - viewStartMs) / viewSpanMs) * svgW;
      const norm = Math.max(0, Math.min(1, (p.vals[seriesIdx] - yMin) / ySpan));
      const y = svgH - norm * svgH;
      return { x, y };
    });
    if (coords.length === 1) {
      return { line: '', area: '', single: coords[0] };
    }
    const line = `M ${coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' L ')}`;
    const area = `${line} L ${coords[coords.length - 1].x.toFixed(1)},${svgH} L ${coords[0].x.toFixed(
      1
    )},${svgH} Z`;
    return { line, area, single: null };
  };

  const baseSpanMs = Math.max(MIN_ZOOM_SPAN_MS, baseEndMs - baseStartMs);
  const maxZoomSpanMs = Math.max(baseSpanMs * 16, 48 * 3600_000);

  const handleZoomIn = () => {
    if (viewSpanMs <= MIN_ZOOM_SPAN_MS + 50) return;
    const mid = (viewStartMs + viewEndMs) / 2;
    const nextSpan = Math.max(MIN_ZOOM_SPAN_MS, viewSpanMs * 0.55);
    if (viewSpanMs > baseSpanMs && nextSpan <= baseSpanMs) {
      setZoomTimeRange(null);
      return;
    }
    setZoomTimeRange([mid - nextSpan / 2, mid + nextSpan / 2]);
  };

  const handleZoomOut = () => {
    if (viewSpanMs >= maxZoomSpanMs - 100) return;
    const mid = (viewStartMs + viewEndMs) / 2;
    const nextSpan = Math.min(maxZoomSpanMs, viewSpanMs / 0.55);
    if (viewSpanMs < baseSpanMs * 0.98 && nextSpan >= baseSpanMs) {
      setZoomTimeRange(null);
      return;
    }
    setZoomTimeRange([mid - nextSpan / 2, mid + nextSpan / 2]);
  };

  const handleReset = () => {
    setZoomTimeRange(null);
    setDragPct(null);
  };

  const getRelPct = (clientX: number): number => {
    if (!plotRef.current) return 0;
    const rect = plotRef.current.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (emptyOverlay) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pct = getRelPct(e.clientX);
    setDragPct([pct, pct]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pct = getRelPct(e.clientX);
    if (dragPct) {
      setDragPct([dragPct[0], pct]);
    }
    if (!emptyOverlay) {
      setHover(viewStartMs + pct * viewSpanMs);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragPct) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const p1 = Math.min(dragPct[0], dragPct[1]);
    const p2 = Math.max(dragPct[0], dragPct[1]);
    setDragPct(null);

    if (p2 - p1 > 0.015) {
      const ns = viewStartMs + p1 * viewSpanMs;
      const ne = viewStartMs + p2 * viewSpanMs;
      if (ne - ns >= MIN_ZOOM_SPAN_MS) {
        setZoomTimeRange([ns, ne]);
      }
    }
  };

  // Compute snapped trajectory dot(s) directly along the active line segment at hoverMs
  const hoverInfo = useMemo(() => {
    if (hoverMs === null || hoverMs < viewStartMs || hoverMs > viewEndMs) return null;
    const leftPct = Math.max(0, Math.min(100, ((hoverMs - viewStartMs) / viewSpanMs) * 100));
    const inGap = visibleGaps.find((g) => hoverMs >= g.cStart && hoverMs <= g.cEnd);
    if (inGap || visiblePoints.length === 0) {
      return { leftPct, inGap: true, timeStr: formatTimeTick(hoverMs, viewSpanMs), dots: [] as { color: string; label?: string; val: number; topPct: number }[] };
    }

    // Find segment & bracketing points around hoverMs
    const ySpan = yMax - yMin || 1;
    let matchedSeg: DataPoint[] | null = null;
    for (const seg of segments) {
      if (seg.length === 0) continue;
      if (hoverMs >= seg[0].ts && hoverMs <= seg[seg.length - 1].ts) {
        matchedSeg = seg;
        break;
      }
    }

    // If cursor is slightly before first or after last point (within non-gap tolerance), snap to nearest endpoint
    if (!matchedSeg) {
      let best = visiblePoints[0];
      let bestDist = Math.abs(best.ts - hoverMs);
      for (let i = 1; i < visiblePoints.length; i++) {
        const d = Math.abs(visiblePoints[i].ts - hoverMs);
        if (d < bestDist) {
          best = visiblePoints[i];
          bestDist = d;
        }
      }
      if (bestDist > Math.max(GAP_BREAK_MS, viewSpanMs * 0.08)) {
        return { leftPct, inGap: true, timeStr: formatTimeTick(hoverMs, viewSpanMs), dots: [] };
      }
      const snappedPct = ((best.ts - viewStartMs) / viewSpanMs) * 100;
      const dots = series.map((s, sIdx) => {
        const val = best.vals[sIdx] ?? 0;
        const norm = Math.max(0, Math.min(1, (val - yMin) / ySpan));
        return { color: s.color, label: s.label, val, topPct: (1 - norm) * 100 };
      });
      return { leftPct: snappedPct, inGap: false, timeStr: best.timeStr, dots };
    }

    // Linearly interpolate on the exact plotted line segment so dot rides smoothly on the trajectory
    let p0 = matchedSeg[0];
    let p1 = matchedSeg[matchedSeg.length - 1];
    for (let i = 0; i < matchedSeg.length - 1; i++) {
      if (hoverMs >= matchedSeg[i].ts && hoverMs <= matchedSeg[i + 1].ts) {
        p0 = matchedSeg[i];
        p1 = matchedSeg[i + 1];
        break;
      }
    }
    const segSpan = p1.ts - p0.ts;
    const ratio = segSpan > 0 ? (hoverMs - p0.ts) / segSpan : 0;
    const dots = series.map((s, sIdx) => {
      const v0 = p0.vals[sIdx] ?? 0;
      const v1 = p1.vals[sIdx] ?? v0;
      const val = v0 + ratio * (v1 - v0);
      const norm = Math.max(0, Math.min(1, (val - yMin) / ySpan));
      return { color: s.color, label: s.label, val, topPct: (1 - norm) * 100 };
    });

    return {
      leftPct,
      inGap: false,
      timeStr: formatTimeTick(hoverMs, viewSpanMs),
      dots,
    };
  }, [hoverMs, viewStartMs, viewSpanMs, visibleGaps, visiblePoints, segments, series, yMin, yMax]);

  const yTicks = [yMax, yMin + (yMax - yMin) * 0.66, yMin + (yMax - yMin) * 0.33, yMin];
  const xTicks = [
    formatTimeTick(viewStartMs, viewSpanMs),
    formatTimeTick((viewStartMs + viewEndMs) / 2, viewSpanMs),
    formatTimeTick(viewEndMs, viewSpanMs),
  ];

  return (
    <div
      className={`bg-[#0B1C15] rounded-2xl p-4 shadow-sm transition-colors ${
        isModalCard
          ? 'border border-emerald-700/60 bg-[#0A1913]/95 shadow-xl flex flex-col justify-between'
          : 'border border-emerald-900/50'
      } ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-2">
          <span className={`${isModalCard ? 'text-base' : 'text-sm'} tracking-wider font-bold font-mono whitespace-nowrap`}>
            {title}
          </span>
          {isZoomed && (
            <span className="px-2 py-0.5 text-[11px] font-mono rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 whitespace-nowrap">
              ZOOMED · {formatSpanBadge(viewSpanMs)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {headerRight}
          <div className="flex items-center gap-1 ml-1 bg-[#06130E] border border-emerald-900/50 rounded-lg p-0.5">
            <button
              type="button"
              onClick={handleZoomIn}
              title="Zoom In (down to 1s)"
              disabled={viewSpanMs <= MIN_ZOOM_SPAN_MS + 50}
              className="p-1 rounded hover:bg-emerald-900/50 text-slate-300 disabled:opacity-40 transition-colors"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleZoomOut}
              title="Zoom Out (up to 16x / 48h)"
              disabled={viewSpanMs >= maxZoomSpanMs - 100}
              className="p-1 rounded hover:bg-emerald-900/50 text-slate-300 disabled:opacity-40 transition-colors"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleReset}
              title="Reset Zoom"
              disabled={!isZoomed}
              className="p-1 rounded hover:bg-emerald-900/50 text-emerald-400 disabled:text-slate-400 disabled:opacity-40 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            {!isModalCard && onExpand && (
              <button
                type="button"
                onClick={onExpand}
                title="Open Enlarged View"
                className="p-1 rounded hover:bg-emerald-900/50 text-emerald-300 transition-colors border-l border-emerald-900/50 pl-1.5"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="bg-[#050E0A] rounded-xl border border-emerald-900/40 p-2.5 select-none">
        <div className="flex items-stretch gap-2">
          {/* Y-Axis Title + Ticks */}
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="-rotate-180 [writing-mode:vertical-rl] text-xs font-mono text-slate-400 tracking-wide text-center whitespace-nowrap">
              {yAxisLabel}
            </span>
            <div className={`flex flex-col justify-between ${plotHeightClass} text-right text-xs font-mono text-slate-400 pr-1.5 min-w-[54px] whitespace-nowrap`}>
              {yTicks.map((tv, idx) => (
                <span key={idx}>
                  {formatTick(tv)}
                  {unit}
                </span>
              ))}
            </div>
          </div>

          {/* Plot Surface */}
          <div
            ref={plotRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={() => setHover(null)}
            onDoubleClick={handleReset}
            className={`relative flex-1 ${plotHeightClass} overflow-hidden border-l border-b border-emerald-900/60 ${
              emptyOverlay ? 'cursor-default' : 'cursor-crosshair'
            }`}
          >
            {/* Horizontal gridlines */}
            <div className="absolute inset-0 flex flex-col justify-between pointer-events-none">
              <div className="border-t border-emerald-900/30 border-dashed" />
              <div className="border-t border-emerald-900/30 border-dashed" />
              <div className="border-t border-emerald-900/30 border-dashed" />
              <div />
            </div>

            {/* Shaded Offline Gaps */}
            {!emptyOverlay &&
              visibleGaps.map((g, idx) => {
                const leftPct = ((g.cStart - viewStartMs) / viewSpanMs) * 100;
                const widthPct = ((g.cEnd - g.cStart) / viewSpanMs) * 100;
                return (
                  <div
                    key={idx}
                    className="absolute top-0 bottom-0 bg-rose-500/10 border-x border-rose-500/20 pointer-events-none flex items-end justify-center pb-1"
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  >
                    {widthPct > 14 && (
                      <span className="text-[11px] font-mono uppercase tracking-wider text-rose-400/80 whitespace-nowrap">
                        Offline
                      </span>
                    )}
                  </div>
                );
              })}

            {emptyOverlay ? (
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="px-3.5 py-2 rounded-lg bg-[#0B1C15]/90 border border-emerald-900/60 text-sm font-mono text-slate-400 whitespace-nowrap">
                  {emptyOverlay}
                </span>
              </div>
            ) : (
              <>
                <svg
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  preserveAspectRatio="none"
                  className="w-full h-full overflow-visible"
                >
                  <defs>
                    {series.map((s) =>
                      s.fillGradient ? (
                        <linearGradient key={s.id} id={`grad-${gradUid}-${s.id}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={s.color} stopOpacity="0.28" />
                          <stop offset="100%" stopColor={s.color} stopOpacity="0.0" />
                        </linearGradient>
                      ) : null
                    )}
                  </defs>
                  {series.map((s, sIdx) =>
                    segments.map((seg, segIdx) => {
                      const { line, area, single } = buildSegmentPaths(seg, sIdx);
                      if (single) {
                        return (
                          <circle
                            key={`${s.id}-${segIdx}`}
                            cx={single.x}
                            cy={single.y}
                            r={isModalCard ? '4' : '3'}
                            fill={s.color}
                          />
                        );
                      }
                      return (
                        <g key={`${s.id}-${segIdx}`}>
                          {s.fillGradient && <path d={area} fill={`url(#grad-${gradUid}-${s.id})`} />}
                          <path
                            d={line}
                            fill="none"
                            stroke={s.color}
                            strokeWidth="2.5"
                            vectorEffect="non-scaling-stroke"
                            strokeDasharray={s.dashed ? '6 4' : undefined}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </g>
                      );
                    })
                  )}
                </svg>

                {/* Hover Crosshair, Trajectory Dot(s) & Tooltip */}
                {hoverInfo && !dragPct && (
                  <>
                    <div
                      className="absolute top-0 bottom-0 w-px bg-emerald-400/50 pointer-events-none"
                      style={{ left: `${hoverInfo.leftPct}%` }}
                    />
                    {!hoverInfo.inGap &&
                      hoverInfo.dots.map((dot, idx) => (
                        <div
                          key={idx}
                          className="absolute w-3 h-3 rounded-full -translate-x-1/2 -translate-y-1/2 pointer-events-none z-10 border-2 border-[#050E0A]"
                          style={{
                            left: `${hoverInfo.leftPct}%`,
                            top: `${dot.topPct}%`,
                            backgroundColor: dot.color,
                            boxShadow: `0 0 0 3px ${dot.color}38`,
                          }}
                        />
                      ))}
                    <div
                      className="absolute top-1.5 px-2.5 py-1 rounded bg-[#071610]/95 border border-emerald-700/60 text-xs font-mono text-slate-100 pointer-events-none whitespace-nowrap shadow-md z-20"
                      style={{
                        left: hoverInfo.leftPct > 65 ? undefined : `${Math.min(85, hoverInfo.leftPct + 2)}%`,
                        right: hoverInfo.leftPct > 65 ? `${100 - hoverInfo.leftPct + 2}%` : undefined,
                      }}
                    >
                      {hoverInfo.inGap || hoverInfo.dots.length === 0 ? (
                        <span className="text-rose-400 font-semibold">
                          {hoverInfo.timeStr} · Offline
                        </span>
                      ) : (
                        <>
                          <span className="text-slate-400 mr-1.5">{hoverInfo.timeStr}</span>
                          {hoverInfo.dots.map((d, i) => (
                            <span key={i} style={{ color: d.color }} className="font-bold mr-1.5 last:mr-0">
                              {d.label ? `${d.label}: ` : ''}
                              {formatTick(d.val)}
                              {unit}
                            </span>
                          ))}
                        </>
                      )}
                    </div>
                  </>
                )}

                {/* Drag-to-Zoom Overlay */}
                {dragPct && (
                  <div
                    className="absolute top-0 bottom-0 bg-emerald-400/20 border-x border-emerald-400 pointer-events-none"
                    style={{
                      left: `${Math.min(dragPct[0], dragPct[1]) * 100}%`,
                      width: `${Math.abs(dragPct[1] - dragPct[0]) * 100}%`,
                    }}
                  />
                )}
              </>
            )}
          </div>
        </div>

        {/* X-Axis Timestamps */}
        <div className="flex items-center justify-between pl-[74px] pr-1 pt-1.5 text-xs font-mono text-slate-400 whitespace-nowrap">
          <span>{xTicks[0]}</span>
          <span>{xTicks[1]} · Time</span>
          <span>{xTicks[2]}</span>
        </div>
      </div>
    </div>
  );
};

export const WaveformCharts: React.FC<WaveformChartsProps> = ({
  history,
  packConfig,
  gaps: providedGaps,
  windowStartMs,
  windowEndMs,
  timeFilter,
  onTimeFilterChange,
  includeLivePreset = true,
  isLoadingHistory = false,
  isHistoryMode = false,
}) => {
  const [activeChannel, setActiveChannel] = useState<'all' | ChannelId>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalChannels, setModalChannels] = useState<ChannelId[]>(['voltage', 'current']);
  const [syncCursor, setSyncCursor] = useState(true);
  const [sharedHoverMs, setSharedHoverMs] = useState<number | null>(null);

  const isHistoricalRange = isHistoryMode || (timeFilter !== undefined && timeFilter.preset !== 'live');

  const data = useMemo(
    () => (isHistoricalRange ? history : history.slice(-80)),
    [history, isHistoricalRange]
  );

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalOpen(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [modalOpen]);

  const baseStartMs =
    windowStartMs !== undefined
      ? windowStartMs
      : data.length >= 2
      ? data[0].timestamp
      : Date.now() - 60_000;
  const baseEndMs =
    windowEndMs !== undefined
      ? windowEndMs
      : data.length >= 2
      ? Math.max(data[data.length - 1].timestamp, baseStartMs + 1000)
      : Date.now();

  // Compute offline gaps automatically in Live mode if not provided by backend
  const gaps = useMemo<HistoryGap[]>(() => {
    if (providedGaps) return providedGaps;
    const out: HistoryGap[] = [];
    for (let i = 1; i < data.length; i++) {
      const prev = data[i - 1].timestamp;
      const curr = data[i].timestamp;
      if (curr - prev > GAP_BREAK_MS) {
        out.push({
          startMs: prev,
          endMs: curr,
          durationMs: curr - prev,
          startStr: data[i - 1].timeStr,
          endStr: data[i].timeStr,
        });
      }
    }
    return out;
  }, [providedGaps, data]);

  const vSeries: SeriesSpec[] = useMemo(
    () => [{ id: 'v', color: '#06B6D4', fillGradient: true, getValue: (d) => d.voltage }],
    []
  );
  const socSeries: SeriesSpec[] = useMemo(
    () => [{ id: 'soc', color: '#10B981', fillGradient: true, getValue: (d) => d.soc }],
    []
  );
  const hasSurface = data.some((d) => d.batteryTemp !== undefined && d.batteryTemp !== null);
  const thermalSeries: SeriesSpec[] = useMemo(
    () => [
      { id: 'amb', label: 'Amb', color: '#FB923C', dashed: true, getValue: (d) => d.temperature },
      ...(hasSurface
        ? [
            {
              id: 'surf',
              label: 'Surf',
              color: '#F43F5E',
              getValue: (d: TelemetryRecord) =>
                d.batteryTemp !== undefined && d.batteryTemp !== null
                  ? d.batteryTemp
                  : d.temperature,
            },
          ]
        : []),
    ],
    [hasSurface]
  );
  const iSeries: SeriesSpec[] = useMemo(
    () => [
      {
        id: 'i',
        color: '#F59E0B',
        fillGradient: true,
        getValue: (d) => (Math.abs(d.currentMa) < 1.0 ? 0.0 : d.currentMa),
      },
    ],
    []
  );
  const luxSeries: SeriesSpec[] = useMemo(
    () => [{ id: 'lux', color: '#FACC15', fillGradient: true, getValue: (d) => Math.max(0, d.lux) }],
    []
  );

  const toPoints = (specs: SeriesSpec[]): DataPoint[] =>
    data.map((d) => ({
      ts: d.timestamp,
      timeStr: d.timeStr,
      vals: specs.map((s) => s.getValue(d)),
    }));

  const latest = data[data.length - 1];
  const latestUnattached = !latest || latest.voltage < 0.5;
  const hideBatteryPlots =
    data.length === 0 || (!isHistoricalRange && latestUnattached);

  const latestCleanCurrentMa =
    latest && Math.abs(latest.currentMa) >= 1.0 ? latest.currentMa : 0.0;

  const channelMeta: {
    id: ChannelId;
    label: string;
    activeClass: string;
  }[] = [
    { id: 'voltage', label: 'Voltage', activeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50' },
    { id: 'soc', label: 'SoC', activeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50' },
    { id: 'thermal', label: 'Thermal', activeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/50' },
    { id: 'current', label: 'Current', activeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/50' },
    { id: 'lux', label: 'Lux', activeClass: 'bg-yellow-500/20 text-yellow-300 border-yellow-500/50' },
  ];

  const toggleModalChannel = (id: ChannelId) => {
    setModalChannels((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id);
      }
      return ALL_CHANNELS.filter((c) => c === id || prev.includes(c));
    });
  };

  const openModalForCard = (id: ChannelId) => {
    setModalChannels([id]);
    setSharedHoverMs(null);
    setModalOpen(true);
  };

  const allSelected = modalChannels.length === ALL_CHANNELS.length;

  const chartDefinitions: Record<
    ChannelId,
    Omit<InteractiveChartProps, 'baseStartMs' | 'baseEndMs' | 'gaps' | 'onExpand'>
  > = {
    voltage: {
      title: (
        <span className="text-cyan-400">
          TERMINAL VOLTAGE <span className="normal-case">(V)</span>
        </span>
      ),
      yAxisLabel: 'Voltage (V)',
      unit: 'V',
      points: toPoints(vSeries),
      series: vSeries,
      minBound: packConfig.cutoffVoltageV,
      maxBound: packConfig.maxVoltageV,
      formatTick: (v) => v.toFixed(2),
      emptyOverlay:
        data.length === 0
          ? 'No readings in selected window (Offline)'
          : hideBatteryPlots
          ? 'Attach battery across Vin+ / GND'
          : null,
      headerRight: (
        <span className="text-base font-mono font-bold text-slate-100 whitespace-nowrap">
          {!latest
            ? '-- V'
            : !isHistoricalRange && latestUnattached
            ? '-- V'
            : `${latest.voltage.toFixed(2)} V`}
        </span>
      ),
    },
    soc: {
      title: (
        <span className="text-emerald-400">
          STATE OF CHARGE <span className="normal-case">(%)</span>
        </span>
      ),
      yAxisLabel: 'SoC (%)',
      unit: '%',
      points: toPoints(socSeries),
      series: socSeries,
      minBound: 0,
      maxBound: 100,
      formatTick: (v) => v.toFixed(0),
      emptyOverlay:
        data.length === 0
          ? 'No readings in selected window (Offline)'
          : hideBatteryPlots
          ? 'Attach battery across Vin+ / GND'
          : null,
      headerRight: (
        <span className="text-base font-mono font-bold text-slate-100 whitespace-nowrap">
          {!latest
            ? '-- %'
            : !isHistoricalRange && latestUnattached
            ? '-- %'
            : `${latest.soc.toFixed(0)}%`}
        </span>
      ),
    },
    thermal: {
      title: (
        <span className="text-rose-400">
          THERMAL TREND <span className="normal-case">(°C)</span>
        </span>
      ),
      yAxisLabel: 'Temp (°C)',
      unit: '°C',
      points: toPoints(thermalSeries),
      series: thermalSeries,
      formatTick: (v) => v.toFixed(1),
      emptyOverlay: data.length === 0 ? 'No readings in selected window (Offline)' : null,
      headerRight: (
        <div className="flex items-center gap-2.5 text-sm font-mono whitespace-nowrap">
          <span className="text-orange-400 font-semibold">
            Amb: {latest ? `${latest.temperature.toFixed(1)}°C` : '--'}
          </span>
          {hasSurface && latest && (
            <span className="text-rose-400 font-semibold">
              Surf: {(latest.batteryTemp ?? latest.temperature).toFixed(1)}°C
            </span>
          )}
        </div>
      ),
    },
    current: {
      title: (
        <span className="text-amber-400">
          PACK CURRENT <span className="normal-case">(mA)</span>
        </span>
      ),
      yAxisLabel: 'Current (mA)',
      unit: 'mA',
      points: toPoints(iSeries),
      series: iSeries,
      minBound: -500,
      maxBound: 750,
      formatTick: (v) => v.toFixed(0),
      emptyOverlay: data.length === 0 ? 'No readings in selected window (Offline)' : null,
      headerRight: (
        <span className="text-base font-mono font-bold text-slate-100 whitespace-nowrap">
          {latest ? `${latestCleanCurrentMa.toFixed(1)} mA` : '-- mA'} ·{' '}
          {latestUnattached ? '-- W' : `${latest.powerW.toFixed(2)} W`}
        </span>
      ),
    },
    lux: {
      title: (
        <span className="text-yellow-400">
          SOLAR LIGHT <span className="normal-case">(Lux)</span>
        </span>
      ),
      yAxisLabel: 'Light (Lux)',
      unit: ' lx',
      points: toPoints(luxSeries),
      series: luxSeries,
      minBound: 0,
      formatTick: (v) => Math.round(v).toString(),
      emptyOverlay: data.length === 0 ? 'No readings in selected window (Offline)' : null,
      headerRight: (
        <span className="text-base font-mono font-bold text-slate-100 whitespace-nowrap">
          {latest ? `${Math.round(latest.lux)} Lux` : '-- Lux'}
        </span>
      ),
    },
  };

  const inlineChannels: ChannelId[] =
    activeChannel === 'all' ? ALL_CHANNELS : [activeChannel];

  const modalGridClass =
    modalChannels.length === 1
      ? 'grid-cols-1'
      : modalChannels.length === 3
      ? 'grid-cols-1 lg:grid-cols-3'
      : 'grid-cols-1 lg:grid-cols-2';

  const modalPlotHeight =
    modalChannels.length === 1
      ? 'h-[280px] sm:h-[360px] xl:h-[400px]'
      : modalChannels.length >= 4
      ? 'h-[200px] sm:h-[235px]'
      : 'h-[270px] sm:h-[340px]';

  const renderSyncCursorButton = (inactiveBgClass: string) => (
    <button
      type="button"
      onClick={() => {
        setSyncCursor((prev) => !prev);
        setSharedHoverMs(null);
      }}
      aria-pressed={syncCursor}
      className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-mono rounded-xl border whitespace-nowrap transition-colors ${
        syncCursor
          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
          : `${inactiveBgClass} text-slate-400 border-emerald-900/60 hover:text-slate-200`
      }`}
      title="Synchronize crosshair cursor across waveforms"
    >
      <Crosshair className="w-4 h-4" />
      <span className="hidden sm:inline">Sync Cursor</span>
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <h3 className="text-lg font-bold text-slate-100 whitespace-nowrap">
              {isHistoricalRange ? 'Historical Waveforms' : 'Live Waveforms'}
            </h3>
            <span className="text-sm font-mono text-slate-400 whitespace-nowrap">
              {isLoadingHistory ? 'Loading...' : `${data.length} pts`}
              {gaps.length > 0 && (
                <span className="ml-2 text-rose-400">· {gaps.length} offline gap{gaps.length > 1 ? 's' : ''}</span>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B1C15] border border-emerald-900/50 rounded-xl self-start">
              {[
                { id: 'all', label: 'All (5)' },
                { id: 'voltage', label: 'Voltage' },
                { id: 'soc', label: 'SoC' },
                { id: 'thermal', label: 'Thermal' },
                { id: 'current', label: 'Current' },
                { id: 'lux', label: 'Lux' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveChannel(tab.id as typeof activeChannel)}
                  className={`px-3 py-1.5 text-sm font-semibold rounded-lg whitespace-nowrap transition-colors ${
                    activeChannel === tab.id
                      ? 'bg-emerald-500/20 text-emerald-300 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {renderSyncCursorButton('bg-[#0B1C15]')}
          </div>
        </div>

        {timeFilter && onTimeFilterChange && (
          <TimeRangeBar
            value={timeFilter}
            onChange={onTimeFilterChange}
            includeLive={includeLivePreset}
          />
        )}
      </div>

      {data.length === 0 && !isHistoricalRange ? (
        <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-8 text-center text-slate-400 font-mono text-sm">
          Awaiting live frames to render real-time waveforms...
        </div>
      ) : (
        <div
          className={`grid gap-3.5 ${
            activeChannel === 'all' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {inlineChannels.map((ch) => (
            <InteractiveChartCard
              key={ch}
              {...chartDefinitions[ch]}
              baseStartMs={baseStartMs}
              baseEndMs={baseEndMs}
              gaps={gaps}
              onExpand={() => openModalForCard(ch)}
              externalHoverMs={!modalOpen && syncCursor ? sharedHoverMs : undefined}
              onHoverMsChange={!modalOpen && syncCursor ? setSharedHoverMs : undefined}
              className={ch === 'lux' && activeChannel === 'all' ? 'lg:col-span-2' : ''}
            />
          ))}
        </div>
      )}

      {/* Translucent Enlarged Multi-Select Side-by-Side Modal (Portaled to escape ancestor filters) */}
      {modalOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] bg-[#020A07]/65 backdrop-blur-md flex items-center justify-center p-3 sm:p-6"
            onClick={() => setModalOpen(false)}
            role="dialog"
            aria-modal="true"
            aria-label="Enlarged Waveforms Comparison View"
          >
            <div
              className="w-full max-w-[1440px] max-h-[90vh] overflow-y-auto bg-[#071510]/88 border border-emerald-700/50 rounded-3xl p-4 sm:p-5 shadow-2xl space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
            {/* Modal Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-emerald-900/60">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <Columns2 className="w-5 h-5 text-emerald-400 shrink-0" />
                  <h4 className="text-base sm:text-lg font-bold text-slate-100 whitespace-nowrap">
                    {isHistoricalRange ? 'Historical Waveforms' : 'Live Waveforms'} · Enlarged View
                  </h4>
                </div>
                <span className="text-sm font-mono text-slate-400 whitespace-nowrap">
                  {data.length} pts
                  {gaps.length > 0 && (
                    <span className="ml-1.5 text-rose-400">· {gaps.length} offline gap{gaps.length > 1 ? 's' : ''}</span>
                  )}
                </span>
              </div>

              {/* Multi-select channel pills + Sync Cursor + Close */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap items-center gap-1.5 bg-[#050E0A]/90 border border-emerald-900/60 rounded-xl p-1">
                  {channelMeta.map((ch) => {
                    const active = modalChannels.includes(ch.id);
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => toggleModalChannel(ch.id)}
                        aria-pressed={active}
                        className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold rounded-lg border whitespace-nowrap transition-all ${
                          active
                            ? ch.activeClass
                            : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-emerald-950/40'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center border ${
                            active ? 'border-current bg-current/15' : 'border-slate-600'
                          }`}
                        >
                          {active && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                        {ch.label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() =>
                      setModalChannels((prev) =>
                        prev.length === ALL_CHANNELS.length ? [] : [...ALL_CHANNELS]
                      )
                    }
                    aria-pressed={allSelected}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold rounded-lg border whitespace-nowrap transition-all ml-0.5 ${
                      allSelected
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                        : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-emerald-950/40'
                    }`}
                    title={allSelected ? 'Deselect all 5 waveforms' : 'Select all 5 waveforms'}
                  >
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border ${
                        allSelected ? 'border-current bg-current/15' : 'border-slate-600'
                      }`}
                    >
                      {allSelected && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                    All 5
                  </button>
                </div>

                {renderSyncCursorButton('bg-[#050E0A]')}

                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="p-1.5 rounded-xl bg-[#050E0A] border border-emerald-900/60 text-slate-300 hover:text-white hover:border-rose-500/50 hover:bg-rose-950/40 transition-colors"
                  title="Close Enlarged View (Esc)"
                  aria-label="Close Enlarged View"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Enlarged Side-by-Side Waveforms Grid */}
            {modalChannels.length === 0 ? (
              <div className="bg-[#050E0A]/80 border border-emerald-900/50 rounded-2xl p-10 text-center text-slate-400 font-mono text-sm">
                No waveforms selected — click Voltage, SoC, Thermal, Current, Lux, or All 5 above to compare.
              </div>
            ) : (
              <div className={`grid gap-4 ${modalGridClass}`}>
                {modalChannels.map((ch, idx) => (
                  <InteractiveChartCard
                    key={`modal-${ch}`}
                    {...chartDefinitions[ch]}
                    baseStartMs={baseStartMs}
                    baseEndMs={baseEndMs}
                    gaps={gaps}
                    isModalCard={true}
                    plotHeightClass={modalPlotHeight}
                    externalHoverMs={syncCursor ? sharedHoverMs : undefined}
                    onHoverMsChange={syncCursor ? setSharedHoverMs : undefined}
                    className={
                      modalChannels.length === 5 && idx === 4 ? 'lg:col-span-2' : ''
                    }
                  />
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-400 pt-1">
              <span>Toggle multiple channels above to compare side-by-side · Drag on plot to zoom, double-click to reset</span>
              <span>Click translucent backdrop or press Esc to close</span>
            </div>
          </div>
        </div>,
          document.body
        )}
    </div>
  );
};
