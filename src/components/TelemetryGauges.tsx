/**
 * TelemetryGauges.tsx - Responsive 5-Column Visual Electrical Telemetry Gauges
 * Consistent unattached (<0.5V) states, center-zero current bar with deadband.
 */

import React from 'react';
import { TelemetryRecord, HealthAssessment, PackConfigSpec } from '../types';
import { Zap, Activity, Battery, ShieldCheck, Clock } from 'lucide-react';

interface TelemetryGaugesProps {
  telemetry: TelemetryRecord;
  health: HealthAssessment;
  packConfig: PackConfigSpec;
  runtimeLabel?: string;
  isDisconnected?: boolean;
}

const RadialGauge: React.FC<{
  percent: number;
  color: string;
  inactive?: boolean;
  size?: number;
  strokeWidth?: number;
}> = ({ percent, color, inactive = false, size = 48, strokeWidth = 5 }) => {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;

  return (
    <svg width={size} height={size} className="-rotate-90 shrink-0">
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth={inactive ? 2.5 : strokeWidth}
        strokeDasharray={inactive ? '4 4' : undefined}
        className={inactive ? 'text-slate-600/50' : 'text-slate-800/80'}
      />
      {!inactive && (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeDasharray={c}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className="transition-all duration-500"
        />
      )}
    </svg>
  );
};

