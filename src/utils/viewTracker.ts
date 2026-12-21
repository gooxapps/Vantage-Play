import { ChannelViewSnapshot, ConnectedChannel, VideoItem, VideoViewSnapshot } from '../types';

const SNAPSHOT_STORAGE_KEY = 'vantage_view_snapshots_v1';

export function loadViewSnapshots(): Record<string, ChannelViewSnapshot> {
  try {
    const raw = localStorage.getItem(SNAPSHOT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveViewSnapshots(snapshots: Record<string, ChannelViewSnapshot>): void {
  try {
    localStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshots));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export interface SnapshotMergeResult {
  snapshots: Record<string, ChannelViewSnapshot>;
  channelSnapshot: ChannelViewSnapshot;
  isReturning: boolean;
  channelDelta: number;
  totalVideoBefore: number;
  totalVideoAfter: number;
  annotatedChannel: ConnectedChannel;
  annotatedVideos: VideoItem[];
}

export function mergeChannelViewSnapshot(
  currentSnapshots: Record<string, ChannelViewSnapshot>,
  channel: ConnectedChannel,
  videos: VideoItem[],
  incrementImportCount: boolean
): SnapshotMergeResult {
  const now = new Date().toISOString();
  const existing = currentSnapshots[channel.id];
  const isReturning = Boolean(existing);

  const liveChannelViews = typeof channel.viewCount === 'number'
    ? channel.viewCount
    : videos.reduce((sum, v) => sum + (v.viewCount ?? 0), 0);

  const prevVideoSnapshots = existing?.videoSnapshots ?? {};
  const mergedVideoSnapshots: Record<string, VideoViewSnapshot> = { ...prevVideoSnapshots };

  let totalVideoBefore = 0;
  let totalVideoAfter = 0;

  const annotatedVideos: VideoItem[] = videos.map((v) => {
    const prevVid = prevVideoSnapshots[v.videoId];
    const currentViews = typeof v.viewCount === 'number' ? v.viewCount : (prevVid?.latestViews ?? 0);
    const initialViews = prevVid ? prevVid.initialViews : currentViews;

    mergedVideoSnapshots[v.videoId] = {
      videoId: v.videoId,
      title: v.title,
      channelId: channel.id,
      channelName: channel.title,
      initialViews,
      initialRecordedAt: prevVid?.initialRecordedAt || now,
      latestViews: currentViews,
      latestCheckedAt: now
    };

    totalVideoBefore += initialViews;
    totalVideoAfter += currentViews;

    return {
      ...v,
      channelId: channel.id,
      channelName: v.channelName || channel.title,
      initialViewCount: initialViews,
      viewCount: currentViews
    };
  });

  const initialViews = existing ? existing.initialViews : liveChannelViews;
  const importCount = existing
    ? (incrementImportCount ? existing.importCount + 1 : existing.importCount)
    : 1;

  const channelSnapshot: ChannelViewSnapshot = {
    channelId: channel.id,
    title: channel.title,
    customUrl: channel.customUrl,
    uploadsPlaylistId: channel.uploadsPlaylistId,
    subscriberCount: channel.subscriberCount,
    videoCount: channel.videoCount,
    initialViews,
    initialRecordedAt: existing?.initialRecordedAt || now,
    latestViews: liveChannelViews,
    latestCheckedAt: now,
    importCount,
    videoSnapshots: mergedVideoSnapshots
  };

  const nextSnapshots: Record<string, ChannelViewSnapshot> = {
    ...currentSnapshots,
    [channel.id]: channelSnapshot
  };

  saveViewSnapshots(nextSnapshots);

  const annotatedChannel: ConnectedChannel = {
    ...channel,
    viewCount: liveChannelViews,
    initialViewCount: initialViews,
    isReturningChannel: isReturning,
    importCount,
    firstImportedAt: channelSnapshot.initialRecordedAt
  };

  return {
    snapshots: nextSnapshots,
    channelSnapshot,
    isReturning,
    channelDelta: liveChannelViews - initialViews,
    totalVideoBefore,
    totalVideoAfter,
    annotatedChannel,
    annotatedVideos
  };
}

export function resetBaselineSnapshot(
  currentSnapshots: Record<string, ChannelViewSnapshot>,
  channelId: string
): Record<string, ChannelViewSnapshot> {
  const existing = currentSnapshots[channelId];
  if (!existing) return currentSnapshots;

  const now = new Date().toISOString();
  const nextVideoSnapshots: Record<string, VideoViewSnapshot> = {};
  Object.entries(existing.videoSnapshots).forEach(([vid, snap]) => {
    nextVideoSnapshots[vid] = {
      ...snap,
      initialViews: snap.latestViews,
      initialRecordedAt: now
    };
  });

  const updated: Record<string, ChannelViewSnapshot> = {
    ...currentSnapshots,
    [channelId]: {
      ...existing,
      initialViews: existing.latestViews,
      initialRecordedAt: now,
      videoSnapshots: nextVideoSnapshots
    }
  };
  saveViewSnapshots(updated);
  return updated;
}

export function deleteChannelSnapshot(
  currentSnapshots: Record<string, ChannelViewSnapshot>,
  channelId: string
): Record<string, ChannelViewSnapshot> {
  const updated = { ...currentSnapshots };
  delete updated[channelId];
  saveViewSnapshots(updated);
  return updated;
}

export function formatViewDelta(before: number, after: number): {
  diff: number;
  pct: string;
  formattedDiff: string;
} {
  const diff = after - before;
  const pct = before > 0
    ? `${diff >= 0 ? '+' : ''}${((diff / before) * 100).toFixed(1)}%`
    : (diff > 0 ? '+100%' : '0.0%');
  const formattedDiff = `${diff > 0 ? '+' : ''}${diff.toLocaleString()}`;
  return { diff, pct, formattedDiff };
}
