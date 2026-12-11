/**
 * TimeRangeBar.tsx - Reusable Time Filter Control Bar
 * Supports presets (Live, 15m, 1h, 6h, 24h, 3d, 7d, 30d, All)
 * plus Custom relative duration (N min/hr/day/week) and exact From/To date-time pickers.
 */

import React, { useState } from 'react';
import { Calendar, Clock } from 'lucide-react';
import { TimePreset } from '../types';

export interface TimeFilterValue {
  preset: TimePreset;
  startMs?: number;
  endMs?: number;
}

interface TimeRangeBarProps {
  value: TimeFilterValue;
  onChange: (next: TimeFilterValue) => void;
  includeLive?: boolean;
}

const toLocalInputValue = (ms: number): string => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
};

export const TimeRangeBar: React.FC<TimeRangeBarProps> = ({
  value,
  onChange,
  includeLive = true,
}) => {
  const [relAmount, setRelAmount] = useState<number>(2);
  const [relUnit, setRelUnit] = useState<'m' | 'h' | 'd' | 'w'>('h');
  const [customFrom, setCustomFrom] = useState<string>(() =>
    toLocalInputValue(Date.now() - 2 * 3600_000)
  );
  const [customTo, setCustomTo] = useState<string>(() => toLocalInputValue(Date.now()));

  const presets: { id: TimePreset; label: string }[] = [
    ...(includeLive ? [{ id: 'live' as TimePreset, label: 'Live' }] : []),
    { id: '15m', label: '15m' },
    { id: '1h', label: '1h' },
    { id: '6h', label: '6h' },
    { id: '24h', label: '24h' },
    { id: '3d', label: '3d' },
    { id: '7d', label: '7d' },
    { id: '30d', label: '30d' },
    { id: 'all', label: 'All' },
    { id: 'custom', label: 'Custom' },
  ];

  const applyRelative = (amount: number, unit: 'm' | 'h' | 'd' | 'w') => {
    const mult =
      unit === 'm'
        ? 60_000
        : unit === 'h'
        ? 3600_000
        : unit === 'd'
        ? 86400_000
        : 7 * 86400_000;
    const end = Date.now();
    const start = end - Math.max(1, amount) * mult;
    setCustomFrom(toLocalInputValue(start));
    setCustomTo(toLocalInputValue(end));
    onChange({ preset: 'custom', startMs: start, endMs: end });
  };

  const applyExactRange = (fromStr: string, toStr: string) => {
    const s = new Date(fromStr).getTime();
    const e = new Date(toStr).getTime();
    if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) {
      onChange({ preset: 'custom', startMs: s, endMs: e });
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B1C15] border border-emerald-900/50 rounded-xl">
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => {
              if (p.id === 'custom') {
                applyExactRange(customFrom, customTo);
              } else {
                onChange({ preset: p.id });
              }
            }}
            className={`px-3 py-1.5 text-sm font-mono font-semibold rounded-lg whitespace-nowrap transition-colors ${
              value.preset === p.id
                ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {value.preset === 'custom' && (
        <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-[#0B1C15] border border-emerald-900/50 text-sm font-mono">
          <div className="flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-slate-400">Last</span>
            <input
              type="number"
              min={1}
              value={relAmount}
              onChange={(e) => setRelAmount(Math.max(1, Number(e.target.value)))}
              className="w-16 px-2 py-1 rounded bg-[#050E0A] border border-emerald-900/60 text-slate-100"
            />
            <select
              value={relUnit}
              onChange={(e) => setRelUnit(e.target.value as 'm' | 'h' | 'd' | 'w')}
              className="px-2 py-1 rounded bg-[#050E0A] border border-emerald-900/60 text-slate-100"
            >
              <option value="m">Minutes</option>
              <option value="h">Hours</option>
              <option value="d">Days</option>
              <option value="w">Weeks</option>
            </select>
            <button
              type="button"
              onClick={() => applyRelative(relAmount, relUnit)}
              className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold"
            >
              Apply
            </button>
          </div>

          <span className="text-slate-500 hidden sm:inline">|</span>

          <div className="flex flex-wrap items-center gap-2">
            <Calendar className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-slate-400">From</span>
            <input
              type="datetime-local"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="px-2 py-1 rounded bg-[#050E0A] border border-emerald-900/60 text-slate-100"
            />
            <span className="text-slate-400">To</span>
            <input
              type="datetime-local"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              className="px-2 py-1 rounded bg-[#050E0A] border border-emerald-900/60 text-slate-100"
            />
            <button
              type="button"
              onClick={() => applyExactRange(customFrom, customTo)}
              className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-semibold hover:bg-emerald-500/30"
            >
              Filter Dates
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
