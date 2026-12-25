import React, { useState } from 'react';
import { 
  Monitor, 
  PlayCircle, 
  Clock, 
  CheckCircle, 
  ChevronDown, 
  Play, 
  Square, 
  ArrowRight,
  Volume2,
  VolumeX,
  Maximize2,
  Grid,
  List,
  Eye,
  Globe,
  SlidersHorizontal,
  Bot,
  FastForward,
  RotateCw,
  Shuffle,
  Activity,
  ShieldAlert,
  RotateCcw
} from 'lucide-react';
import { Player, RecentEvent, AppSettings, VideoItem, ProxyItem } from '../types';
import { BuiltInPlayerModal } from './BuiltInPlayerModal';
import { YouTubeSlotFrame } from './YouTubeSlotFrame';
import { formatYtQualityBadge, mapPreferredQualityToYt } from '../utils/youtubeControl';

interface OverviewDashboardProps {
  players: Player[];
  videos?: VideoItem[];
  proxies?: ProxyItem[];
  events: RecentEvent[];
  settings: AppSettings;
  onUpdateSettings: (newSettings: Partial<AppSettings>) => void;
  onStartPlayback: () => void;
  onPlayAll: () => void;
  onPauseAll: () => void;
  onTogglePlayerStatus: (playerId: string) => void;
  onNavigateTab: (tab: string) => void;
  onRotateAll?: () => void;
  onRotatePlayer?: (playerId: string) => void;
  onResetRounds?: () => void;
  onResetWatchTimers?: () => void;
  onMasterVolumeChange?: (volume: number) => void;
  onMasterMuteToggle?: () => void;
  onPlayerVolumeChange?: (playerId: string, volume: number) => void;
  onPlayerMuteToggle?: (playerId: string) => void;
  onSetPlayerSpeed?: (playerId: string, rate: number) => void;
  onRandomizePlayerSpeed?: (playerId: string) => void;
  onSetAllSpeed?: (rate: number) => void;
  onRandomizeAllSpeeds?: () => void;
}

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  players,
  videos = [],
  proxies = [],
  events,
  settings,
  onUpdateSettings,
  onStartPlayback,
  onPlayAll,
  onPauseAll,
  onTogglePlayerStatus,
  onNavigateTab,
  onRotateAll,
  onRotatePlayer,
  onResetRounds,
  onResetWatchTimers,
  onMasterVolumeChange,
  onMasterMuteToggle,
  onPlayerVolumeChange,
  onPlayerMuteToggle,
  onSetPlayerSpeed,
  onRandomizePlayerSpeed,
  onSetAllSpeed,
  onRandomizeAllSpeeds
}) => {
  const [selectedTimeframe, setSelectedTimeframe] = useState('Today');
  const [localSettings, setLocalSettings] = useState<AppSettings>(settings);
  const [viewMode, setViewMode] = useState<'live_monitors' | 'table'>('live_monitors');
  const [isWallFullWidth, setIsWallFullWidth] = useState(false);
  const [activeModalPlayer, setActiveModalPlayer] = useState<Player | null>(null);
  const [recentAction, setRecentAction] = useState<'rotate' | 'reset' | 'random_ff' | null>(null);
  const [recentPlayerAction, setRecentPlayerAction] = useState<Record<string, 'next' | null>>({});

  const flashAction = (action: 'rotate' | 'reset' | 'random_ff') => {
    setRecentAction(action);
    setTimeout(() => {
      setRecentAction(prev => (prev === action ? null : prev));
    }, 2500);
  };

  const flashPlayerNext = (playerId: string) => {
    setRecentPlayerAction(prev => ({ ...prev, [playerId]: 'next' }));
    setTimeout(() => {
      setRecentPlayerAction(prev => ({ ...prev, [playerId]: null }));
    }, 2000);
  };

  // Derived playback & speed states so only genuinely active buttons light up
  const somePlaying = players.some(p => p.status === 'Playing');
  const anyStoppedOrPaused = !somePlaying && players.some(p => p.status === 'Stopped' || p.status === 'Paused');
  const uniqueSpeeds = new Set(players.map(p => p.playbackRate ?? 1));
  const activeUniformSpeed = uniqueSpeeds.size === 1 && players.length > 0 ? (players[0].playbackRate ?? 1) : null;
  const isMixedRandomSpeed = uniqueSpeeds.size > 1;

  // Helper to extract clean youtube ID
  const getCleanYoutubeId = (assignedVideoId: string | null) => {
    if (!assignedVideoId) return '';
    const v = videos.find(item => item.id === assignedVideoId || item.videoId === assignedVideoId);
    if (v && v.videoId) return v.videoId;
    return assignedVideoId.replace(/^v_/, '');
  };

  const handleSettingChange = (key: keyof AppSettings, value: any) => {
    const updated = { ...localSettings, [key]: value };
    setLocalSettings(updated);
    onUpdateSettings({ [key]: value });
  };

  const totalSlotsCount = players.length;
  const currentlyPlayingCount = players.filter(p => p.status === 'Playing').length;
  const waitingCount = players.filter(p => p.status === 'Waiting').length;
  const pausedOrStoppedCount = players.filter(p => p.status === 'Paused' || p.status === 'Stopped' || p.status === 'Ended').length;
  const totalCompletedCount = players.reduce((acc, p) => acc + (p.completedCount || 0), 0);
  const totalRoundsCompleted = players.reduce((acc, p) => acc + (p.roundsCompleted || 0), 0);
  const totalSeconds = Math.floor(
    players.reduce((acc, p) => acc + (p.totalWatchSeconds ?? 0), 0)
  );
  const totalContentSeconds = Math.floor(
    players.reduce((acc, p) => acc + (p.totalContentSeconds ?? p.totalWatchSeconds ?? 0), 0)
  );
  const verifiedPlayingCount = players.filter(p => p.status === 'Playing' && p.ytPlayerState === 1).length;
  const avgPlaybackRate = totalSlotsCount > 0
    ? (players.reduce((acc, p) => acc + (p.playbackRate ?? 1), 0) / totalSlotsCount).toFixed(2).replace(/\.00$/, '')
    : '1';
  const activeUtilizationPct = totalSlotsCount > 0 ? Math.round((currentlyPlayingCount / totalSlotsCount) * 100) : 0;

  const formatWatchTime = (totalSecs: number) => {
    const whole = Math.max(0, Math.floor(totalSecs));
    const hours = Math.floor(whole / 3600);
    const mins = Math.floor((whole % 3600) / 60);
    const secs = Math.floor(whole % 60);
    if (hours === 0 && mins === 0) return `${secs}s`;
    return `${hours}h ${mins}m ${String(secs).padStart(2, '0')}s`;
  };

  const watchTimeFormatted = formatWatchTime(totalSeconds);
  const totalPlaybackFormatted = formatWatchTime(totalContentSeconds);

  // SVG Radial Gauge calculations
  const gaugeRadius = 46;
  const gaugeCircumference = 2 * Math.PI * gaugeRadius;
  const playingArcLength = totalSlotsCount > 0 ? (currentlyPlayingCount / totalSlotsCount) * gaugeCircumference : 0;
  const waitingArcLength = totalSlotsCount > 0 ? (waitingCount / totalSlotsCount) * gaugeCircumference : 0;

  return (
    <div className="space-y-6">
      {/* 1. TOP PLAYBACK OVERVIEW & LIVE MULTI-PLAYER FLEET MONITOR */}
      <section className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        {/* Overview Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="w-9 h-9 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">Playback Overview</h2>
              <p className="text-xs text-slate-500">
                {currentlyPlayingCount} of {totalSlotsCount} players active · {videos.length} library videos · {proxies.length} proxies loaded
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2.5">
            {onResetWatchTimers && (
              <button
                onClick={onResetWatchTimers}
                className="bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 font-semibold px-3 py-1.5 rounded-xl text-xs flex items-center space-x-1.5 transition-colors"
                title="Reset Recorded Watch Time & Playback Time to 0 now (also auto-resets every 24h and on new video/channel)"
              >
                <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
                <span>Reset Timers</span>
              </button>
            )}
            <div className="relative">
              <select
                value={selectedTimeframe}
                onChange={(e) => setSelectedTimeframe(e.target.value)}
                aria-label="Playback overview timeframe"
                className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 appearance-none pr-8 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="Today">Today (24h Auto-Reset)</option>
                <option value="This Week">This Week</option>
                <option value="This Month">This Month</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* Consolidated Primary Metrics Bar */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-100 border-b border-slate-100">
          <div className="p-5 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-500">Currently Playing</p>
              <div className="flex items-baseline space-x-2 mt-1 tabular-nums">
                <h3 className="text-3xl font-extrabold text-emerald-700">
                  {String(currentlyPlayingCount).padStart(2, '0')}
                </h3>
                <span className="text-xs font-semibold text-slate-400">
                  / {String(totalSlotsCount).padStart(2, '0')} slots
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {activeUtilizationPct}% fleet running · {waitingCount} waiting
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <PlayCircle className="w-5 h-5" />
            </div>
          </div>

          <div className="p-5 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-500">Recorded Watch Time</p>
              <h3 className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1 tabular-nums">
                {watchTimeFormatted}
              </h3>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {verifiedPlayingCount > 0
                  ? `${verifiedPlayingCount} live stream(s) · 24h auto-reset`
                  : 'Resets every 24h & on new load'}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </div>
          </div>

          <div className="p-5 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-500">Total Playback Time</p>
              <h3 className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1 tabular-nums">
                {totalPlaybackFormatted}
              </h3>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                Avg {avgPlaybackRate}x · {settings.maxPlaybackHours ?? 12}h max auto-stop
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Monitor className="w-5 h-5" />
            </div>
          </div>

          <div className="p-5 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-500">Videos Completed</p>
              <div className="flex items-baseline space-x-2 mt-1 tabular-nums">
                <h3 className="text-3xl font-extrabold text-slate-900">
                  {totalCompletedCount}
                </h3>
                <span className="text-xs font-semibold text-slate-400">
                  videos
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {totalRoundsCompleted} rotation rounds finished
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
              <CheckCircle className="w-5 h-5" />
            </div>
          </div>
        </div>

        {/* Graphical Multi-Player Live Visualizer: SVG Fleet Gauge + Real-Time Slot Progress Bars */}
        <div className="p-5 bg-slate-50/60 grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          {/* Left: Live SVG Radial Fleet Gauge */}
          <div className="lg:col-span-4 bg-white border border-slate-200/80 rounded-xl p-4 flex items-center gap-5">
            <div className="relative w-28 h-28 shrink-0 flex items-center justify-center">
              <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90">
                <circle
                  cx="60"
                  cy="60"
                  r={gaugeRadius}
                  fill="none"
                  stroke="#e2e8f0"
                  strokeWidth="11"
                />
                {waitingArcLength > 0 && (
                  <circle
                    cx="60"
                    cy="60"
                    r={gaugeRadius}
                    fill="none"
                    stroke="#3b82f6"
                    strokeWidth="11"
                    strokeDasharray={`${waitingArcLength} ${gaugeCircumference}`}
                    strokeDashoffset={-playingArcLength}
                    strokeLinecap="butt"
                    className="transition-all duration-500"
                  />
                )}
                {playingArcLength > 0 && (
                  <circle
                    cx="60"
                    cy="60"
                    r={gaugeRadius}
                    fill="none"
                    stroke="#16a34a"
                    strokeWidth="11"
                    strokeDasharray={`${playingArcLength} ${gaugeCircumference}`}
                    strokeLinecap="round"
                    className="transition-all duration-500"
                  />
                )}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center tabular-nums">
                <span className="text-xl font-extrabold text-slate-900 leading-none">
                  {currentlyPlayingCount}/{totalSlotsCount}
                </span>
                <span className="text-[10px] font-semibold text-slate-500 mt-1">
                  Playing
                </span>
              </div>
            </div>

            <div className="flex-1 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center space-x-2 text-slate-700 font-medium">
                  <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" />
                  <span>Playing Now</span>
                </span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">{currentlyPlayingCount}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center space-x-2 text-slate-700 font-medium">
                  <span className="w-2.5 h-2.5 rounded-xs bg-blue-500 inline-block" />
                  <span>Ready / Waiting</span>
                </span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">{waitingCount}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center space-x-2 text-slate-700 font-medium">
                  <span className="w-2.5 h-2.5 rounded-xs bg-slate-300 inline-block" />
                  <span>Paused / Ended</span>
                </span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">{pausedOrStoppedCount}</span>
              </div>
              <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                <span>Playback Mode</span>
                <span className="font-semibold text-slate-700 truncate max-w-[110px]">
                  {settings.playbackMode === 'Built-in Dashboard Player' ? 'Built-in Player' : settings.playbackMode}
                </span>
              </div>
            </div>
          </div>

          {/* Right: Live Per-Player Graphical Telemetry Matrix */}
          <div className="lg:col-span-8 bg-[#0b172a] border border-slate-800 rounded-xl p-4 text-white">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-xs font-bold text-white">Live Player Slot Activity Graph</h3>
                <p className="text-[11px] text-slate-400">
                  Real-time video progress and speed per player slot — click any bar to inspect
                </p>
              </div>
              <div className="flex items-center space-x-3 text-[10px] text-slate-300">
                <span className="flex items-center space-x-1">
                  <span className="w-2 h-2 rounded-xs bg-emerald-500 inline-block" />
                  <span>Playing</span>
                </span>
                <span className="flex items-center space-x-1">
                  <span className="w-2 h-2 rounded-xs bg-blue-500 inline-block" />
                  <span>Waiting</span>
                </span>
                <span className="flex items-center space-x-1">
                  <span className="w-2 h-2 rounded-xs bg-amber-500 inline-block" />
                  <span>Paused</span>
                </span>
              </div>
            </div>

            {players.length === 0 ? (
              <div className="h-28 flex items-center justify-center text-xs text-slate-400">
                No player slots active yet.
              </div>
            ) : (
              <div className="relative h-28 flex items-end gap-2 pt-5 pb-1 px-1 overflow-x-auto">
                {/* Subtle horizontal reference lines */}
                <div className="pointer-events-none absolute inset-x-0 top-5 bottom-6 flex flex-col justify-between">
                  <div className="border-t border-slate-800/80 w-full" />
                  <div className="border-t border-slate-800/60 w-full" />
                  <div className="border-t border-slate-800/80 w-full" />
                </div>

                {players.slice(0, 24).map((p) => {
                  const isPlayingBar = p.status === 'Playing';
                  const isWaitingBar = p.status === 'Waiting';
                  const heightPct = p.progressPercent > 0 ? Math.max(12, p.progressPercent) : (isPlayingBar ? 14 : 8);
                  const shortCode = p.name.replace(/^Player\s+/i, '');
                  const barFill = isPlayingBar
                    ? 'bg-emerald-500 group-hover:bg-emerald-400'
                    : isWaitingBar
                    ? 'bg-blue-500/80 group-hover:bg-blue-400'
                    : p.status === 'Paused'
                    ? 'bg-amber-500 group-hover:bg-amber-400'
                    : 'bg-slate-600 group-hover:bg-slate-500';

                  return (
                    <button
                      key={p.id}
                      onClick={() => setActiveModalPlayer(p)}
                      title={`${p.name}: ${p.status} · ${p.progressPercent}% · Speed ${p.playbackRate ?? 1}x · Round ${(p.roundsCompleted || 0) + 1}`}
                      className="group relative z-10 flex-1 min-w-[26px] max-w-[54px] h-full flex flex-col items-center justify-end focus:outline-none"
                    >
                      <span className="text-[9px] font-mono text-slate-400 group-hover:text-cyan-300 mb-1 tabular-nums whitespace-nowrap">
                        {isPlayingBar ? `${p.playbackRate ?? 1}x` : `${p.progressPercent}%`}
                      </span>
                      <div className="w-full flex-1 flex items-end bg-slate-900/80 rounded-t-md overflow-hidden border border-slate-800/90">
                        <div
                          className={`w-full rounded-t-sm transition-all duration-300 ${barFill}`}
                          style={{ height: `${heightPct}%` }}
                        />
                      </div>
                      <span className="text-[10px] font-mono font-bold text-slate-300 group-hover:text-white mt-1.5 tabular-nums whitespace-nowrap">
                        {shortCode}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 2. UNIFIED PLAYBACK & AUTOMATION CONTROLS DECK */}
      <section className="bg-white border border-slate-200 rounded-2xl shadow-xs divide-y divide-slate-100">
        {/* Row 1: Channel Auto-Rotation Bot + Primary Playback Actions */}
        <div className="p-4 lg:px-5 flex flex-col xl:flex-row xl:items-center justify-between gap-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center space-x-2.5">
              <div className="w-9 h-9 rounded-xl bg-slate-900 text-cyan-400 flex items-center justify-center shrink-0">
                <Bot className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <h3 className="font-bold text-slate-900 text-sm">Auto-Rotation Bot</h3>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center space-x-1 border ${
                    settings.autoRotateOnEnd 
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                      : 'bg-slate-100 text-slate-500 border-slate-200'
                  }`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${settings.autoRotateOnEnd ? 'bg-emerald-500 animate-ping' : 'bg-slate-400'}`} />
                    <span>{settings.autoRotateOnEnd ? 'Active' : 'Paused'}</span>
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">Auto-advances videos to next slot without stopping</p>
              </div>
            </div>

            <div className="flex items-center space-x-2 pl-0 sm:pl-3 sm:border-l border-slate-200">
              <span className="text-[11px] font-semibold text-slate-600">Target:</span>
              <select
                value={settings.maxRotationRounds}
                onChange={(e) => onUpdateSettings({ maxRotationRounds: Number(e.target.value) })}
                aria-label="Rotation rounds target"
                className="bg-slate-50 border border-slate-200 text-slate-800 font-bold px-2.5 py-1.5 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value={1}>1 Round</option>
                <option value={5}>5 Rounds</option>
                <option value={10}>10 Rounds</option>
                <option value={25}>25 Rounds</option>
                <option value={50}>50 Rounds (Rec.)</option>
                <option value={100}>100 Rounds</option>
                <option value={0}>Endless Loop Mode</option>
              </select>

              <button
                onClick={() => onUpdateSettings({ autoRotateOnEnd: !settings.autoRotateOnEnd })}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-all flex items-center space-x-1.5 ${
                  settings.autoRotateOnEnd 
                    ? 'bg-slate-900 text-cyan-300 border-slate-900 hover:bg-slate-800' 
                    : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
                }`}
              >
                <span>{settings.autoRotateOnEnd ? 'Bot ON' : 'Bot OFF'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Smart Start All <-> Stop All Toggle with Blinking Green Beacon when Active */}
            <button
              onClick={somePlaying ? onPauseAll : onPlayAll}
              className={`font-bold px-3.5 py-2 rounded-xl text-xs flex items-center space-x-2 transition-all border ${
                somePlaying
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500 ring-2 ring-emerald-400/50 shadow-sm'
                  : 'bg-white hover:bg-emerald-50 text-emerald-700 border-emerald-300'
              }`}
              title={somePlaying ? 'Playback is active — click to Stop All players' : 'Click to Start / Play All players'}
            >
              {somePlaying ? (
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                </span>
              ) : (
                <Play className="w-3.5 h-3.5 fill-emerald-600 text-emerald-600" />
              )}
              <span>{somePlaying ? 'Playing Active • Stop All' : 'Start / Play All'}</span>
            </button>

            {/* Secondary Pause State Indicator / Action Button */}
            <button
              onClick={anyStoppedOrPaused ? onPlayAll : onPauseAll}
              disabled={!somePlaying && !anyStoppedOrPaused}
              className={`font-bold px-3.5 py-2 rounded-xl text-xs flex items-center space-x-2 transition-all border ${
                anyStoppedOrPaused
                  ? 'bg-amber-500 hover:bg-amber-600 text-white border-amber-400 ring-2 ring-amber-300/60 shadow-xs'
                  : somePlaying
                  ? 'bg-white hover:bg-rose-50 text-rose-600 border-rose-200'
                  : 'bg-slate-50 text-slate-400 border-slate-200 cursor-not-allowed'
              }`}
              title={anyStoppedOrPaused ? 'Players are paused — click to Start All' : 'Pause all playing slots'}
            >
              {anyStoppedOrPaused ? (
                <>
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                  </span>
                  <span>Paused • Start All</span>
                </>
              ) : (
                <>
                  <Square className={`w-3.5 h-3.5 ${somePlaying ? 'fill-rose-600 text-rose-600' : 'fill-slate-300 text-slate-300'}`} />
                  <span>Pause All</span>
                </>
              )}
            </button>

            {onRotateAll && (
              <button
                onClick={() => {
                  onRotateAll();
                  flashAction('rotate');
                }}
                className={`font-bold px-3.5 py-2 rounded-xl text-xs flex items-center space-x-1.5 transition-all border ${
                  recentAction === 'rotate'
                    ? 'bg-emerald-600 text-white border-emerald-500 ring-2 ring-emerald-400/50 shadow-xs'
                    : 'bg-white hover:bg-purple-50 text-slate-700 hover:text-purple-700 border-slate-200'
                }`}
                title="Advance all players to the next video in sequence now"
              >
                {recentAction === 'rotate' ? (
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                  </span>
                ) : (
                  <FastForward className="w-3.5 h-3.5 text-purple-600" />
                )}
                <span>{recentAction === 'rotate' ? 'Rotated All!' : 'Rotate All'}</span>
              </button>
            )}

            {onResetRounds && (
              <button
                onClick={() => {
                  onResetRounds();
                  flashAction('reset');
                }}
                className={`font-semibold px-3 py-2 rounded-xl text-xs flex items-center space-x-1.5 border transition-all ${
                  recentAction === 'reset'
                    ? 'bg-emerald-600 text-white border-emerald-500 ring-2 ring-emerald-400/50'
                    : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-200'
                }`}
                title="Reset completed round counters to 0"
              >
                {recentAction === 'reset' ? (
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                  </span>
                ) : (
                  <RotateCw className="w-3 h-3 text-slate-500" />
                )}
                <span>{recentAction === 'reset' ? 'Reset!' : 'Reset Rounds'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Master Interface Volume (1%-100%) + Fast-Forward & Random Speed */}
        <div className="p-4 lg:px-5 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center bg-slate-50/40 rounded-b-2xl">
          {/* Master Audio Slider */}
          <div className="lg:col-span-7 flex flex-wrap items-center gap-2.5 bg-white border border-slate-200/90 rounded-xl px-3.5 py-2">
            <button
              onClick={onMasterMuteToggle}
              className={`p-1.5 rounded-lg border transition-colors shrink-0 ${
                settings.masterMuted
                  ? 'bg-rose-100 text-rose-700 border-rose-200'
                  : 'bg-slate-50 text-blue-600 border-slate-200 hover:bg-blue-50'
              }`}
              title={settings.masterMuted ? 'Unmute All YouTube Players' : 'Mute All Players'}
            >
              {settings.masterMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>

            <div className="flex items-center space-x-2 min-w-[180px] flex-1">
              <span className="text-[11px] font-bold text-slate-700 whitespace-nowrap">Master Volume:</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={settings.masterVolume}
                onChange={(e) => onMasterVolumeChange?.(Number(e.target.value))}
                aria-label="Master Volume Slider"
                className="w-full accent-blue-600 cursor-pointer h-1.5 bg-slate-200 rounded-lg"
              />
              <span className={`font-mono text-xs font-extrabold px-2 py-0.5 rounded-md min-w-[46px] text-center tabular-nums ${
                settings.masterMuted
                  ? 'bg-rose-100 text-rose-700'
                  : 'bg-blue-600 text-white'
              }`}>
                {settings.masterMuted ? 'Muted' : `${settings.masterVolume}%`}
              </span>
            </div>

            <div className="flex items-center gap-1">
              {[1, 2, 3, 15, 50, 100].map(preset => (
                <button
                  key={preset}
                  onClick={() => onMasterVolumeChange?.(preset)}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-colors tabular-nums ${
                    !settings.masterMuted && settings.masterVolume === preset
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                  title={`Set all YouTube players to ${preset}% interface volume (without muting)`}
                >
                  {preset}%
                </button>
              ))}
            </div>
          </div>

          {/* Fast-Forward & Random Speed Strip */}
          <div className="lg:col-span-5 flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200/90 rounded-xl px-3.5 py-2">
            <span className="text-[11px] font-bold text-slate-700 flex items-center space-x-1">
              <FastForward className="w-3.5 h-3.5 text-purple-600" />
              <span>Speed:</span>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {[1, 1.25, 1.5, 2].map(rate => {
                const isRateActive = activeUniformSpeed === rate;
                return (
                  <button
                    key={rate}
                    onClick={() => onSetAllSpeed?.(rate)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all flex items-center space-x-1.5 tabular-nums ${
                      isRateActive
                        ? 'bg-purple-600 text-white border-purple-500 ring-2 ring-purple-300/60 shadow-xs'
                        : 'bg-slate-50 hover:bg-purple-50 text-slate-700 hover:text-purple-700 border-slate-200'
                    }`}
                    title={`Set all videos to ${rate}x speed`}
                  >
                    {isRateActive && (
                      <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-90" />
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                      </span>
                    )}
                    <span>{rate}x</span>
                  </button>
                );
              })}
              {onRandomizeAllSpeeds && (
                <button
                  onClick={() => {
                    onRandomizeAllSpeeds();
                    flashAction('random_ff');
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center space-x-1.5 transition-all border ${
                    isMixedRandomSpeed || recentAction === 'random_ff'
                      ? 'bg-purple-600 text-white border-purple-500 ring-2 ring-purple-300/60 shadow-xs'
                      : 'bg-slate-50 hover:bg-purple-50 text-slate-700 hover:text-purple-700 border-slate-200'
                  }`}
                  title="Assign random fast-forward speed (1x - 2x) to each player"
                >
                  {isMixedRandomSpeed || recentAction === 'random_ff' ? (
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-90" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                    </span>
                  ) : (
                    <Shuffle className="w-3 h-3 text-purple-600" />
                  )}
                  <span>{isMixedRandomSpeed || recentAction === 'random_ff' ? 'Random FF Active' : 'Random FF'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 3. BALANCED 12-COLUMN WORKSPACE: LIVE MONITOR WALL + RIGHT CONTROL & FLEET RAIL */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* Visible Player Activity / Video Monitor Wall */}
        <div className={`${isWallFullWidth ? 'lg:col-span-12' : 'lg:col-span-8'} bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden flex flex-col`}>
          <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 bg-slate-50/50">
            <div className="flex items-center space-x-2.5">
              <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                <Monitor className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <h3 className="font-bold text-slate-900 text-base">Live Video Monitors</h3>
                  <span className="text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full flex items-center space-x-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    <span>{currentlyPlayingCount} Playing Live</span>
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">Real-time visible YouTube playback across active slots</p>
              </div>
            </div>

            <div className="flex items-center space-x-2">
              <div className="bg-slate-200/70 p-0.5 rounded-xl flex items-center text-xs">
                <button
                  onClick={() => setViewMode('live_monitors')}
                  className={`px-3 py-1.5 rounded-lg font-bold flex items-center space-x-1 transition-all ${
                    viewMode === 'live_monitors' 
                      ? 'bg-white text-blue-600 shadow-2xs' 
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                  title="Watch videos directly on screen without hiding"
                >
                  <Grid className="w-3.5 h-3.5" />
                  <span>Visible Videos</span>
                </button>
                <button
                  onClick={() => setViewMode('table')}
                  className={`px-3 py-1.5 rounded-lg font-bold flex items-center space-x-1 transition-all ${
                    viewMode === 'table' 
                      ? 'bg-white text-blue-600 shadow-2xs' 
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                  title="Switch to compact list table"
                >
                  <List className="w-3.5 h-3.5" />
                  <span>Telemetry Table</span>
                </button>
              </div>

              <button
                onClick={() => setIsWallFullWidth(!isWallFullWidth)}
                className={`p-2 rounded-xl text-xs font-semibold border transition-all ${
                  isWallFullWidth 
                    ? 'bg-blue-50 text-blue-700 border-blue-200' 
                    : 'bg-white text-slate-600 hover:bg-slate-100 border-slate-200'
                }`}
                title={isWallFullWidth ? 'Restore standard sidebar layout' : 'Expand video wall to full width'}
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Proxy/VPN Guard Warning Banner if any player lacks a proxy */}
          {players.some(p => p.proxyBlocked) && (
            <div className="mx-5 mt-4 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center space-x-2 text-amber-900">
                <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  <strong>Proxy/VPN Guard Active:</strong> {players.filter(p => p.proxyBlocked).length} player slot(s) were paused because no active proxy/VPN is attached.
                </span>
              </div>
              <button
                onClick={() => onNavigateTab('proxies')}
                className="bg-amber-600 hover:bg-amber-700 text-white font-bold px-3 py-1.5 rounded-lg text-xs transition-colors"
              >
                Attach Proxies →
              </button>
            </div>
          )}

          {/* VIEW MODE 1: VISIBLE LIVE VIDEO PLAYERS WALL (NO HIDING!) */}
          {viewMode === 'live_monitors' ? (
            <div className="p-5">
              {players.length === 0 ? (
                <div className="py-12 text-center text-slate-400 text-xs">
                  No player slots configured. Add player slots in Player Manager or connect a channel.
                </div>
              ) : (
                <div className={`grid grid-cols-1 ${isWallFullWidth ? 'md:grid-cols-2 xl:grid-cols-3' : 'md:grid-cols-2'} gap-4`}>
                  {players.map((player, idx) => {
                    const cleanVid = getCleanYoutubeId(player.assignedVideoId);
                    const isPlaying = player.status === 'Playing';
                    const targetQualityBadge = formatYtQualityBadge(mapPreferredQualityToYt(settings.preferredQuality));

                    return (
                      <div 
                        key={player.id} 
                        className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-md flex flex-col justify-between"
                      >
                        {/* Player Header bar */}
                        <div className="px-3.5 py-2.5 bg-slate-950 flex items-center justify-between text-xs border-b border-slate-800/80 gap-2">
                          <div className="flex items-center space-x-2 min-w-0">
                            <span className="font-extrabold text-cyan-400 shrink-0">{player.name}</span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center space-x-1 shrink-0 ${
                              isPlaying 
                                ? 'bg-emerald-950 text-emerald-300 border border-emerald-800' 
                                : player.status === 'Error'
                                ? 'bg-red-950 text-red-300 border border-red-800'
                                : player.status === 'Waiting'
                                ? 'bg-blue-950 text-blue-300 border border-blue-800'
                                : 'bg-rose-950 text-rose-300 border border-rose-800'
                            }`}>
                              {isPlaying && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />}
                              <span>{player.proxyBlocked ? 'No Proxy/VPN' : player.status}</span>
                            </span>
                            <span className="text-[10px] font-mono bg-slate-800 text-slate-300 px-1.5 py-0.5 rounded shrink-0">
                              {player.actualQuality || targetQualityBadge}
                            </span>
                          </div>

                          {player.assignedProxy ? (
                            <span className={`text-[10px] font-mono px-2 py-0.5 rounded border truncate max-w-[165px] ${
                              player.assignedProxy.status === 'offline'
                                ? 'bg-rose-950/80 text-rose-300 border-rose-800/40'
                                : 'bg-cyan-950/80 text-cyan-300 border-cyan-800/40'
                            }`}>
                              [{player.assignedProxy.type || 'HTTP'}] {player.assignedProxy.host}:{player.assignedProxy.port}
                            </span>
                          ) : (
                            <span className="text-[10px] text-amber-400 font-semibold">No Proxy/VPN</span>
                          )}
                        </div>

                        {/* VISIBLE VIDEO PLAYER SCREEN (No hiding & no reset on pause!) */}
                        <div className="relative w-full aspect-video bg-black">
                          <YouTubeSlotFrame
                            key={`${player.id}-${cleanVid}`}
                            id={`yt-iframe-${player.id}`}
                            player={player}
                            cleanVideoId={cleanVid}
                            masterVolume={settings.masterVolume}
                            masterMuted={settings.masterMuted}
                            preferredQuality={settings.preferredQuality}
                            slotIndex={idx}
                          />
                        </div>

                        {/* Player Information & Controls */}
                        <div className="p-3 bg-slate-950/90 text-white space-y-2 border-t border-slate-800/80">
                          <div className="flex items-center justify-between text-xs gap-2">
                            <span className="font-bold text-slate-200 truncate flex-1" title={player.assignedVideoTitle || 'No video assigned'}>
                              {player.assignedVideoTitle || 'No video assigned'}
                            </span>
                            <span className="text-slate-400 text-[11px] font-mono shrink-0 tabular-nums">
                              {Math.floor(Math.floor(player.currentSeconds) / 3600).toString().padStart(2, '0')}:
                              {Math.floor((Math.floor(player.currentSeconds) % 3600) / 60).toString().padStart(2, '0')}:
                              {(Math.floor(player.currentSeconds) % 60).toString().padStart(2, '0')}
                              {player.durationSeconds > 0 && (
                                <span className="text-slate-500">
                                  {' '}/ {player.durationSeconds >= 3600 ? `${Math.floor(player.durationSeconds / 3600)}:` : ''}
                                  {Math.floor((player.durationSeconds % 3600) / 60).toString().padStart(2, '0')}:
                                  {(player.durationSeconds % 60).toString().padStart(2, '0')}
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums gap-2">
                            <span className="truncate">
                              {player.stopReason
                                ? player.stopReason
                                : isPlaying && settings.playbackMode === 'Built-in Dashboard Player' && player.ytPlayerState !== 1
                                ? 'Buffering / waiting for YouTube playback...'
                                : `Recorded: ${formatWatchTime(player.totalWatchSeconds ?? 0)}`}
                            </span>
                            {isPlaying && player.ytPlayerState === 1 && (
                              <span className="text-emerald-400 font-semibold shrink-0">Live verified</span>
                            )}
                          </div>

                          {/* Progress bar */}
                          <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
                            <div 
                              className={`h-full rounded-full transition-all duration-500 ${isPlaying ? 'bg-cyan-400' : 'bg-slate-500'}`}
                              style={{ width: `${player.progressPercent}%` }}
                            />
                          </div>

                          {/* Per-Monitor Audio Slider & Speed Strip */}
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10px] bg-slate-900/90 px-2.5 py-1.5 rounded-xl border border-slate-800">
                            <div className="flex items-center space-x-1.5 flex-1 min-w-[120px]">
                              <button
                                onClick={() => onPlayerMuteToggle?.(player.id)}
                                className={`p-1 rounded ${
                                  (player.isMuted ?? settings.masterMuted)
                                    ? 'text-rose-400 bg-rose-950/60'
                                    : 'text-cyan-400 hover:bg-slate-800'
                                }`}
                                title={(player.isMuted ?? settings.masterMuted) ? 'Unmute slot' : 'Mute slot'}
                              >
                                {(player.isMuted ?? settings.masterMuted) ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                              </button>
                              <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={player.volume ?? settings.masterVolume}
                                onChange={(e) => onPlayerVolumeChange?.(player.id, Number(e.target.value))}
                                aria-label={`${player.name} Volume`}
                                className="w-full accent-cyan-400 cursor-pointer h-1 bg-slate-700 rounded-lg"
                              />
                              <span className="font-mono text-cyan-300 font-bold min-w-[28px] text-right">
                                {(player.isMuted ?? settings.masterMuted) ? 'Mute' : `${player.volume ?? settings.masterVolume}%`}
                              </span>
                            </div>

                            <div className="flex items-center space-x-1">
                              {[1, 1.5, 2].map(rate => (
                                <button
                                  key={rate}
                                  onClick={() => onSetPlayerSpeed?.(player.id, rate)}
                                  className={`px-1.5 py-0.5 rounded font-bold transition-colors ${
                                    (player.playbackRate ?? 1) === rate
                                      ? 'bg-purple-600 text-white'
                                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                                  }`}
                                  title={`Set ${player.name} playback speed to ${rate}x`}
                                >
                                  {rate}x
                                </button>
                              ))}
                              {onRandomizePlayerSpeed && (
                                <button
                                  onClick={() => onRandomizePlayerSpeed(player.id)}
                                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-purple-600/60 text-purple-300 font-bold flex items-center space-x-0.5"
                                  title="Pick random fast-forward speed (1x - 2x)"
                                >
                                  <Shuffle className="w-2.5 h-2.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Controls */}
                          <div className="flex items-center justify-between pt-1 text-[11px] gap-2">
                            <div className="flex items-center space-x-1.5 truncate max-w-[160px]">
                              <span className="text-cyan-400 font-extrabold bg-cyan-950/80 px-1.5 py-0.5 rounded border border-cyan-800/60 text-[10px] shrink-0">
                                Round {(player.roundsCompleted || 0) + 1}/{settings.maxRotationRounds || '∞'}
                              </span>
                              <span className="text-slate-400 truncate text-[10px]">{player.channelName}</span>
                            </div>

                            <div className="flex items-center space-x-1.5 shrink-0">
                              {onRotatePlayer && (
                                <button
                                  onClick={() => {
                                    onRotatePlayer(player.id);
                                    flashPlayerNext(player.id);
                                  }}
                                  className={`px-2 py-1 rounded-lg font-bold flex items-center space-x-1 text-[11px] transition-all border ${
                                    recentPlayerAction[player.id] === 'next'
                                      ? 'bg-emerald-600 text-white border-emerald-400'
                                      : 'bg-slate-800 hover:bg-purple-600/40 text-slate-200 border-slate-700'
                                  }`}
                                  title="Advance this player to the next video now"
                                >
                                  {recentPlayerAction[player.id] === 'next' ? (
                                    <span className="w-2 h-2 rounded-full bg-emerald-300 animate-ping" />
                                  ) : (
                                    <FastForward className="w-3 h-3 text-purple-300" />
                                  )}
                                  <span>{recentPlayerAction[player.id] === 'next' ? 'Rotated' : 'Next'}</span>
                                </button>
                              )}

                              <button
                                onClick={() => onTogglePlayerStatus(player.id)}
                                className={`px-2.5 py-1 rounded-lg font-bold flex items-center space-x-1.5 text-xs transition-all border ${
                                  isPlaying 
                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-400 shadow-sm' 
                                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                                }`}
                              >
                                {isPlaying ? (
                                  <>
                                    <span className="relative flex h-2 w-2">
                                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                                    </span>
                                    <span>Playing • Stop</span>
                                  </>
                                ) : (
                                  <>
                                    <Play className="w-3 h-3 fill-emerald-400 text-emerald-400" />
                                    <span>Start</span>
                                  </>
                                )}
                              </button>

                              <button
                                onClick={() => setActiveModalPlayer(player)}
                                className="p-1 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white"
                                title="Enlarge video player"
                              >
                                <Maximize2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* VIEW MODE 2: COMPACT TELEMETRY TABLE */
            <div className="divide-y divide-slate-100 overflow-x-auto">
              {players.length === 0 ? (
                <div className="px-6 py-12 text-center text-slate-400 text-xs">
                  No player slots configured. Add player slots in the Player Manager.
                </div>
              ) : (
                players.map((player) => {
                  const statusColors = {
                    Playing: 'bg-emerald-100 text-emerald-800 border-emerald-300',
                    Paused: 'bg-amber-100 text-amber-800 border-amber-300',
                    Buffering: 'bg-blue-100 text-blue-800 border-blue-300',
                    Waiting: 'bg-blue-50 text-blue-700 border-blue-200',
                    Ended: 'bg-slate-100 text-slate-700 border-slate-300',
                    Stopped: 'bg-rose-100 text-rose-800 border-rose-300',
                    Error: 'bg-red-100 text-red-800 border-red-300'
                  }[player.status] || 'bg-slate-100 text-slate-700 border-slate-300';

                  return (
                    <div key={player.id} className="px-6 py-4 flex items-center justify-between hover:bg-slate-50/80 transition-colors gap-4">
                      <div className="min-w-[180px]">
                        <div className="flex items-center space-x-2">
                          <span className="font-bold text-slate-900">{player.name}</span>
                          <button 
                            onClick={() => onTogglePlayerStatus(player.id)}
                            className="text-xs text-blue-600 hover:text-blue-800 font-medium underline"
                            title="Click to toggle player status"
                          >
                            [toggle]
                          </button>
                          <button
                            onClick={() => setActiveModalPlayer(player)}
                            className="text-xs text-slate-400 hover:text-slate-600 ml-1"
                            title="Watch Video"
                          >
                            <Eye className="w-3.5 h-3.5 inline" />
                          </button>
                        </div>
                        <p className="text-xs text-slate-500 truncate max-w-[220px] mt-0.5">
                          {player.assignedVideoTitle || 'No video assigned'} – {player.channelName}
                        </p>
                      </div>

                      <div className="flex items-center space-x-2">
                        <span className={`text-xs font-semibold px-3 py-1 rounded-full border ${statusColors} inline-block`}>
                          {player.status}
                        </span>
                        <span className="text-[11px] font-bold bg-blue-50 text-blue-700 border border-blue-200 px-2.5 py-0.5 rounded-full whitespace-nowrap">
                          Round {(player.roundsCompleted || 0) + 1}/{settings.maxRotationRounds || '∞'}
                        </span>
                        {onRotatePlayer && (
                          <button
                            onClick={() => onRotatePlayer(player.id)}
                            className="bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 px-2 py-1 rounded-lg font-bold flex items-center space-x-1 text-[11px] transition-colors"
                            title="Advance this player to the next video now"
                          >
                            <FastForward className="w-3 h-3" />
                            <span>Next</span>
                          </button>
                        )}
                      </div>

                      <div className="font-mono text-xs font-semibold text-slate-700">
                        {Math.floor(Math.floor(player.currentSeconds) / 3600).toString().padStart(2, '0')}:
                        {Math.floor((Math.floor(player.currentSeconds) % 3600) / 60).toString().padStart(2, '0')}:
                        {(Math.floor(player.currentSeconds) % 60).toString().padStart(2, '0')}
                        <span className="ml-1.5 text-[10px] font-bold text-purple-600">{player.playbackRate ?? 1}x</span>
                      </div>

                      <div className="hidden sm:flex items-center space-x-3 w-36">
                        <div className="flex-1 bg-slate-200 h-2 rounded-full overflow-hidden">
                          <div 
                            className={`h-full rounded-full ${player.status === 'Playing' ? 'bg-emerald-500' : 'bg-slate-400'}`}
                            style={{ width: `${player.progressPercent}%` }}
                          />
                        </div>
                        <span className="text-xs font-semibold text-slate-600 w-8 text-right">
                          {player.progressPercent}%
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Right Control & Telemetry Rail (Stacks cleanly beside Live Monitors, or 3-col row when wall is expanded) */}
        <div className={isWallFullWidth ? 'lg:col-span-12 grid grid-cols-1 md:grid-cols-3 gap-6 items-start' : 'lg:col-span-4 space-y-5'}>
          {/* Quick Settings */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-5">
            <div>
              <div className="flex items-center space-x-2 pb-3 border-b border-slate-100 mb-4">
                <SlidersHorizontal className="w-4 h-4 text-slate-600" />
                <h3 className="font-bold text-slate-900 text-sm">Quick Settings</h3>
              </div>

              <div className="space-y-3 text-sm">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Playback Mode</label>
                  <div className="relative">
                    <select
                      value={settings.playbackMode}
                      onChange={(e) => handleSettingChange('playbackMode', e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="Built-in Dashboard Player">Built-in Dashboard Player</option>
                      <option value="Chrome Tabs">Chrome Tabs</option>
                      <option value="Separate Chrome Windows">Separate Chrome Windows</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Players</label>
                    <div className="relative">
                      <select
                        value={settings.playerCount}
                        onChange={(e) => handleSettingChange('playerCount', Number(e.target.value))}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        <option value={1}>1 Player</option>
                        <option value={3}>3 Players</option>
                        <option value={5}>5 Players</option>
                        <option value={8}>8 Players</option>
                        <option value={10}>10 Players</option>
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Video Order</label>
                    <div className="relative">
                      <select
                        value={settings.videoOrder}
                        onChange={(e) => handleSettingChange('videoOrder', e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        <option value="Random">Random</option>
                        <option value="Chronological">Chronological</option>
                        <option value="Custom">Custom</option>
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Assignment</label>
                    <div className="relative">
                      <select
                        value={settings.videoAssignment}
                        onChange={(e) => handleSettingChange('videoAssignment', e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        <option value="Sequential">Sequential</option>
                        <option value="Simultaneous">Simultaneous</option>
                        <option value="Round-Robin">Round-Robin</option>
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Quality</label>
                    <div className="relative">
                      <select
                        value={settings.preferredQuality}
                        onChange={(e) => handleSettingChange('preferredQuality', e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        <option value="144p (Lowest)">144p (Lowest)</option>
                        <option value="360p">360p</option>
                        <option value="720p">720p</option>
                        <option value="Auto">Auto</option>
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1.5">
                  <span className="text-xs font-semibold text-slate-600">Headless Mode</span>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input 
                      type="checkbox" 
                      checked={settings.headlessMode} 
                      onChange={(e) => handleSettingChange('headlessMode', e.target.checked)}
                      className="sr-only peer" 
                    />
                    <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"></div>
                  </label>
                </div>

                <div className="flex items-center justify-between pt-0.5">
                  <span className="text-xs font-semibold text-slate-600">Endless Loop Mode</span>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input 
                      type="checkbox" 
                      checked={settings.maxRotationRounds === 0} 
                      onChange={(e) => onUpdateSettings({ maxRotationRounds: e.target.checked ? 0 : 50 })}
                      className="sr-only peer" 
                    />
                    <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-cyan-600"></div>
                  </label>
                </div>

                <div className="flex items-center justify-between pt-0.5">
                  <div>
                    <span className="text-xs font-semibold text-slate-600 block">Require Proxy / VPN</span>
                    <span className="text-[10px] text-slate-400">Blocks play when no proxy/VPN attached</span>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input 
                      type="checkbox" 
                      checked={settings.requireProxyToPlay !== false} 
                      onChange={(e) => onUpdateSettings({ requireProxyToPlay: e.target.checked })}
                      className="sr-only peer" 
                    />
                    <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
                  </label>
                </div>
              </div>
            </div>

            <div className="mt-4 pt-3.5 border-t border-slate-100">
              <button
                onClick={somePlaying ? onPauseAll : onStartPlayback}
                className={`w-full font-bold py-2.5 px-4 rounded-xl flex items-center justify-center space-x-2 transition-all text-xs border ${
                  somePlaying
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500 ring-2 ring-emerald-400/50 shadow-sm'
                    : 'bg-white hover:bg-emerald-50 text-emerald-700 border-emerald-400'
                }`}
              >
                {somePlaying ? (
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-300" />
                  </span>
                ) : (
                  <Play className="w-3.5 h-3.5 fill-emerald-600 text-emerald-600" />
                )}
                <span>{somePlaying ? 'Playback Running • Stop Playback' : 'Start Playback'}</span>
              </button>
            </div>
          </div>

          {/* Proxy & Slot Fleet */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3 pb-2.5 border-b border-slate-100">
                <div className="flex items-center space-x-2">
                  <Globe className="w-4 h-4 text-cyan-600" />
                  <h3 className="font-bold text-slate-900 text-sm">Proxy & Slot Fleet</h3>
                </div>
                <button
                  onClick={() => onNavigateTab('proxies')}
                  className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center space-x-1"
                >
                  <span>Manage</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>

              <div className="space-y-2 text-xs">
                {players.slice(0, 6).map((p) => (
                  <div key={p.id} className="flex items-center justify-between py-1 border-b border-slate-50 last:border-b-0 gap-2">
                    <div className="flex items-center space-x-2 truncate">
                      <span className="font-bold text-slate-800 shrink-0">{p.name}</span>
                      <span className="text-slate-400 truncate">
                        {p.assignedProxy ? `[${p.assignedProxy.type || 'HTTP'}] ${p.assignedProxy.host}` : 'Direct'}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] font-semibold text-slate-600 tabular-nums shrink-0">
                      R{(p.roundsCompleted || 0) + 1} · {p.playbackRate ?? 1}x
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-3.5 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
              <span className="tabular-nums">{proxies.filter(pr => pr.assignedPlayerName).length}/{proxies.length} proxies assigned</span>
              <button
                onClick={() => onNavigateTab('players')}
                className="font-semibold text-slate-700 hover:text-blue-600"
              >
                Player Manager →
              </button>
            </div>
          </div>

          {/* Recent Events */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3 pb-2.5 border-b border-slate-100">
                <div className="flex items-center space-x-2">
                  <Clock className="w-4 h-4 text-slate-600" />
                  <h3 className="font-bold text-slate-900 text-sm">Recent Events</h3>
                </div>
                <button 
                  onClick={() => onNavigateTab('history')}
                  className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center space-x-1"
                >
                  <span>Full History</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>

              <div className="space-y-2.5">
                {events.length === 0 ? (
                  <div className="py-6 text-center text-slate-400 text-xs">
                    No playback or rotation events logged yet.
                  </div>
                ) : (
                  events.slice(0, 5).map((ev) => {
                    const dotColor = {
                      start: 'bg-emerald-500',
                      completed: 'bg-emerald-500',
                      stopped: 'bg-rose-500',
                      error: 'bg-red-500',
                      buffering: 'bg-amber-500',
                      waiting: 'bg-blue-500',
                      assigned: 'bg-purple-500',
                      skipped: 'bg-amber-500',
                      retry: 'bg-blue-500'
                    }[ev.type] || 'bg-slate-400';

                    return (
                      <div key={ev.id} className="flex items-start justify-between text-xs gap-2.5 py-0.5 border-b border-slate-50 last:border-b-0">
                        <div className="flex items-start space-x-2 min-w-0">
                          <span className={`w-1.5 h-1.5 rounded-full ${dotColor} mt-1.5 shrink-0`} />
                          <span className="text-slate-700 font-medium leading-snug line-clamp-2">{ev.message}</span>
                        </div>
                        <span className="text-slate-400 text-[11px] font-mono shrink-0 tabular-nums">{ev.timeString}</span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="mt-3.5 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
              <span className="tabular-nums">{events.length} events logged</span>
              <button
                onClick={() => onNavigateTab('reports')}
                className="font-semibold text-slate-700 hover:text-blue-600"
              >
                Open Reports →
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Built-in Enlarged Player Modal */}
      {activeModalPlayer && (
        <BuiltInPlayerModal 
          player={activeModalPlayer} 
          preferredQuality={settings.preferredQuality}
          onUpdateQuality={(q) => handleSettingChange('preferredQuality', q)}
          onClose={() => setActiveModalPlayer(null)} 
        />
      )}
    </div>
  );
};
