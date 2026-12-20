import React from 'react';
import { X, Play, Monitor } from 'lucide-react';
import { Player } from '../types';

interface BuiltInPlayerModalProps {
  player: Player | null;
  onClose: () => void;
}

export const BuiltInPlayerModal: React.FC<BuiltInPlayerModalProps> = ({ player, onClose }) => {
  if (!player) return null;

  const [isMuted, setIsMuted] = React.useState(false);

  // Extract clean YouTube video ID (strip 'v_' prefix if present)
  const rawId = player.assignedVideoId || '';
  const cleanId = rawId.startsWith('v_') ? rawId.substring(2) : rawId;
  const youtubeVideoId = cleanId && cleanId.length >= 6 ? cleanId : 'dQw4w9WgXcQ';

  const embedUrl = `https://www.youtube-nocookie.com/embed/${youtubeVideoId}?autoplay=1&enablejsapi=1&mute=${isMuted ? 1 : 0}&rel=0`;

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
                    {player.assignedProxy.country?.split(' ')[0] || '🌐'} {player.assignedProxy.host}:{player.assignedProxy.port}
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
            key={`${youtubeVideoId}-${isMuted}`}
            src={embedUrl}
            title={player.assignedVideoTitle || 'YouTube Player'}
            className="w-full h-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>

        {/* Footer info */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center space-x-3">
            <div className="flex items-center space-x-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
              <span className="font-semibold text-slate-700">Official YouTube IFrame Player Active</span>
            </div>
            {player.channelName && player.channelName !== 'Not Connected' && (
              <span className="text-slate-400 font-medium">| {player.channelName}</span>
            )}
          </div>
          
          <div className="flex items-center space-x-2">
            <button
              onClick={() => setIsMuted(!isMuted)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 font-semibold text-slate-700 text-xs transition-colors"
            >
              {isMuted ? 'Unmute Audio' : 'Mute Audio'}
            </button>
            <button
              onClick={onClose}
              className="bg-slate-900 hover:bg-slate-800 text-white font-bold px-4 py-1.5 rounded-xl text-xs transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
