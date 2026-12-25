import { Player, VideoItem, RecentEvent, PlaybackHistoryRecord, AppSettings } from './types';

// Production clean default states (empty by default for fresh installations)
export const initialPlayers: Player[] = [
  {
    id: 'p1',
    name: 'Player A',
    assignedVideoId: null,
    assignedVideoTitle: null,
    channelName: 'Not Connected',
    status: 'Waiting',
    durationSeconds: 0,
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
    playbackRate: 1
  }
];

export const initialVideos: VideoItem[] = [];

export const initialEvents: RecentEvent[] = [];

export const initialHistory: PlaybackHistoryRecord[] = [];

export const initialSettings: AppSettings = {
  playbackMode: 'Built-in Dashboard Player',
  playerCount: 5,
  videoAssignment: 'Sequential',
  videoOrder: 'Random',
  preferredQuality: '144p (Lowest)',
  headlessMode: false,
  autoRefreshIntervalMinutes: 5,
  extensionConnected: false,
  autoRotateOnEnd: true,
  maxRotationRounds: 50, // default 50 rounds as requested
  stopReadingTimeWhenEnded: true,
  masterVolume: 25,
  masterMuted: false,
  randomizeSpeedOnRotate: false,
  preferredProxyType: 'ALL',
  requireProxyToPlay: true,
  maxPlaybackHours: 12
};

export const chartBars = [
  { hour: '6am', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '12pm', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '6pm', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '', height: '0%' },
  { hour: '12am', height: '0%' }
];
