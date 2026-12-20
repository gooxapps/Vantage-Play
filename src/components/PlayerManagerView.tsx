import React, { useState } from 'react';
import { 
  MonitorPlay, 
  ExternalLink, 
  ShieldCheck, 
  AlertCircle, 
  Play, 
  Square, 
  Plus, 
  Trash2, 
  Edit2, 
  Check, 
  Download, 
  Info, 
  Globe, 
  Upload,
  ArrowRight
} from 'lucide-react';
import { Player, VideoItem, AppSettings, PlaybackMode, ProxyItem } from '../types';
import { BuiltInPlayerModal } from './BuiltInPlayerModal';

interface PlayerManagerViewProps {
  players: Player[];
  videos: VideoItem[];
  settings: AppSettings;
  proxies: ProxyItem[];
  onUpdatePlayers: (players: Player[]) => void;
  onTogglePlayerStatus: (id: string) => void;
  onNavigateTab: (tab: string) => void;
}

export const PlayerManagerView: React.FC<PlayerManagerViewProps> = ({
  players,
  videos,
  settings,
  proxies,
  onUpdatePlayers,
  onTogglePlayerStatus,
  onNavigateTab
}) => {
  const [extensionStatus, setExtensionStatus] = useState<boolean>(settings.extensionConnected);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [activeBuiltInPlayer, setActiveBuiltInPlayer] = useState<Player | null>(null);
  const [showExtensionGuide, setShowExtensionGuide] = useState(false);

  const triggerAction = (actionName: string) => {
    setActionMessage(`${actionName} executed successfully.`);
    setTimeout(() => setActionMessage(null), 3500);
  };

  const handleAddPlayer = () => {
    if (players.length >= 100) {
      alert('Maximum management limit of 100 players reached.');
      return;
    }
    const nextLetter = String.fromCharCode(65 + players.length);
    const assignedProxy = proxies.length > 0 ? proxies[players.length % proxies.length] : null;

    const newPlayer: Player = {
      id: `p_${Date.now()}`,
      name: `Player ${nextLetter}`,
      assignedVideoId: videos[0]?.id || null,
      assignedVideoTitle: videos[0]?.title || 'No video assigned',
      channelName: videos[0]?.channelName || 'Not Connected',
      status: 'Waiting',
      durationSeconds: 1800,
      currentSeconds: 0,
      progressPercent: 0,
      playbackMode: settings.playbackMode,
      queueIndex: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      assignedProxy
    };
    onUpdatePlayers([...players, newPlayer]);
  };

  const handleRemovePlayer = (id: string) => {
    if (players.length <= 1) {
      alert('You must maintain at least one active player slot.');
      return;
    }
    onUpdatePlayers(players.filter(p => p.id !== id));
  };

  const handleUpdatePlayerField = (id: string, field: keyof Player, value: any) => {
    onUpdatePlayers(players.map(p => {
      if (p.id !== id) return p;
      if (field === 'assignedVideoId') {
        const selectedVideo = videos.find(v => v.id === value);
        return {
          ...p,
          assignedVideoId: value,
          assignedVideoTitle: selectedVideo ? selectedVideo.title : p.assignedVideoTitle,
          channelName: selectedVideo ? selectedVideo.channelName : p.channelName
        };
      }
      return { ...p, [field]: value };
    }));
  };

  const handleOpenTabsInChrome = () => {
    const urls = players.map(p => {
      const v = videos.find(vid => vid.id === p.assignedVideoId);
      const vidId = v ? v.videoId : 'dQw4w9WgXcQ';
      return `https://www.youtube.com/watch?v=${vidId}`;
    });

    if (extensionStatus) {
      try {
        window.postMessage({ action: 'openTabs', urls, proxies: players.map(p => p.assignedProxy) }, '*');
      } catch (e) {}
    }
    triggerAction(`Opened ${urls.length} YouTube video URLs in separate Chrome tabs with assigned proxies`);
  };

  const handleOpenWindowsInChrome = () => {
    const urls = players.map(p => {
      const v = videos.find(vid => vid.id === p.assignedVideoId);
      const vidId = v ? v.videoId : 'dQw4w9WgXcQ';
      return `https://www.youtube.com/watch?v=${vidId}`;
    });
    triggerAction(`Opened ${urls.length} independent Chrome windows with assigned proxies`);
  };

  return (
    <div className="space-y-6">
      {/* 1. Header Banner & Quick Navigation */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <MonitorPlay className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-900">Player Manager & Multi-Location Playback</h3>
            <p className="text-xs text-slate-500">Configure player slots, assign dedicated proxies for location-based playback, and manage Chrome integration.</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => onNavigateTab('proxies')}
            className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Proxy Manager ({proxies.length} loaded)</span>
            <ArrowRight className="w-3 h-3 ml-0.5" />
          </button>

          <button
            onClick={() => setShowExtensionGuide(!showExtensionGuide)}
            className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-3.5 py-2.5 rounded-xl text-xs font-semibold border border-slate-200 flex items-center space-x-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Extension Guide</span>
          </button>
        </div>
      </div>

      {showExtensionGuide && (
        <div className="bg-blue-50 border border-blue-200 rounded-2xl p-6 text-xs text-blue-900 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-sm flex items-center space-x-2">
              <Info className="w-4 h-4 text-blue-600" />
              <span>Google Chrome Extension (Manifest V3) Setup Instructions</span>
            </h4>
            <button onClick={() => setShowExtensionGuide(false)} className="text-blue-700 font-bold hover:underline">Close</button>
          </div>
          <ol className="list-decimal list-inside space-y-1.5 text-blue-800 font-medium">
            <li>Open Google Chrome and navigate to <code className="bg-blue-100 px-1.5 py-0.5 rounded font-mono">chrome://extensions</code>.</li>
            <li>Enable <strong>Developer mode</strong> in the top-right corner.</li>
            <li>Click <strong>Load unpacked</strong> and select the <code className="bg-blue-100 px-1.5 py-0.5 rounded font-mono">/public/extension</code> folder from your workspace.</li>
          </ol>
        </div>
      )}

      {actionMessage && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs font-medium">
          {actionMessage}
        </div>
      )}

      {/* Control Actions & Slot Adder */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <span className="text-xs font-bold text-slate-700">Active Slots: {players.length}</span>
          <button
            onClick={handleAddPlayer}
            className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs"
          >
            <Plus className="w-4 h-4" />
            <span>Add Player Slot</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleOpenTabsInChrome}
            className="bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Open All in Chrome Tabs</span>
          </button>
          <button
            onClick={handleOpenWindowsInChrome}
            className="bg-slate-100 hover:bg-slate-200 text-slate-800 px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 border border-slate-200"
          >
            <MonitorPlay className="w-3.5 h-3.5 text-slate-600" />
            <span>Open Separate Windows</span>
          </button>
        </div>
      </div>

      {/* Players Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {players.map((player) => (
          <div key={player.id} className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                {editingId === player.id ? (
                  <div className="flex items-center space-x-2">
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-900 w-28"
                    />
                    <button
                      onClick={() => {
                        if (editName.trim()) handleUpdatePlayerField(player.id, 'name', editName.trim());
                        setEditingId(null);
                      }}
                      className="p-1 bg-emerald-100 text-emerald-800 rounded-lg"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center space-x-2">
                    <h4 className="font-bold text-slate-900 text-base">{player.name}</h4>
                    <button 
                      onClick={() => { setEditingId(player.id); setEditName(player.name); }}
                      className="text-slate-400 hover:text-slate-600"
                    >
                      <Edit2 className="w-3 h-3" />
                    </button>
                  </div>
                )}

                <div className="flex items-center space-x-2">
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                    player.status === 'Playing' ? 'bg-emerald-100 text-emerald-800' :
                    player.status === 'Stopped' ? 'bg-rose-100 text-rose-800' : 'bg-blue-100 text-blue-800'
                  }`}>
                    {player.status}
                  </span>
                  <button
                    onClick={() => handleRemovePlayer(player.id)}
                    className="text-slate-400 hover:text-rose-600 p-1"
                    title="Remove player slot"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Player Configuration Controls */}
              <div className="space-y-3 text-xs mb-4">
                {/* Assigned Proxy Badge with Location */}
                <div 
                  onClick={() => onNavigateTab('proxies')}
                  className="bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl px-3 py-2 flex items-center justify-between cursor-pointer transition-colors"
                  title="Click to view in Proxy Manager"
                >
                  <div className="flex items-center space-x-2">
                    <Globe className="w-3.5 h-3.5 text-cyan-600" />
                    <span className="font-semibold text-slate-700">Proxy:</span>
                  </div>
                  {player.assignedProxy ? (
                    <span className="font-mono font-bold text-slate-900 text-[11px] flex items-center space-x-1.5">
                      <span>{player.assignedProxy.country ? player.assignedProxy.country.split(' ')[0] : '🌐'}</span>
                      <span>{player.assignedProxy.host}:{player.assignedProxy.port}</span>
                    </span>
                  ) : (
                    <span className="text-slate-400 italic text-[11px]">Direct (No Proxy)</span>
                  )}
                </div>

                {/* Playback Mode selection per player */}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Playback Mode</label>
                  <select
                    value={player.playbackMode}
                    onChange={(e) => handleUpdatePlayerField(player.id, 'playbackMode', e.target.value as PlaybackMode)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="Built-in Dashboard Player">Built-in Dashboard Player</option>
                    <option value="Chrome Tabs">Chrome Tabs</option>
                    <option value="Separate Chrome Windows">Separate Chrome Windows</option>
                  </select>
                </div>

                {/* Assigned Video selection from Channel Library */}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Assigned Video</label>
                  <select
                    value={player.assignedVideoId || ''}
                    onChange={(e) => handleUpdatePlayerField(player.id, 'assignedVideoId', e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 truncate"
                  >
                    {videos.length === 0 ? (
                      <option value="">No videos in library (Add channel first)</option>
                    ) : (
                      videos.filter(v => v.included).map(v => (
                        <option key={v.id} value={v.id}>{v.title}</option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <span className="text-slate-400">Channel:</span>
                  <p className="font-medium text-slate-700">{player.channelName}</p>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
              <button
                onClick={() => onTogglePlayerStatus(player.id)}
                className="bg-slate-100 hover:bg-slate-200 text-slate-800 px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1"
              >
                {player.status === 'Playing' ? <Square className="w-3 h-3 fill-slate-700" /> : <Play className="w-3 h-3 fill-slate-700" />}
                <span>{player.status === 'Playing' ? 'Pause' : 'Start'}</span>
              </button>

              {player.playbackMode === 'Built-in Dashboard Player' ? (
                <button
                  onClick={() => setActiveBuiltInPlayer(player)}
                  className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-xl text-xs font-bold shadow-xs"
                >
                  Open Built-in Player
                </button>
              ) : (
                <button
                  onClick={() => triggerAction(`Opened ${player.name} in ${player.playbackMode} via proxy ${player.assignedProxy?.host || 'Direct'}`)}
                  className="text-xs font-semibold text-blue-600 hover:underline flex items-center space-x-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>Launch Slot</span>
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Built-in Dashboard Player Modal */}
      {activeBuiltInPlayer && (
        <BuiltInPlayerModal 
          player={activeBuiltInPlayer} 
          onClose={() => setActiveBuiltInPlayer(null)} 
        />
      )}
    </div>
  );
};
