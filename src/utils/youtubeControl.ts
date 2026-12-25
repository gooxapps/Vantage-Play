import { Player, PreferredQuality } from '../types';

export const PLAYBACK_SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;
export const FAST_FORWARD_RANDOM_POOL = [1, 1.25, 1.5, 2] as const;

export function pickRandomPlaybackSpeed(currentSpeed?: number): number {
  const pool = FAST_FORWARD_RANDOM_POOL.filter(s => s !== currentSpeed);
  const candidates = pool.length > 0 ? pool : FAST_FORWARD_RANDOM_POOL;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

export function mapPreferredQualityToYt(quality?: PreferredQuality): string {
  switch (quality) {
    case '144p (Lowest)':
      return 'tiny';
    case '360p':
      return 'medium';
    case '720p':
      return 'hd720';
    case 'Auto':
      return 'default';
    default:
      return 'tiny';
  }
}

export function formatYtQualityBadge(ytQuality?: string): string {
  switch ((ytQuality || '').toLowerCase()) {
    case 'tiny':
      return '144p';
    case 'small':
      return '240p';
    case 'medium':
      return '360p';
    case 'large':
      return '480p';
    case 'hd720':
      return '720p';
    case 'hd1080':
      return '1080p';
    case 'highres':
      return '4K+';
    case 'default':
    case 'auto':
      return 'Auto';
    default:
      return ytQuality || '';
  }
}

export function postYouTubeCommand(targetWindow: Window | null | undefined, func: string, args: unknown[] = []) {
  if (!targetWindow) return;
  try {
    targetWindow.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      '*'
    );
  } catch {
    // Ignore cross-origin frame timing errors before frame initialization
  }
}

export function registerYouTubeListeners(targetWindow: Window | null | undefined, playerId: string) {
  if (!targetWindow) return;
  try {
    targetWindow.postMessage(
      JSON.stringify({ event: 'listening', id: playerId }),
      '*'
    );
    postYouTubeCommand(targetWindow, 'addEventListener', ['onStateChange']);
    postYouTubeCommand(targetWindow, 'addEventListener', ['onPlaybackRateChange']);
    postYouTubeCommand(targetWindow, 'addEventListener', ['onPlaybackQualityChange']);
    postYouTubeCommand(targetWindow, 'addEventListener', ['onError']);
  } catch {
    // Ignore cross-origin errors
  }
}

export function syncQualityToWindow(
  targetWindow: Window | null | undefined,
  preferredQuality?: PreferredQuality
) {
  if (!targetWindow) return;
  const ytQ = mapPreferredQualityToYt(preferredQuality);
  if (ytQ === 'default') {
    postYouTubeCommand(targetWindow, 'setPlaybackQualityRange', ['tiny', 'highres']);
    postYouTubeCommand(targetWindow, 'setPlaybackQuality', ['default']);
  } else {
    postYouTubeCommand(targetWindow, 'setPlaybackQualityRange', [ytQ, ytQ]);
    postYouTubeCommand(targetWindow, 'setPlaybackQuality', [ytQ]);
  }
}

export function forceQualityWithReloadToWindow(
  targetWindow: Window | null | undefined,
  videoId: string,
  preferredQuality: PreferredQuality,
  startSeconds = 0,
  isPlaying = true
) {
  if (!targetWindow || !videoId) return;
  const ytQ = mapPreferredQualityToYt(preferredQuality);
  syncQualityToWindow(targetWindow, preferredQuality);
  const payload = {
    videoId,
    startSeconds: Math.max(0, Math.floor(startSeconds)),
    suggestedQuality: ytQ
  };
  if (isPlaying) {
    postYouTubeCommand(targetWindow, 'loadVideoById', [payload]);
  } else {
    postYouTubeCommand(targetWindow, 'cueVideoById', [payload]);
  }
  syncQualityToWindow(targetWindow, preferredQuality);
}

export function syncAllPlayersQuality(preferredQuality: PreferredQuality) {
  if (typeof document === 'undefined') return;
  const iframes = document.querySelectorAll<HTMLIFrameElement>('iframe[data-player-id]');
  iframes.forEach(iframe => {
    syncQualityToWindow(iframe.contentWindow, preferredQuality);
  });
}

export function sendCommandToPlayerIframes(playerId: string, func: string, args: unknown[] = []) {
  if (typeof document === 'undefined') return;
  const iframes = document.querySelectorAll<HTMLIFrameElement>(`iframe[data-player-id="${playerId}"]`);
  iframes.forEach(iframe => {
    registerYouTubeListeners(iframe.contentWindow, playerId);
    postYouTubeCommand(iframe.contentWindow, func, args);
  });
}

export function syncAudioAndSpeedToWindow(
  targetWindow: Window | null | undefined,
  player: Pick<Player, 'id' | 'volume' | 'isMuted' | 'playbackRate'>,
  fallbackMasterVolume = 25,
  fallbackMasterMuted = false,
  preferredQuality?: PreferredQuality
) {
  if (!targetWindow) return;
  const muted = player.isMuted ?? fallbackMasterMuted;
  const rawVol = player.volume ?? fallbackMasterVolume;
  const clampedVol = Math.max(0, Math.min(100, Math.round(rawVol)));
  const speed = player.playbackRate ?? 1;

  if (muted) {
    postYouTubeCommand(targetWindow, 'mute', []);
  } else {
    // Never auto-mute YouTube when interface volume >= 1% (or even 0% slider if unmuted)
    postYouTubeCommand(targetWindow, 'unMute', []);
    postYouTubeCommand(targetWindow, 'setVolume', [clampedVol]);
  }
  postYouTubeCommand(targetWindow, 'setPlaybackRate', [speed]);
  if (preferredQuality) {
    syncQualityToWindow(targetWindow, preferredQuality);
  }
}

export function syncPlayerAudioAndSpeed(
  player: Pick<Player, 'id' | 'volume' | 'isMuted' | 'playbackRate'>,
  fallbackMasterVolume = 25,
  fallbackMasterMuted = false,
  preferredQuality?: PreferredQuality
) {
  if (typeof document === 'undefined') return;
  const iframes = document.querySelectorAll<HTMLIFrameElement>(`iframe[data-player-id="${player.id}"]`);
  iframes.forEach(iframe => {
    syncAudioAndSpeedToWindow(iframe.contentWindow, player, fallbackMasterVolume, fallbackMasterMuted, preferredQuality);
  });
}
