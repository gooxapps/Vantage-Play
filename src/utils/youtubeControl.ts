import { Player } from '../types';

export const PLAYBACK_SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;
export const FAST_FORWARD_RANDOM_POOL = [1, 1.25, 1.5, 2] as const;

export function pickRandomPlaybackSpeed(currentSpeed?: number): number {
  const pool = FAST_FORWARD_RANDOM_POOL.filter(s => s !== currentSpeed);
  const candidates = pool.length > 0 ? pool : FAST_FORWARD_RANDOM_POOL;
  return candidates[Math.floor(Math.random() * candidates.length)];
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
  } catch {
    // Ignore cross-origin errors
  }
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
  fallbackMasterMuted = false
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
}

export function syncPlayerAudioAndSpeed(
  player: Pick<Player, 'id' | 'volume' | 'isMuted' | 'playbackRate'>,
  fallbackMasterVolume = 25,
  fallbackMasterMuted = false
) {
  if (typeof document === 'undefined') return;
  const iframes = document.querySelectorAll<HTMLIFrameElement>(`iframe[data-player-id="${player.id}"]`);
  iframes.forEach(iframe => {
    syncAudioAndSpeedToWindow(iframe.contentWindow, player, fallbackMasterVolume, fallbackMasterMuted);
  });
}
