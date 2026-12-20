import React, { useState, useEffect } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { OverviewDashboard } from './components/OverviewDashboard';
import { ChannelLibraryView } from './components/ChannelLibraryView';
import { PlayerManagerView } from './components/PlayerManagerView';
import { ProxyManagerView, parseProxyLines } from './components/ProxyManagerView';
import { QueueView } from './components/QueueView';
import { PlaybackHistoryView } from './components/PlaybackHistoryView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { Player, VideoItem, ConnectedChannel, RecentEvent, PlaybackHistoryRecord, AppSettings, ProxyItem } from './types';
import { initialSettings } from './mockData';

// Pre-load the user's uploaded 10 Webshare proxies
const initialWebshareRaw = `45.38.107.97:6014:fipnityt:smf26fi256z9
198.23.243.226:6361:fipnityt:smf26fi256z9
38.154.185.97:6370:fipnityt:smf26fi256z9
198.46.161.42:5092:fipnityt:smf26fi256z9
64.137.10.153:5803:fipnityt:smf26fi256z9
104.164.49.38:7693:fipnityt:smf26fi256z9
23.26.71.145:5628:fipnityt:smf26fi256z9
104.239.107.47:5699:fipnityt:smf26fi256z9
23.229.19.94:8689:fipnityt:smf26fi256z9
2.57.20.2:6983:fipnityt:smf26fi256z9`;

const initialLoadedProxies = parseProxyLines(initialWebshareRaw);

