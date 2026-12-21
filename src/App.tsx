import React, { useState, useEffect, useRef } from 'react';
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
import { Player, VideoItem, ConnectedChannel, RecentEvent, PlaybackHistoryRecord, AppSettings, ProxyItem, ChannelViewSnapshot } from './types';
import { initialSettings } from './mockData';
import { pickRandomPlaybackSpeed, syncAudioAndSpeedToWindow, syncPlayerAudioAndSpeed } from './utils/youtubeControl';
import {
  loadViewSnapshots,
  mergeChannelViewSnapshot,
  resetBaselineSnapshot,
  deleteChannelSnapshot
} from './utils/viewTracker';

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
  const [viewSnapshots, setViewSnapshots] = useState<Record<string, ChannelViewSnapshot>>(() => loadViewSnapshots());
  const [returningChannelAlert, setReturningChannelAlert] = useState<{
    channelId: string;
    title: string;
    importCount: number;
    viewsBefore: number;
    viewsAfter: number;
    videoBeforeTotal: number;
    videoAfterTotal: number;
  } | null>(null);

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
      roundsCompleted: 0,
      volume: 25,
      isMuted: false,
      playbackRate: 1,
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
      roundsCompleted: 0,
      volume: 25,
      isMuted: false,
      playbackRate: 1,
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
      roundsCompleted: 0,
      volume: 25,
      isMuted: false,
      playbackRate: 1,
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
      roundsCompleted: 0,
      volume: 25,
      isMuted: false,
      playbackRate: 1,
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
      roundsCompleted: 0,
      volume: 25,
      isMuted: false,
      playbackRate: 1,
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
    extensionConnected: false,
    autoRotateOnEnd: true,
    maxRotationRounds: 50,
    stopReadingTimeWhenEnded: true,
    masterVolume: 25,
    masterMuted: false,
    randomizeSpeedOnRotate: false
  });

  // Live refs for YouTube postMessage listener so volume/speed sync never goes stale
  const playersRef = useRef(players);
  playersRef.current = players;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Prevent double-rotation when YouTube fires multiple ended events rapidly
  const rotatingLockRef = useRef<Record<string, number>>({});

  // Master & Per-Player Audio Volume Controls (Never forces mute when lowering slider to 1%-3%)
  const handleMasterVolumeChange = (volume: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    setSettings(prev => ({ ...prev, masterVolume: clamped, masterMuted: false }));
    setPlayers(prev => {
      const next = prev.map(p => ({ ...p, volume: clamped, isMuted: false }));
      next.forEach(p => syncPlayerAudioAndSpeed(p, clamped, false));
      return next;
    });
  };

  const handleMasterMuteToggle = () => {
    const nextMuted = !settings.masterMuted;
    setSettings(prev => ({ ...prev, masterMuted: nextMuted }));
    setPlayers(prev => {
      const next = prev.map(p => ({ ...p, isMuted: nextMuted }));
      next.forEach(p => syncPlayerAudioAndSpeed(p, settings.masterVolume, nextMuted));
      return next;
    });
  };

  const handlePlayerVolumeChange = (playerId: string, volume: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const updated = { ...p, volume: clamped, isMuted: false };
      syncPlayerAudioAndSpeed(updated, settings.masterVolume, false);
      return updated;
    }));
  };

  const handlePlayerMuteToggle = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const nextMuted = !(p.isMuted ?? settings.masterMuted);
      const updated = { ...p, isMuted: nextMuted };
      syncPlayerAudioAndSpeed(updated, settings.masterVolume, nextMuted);
      return updated;
    }));
  };

  // Fast-Forward & Random Speed Controls (1x, 1.25x, 1.5x, 2x)
  const handleSetPlayerSpeed = (playerId: string, rate: number) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const updated = { ...p, playbackRate: rate };
      syncPlayerAudioAndSpeed(updated, settings.masterVolume, settings.masterMuted);
      return updated;
    }));
  };

  const handleRandomizePlayerSpeed = (playerId: string) => {
    setPlayers(prev => prev.map(p => {
      if (p.id !== playerId) return p;
      const nextSpeed = pickRandomPlaybackSpeed(p.playbackRate);
      const updated = { ...p, playbackRate: nextSpeed };
      syncPlayerAudioAndSpeed(updated, settings.masterVolume, settings.masterMuted);
      return updated;
    }));
  };

  const handleSetAllSpeed = (rate: number) => {
    setPlayers(prev => {
      const next = prev.map(p => ({ ...p, playbackRate: rate }));
      next.forEach(p => syncPlayerAudioAndSpeed(p, settings.masterVolume, settings.masterMuted));
      return next;
    });
    const ev: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'assigned',
      message: `Playback speed set to ${rate}x across all player slots.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(evs => [ev, ...evs.slice(0, 49)]);
  };

  const handleRandomizeAllSpeeds = () => {
    const summaryParts: string[] = [];
    setPlayers(prev => {
      const next = prev.map(p => {
        const nextSpeed = pickRandomPlaybackSpeed(p.playbackRate);
        summaryParts.push(`${p.name}:${nextSpeed}x`);
        return { ...p, playbackRate: nextSpeed };
      });
      next.forEach(p => syncPlayerAudioAndSpeed(p, settings.masterVolume, settings.masterMuted));
      return next;
    });
    const ev: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'assigned',
      message: `Random fast-forward speeds applied (${summaryParts.slice(0, 4).join(', ')}${summaryParts.length > 4 ? '...' : ''}).`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(evs => [ev, ...evs.slice(0, 49)]);
  };

  // Auto-Rotation Engine: Rotates a player to their next video in sequence
  const handleRotatePlayerToNext = (playerId: string, forceManual = false) => {
    const nowMs = Date.now();
    if (!forceManual && rotatingLockRef.current[playerId] && nowMs - rotatingLockRef.current[playerId] < 1500) {
      return;
    }
    rotatingLockRef.current[playerId] = nowMs;

    setPlayers(prevPlayers => {
      const p = prevPlayers.find(item => item.id === playerId);
      if (!p) return prevPlayers;

      // 1. Get current video queue
      const q = playerQueues[playerId] || [];
      const eligibleVideos = videos.filter(v => v.included && v.availability === 'Available');
      const videoList = q.length > 0 ? q : eligibleVideos.map(v => v.id);

      if (videoList.length === 0) {
        return prevPlayers.map(item => item.id === playerId ? { ...item, status: 'Ended', currentSeconds: item.durationSeconds, progressPercent: 100 } : item);
      }

      // 2. Next queue index
      let nextIndex = p.queueIndex + 1;
      let nextRounds = p.roundsCompleted || 0;

      if (nextIndex >= videoList.length) {
        // 1 full round of all videos finished!
        nextIndex = 0;
        nextRounds += 1;

        // Check target rounds (e.g. 50 rounds)
        const targetRounds = settings.maxRotationRounds || 0;
        if (targetRounds > 0 && nextRounds >= targetRounds) {
          const finishEv: RecentEvent = {
            id: `e_${Date.now()}_${p.id}`,
            type: 'completed',
            message: `Bot target reached: ${p.name} completed all ${targetRounds} rotation rounds! Playback stopped.`,
            timestamp: new Date().toISOString(),
            timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
          };
          setEvents(evs => [finishEv, ...evs]);

          return prevPlayers.map(item => item.id === playerId ? {
            ...item,
            status: 'Ended',
            roundsCompleted: nextRounds,
            completedCount: item.completedCount + 1,
            currentSeconds: item.durationSeconds,
            progressPercent: 100
          } : item);
        }
      }

      // 3. Select next video in rotation (A -> B -> C -> D ...)
      const nextVidId = videoList[nextIndex];
      const nextVid = videos.find(v => v.id === nextVidId || v.videoId === nextVidId) || eligibleVideos[nextIndex % eligibleVideos.length];

      // 4. Record to history
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const histItem: PlaybackHistoryRecord = {
        id: `h_${Date.now()}_${p.id}`,
        playerName: p.name,
        videoTitle: p.assignedVideoTitle || 'Video',
        channelName: p.channelName,
        sessionStart: now,
        sessionEnd: now,
        accumulatedTime: `${Math.floor(p.currentSeconds / 60)}m ${p.currentSeconds % 60}s`,
        completionStatus: 'Completed'
      };
      setHistory(h => [histItem, ...h.slice(0, 99)]);

      const rotateEv: RecentEvent = {
        id: `e_${Date.now()}_${p.id}`,
        type: 'assigned',
        message: `${p.name} finished video -> auto-rotated to "${nextVid?.title || 'Next Video'}" (Round ${nextRounds + 1}/${settings.maxRotationRounds || 'Endless'})`,
        timestamp: new Date().toISOString(),
        timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
      };
      setEvents(evs => [rotateEv, ...evs.slice(0, 49)]);

      return prevPlayers.map(item => item.id === playerId ? {
        ...item,
        assignedVideoId: nextVid?.id || null,
        assignedVideoTitle: nextVid?.title || null,
        channelName: nextVid?.channelName || item.channelName,
        durationSeconds: nextVid?.durationSeconds || 1800,
        currentSeconds: 0,
        progressPercent: 0,
        queueIndex: nextIndex,
        completedCount: item.completedCount + 1,
        roundsCompleted: nextRounds,
        playbackRate: settings.randomizeSpeedOnRotate ? pickRandomPlaybackSpeed(item.playbackRate) : (item.playbackRate ?? 1),
        status: 'Playing'
      } : item);
    });
  };

  // Rotate all players to their next video in sequence
  const handleRotateAllPlayersToNext = () => {
    players.forEach(p => handleRotatePlayerToNext(p.id, true));
  };

  // Reset rotation round counters
  const handleResetRounds = () => {
    setPlayers(prev => prev.map(p => ({ ...p, roundsCompleted: 0 })));
    const ev: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'retry',
      message: 'Reset rotation round counters for all player slots to 0.',
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(evs => [ev, ...evs]);
  };

  // Active Playback Timer & Auto-Rotation Trigger
  useEffect(() => {
    const timer = setInterval(() => {
      setPlayers(prevPlayers => {
        const playersToRotate: string[] = [];

        const updated: Player[] = prevPlayers.map((p): Player => {
          // Only read time while actively Playing; never read time if Stopped, Paused, Waiting, or Ended
          if (p.status !== 'Playing') {
            return p;
          }

          const targetDuration = p.durationSeconds > 0 ? p.durationSeconds : 1800;
          if (p.currentSeconds >= targetDuration) {
            if (settings.autoRotateOnEnd) {
              playersToRotate.push(p.id);
              return p;
            }
            return {
              ...p,
              status: 'Ended',
              currentSeconds: targetDuration,
              progressPercent: 100
            };
          }

          const speed = p.playbackRate || 1;
          const nextSec = Math.min(targetDuration, p.currentSeconds + speed);
          const nextTotal = (p.totalWatchSeconds ?? Math.floor(p.currentSeconds)) + 1;

          if (nextSec >= targetDuration) {
            // Video finished! Stop reading time past duration
            if (settings.autoRotateOnEnd) {
              playersToRotate.push(p.id);
              return {
                ...p,
                currentSeconds: targetDuration,
                totalWatchSeconds: nextTotal,
                progressPercent: 100
              };
            } else {
              // Auto-rotate disabled: stop reading time and mark Ended
              return {
                ...p,
                status: 'Ended',
                currentSeconds: targetDuration,
                totalWatchSeconds: nextTotal,
                progressPercent: 100
              };
            }
          }

          const prog = Math.min(100, Math.round((nextSec / targetDuration) * 100));
          return {
            ...p,
            currentSeconds: nextSec,
            totalWatchSeconds: nextTotal,
            progressPercent: prog
          };
        });

        if (playersToRotate.length > 0) {
          setTimeout(() => {
            playersToRotate.forEach(id => handleRotatePlayerToNext(id));
          }, 0);
        }

        return updated;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [settings.autoRotateOnEnd, settings.maxRotationRounds, playerQueues, videos]);

  // YouTube IFrame PostMessage Listener (Instant completion detection, pause detection, and duration sync)
  useEffect(() => {
    const handleYouTubeMessage = (event: MessageEvent) => {
      if (!event.origin.includes('youtube.com') && !event.origin.includes('youtube-nocookie.com')) {
        return;
      }

      let payload: any = null;
      if (typeof event.data === 'string') {
        try {
          payload = JSON.parse(event.data);
        } catch (e) {
          return;
        }
      } else if (typeof event.data === 'object' && event.data !== null) {
        payload = event.data;
      }

      if (!payload) return;

      // Identify which player slot sent this message
      const iframes = document.querySelectorAll('iframe');
      let targetPlayerId: string | null = null;
      iframes.forEach(iframe => {
        if (iframe.contentWindow === event.source) {
          const pId = iframe.getAttribute('data-player-id') || iframe.id.replace(/^yt-iframe-/, '');
          if (pId) targetPlayerId = pId;
        }
      });

      if (!targetPlayerId) return;

      // 0. Sync initial volume (without muting) and playbackRate when YouTube iframe becomes ready
      if (payload.event === 'onReady') {
        const matchedPlayer = playersRef.current.find(p => p.id === targetPlayerId);
        if (matchedPlayer) {
          syncAudioAndSpeedToWindow(
            event.source as Window,
            matchedPlayer,
            settingsRef.current.masterVolume,
            settingsRef.current.masterMuted
          );
        }
      }

      // 1. Sync real duration & currentTime from YouTube IFrame API
      if (payload.event === 'infoDelivery' && payload.info) {
        const realDuration = payload.info.duration ? Math.round(payload.info.duration) : 0;
        const realCurrent = typeof payload.info.currentTime === 'number' ? Math.round(payload.info.currentTime) : null;

        if (realDuration > 0 || realCurrent !== null) {
          setPlayers(prev => prev.map(p => {
            if (p.id !== targetPlayerId) return p;
            const nextDur = realDuration > 0 ? realDuration : p.durationSeconds;
            const nextCur = realCurrent !== null && Math.abs(realCurrent - p.currentSeconds) > 2
              ? Math.min(nextDur, realCurrent)
              : p.currentSeconds;
            const prog = nextDur > 0 ? Math.min(100, Math.round((nextCur / nextDur) * 100)) : p.progressPercent;
            return { ...p, durationSeconds: nextDur, currentSeconds: nextCur, progressPercent: prog };
          }));
        }
      }

      const playerState =
        payload.event === 'infoDelivery' ? payload.info?.playerState :
        payload.event === 'onStateChange' ? payload.info : undefined;

      // When playback starts playing (1), ensure volume & fast-forward speed remain synced
      if (playerState === 1) {
        const matchedPlayer = playersRef.current.find(p => p.id === targetPlayerId);
        if (matchedPlayer) {
          syncAudioAndSpeedToWindow(
            event.source as Window,
            matchedPlayer,
            settingsRef.current.masterVolume,
            settingsRef.current.masterMuted
          );
        }
      }

      // 2. If user clicked Pause inside the YouTube player, stop reading time
      if (playerState === 2) {
        setPlayers(prev => prev.map(p => {
          if (p.id === targetPlayerId && p.status === 'Playing' && p.currentSeconds > 1) {
            return { ...p, status: 'Paused' };
          }
          return p;
        }));
      }

      // 3. Detect video ended (playerState === 0)
      if (playerState === 0) {
        if (settings.autoRotateOnEnd) {
          handleRotatePlayerToNext(targetPlayerId);
        } else {
          setPlayers(prev => prev.map(p => {
            if (p.id === targetPlayerId && p.status === 'Playing') {
              return { ...p, status: 'Ended', currentSeconds: p.durationSeconds, progressPercent: 100 };
            }
            return p;
          }));
        }
      }
    };

    window.addEventListener('message', handleYouTubeMessage);
    return () => window.removeEventListener('message', handleYouTubeMessage);
  }, [playerQueues, videos, settings.maxRotationRounds, settings.autoRotateOnEnd]);

  // Helper for generating player slot names A-Z, AA-ZZ
  const getPlayerName = (index: number): string => {
    if (index < 26) return `Player ${String.fromCharCode(65 + index)}`;
    const first = String.fromCharCode(65 + Math.floor(index / 26) - 1);
    const second = String.fromCharCode(65 + (index % 26));
    return `Player ${first}${second}`;
  };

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

    const eligibleIds = eligibleVideos.map(v => v.id);
    const newQueues: Record<string, string[]> = {};

    currentPlayers.forEach((p, idx) => {
      // Create ordered queue starting with this slot's video
      const q: string[] = [];
      for (let j = 0; j < eligibleIds.length; j++) {
        q.push(eligibleIds[(idx + j) % eligibleIds.length]);
      }
      newQueues[p.id] = q;

      const assignedVid = eligibleVideos[idx % eligibleVideos.length];
      p.assignedVideoId = assignedVid.id;
      p.assignedVideoTitle = assignedVid.title;
      p.channelName = assignedVid.channelName;
      p.durationSeconds = assignedVid.durationSeconds || 1800;
      p.playbackMode = settings.playbackMode || 'Built-in Dashboard Player';
      p.queueIndex = 0;
      if (!p.assignedProxy && proxies.length > 0) {
        p.assignedProxy = proxies[idx % proxies.length];
      }
    });

    setPlayerQueues(newQueues);
    setPlayers([...currentPlayers]);

    const newEv: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'assigned',
      message: `Sequentially assigned ${Math.min(eligibleVideos.length, currentPlayers.length)} channel videos across ${currentPlayers.length} player slots in ${settings.playbackMode} mode.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev]);
  };

  // One-click Auto Assign all channel videos to dedicated Built-in player slots
  const handleAutoAssignAllToBuiltIn = (overrideVideos?: VideoItem[], autoExpand = true) => {
    const vids = overrideVideos || videos;
    const eligibleVideos = vids.filter(v => v.included && v.availability === 'Available');
    if (eligibleVideos.length === 0) {
      alert('No eligible videos found in Channel Library. Please connect a YouTube channel first.');
      return;
    }

    const targetCount = autoExpand 
      ? Math.min(Math.max(eligibleVideos.length, players.length), 50)
      : players.length;

    const updatedPlayers: Player[] = [];
    const newQueues: Record<string, string[]> = {};

    for (let i = 0; i < targetCount; i++) {
      const assignedVid = eligibleVideos[i % eligibleVideos.length];
      const existingPlayer = players[i];
      const name = existingPlayer ? existingPlayer.name : getPlayerName(i);
      const id = existingPlayer ? existingPlayer.id : `p_${Date.now()}_${i}`;
      const proxy = proxies.length > 0 ? proxies[i % proxies.length] : null;

      // Sequential rotating queue for each player
      const q: string[] = [];
      for (let j = 0; j < eligibleVideos.length; j++) {
        q.push(eligibleVideos[(i + j) % eligibleVideos.length].id);
      }
      newQueues[id] = q;

      updatedPlayers.push({
        id,
        name,
        assignedVideoId: assignedVid.id,
        assignedVideoTitle: assignedVid.title,
        channelName: assignedVid.channelName,
        status: existingPlayer?.status === 'Playing' ? 'Playing' : 'Waiting',
        durationSeconds: assignedVid.durationSeconds || 1800,
        currentSeconds: existingPlayer ? existingPlayer.currentSeconds : 0,
        progressPercent: existingPlayer ? existingPlayer.progressPercent : 0,
        playbackMode: 'Built-in Dashboard Player',
        queueIndex: 0,
        completedCount: existingPlayer ? existingPlayer.completedCount : 0,
        failedCount: existingPlayer ? existingPlayer.failedCount : 0,
        skippedCount: existingPlayer ? existingPlayer.skippedCount : 0,
        roundsCompleted: existingPlayer?.roundsCompleted || 0,
        totalWatchSeconds: existingPlayer?.totalWatchSeconds || 0,
        volume: existingPlayer?.volume ?? settings.masterVolume,
        isMuted: existingPlayer?.isMuted ?? settings.masterMuted,
        playbackRate: existingPlayer?.playbackRate ?? 1,
        assignedProxy: proxy || existingPlayer?.assignedProxy || null
      });
    }

    setPlayers(updatedPlayers);
    setPlayerQueues(newQueues);
    setSettings(prev => ({
      ...prev,
      playbackMode: 'Built-in Dashboard Player',
      playerCount: updatedPlayers.length
    }));

    const newEv: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'assigned',
      message: `Automatically assigned ${Math.min(eligibleVideos.length, targetCount)} channel videos sequentially across ${updatedPlayers.length} player slots in Built-in Dashboard Player mode.`,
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
    setPlayers(prev => prev.map(p => ({ ...p, completedCount: 0, failedCount: 0, skippedCount: 0, queueIndex: 0, roundsCompleted: 0, currentSeconds: 0, progressPercent: 0 })));
  };

  const handleUpdateSettings = (newSettings: Partial<AppSettings>) => {
    setSettings(prev => {
      const updated = { ...prev, ...newSettings };
      if (newSettings.playbackMode && newSettings.playbackMode !== prev.playbackMode) {
        setPlayers(current => current.map(p => ({ ...p, playbackMode: newSettings.playbackMode! })));
      }
      if (newSettings.playerCount !== undefined && newSettings.playerCount !== players.length) {
        const count = newSettings.playerCount;
        if (count > players.length) {
          const added: Player[] = [];
          for (let i = players.length; i < count; i++) {
            const vid = videos.length > 0 ? videos[i % videos.length] : null;
            const prx = proxies.length > 0 ? proxies[i % proxies.length] : null;
            added.push({
              id: `p_${Date.now()}_${i}`,
              name: getPlayerName(i),
              assignedVideoId: vid ? vid.id : null,
              assignedVideoTitle: vid ? vid.title : 'No video assigned',
              channelName: vid ? vid.channelName : 'Not Connected',
              status: 'Waiting',
              durationSeconds: vid?.durationSeconds || 1800,
              currentSeconds: 0,
              progressPercent: 0,
              playbackMode: updated.playbackMode || 'Built-in Dashboard Player',
              queueIndex: 0,
              completedCount: 0,
              failedCount: 0,
              skippedCount: 0,
              roundsCompleted: 0,
              totalWatchSeconds: 0,
              volume: updated.masterVolume,
              isMuted: updated.masterMuted,
              playbackRate: 1,
              assignedProxy: prx
            });
          }
          setPlayers(curr => [...curr, ...added]);
        } else if (count < players.length && count >= 1) {
          setPlayers(curr => curr.slice(0, count));
        }
      }
      return updated;
    });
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

  const handleAddChannel = async (channelUrl: string, autoAssignBuiltIn = true, autoExpandSlots = true) => {
    const res = await fetch(`/api/youtube/channel?q=${encodeURIComponent(channelUrl)}`);
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to discover channel. Please verify YouTube API key co-configured in Settings.');
    }

    const rawChannel: ConnectedChannel = data.channel;
    const alreadyConnected = channels.some(c => c.id === rawChannel.id);

    const vRes = await fetch(`/api/youtube/videos?playlistId=${rawChannel.uploadsPlaylistId}`);
    const vData = await vRes.json();
    const fetchedVideos: VideoItem[] = vRes.ok && Array.isArray(vData.videos) ? vData.videos : [];

    // Merge into persistent Before/After View Tracker (detects returning channels even after removal)
    const mergeResult = mergeChannelViewSnapshot(viewSnapshots, rawChannel, fetchedVideos, true);
    setViewSnapshots(mergeResult.snapshots);

    const trackedChannel = mergeResult.annotatedChannel;
    const trackedChannelVideos = mergeResult.annotatedVideos;

    const updatedChannels = alreadyConnected
      ? channels.map(c => c.id === trackedChannel.id ? trackedChannel : c)
      : [trackedChannel, ...channels];
    setChannels(updatedChannels);

    const trackedByVideoId = new Map(trackedChannelVideos.map(v => [v.videoId, v]));
    const updatedVideos = [
      ...trackedChannelVideos,
      ...videos.filter(v => !trackedByVideoId.has(v.videoId))
    ];
    setVideos(updatedVideos);

    if (mergeResult.isReturning) {
      setReturningChannelAlert({
        channelId: trackedChannel.id,
        title: trackedChannel.title,
        importCount: mergeResult.channelSnapshot.importCount,
        viewsBefore: mergeResult.channelSnapshot.initialViews,
        viewsAfter: mergeResult.channelSnapshot.latestViews,
        videoBeforeTotal: mergeResult.totalVideoBefore,
        videoAfterTotal: mergeResult.totalVideoAfter
      });
    } else {
      setReturningChannelAlert(null);
    }

    if (autoAssignBuiltIn && updatedVideos.length > 0) {
      handleAutoAssignAllToBuiltIn(updatedVideos, autoExpandSlots);
    } else if (updatedVideos.length > 0 && players.length > 0) {
      generateAndAssignQueues(updatedVideos, players);
    }

    const deltaSign = mergeResult.channelDelta >= 0 ? '+' : '';
    const newEv: RecentEvent = {
      id: `e_${Date.now()}`,
      type: 'assigned',
      message: mergeResult.isReturning
        ? `Returning channel recognized: "${trackedChannel.title}" (Import #${mergeResult.channelSnapshot.importCount}) — Before: ${mergeResult.channelSnapshot.initialViews.toLocaleString()} → After: ${mergeResult.channelSnapshot.latestViews.toLocaleString()} views (${deltaSign}${mergeResult.channelDelta.toLocaleString()}).`
        : `Connected channel "${trackedChannel.title}" (${mergeResult.channelSnapshot.initialViews.toLocaleString()} baseline views) and assigned ${updatedVideos.length} videos in ${autoAssignBuiltIn ? 'Built-in Dashboard Player' : settings.playbackMode} mode.`,
      timestamp: new Date().toISOString(),
      timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    };
    setEvents(prev => [newEv, ...prev]);
  };

  const handleRemoveChannel = (channelId: string) => {
    const chToRemove = channels.find(c => c.id === channelId);
    setChannels(prev => prev.filter(c => c.id !== channelId));
    if (chToRemove) {
      setVideos(prev => prev.filter(v => v.channelId !== channelId && v.channelName !== chToRemove.title));
    }
  };

  const handleRefreshChannel = async (channelId: string) => {
    const ch = channels.find(c => c.id === channelId);
    if (!ch) return;

    try {
      const chRes = await fetch(`/api/youtube/channel?q=${encodeURIComponent(ch.id)}`);
      const chData = await chRes.json();
      const freshChannel: ConnectedChannel = chRes.ok && chData.channel ? chData.channel : ch;

      const vRes = await fetch(`/api/youtube/videos?playlistId=${ch.uploadsPlaylistId}`);
      const vData = await vRes.json();
      const fetchedVideos: VideoItem[] = vRes.ok && Array.isArray(vData.videos)
        ? vData.videos
        : videos.filter(v => v.channelId === ch.id || v.channelName === ch.title);

      const mergeResult = mergeChannelViewSnapshot(viewSnapshots, freshChannel, fetchedVideos, false);
      setViewSnapshots(mergeResult.snapshots);

      setChannels(prev => prev.map(c => c.id === channelId ? mergeResult.annotatedChannel : c));

      const updatedByVideoId = new Map(mergeResult.annotatedVideos.map(v => [v.videoId, v]));
      const mergedVideosList = [
        ...mergeResult.annotatedVideos,
        ...videos.filter(v => !updatedByVideoId.has(v.videoId) && v.channelId !== channelId && v.channelName !== ch.title)
      ];
      setVideos(mergedVideosList);
      generateAndAssignQueues(mergedVideosList, players);

      const deltaSign = mergeResult.channelDelta >= 0 ? '+' : '';
      const newEv: RecentEvent = {
        id: `e_${Date.now()}`,
        type: 'assigned',
        message: `Synced "${mergeResult.annotatedChannel.title}" live views — Before: ${mergeResult.channelSnapshot.initialViews.toLocaleString()} → After: ${mergeResult.channelSnapshot.latestViews.toLocaleString()} (${deltaSign}${mergeResult.channelDelta.toLocaleString()}).`,
        timestamp: new Date().toISOString(),
        timeString: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
      };
      setEvents(prev => [newEv, ...prev]);
    } catch (err: any) {
      console.error('Channel synchronization error:', err);
      alert(err.message || 'Channel synchronization failed.');
    }
  };

  const handleResetChannelBaseline = (channelId: string) => {
    const next = resetBaselineSnapshot(viewSnapshots, channelId);
    setViewSnapshots(next);
    const snap = next[channelId];
    if (snap) {
      setChannels(prev => prev.map(c => c.id === channelId ? { ...c, initialViewCount: snap.initialViews } : c));
      setVideos(prev => prev.map(v => {
        const vSnap = snap.videoSnapshots[v.videoId];
        return vSnap ? { ...v, initialViewCount: vSnap.initialViews } : v;
      }));
    }
  };

  const handleDeleteChannelSnapshot = (channelId: string) => {
    const next = deleteChannelSnapshot(viewSnapshots, channelId);
    setViewSnapshots(next);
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

        <main className="flex-1 p-5 lg:p-7 max-w-[1440px] w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewDashboard 
              players={players}
              videos={videos}
              proxies={proxies}
              events={events}
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              onStartPlayback={handleStartPlayback}
              onPlayAll={handlePlayAll}
              onPauseAll={handlePauseAll}
              onTogglePlayerStatus={handleTogglePlayerStatus}
              onNavigateTab={setActiveTab}
              onRotateAll={handleRotateAllPlayersToNext}
              onRotatePlayer={(id) => handleRotatePlayerToNext(id, true)}
              onResetRounds={handleResetRounds}
              onMasterVolumeChange={handleMasterVolumeChange}
              onMasterMuteToggle={handleMasterMuteToggle}
              onPlayerVolumeChange={handlePlayerVolumeChange}
              onPlayerMuteToggle={handlePlayerMuteToggle}
              onSetPlayerSpeed={handleSetPlayerSpeed}
              onRandomizePlayerSpeed={handleRandomizePlayerSpeed}
              onSetAllSpeed={handleSetAllSpeed}
              onRandomizeAllSpeeds={handleRandomizeAllSpeeds}
            />
          )}

          {activeTab === 'channels' && (
            <ChannelLibraryView 
              videos={videos}
              channels={channels}
              viewSnapshots={viewSnapshots}
              returningAlert={returningChannelAlert}
              onDismissReturningAlert={() => setReturningChannelAlert(null)}
              onToggleInclude={handleToggleIncludeVideo}
              onSelectAll={handleSelectAllVideos}
              onAddChannel={handleAddChannel}
              onRemoveChannel={handleRemoveChannel}
              onRefreshChannel={handleRefreshChannel}
              onResetBaseline={handleResetChannelBaseline}
              onDeleteSnapshot={handleDeleteChannelSnapshot}
              onAutoAssignAllToBuiltIn={() => handleAutoAssignAllToBuiltIn()}
              onNavigateTab={setActiveTab}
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
              onPlayAll={handlePlayAll}
              onPauseAll={handlePauseAll}
              onRotatePlayer={(id) => handleRotatePlayerToNext(id, true)}
              onRotateAll={handleRotateAllPlayersToNext}
              onResetRounds={handleResetRounds}
              onUpdateSettings={handleUpdateSettings}
              onMasterVolumeChange={handleMasterVolumeChange}
              onMasterMuteToggle={handleMasterMuteToggle}
              onPlayerVolumeChange={handlePlayerVolumeChange}
              onPlayerMuteToggle={handlePlayerMuteToggle}
              onSetPlayerSpeed={handleSetPlayerSpeed}
              onRandomizePlayerSpeed={handleRandomizePlayerSpeed}
              onSetAllSpeed={handleSetAllSpeed}
              onRandomizeAllSpeeds={handleRandomizeAllSpeeds}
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
