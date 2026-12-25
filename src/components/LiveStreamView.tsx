import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Radio,
  Play,
  Square,
  RefreshCw,
  Volume2,
  VolumeX,
  Users,
  Clock,
  Globe,
  AlertTriangle,
  ShieldAlert,
  Loader2,
  Maximize2,
  X,
  RotateCcw,
  FastForward,
  CheckCircle2,
  Activity,
  Download,
  Copy,
  ExternalLink,
  Terminal
} from 'lucide-react';
import { AppSettings, LiveStreamConfig, LiveViewerSlot, PreferredQuality, ProxyItem } from '../types';
import {
  formatYtQualityBadge,
  mapPreferredQualityToYt,
  postYouTubeCommand,
  registerYouTubeListeners,
  syncQualityToWindow
} from '../utils/youtubeControl';
import { buildDesktopProxyLauncherScript } from '../utils/desktopProxyLauncher';

function formatTotalSeconds(totalSecs: number): string {
  const s = Math.max(0, Math.floor(totalSecs));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

interface LiveStreamViewProps {
  config: LiveStreamConfig;
  viewers: LiveViewerSlot[];
  proxies: ProxyItem[];
  settings: AppSettings;
  onUpdateConfig: React.Dispatch<React.SetStateAction<LiveStreamConfig>>;
  onUpdateViewers: React.Dispatch<React.SetStateAction<LiveViewerSlot[]>>;
  onLoadLiveStream: (url: string, slotCount: number) => Promise<void>;
  onResetWatchTime: () => void;
  onNavigateTab?: (tab: string) => void;
}

interface LiveIframeCardProps {
  viewer: LiveViewerSlot;
  videoId: string;
  title: string;
  quality: PreferredQuality;
  isActive: boolean;
  slotIndex: number;
  onToggleMute: (id: string) => void;
  onVolumeChange: (id: string, volume: number) => void;
  onJumpToLive: (id: string) => void;
  onReconnect: (id: string) => void;
  onExpand: (id: string) => void;
  sendToViewer: (id: string, func: string, args?: unknown[]) => void;
  applyViewerAudioQuality: (win: Window | null | undefined, viewer: LiveViewerSlot) => void;
}

const LiveIframeCard: React.FC<LiveIframeCardProps> = ({
  viewer,
  videoId,
  title,
  quality,
  isActive,
  slotIndex,
  onToggleMute,
  onVolumeChange,
  onJumpToLive,
  onReconnect,
  onExpand,
  sendToViewer,
  applyViewerAudioQuality
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const lastQualityRef = useRef<PreferredQuality>(quality);
  const initialDelayMs = slotIndex < 4 ? 0 : Math.min(2400, (slotIndex - 3) * 90);
  const [mountIframe, setMountIframe] = useState<boolean>(initialDelayMs === 0);
  const [iframeLoaded, setIframeLoaded] = useState<boolean>(false);
  const [showTapToWatch, setShowTapToWatch] = useState<boolean>(false);

  useEffect(() => {
    setIframeLoaded(false);
    setShowTapToWatch(false);
    if (initialDelayMs === 0) {
      setMountIframe(true);
      return;
    }
    setMountIframe(false);
    const t = setTimeout(() => setMountIframe(true), initialDelayMs);
    return () => clearTimeout(t);
  }, [viewer.id, videoId, initialDelayMs]);

  useEffect(() => {
    if (lastQualityRef.current === quality) return;
    lastQualityRef.current = quality;
    const win = iframeRef.current?.contentWindow;
    if (win && iframeLoaded) {
      syncQualityToWindow(win, quality);
    }
  }, [quality, iframeLoaded]);

  useEffect(() => {
    if (!isActive || viewer.ytPlayerState === 1 || viewer.proxyBlocked || viewer.status === 'Error') {
      setShowTapToWatch(false);
      return;
    }
    const timer = setTimeout(() => {
      if (isActive && viewer.ytPlayerState !== 1 && !viewer.proxyBlocked && viewer.status !== 'Error') {
        setShowTapToWatch(true);
      }
    }, 4000);
    return () => clearTimeout(timer);
  }, [isActive, viewer.ytPlayerState, viewer.proxyBlocked, viewer.status]);

  const stableSrc = useMemo(() => {
    const origin = typeof window !== 'undefined' ? encodeURIComponent(window.location.origin) : '';
    const ytQ = mapPreferredQualityToYt(quality);
    const vqParam = ytQ !== 'default' ? `&vq=${ytQ}` : '';
    const initialAuto = isActive && !viewer.proxyBlocked ? 1 : 0;
    const initialMute = viewer.isMuted ? 1 : 0;
    return `https://www.youtube.com/embed/${videoId}?autoplay=${initialAuto}&enablejsapi=1&origin=${origin}&mute=${initialMute}&playsinline=1&iv_load_policy=3&modestbranding=1&rel=0${vqParam}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer.id, videoId]);

  const isStreaming = viewer.ytPlayerState === 1;
  const keepPoster = !iframeLoaded || (isActive && !isStreaming && viewer.ytPlayerState !== 3);
  const posterUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  const statusBadge = (() => {
    if (viewer.proxyBlocked) {
      return { text: 'No Proxy', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/30' };
    }
    switch (viewer.status) {
      case 'Watching':
        return { text: 'LIVE WATCHING', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' };
      case 'Buffering':
        return { text: 'Buffering', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/30' };
      case 'Connecting':
        return { text: 'Connecting', cls: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30' };
      case 'Error':
        return { text: 'Error', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/40' };
      case 'Paused':
        return { text: 'Paused', cls: 'bg-slate-700 text-slate-300 border-slate-600' };
      default:
        return { text: 'Stopped', cls: 'bg-slate-800 text-slate-400 border-slate-700' };
    }
  })();

  const handleManualWatch = () => {
    const win = iframeRef.current?.contentWindow;
    registerYouTubeListeners(win, viewer.id);
    applyViewerAudioQuality(win, viewer);
    postYouTubeCommand(win, 'setPlaybackRate', [1]);
    postYouTubeCommand(win, 'playVideo', []);
    setShowTapToWatch(false);
  };

  return (
    <div className="bg-[#0b172a] border border-slate-800 rounded-2xl overflow-hidden shadow-md flex flex-col">
      {/* Top Viewer Bar */}
      <div className="px-3.5 py-2.5 bg-[#091220] border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center space-x-2 min-w-0">
          <span className="text-xs font-extrabold text-cyan-300 shrink-0">{viewer.name}</span>
          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md border inline-flex items-center space-x-1 shrink-0 ${statusBadge.cls}`}>
            {viewer.status === 'Watching' && !viewer.proxyBlocked && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            )}
            <span>{statusBadge.text}</span>
          </span>
          <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 shrink-0">
            {viewer.actualQuality || (quality === 'Auto' ? 'Auto' : quality.split(' ')[0])}
          </span>
        </div>

        <div className="flex items-center space-x-1.5 min-w-0">
          {viewer.assignedProxy && viewer.assignedProxy.status !== 'offline' ? (
            <span
              title={`${viewer.assignedProxy.type || 'HTTP'} · ${viewer.assignedProxy.host}:${viewer.assignedProxy.port}`}
              className="text-[10px] font-mono px-2 py-0.5 rounded bg-teal-950/70 text-teal-300 border border-teal-800/60 truncate max-w-[140px]"
            >
              [{viewer.assignedProxy.type || 'HTTP'}] {viewer.assignedProxy.host}:{viewer.assignedProxy.port}
            </span>
          ) : (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-950/60 text-amber-300 border border-amber-800/50">
              Direct / No Proxy
            </span>
          )}
        </div>
      </div>

      {/* Live Video Frame */}
      <div className="relative aspect-video bg-slate-950 overflow-hidden">
        {mountIframe && (
          <iframe
            ref={iframeRef}
            id={`yt-live-${viewer.id}`}
            data-live-viewer-id={viewer.id}
            src={stableSrc}
            title={`${title} — ${viewer.name}`}
            className="relative z-0 w-full h-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
            onLoad={(e) => {
              setIframeLoaded(true);
              const win = e.currentTarget.contentWindow;
              const syncFrame = () => {
                registerYouTubeListeners(win, viewer.id);
                applyViewerAudioQuality(win, viewer);
                postYouTubeCommand(win, 'setPlaybackRate', [1]);
                if (isActive && !viewer.proxyBlocked) {
                  postYouTubeCommand(win, 'playVideo', []);
                } else {
                  postYouTubeCommand(win, 'pauseVideo', []);
                }
              };
              syncFrame();
              setTimeout(syncFrame, 600);
              setTimeout(syncFrame, 1800);
            }}
          />
        )}

        {/* Poster before iframe boots or while connecting */}
        <img
          src={posterUrl}
          alt={title}
          loading="eager"
          className={`absolute inset-0 z-10 w-full h-full object-cover transition-opacity duration-300 pointer-events-none ${
            !iframeLoaded ? 'opacity-90' : keepPoster ? 'opacity-50' : 'opacity-0'
          }`}
        />

        {/* Proxy Blocked Overlay */}
        {viewer.proxyBlocked && (
          <div className="absolute inset-0 z-30 bg-slate-950/85 backdrop-blur-2xs flex flex-col items-center justify-center text-center px-4">
            <ShieldAlert className="w-7 h-7 text-amber-400 mb-1.5" />
            <p className="text-xs font-extrabold text-amber-300">Proxy / VPN Required</p>
            <p className="text-[10px] text-slate-300 mt-0.5 max-w-[240px]">
              {viewer.stopReason || 'Waiting for an active proxy/VPN assignment.'}
            </p>
          </div>
        )}

        {/* Error Overlay */}
        {!viewer.proxyBlocked && viewer.status === 'Error' && (
          <div className="absolute inset-0 z-30 bg-rose-950/85 backdrop-blur-2xs flex flex-col items-center justify-center text-center px-4">
            <AlertTriangle className="w-7 h-7 text-rose-400 mb-1.5" />
            <p className="text-xs font-extrabold text-rose-200">Live Stream Error</p>
            <p className="text-[10px] text-rose-300 mt-0.5 max-w-[240px]">
              {viewer.stopReason || 'Unable to stream this broadcast.'}
            </p>
            {(viewer.stopReason || '').toLowerCase().includes('embed disabled') && (
              <p className="text-[9px] text-rose-200/80 mt-1 max-w-[240px]">
                Turn on &ldquo;Allow embedding&rdquo; in YouTube Studio Live Control Room.
              </p>
            )}
          </div>
        )}

        {/* Non-blocking Connecting / One-tap Live start bar */}
        {!viewer.proxyBlocked && viewer.status !== 'Error' && keepPoster && (
          <div className="absolute inset-x-0 bottom-0 z-20 p-2 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-between gap-2 pointer-events-none">
            <div className="flex items-center space-x-1.5 min-w-0">
              {isActive ? (
                <Loader2 className="w-3.5 h-3.5 text-rose-400 animate-spin shrink-0" />
              ) : (
                <Radio className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              )}
              <span className="text-[10px] font-semibold text-white truncate">
                {!isActive
                  ? 'Ready — click Launch / Start Live'
                  : !iframeLoaded
                  ? 'Loading live stream player...'
                  : 'Joining real-time broadcast...'}
              </span>
            </div>
            {showTapToWatch && isActive && (
              <button
                type="button"
                onClick={handleManualWatch}
                className="pointer-events-auto bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-bold px-2.5 py-1 rounded-lg flex items-center space-x-1 shadow-sm shrink-0"
              >
                <Play className="w-2.5 h-2.5 fill-white" />
                <span>Watch Live</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Viewer Controls Footer */}
      <div className="px-3.5 py-2.5 bg-[#0d1c33] border-t border-slate-800/80 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center space-x-2">
          <button
            type="button"
            onClick={() => onToggleMute(viewer.id)}
            className={`p-1.5 rounded-lg border text-xs transition-colors ${
              viewer.isMuted
                ? 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
                : 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
            }`}
            title={viewer.isMuted ? 'Unmute this viewer' : 'Mute this viewer'}
          >
            {viewer.isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <input
            type="range"
            min={0}
            max={100}
            value={viewer.volume}
            onChange={(e) => onVolumeChange(viewer.id, Number(e.target.value))}
            className="w-16 accent-cyan-400 cursor-pointer"
            aria-label={`${viewer.name} volume`}
          />
          <span className="text-[11px] font-mono text-slate-300 tabular-nums">
            {formatTotalSeconds(viewer.watchSeconds)}
          </span>
        </div>

        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={() => {
              onJumpToLive(viewer.id);
              sendToViewer(viewer.id, 'setPlaybackRate', [1]);
            }}
            className="bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-bold px-2 py-1 rounded-lg flex items-center space-x-1"
            title="Sync straight to the real-time live edge"
          >
            <FastForward className="w-3 h-3 text-rose-400" />
            <span>Live Edge</span>
          </button>
          <button
            type="button"
            onClick={() => onReconnect(viewer.id)}
            className="bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-bold p-1.5 rounded-lg"
            title="Keep watching / reconnect live player"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onExpand(viewer.id)}
            className="bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 p-1.5 rounded-lg"
            title="Expand theater preview"
          >
            <Maximize2 className="w-3 h-3" />
          </button>
        </div>
      </div>
    </div>
  );
};

export const LiveStreamView: React.FC<LiveStreamViewProps> = ({
  config,
  viewers,
  proxies,
  settings,
  onUpdateConfig,
  onUpdateViewers,
  onLoadLiveStream,
  onResetWatchTime,
  onNavigateTab
}) => {
  const [urlInput, setUrlInput] = useState<string>(config.streamUrl || '');
  const [slotInput, setSlotInput] = useState<number>(config.concurrentSlots || 10);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [expandedViewerId, setExpandedViewerId] = useState<string | null>(null);
  const [isRefreshingStats, setIsRefreshingStats] = useState<boolean>(false);
  const [copiedCmd, setCopiedCmd] = useState<'proxy' | 'existing' | null>(null);
  const lastUnmuteAttemptRef = useRef<Record<string, number>>({});

  useEffect(() => {
    if (config.streamUrl && !urlInput) {
      setUrlInput(config.streamUrl);
    }
    setSlotInput(config.concurrentSlots || 10);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.streamUrl, config.concurrentSlots]);

  const sendToViewer = (viewerId: string, func: string, args: unknown[] = []) => {
    if (typeof document === 'undefined') return;
    const frames = document.querySelectorAll<HTMLIFrameElement>(`iframe[data-live-viewer-id="${viewerId}"]`);
    frames.forEach(frame => {
      registerYouTubeListeners(frame.contentWindow, viewerId);
      postYouTubeCommand(frame.contentWindow, func, args);
    });
  };

  const applyViewerAudioQuality = (win: Window | null | undefined, v: LiveViewerSlot) => {
    if (!win) return;
    if (v.isMuted) {
      postYouTubeCommand(win, 'mute', []);
    } else {
      postYouTubeCommand(win, 'unMute', []);
      postYouTubeCommand(win, 'setVolume', [Math.max(0, Math.min(100, Math.round(v.volume)))]);
    }
    postYouTubeCommand(win, 'setPlaybackRate', [1]);
    syncQualityToWindow(win, config.quality);
  };

  const activeProxyPool = useMemo(() => {
    const base = proxies.filter(p => p.status !== 'offline');
    if (!settings.preferredProxyType || settings.preferredProxyType === 'ALL') return base;
    return base.filter(p => (p.type || 'HTTP') === settings.preferredProxyType);
  }, [proxies, settings.preferredProxyType]);

  // Listen for YouTube IFrame API events specifically for data-live-viewer-id iframes
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (
        typeof event.origin === 'string' &&
        !event.origin.includes('youtube.com') &&
        !event.origin.includes('youtube-nocookie.com')
      ) {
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

      const frames = document.querySelectorAll<HTMLIFrameElement>('iframe[data-live-viewer-id]');
      let targetId: string | null = null;
      frames.forEach(frame => {
        if (frame.contentWindow === event.source) {
          targetId = frame.getAttribute('data-live-viewer-id');
        }
      });
      if (!targetId) return;

      if (payload.event === 'onError') {
        const errCode = payload.info;
        const reason =
          errCode === 2 ? 'Invalid stream ID' :
          errCode === 5 ? 'HTML5 player error' :
          errCode === 100 ? 'Stream unavailable or ended' :
          errCode === 101 || errCode === 150 ? 'Embed disabled by owner' :
          `Stream error (${String(errCode)})`;

        sendToViewer(targetId, 'pauseVideo', []);
        onUpdateViewers(prev =>
          prev.map(v =>
            v.id === targetId
              ? { ...v, status: 'Error', ytPlayerState: -1, stopReason: reason }
              : v
          )
        );
        return;
      }

      if (payload.event === 'onPlaybackQualityChange' && typeof payload.info === 'string') {
        const badge = formatYtQualityBadge(payload.info);
        if (badge) {
          onUpdateViewers(prev =>
            prev.map(v => (v.id === targetId ? { ...v, actualQuality: badge } : v))
          );
        }
      }

      // Live stream must NEVER stay fast-forwarded; lock back to 1x real time
      if (payload.event === 'onPlaybackRateChange' && typeof payload.info === 'number' && payload.info !== 1) {
        sendToViewer(targetId, 'setPlaybackRate', [1]);
      }

      if (payload.event === 'onStateChange' && typeof payload.info === 'number') {
        const ytState = payload.info;
        const now = Date.now();
        onUpdateViewers(prev =>
          prev.map(v => {
            if (v.id !== targetId) return v;
            if (v.proxyBlocked) {
              if (ytState === 1 || ytState === 3) sendToViewer(targetId!, 'pauseVideo', []);
              return v;
            }
            const nextStatus: LiveViewerSlot['status'] =
              ytState === 1 ? 'Watching' :
              ytState === 3 ? 'Buffering' :
              ytState === 2 ? 'Paused' :
              ytState === 0 ? 'Connecting' :
              'Connecting';
            return {
              ...v,
              ytPlayerState: ytState,
              ytSyncVerified: true,
              status: v.status === 'Error' ? 'Error' : nextStatus,
              lastStateChangeAt: now
            };
          })
        );

        // If Chrome Autoplay Policy paused playback right after an unMute attempt, re-mute and keep playing live
        if (ytState === 2 && config.isActive && config.keepWatchingLive) {
          const unmutedAt = lastUnmuteAttemptRef.current[targetId] || 0;
          if (now - unmutedAt < 3000) {
            delete lastUnmuteAttemptRef.current[targetId];
            sendToViewer(targetId, 'mute', []);
            onUpdateViewers(prev => prev.map(v => (v.id === targetId ? { ...v, isMuted: true } : v)));
          }
          sendToViewer(targetId, 'setPlaybackRate', [1]);
          sendToViewer(targetId, 'playVideo', []);
        } else if (ytState === 0 && config.isActive && config.keepWatchingLive) {
          sendToViewer(targetId, 'setPlaybackRate', [1]);
          sendToViewer(targetId, 'playVideo', []);
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [config.isActive, config.keepWatchingLive, onUpdateViewers]);

  // Real-time 1s watch timer + Keep-Watching live watchdog every 4s
  const tickCounterRef = useRef<number>(0);
  useEffect(() => {
    if (!config.isActive || !config.videoId) return;

    const interval = setInterval(() => {
      tickCounterRef.current += 1;
      const runWatchdog = config.keepWatchingLive && tickCounterRef.current % 4 === 0;
      const now = Date.now();

      onUpdateViewers(prev =>
        prev.map(v => {
          const hasProxy = Boolean(v.assignedProxy && v.assignedProxy.host && v.assignedProxy.port && v.assignedProxy.status !== 'offline');
          if (config.requireProxy && !hasProxy) {
            if (v.ytPlayerState === 1) sendToViewer(v.id, 'pauseVideo', []);
            return {
              ...v,
              proxyBlocked: true,
              status: 'Stopped',
              stopReason: 'No active proxy/VPN assigned to this live viewer.'
            };
          }

          if (v.status === 'Error') return v;

          if (runWatchdog && !v.proxyBlocked) {
            const stuckConnecting =
              (v.ytPlayerState === -1 || v.ytPlayerState === 5 || v.ytPlayerState === undefined) &&
              now - (v.lastStateChangeAt || 0) > 4500;
            const pausedOrEnded = v.ytPlayerState === 2 || v.ytPlayerState === 0;
            if (pausedOrEnded || stuckConnecting) {
              sendToViewer(v.id, 'setPlaybackRate', [1]);
              sendToViewer(v.id, 'playVideo', []);
            }
          }

          const isActivelyWatching = !v.proxyBlocked && v.ytPlayerState === 1;
          return {
            ...v,
            proxyBlocked: false,
            watchSeconds: isActivelyWatching ? v.watchSeconds + 1 : v.watchSeconds
          };
        })
      );
    }, 1000);

    return () => clearInterval(interval);
  }, [config.isActive, config.videoId, config.keepWatchingLive, config.requireProxy, onUpdateViewers]);

  // Periodically poll live viewer stats every 60s when stream is active
  const refreshLiveStats = async () => {
    if (!config.videoId) return;
    setIsRefreshingStats(true);
    try {
      const r = await fetch(`/api/youtube/live-stats?videoId=${encodeURIComponent(config.videoId)}`);
      const d = await r.json();
      if (r.ok && d.hasApiKey) {
        onUpdateConfig(prev => ({
          ...prev,
          title: d.title || prev.title,
          channelName: d.channelName || prev.channelName,
          liveBroadcastContent: d.liveBroadcastContent || prev.liveBroadcastContent,
          concurrentViewersOnline: d.concurrentViewers ?? prev.concurrentViewersOnline
        }));
      }
    } catch {
      // Ignore silent background telemetry error
    } finally {
      setIsRefreshingStats(false);
    }
  };

  useEffect(() => {
    if (!config.isActive || !config.videoId) return;
    const initialCheck = setTimeout(() => {
      refreshLiveStats();
    }, 5000);
    const poll = setInterval(() => {
      refreshLiveStats();
    }, 30000);
    return () => {
      clearTimeout(initialCheck);
      clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.isActive, config.videoId]);

  const handleSubmitStream = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    const clampedSlots = Math.max(1, Math.min(50, Number(slotInput) || 10));
    setIsLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await onLoadLiveStream(urlInput.trim(), clampedSlots);
      setSuccessMsg(`Live stream launched across ${clampedSlots} concurrent real-time viewers.`);
    } catch (err: any) {
      setErrorMsg(err.message || 'Could not load live stream link.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleTogglePlayStopAll = () => {
    const nextActive = !config.isActive;
    onUpdateConfig(prev => ({
      ...prev,
      isActive: nextActive,
      startedAt: nextActive ? (prev.startedAt || new Date().toISOString()) : prev.startedAt
    }));

    if (nextActive) {
      viewers.forEach(v => {
        if (config.requireProxy && (!v.assignedProxy || v.assignedProxy.status === 'offline')) return;
        sendToViewer(v.id, 'setPlaybackRate', [1]);
        sendToViewer(v.id, 'playVideo', []);
      });
      onUpdateViewers(prev =>
        prev.map(v =>
          v.status === 'Error' || (config.requireProxy && (!v.assignedProxy || v.assignedProxy.status === 'offline'))
            ? v
            : { ...v, status: 'Connecting', lastStateChangeAt: Date.now() }
        )
      );
    } else {
      viewers.forEach(v => sendToViewer(v.id, 'pauseVideo', []));
      onUpdateViewers(prev =>
        prev.map(v => (v.status === 'Error' ? v : { ...v, status: 'Stopped', ytPlayerState: 2 }))
      );
    }
  };

  const handleSyncAllToLiveEdge = () => {
    viewers.forEach(v => {
      if (v.proxyBlocked || v.status === 'Error') return;
      sendToViewer(v.id, 'seekTo', [999999999, true]);
      sendToViewer(v.id, 'setPlaybackRate', [1]);
      sendToViewer(v.id, 'playVideo', []);
    });
    setSuccessMsg('Synced all concurrent viewers straight to the live broadcast edge.');
    setTimeout(() => setSuccessMsg(null), 3500);
  };

  const handleJumpSingleToLive = (id: string) => {
    sendToViewer(id, 'seekTo', [999999999, true]);
    sendToViewer(id, 'setPlaybackRate', [1]);
    sendToViewer(id, 'playVideo', []);
  };

  const handleReconnectViewer = (id: string) => {
    const v = viewers.find(x => x.id === id);
    if (!v) return;
    if (config.videoId) {
      sendToViewer(id, 'loadVideoById', [{
        videoId: config.videoId,
        suggestedQuality: mapPreferredQualityToYt(config.quality)
      }]);
      sendToViewer(id, 'setPlaybackRate', [1]);
      sendToViewer(id, 'seekTo', [999999999, true]);
    } else {
      sendToViewer(id, 'playVideo', []);
    }
  };

  const handleMasterMuteToggle = () => {
    const nextMuted = !config.masterMuted;
    const now = Date.now();
    onUpdateConfig(prev => ({ ...prev, masterMuted: nextMuted }));
    onUpdateViewers(prev => prev.map(v => ({ ...v, isMuted: nextMuted })));
    viewers.forEach(v => {
      if (nextMuted) {
        sendToViewer(v.id, 'mute', []);
      } else {
        lastUnmuteAttemptRef.current[v.id] = now;
        sendToViewer(v.id, 'unMute', []);
        sendToViewer(v.id, 'setVolume', [Math.max(0, Math.min(100, Math.round(config.masterVolume)))]);
      }
    });
  };

  const handleMasterVolumeChange = (vol: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(vol)));
    const now = Date.now();
    onUpdateConfig(prev => ({ ...prev, masterVolume: clamped, masterMuted: false }));
    onUpdateViewers(prev => prev.map(v => ({ ...v, volume: clamped, isMuted: false })));
    viewers.forEach(v => {
      lastUnmuteAttemptRef.current[v.id] = now;
      sendToViewer(v.id, 'unMute', []);
      sendToViewer(v.id, 'setVolume', [clamped]);
    });
  };

  const handleViewerMuteToggle = (id: string) => {
    const now = Date.now();
    onUpdateViewers(prev =>
      prev.map(v => {
        if (v.id !== id) return v;
        const nextMuted = !v.isMuted;
        if (nextMuted) {
          sendToViewer(id, 'mute', []);
        } else {
          lastUnmuteAttemptRef.current[id] = now;
          sendToViewer(id, 'unMute', []);
          sendToViewer(id, 'setVolume', [Math.max(0, Math.min(100, Math.round(v.volume)))]);
        }
        return { ...v, isMuted: nextMuted };
      })
    );
  };

  const handleViewerVolumeChange = (id: string, volume: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    lastUnmuteAttemptRef.current[id] = Date.now();
    onUpdateViewers(prev =>
      prev.map(v => (v.id === id ? { ...v, volume: clamped, isMuted: false } : v))
    );
    sendToViewer(id, 'unMute', []);
    sendToViewer(id, 'setVolume', [clamped]);
  };

  const handleQualityChange = (newQ: PreferredQuality) => {
    onUpdateConfig(prev => ({ ...prev, quality: newQ }));
    const frames = document.querySelectorAll<HTMLIFrameElement>('iframe[data-live-viewer-id]');
    frames.forEach(f => syncQualityToWindow(f.contentWindow, newQ));
  };

  const handleEnableLowAudio = () => {
    handleMasterVolumeChange(5);
    setSuccessMsg('Audio enabled at 5% low volume across all live viewers.');
    setTimeout(() => setSuccessMsg(null), 3500);
  };

  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent);
  const proxyLauncherCmd = isWindows
    ? 'node %USERPROFILE%\\Downloads\\vantage-live-proxy-launcher.mjs'
    : 'node ~/Downloads/vantage-live-proxy-launcher.mjs';
  const existingProfilesCmd = `${proxyLauncherCmd} --existing`;

  const handleDownloadProxyLauncher = () => {
    if (!config.videoId) return;
    const watchUrl = `https://www.youtube.com/watch?v=${config.videoId}`;
    const scriptContent = buildDesktopProxyLauncherScript(
      watchUrl,
      config.title || config.videoId,
      activeProxyPool,
      viewers.length || config.concurrentSlots || 10,
      false
    );
    const blob = new Blob([scriptContent], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'vantage-live-proxy-launcher.mjs';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setSuccessMsg('Downloaded vantage-live-proxy-launcher.mjs — copy either command below to run it.');
  };

  const handleCopyCommand = async (mode: 'proxy' | 'existing') => {
    const cmd = mode === 'existing' ? existingProfilesCmd : proxyLauncherCmd;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(mode);
      setTimeout(() => setCopiedCmd(prev => (prev === mode ? null : prev)), 2500);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const handleOpenLiveTabsViaExtension = () => {
    if (!config.videoId) return;
    const count = Math.max(1, Math.min(25, viewers.length || config.concurrentSlots || 5));
    const watchUrl = `https://www.youtube.com/watch?v=${config.videoId}`;
    const urls = Array.from({ length: count }, () => watchUrl);
    const reqId = `ext_${Date.now()}`;
    let acked = false;

    setErrorMsg(null);
    setSuccessMsg(null);

    const onAck = (event: MessageEvent) => {
      if (event.source !== window || !event.data || event.data.source !== 'vantage-extension') return;
      if (event.data.action === 'openTabsResult' && event.data.requestId === reqId) {
        acked = true;
        window.removeEventListener('message', onAck);
        if (event.data.success) {
          setSuccessMsg(`Opened ${event.data.count || count} live Chrome tab(s) via Extension v1.2.0.`);
        } else {
          setErrorMsg(event.data.error || 'Extension could not open Chrome tabs.');
        }
      }
    };

    window.addEventListener('message', onAck);
    window.postMessage({ source: 'vantage-webapp', action: 'openTabs', urls, requestId: reqId }, '*');

    setTimeout(() => {
      window.removeEventListener('message', onAck);
      if (!acked) {
        setErrorMsg(
          `Chrome Extension did not respond on ${window.location.host}. Click "Download Extension v1.2.0 (.zip)" below, unzip it, and click Reload in chrome://extensions.`
        );
      }
    }, 900);
  };

  const watchingCount = viewers.filter(v => v.status === 'Watching' && !v.proxyBlocked).length;
  const bufferingCount = viewers.filter(v => v.status === 'Buffering').length;
  const totalLiveWatchSeconds = viewers.reduce((acc, v) => acc + (v.watchSeconds || 0), 0);
  const proxyAttachedCount = viewers.filter(v => v.assignedProxy && v.assignedProxy.status !== 'offline').length;
  const expandedViewer = expandedViewerId ? viewers.find(v => v.id === expandedViewerId) || null : null;

  return (
    <div className="space-y-6">
      {/* 1. Live Stream Link & Concurrent Viewer Launcher */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-4">
          <div className="flex items-start space-x-3">
            <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center shrink-0">
              <Radio className={`w-5 h-5 text-rose-600 ${config.isActive && watchingCount > 0 ? 'animate-pulse' : ''}`} />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-lg font-extrabold text-slate-900">Concurrent Real-Time Live Stream</h2>
                {config.videoId && (
                  <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md uppercase tracking-wide ${
                    config.liveBroadcastContent === 'upcoming'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-rose-100 text-rose-700'
                  }`}>
                    {config.liveBroadcastContent === 'upcoming' ? 'UPCOMING LIVE' : 'LIVE STREAM'}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Paste any live stream link below to run concurrent real-time viewers without looping, stopping, or speed overrides.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center space-x-2 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={config.keepWatchingLive}
                onChange={(e) => onUpdateConfig(prev => ({ ...prev, keepWatchingLive: e.target.checked }))}
                className="w-3.5 h-3.5 text-rose-600 rounded border-slate-300"
              />
              <span>Keep Watching Real Time</span>
            </label>

            <label className="inline-flex items-center space-x-2 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={config.requireProxy}
                onChange={(e) => onUpdateConfig(prev => ({ ...prev, requireProxy: e.target.checked }))}
                className="w-3.5 h-3.5 text-rose-600 rounded border-slate-300"
              />
              <span>Require Proxy / VPN</span>
            </label>
          </div>
        </div>

        <form onSubmit={handleSubmitStream} className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
          <div className="lg:col-span-6">
            <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">
              YouTube Live Stream Link or ID
            </label>
            <input
              type="text"
              placeholder="https://www.youtube.com/live/... or https://www.youtube.com/@Channel/live"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">
              Concurrent Viewers
            </label>
            <input
              type="number"
              min={1}
              max={50}
              value={slotInput}
              onChange={(e) => setSlotInput(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">
              Stream Quality
            </label>
            <select
              value={config.quality}
              onChange={(e) => handleQualityChange(e.target.value as PreferredQuality)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-rose-500"
            >
              <option value="144p (Lowest)">144p (Lowest)</option>
              <option value="360p">360p</option>
              <option value="720p">720p</option>
              <option value="Auto">Auto</option>
            </select>
          </div>

          <div className="lg:col-span-2">
            <button
              type="submit"
              disabled={isLoading || !urlInput.trim()}
              className="w-full bg-rose-600 hover:bg-rose-700 disabled:bg-rose-400 text-white font-bold text-xs px-4 py-3 rounded-xl flex items-center justify-center space-x-2 shadow-sm transition-colors"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Connecting...</span>
                </>
              ) : (
                <>
                  <Radio className="w-4 h-4" />
                  <span>Launch Live</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Quick viewer count presets & proxy reminder */}
        <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center flex-wrap gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500 mr-1">Quick Concurrent Count:</span>
            {[5, 10, 15, 20, 30, 50].map(preset => (
              <button
                key={preset}
                type="button"
                onClick={() => setSlotInput(preset)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                  slotInput === preset
                    ? 'bg-rose-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {preset} Viewers
              </button>
            ))}
          </div>

          <div className="flex items-center space-x-2 text-[11px] text-slate-500">
            <Globe className="w-3.5 h-3.5 text-teal-600" />
            <span>
              Available Active Proxies: <strong className="text-slate-800">{activeProxyPool.length}</strong>
            </span>
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('proxies')}
                className="text-blue-600 font-semibold hover:underline"
              >
                Manage Proxies
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <div className="mt-3 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
        {successMsg && (
          <div className="mt-3 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        <div className="mt-3 p-3.5 rounded-xl bg-amber-50/90 border border-amber-200 text-amber-900 text-[11px] leading-relaxed flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start space-x-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong className="font-bold">Why browser frames share 1 IP:</strong> Web browsers force all in-page video frames onto your single browser IP, so YouTube counts multiple silent frames in one tab as 1 viewer. Use <strong>Audio On (5%)</strong> or launch real separate Chrome proxy profiles below.
            </div>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            {config.videoId && (
              <button
                type="button"
                onClick={handleEnableLowAudio}
                className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] whitespace-nowrap"
              >
                Enable 5% Audio
              </button>
            )}
            {config.videoId && (
              <button
                type="button"
                onClick={handleOpenLiveTabsViaExtension}
                className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] whitespace-nowrap"
              >
                Open Chrome Tabs
              </button>
            )}
            {config.videoId && (
              <a
                href="/api/extension/download"
                download="vantage-play-extension.zip"
                className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold text-[11px] inline-flex items-center space-x-1 whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
                <span>Extension v1.2.0 (.zip)</span>
              </a>
            )}
            {config.videoId && (
              <a
                href={`https://www.youtube.com/watch?v=${config.videoId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 font-bold text-[11px] inline-flex items-center space-x-1 whitespace-nowrap"
              >
                <ExternalLink className="w-3 h-3" />
                <span>Watch Page</span>
              </a>
            )}
          </div>
        </div>
      </div>

      {/* 2. Live Broadcast Telemetry & Controls Bar */}
      {config.videoId ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {/* Card A: Stream Info & YouTube Live Count */}
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col justify-between">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Broadcast</span>
                  <h3 className="text-sm font-extrabold text-slate-900 truncate mt-0.5" title={config.title}>
                    {config.title}
                  </h3>
                  <p className="text-xs text-slate-500 truncate">{config.channelName}</p>
                </div>
                <button
                  type="button"
                  onClick={refreshLiveStats}
                  disabled={isRefreshingStats}
                  className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 shrink-0"
                  title="Refresh live viewer count"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingStats ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs">
                <span className="text-slate-500 font-medium">YouTube Watching Now:</span>
                <span className="font-extrabold text-rose-600 tabular-nums">
                  {config.concurrentViewersOnline !== undefined
                    ? `${config.concurrentViewersOnline.toLocaleString()} online`
                    : 'Real-Time Stream'}
                </span>
              </div>
            </div>

            {/* Card B: Concurrent Active Watchers */}
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Concurrent Viewers</span>
                <Users className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="mt-1">
                <div className="text-2xl font-extrabold text-slate-900 tabular-nums">
                  {watchingCount} <span className="text-sm font-semibold text-slate-400">/ {viewers.length} watching</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {bufferingCount > 0 ? `${bufferingCount} buffering · ` : ''}
                  {proxyAttachedCount} with active proxy attached
                </p>
              </div>
            </div>

            {/* Card C: Accumulated Real-Time Live Watch Time */}
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Real-Time Watch Time</span>
                <Clock className="w-4 h-4 text-blue-600" />
              </div>
              <div className="mt-1 flex items-end justify-between gap-2">
                <div>
                  <div className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
                    {formatTotalSeconds(totalLiveWatchSeconds)}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">1x real-time continuous stream</p>
                </div>
                <button
                  type="button"
                  onClick={onResetWatchTime}
                  className="text-[11px] font-semibold text-slate-600 hover:text-rose-600 bg-slate-100 hover:bg-rose-50 px-2.5 py-1 rounded-lg flex items-center space-x-1"
                  title="Reset live watch counter to 00:00:00"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            {/* Card D: Master Session Controls */}
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleTogglePlayStopAll}
                  className={`flex-1 py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center space-x-1.5 transition-colors ${
                    config.isActive
                      ? 'bg-rose-600 hover:bg-rose-700 text-white'
                      : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  }`}
                >
                  {config.isActive ? (
                    <>
                      <Square className="w-3.5 h-3.5 fill-white" />
                      <span>Stop All Live</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5 fill-white" />
                      <span>Keep Watching Live</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleSyncAllToLiveEdge}
                  className="py-2 px-3 rounded-xl font-bold text-xs bg-slate-900 hover:bg-slate-800 text-white flex items-center space-x-1 shrink-0"
                  title="Jump every concurrent viewer to the live broadcast head"
                >
                  <Activity className="w-3.5 h-3.5 text-rose-400" />
                  <span>Sync Live</span>
                </button>
              </div>

              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleMasterMuteToggle}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center space-x-1 ${
                    config.masterMuted
                      ? 'bg-slate-100 text-slate-600'
                      : 'bg-blue-50 text-blue-700'
                  }`}
                >
                  {config.masterMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  <span>{config.masterMuted ? 'All Muted' : 'Audio On'}</span>
                </button>
                <div className="flex items-center space-x-2 flex-1 justify-end">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={config.masterVolume}
                    onChange={(e) => handleMasterVolumeChange(Number(e.target.value))}
                    className="w-24 accent-blue-600 cursor-pointer"
                  />
                  <span className="text-[11px] font-mono font-bold text-slate-700 w-8 text-right">
                    {config.masterMuted ? '0%' : `${config.masterVolume}%`}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* 3. Concurrent Live Viewer Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {viewers.map((viewer, index) => (
              <LiveIframeCard
                key={viewer.id}
                viewer={viewer}
                videoId={config.videoId!}
                title={config.title}
                quality={config.quality}
                isActive={config.isActive}
                slotIndex={index}
                onToggleMute={handleViewerMuteToggle}
                onVolumeChange={handleViewerVolumeChange}
                onJumpToLive={handleJumpSingleToLive}
                onReconnect={handleReconnectViewer}
                onExpand={setExpandedViewerId}
                sendToViewer={sendToViewer}
                applyViewerAudioQuality={applyViewerAudioQuality}
              />
            ))}
          </div>

          {/* Desktop Real-IP Multi-Proxy Launcher Card */}
          <div className="bg-[#0b172a] border border-slate-800 rounded-2xl p-5 text-white shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start space-x-3">
                <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0">
                  <Terminal className="w-4 h-4 text-cyan-400" />
                </div>
                <div>
                  <div className="flex items-center flex-wrap gap-2">
                    <h3 className="text-sm font-extrabold text-white">Desktop Chrome Launcher</h3>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                      {Math.min(activeProxyPool.length, viewers.length || config.concurrentSlots || 10)} Unique Proxies Ready
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                    Click <strong>Download Launcher</strong> once, then copy either command below into your Terminal.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleDownloadProxyLauncher}
                className="bg-cyan-500 hover:bg-cyan-400 text-[#0b172a] font-extrabold text-xs px-4 py-2.5 rounded-xl flex items-center justify-center space-x-1.5 transition-colors shadow-sm shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Launcher</span>
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
              {/* Command 1: Separate Proxy Windows */}
              <div className="bg-slate-900/90 border border-slate-700/90 rounded-xl p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-cyan-300">
                    Option 1 — Proxy Windows (Saved in ~/.vantage-live-profiles)
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Opens isolated windows through each proxy IP from Proxy Manager. Sign in once per window and it stays saved.
                </p>
                <div className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-[11px] font-mono text-cyan-200">
                  <span className="truncate">{proxyLauncherCmd}</span>
                  <button
                    type="button"
                    onClick={() => handleCopyCommand('proxy')}
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-sans text-[10px] font-bold flex items-center space-x-1 shrink-0"
                    title="Copy Proxy Windows command"
                  >
                    {copiedCmd === 'proxy' ? (
                      <>
                        <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                        <span className="text-emerald-300">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Command 2: Existing Logged-in Chrome Profiles */}
              <div className="bg-slate-900/90 border border-slate-700/90 rounded-xl p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-emerald-300">
                    Option 2 — Your Existing Logged-in Chrome Profiles
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Opens your existing Chrome profiles (Default, Profile 1, Profile 2...) straight to this video link automatically.
                </p>
                <div className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-[11px] font-mono text-emerald-200">
                  <span className="truncate">{existingProfilesCmd}</span>
                  <button
                    type="button"
                    onClick={() => handleCopyCommand('existing')}
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-sans text-[10px] font-bold flex items-center space-x-1 shrink-0"
                    title="Copy Existing Profiles command"
                  >
                    {copiedCmd === 'existing' ? (
                      <>
                        <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                        <span className="text-emerald-300">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-12 text-center">
          <Radio className="w-10 h-10 text-rose-400 mx-auto mb-3" />
          <h3 className="text-base font-extrabold text-slate-900">Ready for Concurrent Live Streaming</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto mt-1.5 leading-relaxed">
            Paste a live broadcast link above, choose how many concurrent viewers you want running at the same time, and click{' '}
            <strong className="text-slate-700">Launch Live</strong>. Viewers will keep watching continuously in real time without stopping or looping.
          </p>
        </div>
      )}

      {/* Theater Preview Modal */}
      {expandedViewer && config.videoId && (
        <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0b172a] border border-slate-700 rounded-2xl w-full max-w-4xl overflow-hidden shadow-2xl">
            <div className="px-5 py-3 bg-[#091220] border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center space-x-2.5 min-w-0">
                <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
                <span className="text-sm font-extrabold text-white truncate">{expandedViewer.name} — {config.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setExpandedViewerId(null)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="aspect-video bg-black">
              <iframe
                src={`https://www.youtube.com/embed/${config.videoId}?autoplay=1&mute=${expandedViewer.isMuted ? 1 : 0}&playsinline=1&rel=0`}
                title={`${config.title} Theater`}
                className="w-full h-full border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                referrerPolicy="strict-origin-when-cross-origin"
                allowFullScreen
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
