import React, { useEffect, useRef, useState } from 'react';
import { X, Monitor, Volume2, VolumeX, FastForward, Shuffle, SlidersHorizontal } from 'lucide-react';
import { Player, PreferredQuality } from '../types';
import {
  forceQualityWithReloadToWindow,
  mapPreferredQualityToYt,
  pickRandomPlaybackSpeed,
  postYouTubeCommand,
  syncAudioAndSpeedToWindow
} from '../utils/youtubeControl';

interface BuiltInPlayerModalProps {
  player: Player | null;
  preferredQuality?: PreferredQuality;
  onUpdateQuality?: (q: PreferredQuality) => void;
  onClose: () => void;
}

export const BuiltInPlayerModal: React.FC<BuiltInPlayerModalProps> = ({
  player,
  preferredQuality = '144p (Lowest)',
  onUpdateQuality,
  onClose
}) => {
  const [volume, setVolume] = useState<number>(player?.volume ?? 25);
  const [isMuted, setIsMuted] = useState<boolean>(player?.isMuted ?? false);
  const [playbackRate, setPlaybackRate] = useState<number>(player?.playbackRate ?? 1);
  const [modalQuality, setModalQuality] = useState<PreferredQuality>(preferredQuality);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (player) {
      setVolume(player.volume ?? 25);
      setIsMuted(player.isMuted ?? false);
      setPlaybackRate(player.playbackRate ?? 1);
    }
  }, [player]);

  useEffect(() => {
    setModalQuality(preferredQuality);
  }, [preferredQuality]);

  if (!player) return null;

  // Extract clean YouTube video ID (strip 'v_' prefix if present)
  const rawId = player.assignedVideoId || '';
  const cleanId = rawId.startsWith('v_') ? rawId.substring(2) : rawId;
  const youtubeVideoId = cleanId && cleanId.length >= 6 ? cleanId : 'dQw4w9WgXcQ';
  const ytQ = mapPreferredQualityToYt(modalQuality);
  const vqParam = ytQ !== 'default' ? `&vq=${ytQ}` : '';

  const embedUrl = `https://www.youtube-nocookie.com/embed/${youtubeVideoId}?autoplay=1&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}&mute=${isMuted ? 1 : 0}&rel=0${vqParam}`;

  const applyVolume = (nextVol: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextVol)));
    setVolume(clamped);
    setIsMuted(false);
    postYouTubeCommand(iframeRef.current?.contentWindow, 'unMute', []);
    postYouTubeCommand(iframeRef.current?.contentWindow, 'setVolume', [clamped]);
  };

  const toggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    if (nextMuted) {
      postYouTubeCommand(iframeRef.current?.contentWindow, 'mute', []);
    } else {
      postYouTubeCommand(iframeRef.current?.contentWindow, 'unMute', []);
      postYouTubeCommand(iframeRef.current?.contentWindow, 'setVolume', [volume]);
    }
  };

  const applySpeed = (rate: number) => {
    setPlaybackRate(rate);
    postYouTubeCommand(iframeRef.current?.contentWindow, 'setPlaybackRate', [rate]);
  };

  const applyQuality = (q: PreferredQuality) => {
    setModalQuality(q);
    onUpdateQuality?.(q);
    forceQualityWithReloadToWindow(iframeRef.current?.contentWindow, youtubeVideoId, q, player.currentSeconds, true);
  };

  return (
    <div className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl max-w-3xl w-full overflow-hidden border border-slate-200 flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 bg-[#0b172a] text-white flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-8 h-8 rounded-lg bg-blue-600/20 flex items-center justify-center text-cyan-400">
              <Monitor className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="font-bold text-sm text-white">{player.name} – Built-in Player</h3>
                {player.assignedProxy && (
                  <span className="text-[10px] bg-cyan-950 text-cyan-300 border border-cyan-800/60 px-2 py-0.5 rounded-full font-mono">
                    [{player.assignedProxy.type || 'HTTP'}] {player.assignedProxy.host}:{player.assignedProxy.port}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-cyan-300 truncate max-w-md mt-0.5">{player.assignedVideoTitle || 'No video assigned'}</p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Video IFrame Container */}
        <div className="relative w-full aspect-video bg-black flex items-center justify-center">
          <iframe
            ref={iframeRef}
            key={youtubeVideoId}
            src={embedUrl}
            title={player.assignedVideoTitle || 'YouTube Player'}
            className="w-full h-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            onLoad={(e) => {
              syncAudioAndSpeedToWindow(
                e.currentTarget.contentWindow,
                {
                  id: player.id,
                  volume,
                  isMuted,
                  playbackRate
                },
                volume,
                isMuted,
                modalQuality
              );
            }}
          />
        </div>

        {/* Footer info & live audio/speed/quality controls */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3 flex-1">
            <div className="flex items-center space-x-2 bg-white border border-slate-200 rounded-xl px-3 py-1.5 min-w-[180px]">
              <button
                onClick={toggleMute}
                className="text-blue-600 hover:text-blue-800"
                title={isMuted ? 'Unmute Audio' : 'Mute Audio'}
              >
                {isMuted ? <VolumeX className="w-4 h-4 text-rose-600" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={volume}
                onChange={(e) => applyVolume(Number(e.target.value))}
                className="w-20 accent-blue-600 cursor-pointer h-1.5"
              />
              <span className="font-mono font-bold text-slate-700 min-w-[36px]">
                {isMuted ? 'Mute' : `${volume}%`}
              </span>
            </div>

            <div className="flex items-center space-x-1 bg-white border border-slate-200 rounded-xl px-2.5 py-1">
              <FastForward className="w-3.5 h-3.5 text-purple-600 mr-1" />
              {[1, 1.25, 1.5, 2].map(rate => (
                <button
                  key={rate}
                  onClick={() => applySpeed(rate)}
                  className={`px-2 py-0.5 rounded-lg text-[11px] font-bold transition-colors ${
                    playbackRate === rate
                      ? 'bg-purple-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {rate}x
                </button>
              ))}
              <button
                onClick={() => applySpeed(pickRandomPlaybackSpeed(playbackRate))}
                className="px-2 py-0.5 rounded-lg text-[11px] font-bold text-purple-700 hover:bg-purple-50 flex items-center space-x-1"
                title="Random speed"
              >
                <Shuffle className="w-3 h-3" />
              </button>
            </div>

            <div className="flex items-center space-x-1.5 bg-white border border-slate-200 rounded-xl px-2.5 py-1">
              <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-600" />
              <select
                value={modalQuality}
                onChange={(e) => applyQuality(e.target.value as PreferredQuality)}
                className="text-[11px] font-bold text-slate-800 bg-transparent focus:outline-none cursor-pointer"
                title="Force stream resolution"
              >
                <option value="144p (Lowest)">144p (Lowest)</option>
                <option value="360p">360p</option>
                <option value="720p">720p</option>
                <option value="Auto">Auto</option>
              </select>
            </div>
          </div>
          
          <button
            onClick={onClose}
            className="bg-slate-900 hover:bg-slate-800 text-white font-bold px-4 py-1.5 rounded-xl text-xs transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
