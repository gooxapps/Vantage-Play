import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Loader2, Tv } from 'lucide-react';
import { Player } from '../types';
import {
  postYouTubeCommand,
  registerYouTubeListeners,
  syncAudioAndSpeedToWindow
} from '../utils/youtubeControl';

interface YouTubeSlotFrameProps {
  id: string;
  player: Player;
  cleanVideoId: string;
  masterVolume: number;
  masterMuted: boolean;
  slotIndex?: number;
  className?: string;
}

export const YouTubeSlotFrame: React.FC<YouTubeSlotFrameProps> = ({
  id,
  player,
  cleanVideoId,
  masterVolume,
  masterMuted,
  slotIndex = 0,
  className = 'w-full h-full border-0'
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const isPlaying = player.status === 'Playing';
  const hasVideo = Boolean(player.assignedVideoId && cleanVideoId);

  // Lightly stagger iframe mounting when >4 players mount together so browser connections don't bottleneck
  const initialDelayMs = slotIndex < 4 ? 0 : Math.min(2400, (slotIndex - 3) * 90);
  const [mountIframe, setMountIframe] = useState<boolean>(initialDelayMs === 0);
  const [iframeLoaded, setIframeLoaded] = useState<boolean>(false);
  const [showTapToStart, setShowTapToStart] = useState<boolean>(false);

  useEffect(() => {
    setIframeLoaded(false);
    setShowTapToStart(false);
    if (initialDelayMs === 0) {
      setMountIframe(true);
      return;
    }
    setMountIframe(false);
    const timer = setTimeout(() => setMountIframe(true), initialDelayMs);
    return () => clearTimeout(timer);
  }, [player.id, cleanVideoId, initialDelayMs]);

  // If browser autoplay holds a slot at unstarted (-1) or cued (5) after iframe loads, expose quick 1-tap start
  useEffect(() => {
    if (!isPlaying || player.ytPlayerState === 1) {
      setShowTapToStart(false);
      return;
    }
    const timer = setTimeout(() => {
      if (isPlaying && player.ytPlayerState !== 1) {
        setShowTapToStart(true);
      }
    }, 3500);
    return () => clearTimeout(timer);
  }, [isPlaying, player.ytPlayerState, cleanVideoId]);

  // Freeze initial src parameters per video mount so pausing/muting never destroys or resets the stream
  const stableSrc = useMemo(() => {
    const initialAutoplay = isPlaying ? 1 : 0;
    const initialMuted = (player.isMuted ?? masterMuted) ? 1 : 0;
    const origin = typeof window !== 'undefined' ? encodeURIComponent(window.location.origin) : '';
    return `https://www.youtube-nocookie.com/embed/${cleanVideoId}?autoplay=${initialAutoplay}&enablejsapi=1&origin=${origin}&mute=${initialMuted}&playsinline=1&iv_load_policy=3&modestbranding=1&rel=0`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.id, cleanVideoId]);

  if (!hasVideo) {
    return (
      <div className="w-full h-full bg-slate-950 flex flex-col items-center justify-center text-center px-4">
        <Tv className="w-7 h-7 text-slate-600 mb-2" />
        <p className="text-xs font-semibold text-slate-300">{player.name} — No Video Assigned</p>
        <p className="text-[10px] text-slate-500 mt-0.5">Select videos in Channel Library and push to players.</p>
      </div>
    );
  }

  const posterUrl = `https://i.ytimg.com/vi/${cleanVideoId}/hqdefault.jpg`;
  const isActivelyStreaming = player.ytPlayerState === 1;
  const showPosterOverlay = !iframeLoaded || (isPlaying && !isActivelyStreaming);
  const keepPosterVisible = !iframeLoaded || (isPlaying && !isActivelyStreaming && player.ytPlayerState !== 3);

  const handleManualStart = () => {
    const win = iframeRef.current?.contentWindow;
    registerYouTubeListeners(win, player.id);
    syncAudioAndSpeedToWindow(win, player, masterVolume, masterMuted);
    postYouTubeCommand(win, 'playVideo', []);
    setShowTapToStart(false);
  };

  return (
    <div className="relative w-full h-full bg-slate-950 overflow-hidden">
      {mountIframe && (
        <iframe
          ref={iframeRef}
          id={id}
          data-player-id={player.id}
          src={stableSrc}
          title={player.assignedVideoTitle || player.name}
          className={`relative z-0 ${className}`}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          onLoad={(e) => {
            setIframeLoaded(true);
            const win = e.currentTarget.contentWindow;
            registerYouTubeListeners(win, player.id);
            syncAudioAndSpeedToWindow(win, player, masterVolume, masterMuted);
            if (player.status === 'Playing') {
              postYouTubeCommand(win, 'playVideo', []);
            }
          }}
        />
      )}

      {/* Instant HD Video Thumbnail Poster while YouTube player boots or connects (never blocks clicks) */}
      <img
        src={posterUrl}
        alt={player.assignedVideoTitle || player.name}
        loading="eager"
        className={`absolute inset-0 z-10 w-full h-full object-cover transition-opacity duration-300 pointer-events-none ${
          keepPosterVisible ? 'opacity-90' : 'opacity-0'
        }`}
      />

      {/* Non-blocking status pill while stream connects/buffers so video content is clearly visible */}
      {showPosterOverlay && (
        <div className="absolute inset-x-0 bottom-0 z-20 p-2 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-between gap-2 pointer-events-none">
          <div className="flex items-center space-x-1.5 min-w-0">
            <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" />
            <span className="text-[10px] font-semibold text-white truncate">
              {!mountIframe || !iframeLoaded
                ? `Loading ${player.assignedVideoTitle || 'player'}...`
                : 'Connecting video stream...'}
            </span>
          </div>

          {showTapToStart && isPlaying && (
            <button
              type="button"
              onClick={handleManualStart}
              className="pointer-events-auto bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold px-2.5 py-1 rounded-lg flex items-center space-x-1 shadow-sm shrink-0"
            >
              <Play className="w-2.5 h-2.5 fill-white" />
              <span>Start Stream</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
