/**
 * EnvironmentalPanel.tsx - 5 Separate Visual Grids for Environment & Thermal Sensors
 * Explicitly separates Ambient Temperature (BME280) and Surface Temperature (DS18B20).
 */

import React from 'react';
import { TelemetryRecord } from '../types';
import { Thermometer, Flame, Droplets, Gauge, Sun } from 'lucide-react';

interface EnvironmentalPanelProps {
  telemetry: TelemetryRecord | null;
  isDisconnected?: boolean;
}

export const EnvironmentalPanel: React.FC<EnvironmentalPanelProps> = ({
  telemetry,
  isDisconnected = false,
}) => {
  const hasData = !isDisconnected && telemetry !== null;
  const ambientTemp = hasData ? telemetry.temperature : null;
  const surfaceTemp =
    hasData && telemetry.batteryTemp !== undefined && telemetry.batteryTemp !== null
      ? telemetry.batteryTemp
      : null;

  const tempDelta =
    ambientTemp !== null && surfaceTemp !== null ? surfaceTemp - ambientTemp : null;

  const surfacePct =
    surfaceTemp !== null ? Math.max(0, Math.min(100, (surfaceTemp / 60) * 100)) : 0;
  const luxPct =
    hasData ? Math.max(0, Math.min(100, (telemetry.lux / 1200) * 100)) : 0;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
      {/* 1. Ambient Temperature Grid (BME280) */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] uppercase tracking-wider font-semibold text-slate-400 whitespace-nowrap">
            Ambient Temp
          </span>
          <div className="p-1.5 rounded-lg bg-orange-500/15 text-orange-400 shrink-0">
            <Thermometer className="w-4 h-4" />
          </div>
        </div>

        <div className="my-2 flex items-baseline gap-1.5">
          <span className="text-4xl font-extrabold font-mono text-slate-100 leading-none">
            {ambientTemp !== null ? ambientTemp.toFixed(1) : '--'}
          </span>
          <span className="text-base font-mono font-semibold text-orange-400">°C</span>
        </div>

        <div className="flex items-center justify-between gap-2 text-[13px] font-mono text-slate-400 whitespace-nowrap">
          <span>BME280 Sensor</span>
          <span className={ambientTemp !== null ? 'text-emerald-400 font-semibold' : ''}>
            {ambientTemp !== null ? 'Live' : 'Standby'}
          </span>
        </div>
      </div>

      {/* 2. Surface Temperature Grid (DS18B20) */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] uppercase tracking-wider font-semibold text-slate-400 whitespace-nowrap">
            Surface Temp
          </span>
          <div className="p-1.5 rounded-lg bg-rose-500/15 text-rose-400 shrink-0">
            <Flame className="w-4 h-4" />
          </div>
        </div>

        <div className="my-2 flex items-baseline gap-1.5">
          <span className="text-4xl font-extrabold font-mono text-slate-100 leading-none">
            {surfaceTemp !== null ? surfaceTemp.toFixed(1) : '--'}
          </span>
          <span className="text-base font-mono font-semibold text-rose-400">°C</span>
        </div>

        <div className="space-y-1">
          <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-500 rounded-full ${
                surfaceTemp !== null && surfaceTemp > 45 ? 'bg-rose-500' : 'bg-rose-400'
              }`}
              style={{ width: `${surfacePct}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[13px] font-mono text-slate-400 whitespace-nowrap">
            <span>DS18B20 Probe</span>
            <span>
              {tempDelta !== null
                ? `${tempDelta >= 0 ? `+${tempDelta.toFixed(1)}` : tempDelta.toFixed(1)}°C Δ`
                : 'Awaiting Tbat'}
            </span>
          </div>
        </div>
      </div>

      {/* 3. Relative Humidity Grid */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] uppercase tracking-wider font-semibold text-slate-400 whitespace-nowrap">
            Humidity
          </span>
          <div className="p-1.5 rounded-lg bg-blue-500/15 text-blue-400 shrink-0">
            <Droplets className="w-4 h-4" />
          </div>
        </div>

        <div className="my-2 flex items-baseline gap-1.5">
          <span className="text-4xl font-extrabold font-mono text-slate-100 leading-none">
            {hasData ? telemetry.humidity.toFixed(1) : '--'}
          </span>
          <span className="text-base font-mono font-semibold text-blue-400">%</span>
        </div>

        <div className="flex items-center justify-between gap-2 text-[13px] font-mono text-slate-400 whitespace-nowrap">
          <span>BME280 Sensor</span>
          <span>{hasData ? 'Nominal' : 'Standby'}</span>
        </div>
      </div>

      {/* 4. Barometric Pressure Grid */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] uppercase tracking-wider font-semibold text-slate-400 whitespace-nowrap">
            Pressure
          </span>
          <div className="p-1.5 rounded-lg bg-cyan-500/15 text-cyan-400 shrink-0">
            <Gauge className="w-4 h-4" />
          </div>
        </div>

        <div className="my-2 flex items-baseline gap-1.5">
          <span className="text-4xl font-extrabold font-mono text-slate-100 leading-none">
            {hasData ? Math.round(telemetry.pressure) : '--'}
          </span>
          <span className="text-base font-mono font-semibold text-cyan-400">hPa</span>
        </div>

        <div className="flex items-center justify-between gap-2 text-[13px] font-mono text-slate-400 whitespace-nowrap">
          <span>BME280 Sensor</span>
          <span>{hasData ? `${(telemetry.pressure / 1013.25).toFixed(2)} atm` : 'Standby'}</span>
        </div>
      </div>

      {/* 5. Solar / Ambient Light Grid */}
      <div className="bg-[#0B1C15] border border-emerald-900/50 rounded-2xl p-4 flex flex-col justify-between shadow-sm sm:col-span-2 lg:col-span-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] uppercase tracking-wider font-semibold text-slate-400 whitespace-nowrap">
            Solar Light
          </span>
          <div className="p-1.5 rounded-lg bg-amber-500/15 text-amber-400 shrink-0">
            <Sun className="w-4 h-4" />
          </div>
        </div>

        <div className="my-2 flex items-baseline gap-1.5">
          <span className="text-4xl font-extrabold font-mono text-slate-100 leading-none">
            {hasData ? Math.round(telemetry.lux) : '--'}
          </span>
          <span className="text-base font-mono font-semibold text-amber-400">Lux</span>
        </div>

        <div className="space-y-1">
          <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-all duration-500 rounded-full"
              style={{ width: `${luxPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[13px] font-mono text-slate-400 whitespace-nowrap">
            <span>BH1750 Sensor</span>
            <span>{hasData ? 'Irradiance' : 'Standby'}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
