import React, { useMemo, useRef } from 'react';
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
  className?: string;
}

export const YouTubeSlotFrame: React.FC<YouTubeSlotFrameProps> = ({
  id,
  player,
  cleanVideoId,
  masterVolume,
  masterMuted,
  className = 'w-full h-full border-0'
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const isPlaying = player.status === 'Playing';

  // Freeze initial src parameters per video mount so pausing/muting never destroys or resets the stream
  const stableSrc = useMemo(() => {
    const initialAutoplay = isPlaying ? 1 : 0;
    const initialMuted = (player.isMuted ?? masterMuted) ? 1 : 0;
    const origin = typeof window !== 'undefined' ? encodeURIComponent(window.location.origin) : '';
    return `https://www.youtube-nocookie.com/embed/${cleanVideoId}?autoplay=${initialAutoplay}&enablejsapi=1&origin=${origin}&mute=${initialMuted}&rel=0`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.id, cleanVideoId]);

  return (
    <iframe
      ref={iframeRef}
      id={id}
      data-player-id={player.id}
      src={stableSrc}
      title={player.assignedVideoTitle || player.name}
      className={className}
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
      allowFullScreen
      onLoad={(e) => {
        const win = e.currentTarget.contentWindow;
        registerYouTubeListeners(win, player.id);
        syncAudioAndSpeedToWindow(win, player, masterVolume, masterMuted);
        if (player.status === 'Playing') {
          postYouTubeCommand(win, 'playVideo', []);
        }
      }}
    />
  );
};
