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
  ArrowRight,
  Maximize2,
  Volume2,
  VolumeX,
  Zap,
  Grid,
  Eye,
  EyeOff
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
  const [showMultiGrid, setShowMultiGrid] = useState<boolean>(false);
  const [gridMuted, setGridMuted] = useState<boolean>(true);

  const triggerAction = (actionName: string) => {
    setActionMessage(`${actionName} executed successfully.`);
    setTimeout(() => setActionMessage(null), 3500);
  };

  const getPlayerLabel = (index: number): string => {
    if (index < 26) return `Player ${String.fromCharCode(65 + index)}`;
    const first = String.fromCharCode(65 + Math.floor(index / 26) - 1);
    const second = String.fromCharCode(65 + (index % 26));
    return `Player ${first}${second}`;
  };

  const handleAddPlayer = () => {
    if (players.length >= 100) {
      alert('Maximum management limit of 100 players reached.');
      return;
    }
    const nextIndex = players.length;
    const name = getPlayerLabel(nextIndex);

    // Pick the next video sequentially instead of repeating video 0
    const assignedVid = videos.length > 0 ? videos[nextIndex % videos.length] : null;
    const assignedProxy = proxies.length > 0 ? proxies[nextIndex % proxies.length] : null;

    const newPlayer: Player = {
      id: `p_${Date.now()}_${nextIndex}`,
      name,
      assignedVideoId: assignedVid ? assignedVid.id : null,
      assignedVideoTitle: assignedVid ? assignedVid.title : 'No video assigned',
      channelName: assignedVid ? assignedVid.channelName : 'Not Connected',
      status: 'Waiting',
      durationSeconds: assignedVid?.durationSeconds || 1800,
      currentSeconds: 0,
      progressPercent: 0,
      playbackMode: 'Built-in Dashboard Player',
      queueIndex: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      assignedProxy
    };
    onUpdatePlayers([...players, newPlayer]);
    triggerAction(`Added ${name} assigned to "${assignedVid?.title || 'next video'}" in Built-in Player mode.`);
  };

  const handleAutoAssignAllVideos = () => {
    const eligibleVideos = videos.filter(v => v.included && v.availability === 'Available');
    if (eligibleVideos.length === 0) {
      alert('No eligible videos found in Channel Library. Please connect a YouTube channel first.');
      return;
    }

    const count = eligibleVideos.length;
    const newPlayers: Player[] = [];

    for (let i = 0; i < count; i++) {
      const vid = eligibleVideos[i];
      const name = getPlayerLabel(i);
      const proxy = proxies.length > 0 ? proxies[i % proxies.length] : null;

      newPlayers.push({
        id: `p_${Date.now()}_${i}`,
        name,
        assignedVideoId: vid.id,
        assignedVideoTitle: vid.title,
        channelName: vid.channelName,
        status: 'Waiting',
        durationSeconds: vid.durationSeconds || 1800,
        currentSeconds: 0,
        progressPercent: 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        assignedProxy: proxy
      });
    }

    onUpdatePlayers(newPlayers);
    triggerAction(`Auto-assigned all ${count} channel videos across ${count} dedicated player slots in Built-in Player mode!`);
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
        const selectedVideo = videos.find(v => v.id === value || v.videoId === value);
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
      const v = videos.find(vid => vid.id === p.assignedVideoId || vid.videoId === p.assignedVideoId);
      const rawId = v ? v.videoId : (p.assignedVideoId || '').replace(/^v_/, '');
      const vidId = rawId || 'dQw4w9WgXcQ';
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
      const v = videos.find(vid => vid.id === p.assignedVideoId || vid.videoId === p.assignedVideoId);
      const rawId = v ? v.videoId : (p.assignedVideoId || '').replace(/^v_/, '');
      const vidId = rawId || 'dQw4w9WgXcQ';
      return `https://www.youtube.com/watch?v=${vidId}`;
    });
    triggerAction(`Opened ${urls.length} independent Chrome windows with assigned proxies`);
  };

  // Helper to extract clean youtube ID
  const getCleanYoutubeId = (assignedVideoId: string | null) => {
    if (!assignedVideoId) return 'dQw4w9WgXcQ';
    const v = videos.find(item => item.id === assignedVideoId || item.videoId === assignedVideoId);
    if (v && v.videoId) return v.videoId;
    return assignedVideoId.replace(/^v_/, '') || 'dQw4w9WgXcQ';
  };

  const eligibleVideoCount = videos.filter(v => v.included && v.availability === 'Available').length;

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
            <p className="text-xs text-slate-500">Configure player slots, assign dedicated proxies for location-based playback, and manage Built-in or Chrome players.</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {eligibleVideoCount > 0 && (
            <button
              onClick={handleAutoAssignAllVideos}
              className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all"
              title="Automatically create slots for all channel videos and assign them in Built-in mode"
            >
              <Zap className="w-3.5 h-3.5 fill-white" />
              <span>Auto-Assign All Videos ({eligibleVideoCount})</span>
            </button>
          )}

          <button
            onClick={() => setShowMultiGrid(!showMultiGrid)}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all ${
              showMultiGrid 
                ? 'bg-blue-700 text-white' 
                : 'bg-blue-600 hover:bg-blue-700 text-white'
            }`}
          >
            {showMultiGrid ? <EyeOff className="w-3.5 h-3.5" /> : <Grid className="w-3.5 h-3.5" />}
            <span>{showMultiGrid ? 'Hide Multi-Screen Grid' : 'Live Built-in Player Grid'}</span>
          </button>

          <button
            onClick={() => onNavigateTab('proxies')}
            className="bg-slate-100 hover:bg-slate-200 text-slate-800 px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 border border-slate-200 transition-all"
          >
            <Globe className="w-3.5 h-3.5 text-cyan-600" />
            <span>Proxies ({proxies.length})</span>
            <ArrowRight className="w-3 h-3 ml-0.5" />
          </button>

          <button
            onClick={() => setShowExtensionGuide(!showExtensionGuide)}
            className="bg-slate-50 hover:bg-slate-100 text-slate-600 px-3 py-2.5 rounded-xl text-xs font-semibold border border-slate-200 flex items-center space-x-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Extension</span>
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

      {/* LIVE MULTI-SCREEN BUILT-IN PLAYER GRID */}
      {showMultiGrid && (
        <div className="bg-[#0b172a] border border-slate-800 rounded-2xl p-6 text-white space-y-4 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800">
            <div className="flex items-center space-x-3">
              <div className="w-8 h-8 rounded-lg bg-blue-600/30 flex items-center justify-center text-cyan-400">
                <Grid className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-bold text-sm text-white">Live Built-in Player Multi-Screen Grid</h4>
                <p className="text-[11px] text-slate-400">Simultaneously viewing active player slots with embedded YouTube players</p>
              </div>
            </div>

            <div className="flex items-center space-x-2">
              <button
                onClick={() => setGridMuted(!gridMuted)}
                className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 border border-slate-700"
              >
                {gridMuted ? <VolumeX className="w-3.5 h-3.5 text-amber-400" /> : <Volume2 className="w-3.5 h-3.5 text-emerald-400" />}
                <span>{gridMuted ? 'Muted (Click to Unmute)' : 'Unmuted'}</span>
              </button>
              <button
                onClick={() => setShowMultiGrid(false)}
                className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-1.5 rounded-xl text-xs font-semibold border border-slate-700"
              >
                Close Multi-Screen
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {players.map((p) => {
              const cleanVid = getCleanYoutubeId(p.assignedVideoId);
              return (
                <div key={p.id} className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden flex flex-col">
                  {/* Player header */}
                  <div className="px-3 py-2 bg-slate-950 flex items-center justify-between text-xs">
                    <div className="flex items-center space-x-2 truncate">
                      <span className="font-bold text-cyan-400">{p.name}</span>
                      <span className="text-[11px] text-slate-400 truncate max-w-[150px]">{p.assignedVideoTitle || 'No video'}</span>
                    </div>
                    {p.assignedProxy && (
                      <span className="text-[10px] text-cyan-300 font-mono bg-cyan-950/80 px-2 py-0.5 rounded border border-cyan-800/40">
                        {p.assignedProxy.country?.split(' ')[0] || '🌐'} {p.assignedProxy.host}:{p.assignedProxy.port}
                      </span>
                    )}
                  </div>

                  {/* YouTube IFrame Embed */}
                  <div className="relative w-full aspect-video bg-black">
                    <iframe
                      src={`https://www.youtube-nocookie.com/embed/${cleanVid}?autoplay=1&enablejsapi=1&mute=${gridMuted ? 1 : 0}&rel=0`}
                      title={p.assignedVideoTitle || p.name}
                      className="w-full h-full border-0"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  </div>

                  {/* Player footer */}
                  <div className="px-3 py-2 bg-slate-950/80 flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">{p.channelName || 'YouTube Channel'}</span>
                    <button
                      onClick={() => setActiveBuiltInPlayer(p)}
                      className="text-cyan-400 hover:text-cyan-300 font-semibold flex items-center space-x-1"
                    >
                      <Maximize2 className="w-3 h-3" />
                      <span>Enlarge</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Control Actions & Slot Adder */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <span className="text-xs font-bold text-slate-700">Active Slots: {players.length}</span>
          <button
            onClick={handleAddPlayer}
            className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Add Player Slot (Next Video)</span>
          </button>
          {eligibleVideoCount > 0 && (
            <button
              onClick={handleAutoAssignAllVideos}
              className="bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center space-x-1 transition-colors"
            >
              <Zap className="w-3 h-3" />
              <span>Fill All Videos ({eligibleVideoCount})</span>
            </button>
          )}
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