export default function App() {
  const [activeTab, setActiveTab] = useState<string>('overview');
  const [mobileOpen, setMobileOpen] = useState<boolean>(false);

  // Clear any old mock cache on boot
  useEffect(() => {
    localStorage.clear();
  }, []);

  const [proxies, setProxies] = useState<ProxyItem[]>(() => {
    // Pre-populate with user's uploaded Webshare proxies and assign to players
    return initialLoadedProxies.map((prx, idx) => {
      const playerLetter = idx < 5 ? `Player ${String.fromCharCode(65 + idx)}` : undefined;
      return { ...prx, assignedPlayerName: playerLetter };
    });
  });

  // Pure in-memory React state with assigned proxies
  const [players, setPlayers] = useState<Player[]>([
    {
      id: 'p1',
      name: 'Player A',
      assignedVideoId: null,
      assignedVideoTitle: null,
      channelName: 'Not Connected',
      status: 'Waiting',
      durationSeconds: 1800,
      currentSeconds: 0,
      progressPercent: 0,
      playbackMode: 'Built-in Dashboard Player',
      queueIndex: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      assignedProxy: initialLoadedProxies[0]
    },
    {
      id: 'p2',
      name: 'Player B',
      assignedVideoId: null,
      assignedVideoTitle: null,
      channelName: 'Not Connected',
      status: 'Waiting',
      durationSeconds: 1800,
      currentSeconds: 0,
      progressPercent: 0,
      playbackMode: 'Built-in Dashboard Player',
      queueIndex: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      assignedProxy: initialLoadedProxies[1]
    },
    {
      id: 'p3',
      name: 'Player C',
      assignedVideoId: null,
      assignedVideoTitle: null,
      channelName: 'Not Connected',
      status: 'Waiting',
      durationSeconds: 1800,
      currentSeconds: 0,
      progressPercent: 0,
      playbackMode: 'Built-in Dashboard Player',
      queueIndex: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      assignedProxy: initialLoadedProxies[2]
    },
    {
      id: 'p4',
      name: 'Player D',
      assignedVideoId: null,
      assignedVideoTitle: null,
      channelName: 'Not Connected',
      status: 'Waiting',
      durationSeconds: 1800,
      currentSeconds: 0,
      progressPercent: 0,
      playbackMode: 'Built-in Dashboard Player',
      queueIndex: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      assignedProxy: initialLoadedProxies[3]
    },
    {
      id: 'p5',
      name: 'Player E',
      assignedVideoId: null,
      assignedVideoTitle: null,
      channelName: 'Not Connected',
      status: 'Waiting',
      durationSeconds: 1800,
      currentSeconds: 0,
      progressPercent: 0,
      playbackMode: 'Built-in Dashboard Player',
      queueIndex: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      assignedProxy: initialLoadedProxies[4]
    }
  ]);

  const [videos, setVideos] = useState<VideoItem[]>([]);
  const [channels, setChannels] = useState<ConnectedChannel[]>([]);
  const [playerQueues, setPlayerQueues] = useState<Record<string, string[]>>({});
  const [events, setEvents] = useState<RecentEvent[]>([]);
  const [history, setHistory] = useState<PlaybackHistoryRecord[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    ...initialSettings,
    playbackMode: 'Built-in Dashboard Player',
    playerCount: 5,
    extensionConnected: false
  });

  // Active Playback Timer
  useEffect(() => {
    const timer = setInterval(() => {
      setPlayers(prev => prev.map(p => {
        if (p.status === 'Playing') {
          const nextSec = p.currentSeconds + 1;
          const prog = p.durationSeconds > 0 ? Math.min(100, Math.round((nextSec / p.durationSeconds) * 100)) : 0;
          return {
            ...p,
            currentSeconds: nextSec,
            progressPercent: prog
          };
        }
        return p;
      }));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Automatic Queue Generation & Sequential Assignment Engine
  const generateAndAssignQueues = (currentVideos = videos, currentPlayers = players) => {
    const eligibleVideos = currentVideos.filter(v => v.included && v.availability === 'Available');
    if (eligibleVideos.length === 0) {
      alert('No eligible videos found. Please connect a YouTube channel in the Channel Library first.');
      return;
    }

    if (currentPlayers.length === 0) {
      alert('No player slots available.');
      return;
    }

    const shuffleArray = (array: string[]) => {
      const arr = [...array];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    };

    const eligibleIds = eligibleVideos.map(v => v.id);
    const newQueues: Record<string, string[]> = {};

    currentPlayers.forEach((p, idx) => {
      const shuffled = shuffleArray(eligibleIds);
      newQueues[p.id] = shuffled;
      const assignedVidId = shuffled[idx % shuffled.length];
      const assignedVid = currentVideos.find(v => v.id === assignedVidId) || eligibleVideos[0];
      p.assignedVideoId = assignedVid.id;
      p.assignedVideoTitle = assignedVid.title;
      p.channelName = assignedVid.channelName;
      p.playbackMode = settings.playbackMode;
      p.queueIndex = 0;
    });

    setPlayerQueues(newQueues);
    setPlayers([...currentPlayers]);

    const newEv: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'assigned',
      message: `Automatically distributed discovered channel videos sequentially across ${currentPlayers.length} player slots in ${settings.playbackMode} mode.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev]);
  };

  const handleShuffleQueue = () => {
    generateAndAssignQueues();
  };

  const handleSkipVideo = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const q = playerQueues[playerId] || [];
      if (q.length === 0) return p;
      const nextIndex = (p.queueIndex + 1) % q.length;
      const nextVidId = q[nextIndex];
      const nextVid = videos.find(v => v.id === nextVidId) || videos[0];
      return {
        ...p,
        queueIndex: nextIndex,
        assignedVideoId: nextVid?.id || null,
        assignedVideoTitle: nextVid?.title || null,
        skippedCount: p.skippedCount + 1
      };
    }));
  };

  const handleRetryVideo = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      return { ...p, status: 'Playing' };
    }));
  };

  const handleClearQueue = (playerId: string) => {
    setPlayerQueues(prev => ({ ...prev, [playerId]: [] }));
  };

  const handleResetRotation = () => {
    generateAndAssignQueues();
    setPlayers(prev => prev.map(p => ({ ...p, completedCount: 0, failedCount: 0, skippedCount: 0, queueIndex: 0 })));
  };

  const handleUpdateSettings = (newSettings: Partial<AppSettings>) => {
    setSettings(prev => ({ ...prev, ...newSettings }));
  };

  const handleStartPlayback = () => {
    if (players.length === 0) {
      alert('No player slots configured. Please go to Player Manager to add player slots.');
      setActiveTab('players');
      return;
    }

    const hasAssigned = players.some(p => p.assignedVideoId);
    if (!hasAssigned) {
      if (videos.length > 0) {
        generateAndAssignQueues();
      } else {
        alert('No videos available. Please connect a YouTube channel in the Channel Library first.');
        setActiveTab('channels');
        return;
      }
    }

    setPlayers(prev => prev.map(p => ({ ...p, status: 'Playing' })));
    const newEvent: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'start',
      message: `Playback session started in ${settings.playbackMode} mode across active player slots.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEvent, ...prev]);
  };

  // Global Controls: Play All, Pause All
  const handlePlayAll = () => {
    if (videos.length > 0 && !players.some(p => p.assignedVideoId)) {
      generateAndAssignQueues();
    }
    setPlayers(prev => prev.map(p => ({ ...p, status: 'Playing' })));
    const newEv: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'start',
      message: 'Global command: Play All executed across all player slots.',
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev]);
  };

  const handlePauseAll = () => {
    setPlayers(prev => prev.map(p => ({ ...p, status: 'Stopped' })));
    const newEv: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'stopped',
      message: 'Global command: Pause/Stop All executed.',
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev]);
  };

  const handleTogglePlayerStatus = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const nextStatus = p.status === 'Playing' ? 'Stopped' : 'Playing';
      const newEv: RecentEvent = {
        id: `e_${Date.now()}`,
        type: nextStatus === 'Playing' ? 'start' : 'stopped',
        message: `${p.name} status changed to ${nextStatus}`,
        timestamp: new Date().toISOString(),
        timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
      };
      setEvents(evs => [newEv, ...evs]);
      return { ...p, status: nextStatus };
    }));
  };

  const handleToggleIncludeVideo = (videoId: string) => {
    setVideos(prev => prev.map(v => v.id === videoId ? { ...v, included: !v.included } : v));
  };

  const handleSelectAllVideos = (include: boolean) => {
    setVideos(prev => prev.map(v => ({ ...v, included: include })));
  };

  const handleAddChannel = async (channelUrl: string) => {
    const res = await fetch(`/api/youtube/channel?q=${encodeURIComponent(channelUrl)}`);
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to discover channel. Please verify YouTube API key co-configured in Settings.');
    }

    const newChannel: ConnectedChannel = data.channel;
    if (channels.some(c => c.id === newChannel.id)) {
      throw new Error('This channel is already connected to your library.');
    }

    const updatedChannels = [newChannel, ...channels];
    setChannels(updatedChannels);

    const vRes = await fetch(`/api/youtube/videos?playlistId=${newChannel.uploadsPlaylistId}`);
    const vData = await vRes.json();
    let updatedVideos = videos;
    if (vRes.ok && vData.videos) {
      const existingVideoIds = new Set(videos.map(v => v.videoId));
      const freshVideos = vData.videos.filter((v: VideoItem) => !existingVideoIds.has(v.videoId));
      updatedVideos = [...freshVideos, ...videos];
      setVideos(updatedVideos);
    }

    if (updatedVideos.length > 0 && players.length > 0) {
      generateAndAssignQueues(updatedVideos, players);
    }

    const newEv: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'assigned',
      message: `Connected channel "${newChannel.title}" and auto-assigned videos to player slots in ${settings.playbackMode} mode.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev]);
  };

  const handleRemoveChannel = (channelId: string) => {
    const chToRemove = channels.find(c => c.id === channelId);
    setChannels(prev => prev.filter(c => c.id !== channelId));
    if (chToRemove) {
      setVideos(prev => prev.filter(v => v.channelName !== chToRemove.title));
    }
  };

  const handleRefreshChannel = async (channelId: string) => {
    const ch = channels.find(c => c.id === channelId);
    if (!ch) return;

    try {
      const vRes = await fetch(`/api/youtube/videos?playlistId=${ch.uploadsPlaylistId}`);
      const vData = await vRes.json();
      if (vRes.ok && vData.videos) {
        const existingVideoIds = new Set(videos.map(v => v.videoId));
        const freshVideos = vData.videos.filter((v: VideoItem) => !existingVideoIds.has(v.videoId));
        if (freshVideos.length > 0) {
          const newVids = [...freshVideos, ...videos];
          setVideos(newVids);
          generateAndAssignQueues(newVids, players);
        }
      }
      setChannels(prev => prev.map(c => c.id === channelId ? { ...c, lastSynced: new Date().toISOString() } : c));
      
      const newEv: RecentEvent = {
        id: `e_${Date.now()}`,
        type: 'assigned',
        message: `Synchronized channel "${ch.title}" successfully.`,
        timestamp: new Date().toISOString(),
        timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
      };
      setEvents(prev => [newEv, ...prev]);
    } catch (err: any) {
      console.error('Channel synchronization error:', err);
      alert(err.message || 'Channel synchronization failed.');
    }
  };

  const handleRefreshAll = () => {
    const newEv: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'start',
      message: 'System telemetry refreshed.',
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev]);
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] flex font-sans antialiased text-slate-900">
      {/* Sidebar Navigation */}
      <Sidebar 
        activeTab={activeTab} 
        setActiveTab={setActiveTab} 
        mobileOpen={mobileOpen} 
        setMobileOpen={setMobileOpen} 
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <Header 
          title={
            activeTab === 'overview' ? 'Vantage Play Dashboard' :
            activeTab === 'channels' ? 'Channel Library' :
            activeTab === 'players' ? 'Player Manager' :
            activeTab === 'proxies' ? 'Proxy Manager' :
            activeTab === 'queue' ? 'Video Queue' :
            activeTab === 'history' ? 'Playback History' :
            activeTab === 'reports' ? 'Playback Reports' : 'Application Settings'
          }
          subtitle={
            activeTab === 'overview' ? 'Control and monitor your multi-player video playback.' :
            activeTab === 'channels' ? 'Manage discovered videos and channel connections.' :
            activeTab === 'players' ? 'Configure player slots, Chrome tabs, and window instances.' :
            activeTab === 'proxies' ? 'Upload, manage, and assign proxies across active player slots.' :
            activeTab === 'queue' ? 'Manage individual player queues and random rotation.' :
            activeTab === 'history' ? 'Review session logs, duration, and completion statuses.' :
            activeTab === 'reports' ? 'Analyze watch time and performance metrics.' : 'Adjust global preferences and account settings.'
          }
          onRefresh={handleRefreshAll}
          setMobileOpen={setMobileOpen}
        />

        <main className="flex-1 p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewDashboard 
              players={players}
              events={events}
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              onStartPlayback={handleStartPlayback}
              onPlayAll={handlePlayAll}
              onPauseAll={handlePauseAll}
              onTogglePlayerStatus={handleTogglePlayerStatus}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === 'channels' && (
            <ChannelLibraryView 
              videos={videos}
              channels={channels}
              onToggleInclude={handleToggleIncludeVideo}
              onSelectAll={handleSelectAllVideos}
              onAddChannel={handleAddChannel}
              onRemoveChannel={handleRemoveChannel}
              onRefreshChannel={handleRefreshChannel}
            />
          )}

          {activeTab === 'players' && (
            <PlayerManagerView 
              players={players}
              videos={videos}
              settings={settings}
              proxies={proxies}
              onUpdatePlayers={setPlayers}
              onTogglePlayerStatus={handleTogglePlayerStatus}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === 'proxies' && (
            <ProxyManagerView 
              players={players}
              proxies={proxies}
              onUpdateProxies={setProxies}
              onUpdatePlayers={setPlayers}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === 'queue' && (
            <QueueView 
              players={players}
              videos={videos}
              settings={settings}
              playerQueues={playerQueues}
              onGenerateQueue={generateAndAssignQueues}
              onShuffleQueue={handleShuffleQueue}
              onSkipVideo={handleSkipVideo}
              onRetryVideo={handleRetryVideo}
              onClearQueue={handleClearQueue}
              onResetRotation={handleResetRotation}
            />
          )}

          {activeTab === 'history' && (
            <PlaybackHistoryView history={history} />
          )}

          {activeTab === 'reports' && (
            <ReportsView 
              players={players}
              videos={videos}
              history={history}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView 
              settings={settings}
              players={players}
              channels={channels}
              onUpdateSettings={handleUpdateSettings}
            />
          )}
        </main>
      </div>
    </div>
  );
}
