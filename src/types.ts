/**
 * Type definitions for SESS (Solar Energy Storage System) IoT Digital Twin
 */

export interface TelemetryRecord {
  id: string;
  timestamp: number;        // Unix epoch timestamp in milliseconds
  timeStr: string;          // HH:MM:SS
  dateStr?: string;         // YYYY-MM-DD HH:MM:SS
  temperature: number;      // Ambient Temp °C (BME280)
  batteryTemp?: number | null; // Battery Surface Temp °C (DS18B20)
  humidity: number;         // %
  pressure: number;         // hPa
  lux: number;              // Lux
  voltage: number;          // Volts
  currentMa: number;        // mA (+ discharge, - charge)
  soc: number;              // % (0 - 100)
  powerW: number;           // Instantaneous Watts
  currentDirection: 'Discharging' | 'Charging' | 'Idle';
  rawPayload: string;       // Exact string from ESP32
  statusTags?: string;
  isValid: boolean;
}

export type PackTopology = '1S' | '3S';

export interface PackConfigSpec {
  cellsInSeries: number;
  nominalVoltageV: number;
  maxVoltageV: number;
  cutoffVoltageV: number;
  nominalCapacityMah: number;
  healthyResistanceMohm: number;
}

export interface DegradationPenalty {
  factor: string;
  deduction: string;
  reason: string;
  impactScore: number;
}

export interface HealthAssessment {
  sohPercent: number;
  statusLabel: 'Excellent' | 'Good' | 'Fair' | 'Poor' | 'Critical';
  statusColor: string;
  estimatedInternalResistanceMohm: number;
  voltageSagV: number;
  expectedOcvV: number;
  predictionMessage: string;
  penalties: DegradationPenalty[];
  warnings: string[];
}

export type SimulationProfile = 
  | 'discharge_normal'
  | 'discharge_heavy'
  | 'charging'
  | 'idle'
  | 'degraded_cell';

export type DataSourceMode = 
  | 'simulation'
  | 'disconnected'
  | 'web_serial';

export type DashboardTab = 
  | 'live'
  | 'history';

export type TimePreset =
  | 'live'
  | '15m'
  | '1h'
  | '6h'
  | '24h'
  | '3d'
  | '7d'
  | '30d'
  | 'all'
  | 'custom';

export interface HistoryGap {
  startMs: number;
  endMs: number;
  durationMs: number;
  startStr: string;
  endStr: string;
}

export interface HistorySummary {
  sampleCount: number;
  totalStoredCount: number;
  earliestStoredMs: number | null;
  latestStoredMs: number | null;
  onlineMs: number;
  offlineMs: number;
  uptimePct: number;
  outageCount: number;
  voltageMin: number | null;
  voltageAvg: number | null;
  voltageMax: number | null;
  currentAvgMa: number | null;
  ambientTempMin: number | null;
  ambientTempMax: number | null;
  surfaceTempMin: number | null;
  surfaceTempMax: number | null;
}

export interface HistoryResponse {
  startMs: number;
  endMs: number;
  gapThresholdMs: number;
  summary: HistorySummary;
  gaps: HistoryGap[];
  chartPoints: (TelemetryRecord & { dateStr?: string })[];
  tableRows: (TelemetryRecord & { dateStr?: string })[];
}
