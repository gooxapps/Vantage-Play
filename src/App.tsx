import React, { useState, useEffect, useRef } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { OverviewDashboard } from './components/OverviewDashboard';
import { LiveStreamView } from './components/LiveStreamView';
import { ChannelLibraryView } from './components/ChannelLibraryView';
import { PlayerManagerView } from './components/PlayerManagerView';
import { ProxyManagerView, parseProxyLines } from './components/ProxyManagerView';
import { QueueView } from './components/QueueView';
import { PlaybackHistoryView } from './components/PlaybackHistoryView';
import { ReportsView } from './components/ReportsView';
import { DownloadsView } from './components/DownloadsView';
import { SettingsView } from './components/SettingsView';
import { Player, VideoItem, ConnectedChannel, RecentEvent, PlaybackHistoryRecord, AppSettings, ProxyItem, ChannelViewSnapshot, LiveStreamConfig, LiveViewerSlot } from './types';
import { initialSettings } from './mockData';
import {
  pickRandomPlaybackSpeed,
  syncAudioAndSpeedToWindow,
  syncPlayerAudioAndSpeed,
  sendCommandToPlayerIframes,
  postYouTubeCommand,
  registerYouTubeListeners,
  syncQualityToWindow,
  forceQualityWithReloadToWindow,
  formatYtQualityBadge
} from './utils/youtubeControl';
import {
  loadViewSnapshots,
  mergeChannelViewSnapshot,
  resetBaselineSnapshot,
  deleteChannelSnapshot
} from './utils/viewTracker';
import { nextUid } from './utils/uid';

// Pre-load the user's uploaded 10 Webshare proxies
const initialWebshareRaw = `45.38.107.97:6014:fipnityt:smf26fi256z9
198.23.243.226:6361:fipnityt:smf26fi256z9
38.154.185.97:6370:fipnityt:smf26fi256z9
198.46.161.42:5092:fipnityt:smf26fi256z9
64.137.10.153:5803:fipnityt:smf26fi256z9
104.164.49.38:7693:fipnityt:smf26fi256z9
23.26.71.145:5628:fipnityt:smf26fi256z9
104.239.107.47:5699:fipnityt:smf26fi256z9
23.229.19.94:8689:fipnityt:smf26fi256z9
2.57.20.2:6983:fipnityt:smf26fi256z9`;

const initialLoadedProxies = parseProxyLines(initialWebshareRaw);

const STORAGE_KEYS = {
  channels: 'vantage_channels_v1',
  videos: 'vantage_videos_v1',
  excludedVideoIds: 'vantage_excluded_video_ids_v1',
  players: 'vantage_players_v1',
  proxies: 'vantage_proxies_v1',
  queues: 'vantage_queues_v1',
  settings: 'vantage_settings_v1',
  history: 'vantage_history_v1',
  watchDay: 'vantage_watch_day_v1',
  liveConfig: 'vantage_livestream_config_v1',
  liveViewers: 'vantage_livestream_viewers_v1'
};

function getLocalDayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function resetPlayerWatchFields(p: Player): Player {
  return {
    ...p,
    currentSeconds: 0,
    progressPercent: 0,
    totalWatchSeconds: 0,
    totalContentSeconds: 0,
    currentSessionWatchSeconds: 0,
    completedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    roundsCompleted: 0,
    sessionStartTime: undefined,
    ytSyncVerified: false,
    ytPlayerState: -1
  };
}

function hasActiveProxyOrVpn(p: Player): boolean {
  return Boolean(
    p.assignedProxy &&
    p.assignedProxy.host &&
    p.assignedProxy.port &&
    p.assignedProxy.status !== 'offline'
  );
}

function safeReadStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<string>('overview');
  const [mobileOpen, setMobileOpen] = useState<boolean>(false);
  const [viewSnapshots, setViewSnapshots] = useState<Record<string, ChannelViewSnapshot>>(() => loadViewSnapshots());
  const [excludedVideoIds, setExcludedVideoIds] = useState<string[]>(() => safeReadStorage<string[]>(STORAGE_KEYS.excludedVideoIds, []));
  const [returningChannelAlert, setReturningChannelAlert] = useState<{
    channelId: string;
    title: string;
    importCount: number;
    viewsBefore: number;
    viewsAfter: number;
    videoBeforeTotal: number;
    videoAfterTotal: number;
  } | null>(null);

  const [proxies, setProxies] = useState<ProxyItem[]>(() => {
    const saved = safeReadStorage<ProxyItem[] | null>(STORAGE_KEYS.proxies, null);
    if (Array.isArray(saved)) {
      return saved.map(p => ({ ...p, type: p.type || 'HTTP' }));
    }
    // Pre-populate on first visit with initial proxies
    return initialLoadedProxies.map((prx, idx) => {
      const playerLetter = idx < 5 ? `Player ${String.fromCharCode(65 + idx)}` : undefined;
      return { ...prx, type: prx.type || 'HTTP', assignedPlayerName: playerLetter };
    });
  });

  const todayDayKey = getLocalDayKey();
  const savedWatchDay = safeReadStorage<string | null>(STORAGE_KEYS.watchDay, null);
  const isNewDayOnBoot = savedWatchDay !== todayDayKey;
  const watchDayRef = useRef<string>(todayDayKey);

  // Hydrate players from localStorage cleanly; reset stale hours immediately if 24h day changed
  const [players, setPlayers] = useState<Player[]>(() => {
    const saved = safeReadStorage<Player[] | null>(STORAGE_KEYS.players, null);
    if (Array.isArray(saved) && saved.length > 0) {
      return saved.map(p => {
        const base: Player = {
          ...p,
          status: p.status === 'Playing' ? 'Paused' : p.status,
          ytSyncVerified: false,
          ytPlayerState: -1,
          currentSessionWatchSeconds: 0,
          proxyBlocked: false
        };
        return isNewDayOnBoot ? resetPlayerWatchFields(base) : base;
      });
    }
    return [
      {
        id: 'p1',
        name: 'Player A',
        assignedVideoId: null,
        assignedVideoTitle: null,
        channelName: 'Not Connected',
        status: 'Waiting',
        durationSeconds: 0,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        roundsCompleted: 0,
        totalWatchSeconds: 0,
        totalContentSeconds: 0,
        volume: 25,
        isMuted: false,
        playbackRate: 1,
        assignedProxy: initialLoadedProxies[0]
      },
      {
        id: 'p2',
        name: 'Player B',
        assignedVideoId: null,
        assignedVideoTitle: null,
        channelName: 'Not Connected',
        status: 'Waiting',
        durationSeconds: 0,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        roundsCompleted: 0,
        totalWatchSeconds: 0,
        totalContentSeconds: 0,
        volume: 25,
        isMuted: false,
        playbackRate: 1,
        assignedProxy: initialLoadedProxies[1]
      },
      {
        id: 'p3',
        name: 'Player C',
        assignedVideoId: null,
        assignedVideoTitle: null,
        channelName: 'Not Connected',
        status: 'Waiting',
        durationSeconds: 0,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        roundsCompleted: 0,
        totalWatchSeconds: 0,
        totalContentSeconds: 0,
        volume: 25,
        isMuted: false,
        playbackRate: 1,
        assignedProxy: initialLoadedProxies[2]
      },
      {
        id: 'p4',
        name: 'Player D',
        assignedVideoId: null,
        assignedVideoTitle: null,
        channelName: 'Not Connected',
        status: 'Waiting',
        durationSeconds: 0,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        roundsCompleted: 0,
        totalWatchSeconds: 0,
        totalContentSeconds: 0,
        volume: 25,
        isMuted: false,
        playbackRate: 1,
        assignedProxy: initialLoadedProxies[3]
      },
      {
        id: 'p5',
        name: 'Player E',
        assignedVideoId: null,
        assignedVideoTitle: null,
        channelName: 'Not Connected',
        status: 'Waiting',
        durationSeconds: 0,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        roundsCompleted: 0,
        totalWatchSeconds: 0,
        totalContentSeconds: 0,
        volume: 25,
        isMuted: false,
        playbackRate: 1,
        assignedProxy: initialLoadedProxies[4]
      }
    ];
  });

  const [videos, setVideos] = useState<VideoItem[]>(() => safeReadStorage<VideoItem[]>(STORAGE_KEYS.videos, []));
  const [channels, setChannels] = useState<ConnectedChannel[]>(() => safeReadStorage<ConnectedChannel[]>(STORAGE_KEYS.channels, []));
  const [playerQueues, setPlayerQueues] = useState<Record<string, string[]>>(() => safeReadStorage<Record<string, string[]>>(STORAGE_KEYS.queues, {}));
  const [events, setEvents] = useState<RecentEvent[]>(() => {
    if (!isNewDayOnBoot) return [];
    return [{
      id: nextUid('e_day'),
      type: 'assigned',
      message: `Daily 24-hour reset (${todayDayKey}): Watch Time and Playback Time reset to 0.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    }];
  });
  const [history, setHistory] = useState<PlaybackHistoryRecord[]>(() => {
    if (isNewDayOnBoot) return [];
    const saved = safeReadStorage<PlaybackHistoryRecord[]>(STORAGE_KEYS.history, []);
    const seen = new Set<string>();
    return saved.filter(item => {
      if (!item?.id || seen.has(item.id)) return false;
      if (item.dateKey && item.dateKey !== todayDayKey) return false;
      seen.add(item.id);
      return true;
    });
  });
  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...initialSettings,
    playbackMode: 'Built-in Dashboard Player',
    playerCount: 5,
    extensionConnected: false,
    autoRotateOnEnd: true,
    maxRotationRounds: 50,
    stopReadingTimeWhenEnded: true,
    masterVolume: 25,
    masterMuted: false,
    randomizeSpeedOnRotate: false,
    preferredProxyType: 'ALL',
    requireProxyToPlay: true,
    maxPlaybackHours: 12,
    ...safeReadStorage<Partial<AppSettings>>(STORAGE_KEYS.settings, {})
  }));

  const [liveConfig, setLiveConfig] = useState<LiveStreamConfig>(() => {
    const saved = safeReadStorage<Partial<LiveStreamConfig>>(STORAGE_KEYS.liveConfig, {});
    return {
      streamUrl: saved.streamUrl || '',
      videoId: saved.videoId || null,
      title: saved.title || '',
      channelName: saved.channelName || '',
      liveBroadcastContent: saved.liveBroadcastContent || 'live',
      concurrentViewersOnline: saved.concurrentViewersOnline,
      concurrentSlots: saved.concurrentSlots || 10,
      isActive: false,
      quality: saved.quality || '144p (Lowest)',
      masterMuted: saved.masterMuted ?? true,
      masterVolume: saved.masterVolume ?? 25,
      requireProxy: saved.requireProxy ?? true,
      keepWatchingLive: saved.keepWatchingLive ?? true,
      startedAt: saved.startedAt
    };
  });

  const [liveViewers, setLiveViewers] = useState<LiveViewerSlot[]>(() => {
    const saved = safeReadStorage<LiveViewerSlot[]>(STORAGE_KEYS.liveViewers, []);
    if (!Array.isArray(saved)) return [];
    return saved.map(v => ({
      ...v,
      status: v.status === 'Error' ? 'Error' : 'Stopped',
      ytPlayerState: -1,
      ytSyncVerified: false,
      watchSeconds: isNewDayOnBoot ? 0 : (v.watchSeconds || 0),
      proxyBlocked: false
    }));
  });

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.watchDay, JSON.stringify(todayDayKey)); } catch {}
  }, [todayDayKey]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.proxies, JSON.stringify(proxies)); } catch {}
  }, [proxies]);

  // Keep player assignedProxy references in sync whenever proxies are removed or go offline
  useEffect(() => {
    const validById = new Map(proxies.map(pr => [pr.id, pr]));
    setPlayers(prev => {
      let changed = false;
      const next = prev.map(p => {
        if (!p.assignedProxy) {
          if (settings.requireProxyToPlay !== false && p.status === 'Playing') {
            changed = true;
            sendCommandToPlayerIframes(p.id, 'pauseVideo');
            return {
              ...p,
              status: 'Stopped' as const,
              ytPlayerState: 2,
              proxyBlocked: true,
              stopReason: 'No proxy/VPN attached'
            };
          }
          return p;
        }
        const liveProxy = validById.get(p.assignedProxy.id);
        if (!liveProxy) {
          changed = true;
          const shouldStop = settings.requireProxyToPlay !== false && p.status === 'Playing';
          if (shouldStop) sendCommandToPlayerIframes(p.id, 'pauseVideo');
          return {
            ...p,
            assignedProxy: null,
            status: shouldStop ? ('Stopped' as const) : p.status,
            ytPlayerState: shouldStop ? 2 : p.ytPlayerState,
            proxyBlocked: shouldStop ? true : p.proxyBlocked,
            stopReason: shouldStop ? 'Assigned proxy was removed' : p.stopReason
          };
        }
        if (liveProxy.status === 'offline' && settings.requireProxyToPlay !== false && p.status === 'Playing') {
          changed = true;
          sendCommandToPlayerIframes(p.id, 'pauseVideo');
          return {
            ...p,
            assignedProxy: liveProxy,
            status: 'Stopped' as const,
            ytPlayerState: 2,
            proxyBlocked: true,
            stopReason: 'Assigned proxy is offline'
          };
        }
        if (liveProxy !== p.assignedProxy) {
          changed = true;
          return { ...p, assignedProxy: liveProxy };
        }
        return p;
      });
      return changed ? next : prev;
    });
  }, [proxies, settings.requireProxyToPlay]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.channels, JSON.stringify(channels)); } catch {}
  }, [channels]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.videos, JSON.stringify(videos)); } catch {}
  }, [videos]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.excludedVideoIds, JSON.stringify(excludedVideoIds)); } catch {}
  }, [excludedVideoIds]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.players, JSON.stringify(players)); } catch {}
  }, [players]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.queues, JSON.stringify(playerQueues)); } catch {}
  }, [playerQueues]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings)); } catch {}
  }, [settings]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(history)); } catch {}
  }, [history]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.liveConfig, JSON.stringify(liveConfig)); } catch {}
  }, [liveConfig]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.liveViewers, JSON.stringify(liveViewers)); } catch {}
  }, [liveViewers]);

  // Listen for Vantage Play Companion Chrome Extension pong/acks
  useEffect(() => {
    const onExtensionMsg = (event: MessageEvent) => {
      if (event.source !== window || !event.data || event.data.source !== 'vantage-extension') return;
      if (event.data.action === 'pong' || event.data.status === 'connected') {
        setSettings(prev => (prev.extensionConnected ? prev : { ...prev, extensionConnected: true }));
      }
    };
    window.addEventListener('message', onExtensionMsg);
    window.postMessage({ source: 'vantage-webapp', action: 'ping' }, '*');
    const probeTimer = setInterval(() => {
      if (!settingsRef.current.extensionConnected) {
        window.postMessage({ source: 'vantage-webapp', action: 'ping' }, '*');
      }
    }, 5000);
    return () => {
      window.removeEventListener('message', onExtensionMsg);
      clearInterval(probeTimer);
    };
  }, []);

  // Keep Live Stream viewer proxy assignments synchronized when proxies change
  useEffect(() => {
    const validById = new Map(proxies.map(pr => [pr.id, pr]));
    const activePool = proxies.filter(p => p.status !== 'offline' && (!settings.preferredProxyType || settings.preferredProxyType === 'ALL' || (p.type || 'HTTP') === settings.preferredProxyType));
    setLiveViewers(prev => {
      if (prev.length === 0) return prev;
      let changed = false;
      const next = prev.map((v, idx) => {
        const liveProxy = v.assignedProxy ? validById.get(v.assignedProxy.id) : undefined;
        if (liveProxy && liveProxy.status !== 'offline') {
          if (liveProxy !== v.assignedProxy || v.proxyBlocked) {
            changed = true;
            return { ...v, assignedProxy: liveProxy, proxyBlocked: false };
          }
          return v;
        }
        if (activePool.length > 0) {
          const replacement = activePool[idx % activePool.length];
          changed = true;
          return { ...v, assignedProxy: replacement, proxyBlocked: false };
        }
        if (v.assignedProxy !== null) {
          changed = true;
          return { ...v, assignedProxy: null };
        }
        return v;
      });
      return changed ? next : prev;
    });
  }, [proxies, settings.preferredProxyType]);

  // Live refs for YouTube postMessage listener so volume/speed sync never goes stale
  const playersRef = useRef(players);
  playersRef.current = players;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Prevent double-rotation when YouTube fires multiple ended events rapidly
  const rotatingLockRef = useRef<Record<string, number>>({});
  // High-precision wall-clock timestamp ref so timers never drift from real time
  const lastWallTickRef = useRef<number>(Date.now());
  // Throttle playVideo nudges for unstarted/cued iframes so we never spam commands
  const lastPlayNudgeRef = useRef<Record<string, number>>({});

  // Master & Per-Player Audio Volume Controls (Never forces mute when lowering slider to 1%-3%)
  const handleMasterVolumeChange = (volume: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    setSettings(prev => ({ ...prev, masterVolume: clamped, masterMuted: false }));
    setPlayers(prev => {
      const next = prev.map(p => ({ ...p, volume: clamped, isMuted: false }));
      next.forEach(p => syncPlayerAudioAndSpeed(p, clamped, false));
      return next;
    });
  };

  const handleMasterMuteToggle = () => {
    const nextMuted = !settings.masterMuted;
    setSettings(prev => ({ ...prev, masterMuted: nextMuted }));
    setPlayers(prev => {
      const next = prev.map(p => ({ ...p, isMuted: nextMuted }));
      next.forEach(p => syncPlayerAudioAndSpeed(p, settings.masterVolume, nextMuted));
      return next;
    });
  };

  const handlePlayerVolumeChange = (playerId: string, volume: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const updated = { ...p, volume: clamped, isMuted: false };
      syncPlayerAudioAndSpeed(updated, settings.masterVolume, false);
      return updated;
    }));
  };

  const handlePlayerMuteToggle = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const nextMuted = !(p.isMuted ?? settings.masterMuted);
      const updated = { ...p, isMuted: nextMuted };
      syncPlayerAudioAndSpeed(updated, settings.masterVolume, nextMuted);
      return updated;
    }));
  };

  // Fast-Forward & Random Speed Controls (1x, 1.25x, 1.5x, 2x)
  const handleSetPlayerSpeed = (playerId: string, rate: number) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const updated = { ...p, playbackRate: rate };
      syncPlayerAudioAndSpeed(updated, settings.masterVolume, settings.masterMuted);
      return updated;
    }));
  };

  const handleRandomizePlayerSpeed = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const nextSpeed = pickRandomPlaybackSpeed(p.playbackRate);
      const updated = { ...p, playbackRate: nextSpeed };
      syncPlayerAudioAndSpeed(updated, settings.masterVolume, settings.masterMuted);
      return updated;
    }));
  };

  const handleSetAllSpeed = (rate: number) => {
    setPlayers(prev => {
      const next = prev.map(p => ({ ...p, playbackRate: rate }));
      next.forEach(p => syncPlayerAudioAndSpeed(p, settings.masterVolume, settings.masterMuted));
      return next;
    });
    const ev: RecentEvent = {
      id: nextUid('e'),
      type: 'assigned',
      message: `Playback speed set to ${rate}x across all player slots.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(evs => [ev, ...evs.slice(0, 49)]);
  };

  const handleRandomizeAllSpeeds = () => {
    const summaryParts: string[] = [];
    setPlayers(prev => {
      const next = prev.map(p => {
        const nextSpeed = pickRandomPlaybackSpeed(p.playbackRate);
        summaryParts.push(`${p.name}:${nextSpeed}x`);
        return { ...p, playbackRate: nextSpeed };
      });
      next.forEach(p => syncPlayerAudioAndSpeed(p, settings.masterVolume, settings.masterMuted));
      return next;
    });
    const ev: RecentEvent = {
      id: nextUid('e'),
      type: 'assigned',
      message: `Random fast-forward speeds applied (${summaryParts.slice(0, 4).join(', ')}${summaryParts.length > 4 ? '...' : ''}).`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(evs => [ev, ...evs.slice(0, 49)]);
  };

  const formatSessionSeconds = (secs: number) => {
    const whole = Math.max(0, Math.round(secs));
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
    if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
    return `${s}s`;
  };

  // Auto-Rotation Engine: Rotates a player to their next video (or replays single video) in sequence
  const handleRotatePlayerToNext = (playerId: string, forceManual = false) => {
    const nowMs = Date.now();
    if (!forceManual && rotatingLockRef.current[playerId] && nowMs - rotatingLockRef.current[playerId] < 1500) {
      return;
    }
    rotatingLockRef.current[playerId] = nowMs;

    setPlayers(prevPlayers => {
      const p = prevPlayers.find(item => item.id === playerId);
      if (!p) return prevPlayers;

      // Proxy / VPN guard before rotating or starting next play
      if (settingsRef.current.requireProxyToPlay !== false && !hasActiveProxyOrVpn(p)) {
        sendCommandToPlayerIframes(p.id, 'pauseVideo');
        return prevPlayers.map(item => item.id === playerId ? {
          ...item,
          status: 'Stopped',
          ytPlayerState: 2,
          proxyBlocked: true,
          stopReason: !p.assignedProxy ? 'No proxy/VPN attached' : 'Attached proxy is offline'
        } : item);
      }

      const sessionWatchSec = Math.round(p.currentSessionWatchSeconds ?? 0);
      const endTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

      if (p.assignedVideoId && sessionWatchSec > 0) {
        const histItem: PlaybackHistoryRecord = {
          id: nextUid(`h_${p.id}`),
          dateKey: getLocalDayKey(),
          playerName: p.name,
          videoId: p.assignedVideoId,
          videoTitle: p.assignedVideoTitle || 'Video',
          channelName: p.channelName,
          sessionStart: p.sessionStartTime || endTimeStr,
          sessionEnd: endTimeStr,
          accumulatedTime: formatSessionSeconds(sessionWatchSec),
          watchSeconds: sessionWatchSec,
          completionStatus: forceManual ? 'Skipped' : 'Completed'
        };
        setHistory(h => [histItem, ...h.slice(0, 199)]);
      }

      // 1. Get current video queue
      const q = playerQueues[playerId] || [];
      const eligibleVideos = videos.filter(v => v.included && v.availability === 'Available');
      const videoList = q.length > 0 ? q : eligibleVideos.map(v => v.id);

      if (videoList.length === 0) {
        return prevPlayers.map(item => item.id === playerId ? {
          ...item,
          status: 'Ended',
          ytPlayerState: 0,
          currentSessionWatchSeconds: 0,
          currentSeconds: item.durationSeconds,
          progressPercent: 100
        } : item);
      }

      // 2. Next queue index
      let nextIndex = p.queueIndex + 1;
      let nextRounds = p.roundsCompleted || 0;

      if (nextIndex >= videoList.length) {
        nextIndex = 0;
        nextRounds += 1;

        const targetRounds = settings.maxRotationRounds || 0;
        if (targetRounds > 0 && nextRounds >= targetRounds) {
          const finishEv: RecentEvent = {
            id: nextUid(`e_${p.id}`),
            type: 'completed',
            message: `Bot target reached: ${p.name} completed all ${targetRounds} rotation rounds! Playback stopped.`,
            timestamp: new Date().toISOString(),
            timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
          };
          setEvents(evs => [finishEv, ...evs.slice(0, 49)]);

          return prevPlayers.map(item => item.id === playerId ? {
            ...item,
            status: 'Ended',
            ytPlayerState: 0,
            roundsCompleted: nextRounds,
            completedCount: item.completedCount + (forceManual ? 0 : 1),
            currentSessionWatchSeconds: 0,
            currentSeconds: item.durationSeconds,
            progressPercent: 100
          } : item);
        }
      }

      // 3. Select next video in rotation (or loop same single video cleanly from 0:00)
      const nextVidId = videoList[nextIndex];
      const nextVid = videos.find(v => v.id === nextVidId || v.videoId === nextVidId) || eligibleVideos[nextIndex % eligibleVideos.length];
      const isSameVideoLoop = nextVid && (nextVid.id === p.assignedVideoId || nextVid.videoId === p.assignedVideoId?.replace(/^v_/, ''));

      if (isSameVideoLoop) {
        setTimeout(() => {
          sendCommandToPlayerIframes(p.id, 'seekTo', [0, true]);
          sendCommandToPlayerIframes(p.id, 'playVideo', []);
          syncPlayerAudioAndSpeed(p, settingsRef.current.masterVolume, settingsRef.current.masterMuted, settingsRef.current.preferredQuality);
        }, 40);
      }

      const rotateEv: RecentEvent = {
        id: nextUid(`e_${p.id}`),
        type: 'assigned',
        message: `${p.name} finished video -> ${isSameVideoLoop ? 'replaying' : 'auto-rotated to'} "${nextVid?.title || 'Next Video'}" (Round ${nextRounds + 1}/${settings.maxRotationRounds || 'Endless'})`,
        timestamp: new Date().toISOString(),
        timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
      };
      setEvents(evs => [rotateEv, ...evs.slice(0, 49)]);

      return prevPlayers.map(item => item.id === playerId ? {
        ...item,
        assignedVideoId: nextVid?.id || null,
        assignedVideoTitle: nextVid?.title || null,
        channelName: nextVid?.channelName || item.channelName,
        durationSeconds: nextVid?.durationSeconds || 0,
        currentSeconds: 0,
        currentSessionWatchSeconds: 0,
        sessionStartTime: endTimeStr,
        ytPlayerState: -1,
        ytSyncVerified: isSameVideoLoop ? true : false,
        progressPercent: 0,
        queueIndex: nextIndex,
        completedCount: item.completedCount + (forceManual ? 0 : 1),
        roundsCompleted: nextRounds,
        playbackRate: settings.randomizeSpeedOnRotate ? pickRandomPlaybackSpeed(item.playbackRate) : (item.playbackRate ?? 1),
        status: 'Playing',
        proxyBlocked: false,
        stopReason: undefined
      } : item);
    });
  };

  // Rotate all players to their next video in sequence
  const handleRotateAllPlayersToNext = () => {
    players.forEach(p => handleRotatePlayerToNext(p.id, true));
  };

  // Reset rotation round counters
  const handleResetRounds = () => {
    setPlayers(prev => prev.map(p => ({ ...p, roundsCompleted: 0 })));
    const ev: RecentEvent = {
      id: nextUid('e'),
      type: 'retry',
      message: 'Reset rotation round counters for all player slots to 0.',
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(evs => [ev, ...evs.slice(0, 49)]);
  };

  // Reset all Watch Time & Playback Time counters back to 0:00
  const handleResetWatchTimers = (reasonMessage = 'Recorded Watch Time and Playback Time reset to 0.') => {
    const currentDay = getLocalDayKey();
    watchDayRef.current = currentDay;
    try { localStorage.setItem(STORAGE_KEYS.watchDay, JSON.stringify(currentDay)); } catch {}
    setPlayers(prev => prev.map(resetPlayerWatchFields));
    setHistory([]);
    const ev: RecentEvent = {
      id: nextUid('e'),
      type: 'retry',
      message: reasonMessage,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(evs => [ev, ...evs.slice(0, 49)]);
  };

  // High-Precision Real-Time Watch Clock (24h daily auto-reset + 12h max cutoff + live YouTube verification)
  useEffect(() => {
    lastWallTickRef.current = Date.now();
    const timer = setInterval(() => {
      const nowMs = Date.now();
      const dtSec = Math.min(2.5, Math.max(0, (nowMs - lastWallTickRef.current) / 1000));
      lastWallTickRef.current = nowMs;

      // Automatic 24-hour daily rollover check
      const currentDayKey = getLocalDayKey();
      if (currentDayKey !== watchDayRef.current) {
        watchDayRef.current = currentDayKey;
        try { localStorage.setItem(STORAGE_KEYS.watchDay, JSON.stringify(currentDayKey)); } catch {}
        setHistory([]);
        setPlayers(prev => prev.map(resetPlayerWatchFields));
        const rollEv: RecentEvent = {
          id: nextUid('e_day'),
          type: 'assigned',
          message: `Daily 24-hour rollover (${currentDayKey}): Watch Time and Total Playback Time reset to 0.`,
          timestamp: new Date().toISOString(),
          timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
        };
        setEvents(evs => [rollEv, ...evs.slice(0, 49)]);
        return;
      }

      if (dtSec <= 0) return;

      const maxLimitHours = settingsRef.current.maxPlaybackHours ?? 12;
      const maxPlaySeconds = maxLimitHours > 0 ? maxLimitHours * 3600 : 0;

      setPlayers(prevPlayers => {
        const playersToRotate: string[] = [];

        const updated: Player[] = prevPlayers.map((p): Player => {
          if (p.status !== 'Playing' || !p.assignedVideoId) {
            return p;
          }

          // Proxy / VPN Runtime Guard
          if (settingsRef.current.requireProxyToPlay !== false && !hasActiveProxyOrVpn(p)) {
            sendCommandToPlayerIframes(p.id, 'pauseVideo');
            return {
              ...p,
              status: 'Stopped',
              ytPlayerState: 2,
              proxyBlocked: true,
              stopReason: !p.assignedProxy ? 'No proxy/VPN attached' : 'Attached proxy is offline'
            };
          }

          // Enforce 12-hour maximum continuous/total playback cutoff
          if (maxPlaySeconds > 0 && ((p.totalWatchSeconds ?? 0) >= maxPlaySeconds || (p.currentSessionWatchSeconds ?? 0) >= maxPlaySeconds)) {
            sendCommandToPlayerIframes(p.id, 'pauseVideo');
            const stopEv: RecentEvent = {
              id: nextUid(`e_${p.id}`),
              type: 'stopped',
              message: `${p.name} reached the ${maxLimitHours}-hour max playback limit — stopped automatically.`,
              timestamp: new Date().toISOString(),
              timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
            };
            setEvents(evs => [stopEv, ...evs.slice(0, 49)]);
            const endTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
            const roundedSession = Math.round(p.currentSessionWatchSeconds ?? 0);
            if (roundedSession > 0) {
              setHistory(h => [{
                id: nextUid(`h_${p.id}`),
                dateKey: currentDayKey,
                playerName: p.name,
                videoId: p.assignedVideoId || undefined,
                videoTitle: p.assignedVideoTitle || 'Video',
                channelName: p.channelName,
                sessionStart: p.sessionStartTime || endTimeStr,
                sessionEnd: endTimeStr,
                accumulatedTime: formatSessionSeconds(roundedSession),
                watchSeconds: roundedSession,
                completionStatus: 'Interrupted',
                interruptionReason: `${maxLimitHours}h playback limit auto-stop`
              }, ...h.slice(0, 199)]);
            }
            return {
              ...p,
              status: 'Stopped',
              ytPlayerState: 2,
              currentSessionWatchSeconds: 0,
              stopReason: `${maxLimitHours}h limit reached — auto-stopped`
            };
          }

          // Re-register YouTube listeners if iframe hasn't sent initial telemetry yet
          if (p.playbackMode === 'Built-in Dashboard Player' && !p.ytSyncVerified) {
            const lastNudge = lastPlayNudgeRef.current[p.id] || 0;
            if (nowMs - lastNudge >= 1500) {
              lastPlayNudgeRef.current[p.id] = nowMs;
              const iframes = document.querySelectorAll<HTMLIFrameElement>(`iframe[data-player-id="${p.id}"]`);
              iframes.forEach(iframe => {
                registerYouTubeListeners(iframe.contentWindow, p.id);
                syncQualityToWindow(iframe.contentWindow, settingsRef.current.preferredQuality);
                postYouTubeCommand(iframe.contentWindow, 'playVideo', []);
              });
            }
            return p;
          }

          // In Built-in Dashboard Player mode, only count time while YouTube playerState === 1 (Playing)
          if (p.playbackMode === 'Built-in Dashboard Player' && p.ytPlayerState !== 1) {
            if (p.ytPlayerState === -1 || p.ytPlayerState === 5 || p.ytPlayerState === undefined) {
              const lastNudge = lastPlayNudgeRef.current[p.id] || 0;
              if (nowMs - lastNudge >= 2000) {
                lastPlayNudgeRef.current[p.id] = nowMs;
                const iframes = document.querySelectorAll<HTMLIFrameElement>(`iframe[data-player-id="${p.id}"]`);
                iframes.forEach(iframe => {
                  syncQualityToWindow(iframe.contentWindow, settingsRef.current.preferredQuality);
                  postYouTubeCommand(iframe.contentWindow, 'playVideo', []);
                });
              }
            }
            return p;
          }

          const targetDuration = p.durationSeconds > 0 ? p.durationSeconds : 0;
          if (targetDuration > 0 && p.currentSeconds >= targetDuration) {
            if (settings.autoRotateOnEnd) {
              playersToRotate.push(p.id);
              return p;
            }
            return {
              ...p,
              status: 'Ended',
              ytPlayerState: 0,
              currentSeconds: targetDuration,
              progressPercent: 100
            };
          }

          const speed = p.playbackRate || 1;
          const nextContentPos = targetDuration > 0
            ? Math.min(targetDuration, p.currentSeconds + dtSec * speed)
            : p.currentSeconds + dtSec * speed;
          const contentDelta = Math.max(0, nextContentPos - p.currentSeconds);
          const actualRealDelta = speed > 0 ? Math.min(dtSec, contentDelta / speed) : dtSec;

          const nextTotalWatch = (p.totalWatchSeconds ?? 0) + actualRealDelta;
          const nextTotalContent = (p.totalContentSeconds ?? 0) + contentDelta;
          const nextSessionWatch = (p.currentSessionWatchSeconds ?? 0) + actualRealDelta;
          const prog = targetDuration > 0 ? Math.min(100, Math.round((nextContentPos / targetDuration) * 100)) : 0;

          if (targetDuration > 0 && nextContentPos >= targetDuration) {
            if (settings.autoRotateOnEnd) {
              playersToRotate.push(p.id);
              return {
                ...p,
                currentSeconds: targetDuration,
                totalWatchSeconds: nextTotalWatch,
                totalContentSeconds: nextTotalContent,
                currentSessionWatchSeconds: nextSessionWatch,
                progressPercent: 100
              };
            }
            const endTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
            const roundedSession = Math.round(nextSessionWatch);
            if (roundedSession > 0) {
              const histItem: PlaybackHistoryRecord = {
                id: nextUid(`h_${p.id}`),
                dateKey: currentDayKey,
                playerName: p.name,
                videoId: p.assignedVideoId,
                videoTitle: p.assignedVideoTitle || 'Video',
                channelName: p.channelName,
                sessionStart: p.sessionStartTime || endTimeStr,
                sessionEnd: endTimeStr,
                accumulatedTime: formatSessionSeconds(roundedSession),
                watchSeconds: roundedSession,
                completionStatus: 'Completed'
              };
              setHistory(h => [histItem, ...h.slice(0, 199)]);
            }
            return {
              ...p,
              status: 'Ended',
              ytPlayerState: 0,
              completedCount: p.completedCount + 1,
              currentSeconds: targetDuration,
              totalWatchSeconds: nextTotalWatch,
              totalContentSeconds: nextTotalContent,
              currentSessionWatchSeconds: 0,
              progressPercent: 100
            };
          }

          return {
            ...p,
            currentSeconds: nextContentPos,
            totalWatchSeconds: nextTotalWatch,
            totalContentSeconds: nextTotalContent,
            currentSessionWatchSeconds: nextSessionWatch,
            progressPercent: prog
          };
        });

        if (playersToRotate.length > 0) {
          setTimeout(() => {
            playersToRotate.forEach(id => handleRotatePlayerToNext(id));
          }, 0);
        }

        return updated;
      });
    }, 500);

    return () => clearInterval(timer);
  }, [settings.autoRotateOnEnd, settings.maxRotationRounds, playerQueues, videos]);

  // YouTube IFrame PostMessage Listener (Instant completion, error detection, quality enforcement, pause, and duration sync)
  useEffect(() => {
    const handleYouTubeMessage = (event: MessageEvent) => {
      if (!event.origin.includes('youtube.com') && !event.origin.includes('youtube-nocookie.com')) {
        return;
      }

      let payload: any = null;
      if (typeof event.data === 'string') {
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }
      } else if (typeof event.data === 'object' && event.data !== null) {
        payload = event.data;
      }

      if (!payload) return;

      // Identify which player slot sent this message
      const iframes = document.querySelectorAll('iframe');
      let targetPlayerId: string | null = null;
      iframes.forEach(iframe => {
        if (iframe.contentWindow === event.source) {
          const pId = iframe.getAttribute('data-player-id') || iframe.id.replace(/^yt-iframe-/, '');
          if (pId) targetPlayerId = pId;
        }
      });

      if (!targetPlayerId) return;

      // Handle YouTube embed / playback failures immediately
      if (payload.event === 'onError') {
        const errCode = payload.info;
        const reason =
          errCode === 2 ? 'Invalid video ID' :
          errCode === 5 ? 'HTML5 player error' :
          errCode === 100 ? 'Video removed or private' :
          errCode === 101 || errCode === 150 ? 'Embed disabled by owner' :
          `Playback error (${String(errCode)})`;

        sendCommandToPlayerIframes(targetPlayerId, 'pauseVideo');
        setPlayers(prev => prev.map(p => {
          if (p.id !== targetPlayerId) return p;
          const endTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
          const roundedSession = Math.round(p.currentSessionWatchSeconds ?? 0);
          setHistory(h => [{
            id: nextUid(`h_${p.id}`),
            dateKey: getLocalDayKey(),
            playerName: p.name,
            videoId: p.assignedVideoId || undefined,
            videoTitle: p.assignedVideoTitle || 'Video',
            channelName: p.channelName,
            sessionStart: p.sessionStartTime || endTimeStr,
            sessionEnd: endTimeStr,
            accumulatedTime: formatSessionSeconds(roundedSession),
            watchSeconds: roundedSession,
            completionStatus: 'Error',
            interruptionReason: reason
          }, ...h.slice(0, 199)]);
          const errEv: RecentEvent = {
            id: nextUid(`e_${p.id}`),
            type: 'error',
            message: `${p.name} playback failed (${reason}) — stream stopped.`,
            timestamp: new Date().toISOString(),
            timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
          };
          setEvents(evs => [errEv, ...evs.slice(0, 49)]);
          return {
            ...p,
            status: 'Error',
            ytPlayerState: -1,
            failedCount: (p.failedCount || 0) + 1,
            currentSessionWatchSeconds: 0,
            stopReason: reason
          };
        }));
        return;
      }

      if (payload.event === 'onPlaybackQualityChange' && typeof payload.info === 'string') {
        const badge = formatYtQualityBadge(payload.info);
        setPlayers(prev => prev.map(p => p.id === targetPlayerId ? { ...p, actualQuality: badge } : p));
      }

      if (payload.event === 'onReady') {
        const matchedPlayer = playersRef.current.find(p => p.id === targetPlayerId);
        if (matchedPlayer) {
          registerYouTubeListeners(event.source as Window, matchedPlayer.id);
          syncAudioAndSpeedToWindow(
            event.source as Window,
            matchedPlayer,
            settingsRef.current.masterVolume,
            settingsRef.current.masterMuted,
            settingsRef.current.preferredQuality
          );
          const blocked = settingsRef.current.requireProxyToPlay !== false && !hasActiveProxyOrVpn(matchedPlayer);
          if (matchedPlayer.status === 'Playing' && !blocked) {
            postYouTubeCommand(event.source as Window, 'playVideo', []);
          } else if (blocked) {
            postYouTubeCommand(event.source as Window, 'pauseVideo', []);
          }
        }
        setPlayers(prev => prev.map(p => p.id === targetPlayerId ? { ...p, ytSyncVerified: true } : p));
      }

      const playerState =
        payload.event === 'infoDelivery' ? payload.info?.playerState :
        payload.event === 'onStateChange' ? payload.info : undefined;

      // Sync real duration, real currentTime, actual quality, and real YouTube playback state
      if (payload.event === 'infoDelivery' && payload.info) {
        const realDuration = payload.info.duration ? Math.round(payload.info.duration) : 0;
        const realCurrent = typeof payload.info.currentTime === 'number' ? payload.info.currentTime : null;
        const deliveredQuality = typeof payload.info.playbackQuality === 'string'
          ? formatYtQualityBadge(payload.info.playbackQuality)
          : undefined;

        setPlayers(prev => prev.map(p => {
          if (p.id !== targetPlayerId) return p;
          const nextDur = realDuration > 0 ? realDuration : p.durationSeconds;
          const nextYtState = typeof playerState === 'number' ? playerState : p.ytPlayerState;
          let nextCur = p.currentSeconds;
          if (realCurrent !== null && (Math.abs(realCurrent - p.currentSeconds) > 0.75 || nextYtState === 1)) {
            nextCur = nextDur > 0 ? Math.min(nextDur, realCurrent) : realCurrent;
          }
          const prog = nextDur > 0 ? Math.min(100, Math.round((nextCur / nextDur) * 100)) : p.progressPercent;
          return {
            ...p,
            durationSeconds: nextDur,
            currentSeconds: nextCur,
            progressPercent: prog,
            ytSyncVerified: true,
            ytPlayerState: nextYtState,
            actualQuality: deliveredQuality || p.actualQuality
          };
        }));
      } else if (typeof playerState === 'number') {
        setPlayers(prev => prev.map(p => p.id === targetPlayerId ? {
          ...p,
          ytSyncVerified: true,
          ytPlayerState: playerState
        } : p));
      }

      // When YouTube confirms Playing (1) or Buffering (3), enforce preferred quality & audio/speed
      if (playerState === 1 || playerState === 3) {
        const matchedPlayer = playersRef.current.find(p => p.id === targetPlayerId);
        if (matchedPlayer) {
          syncQualityToWindow(event.source as Window, settingsRef.current.preferredQuality);
        }
      }

      if (playerState === 1) {
        const matchedPlayer = playersRef.current.find(p => p.id === targetPlayerId);
        if (matchedPlayer) {
          if (settingsRef.current.requireProxyToPlay !== false && !hasActiveProxyOrVpn(matchedPlayer)) {
            postYouTubeCommand(event.source as Window, 'pauseVideo', []);
            setPlayers(prev => prev.map(p => p.id === targetPlayerId ? {
              ...p,
              status: 'Stopped',
              ytPlayerState: 2,
              proxyBlocked: true,
              stopReason: !p.assignedProxy ? 'No proxy/VPN attached' : 'Attached proxy is offline'
            } : p));
            return;
          }
          syncAudioAndSpeedToWindow(
            event.source as Window,
            matchedPlayer,
            settingsRef.current.masterVolume,
            settingsRef.current.masterMuted,
            settingsRef.current.preferredQuality
          );
          if (!matchedPlayer.sessionStartTime) {
            const startStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
            setPlayers(prev => prev.map(p => p.id === targetPlayerId ? { ...p, sessionStartTime: p.sessionStartTime || startStr } : p));
          }
        }
      }

      // If paused inside YouTube player (2), stop reading time immediately
      if (playerState === 2) {
        setPlayers(prev => prev.map(p => {
          if (p.id === targetPlayerId && p.status === 'Playing' && p.currentSeconds > 0.5) {
            return { ...p, status: 'Paused', ytPlayerState: 2 };
          }
          return p;
        }));
      }

      // Detect video ended (0): immediately stop reading time or advance to next video
      if (playerState === 0) {
        if (settings.autoRotateOnEnd) {
          handleRotatePlayerToNext(targetPlayerId);
        } else {
          setPlayers(prev => prev.map(p => {
            if (p.id === targetPlayerId && p.status === 'Playing') {
              const endTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
              const roundedSession = Math.round(p.currentSessionWatchSeconds ?? 0);
              if (p.assignedVideoId && roundedSession > 0) {
                const histItem: PlaybackHistoryRecord = {
                  id: nextUid(`h_${p.id}`),
                  dateKey: getLocalDayKey(),
                  playerName: p.name,
                  videoId: p.assignedVideoId,
                  videoTitle: p.assignedVideoTitle || 'Video',
                  channelName: p.channelName,
                  sessionStart: p.sessionStartTime || endTimeStr,
                  sessionEnd: endTimeStr,
                  accumulatedTime: formatSessionSeconds(roundedSession),
                  watchSeconds: roundedSession,
                  completionStatus: 'Completed'
                };
                setHistory(h => [histItem, ...h.slice(0, 199)]);
              }
              return {
                ...p,
                status: 'Ended',
                ytPlayerState: 0,
                completedCount: p.completedCount + 1,
                currentSessionWatchSeconds: 0,
                currentSeconds: p.durationSeconds,
                progressPercent: 100
              };
            }
            return p;
          }));
        }
      }
    };

    window.addEventListener('message', handleYouTubeMessage);
    return () => window.removeEventListener('message', handleYouTubeMessage);
  }, [playerQueues, videos, settings.maxRotationRounds, settings.autoRotateOnEnd]);

  // Helper for generating player slot names A-Z, AA-ZZ
  const getPlayerName = (index: number): string => {
    if (index < 26) return `Player ${String.fromCharCode(65 + index)}`;
    const first = String.fromCharCode(65 + Math.floor(index / 26) - 1);
    const second = String.fromCharCode(65 + (index % 26));
    return `Player ${first}${second}`;
  };

  // Automatic Queue Generation & Sequential Assignment Engine
  const generateAndAssignQueues = (currentVideos = videos, currentPlayers = players) => {
    const eligibleVideos = currentVideos.filter(v => v.included && v.availability === 'Available');
    if (eligibleVideos.length === 0) {
      alert('No eligible videos found. Please connect a YouTube channel in the Channel Library first.');
      return;
    }

    if (currentPlayers.length === 0) {
      alert('No player slots available.');
      return;
    }

    const eligibleIds = eligibleVideos.map(v => v.id);
    const newQueues: Record<string, string[]> = {};

    currentPlayers.forEach((p, idx) => {
      // Create ordered queue starting with this slot's video
      const q: string[] = [];
      for (let j = 0; j < eligibleIds.length; j++) {
        q.push(eligibleIds[(idx + j) % eligibleIds.length]);
      }
      newQueues[p.id] = q;

      const assignedVid = eligibleVideos[idx % eligibleVideos.length];
      const videoChanged = p.assignedVideoId !== assignedVid.id;
      p.assignedVideoId = assignedVid.id;
      p.assignedVideoTitle = assignedVid.title;
      p.channelName = assignedVid.channelName;
      p.durationSeconds = assignedVid.durationSeconds || 0;
      if (videoChanged) {
        p.currentSeconds = 0;
        p.currentSessionWatchSeconds = 0;
        p.progressPercent = 0;
        p.ytSyncVerified = false;
        p.ytPlayerState = -1;
      }
      p.playbackMode = settings.playbackMode || 'Built-in Dashboard Player';
      p.queueIndex = 0;
      const activeTypePool = !settings.preferredProxyType || settings.preferredProxyType === 'ALL'
        ? proxies
        : proxies.filter(prx => (prx.type || 'HTTP') === settings.preferredProxyType);
      if (!p.assignedProxy && activeTypePool.length > 0) {
        p.assignedProxy = activeTypePool[idx % activeTypePool.length];
      }
    });

    setPlayerQueues(newQueues);
    setPlayers([...currentPlayers]);

    const newEv: RecentEvent = {
      id: nextUid('e'),
      type: 'assigned',
      message: `Sequentially assigned ${Math.min(eligibleVideos.length, currentPlayers.length)} channel videos across ${currentPlayers.length} player slots in ${settings.playbackMode} mode.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev.slice(0, 49)]);
  };

  // One-click Auto Assign all channel videos to dedicated Built-in player slots (resets watch/playback timers on load)
  const handleAutoAssignAllToBuiltIn = (overrideVideos?: VideoItem[], autoExpand = true, resetTimers = true) => {
    const vids = overrideVideos || videos;
    const eligibleVideos = vids.filter(v => v.included && v.availability === 'Available');
    if (eligibleVideos.length === 0) {
      const noVidEv: RecentEvent = {
        id: nextUid('e'),
        type: 'error',
        message: 'No eligible videos found in Channel Library. Connect a channel or load a video link first.',
        timestamp: new Date().toISOString(),
        timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
      };
      setEvents(prev => [noVidEv, ...prev.slice(0, 49)]);
      return;
    }

    const targetCount = autoExpand 
      ? Math.min(Math.max(eligibleVideos.length, players.length), 50)
      : players.length;

    const updatedPlayers: Player[] = [];
    const newQueues: Record<string, string[]> = {};

    const activeProxyPool = !settings.preferredProxyType || settings.preferredProxyType === 'ALL'
      ? proxies
      : proxies.filter(prx => (prx.type || 'HTTP') === settings.preferredProxyType);

    for (let i = 0; i < targetCount; i++) {
      const assignedVid = eligibleVideos[i % eligibleVideos.length];
      const existingPlayer = players[i];
      const name = existingPlayer ? existingPlayer.name : getPlayerName(i);
      const id = existingPlayer ? existingPlayer.id : nextUid(`p_${i}`);
      const proxy = existingPlayer
        ? (existingPlayer.assignedProxy ?? null)
        : (activeProxyPool.length > 0 ? activeProxyPool[i % activeProxyPool.length] : null);

      const q: string[] = [];
      for (let j = 0; j < eligibleVideos.length; j++) {
        q.push(eligibleVideos[(i + j) % eligibleVideos.length].id);
      }
      newQueues[id] = q;

      updatedPlayers.push({
        id,
        name,
        assignedVideoId: assignedVid.id,
        assignedVideoTitle: assignedVid.title,
        channelName: assignedVid.channelName,
        status: existingPlayer?.status === 'Playing' && (!settings.requireProxyToPlay || (proxy && proxy.status !== 'offline')) ? 'Playing' : 'Waiting',
        durationSeconds: assignedVid.durationSeconds || 0,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: resetTimers ? 0 : (existingPlayer ? existingPlayer.completedCount : 0),
        failedCount: resetTimers ? 0 : (existingPlayer ? existingPlayer.failedCount : 0),
        skippedCount: resetTimers ? 0 : (existingPlayer ? existingPlayer.skippedCount : 0),
        roundsCompleted: resetTimers ? 0 : (existingPlayer?.roundsCompleted || 0),
        totalWatchSeconds: resetTimers ? 0 : (existingPlayer?.totalWatchSeconds || 0),
        totalContentSeconds: resetTimers ? 0 : (existingPlayer?.totalContentSeconds || 0),
        currentSessionWatchSeconds: 0,
        sessionStartTime: undefined,
        ytSyncVerified: false,
        ytPlayerState: -1,
        volume: existingPlayer?.volume ?? settings.masterVolume,
        isMuted: existingPlayer?.isMuted ?? settings.masterMuted,
        playbackRate: existingPlayer?.playbackRate ?? 1,
        assignedProxy: proxy || null,
        proxyBlocked: false,
        stopReason: undefined
      });
    }

    if (resetTimers) {
      setHistory([]);
    }
    setPlayers(updatedPlayers);
    setPlayerQueues(newQueues);
    setSettings(prev => ({
      ...prev,
      playbackMode: 'Built-in Dashboard Player',
      playerCount: updatedPlayers.length
    }));

    const newEv: RecentEvent = {
      id: nextUid('e'),
      type: 'assigned',
      message: `Loaded ${Math.min(eligibleVideos.length, targetCount)} video(s) across ${updatedPlayers.length} player slots (${resetTimers ? 'watch time reset to 0' : 'timers kept'}).`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev.slice(0, 49)]);
  };

  // Load ONE single video link across multiple player slots to play multiple times
  const handleLoadSingleVideo = async (videoUrl: string, requestedSlots: number, repeatRounds: number) => {
    const res = await fetch(`/api/youtube/video?url=${encodeURIComponent(videoUrl)}`);
    const data = await res.json();
    if (!res.ok || !data.video) {
      throw new Error(data.error || 'Could not resolve this YouTube video link.');
    }

    const loadedVideo: VideoItem = data.video;
    if (loadedVideo.availability === 'Embed Disabled') {
      throw new Error(`Embedding is disabled on YouTube for "${loadedVideo.title}". Turn on "Allow embedding" in YouTube Studio (Video Details → Show more) or load another video.`);
    }

    setVideos(prev => [loadedVideo, ...prev.filter(v => v.videoId !== loadedVideo.videoId)]);

    const slotCount = Math.max(1, Math.min(50, requestedSlots || players.length || 5));
    const activeProxyPool = !settings.preferredProxyType || settings.preferredProxyType === 'ALL'
      ? proxies
      : proxies.filter(prx => (prx.type || 'HTTP') === settings.preferredProxyType);

    const updatedPlayers: Player[] = [];
    const newQueues: Record<string, string[]> = {};

    for (let i = 0; i < slotCount; i++) {
      const existingPlayer = players[i];
      const name = existingPlayer ? existingPlayer.name : getPlayerName(i);
      const id = existingPlayer ? existingPlayer.id : nextUid(`p_${i}`);
      const proxy = existingPlayer
        ? (existingPlayer.assignedProxy ?? null)
        : (activeProxyPool.length > 0 ? activeProxyPool[i % activeProxyPool.length] : null);

      newQueues[id] = [loadedVideo.id];
      updatedPlayers.push({
        id,
        name,
        assignedVideoId: loadedVideo.id,
        assignedVideoTitle: loadedVideo.title,
        channelName: loadedVideo.channelName,
        status: 'Waiting',
        durationSeconds: loadedVideo.durationSeconds || 0,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        roundsCompleted: 0,
        totalWatchSeconds: 0,
        totalContentSeconds: 0,
        currentSessionWatchSeconds: 0,
        sessionStartTime: undefined,
        ytSyncVerified: false,
        ytPlayerState: -1,
        volume: existingPlayer?.volume ?? settings.masterVolume,
        isMuted: existingPlayer?.isMuted ?? settings.masterMuted,
        playbackRate: existingPlayer?.playbackRate ?? 1,
        assignedProxy: proxy || null,
        proxyBlocked: false,
        stopReason: undefined
      });
    }

    setHistory([]);
    setPlayerQueues(newQueues);
    setPlayers(updatedPlayers);
    setSettings(prev => ({
      ...prev,
      playbackMode: 'Built-in Dashboard Player',
      playerCount: slotCount,
      autoRotateOnEnd: true,
      maxRotationRounds: repeatRounds
    }));

    const newEv: RecentEvent = {
      id: nextUid('e'),
      type: 'assigned',
      message: `Loaded single video "${loadedVideo.title}" onto ${slotCount} player slot(s) (${repeatRounds === 0 ? 'Endless Loop' : `${repeatRounds} repeat rounds`}) — watch timers reset to 0.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev.slice(0, 49)]);
  };

  // Dedicated Live Stream loader: populates concurrent real-time viewers isolated from VOD rotation
  const handleLoadLiveStream = async (streamUrl: string, concurrentCount: number) => {
    const res = await fetch(`/api/youtube/video?url=${encodeURIComponent(streamUrl)}`);
    const data = await res.json();
    if (!res.ok || !data.video) {
      throw new Error(data.error || 'Could not resolve this live stream link.');
    }

    const loadedVideo: VideoItem = data.video;
    if (loadedVideo.availability === 'Embed Disabled') {
      throw new Error(`Embedding is disabled on YouTube for "${loadedVideo.title}". Turn on "Allow embedding" in YouTube Studio Live Control Room or use another live link.`);
    }

    const count = Math.max(1, Math.min(50, concurrentCount || 10));
    const activeProxyPool = proxies.filter(
      prx =>
        prx.status !== 'offline' &&
        (!settings.preferredProxyType ||
          settings.preferredProxyType === 'ALL' ||
          (prx.type || 'HTTP') === settings.preferredProxyType)
    );

    const newViewers: LiveViewerSlot[] = Array.from({ length: count }, (_, idx) => {
      const assignedProxy = activeProxyPool.length > 0 ? activeProxyPool[idx % activeProxyPool.length] : null;
      const blocked = liveConfig.requireProxy && !assignedProxy;
      return {
        id: nextUid(`lv_${idx + 1}`),
        name: `Live ${idx + 1}`,
        status: blocked ? 'Stopped' : 'Connecting',
        ytPlayerState: -1,
        ytSyncVerified: false,
        watchSeconds: 0,
        isMuted: liveConfig.masterMuted,
        volume: liveConfig.masterVolume,
        assignedProxy,
        proxyBlocked: blocked,
        stopReason: blocked ? 'No active proxy/VPN assigned to this live viewer.' : undefined,
        lastStateChangeAt: Date.now()
      };
    });

    setLiveConfig(prev => ({
      ...prev,
      streamUrl,
      videoId: loadedVideo.videoId,
      title: loadedVideo.title,
      channelName: loadedVideo.channelName,
      liveBroadcastContent: loadedVideo.liveBroadcastContent || 'live',
      concurrentViewersOnline: loadedVideo.concurrentViewers,
      concurrentSlots: count,
      isActive: true,
      startedAt: new Date().toISOString()
    }));
    setLiveViewers(newViewers);

    const newEv: RecentEvent = {
      id: nextUid('e'),
      type: 'start',
      message: `Live Stream launched "${loadedVideo.title}" across ${count} concurrent real-time viewers.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev.slice(0, 49)]);
  };

  const handleResetLiveWatchTime = () => {
    setLiveViewers(prev => prev.map(v => ({ ...v, watchSeconds: 0 })));
  };

  const handleShuffleQueue = () => {
    generateAndAssignQueues();
  };

  const handleSkipVideo = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const q = playerQueues[playerId] || [];
      if (q.length === 0) return p;
      const nextIndex = (p.queueIndex + 1) % q.length;
      const nextVidId = q[nextIndex];
      const nextVid = videos.find(v => v.id === nextVidId) || videos[0];
      return {
        ...p,
        queueIndex: nextIndex,
        assignedVideoId: nextVid?.id || null,
        assignedVideoTitle: nextVid?.title || null,
        skippedCount: p.skippedCount + 1
      };
    }));
  };

  const handleRetryVideo = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      if (settings.requireProxyToPlay !== false && !hasActiveProxyOrVpn(p)) {
        return { ...p, status: 'Stopped', proxyBlocked: true, stopReason: 'No proxy/VPN attached' };
      }
      return { ...p, status: 'Playing', proxyBlocked: false, stopReason: undefined };
    }));
  };

  const handleClearQueue = (playerId: string) => {
    setPlayerQueues(prev => ({ ...prev, [playerId]: [] }));
  };

  const handleResetRotation = () => {
    generateAndAssignQueues();
    setPlayers(prev => prev.map(resetPlayerWatchFields));
  };

  const handleUpdateSettings = (newSettings: Partial<AppSettings>) => {
    setSettings(prev => {
      const updated = { ...prev, ...newSettings };
      if (newSettings.playbackMode && newSettings.playbackMode !== prev.playbackMode) {
        setPlayers(current => current.map(p => ({ ...p, playbackMode: newSettings.playbackMode! })));
      }
      if (newSettings.preferredQuality && newSettings.preferredQuality !== prev.preferredQuality) {
        // Force YouTube players to drop buffered high-res chunks and switch immediately to selected quality
        const qualityChoice = newSettings.preferredQuality;
        playersRef.current.forEach(p => {
          const rawId = p.assignedVideoId || '';
          const matchedV = videos.find(v => v.id === rawId || v.videoId === rawId);
          const cleanVid = matchedV?.videoId || rawId.replace(/^v_/, '');
          if (cleanVid) {
            const iframes = document.querySelectorAll<HTMLIFrameElement>(`iframe[data-player-id="${p.id}"]`);
            iframes.forEach(iframe => {
              forceQualityWithReloadToWindow(
                iframe.contentWindow,
                cleanVid,
                qualityChoice,
                p.currentSeconds,
                p.status === 'Playing'
              );
            });
          }
        });
        const qEv: RecentEvent = {
          id: nextUid('e'),
          type: 'assigned',
          message: `Switched video stream quality to ${qualityChoice} across all active players.`,
          timestamp: new Date().toISOString(),
          timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
        };
        setEvents(evs => [qEv, ...evs.slice(0, 49)]);
      }
      if (newSettings.playerCount !== undefined && newSettings.playerCount !== players.length) {
        const count = newSettings.playerCount;
        if (count > players.length) {
          const added: Player[] = [];
          for (let i = players.length; i < count; i++) {
            const vid = videos.length > 0 ? videos[i % videos.length] : null;
            const prx = proxies.length > 0 ? proxies[i % proxies.length] : null;
            added.push({
              id: nextUid(`p_${i}`),
              name: getPlayerName(i),
              assignedVideoId: vid ? vid.id : null,
              assignedVideoTitle: vid ? vid.title : 'No video assigned',
              channelName: vid ? vid.channelName : 'Not Connected',
              status: 'Waiting',
              durationSeconds: vid?.durationSeconds || 0,
              currentSeconds: 0,
              progressPercent: 0,
              playbackMode: updated.playbackMode || 'Built-in Dashboard Player',
              queueIndex: 0,
              completedCount: 0,
              failedCount: 0,
              skippedCount: 0,
              roundsCompleted: 0,
              totalWatchSeconds: 0,
              totalContentSeconds: 0,
              volume: updated.masterVolume,
              isMuted: updated.masterMuted,
              playbackRate: 1,
              assignedProxy: prx
            });
          }
          setPlayers(curr => [...curr, ...added]);
        } else if (count < players.length && count >= 1) {
          setPlayers(curr => curr.slice(0, count));
        }
      }
      return updated;
    });
  };

  const handleStartPlayback = () => {
    if (players.length === 0) {
      setActiveTab('players');
      return;
    }

    const hasAssigned = players.some(p => p.assignedVideoId);
    if (!hasAssigned) {
      if (videos.length > 0) {
        generateAndAssignQueues();
      } else {
        setActiveTab('channels');
        return;
      }
    }

    const enforceProxy = settings.requireProxyToPlay !== false;
    let startedCount = 0;
    let blockedCount = 0;
    const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    lastWallTickRef.current = Date.now();

    setPlayers(prev => prev.map(p => {
      if (enforceProxy && !hasActiveProxyOrVpn(p)) {
        blockedCount += 1;
        sendCommandToPlayerIframes(p.id, 'pauseVideo');
        return {
          ...p,
          status: 'Stopped' as const,
          ytPlayerState: 2,
          proxyBlocked: true,
          stopReason: !p.assignedProxy ? 'No proxy/VPN attached' : 'Attached proxy is offline'
        };
      }
      startedCount += 1;
      sendCommandToPlayerIframes(p.id, 'playVideo');
      syncPlayerAudioAndSpeed(p, settings.masterVolume, settings.masterMuted, settings.preferredQuality);
      return {
        ...p,
        status: 'Playing' as const,
        proxyBlocked: false,
        stopReason: undefined,
        sessionStartTime: p.sessionStartTime || nowStr
      };
    }));

    const msg = blockedCount > 0 && startedCount === 0
      ? `Playback blocked across all ${blockedCount} player(s): no proxy/VPN attached. Attach a proxy first.`
      : blockedCount > 0
      ? `Started ${startedCount} player(s). Skipped ${blockedCount} player(s) without an active proxy/VPN.`
      : `Playback session started in ${settings.playbackMode} mode across ${startedCount} player slot(s).`;

    if (
      startedCount > 0 &&
      (settings.playbackMode === 'Chrome Tabs' || settings.playbackMode === 'Separate Chrome Windows')
    ) {
      const urls = playersRef.current
        .filter(p => !(enforceProxy && !hasActiveProxyOrVpn(p)))
        .map(p => {
          const v = videos.find(vid => vid.id === p.assignedVideoId || vid.videoId === p.assignedVideoId);
          const cleanId = v ? v.videoId : (p.assignedVideoId || '').replace(/^v_/, '');
          return cleanId ? `https://www.youtube.com/watch?v=${cleanId}` : null;
        })
        .filter(Boolean) as string[];
      if (urls.length > 0) {
        window.postMessage(
          {
            source: 'vantage-webapp',
            action: settings.playbackMode === 'Chrome Tabs' ? 'openTabs' : 'openWindows',
            urls
          },
          '*'
        );
      }
    }

    const newEvent: RecentEvent = {
      id: nextUid('e'),
      type: blockedCount > 0 && startedCount === 0 ? 'error' : 'start',
      message: msg,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEvent, ...prev.slice(0, 49)]);
  };

  // Global Controls: Play All, Pause All
  const handlePlayAll = () => {
    if (videos.length > 0 && !players.some(p => p.assignedVideoId)) {
      generateAndAssignQueues();
    }
    const enforceProxy = settings.requireProxyToPlay !== false;
    let startedCount = 0;
    let blockedCount = 0;
    const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    lastWallTickRef.current = Date.now();

    setPlayers(prev => prev.map(p => {
      if (enforceProxy && !hasActiveProxyOrVpn(p)) {
        blockedCount += 1;
        sendCommandToPlayerIframes(p.id, 'pauseVideo');
        return {
          ...p,
          status: 'Stopped',
          ytPlayerState: 2,
          proxyBlocked: true,
          stopReason: !p.assignedProxy ? 'No proxy/VPN attached' : 'Attached proxy is offline'
        };
      }
      startedCount += 1;
      sendCommandToPlayerIframes(p.id, 'playVideo');
      syncPlayerAudioAndSpeed(p, settings.masterVolume, settings.masterMuted, settings.preferredQuality);
      return {
        ...p,
        status: 'Playing',
        proxyBlocked: false,
        stopReason: undefined,
        sessionStartTime: p.sessionStartTime || nowStr
      };
    }));

    const newEv: RecentEvent = {
      id: nextUid('e'),
      type: blockedCount > 0 && startedCount === 0 ? 'error' : 'start',
      message: blockedCount > 0 && startedCount === 0
        ? `Play All blocked: no player slots have an active proxy/VPN attached.`
        : blockedCount > 0
        ? `Play All started ${startedCount} slot(s); ${blockedCount} skipped (no proxy/VPN).`
        : `Global command: Play All executed across ${startedCount} player slots.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev.slice(0, 49)]);
  };

  const handlePauseAll = () => {
    setPlayers(prev => prev.map(p => {
      sendCommandToPlayerIframes(p.id, 'pauseVideo');
      return { ...p, status: 'Stopped', ytPlayerState: 2 };
    }));
    const newEv: RecentEvent = {
      id: nextUid('e'),
      type: 'stopped',
      message: 'Global command: Pause/Stop All executed. Watch-time recording paused.',
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev.slice(0, 49)]);
  };

  const handleTogglePlayerStatus = (playerId: string) => {
    const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    const enforceProxy = settings.requireProxyToPlay !== false;
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const wantsPlay = p.status !== 'Playing';
      if (wantsPlay && enforceProxy && !hasActiveProxyOrVpn(p)) {
        sendCommandToPlayerIframes(p.id, 'pauseVideo');
        const blockedEv: RecentEvent = {
          id: nextUid(`e_${p.id}`),
          type: 'error',
          message: `${p.name} blocked: No VPN/proxy attached. Assign an online proxy in Proxy Manager before playing.`,
          timestamp: new Date().toISOString(),
          timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
        };
        setEvents(evs => [blockedEv, ...evs.slice(0, 49)]);
        return {
          ...p,
          status: 'Stopped',
          ytPlayerState: 2,
          proxyBlocked: true,
          stopReason: !p.assignedProxy ? 'No proxy/VPN attached' : 'Attached proxy is offline'
        };
      }

      const nextStatus = wantsPlay ? 'Playing' : 'Stopped';
      sendCommandToPlayerIframes(p.id, nextStatus === 'Playing' ? 'playVideo' : 'pauseVideo');
      if (nextStatus === 'Playing') {
        syncPlayerAudioAndSpeed(p, settings.masterVolume, settings.masterMuted, settings.preferredQuality);
      }
      const newEv: RecentEvent = {
        id: nextUid(`e_${p.id}`),
        type: nextStatus === 'Playing' ? 'start' : 'stopped',
        message: `${p.name} status changed to ${nextStatus}`,
        timestamp: new Date().toISOString(),
        timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
      };
      setEvents(evs => [newEv, ...evs.slice(0, 49)]);
      return {
        ...p,
        status: nextStatus,
        proxyBlocked: false,
        stopReason: nextStatus === 'Playing' ? undefined : p.stopReason,
        ytPlayerState: nextStatus === 'Playing' ? p.ytPlayerState : 2,
        sessionStartTime: nextStatus === 'Playing' ? (p.sessionStartTime || nowStr) : p.sessionStartTime
      };
    }));
  };

  const handleToggleIncludeVideo = (videoId: string) => {
    setVideos(prev => {
      const target = prev.find(v => v.id === videoId);
      const nextIncluded = target ? !target.included : true;
      if (target) {
        setExcludedVideoIds(exPrev => {
          const exSet = new Set(exPrev);
          if (nextIncluded) exSet.delete(target.videoId);
          else exSet.add(target.videoId);
          return Array.from(exSet);
        });
      }
      return prev.map(v => v.id === videoId ? { ...v, included: nextIncluded } : v);
    });
  };

  const handleSelectAllVideos = (include: boolean, targetIds?: string[]) => {
    const idFilter = targetIds ? new Set(targetIds) : null;
    setVideos(prev => {
      const nextVideos = prev.map(v => {
        if (idFilter && !idFilter.has(v.id)) return v;
        return { ...v, included: include };
      });
      setExcludedVideoIds(
        nextVideos.filter(v => !v.included).map(v => v.videoId)
      );
      return nextVideos;
    });
  };

  const handleAddChannel = async (channelUrl: string, autoAssignBuiltIn = true, autoExpandSlots = true) => {
    const res = await fetch(`/api/youtube/channel?q=${encodeURIComponent(channelUrl)}`);
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to discover channel. Please verify YouTube API key co-configured in Settings.');
    }

    const rawChannel: ConnectedChannel = data.channel;
    const alreadyConnected = channels.some(c => c.id === rawChannel.id);

    const vRes = await fetch(`/api/youtube/videos?playlistId=${rawChannel.uploadsPlaylistId}`);
    const vData = await vRes.json();
    const fetchedVideos: VideoItem[] = vRes.ok && Array.isArray(vData.videos) ? vData.videos : [];

    // Merge into persistent Before/After View Tracker (detects returning channels even after removal)
    const mergeResult = mergeChannelViewSnapshot(viewSnapshots, rawChannel, fetchedVideos, true);
    setViewSnapshots(mergeResult.snapshots);

    const trackedChannel = mergeResult.annotatedChannel;
    const excludedSet = new Set(excludedVideoIds);
    const trackedChannelVideos = mergeResult.annotatedVideos.map(v => ({
      ...v,
      included: !excludedSet.has(v.videoId)
    }));

    const updatedChannels = alreadyConnected
      ? channels.map(c => c.id === trackedChannel.id ? trackedChannel : c)
      : [trackedChannel, ...channels];
    setChannels(updatedChannels);

    const trackedByVideoId = new Map(trackedChannelVideos.map(v => [v.videoId, v]));
    const updatedVideos = [
      ...trackedChannelVideos,
      ...videos.filter(v => !trackedByVideoId.has(v.videoId))
    ];
    setVideos(updatedVideos);

    if (mergeResult.isReturning) {
      setReturningChannelAlert({
        channelId: trackedChannel.id,
        title: trackedChannel.title,
        importCount: mergeResult.channelSnapshot.importCount,
        viewsBefore: mergeResult.channelSnapshot.initialViews,
        viewsAfter: mergeResult.channelSnapshot.latestViews,
        videoBeforeTotal: mergeResult.totalVideoBefore,
        videoAfterTotal: mergeResult.totalVideoAfter
      });
    } else {
      setReturningChannelAlert(null);
    }

    // Always reset watch & playback counters to 0 when loading a new channel
    setHistory([]);
    if (autoAssignBuiltIn && updatedVideos.length > 0) {
      handleAutoAssignAllToBuiltIn(updatedVideos, autoExpandSlots, true);
    } else {
      setPlayers(prev => prev.map(resetPlayerWatchFields));
      if (updatedVideos.length > 0 && players.length > 0) {
        generateAndAssignQueues(updatedVideos, players.map(resetPlayerWatchFields));
      }
    }

    const deltaSign = mergeResult.channelDelta >= 0 ? '+' : '';
    const newEv: RecentEvent = {
      id: nextUid('e'),
      type: 'assigned',
      message: mergeResult.isReturning
        ? `Returning channel "${trackedChannel.title}" (Import #${mergeResult.channelSnapshot.importCount}) — watch timers reset to 0. Views: ${mergeResult.channelSnapshot.initialViews.toLocaleString()} → ${mergeResult.channelSnapshot.latestViews.toLocaleString()} (${deltaSign}${mergeResult.channelDelta.toLocaleString()}).`
        : `Connected channel "${trackedChannel.title}" (${mergeResult.channelSnapshot.initialViews.toLocaleString()} baseline views) and assigned ${updatedVideos.length} videos — watch timers reset to 0.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev.slice(0, 49)]);
  };

  const handleRemoveChannel = (channelId: string) => {
    const chToRemove = channels.find(c => c.id === channelId);
    setChannels(prev => prev.filter(c => c.id !== channelId));
    if (chToRemove) {
      setVideos(prev => prev.filter(v => v.channelId !== channelId && v.channelName !== chToRemove.title));
    }
  };

  const handleRefreshChannel = async (channelId: string) => {
    const ch = channels.find(c => c.id === channelId);
    if (!ch) return;

    try {
      const chRes = await fetch(`/api/youtube/channel?q=${encodeURIComponent(ch.id)}`);
      const chData = await chRes.json();
      const freshChannel: ConnectedChannel = chRes.ok && chData.channel ? chData.channel : ch;

      const vRes = await fetch(`/api/youtube/videos?playlistId=${ch.uploadsPlaylistId}`);
      const vData = await vRes.json();
      const fetchedVideos: VideoItem[] = vRes.ok && Array.isArray(vData.videos)
        ? vData.videos
        : videos.filter(v => v.channelId === ch.id || v.channelName === ch.title);

      const mergeResult = mergeChannelViewSnapshot(viewSnapshots, freshChannel, fetchedVideos, false);
      setViewSnapshots(mergeResult.snapshots);

      setChannels(prev => prev.map(c => c.id === channelId ? mergeResult.annotatedChannel : c));

      const excludedSet = new Set(excludedVideoIds);
      const annotatedWithSavedSelection = mergeResult.annotatedVideos.map(v => ({
        ...v,
        included: !excludedSet.has(v.videoId)
      }));

      const updatedByVideoId = new Map(annotatedWithSavedSelection.map(v => [v.videoId, v]));
      const mergedVideosList = [
        ...annotatedWithSavedSelection,
        ...videos.filter(v => !updatedByVideoId.has(v.videoId) && v.channelId !== channelId && v.channelName !== ch.title)
      ];
      setVideos(mergedVideosList);
      generateAndAssignQueues(mergedVideosList, players);

      const deltaSign = mergeResult.channelDelta >= 0 ? '+' : '';
      const newEv: RecentEvent = {
        id: nextUid('e'),
        type: 'assigned',
        message: `Synced "${mergeResult.annotatedChannel.title}" live views — Before: ${mergeResult.channelSnapshot.initialViews.toLocaleString()} → After: ${mergeResult.channelSnapshot.latestViews.toLocaleString()} (${deltaSign}${mergeResult.channelDelta.toLocaleString()}).`,
        timestamp: new Date().toISOString(),
        timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
      };
      setEvents(prev => [newEv, ...prev.slice(0, 49)]);
    } catch (err: any) {
      console.error('Channel synchronization error:', err);
      alert(err.message || 'Channel synchronization failed.');
    }
  };

  const handleResetChannelBaseline = (channelId: string) => {
    const next = resetBaselineSnapshot(viewSnapshots, channelId);
    setViewSnapshots(next);
    const snap = next[channelId];
    if (snap) {
      setChannels(prev => prev.map(c => c.id === channelId ? { ...c, initialViewCount: snap.initialViews } : c));
      setVideos(prev => prev.map(v => {
        const vSnap = snap.videoSnapshots[v.videoId];
        return vSnap ? { ...v, initialViewCount: vSnap.initialViews } : v;
      }));
    }
  };

  const handleDeleteChannelSnapshot = (channelId: string) => {
    const next = deleteChannelSnapshot(viewSnapshots, channelId);
    setViewSnapshots(next);
  };

  const handleRefreshAll = () => {
    const newEv: RecentEvent = {
      id: nextUid('e'),
      type: 'start',
      message: 'System telemetry refreshed.',
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev.slice(0, 49)]);
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] flex font-sans antialiased text-slate-900">
      {/* Sidebar Navigation */}
      <Sidebar 
        activeTab={activeTab} 
        setActiveTab={setActiveTab} 
        mobileOpen={mobileOpen} 
        setMobileOpen={setMobileOpen}
        liveStreamActive={liveConfig.isActive && Boolean(liveConfig.videoId)}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <Header 
          title={
            activeTab === 'overview' ? 'Vantage Play Dashboard' :
            activeTab === 'livestream' ? 'Concurrent Live Stream' :
            activeTab === 'channels' ? 'Channel Library' :
            activeTab === 'players' ? 'Player Manager' :
            activeTab === 'proxies' ? 'Proxy Manager' :
            activeTab === 'queue' ? 'Video Queue' :
            activeTab === 'history' ? 'Playback History' :
            activeTab === 'reports' ? 'Playback Reports' :
            activeTab === 'downloads' ? 'Downloads Center' : 'Application Settings'
          }
          subtitle={
            activeTab === 'overview' ? 'Control and monitor your multi-player video playback.' :
            activeTab === 'livestream' ? 'Run real-time concurrent YouTube live stream watchers continuously without stopping.' :
            activeTab === 'channels' ? 'Manage discovered videos and channel connections.' :
            activeTab === 'players' ? 'Configure player slots, Chrome tabs, and window instances.' :
            activeTab === 'proxies' ? 'Upload, manage, and assign proxies across active player slots.' :
            activeTab === 'queue' ? 'Manage individual player queues and random rotation.' :
            activeTab === 'history' ? 'Review session logs, duration, and completion statuses.' :
            activeTab === 'reports' ? 'Analyze watch time and performance metrics.' :
            activeTab === 'downloads' ? 'All desktop launchers, portable profile manager, and Chrome extensions in one place.' : 'Adjust global preferences and account settings.'
          }
          onRefresh={handleRefreshAll}
          setMobileOpen={setMobileOpen}
        />

        <main className="flex-1 p-5 lg:p-7 max-w-[1440px] w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewDashboard 
              players={players}
              videos={videos}
              proxies={proxies}
              events={events}
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              onStartPlayback={handleStartPlayback}
              onPlayAll={handlePlayAll}
              onPauseAll={handlePauseAll}
              onTogglePlayerStatus={handleTogglePlayerStatus}
              onNavigateTab={setActiveTab}
              onRotateAll={handleRotateAllPlayersToNext}
              onRotatePlayer={(id) => handleRotatePlayerToNext(id, true)}
              onResetRounds={handleResetRounds}
              onResetWatchTimers={() => handleResetWatchTimers()}
              onMasterVolumeChange={handleMasterVolumeChange}
              onMasterMuteToggle={handleMasterMuteToggle}
              onPlayerVolumeChange={handlePlayerVolumeChange}
              onPlayerMuteToggle={handlePlayerMuteToggle}
              onSetPlayerSpeed={handleSetPlayerSpeed}
              onRandomizePlayerSpeed={handleRandomizePlayerSpeed}
              onSetAllSpeed={handleSetAllSpeed}
              onRandomizeAllSpeeds={handleRandomizeAllSpeeds}
            />
          )}

          {(activeTab === 'livestream' || Boolean(liveConfig.videoId)) && (
            <div className={activeTab === 'livestream' ? 'block' : 'hidden'}>
              <LiveStreamView
                config={liveConfig}
                viewers={liveViewers}
                proxies={proxies}
                settings={settings}
                onUpdateConfig={setLiveConfig}
                onUpdateViewers={setLiveViewers}
                onLoadLiveStream={handleLoadLiveStream}
                onResetWatchTime={handleResetLiveWatchTime}
                onNavigateTab={setActiveTab}
              />
            </div>
          )}

          {activeTab === 'channels' && (
            <ChannelLibraryView 
              videos={videos}
              channels={channels}
              playerCount={players.length}
              viewSnapshots={viewSnapshots}
              returningAlert={returningChannelAlert}
              onDismissReturningAlert={() => setReturningChannelAlert(null)}
              onToggleInclude={handleToggleIncludeVideo}
              onSelectAll={handleSelectAllVideos}
              onAddChannel={handleAddChannel}
              onLoadSingleVideo={handleLoadSingleVideo}
              onRemoveChannel={handleRemoveChannel}
              onRefreshChannel={handleRefreshChannel}
              onResetBaseline={handleResetChannelBaseline}
              onDeleteSnapshot={handleDeleteChannelSnapshot}
              onAutoAssignAllToBuiltIn={() => handleAutoAssignAllToBuiltIn()}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === 'players' && (
            <PlayerManagerView 
              players={players}
              videos={videos}
              settings={settings}
              proxies={proxies}
              onUpdatePlayers={setPlayers}
              onTogglePlayerStatus={handleTogglePlayerStatus}
              onNavigateTab={setActiveTab}
              onPlayAll={handlePlayAll}
              onPauseAll={handlePauseAll}
              onRotatePlayer={(id) => handleRotatePlayerToNext(id, true)}
              onRotateAll={handleRotateAllPlayersToNext}
              onResetRounds={handleResetRounds}
              onUpdateSettings={handleUpdateSettings}
              onMasterVolumeChange={handleMasterVolumeChange}
              onMasterMuteToggle={handleMasterMuteToggle}
              onPlayerVolumeChange={handlePlayerVolumeChange}
              onPlayerMuteToggle={handlePlayerMuteToggle}
              onSetPlayerSpeed={handleSetPlayerSpeed}
              onRandomizePlayerSpeed={handleRandomizePlayerSpeed}
              onSetAllSpeed={handleSetAllSpeed}
              onRandomizeAllSpeeds={handleRandomizeAllSpeeds}
            />
          )}

          {activeTab === 'proxies' && (
            <ProxyManagerView 
              players={players}
              proxies={proxies}
              settings={settings}
              onUpdateProxies={setProxies}
              onUpdatePlayers={setPlayers}
              onUpdateSettings={handleUpdateSettings}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === 'queue' && (
            <QueueView 
              players={players}
              videos={videos}
              settings={settings}
              playerQueues={playerQueues}
              onGenerateQueue={generateAndAssignQueues}
              onShuffleQueue={handleShuffleQueue}
              onSkipVideo={handleSkipVideo}
              onRetryVideo={handleRetryVideo}
              onClearQueue={handleClearQueue}
              onResetRotation={handleResetRotation}
            />
          )}

          {activeTab === 'history' && (
            <PlaybackHistoryView history={history} />
          )}

          {activeTab === 'reports' && (
            <ReportsView 
              players={players}
              videos={videos}
              history={history}
            />
          )}

          {activeTab === 'downloads' && (
            <DownloadsView
              proxies={proxies}
              liveConfig={liveConfig}
              playerCount={players.length}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView 
              settings={settings}
              players={players}
              channels={channels}
              onUpdateSettings={handleUpdateSettings}
            />
          )}
        </main>
      </div>
    </div>
  );
}
