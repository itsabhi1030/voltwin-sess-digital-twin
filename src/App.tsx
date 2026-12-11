/**
 * App.tsx - Visual-First SESS (Solar Energy Storage System) IoT Digital Twin
 * Connects to Python MQTT backend (/api/*) with Web Serial fallback.
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  TelemetryRecord,
  HealthAssessment,
  DashboardTab,
  PackTopology,
  PackConfigSpec,
  SimulationProfile,
  HistoryResponse,
} from './types';
import { evaluateBatteryHealth, parseTelemetryString, PACK_CONFIG } from './engine/twinPhysics';
import { TopBar } from './components/TopBar';
import { TelemetryGauges } from './components/TelemetryGauges';
import { EnvironmentalPanel } from './components/EnvironmentalPanel';
import { WaveformCharts } from './components/WaveformCharts';
import { TimeFilterValue } from './components/TimeRangeBar';
import { HistoryView, buildHistoryQuery } from './components/HistoryView';
import { AlertTriangle, Download, Usb, Wifi, Trash2, Play, PauseCircle, Loader2, RotateCcw } from 'lucide-react';

const DEFAULT_3S_CONFIG: PackConfigSpec = {
  cellsInSeries: 3,
  nominalVoltageV: PACK_CONFIG.nominalVoltageV,
  maxVoltageV: PACK_CONFIG.maxVoltageV,
  cutoffVoltageV: PACK_CONFIG.cutoffVoltageV,
  nominalCapacityMah: PACK_CONFIG.nominalCapacityMah,
  healthyResistanceMohm: 90,
};

const DEFAULT_1S_CONFIG: PackConfigSpec = {
  cellsInSeries: 1,
  nominalVoltageV: 3.7,
  maxVoltageV: 4.2,
  cutoffVoltageV: 3.0,
  nominalCapacityMah: 2200,
  healthyResistanceMohm: 35,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<DashboardTab>('live');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [showControls, setShowControls] = useState<boolean>(false);
  const [livePolling, setLivePolling] = useState<boolean>(true);
  const lastSigRef = useRef<string>('');
  const [chartTimeFilter, setChartTimeFilter] = useState<TimeFilterValue>({ preset: 'live' });
  const [chartHistory, setChartHistory] = useState<HistoryResponse | null>(null);
  const [loadingChartHistory, setLoadingChartHistory] = useState<boolean>(false);

  // Live MQTT Backend State
  const [linkStatus, setLinkStatus] = useState<'ACTIVE' | 'STANDBY' | 'DISCONNECTED' | 'CONNECTING'>('DISCONNECTED');
  const [isConnectingMqtt, setIsConnectingMqtt] = useState<boolean>(false);
  const [topology, setTopology] = useState<PackTopology>('1S');
  const [packConfig, setPackConfig] = useState<PackConfigSpec>(DEFAULT_1S_CONFIG);
  const [broker, setBroker] = useState<string>('broker.hivemq.com');
  const [port, setPort] = useState<number>(1883);
  const [topic, setTopic] = useState<string>('sess/sensor/data');
  const [framesReceived, setFramesReceived] = useState<number>(0);
  const [backendError, setBackendError] = useState<string | null>(null);

  // Telemetry & Health State
  const [history, setHistory] = useState<TelemetryRecord[]>([]);
  const [currentRecord, setCurrentRecord] = useState<TelemetryRecord | null>(null);
  const [health, setHealth] = useState<HealthAssessment | null>(null);
  const [runtimeLabel, setRuntimeLabel] = useState<string>('Standby');

  // Optional Web Serial Fallback State
  const [serialActive, setSerialActive] = useState<boolean>(false);
  const serialPortRef = useRef<any>(null);
  const readerCancelRef = useRef<boolean>(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const fetchBackendState = useCallback(async () => {
    if (serialActive) return;
    try {
      const res = await fetch('/api/state');
      if (!res.ok) throw new Error(`API ${res.status}`);
      const data = await res.json();
      const sig = `${data.status}|${data.topology}|${data.framesReceived}|${data.latest?.id || ''}|${data.lastErrorMessage || ''}`;
      if (sig === lastSigRef.current) {
        return;
      }
      lastSigRef.current = sig;

      setBackendError(data.lastErrorMessage || null);
      setLinkStatus(data.status || 'DISCONNECTED');
      if (data.topology === '1S' || data.topology === '3S') {
        setTopology(data.topology);
      }
      if (data.packConfig) {
        setPackConfig(data.packConfig);
      }
      setFramesReceived(data.framesReceived || 0);
      setHistory(Array.isArray(data.history) ? data.history : []);
      setCurrentRecord(data.latest || null);
      if (data.health) {
        setHealth(data.health);
        setRuntimeLabel(data.health.runtimeLabel || 'Standby');
      } else {
        setHealth(null);
        setRuntimeLabel('Standby');
      }
    } catch {
      lastSigRef.current = '';
      setLinkStatus('DISCONNECTED');
      setBackendError('Python MQTT API offline (start api_server.py or connect via USB Serial)');
    }
  }, [serialActive]);

  useEffect(() => {
    // Ensure 1S is always the default topology on page load / browser refresh
    fetch('/api/topology', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topology: '1S' }),
    })
      .catch(() => {})
      .finally(() => {
        fetchBackendState();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetchBackendState();
    if (!livePolling) return;
    const timer = setInterval(fetchBackendState, 2000);
    return () => clearInterval(timer);
  }, [fetchBackendState, livePolling]);

  const fetchChartHistory = useCallback(async (f: TimeFilterValue) => {
    if (f.preset === 'live') {
      setChartHistory(null);
      return;
    }
    setLoadingChartHistory(true);
    try {
      const qs = buildHistoryQuery(f);
      const res = await fetch(`/api/history?${qs}&max_points=350&table_limit=1`);
      if (res.ok) {
        const json: HistoryResponse = await res.json();
        setChartHistory(json);
      }
    } catch {
      // ignore transient network error
    } finally {
      setLoadingChartHistory(false);
    }
  }, []);

  useEffect(() => {
    if (chartTimeFilter.preset === 'live') {
      setChartHistory(null);
      return;
    }
    fetchChartHistory(chartTimeFilter);
    if (!livePolling || chartTimeFilter.preset === 'custom') return;
    const t = setInterval(() => fetchChartHistory(chartTimeFilter), 10000);
    return () => clearInterval(t);
  }, [chartTimeFilter, livePolling, fetchChartHistory]);

  const handleTopologyChange = async (nextTopo: PackTopology) => {
    setTopology(nextTopo);
    setPackConfig(nextTopo === '1S' ? DEFAULT_1S_CONFIG : DEFAULT_3S_CONFIG);
    try {
      await fetch('/api/topology', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topology: nextTopo }),
      });
      await fetchBackendState();
    } catch {
      // handled locally if API unreachable
    }
  };

  const handleConnectMqtt = async () => {
    setBackendError(null);
    setIsConnectingMqtt(true);
    setLinkStatus('CONNECTING');
    lastSigRef.current = '';
    try {
      await fetch('/api/mqtt/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ broker, port, topic }),
      });
      await new Promise((r) => setTimeout(r, 600));
      await fetchBackendState();
    } catch (e: any) {
      setLinkStatus('DISCONNECTED');
      setBackendError(e.message || 'Failed to connect to MQTT broker');
    } finally {
      setIsConnectingMqtt(false);
    }
  };

  const handleDisconnectMqtt = async () => {
    lastSigRef.current = '';
    try {
      await fetch('/api/mqtt/disconnect', { method: 'POST' });
      await fetchBackendState();
    } catch {
      // ignore
    }
  };

  const handleSimulate = async (profile: SimulationProfile) => {
    try {
      await fetch('/api/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile }),
      });
      await fetchBackendState();
    } catch {
      // ignore
    }
  };

  const [isRestoringLast, setIsRestoringLast] = useState<boolean>(false);

  const handleClear = async () => {
    lastSigRef.current = '';
    try {
      await fetch('/api/clear', { method: 'POST' });
    } catch {
      // ignore
    }
    setHistory([]);
    setCurrentRecord(null);
    setHealth(null);
    setFramesReceived(0);
  };

  const handleRestoreLast = async () => {
    setIsRestoringLast(true);
    lastSigRef.current = '';
    try {
      await fetch('/api/restore', { method: 'POST' });
      await fetchBackendState();
    } catch {
      // ignore
    } finally {
      setIsRestoringLast(false);
    }
  };

  // Optional Direct USB Serial Fallback
  const handleConnectSerial = async () => {
    try {
      if (!('serial' in navigator)) {
        throw new Error('Web Serial requires Chrome or Edge.');
      }
      const p = await (navigator as any).serial.requestPort();
      await p.open({ baudRate: 115200 });
      serialPortRef.current = p;
      readerCancelRef.current = false;
      setSerialActive(true);
      setLinkStatus('ACTIVE');

      const decoder = new TextDecoderStream();
      p.readable.pipeTo(decoder.writable).catch(() => {});
      const reader = decoder.readable.getReader();
      let buf = '';
      while (!readerCancelRef.current) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          buf += value;
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            const parsed = parseTelemetryString(line.trim());
            if (parsed && parsed.isValid) {
              const h = evaluateBatteryHealth(
                parsed.voltage,
                parsed.currentMa,
                parsed.soc,
                parsed.temperature
              );
              setCurrentRecord(parsed);
              setHealth(h);
              setHistory((prev) => [...prev.slice(-79), parsed]);
            }
          }
        }
      }
    } catch (err: any) {
      if (err?.name !== 'NotFoundError') {
        setBackendError(err?.message || 'USB Serial error');
      }
      setSerialActive(false);
    }
  };

  const handleDisconnectSerial = async () => {
    readerCancelRef.current = true;
    if (serialPortRef.current) {
      try {
        await serialPortRef.current.close();
      } catch {
        // ignore
      }
      serialPortRef.current = null;
    }
    setSerialActive(false);
    fetchBackendState();
  };

  const handleExportCsv = () => {
    if (history.length === 0) return;
    const headers = [
      'Timestamp',
      'Voltage_V',
      'Current_mA',
      'SoC_pct',
      'Power_W',
      'Ambient_Temp_C',
      'Surface_Temp_C',
      'Humidity_pct',
      'Pressure_hPa',
      'Lux',
      'Direction',
    ];
    const rows = history.map((r) =>
      [
        r.timeStr,
        r.voltage.toFixed(2),
        r.currentMa.toFixed(1),
        r.soc.toFixed(0),
        r.powerW.toFixed(3),
        r.temperature.toFixed(1),
        r.batteryTemp != null ? r.batteryTemp.toFixed(1) : '',
        r.humidity.toFixed(1),
        r.pressure.toFixed(1),
        Math.round(r.lux),
        r.currentDirection,
      ].join(',')
    );
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sess_telemetry_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const standbyRecord: TelemetryRecord = {
    id: 'standby',
    timestamp: Date.now(),
    timeStr: '--:--:--',
    temperature: 0,
    batteryTemp: null,
    humidity: 0,
    pressure: 0,
    lux: 0,
    voltage: 0,
    currentMa: 0,
    soc: 0,
    powerW: 0,
    currentDirection: 'Idle',
    rawPayload: '',
    isValid: false,
  };

  const standbyHealth: HealthAssessment = {
    sohPercent: 0,
    statusLabel: 'Critical',
    statusColor: '#64748B',
    estimatedInternalResistanceMohm: 0,
    voltageSagV: 0,
    expectedOcvV: 0,
    predictionMessage: 'Awaiting telemetry stream.',
    penalties: [],
    warnings: [],
  };

  const displayRecord = currentRecord || standbyRecord;
  const displayHealth = health || standbyHealth;
  const isDisconnected = !currentRecord;
  const isStaleView = !serialActive && (!livePolling || linkStatus !== 'ACTIVE');
  const lastRecordedLabel = currentRecord ? currentRecord.dateStr || currentRecord.timeStr : null;

  return (
    <div className="min-h-screen bg-[#06130E] bg-[radial-gradient(ellipse_at_top,_rgba(16,185,129,0.15),_transparent_60%)] text-slate-100 flex flex-col">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        linkStatus={linkStatus}
        topology={topology}
        onTopologyChange={handleTopologyChange}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        showControls={showControls}
        onToggleControls={() => setShowControls((s) => !s)}
        livePolling={livePolling}
        onTogglePolling={() => setLivePolling((p) => !p)}
      />

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-4 space-y-4">
        {/* Collapsible Controls Drawer (Hidden by default to reduce clutter) */}
        {showControls && (
          <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-5 space-y-4 shadow-lg">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-3">
                <label className="block text-sm font-mono text-slate-400 mb-1 whitespace-nowrap">MQTT Broker</label>
                <input
                  value={broker}
                  onChange={(e) => setBroker(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A0D14] border border-slate-800 text-base font-mono text-slate-100"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-sm font-mono text-slate-400 mb-1 whitespace-nowrap">Port</label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A0D14] border border-slate-800 text-base font-mono text-slate-100"
                />
              </div>
              <div className="md:col-span-4">
                <label className="block text-sm font-mono text-slate-400 mb-1 whitespace-nowrap">
                  Topic(s)
                </label>
                <input
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A0D14] border border-slate-800 text-base font-mono text-slate-100"
                />
              </div>
              <div className="md:col-span-3 flex gap-2">
                {isConnectingMqtt || linkStatus === 'CONNECTING' ? (
                  <button
                    disabled
                    className="flex-1 px-3 py-2 rounded-lg bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-sm font-mono font-bold flex items-center justify-center gap-1.5 opacity-80 whitespace-nowrap"
                  >
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Connecting...
                  </button>
                ) : linkStatus === 'DISCONNECTED' ? (
                  <button
                    onClick={handleConnectMqtt}
                    className="flex-1 px-3 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-sm font-mono font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Wifi className="w-4 h-4" />
                    Connect Broker
                  </button>
                ) : (
                  <button
                    onClick={handleDisconnectMqtt}
                    className="flex-1 px-3 py-2 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 text-sm font-mono font-bold hover:bg-rose-500/30 whitespace-nowrap transition-colors"
                  >
                    Disconnect Broker
                  </button>
                )}
                {!serialActive ? (
                  <button
                    onClick={handleConnectSerial}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-mono flex items-center gap-1.5 whitespace-nowrap"
                    title="Direct USB Serial fallback"
                  >
                    <Usb className="w-4 h-4" />
                    USB
                  </button>
                ) : (
                  <button
                    onClick={handleDisconnectSerial}
                    className="px-3 py-2 rounded-lg bg-amber-500/20 text-amber-300 text-sm font-mono whitespace-nowrap"
                  >
                    Stop USB
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-mono text-slate-400 mr-1 whitespace-nowrap">Lab Sim:</span>
                {[
                  { id: 'discharge_normal', label: '120mA' },
                  { id: 'discharge_heavy', label: '650mA' },
                  { id: 'charging', label: 'Solar -450mA' },
                  { id: 'idle', label: 'Idle' },
                  { id: 'degraded_cell', label: 'Degraded' },
                ].map((sim) => (
                  <button
                    key={sim.id}
                    onClick={() => handleSimulate(sim.id as SimulationProfile)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm font-mono text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 text-cyan-400" />
                    {sim.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 text-sm font-mono">
                <span className="text-slate-400 whitespace-nowrap">Frames: {framesReceived}</span>
                {history.length > 0 && (
                  <button
                    onClick={handleExportCsv}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-400 flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    CSV
                  </button>
                )}
                <button
                  onClick={handleRestoreLast}
                  disabled={isRestoringLast}
                  title="Load last recorded telemetry from stored archive into Live mode"
                  className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    history.length === 0
                      ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold'
                      : 'bg-slate-800 hover:bg-slate-700 text-emerald-300'
                  }`}
                >
                  <RotateCcw className={`w-4 h-4 ${isRestoringLast ? 'animate-spin' : ''}`} />
                  <span>{isRestoringLast ? 'Loading...' : 'Last Recorded'}</span>
                </button>
                <button
                  onClick={handleClear}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Trash2 className="w-4 h-4" />
                  Clear
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Concise Status Alert (Only shown when attention is needed) */}
        {backendError && (
          <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl px-4 py-3 flex items-center gap-2.5 text-rose-400 text-sm sm:text-base font-mono">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{backendError}</span>
          </div>
        )}

        {!isStaleView && currentRecord && currentRecord.voltage < 0.5 && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3 flex items-center justify-between gap-2 text-amber-400 text-sm sm:text-base font-mono">
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              INA219 reads {currentRecord.voltage.toFixed(2)}V — attach battery across Vin+ / GND to evaluate SoH.
            </span>
            <span className="hidden sm:inline text-sm text-slate-400 whitespace-nowrap">
              Environmental & Thermal sensors live
            </span>
          </div>
        )}

        {!isStaleView && health && health.warnings.length > 0 && currentRecord && currentRecord.voltage >= 0.5 && (
          <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl px-4 py-3 flex items-center gap-2.5 text-rose-400 text-sm sm:text-base font-mono">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{health.warnings.join(' · ')}</span>
          </div>
        )}

        {activeTab === 'live' ? (
          <div className="space-y-4">
            {/* Crisp Stale / Paused / Sensors-Offline Indicator Banner */}
            {isStaleView && (
              <div
                className={`rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm font-mono border ${
                  linkStatus === 'STANDBY' && livePolling
                    ? 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                    : 'bg-[#0B1C15] border-emerald-900/50 text-slate-300'
                }`}
              >
                <span className="flex items-center gap-2">
                  {linkStatus === 'STANDBY' && livePolling ? (
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  ) : (
                    <PauseCircle className="w-4 h-4 text-amber-400 shrink-0" />
                  )}
                  <span>
                    {!livePolling
                      ? 'PAUSED'
                      : linkStatus === 'CONNECTING'
                      ? `CONNECTING TO ${broker}:${port}...`
                      : linkStatus === 'DISCONNECTED'
                      ? 'BROKER DISCONNECTED'
                      : 'SENSORS OFFLINE — ESP32 power lost or stopped transmitting'}
                    {lastRecordedLabel
                      ? ` · Showing last recorded MQTT data (${lastRecordedLabel})`
                      : ' · Awaiting ESP32 telemetry frames'}
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  {!currentRecord && !serialActive && (
                    <button
                      type="button"
                      onClick={handleRestoreLast}
                      disabled={isRestoringLast}
                      className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <RotateCcw className={`w-3.5 h-3.5 ${isRestoringLast ? 'animate-spin' : ''}`} />
                      <span>{isRestoringLast ? 'Loading...' : 'Load Last Recorded'}</span>
                    </button>
                  )}
                  {!livePolling && (
                    <button
                      type="button"
                      onClick={() => setLivePolling(true)}
                      className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm whitespace-nowrap"
                    >
                      Resume
                    </button>
                  )}
                </div>
              </div>
            )}

            <div
              className={`space-y-4 transition-all duration-300 ${
                isStaleView ? 'opacity-55 grayscale-[80%]' : ''
              }`}
            >
              <section className="space-y-2">
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 font-mono">
                  Battery & Power ({topology})
                </h2>
                <TelemetryGauges
                  telemetry={displayRecord}
                  health={displayHealth}
                  packConfig={packConfig}
                  runtimeLabel={runtimeLabel}
                  isDisconnected={isDisconnected}
                />
              </section>

              <section className="space-y-2">
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 font-mono">
                  Thermal & Environment
                </h2>
                <EnvironmentalPanel
                  telemetry={currentRecord}
                  isDisconnected={isDisconnected}
                />
              </section>

              <section>
                <WaveformCharts
                  history={
                    chartTimeFilter.preset !== 'live' && chartHistory
                      ? chartHistory.chartPoints
                      : history
                  }
                  packConfig={packConfig}
                  gaps={chartTimeFilter.preset !== 'live' ? chartHistory?.gaps : undefined}
                  windowStartMs={chartTimeFilter.preset !== 'live' ? chartHistory?.startMs : undefined}
                  windowEndMs={chartTimeFilter.preset !== 'live' ? chartHistory?.endMs : undefined}
                  timeFilter={chartTimeFilter}
                  onTimeFilterChange={setChartTimeFilter}
                  includeLivePreset={true}
                  isLoadingHistory={loadingChartHistory}
                />
              </section>
            </div>
          </div>
        ) : (
          <HistoryView packConfig={packConfig} />
        )}
      </main>

      <footer className="border-t border-emerald-900/40 bg-[#06130E] px-6 py-4 text-center text-sm font-mono text-slate-400 mt-8">
        VolTwin · SESS - Solar Energy Storage System
      </footer>
    </div>
  );
}
