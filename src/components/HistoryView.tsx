/**
 * HistoryView.tsx - Dedicated Persistent Telemetry History & Outage Analysis Tab
 * Accounts for offline gaps, supports presets + custom relative/date-time ranges,
 * renders historical graphs, outage intervals, summary stats, and CSV export.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Download,
  ChevronDown,
  Check,
  FileArchive,
  Files,
  RefreshCw,
  WifiOff,
  Clock,
  Database,
  Activity,
} from 'lucide-react';
import { HistoryResponse, PackConfigSpec } from '../types';
import { TimeRangeBar, TimeFilterValue } from './TimeRangeBar';
import { WaveformCharts } from './WaveformCharts';

interface HistoryViewProps {
  packConfig: PackConfigSpec;
}

const formatDurationMs = (ms: number): string => {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
};

export const buildHistoryQuery = (filter: TimeFilterValue): string => {
  const params = new URLSearchParams();
  params.set('preset', filter.preset);
  if (filter.preset === 'custom' && filter.startMs && filter.endMs) {
    params.set('start_ms', String(Math.round(filter.startMs)));
    params.set('end_ms', String(Math.round(filter.endMs)));
  }
  return params.toString();
};

type ExportFormat = 'xlsx' | 'csv' | 'pdf';

export const HistoryView: React.FC<HistoryViewProps> = ({ packConfig }) => {
  const [filter, setFilter] = useState<TimeFilterValue>({ preset: '24h' });
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Unified Download Dropdown State (nothing pre-selected by default)
  const [downloadOpen, setDownloadOpen] = useState<boolean>(false);
  const [selectedFormats, setSelectedFormats] = useState<Record<ExportFormat, boolean>>({
    xlsx: false,
    csv: false,
    pdf: false,
  });
  const [deliveryMode, setDeliveryMode] = useState<'zip' | 'separate'>('zip');
  const [downloading, setDownloading] = useState<boolean>(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDownloadOpen(false);
      }
    };
    if (downloadOpen) {
      document.addEventListener('mousedown', handleOutside);
    }
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [downloadOpen]);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = buildHistoryQuery(filter);
      const res = await fetch(`/api/history?${qs}&max_points=400&table_limit=300`);
      if (!res.ok) throw new Error(`API ${res.status}`);
      const json: HistoryResponse = await res.json();
      setData(json);
    } catch (e: any) {
      setError(e?.message || 'Failed to load history');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const toggleFormat = (fmt: ExportFormat) => {
    setSelectedFormats((prev) => ({ ...prev, [fmt]: !prev[fmt] }));
  };

  const activeFormats = (['xlsx', 'csv', 'pdf'] as ExportFormat[]).filter(
    (f) => selectedFormats[f]
  );

  const triggerBlobDownload = async (url: string, filename: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objUrl);
  };

  const handleFinalDownload = async () => {
    if (activeFormats.length === 0) return;
    setDownloading(true);
    setError(null);
    try {
      const qs = buildHistoryQuery(filter);
      if (deliveryMode === 'zip') {
        await triggerBlobDownload(
          `/api/history/export-zip?${qs}&formats=${activeFormats.join(',')}`,
          'sess_telemetry_bundle.zip'
        );
      } else {
        const endpointMap: Record<ExportFormat, { path: string; file: string }> = {
          xlsx: { path: '/api/history/export-xlsx', file: 'sess_telemetry_export.xlsx' },
          csv: { path: '/api/history/export', file: 'sess_history_export.csv' },
          pdf: { path: '/api/history/report', file: 'sess_telemetry_report.pdf' },
        };
        for (const fmt of activeFormats) {
          const item = endpointMap[fmt];
          await triggerBlobDownload(`${item.path}?${qs}`, item.file);
          await new Promise((r) => setTimeout(r, 180));
        }
      }
      setDownloadOpen(false);
    } catch (e: any) {
      setError(e?.message || 'Download failed');
    } finally {
      setDownloading(false);
    }
  };

  const summary = data?.summary;
  const gaps = data?.gaps || [];
  const tableRows = data?.tableRows || [];

  return (
    <div className="space-y-4">
      {/* Header & Filter Bar */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-100 flex items-center gap-2">
              <Database className="w-5 h-5 text-emerald-400 shrink-0" />
              Telemetry History & Uptime Log
            </h2>
            {summary?.earliestStoredMs && summary?.latestStoredMs && (
              <p className="text-sm font-mono text-slate-400 mt-0.5">
                Stored archive: {new Date(summary.earliestStoredMs).toLocaleString()} –{' '}
                {new Date(summary.latestStoredMs).toLocaleString()} ({summary.totalStoredCount.toLocaleString()} frames)
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadHistory}
              disabled={loading}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-900/60 bg-[#06130E] hover:bg-emerald-950/70 text-sm font-mono text-slate-200 whitespace-nowrap transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            {/* Unified Download Dropdown */}
            <div className="relative" ref={dropdownRef}>
              <button
                type="button"
                onClick={() => setDownloadOpen((o) => !o)}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-mono font-bold whitespace-nowrap transition-colors shadow-sm"
              >
                <Download className="w-4 h-4" />
                <span>Download</span>
                <ChevronDown
                  className={`w-4 h-4 transition-transform duration-150 ${
                    downloadOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {downloadOpen && (
                <div className="absolute right-0 mt-2 w-80 rounded-2xl bg-[#0B1C15] border border-emerald-900/60 shadow-2xl p-3.5 z-40 space-y-3">
                  <div className="text-xs font-mono uppercase tracking-wider text-slate-400 font-semibold">
                    Select Formats
                  </div>

                  <div className="space-y-1.5">
                    {[
                      {
                        id: 'xlsx' as ExportFormat,
                        label: 'Excel Workbook (.xlsx)',
                        sub: 'Styled sheets & wide columns',
                      },
                      {
                        id: 'csv' as ExportFormat,
                        label: 'CSV Data (.csv)',
                        sub: 'Clean tabular readings',
                      },
                      {
                        id: 'pdf' as ExportFormat,
                        label: 'PDF Report (.pdf)',
                        sub: 'Graphs, outages & table',
                      },
                    ].map((opt) => {
                      const checked = selectedFormats[opt.id];
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => toggleFormat(opt.id)}
                          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl border text-left transition-colors ${
                            checked
                              ? 'bg-emerald-500/15 border-emerald-500/40'
                              : 'bg-[#050E0A] border-emerald-900/40 hover:border-emerald-800/60'
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                              checked
                                ? 'bg-emerald-500 border-emerald-500 text-slate-950'
                                : 'border-slate-500'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                          <div className="min-w-0">
                            <div className="text-sm font-mono font-semibold text-slate-100 whitespace-nowrap">
                              {opt.label}
                            </div>
                            <div className="text-xs font-mono text-slate-400 truncate">
                              {opt.sub}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="pt-2 border-t border-emerald-900/50 space-y-1.5">
                    <div className="text-xs font-mono uppercase tracking-wider text-slate-400 font-semibold">
                      Download Mode
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#050E0A] border border-emerald-900/40">
                      <button
                        type="button"
                        onClick={() => setDeliveryMode('zip')}
                        className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-sm font-mono font-semibold whitespace-nowrap transition-colors ${
                          deliveryMode === 'zip'
                            ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-500/30'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <FileArchive className="w-4 h-4" />
                        <span>ZIP</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeliveryMode('separate')}
                        className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-sm font-mono font-semibold whitespace-nowrap transition-colors ${
                          deliveryMode === 'separate'
                            ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-500/30'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Files className="w-4 h-4" />
                        <span>Separately</span>
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={activeFormats.length === 0 || downloading}
                    onClick={handleFinalDownload}
                    className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-sm font-mono font-bold flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {downloading
                        ? 'Preparing...'
                        : activeFormats.length === 0
                        ? 'Select formats to download'
                        : `Download (${activeFormats.length}) ${
                            deliveryMode === 'zip' ? 'as ZIP' : 'Files'
                          }`}
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <TimeRangeBar value={filter} onChange={setFilter} includeLive={false} />
      </div>

      {error && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl px-4 py-3 text-sm font-mono text-rose-400">
          {error}
        </div>
      )}

      {/* Summary & Uptime/Offline KPIs */}
      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
          <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
              <span>Online Time</span>
              <Clock className="w-4 h-4 text-emerald-400 shrink-0" />
            </div>
            <div className="text-3xl font-extrabold font-mono text-slate-100 mt-2 whitespace-nowrap">
              {formatDurationMs(summary.onlineMs)}
            </div>
            <div className="text-[13px] font-mono text-emerald-400 mt-1 whitespace-nowrap">
              {summary.uptimePct.toFixed(1)}% uptime
            </div>
          </div>

          <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
              <span>Offline Time</span>
              <WifiOff className="w-4 h-4 text-rose-400 shrink-0" />
            </div>
            <div className="text-3xl font-extrabold font-mono text-slate-100 mt-2 whitespace-nowrap">
              {formatDurationMs(summary.offlineMs)}
            </div>
            <div className="text-[13px] font-mono text-rose-400 mt-1 whitespace-nowrap">
              {summary.outageCount} offline interval{summary.outageCount === 1 ? '' : 's'}
            </div>
          </div>

          <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
              <span>Samples</span>
              <Activity className="w-4 h-4 text-cyan-400 shrink-0" />
            </div>
            <div className="text-3xl font-extrabold font-mono text-slate-100 mt-2 whitespace-nowrap">
              {summary.sampleCount.toLocaleString()}
            </div>
            <div className="text-[13px] font-mono text-slate-400 mt-1 truncate">
              Avg Current: {summary.currentAvgMa !== null ? `${summary.currentAvgMa} mA` : '--'}
            </div>
          </div>

          <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4">
            <div className="text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
              Voltage Range
            </div>
            <div className="text-3xl font-extrabold font-mono text-slate-100 mt-2 whitespace-nowrap">
              {summary.voltageAvg !== null ? `${summary.voltageAvg.toFixed(2)} V` : '--'}
            </div>
            <div className="text-[13px] font-mono text-slate-400 mt-1 truncate">
              {summary.voltageMin !== null && summary.voltageMax !== null
                ? `Min ${summary.voltageMin.toFixed(2)}V · Max ${summary.voltageMax.toFixed(2)}V`
                : 'No attached cell readings'}
            </div>
          </div>

          <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 sm:col-span-2 lg:col-span-1">
            <div className="text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
              Thermal Range
            </div>
            <div className="text-2xl font-extrabold font-mono text-slate-100 mt-2 whitespace-nowrap">
              {summary.ambientTempMin !== null && summary.ambientTempMax !== null
                ? `${summary.ambientTempMin}–${summary.ambientTempMax}°C`
                : '--'}
            </div>
            <div className="text-[13px] font-mono text-slate-400 mt-1 truncate">
              Probe:{' '}
              {summary.surfaceTempMin !== null && summary.surfaceTempMax !== null
                ? `${summary.surfaceTempMin}–${summary.surfaceTempMax}°C`
                : '--'}
            </div>
          </div>
        </div>
      )}

      {/* Historical Waveforms (Synced to Same Filter + Offline Gap Shading) */}
      {data && (
        <WaveformCharts
          history={data.chartPoints}
          packConfig={packConfig}
          gaps={data.gaps}
          windowStartMs={data.startMs}
          windowEndMs={data.endMs}
          isLoadingHistory={loading}
          isHistoryMode={true}
        />
      )}

      {/* Offline Outages Log */}
      {gaps.length > 0 && (
        <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold uppercase tracking-wider text-rose-400 font-mono flex items-center gap-2">
              <WifiOff className="w-4 h-4 shrink-0" />
              Detected Offline Intervals (&gt;30s without telemetry)
            </h3>
            <span className="text-sm font-mono text-slate-400 whitespace-nowrap">{gaps.length} intervals</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
            {gaps.slice(0, 12).map((g, idx) => (
              <div
                key={idx}
                className="px-3 py-2 rounded-xl bg-[#050E0A] border border-rose-500/20 text-[13px] font-mono flex items-center justify-between gap-2"
              >
                <span className="text-slate-300 truncate">
                  {g.startStr} → {g.endStr.split(' ')[1] || g.endStr}
                </span>
                <span className="text-rose-400 font-bold shrink-0 whitespace-nowrap">
                  {formatDurationMs(g.durationMs)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Historical Telemetry Table */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold uppercase tracking-wider text-slate-400 font-mono">
            Recorded Frames (Latest {tableRows.length} shown)
          </h3>
        </div>

        {tableRows.length === 0 ? (
          <div className="p-8 text-center text-base font-mono text-slate-400 border border-dashed border-emerald-900/50 rounded-xl">
            No telemetry recorded during this period (circuit offline).
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[380px] overflow-y-auto rounded-xl border border-emerald-900/40">
            <table className="w-full text-left font-mono text-[13px] whitespace-nowrap">
              <thead className="bg-[#050E0A] text-slate-400 sticky top-0 border-b border-emerald-900/50">
                <tr>
                  <th className="py-2.5 px-3">Date & Time</th>
                  <th className="py-2.5 px-3">Voltage</th>
                  <th className="py-2.5 px-3">Current</th>
                  <th className="py-2.5 px-3">SoC</th>
                  <th className="py-2.5 px-3">Amb °C</th>
                  <th className="py-2.5 px-3">Probe °C</th>
                  <th className="py-2.5 px-3">Humidity</th>
                  <th className="py-2.5 px-3">Pressure</th>
                  <th className="py-2.5 px-3">Lux</th>
                  <th className="py-2.5 px-3">State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-900/30 text-slate-200">
                {tableRows.map((r) => (
                  <tr key={r.id} className="hover:bg-emerald-950/30">
                    <td className="py-2 px-3 text-emerald-400 whitespace-nowrap">
                      {r.dateStr || r.timeStr}
                    </td>
                    <td className="py-2 px-3 font-bold">{r.voltage.toFixed(2)} V</td>
                    <td className="py-2 px-3 text-amber-400">{r.currentMa.toFixed(1)} mA</td>
                    <td className="py-2 px-3">{r.soc.toFixed(0)}%</td>
                    <td className="py-2 px-3">{r.temperature.toFixed(1)}°C</td>
                    <td className="py-2 px-3 text-rose-400">
                      {r.batteryTemp != null ? `${r.batteryTemp.toFixed(1)}°C` : '--'}
                    </td>
                    <td className="py-2 px-3">{r.humidity.toFixed(1)}%</td>
                    <td className="py-2 px-3">{Math.round(r.pressure)} hPa</td>
                    <td className="py-2 px-3">{Math.round(r.lux)}</td>
                    <td className="py-2 px-3">{r.currentDirection}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
