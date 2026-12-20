import React, { useState } from 'react';
import { 
  ListVideo, 
  Shuffle, 
  Play, 
  Pause, 
  SkipForward, 
  RotateCcw, 
  Trash2, 
  CheckCircle, 
  AlertCircle,
  RefreshCw
} from 'lucide-react';
import { Player, VideoItem, AppSettings } from '../types';

interface QueueViewProps {
  players: Player[];
  videos: VideoItem[];
  settings: AppSettings;
  playerQueues: Record<string, string[]>; // map playerId -> array of videoIds
  onGenerateQueue: () => void;
  onShuffleQueue: () => void;
  onSkipVideo: (playerId: string) => void;
  onRetryVideo: (playerId: string) => void;
  onClearQueue: (playerId: string) => void;
  onResetRotation: () => void;
}

export const QueueView: React.FC<QueueViewProps> = ({
  players,
  videos,
  settings,
  playerQueues,
  onGenerateQueue,
  onShuffleQueue,
  onSkipVideo,
  onRetryVideo,
  onClearQueue,
  onResetRotation
}) => {
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const notify = (msg: string) => {
    setActionMessage(msg);
    setTimeout(() => setActionMessage(null), 3500);
  };

  const handleShuffleConfirm = () => {
    if (window.confirm('Are you sure you want to shuffle and replace the active queue rotation?')) {
      onShuffleQueue();
      notify('Queue successfully shuffled and reassigned.');
    }
  };

  const handleResetConfirm = () => {
    if (window.confirm('Are you sure you want to reset the rotation cycle and clear progress?')) {
      onResetRotation();
      notify('Rotation cycle reset successfully.');
    }
  };

  const eligibleCount = videos.filter(v => v.included && v.availability === 'Available').length;

  return (
    <div className="space-y-6">
      {/* 1. Header Banner & Global Controls */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
            <ListVideo className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-900">Video Queue & Automatic Assignment Engine</h3>
            <p className="text-xs text-slate-500">
              Strategy: {settings.videoAssignment} | Order: {settings.videoOrder} | Eligible Videos: {eligibleCount}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => { onGenerateQueue(); notify('New queue rotation generated successfully.'); }}
            className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Generate Queue</span>
          </button>
          <button
            onClick={handleShuffleConfirm}
            className="bg-purple-600 hover:bg-purple-700 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs"
          >
            <Shuffle className="w-3.5 h-3.5" />
            <span>Shuffle Queue</span>
          </button>
          <button
            onClick={handleResetConfirm}
            className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 border border-slate-200"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
            <span>Reset Rotation</span>
          </button>
        </div>
      </div>

      {actionMessage && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs font-medium">
          {actionMessage}
        </div>
      )}

      {/* 2. Independent Player Queues Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {players.map((player, index) => {
          const qVideoIds = playerQueues[player.id] || [];
          const currentVid = videos.find(v => v.id === player.assignedVideoId) || videos[index % videos.length];
          const nextVidId = qVideoIds[(player.queueIndex + 1) % qVideoIds.length];
          const nextVid = videos.find(v => v.id === nextVidId) || videos[(index + 1) % videos.length];

          return (
            <div key={player.id} className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
                  <div className="flex items-center space-x-2">
                    <span className="w-7 h-7 rounded-lg bg-blue-50 text-blue-700 font-extrabold text-xs flex items-center justify-center">
                      #{index + 1}
                    </span>
                    <h4 className="font-bold text-slate-900 text-base">{player.name} Queue</h4>
                  </div>
                  <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full">
                    {player.status}
                  </span>
                </div>

                <div className="space-y-3 text-xs">
                  {/* Current Playing */}
                  <div className="bg-slate-50 p-3 rounded-xl border border-slate-100">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Current Assignment</span>
                    <p className="font-bold text-slate-900 truncate">{currentVid?.title || 'No video assigned'}</p>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1">
                      <span>Duration: {currentVid?.duration || '00:00'}</span>
                      <span className="font-mono">{currentVid?.videoId}</span>
                    </div>
                  </div>

                  {/* Next in Queue */}
                  <div className="bg-slate-50 p-3 rounded-xl border border-slate-100">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Next in Rotation</span>
                    <p className="font-semibold text-slate-800 truncate">{nextVid?.title || 'None'}</p>
                  </div>
                </div>
              </div>

              {/* Queue Stats & Action Buttons */}
              <div className="mt-4 pt-3 border-t border-slate-100">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-600 mb-3">
                  <span>Completed: {player.completedCount}</span>
                  <span className="text-blue-600">Position: {player.queueIndex + 1} / {qVideoIds.length || eligibleCount}</span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => { onSkipVideo(player.id); notify(`${player.name} skipped current video.`); }}
                    className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 py-1.5 px-2 rounded-xl text-xs font-semibold flex items-center justify-center space-x-1"
                    title="Skip current video"
                  >
                    <SkipForward className="w-3 h-3 text-slate-500" />
                    <span>Skip</span>
                  </button>
                  <button
                    onClick={() => { onRetryVideo(player.id); notify(`${player.name} retrying current video.`); }}
                    className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 py-1.5 px-2 rounded-xl text-xs font-semibold flex items-center justify-center space-x-1"
                    title="Retry current video"
                  >
                    <RotateCcw className="w-3 h-3 text-slate-500" />
                    <span>Retry</span>
                  </button>
                  <button
                    onClick={() => { onClearQueue(player.id); notify(`${player.name} queue cleared.`); }}
                    className="p-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl"
                    title="Clear player queue"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
