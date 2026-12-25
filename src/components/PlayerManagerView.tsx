import React, { useState } from 'react';
import { 
  MonitorPlay, 
  ExternalLink, 
  ShieldCheck, 
  AlertCircle, 
  Play, 
  Square, 
  Plus, 
  Trash2, 
  Edit2, 
  Check, 
  Download, 
  Info, 
  Globe, 
  Upload,
  ArrowRight,
  Maximize2,
  Volume2,
  VolumeX,
  Zap,
  Grid,
  Eye,
  EyeOff,
  FastForward,
  RotateCw,
  Bot,
  Shuffle
} from 'lucide-react';
import { Player, VideoItem, AppSettings, PlaybackMode, ProxyItem, ProxyType } from '../types';
import { BuiltInPlayerModal } from './BuiltInPlayerModal';
import { YouTubeSlotFrame } from './YouTubeSlotFrame';
import { nextUid } from '../utils/uid';

interface PlayerManagerViewProps {
  players: Player[];
  videos: VideoItem[];
  settings: AppSettings;
  proxies: ProxyItem[];
  onUpdatePlayers: (players: Player[]) => void;
  onTogglePlayerStatus: (id: string) => void;
  onNavigateTab: (tab: string) => void;
  onPlayAll?: () => void;
  onPauseAll?: () => void;
  onRotatePlayer?: (playerId: string) => void;
  onRotateAll?: () => void;
  onResetRounds?: () => void;
  onUpdateSettings?: (newSettings: Partial<AppSettings>) => void;
  onMasterVolumeChange?: (volume: number) => void;
  onMasterMuteToggle?: () => void;
  onPlayerVolumeChange?: (playerId: string, volume: number) => void;
  onPlayerMuteToggle?: (playerId: string) => void;
  onSetPlayerSpeed?: (playerId: string, rate: number) => void;
  onRandomizePlayerSpeed?: (playerId: string) => void;
  onSetAllSpeed?: (rate: number) => void;
  onRandomizeAllSpeeds?: () => void;
}

