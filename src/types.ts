export type PlayerStatus = 'Playing' | 'Paused' | 'Buffering' | 'Waiting' | 'Ended' | 'Stopped' | 'Error';

export type PlaybackMode = 'Chrome Tabs' | 'Separate Chrome Windows' | 'Built-in Dashboard Player';
export type VideoAssignment = 'Sequential' | 'Simultaneous' | 'Round-Robin';
export type VideoOrder = 'Random' | 'Chronological' | 'Custom';
export type PreferredQuality = '144p (Lowest)' | '360p' | '720p' | 'Auto';

export type ProxyHealthStatus = 'online' | 'offline' | 'checking' | 'unchecked';
export type ProxyType = 'HTTP' | 'HTTPS' | 'SOCKS4' | 'SOCKS5';

export interface ProxyItem {
  id: string;
  raw: string;
  type?: ProxyType;
  host: string;
  port: string;
  username?: string;
  password?: string;
  location?: string;
  country?: string;
  countryCode?: string;
  city?: string;
  isp?: string;
  status?: ProxyHealthStatus;
  latencyMs?: number;
  lastChecked?: string;
  assignedPlayerName?: string;
  error?: string;
}

export interface Player {
  id: string;
  name: string; // e.g. "Player A"
  assignedVideoId: string | null;
  assignedVideoTitle: string | null;
  channelName: string;
  status: PlayerStatus;
  durationSeconds: number;
  currentSeconds: number;
  progressPercent: number;
  playbackMode: PlaybackMode;
  queueIndex: number;
  completedCount: number;
  failedCount: number;
  skippedCount: number;
  roundsCompleted?: number;
  totalWatchSeconds?: number;
  totalContentSeconds?: number;
  currentSessionWatchSeconds?: number;
  sessionStartTime?: string;
  ytPlayerState?: number;
  ytSyncVerified?: boolean;
  volume?: number; // 0 to 100
  isMuted?: boolean;
  playbackRate?: number; // 0.5, 1, 1.25, 1.5, 2
  assignedProxy?: ProxyItem | null;
  actualQuality?: string;
  stopReason?: string;
  proxyBlocked?: boolean;
}

export interface ConnectedChannel {
  id: string;
  url: string;
  title: string;
  description: string;
  customUrl: string;
  subscriberCount: string;
  videoCount: string;
  viewCount?: number;
  initialViewCount?: number;
  isReturningChannel?: boolean;
  importCount?: number;
  firstImportedAt?: string;
  uploadsPlaylistId: string;
  availability: string;
  lastSynced: string;
}

export interface VideoItem {
  id: string;
  title: string;
  videoId: string;
  duration: string;
  durationSeconds: number;
  publicationDate: string;
  category: 'Video' | 'Short' | 'Livestream Recording';
  availability: 'Available' | 'Unavailable' | 'Embed Disabled';
  included: boolean;
  channelName: string;
  channelId?: string;
  viewCount?: number;
  initialViewCount?: number;
  liveBroadcastContent?: 'live' | 'upcoming' | 'none';
  concurrentViewers?: number;
}

export interface LiveViewerSlot {
  id: string;
  name: string;
  status: 'Watching' | 'Buffering' | 'Connecting' | 'Paused' | 'Stopped' | 'Error';
  ytPlayerState?: number;
  ytSyncVerified?: boolean;
  watchSeconds: number;
  isMuted: boolean;
  volume: number;
  actualQuality?: string;
  assignedProxy?: ProxyItem | null;
  proxyBlocked?: boolean;
  stopReason?: string;
  lastStateChangeAt?: number;
}

export interface LiveStreamConfig {
  streamUrl: string;
  videoId: string | null;
  title: string;
  channelName: string;
  liveBroadcastContent: 'live' | 'upcoming' | 'none';
  concurrentViewersOnline?: number;
  concurrentSlots: number;
  isActive: boolean;
  quality: PreferredQuality;
  masterMuted: boolean;
  masterVolume: number;
  requireProxy: boolean;
  keepWatchingLive: boolean;
  startedAt?: string;
}

export interface VideoViewSnapshot {
  videoId: string;
  title: string;
  channelId: string;
  channelName: string;
  initialViews: number;
  initialRecordedAt: string;
  latestViews: number;
  latestCheckedAt: string;
}

export interface ChannelViewSnapshot {
  channelId: string;
  title: string;
  customUrl: string;
  uploadsPlaylistId: string;
  subscriberCount: string;
  videoCount: string;
  initialViews: number;
  initialRecordedAt: string;
  latestViews: number;
  latestCheckedAt: string;
  importCount: number;
  videoSnapshots: Record<string, VideoViewSnapshot>;
}

export interface RecentEvent {
  id: string;
  type: 'start' | 'completed' | 'stopped' | 'error' | 'buffering' | 'waiting' | 'assigned' | 'skipped' | 'retry';
  message: string;
  timestamp: string;
  timeString: string;
}

export interface WatchTimeMetrics {
  todaySeconds: number;
  totalSeconds: number;
  completedCount: number;
  activePlayersCount: number;
  slotCount: number;
}

export interface PlaybackHistoryRecord {
  id: string;
  dateKey?: string;
  playerName: string;
  videoId?: string;
  videoTitle: string;
  channelName: string;
  sessionStart: string;
  sessionEnd: string;
  accumulatedTime: string;
  watchSeconds?: number;
  completionStatus: 'Completed' | 'Interrupted' | 'Skipped' | 'Error';
  interruptionReason?: string;
}

export interface AppSettings {
  playbackMode: PlaybackMode;
  playerCount: number;
  videoAssignment: VideoAssignment;
  videoOrder: VideoOrder;
  preferredQuality: PreferredQuality;
  headlessMode: boolean;
  autoRefreshIntervalMinutes: number;
  extensionConnected: boolean;
  autoRotateOnEnd: boolean;
  maxRotationRounds: number; // e.g. 50 rounds, 0 for infinite/endless
  stopReadingTimeWhenEnded: boolean;
  masterVolume: number; // 0 to 100
  masterMuted: boolean;
  randomizeSpeedOnRotate?: boolean;
  preferredProxyType?: ProxyType | 'ALL';
  requireProxyToPlay?: boolean;
  maxPlaybackHours?: number;
}
