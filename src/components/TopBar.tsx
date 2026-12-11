/**
 * TopBar.tsx - Clean Visual-First Top Bar for VolTwin SESS
 * Features modern sliding toggle switches for 1S/3S topology and Light/Dark mode.
 */

import React from 'react';
import { Sun, Moon, SlidersHorizontal, Pause, Play, Activity, History } from 'lucide-react';
import { DashboardTab, PackTopology } from '../types';

interface TopBarProps {
  activeTab: DashboardTab;
  onTabChange: (tab: DashboardTab) => void;
  linkStatus: 'ACTIVE' | 'STANDBY' | 'DISCONNECTED' | 'CONNECTING';
  topology: PackTopology;
  onTopologyChange: (topo: PackTopology) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  showControls: boolean;
  onToggleControls: () => void;
  livePolling: boolean;
  onTogglePolling: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  onTabChange,
  linkStatus,
  topology,
  onTopologyChange,
  theme,
  onToggleTheme,
  showControls,
  onToggleControls,
  livePolling,
  onTogglePolling,
}) => {
  const isLight = theme === 'light';
  const is3S = topology === '3S';

  const statusStyles =
    linkStatus === 'ACTIVE'
      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/35'
      : linkStatus === 'CONNECTING'
      ? 'bg-cyan-500/15 text-cyan-400 border-cyan-500/35'
      : linkStatus === 'STANDBY'
      ? 'bg-amber-500/15 text-amber-400 border-amber-500/35'
      : 'bg-rose-500/15 text-rose-400 border-rose-500/35';

  const dotColor =
    linkStatus === 'ACTIVE'
      ? 'bg-emerald-400 animate-pulse'
      : linkStatus === 'CONNECTING'
      ? 'bg-cyan-400 animate-ping'
      : linkStatus === 'STANDBY'
      ? 'bg-amber-400'
      : 'bg-rose-500';

  const statusText =
    linkStatus === 'ACTIVE'
      ? 'LIVE'
      : linkStatus === 'CONNECTING'
      ? 'CONNECTING'
      : linkStatus === 'STANDBY'
      ? 'SENSORS OFFLINE'
      : 'OFFLINE';

  return (
    <header className="grid grid-cols-[auto_1fr_auto] md:grid-cols-[1fr_auto_1fr] items-center gap-4 px-6 py-3 border-b border-emerald-900/40 bg-[#071610]/90 backdrop-blur-md sticky top-0 z-50">
      {/* Brand */}
      <div className="flex items-center gap-3 shrink-0 justify-self-start">
        <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-lg font-bold text-white shadow-md shadow-emerald-950/50">
          ⚡
        </div>
        <div className="flex flex-col leading-tight">
          <div className="flex items-center gap-2">
            <span className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-100 whitespace-nowrap">
              VolTwin
            </span>
            <span className="px-2 py-0.5 text-xs font-mono font-semibold rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 whitespace-nowrap">
              SESS
            </span>
          </div>
          <span className="hidden sm:block text-sm text-slate-400 whitespace-nowrap">
            Solar Energy Storage System
          </span>
        </div>
      </div>

      {/* Live / History Switcher (Screen-Centered) */}
      <div className="flex items-center p-1 rounded-xl bg-[#0B1C15] border border-emerald-900/60 justify-self-center">
        <button
          type="button"
          onClick={() => onTabChange('live')}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-mono font-semibold whitespace-nowrap transition-colors ${
            activeTab === 'live'
              ? 'bg-emerald-500 text-slate-950 shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Activity className="w-4 h-4 shrink-0" />
          <span>Live</span>
        </button>
        <button
          type="button"
          onClick={() => onTabChange('history')}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-mono font-semibold whitespace-nowrap transition-colors ${
            activeTab === 'history'
              ? 'bg-emerald-500 text-slate-950 shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <History className="w-4 h-4 shrink-0" />
          <span>History</span>
        </button>
      </div>

      {/* Right Controls */}
      <div className="flex items-center gap-2.5 shrink-0 justify-self-end">
        {/* Modern 1S / 3S Sliding Switch */}
        <button
          type="button"
          role="switch"
          aria-checked={is3S}
          aria-label="Toggle 1S or 3S pack topology"
          title={is3S ? '3S Pack (9.0V–12.6V) — Click for 1S' : '1S Cell (3.0V–4.2V) — Click for 3S'}
          onClick={() => onTopologyChange(is3S ? '1S' : '3S')}
          className="hidden sm:inline-flex relative items-center w-[84px] h-9 p-1 rounded-full bg-[#0B1C15] border border-emerald-900/60 transition-colors cursor-pointer select-none"
        >
          <span
            className={`absolute top-1 left-1 w-[38px] h-[26px] rounded-full bg-emerald-500 shadow-sm transition-transform duration-200 ease-out ${
              is3S ? 'translate-x-[38px]' : 'translate-x-0'
            }`}
          />
          <span
            className={`relative z-10 w-1/2 text-center text-xs font-mono font-bold transition-colors ${
              !is3S ? 'text-slate-950' : 'text-slate-400'
            }`}
          >
            1S
          </span>
          <span
            className={`relative z-10 w-1/2 text-center text-xs font-mono font-bold transition-colors ${
              is3S ? 'text-slate-950' : 'text-slate-400'
            }`}
          >
            3S
          </span>
        </button>

        {/* Modern Light / Dark Sliding Switch with Sun & Moon Icons */}
        <button
          type="button"
          role="switch"
          aria-checked={isLight}
          aria-label="Toggle light or dark mode"
          title={isLight ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
          onClick={onToggleTheme}
          className="inline-flex relative items-center w-[74px] h-9 p-1 rounded-full bg-[#0B1C15] border border-emerald-900/60 transition-colors cursor-pointer select-none"
        >
          <span
            className={`absolute top-1 left-1 w-[30px] h-[26px] rounded-full shadow-sm transition-all duration-200 ease-out ${
              isLight
                ? 'translate-x-[34px] bg-amber-400'
                : 'translate-x-0 bg-emerald-500/25 border border-emerald-400/40'
            }`}
          />
          <span className="relative z-10 w-1/2 flex items-center justify-center">
            <Moon
              className={`w-4 h-4 transition-colors ${
                !isLight ? 'text-emerald-300' : 'text-slate-400'
              }`}
            />
          </span>
          <span className="relative z-10 w-1/2 flex items-center justify-center">
            <Sun
              className={`w-4 h-4 transition-colors ${
                isLight ? 'text-slate-950' : 'text-amber-300/70'
              }`}
            />
          </span>
        </button>

        {/* Controls Drawer Toggle */}
        <button
          onClick={onToggleControls}
          type="button"
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-mono font-medium whitespace-nowrap transition-colors ${
            showControls
              ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
              : 'bg-[#0B1C15] border-emerald-900/60 text-slate-200 hover:bg-emerald-950/70'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4 shrink-0" />
          <span className="hidden lg:inline">Controls</span>
        </button>

        {/* Pause / Resume Live Updates */}
        <button
          onClick={onTogglePolling}
          type="button"
          title={livePolling ? 'Pause live updates' : 'Resume live updates'}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-900/60 bg-[#0B1C15] hover:bg-emerald-950/70 text-sm font-mono text-slate-200 whitespace-nowrap transition-colors"
        >
          {livePolling ? (
            <>
              <Pause className="w-4 h-4 text-slate-300 shrink-0" />
              <span className="hidden lg:inline">Pause</span>
            </>
          ) : (
            <>
              <Play className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="hidden lg:inline">Resume</span>
            </>
          )}
        </button>

        {/* Status Pill */}
        <div
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-sm font-mono font-bold whitespace-nowrap ${statusStyles}`}
        >
          <span className={`w-2 h-2 rounded-full ${dotColor}`} />
          <span>{livePolling ? statusText : 'PAUSED'}</span>
        </div>
      </div>
    </header>
  );
};