export const PlayerManagerView: React.FC<PlayerManagerViewProps> = ({
  players,
  videos,
  settings,
  proxies,
  onUpdatePlayers,
  onTogglePlayerStatus,
  onNavigateTab,
  onPlayAll,
  onPauseAll,
  onRotatePlayer,
  onRotateAll,
  onResetRounds,
  onUpdateSettings,
  onMasterVolumeChange,
  onMasterMuteToggle,
  onPlayerVolumeChange,
  onPlayerMuteToggle,
  onSetPlayerSpeed,
  onRandomizePlayerSpeed,
  onSetAllSpeed,
  onRandomizeAllSpeeds
}) => {
  const [extensionStatus, setExtensionStatus] = useState<boolean>(settings.extensionConnected);
  React.useEffect(() => {
    setExtensionStatus(settings.extensionConnected);
  }, [settings.extensionConnected]);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [activeBuiltInPlayer, setActiveBuiltInPlayer] = useState<Player | null>(null);
  const [showExtensionGuide, setShowExtensionGuide] = useState(false);
  const [showMultiGrid, setShowMultiGrid] = useState<boolean>(false);
  const [showInlineScreens, setShowInlineScreens] = useState<boolean>(true);
  const [recentAction, setRecentAction] = useState<'rotate' | 'reset' | 'random_ff' | 'fill' | null>(null);
  const [recentPlayerAction, setRecentPlayerAction] = useState<Record<string, 'next' | null>>({});

  const flashAction = (action: 'rotate' | 'reset' | 'random_ff' | 'fill') => {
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

  const somePlaying = players.some(p => p.status === 'Playing');
  const anyStoppedOrPaused = !somePlaying && players.some(p => p.status === 'Stopped' || p.status === 'Paused');
  const uniqueSpeeds = new Set(players.map(p => p.playbackRate ?? 1));
  const activeUniformSpeed = uniqueSpeeds.size === 1 && players.length > 0 ? (players[0].playbackRate ?? 1) : null;
  const isMixedRandomSpeed = uniqueSpeeds.size > 1;

  const triggerAction = (actionName: string) => {
    setActionMessage(`${actionName} executed successfully.`);
    setTimeout(() => setActionMessage(null), 3500);
  };

  const getPlayerLabel = (index: number): string => {
    if (index < 26) return `Player ${String.fromCharCode(65 + index)}`;
    const first = String.fromCharCode(65 + Math.floor(index / 26) - 1);
    const second = String.fromCharCode(65 + (index % 26));
    return `Player ${first}${second}`;
  };

  const handleAddPlayer = () => {
    if (players.length >= 100) {
      alert('Maximum management limit of 100 players reached.');
      return;
    }
    const nextIndex = players.length;
    const name = getPlayerLabel(nextIndex);

    // Pick the next video sequentially instead of repeating video 0
    const assignedVid = videos.length > 0 ? videos[nextIndex % videos.length] : null;
    const assignedProxy = proxies.length > 0 ? proxies[nextIndex % proxies.length] : null;

    const newPlayer: Player = {
      id: nextUid(`p_${nextIndex}`),
      name,
      assignedVideoId: assignedVid ? assignedVid.id : null,
      assignedVideoTitle: assignedVid ? assignedVid.title : 'No video assigned',
      channelName: assignedVid ? assignedVid.channelName : 'Not Connected',
      status: 'Waiting',
      durationSeconds: assignedVid?.durationSeconds || 0,
      currentSeconds: 0,
      progressPercent: 0,
      playbackMode: 'Built-in Dashboard Player',
      queueIndex: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      roundsCompleted: 0,
      totalWatchSeconds: 0,
      volume: settings.masterVolume,
      isMuted: settings.masterMuted,
      playbackRate: 1,
      assignedProxy
    };
    onUpdatePlayers([...players, newPlayer]);
    triggerAction(`Added ${name} assigned to "${assignedVid?.title || 'next video'}" in Built-in Player mode.`);
  };

  const handleAutoAssignAllVideos = () => {
    const eligibleVideos = videos.filter(v => v.included && v.availability === 'Available');
    if (eligibleVideos.length === 0) {
      alert('No eligible videos found in Channel Library. Please connect a YouTube channel first.');
      return;
    }

    const count = eligibleVideos.length;
    const newPlayers: Player[] = [];

    for (let i = 0; i < count; i++) {
      const vid = eligibleVideos[i];
      const name = getPlayerLabel(i);
      const proxy = proxies.length > 0 ? proxies[i % proxies.length] : null;

      newPlayers.push({
        id: nextUid(`p_${i}`),
        name,
        assignedVideoId: vid.id,
        assignedVideoTitle: vid.title,
        channelName: vid.channelName,
        status: 'Waiting',
        durationSeconds: vid.durationSeconds || 0,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        roundsCompleted: 0,
        totalWatchSeconds: 0,
        volume: settings.masterVolume,
        isMuted: settings.masterMuted,
        playbackRate: 1,
        assignedProxy: proxy
      });
    }

    onUpdatePlayers(newPlayers);
    triggerAction(`Auto-assigned all ${count} channel videos across ${count} dedicated player slots (watch timers reset to 0)!`);
  };

  const handleRemovePlayer = (id: string) => {
    if (players.length <= 1) {
      triggerAction('You must maintain at least one active player slot.');
      return;
    }
    onUpdatePlayers(players.filter(p => p.id !== id));
  };

  const handleUpdatePlayerField = (id: string, field: keyof Player, value: any) => {
    onUpdatePlayers(players.map(p => {
      if (p.id !== id) return p;
      if (field === 'assignedVideoId') {
        const selectedVideo = videos.find(v => v.id === value || v.videoId === value);
        return {
          ...p,
          assignedVideoId: value,
          assignedVideoTitle: selectedVideo ? selectedVideo.title : p.assignedVideoTitle,
          channelName: selectedVideo ? selectedVideo.channelName : p.channelName,
          durationSeconds: selectedVideo?.durationSeconds || 0,
          currentSeconds: 0,
          currentSessionWatchSeconds: 0,
          totalWatchSeconds: 0,
          totalContentSeconds: 0,
          completedCount: 0,
          roundsCompleted: 0,
          sessionStartTime: undefined,
          progressPercent: 0,
          ytSyncVerified: false,
          ytPlayerState: -1,
          stopReason: undefined
        };
      }
      if (field === 'assignedProxy') {
        const chosenProxy = value as ProxyItem | null;
        const missingOrOffline = !chosenProxy || chosenProxy.status === 'offline';
        if (missingOrOffline && settings.requireProxyToPlay !== false && p.status === 'Playing') {
          return {
            ...p,
            assignedProxy: chosenProxy,
            status: 'Stopped',
            ytPlayerState: 2,
            proxyBlocked: true,
            stopReason: !chosenProxy ? 'No proxy/VPN attached' : 'Attached proxy is offline'
          };
        }
        return {
          ...p,
          assignedProxy: chosenProxy,
          proxyBlocked: false,
          stopReason: undefined
        };
      }
      return { ...p, [field]: value };
    }));
  };

  const handleOpenTabsInChrome = () => {
    const urls = players
      .map(p => {
        const v = videos.find(vid => vid.id === p.assignedVideoId || vid.videoId === p.assignedVideoId);
        const rawId = v ? v.videoId : (p.assignedVideoId || '').replace(/^v_/, '');
        return rawId ? `https://www.youtube.com/watch?v=${rawId}` : null;
      })
      .filter(Boolean) as string[];

    if (urls.length === 0) {
      triggerAction('No videos assigned yet. Load a channel or video in Channel Library first.');
      return;
    }

    window.postMessage({ source: 'vantage-webapp', action: 'openTabs', urls, proxies: players.map(p => p.assignedProxy) }, '*');
    triggerAction(
      extensionStatus
        ? `Sent ${urls.length} YouTube tab(s) to Chrome Extension.`
        : `Sent openTabs request (${urls.length} videos). Make sure Extension v1.1.0 is reloaded at chrome://extensions.`
    );
  };

  const handleOpenWindowsInChrome = () => {
    const urls = players
      .map(p => {
        const v = videos.find(vid => vid.id === p.assignedVideoId || vid.videoId === p.assignedVideoId);
        const rawId = v ? v.videoId : (p.assignedVideoId || '').replace(/^v_/, '');
        return rawId ? `https://www.youtube.com/watch?v=${rawId}` : null;
      })
      .filter(Boolean) as string[];

    if (urls.length === 0) {
      triggerAction('No videos assigned yet. Load a channel or video in Channel Library first.');
      return;
    }

    window.postMessage({ source: 'vantage-webapp', action: 'openWindows', urls, proxies: players.map(p => p.assignedProxy) }, '*');
    triggerAction(
      extensionStatus
        ? `Sent ${urls.length} Chrome window(s) to Chrome Extension.`
        : `Sent openWindows request (${urls.length} videos). Make sure Extension v1.1.0 is reloaded at chrome://extensions.`
    );
  };

  // Helper to extract clean youtube ID
  const getCleanYoutubeId = (assignedVideoId: string | null) => {
    if (!assignedVideoId) return '';
    const v = videos.find(item => item.id === assignedVideoId || item.videoId === assignedVideoId);
    if (v && v.videoId) return v.videoId;
    return assignedVideoId.replace(/^v_/, '');
  };

  const eligibleVideoCount = videos.filter(v => v.included && v.availability === 'Available').length;

  return (
    <div className="space-y-6">
      {/* 1. Header Banner & Quick Navigation */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <MonitorPlay className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-900">Player Manager & Multi-Location Playback</h3>
            <p className="text-xs text-slate-500">Configure player slots, assign dedicated proxies for location-based playback, and manage Built-in or Chrome players.</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {eligibleVideoCount > 0 && (
            <button
              onClick={handleAutoAssignAllVideos}
              className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all"
              title="Automatically create slots for all channel videos and assign them in Built-in mode"
            >
              <Zap className="w-3.5 h-3.5 fill-white" />
              <span>Auto-Assign All Videos ({eligibleVideoCount})</span>
            </button>
          )}

          <button
            onClick={() => setShowMultiGrid(!showMultiGrid)}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all ${
              showMultiGrid 
                ? 'bg-blue-700 text-white' 
                : 'bg-blue-600 hover:bg-blue-700 text-white'
            }`}
          >
            {showMultiGrid ? <EyeOff className="w-3.5 h-3.5" /> : <Grid className="w-3.5 h-3.5" />}
            <span>{showMultiGrid ? 'Hide Multi-Screen Grid' : 'Live Built-in Player Grid'}</span>
          </button>

          <button
            onClick={() => onNavigateTab('proxies')}
            className="bg-slate-100 hover:bg-slate-200 text-slate-800 px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 border border-slate-200 transition-all"
          >
            <Globe className="w-3.5 h-3.5 text-cyan-600" />
            <span>Proxies ({proxies.length})</span>
            <ArrowRight className="w-3 h-3 ml-0.5" />
          </button>

          <button
            onClick={() => setShowExtensionGuide(!showExtensionGuide)}
            className="bg-slate-50 hover:bg-slate-100 text-slate-600 px-3 py-2.5 rounded-xl text-xs font-semibold border border-slate-200 flex items-center space-x-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Extension</span>
          </button>
        </div>
      </div>

      {showExtensionGuide && (
        <div className="bg-blue-50 border border-blue-200 rounded-2xl p-6 text-xs text-blue-900 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-bold text-sm flex items-center space-x-2">
              <Info className="w-4 h-4 text-blue-600" />
              <span>Google Chrome Extension (Manifest V3) Setup &amp; Download</span>
            </h4>
            <div className="flex items-center space-x-3">
              <a
                href="/api/extension/download"
                download="vantage-play-extension.zip"
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-3.5 py-1.5 rounded-xl inline-flex items-center space-x-1.5 shadow-xs transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Extension (.zip)</span>
              </a>
              <button onClick={() => setShowExtensionGuide(false)} className="text-blue-700 font-bold hover:underline">Close</button>
            </div>
          </div>
          <ol className="list-decimal list-inside space-y-1.5 text-blue-800 font-medium">
            <li>Click <strong>Download Extension (.zip)</strong> above and unzip the downloaded <code className="bg-blue-100 px-1.5 py-0.5 rounded font-mono">vantage-play-extension</code> folder.</li>
            <li>Open Google Chrome and navigate to <code className="bg-blue-100 px-1.5 py-0.5 rounded font-mono">chrome://extensions</code>.</li>
            <li>Enable <strong>Developer mode</strong> in the top-right corner.</li>
            <li>Click <strong>Load unpacked</strong> and select the extracted <code className="bg-blue-100 px-1.5 py-0.5 rounded font-mono">vantage-play-extension</code> folder.</li>
          </ol>
          <p className="text-[11px] text-blue-700/90">
            Note: To run live viewers across separate real proxy IPs from Proxy Manager, use the <strong>Download Launcher</strong> button inside the <strong>Live Stream</strong> tab.
          </p>
        </div>
      )}

      {actionMessage && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs font-medium">
          {actionMessage}
        </div>
      )}

      {/* LIVE MULTI-SCREEN BUILT-IN PLAYER GRID */}
      {showMultiGrid && (
        <div className="bg-[#0b172a] border border-slate-800 rounded-2xl p-6 text-white space-y-4 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800">
            <div className="flex items-center space-x-3">
              <div className="w-8 h-8 rounded-lg bg-blue-600/30 flex items-center justify-center text-cyan-400">
                <Grid className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-bold text-sm text-white">Live Built-in Player Multi-Screen Grid</h4>
                <p className="text-[11px] text-slate-400">Simultaneously viewing active player slots with embedded YouTube players</p>
              </div>
            </div>

            <div className="flex items-center space-x-2">
              <button
                onClick={onMasterMuteToggle}
                className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 border border-slate-700"
              >
                {settings.masterMuted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5 text-emerald-400" />}
                <span>{settings.masterMuted ? 'Unmute All' : `Master Volume: ${settings.masterVolume}%`}</span>
              </button>
              <button
                onClick={() => setShowMultiGrid(false)}
                className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-1.5 rounded-xl text-xs font-semibold border border-slate-700"
              >
                Close Multi-Screen
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {players.map((p, idx) => {
              const cleanVid = getCleanYoutubeId(p.assignedVideoId);
              return (
                <div key={p.id} className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden flex flex-col">
                  {/* Player header */}
                  <div className="px-3 py-2 bg-slate-950 flex items-center justify-between text-xs">
                    <div className="flex items-center space-x-2 truncate">
                      <span className="font-bold text-cyan-400">{p.name}</span>
                      <span className="text-[11px] text-slate-400 truncate max-w-[150px]">{p.assignedVideoTitle || 'No video'}</span>
                    </div>
                    {p.assignedProxy && (
                      <span className="text-[10px] text-cyan-300 font-mono bg-cyan-950/80 px-2 py-0.5 rounded border border-cyan-800/40">
                        [{p.assignedProxy.type || 'HTTP'}] {p.assignedProxy.host}:{p.assignedProxy.port}
                      </span>
                    )}
                  </div>

                  {/* YouTube IFrame Embed */}
                  <div className="relative w-full aspect-video bg-black">
                    <YouTubeSlotFrame
                      key={`${p.id}-${cleanVid}`}
                      id={`yt-iframe-grid-${p.id}`}
                      player={p}
                      cleanVideoId={cleanVid}
                      masterVolume={settings.masterVolume}
                      masterMuted={settings.masterMuted}
                      preferredQuality={settings.preferredQuality}
                      slotIndex={idx}
                    />
                  </div>

                  {/* Player footer */}
                  <div className="px-3 py-2 bg-slate-950/80 flex items-center justify-between text-[11px] gap-2">
                    <div className="flex items-center space-x-2 truncate">
                      <span className="text-cyan-400 font-bold bg-cyan-950/80 px-1.5 py-0.5 rounded border border-cyan-800/60 text-[10px]">
                        Round {(p.roundsCompleted || 0) + 1}/{settings.maxRotationRounds || '∞'}
                      </span>
                      <span className="text-purple-300 font-mono font-bold text-[10px]">{p.playbackRate ?? 1}x</span>
                      <span className="text-slate-400 font-mono text-[10px]">
                        {(p.isMuted ?? settings.masterMuted) ? 'Muted' : `${p.volume ?? settings.masterVolume}%`}
                      </span>
                    </div>
                    <div className="flex items-center space-x-2 shrink-0">
                      {onRotatePlayer && (
                        <button
                          onClick={() => onRotatePlayer(p.id)}
                          className="text-purple-300 hover:text-purple-200 font-bold flex items-center space-x-1"
                          title="Advance to next video"
                        >
                          <FastForward className="w-3 h-3" />
                          <span>Next</span>
                        </button>
                      )}
                      <button
                        onClick={() => setActiveBuiltInPlayer(p)}
                        className="text-cyan-400 hover:text-cyan-300 font-semibold flex items-center space-x-1"
                      >
                        <Maximize2 className="w-3 h-3" />
                        <span>Enlarge</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dedicated Master Audio & Fast-Forward Speed Panel */}
      <div className="bg-gradient-to-r from-[#0b172a] via-[#0f2347] to-[#0b172a] text-white border border-blue-900/40 rounded-2xl p-5 shadow-md space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          {/* Master Interface Volume Control */}
          <div className="flex-1 bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <button
                  onClick={onMasterMuteToggle}
                  className={`p-1.5 rounded-lg border transition-colors ${
                    settings.masterMuted
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      : 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 hover:bg-cyan-500/30'
                  }`}
                  title={settings.masterMuted ? 'Unmute All YouTube Players' : 'Mute All Players'}
                >
                  {settings.masterMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <div>
                  <h4 className="text-xs font-bold text-white">Master Interface Volume (All Players Together)</h4>
                  <p className="text-[11px] text-cyan-300/80">
                    Controls all YouTube players simultaneously from 1%–100% without muting playback or changing PC audio.
                  </p>
                </div>
              </div>

              <span className={`font-mono text-xs font-extrabold px-2.5 py-1 rounded-lg border ${
                settings.masterMuted
                  ? 'bg-rose-950 text-rose-300 border-rose-700/60'
                  : 'bg-cyan-500 text-slate-950 border-cyan-400'
              }`}>
                {settings.masterMuted ? 'Muted' : `${settings.masterVolume}% Active`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={settings.masterVolume}
                onChange={(e) => onMasterVolumeChange?.(Number(e.target.value))}
                aria-label="Master Player Volume Slider"
                className="flex-1 min-w-[160px] accent-cyan-400 cursor-pointer h-2 bg-slate-800 rounded-lg"
              />
              <div className="flex flex-wrap items-center gap-1">
                {[1, 2, 3, 5, 15, 50, 100].map(preset => (
                  <button
                    key={preset}
                    onClick={() => onMasterVolumeChange?.(preset)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
                      !settings.masterMuted && settings.masterVolume === preset
                        ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                        : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                    }`}
                    title={`Slide all YouTube volumes to ${preset}% without muting`}
                  >
                    {preset}%
                  </button>
                ))}
                <button
                  onClick={onMasterMuteToggle}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors ml-1 ${
                    settings.masterMuted
                      ? 'bg-rose-600 text-white border-rose-500'
                      : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  {settings.masterMuted ? 'Unmute All' : 'Mute All'}
                </button>
              </div>
            </div>
          </div>

          {/* Global Fast-Forward & Random Speed Control */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 space-y-2.5 xl:min-w-[340px]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <FastForward className="w-4 h-4 text-purple-400" />
                <h4 className="text-xs font-bold text-white">Fast-Forward & Random Speed</h4>
              </div>
              {onUpdateSettings && (
                <label className="flex items-center space-x-1.5 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.randomizeSpeedOnRotate)}
                    onChange={(e) => onUpdateSettings({ randomizeSpeedOnRotate: e.target.checked })}
                    className="rounded accent-purple-500"
                  />
                  <span>Random on Next Video</span>
                </label>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[0.5, 1, 1.25, 1.5, 2].map(rate => {
                const isRateActive = activeUniformSpeed === rate;
                return (
                  <button
                    key={rate}
                    onClick={() => onSetAllSpeed?.(rate)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-all flex items-center space-x-1.5 ${
                      isRateActive
                        ? 'bg-purple-600 text-white border-purple-400 ring-2 ring-purple-400/50 shadow-sm'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
                    }`}
                    title={`Play all slots at ${rate}x speed`}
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
                  className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-extrabold flex items-center justify-center space-x-1.5 border transition-all ${
                    isMixedRandomSpeed || recentAction === 'random_ff'
                      ? 'bg-purple-600 text-white border-purple-400 ring-2 ring-purple-400/50 shadow-sm'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                  }`}
                  title="Randomly assign 1x - 2x fast-forward speed to every video slot"
                >
                  {isMixedRandomSpeed || recentAction === 'random_ff' ? (
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-90" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                    </span>
                  ) : (
                    <Shuffle className="w-3.5 h-3.5 text-purple-300" />
                  )}
                  <span>{isMixedRandomSpeed || recentAction === 'random_ff' ? 'Random FF Active' : 'Random Fast Forward'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Control Actions & Slot Adder */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-slate-700 mr-1">Active Slots: {players.length}</span>

          {/* State-aware Start All <-> Stop All toggle */}
          {onPlayAll && onPauseAll && (
            <>
              <button
                onClick={somePlaying ? onPauseAll : onPlayAll}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-all border ${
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
                <span>{somePlaying ? 'Playing • Stop All' : 'Start / Play All'}</span>
              </button>

              {anyStoppedOrPaused && (
                <button
                  onClick={onPlayAll}
                  className="bg-amber-500 hover:bg-amber-600 text-white border border-amber-400 px-3 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 ring-2 ring-amber-300/60"
                  title="Players are paused — click to resume Start All"
                >
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                  </span>
                  <span>Paused • Start All</span>
                </button>
              )}
            </>
          )}

          <button
            onClick={handleAddPlayer}
            className="bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Add Player Slot</span>
          </button>

          {eligibleVideoCount > 0 && (
            <button
              onClick={() => {
                handleAutoAssignAllVideos();
                flashAction('fill');
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-all border ${
                recentAction === 'fill'
                  ? 'bg-emerald-600 text-white border-emerald-500 ring-2 ring-emerald-400/50'
                  : 'bg-white text-emerald-700 hover:bg-emerald-50 border-emerald-200'
              }`}
            >
              {recentAction === 'fill' ? (
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                </span>
              ) : (
                <Zap className="w-3 h-3 text-emerald-600" />
              )}
              <span>{recentAction === 'fill' ? 'Filled All Slots!' : `Fill All Videos (${eligibleVideoCount})`}</span>
            </button>
          )}

          <button
            onClick={() => setShowInlineScreens(!showInlineScreens)}
            className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 border transition-all ${
              showInlineScreens 
                ? 'bg-blue-600 text-white border-blue-500 shadow-xs' 
                : 'bg-white text-slate-600 hover:bg-slate-100 border-slate-200'
            }`}
            title="Toggle visible video players directly inside each player card"
          >
            {showInlineScreens && (
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
              </span>
            )}
            {showInlineScreens ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span>{showInlineScreens ? 'Screens Active' : 'Screens Hidden'}</span>
          </button>

          <span className="bg-slate-100 text-slate-700 border border-slate-200 px-3 py-2 rounded-xl text-xs font-semibold flex items-center space-x-1.5">
            <Bot className="w-3.5 h-3.5 text-cyan-600" />
            <span>
              Bot: {settings.autoRotateOnEnd ? 'Active' : 'Paused'} ({settings.maxRotationRounds ? `${settings.maxRotationRounds} Rounds` : 'Endless'})
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRotateAll && (
            <button
              onClick={() => {
                onRotateAll();
                flashAction('rotate');
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-all border ${
                recentAction === 'rotate'
                  ? 'bg-emerald-600 text-white border-emerald-500 ring-2 ring-emerald-400/50 shadow-sm'
                  : 'bg-white hover:bg-purple-50 text-slate-700 hover:text-purple-700 border-slate-200'
              }`}
              title="Rotate all players to the next video in sequence"
            >
              {recentAction === 'rotate' ? (
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                </span>
              ) : (
                <FastForward className="w-3.5 h-3.5 text-purple-600" />
              )}
              <span>{recentAction === 'rotate' ? 'Rotated All!' : 'Rotate All Next'}</span>
            </button>
          )}
          {onResetRounds && (
            <button
              onClick={() => {
                onResetRounds();
                flashAction('reset');
              }}
              className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center space-x-1.5 border transition-all ${
                recentAction === 'reset'
                  ? 'bg-emerald-600 text-white border-emerald-500 ring-2 ring-emerald-400/50'
                  : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-200'
              }`}
              title="Reset rotation round counters to 0"
            >
              {recentAction === 'reset' ? (
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                </span>
              ) : (
                <RotateCw className="w-3 h-3 text-slate-500" />
              )}
              <span>{recentAction === 'reset' ? 'Rounds Reset!' : 'Reset Rounds'}</span>
            </button>
          )}
          <button
            onClick={handleOpenTabsInChrome}
            className="bg-white hover:bg-slate-100 text-slate-800 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 border border-slate-200"
          >
            <ExternalLink className="w-3.5 h-3.5 text-slate-600" />
            <span>Open Chrome Tabs</span>
          </button>
          <button
            onClick={handleOpenWindowsInChrome}
            className="bg-white hover:bg-slate-100 text-slate-800 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 border border-slate-200"
          >
            <MonitorPlay className="w-3.5 h-3.5 text-slate-600" />
            <span>Separate Windows</span>
          </button>
        </div>
      </div>

      {/* Players Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {players.map((player, idx) => (
          <div key={player.id} className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                {editingId === player.id ? (
                  <div className="flex items-center space-x-2">
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-900 w-28"
                    />
                    <button
                      onClick={() => {
                        if (editName.trim()) handleUpdatePlayerField(player.id, 'name', editName.trim());
                        setEditingId(null);
                      }}
                      className="p-1 bg-emerald-100 text-emerald-800 rounded-lg"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center space-x-2">
                    <h4 className="font-bold text-slate-900 text-base">{player.name}</h4>
                    <button 
                      onClick={() => { setEditingId(player.id); setEditName(player.name); }}
                      className="text-slate-400 hover:text-slate-600"
                    >
                      <Edit2 className="w-3 h-3" />
                    </button>
                  </div>
                )}

                <div className="flex items-center space-x-1.5">
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                    Round {(player.roundsCompleted || 0) + 1}/{settings.maxRotationRounds || '∞'}
                  </span>
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                    player.status === 'Playing' ? 'bg-emerald-100 text-emerald-800' :
                    player.status === 'Ended' ? 'bg-slate-100 text-slate-700' :
                    player.status === 'Stopped' ? 'bg-rose-100 text-rose-800' : 'bg-blue-100 text-blue-800'
                  }`}>
                    {player.status}
                  </span>
                  <button
                    onClick={() => handleRemovePlayer(player.id)}
                    className="text-slate-400 hover:text-rose-600 p-1"
                    title="Remove player slot"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* LIVE VISIBLE VIDEO SCREEN DIRECTLY IN CARD (Avoid duplicate iframe when Multi-Grid Wall is open) */}
              {!showMultiGrid && showInlineScreens && player.playbackMode === 'Built-in Dashboard Player' && (
                <div className="relative w-full aspect-video bg-black rounded-xl overflow-hidden mb-3.5 shadow-sm border border-slate-900/10">
                  <YouTubeSlotFrame
                    key={`${player.id}-${getCleanYoutubeId(player.assignedVideoId)}`}
                    id={`yt-iframe-${player.id}`}
                    player={player}
                    cleanVideoId={getCleanYoutubeId(player.assignedVideoId)}
                    masterVolume={settings.masterVolume}
                    masterMuted={settings.masterMuted}
                    preferredQuality={settings.preferredQuality}
                    slotIndex={idx}
                  />
                </div>
              )}

              {/* Player Configuration Controls */}
              <div className="space-y-3 text-xs mb-4">
                {/* Individual Audio Slider & Playback Speed Controls */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
                  <div className="flex items-center space-x-2">
                    <button
                      onClick={() => onPlayerMuteToggle?.(player.id)}
                      className={`p-1 rounded-lg border transition-colors ${
                        (player.isMuted ?? settings.masterMuted)
                          ? 'bg-rose-100 text-rose-700 border-rose-200'
                          : 'bg-white text-blue-600 border-slate-200 hover:bg-blue-50'
                      }`}
                      title={(player.isMuted ?? settings.masterMuted) ? 'Unmute this player' : 'Mute this player'}
                    >
                      {(player.isMuted ?? settings.masterMuted) ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    </button>
                    <span className="text-[11px] font-semibold text-slate-600">Vol:</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={player.volume ?? settings.masterVolume}
                      onChange={(e) => onPlayerVolumeChange?.(player.id, Number(e.target.value))}
                      aria-label={`${player.name} Volume Slider`}
                      className="flex-1 accent-blue-600 cursor-pointer h-1.5 bg-slate-200 rounded-lg"
                    />
                    <span className={`font-mono text-[11px] font-bold px-1.5 py-0.5 rounded min-w-[40px] text-center ${
                      (player.isMuted ?? settings.masterMuted)
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-blue-100 text-blue-800'
                    }`}>
                      {(player.isMuted ?? settings.masterMuted) ? 'Mute' : `${player.volume ?? settings.masterVolume}%`}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-200/70">
                    <span className="text-[11px] font-semibold text-slate-600 flex items-center space-x-1">
                      <FastForward className="w-3 h-3 text-purple-600" />
                      <span>Speed:</span>
                    </span>
                    <div className="flex items-center space-x-1">
                      {[1, 1.25, 1.5, 2].map(rate => (
                        <button
                          key={rate}
                          onClick={() => onSetPlayerSpeed?.(player.id, rate)}
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-colors ${
                            (player.playbackRate ?? 1) === rate
                              ? 'bg-purple-600 text-white border-purple-600'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                          }`}
                          title={`Play ${player.name} at ${rate}x speed`}
                        >
                          {rate}x
                        </button>
                      ))}
                      {onRandomizePlayerSpeed && (
                        <button
                          onClick={() => onRandomizePlayerSpeed(player.id)}
                          className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 flex items-center space-x-0.5"
                          title="Randomly fast-forward this video (1x - 2x)"
                        >
                          <Shuffle className="w-2.5 h-2.5" />
                          <span>Rnd</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Attach / Change Proxy for this Browser Player */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-1.5">
                      <Globe className="w-3.5 h-3.5 text-cyan-600" />
                      <span className="font-semibold text-slate-700 text-[11px]">Attached Proxy</span>
                      {player.assignedProxy && (
                        <span className="text-[10px] font-extrabold bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded">
                          {player.assignedProxy.type || 'HTTP'}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigateTab('proxies')}
                      className="text-[10px] font-bold text-blue-600 hover:underline"
                    >
                      Manage Pool
                    </button>
                  </div>

                  <select
                    value={player.assignedProxy?.id || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      const chosen = val ? proxies.find(prx => prx.id === val) || null : null;
                      handleUpdatePlayerField(player.id, 'assignedProxy', chosen);
                    }}
                    className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] font-mono font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="">Direct (No Proxy Attached)</option>
                    {(['HTTP', 'HTTPS', 'SOCKS4', 'SOCKS5'] as ProxyType[]).map(t => {
                      const matching = proxies.filter(prx => (prx.type || 'HTTP') === t);
                      if (matching.length === 0) return null;
                      return (
                        <optgroup key={t} label={`${t} Proxies (${matching.length})`}>
                          {matching.map(prx => (
                            <option key={prx.id} value={prx.id}>
                              [{t}] {prx.host}:{prx.port}{prx.city ? ` (${prx.city})` : ''}
                            </option>
                          ))}
                        </optgroup>
                      );
                    })}
                  </select>
                </div>

                {/* Playback Mode selection per player */}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Playback Mode</label>
                  <select
                    value={player.playbackMode}
                    onChange={(e) => handleUpdatePlayerField(player.id, 'playbackMode', e.target.value as PlaybackMode)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="Built-in Dashboard Player">Built-in Dashboard Player</option>
                    <option value="Chrome Tabs">Chrome Tabs</option>
                    <option value="Separate Chrome Windows">Separate Chrome Windows</option>
                  </select>
                </div>

                {/* Assigned Video selection from Channel Library */}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Assigned Video</label>
                  <select
                    value={player.assignedVideoId || ''}
                    onChange={(e) => handleUpdatePlayerField(player.id, 'assignedVideoId', e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 truncate"
                  >
                    {videos.length === 0 ? (
                      <option value="">No videos in library (Add channel first)</option>
                    ) : (
                      videos.filter(v => v.included).map(v => (
                        <option key={v.id} value={v.id}>{v.title}</option>
                      ))
                    )}
                  </select>
                </div>

                <div className="flex items-center justify-between text-[11px] pt-1">
                  <div>
                    <span className="text-slate-400">Channel: </span>
                    <span className="font-medium text-slate-700">{player.channelName}</span>
                  </div>
                  <span className="font-mono font-semibold text-slate-600 tabular-nums">
                    {Math.floor(player.currentSeconds) >= 3600 ? `${Math.floor(Math.floor(player.currentSeconds) / 3600)}:` : ''}
                    {Math.floor((Math.floor(player.currentSeconds) % 3600) / 60).toString().padStart(2, '0')}:
                    {(Math.floor(player.currentSeconds) % 60).toString().padStart(2, '0')} / {player.durationSeconds > 0
                      ? `${player.durationSeconds >= 3600 ? `${Math.floor(player.durationSeconds / 3600)}:` : ''}${Math.floor((player.durationSeconds % 3600) / 60).toString().padStart(2, '0')}:${(player.durationSeconds % 60).toString().padStart(2, '0')}`
                      : '--:--'}
                  </span>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
              <div className="flex items-center space-x-1.5">
                <button
                  onClick={() => onTogglePlayerStatus(player.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-all border ${
                    player.status === 'Playing'
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500 shadow-xs'
                      : 'bg-white hover:bg-emerald-50 text-slate-700 border-slate-200'
                  }`}
                >
                  {player.status === 'Playing' ? (
                    <>
                      <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-200 opacity-90" />
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-300" />
                      </span>
                      <span>Playing • Stop</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3 fill-emerald-600 text-emerald-600" />
                      <span>Start</span>
                    </>
                  )}
                </button>
                {onRotatePlayer && (
                  <button
                    onClick={() => {
                      onRotatePlayer(player.id);
                      flashPlayerNext(player.id);
                    }}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center space-x-1 transition-all border ${
                      recentPlayerAction[player.id] === 'next'
                        ? 'bg-emerald-600 text-white border-emerald-500'
                        : 'bg-white hover:bg-purple-50 text-purple-700 border-purple-200'
                    }`}
                    title="Advance this player to the next video"
                  >
                    {recentPlayerAction[player.id] === 'next' ? (
                      <span className="w-2 h-2 rounded-full bg-emerald-300 animate-ping" />
                    ) : (
                      <FastForward className="w-3 h-3" />
                    )}
                    <span>{recentPlayerAction[player.id] === 'next' ? 'Rotated' : 'Next'}</span>
                  </button>
                )}
              </div>

              {player.playbackMode === 'Built-in Dashboard Player' ? (
                <button
                  onClick={() => setActiveBuiltInPlayer(player)}
                  className="bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 px-3 py-1.5 rounded-xl text-xs font-bold"
                >
                  Open Enlarged
                </button>
              ) : (
                <button
                  onClick={() => triggerAction(`Opened ${player.name} in ${player.playbackMode} via proxy ${player.assignedProxy?.host || 'Direct'}`)}
                  className="text-xs font-semibold text-blue-600 hover:underline flex items-center space-x-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>Launch Slot</span>
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Built-in Dashboard Player Modal */}
      {activeBuiltInPlayer && (
        <BuiltInPlayerModal 
          player={activeBuiltInPlayer} 
          preferredQuality={settings.preferredQuality}
          onUpdateQuality={(q) => onUpdateSettings?.({ preferredQuality: q })}
          onClose={() => setActiveBuiltInPlayer(null)} 
        />
      )}
    </div>
  );
};