export const TelemetryGauges: React.FC<TelemetryGaugesProps> = ({
  telemetry,
  health,
  packConfig,
  runtimeLabel,
  isDisconnected = false,
}) => {
  const vMin = packConfig.cutoffVoltageV;
  const vMax = packConfig.maxVoltageV;
  const isUnattached = !isDisconnected && telemetry.voltage < 0.5;
  const noCell = isDisconnected || isUnattached;

  const vPct = noCell
    ? 0
    : Math.max(0, Math.min(100, ((telemetry.voltage - vMin) / (vMax - vMin)) * 100));

  const nominalDelta = (telemetry.voltage - packConfig.nominalVoltageV).toFixed(2);

  // Deadband |I| < 1.0 mA snaps cleanly to 0.0 mA to suppress INA219 idle noise
  const cleanCurrentMa = isDisconnected
    ? 0
    : Math.abs(telemetry.currentMa) < 1.0
    ? 0.0
    : telemetry.currentMa;

  const cleanDirection =
    cleanCurrentMa > 15
      ? 'Discharging'
      : cleanCurrentMa < -15
      ? 'Charging'
      : 'Idle';

  const cleanPowerW = noCell ? 0 : Math.abs(telemetry.voltage * (cleanCurrentMa / 1000));

  let socHex = '#10B981';
  if (telemetry.soc < 30) socHex = '#F43F5E';
  else if (telemetry.soc < 60) socHex = '#F59E0B';

  const sohMissing = noCell || health.sohPercent <= 0;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
      {/* 1. Pack Voltage */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm hover:border-emerald-700/60 transition-colors">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
            <Zap className="w-4 h-4 text-cyan-400 shrink-0" />
            Voltage
          </span>
          <span className="text-xs font-mono text-slate-400 whitespace-nowrap">
            {packConfig.cellsInSeries}S · {vMin.toFixed(1)}–{vMax.toFixed(1)}V
          </span>
        </div>

        <div className="my-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-baseline gap-1">
              <span className="text-4xl xl:text-[42px] leading-none font-extrabold font-mono tracking-tight text-slate-100">
                {noCell ? '--' : telemetry.voltage.toFixed(2)}
              </span>
              <span className="text-base font-mono font-bold text-cyan-400">V</span>
            </div>
            <div className="text-[13px] font-mono text-slate-400 mt-1.5 truncate">
              {isDisconnected
                ? 'Offline'
                : isUnattached
                ? 'Unattached (<0.5V)'
                : `${Number(nominalDelta) >= 0 ? `+${nominalDelta}` : nominalDelta}V vs ${packConfig.nominalVoltageV.toFixed(1)}V`}
            </div>
          </div>
          <RadialGauge percent={vPct} color="#06B6D4" inactive={noCell} />
        </div>

        <div className="space-y-1">
          <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-cyan-400 transition-all duration-500 rounded-full"
              style={{ width: `${vPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-400 whitespace-nowrap">
            <span>INA219 Sensor</span>
            <span>{vMin.toFixed(1)}–{vMax.toFixed(1)}V</span>
          </div>
        </div>
      </div>

      {/* 2. Pack Current & Power (Center-Zero Bar) */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm hover:border-emerald-700/60 transition-colors">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
            <Activity className="w-4 h-4 text-amber-400 shrink-0" />
            Current
          </span>
          <span
            className={`text-xs font-mono font-semibold px-2 py-0.5 rounded-md whitespace-nowrap ${
              isDisconnected
                ? 'bg-slate-800 text-slate-400'
                : cleanDirection === 'Charging'
                ? 'bg-emerald-500/15 text-emerald-400'
                : cleanDirection === 'Discharging'
                ? 'bg-amber-500/15 text-amber-400'
                : 'bg-slate-800 text-slate-400'
            }`}
          >
            {isDisconnected ? 'Offline' : cleanDirection}
          </span>
        </div>

        <div className="my-2.5">
          <div className="flex items-baseline gap-1">
            <span className="text-4xl xl:text-[42px] leading-none font-extrabold font-mono tracking-tight text-slate-100">
              {isDisconnected
                ? '--'
                : cleanCurrentMa > 0
                ? `+${cleanCurrentMa.toFixed(1)}`
                : cleanCurrentMa.toFixed(1)}
            </span>
            <span className="text-base font-mono font-bold text-amber-400">mA</span>
          </div>
          <div className="text-[13px] font-mono text-slate-400 mt-1.5 whitespace-nowrap">
            Power:{' '}
            <strong className="text-slate-200">
              {noCell ? '--' : `${cleanPowerW.toFixed(2)} W`}
            </strong>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-400 pt-2 border-t border-slate-800/60 whitespace-nowrap">
          <span>INA219 Sensor</span>
          <span>
            {noCell
              ? 'No cell'
              : cleanDirection === 'Idle'
              ? 'Zero load'
              : cleanDirection === 'Charging'
              ? 'Solar input'
              : 'Active draw'}
          </span>
        </div>
      </div>

      {/* 3. State of Charge (SoC) */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm hover:border-emerald-700/60 transition-colors">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
            <Battery className="w-4 h-4 text-emerald-400 shrink-0" />
            Charge (SoC)
          </span>
          <span className="text-xs font-mono text-slate-400 whitespace-nowrap">
            {packConfig.nominalCapacityMah} mAh
          </span>
        </div>

        <div className="my-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-baseline gap-1">
              <span className="text-4xl xl:text-[42px] leading-none font-extrabold font-mono tracking-tight text-slate-100">
                {noCell ? '--' : telemetry.soc.toFixed(0)}
              </span>
              <span className="text-base font-mono font-bold text-emerald-400">%</span>
            </div>
            <div className="text-[13px] font-mono text-slate-400 mt-1.5 truncate">
              {noCell
                ? '-- mAh avail.'
                : `${Math.round((telemetry.soc / 100) * packConfig.nominalCapacityMah)} mAh avail.`}
            </div>
          </div>
          <RadialGauge
            percent={noCell ? 0 : telemetry.soc}
            color={socHex}
            inactive={noCell}
          />
        </div>

        <div className="space-y-1">
          <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full transition-all duration-500 rounded-full"
              style={{
                width: `${noCell ? 0 : telemetry.soc}%`,
                backgroundColor: socHex,
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-400 whitespace-nowrap">
            <span>INA219 Sensor</span>
            <span>{packConfig.nominalCapacityMah} mAh</span>
          </div>
        </div>
      </div>

      {/* 4. Battery Health (SoH) */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm hover:border-emerald-700/60 transition-colors">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
            <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0" />
            Health (SoH)
          </span>
          <span
            className="text-xs font-mono font-semibold px-2 py-0.5 rounded-md border whitespace-nowrap"
            style={{
              color: sohMissing ? '#94A3B8' : health.statusColor,
              borderColor: sohMissing ? '#334155' : `${health.statusColor}40`,
              backgroundColor: sohMissing ? 'rgba(148,163,184,0.1)' : `${health.statusColor}18`,
            }}
          >
            {sohMissing ? 'Awaiting Cell' : health.statusLabel}
          </span>
        </div>

        <div className="my-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-baseline gap-1">
              <span className="text-4xl xl:text-[42px] leading-none font-extrabold font-mono tracking-tight text-slate-100">
                {sohMissing ? '--' : health.sohPercent.toFixed(1)}
              </span>
              <span className="text-base font-mono font-bold text-blue-400">%</span>
            </div>
            <div className="text-[13px] font-mono text-slate-400 mt-1.5 truncate">
              {sohMissing
                ? 'Attach battery'
                : `Sag ${health.voltageSagV.toFixed(2)}V · OCV ${health.expectedOcvV.toFixed(2)}V`}
            </div>
          </div>
          <RadialGauge
            percent={sohMissing ? 0 : health.sohPercent}
            color={sohMissing ? '#475569' : health.statusColor}
            inactive={sohMissing}
          />
        </div>

        <div className="space-y-1">
          <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full transition-all duration-500 rounded-full"
              style={{
                width: `${sohMissing ? 0 : health.sohPercent}%`,
                backgroundColor: sohMissing ? '#334155' : health.statusColor,
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-400 whitespace-nowrap">
            <span>INA219 + DS18B20</span>
            <span>Thevenin</span>
          </div>
        </div>
      </div>

      {/* 5. Est. Runtime & R_int */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm hover:border-emerald-700/60 transition-colors sm:col-span-2 lg:col-span-1">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">
            <Clock className="w-4 h-4 text-purple-400 shrink-0" />
            Runtime & R_int
          </span>
          <span className="text-xs font-mono text-slate-400 whitespace-nowrap">ECM</span>
        </div>

        <div className="my-2.5">
          <div className="text-2xl xl:text-[26px] leading-tight font-extrabold font-mono tracking-tight text-slate-100 truncate">
            {sohMissing ? 'Standby' : runtimeLabel || 'Calculating...'}
          </div>
          <div className="text-[13px] font-mono text-slate-400 mt-1.5 truncate">
            R_int:{' '}
            <strong className="text-slate-200">
              {sohMissing ? '--' : `${health.estimatedInternalResistanceMohm.toFixed(0)} mΩ`}
            </strong>{' '}
            <span>(Nom {packConfig.healthyResistanceMohm} mΩ)</span>
          </div>
        </div>

        <div className="space-y-1">
          <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-purple-400 transition-all duration-500 rounded-full"
              style={{
                width: `${
                  sohMissing
                    ? 0
                    : Math.min(100, Math.max(10, (health.estimatedInternalResistanceMohm / 350) * 100))
                }%`,
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-400 whitespace-nowrap">
            <span>INA219 + DS18B20</span>
            <span>Peukert</span>
          </div>
        </div>
      </div>
    </div>
  );
};
