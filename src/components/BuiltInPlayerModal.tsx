import React from 'react';
import { X, Play, Monitor } from 'lucide-react';
import { Player } from '../types';

interface BuiltInPlayerModalProps {
  player: Player | null;
  onClose: () => void;
}

export const BuiltInPlayerModal: React.FC<BuiltInPlayerModalProps> = ({ player, onClose }) => {
  if (!player) return null;

  // Extract YouTube video ID or fallback to standard embed ID
  const embedUrl = `https://www.youtube-nocookie.com/embed/${player.assignedVideoId && player.assignedVideoId.length > 5 ? player.assignedVideoId : 'dQw4w9WgXcQ'}?autoplay=1&enablejsapi=1`;

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl max-w-3xl w-full overflow-hidden border border-slate-200 flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 bg-[#0b172a] text-white flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-8 h-8 rounded-lg bg-blue-600/20 flex items-center justify-center text-cyan-400">
              <Monitor className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-white">{player.name} – Built-in Dashboard Player</h3>
              <p className="text-[11px] text-cyan-300 truncate max-w-md">{player.assignedVideoTitle || 'No video assigned'}</p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Video IFrame Container */}
        <div className="relative w-full aspect-video bg-black flex items-center justify-center">
          <iframe
            src={embedUrl}
            title={player.assignedVideoTitle || 'YouTube Player'}
            className="w-full h-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>

        {/* Footer info */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-xs">
          <div className="flex items-center space-x-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
            <span className="font-semibold text-slate-700">Official YouTube IFrame Player API Active</span>
          </div>
          <button
            onClick={onClose}
            className="bg-slate-900 hover:bg-slate-800 text-white font-bold px-4 py-2 rounded-xl text-xs"
          >
            Close Player
          </button>
        </div>
      </div>
    </div>
  );
};
