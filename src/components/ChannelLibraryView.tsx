import React, { useState } from 'react';
import { 
  Library, 
  Plus, 
  RefreshCw, 
  Search, 
  CheckCircle, 
  XCircle, 
  Trash2, 
  ExternalLink,
  AlertCircle,
  Zap,
  TrendingUp,
  History,
  RotateCcw,
  Eye,
  Sparkles,
  Repeat
} from 'lucide-react';
import { VideoItem, ConnectedChannel, ChannelViewSnapshot } from '../types';
import { formatViewDelta } from '../utils/viewTracker';

interface ReturningAlert {
  channelId: string;
  title: string;
  importCount: number;
  viewsBefore: number;
  viewsAfter: number;
  videoBeforeTotal: number;
  videoAfterTotal: number;
}

interface ChannelLibraryViewProps {
  videos: VideoItem[];
  channels: ConnectedChannel[];
  playerCount?: number;
  viewSnapshots: Record<string, ChannelViewSnapshot>;
  returningAlert: ReturningAlert | null;
  onDismissReturningAlert: () => void;
  onToggleInclude: (id: string) => void;
  onSelectAll: (include: boolean, targetIds?: string[]) => void;
  onAddChannel: (channelUrl: string, autoAssignBuiltIn?: boolean, autoExpandSlots?: boolean) => Promise<void>;
  onLoadSingleVideo?: (videoUrl: string, slotCount: number, repeatRounds: number) => Promise<void>;
  onRemoveChannel: (channelId: string) => void;
  onRefreshChannel: (channelId: string) => Promise<void>;
  onResetBaseline: (channelId: string) => void;
  onDeleteSnapshot: (channelId: string) => void;
  onAutoAssignAllToBuiltIn?: () => void;
  onNavigateTab?: (tab: string) => void;
}

export const ChannelLibraryView: React.FC<ChannelLibraryViewProps> = ({
  videos,
  channels,
  playerCount = 5,
  viewSnapshots,
  returningAlert,
  onDismissReturningAlert,
  onToggleInclude,
  onSelectAll,
  onAddChannel,
  onLoadSingleVideo,
  onRemoveChannel,
  onRefreshChannel,
  onResetBaseline,
  onDeleteSnapshot,
  onAutoAssignAllToBuiltIn,
  onNavigateTab
}) => {
  const [subTab, setSubTab] = useState<'library' | 'view_tracker'>('library');
  const [inputUrl, setInputUrl] = useState('');
  const [singleVideoUrl, setSingleVideoUrl] = useState('');
  const [singleVideoSlots, setSingleVideoSlots] = useState<number>(playerCount || 5);
  const [singleVideoRounds, setSingleVideoRounds] = useState<number>(0);
  const [isLoadingSingle, setIsLoadingSingle] = useState(false);
  const [filterCategory, setFilterCategory] = useState<string>('All');
  const [filterStatus, setFilterStatus] = useState<string>('All');
  const [sortBy, setSortBy] = useState<string>('Newest');
  const [searchQuery, setSearchQuery] = useState('');
  const [trackerChannelFilter, setTrackerChannelFilter] = useState<string>('All');
  const [trackerSearch, setTrackerSearch] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [syncingChannelId, setSyncingChannelId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Auto-assign options
  const [autoAssignBuiltIn, setAutoAssignBuiltIn] = useState<boolean>(true);
  const [autoExpandSlots, setAutoExpandSlots] = useState<boolean>(true);

  const handleLoadSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!singleVideoUrl.trim() || !onLoadSingleVideo) return;
    setIsLoadingSingle(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await onLoadSingleVideo(singleVideoUrl.trim(), singleVideoSlots, singleVideoRounds);
      setSuccessMessage(`Single video loaded onto ${singleVideoSlots} player slot(s) (${singleVideoRounds === 0 ? 'Endless Loop' : `${singleVideoRounds} repeats`}). Watch timers reset to 0.`);
      setSingleVideoUrl('');
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to load single YouTube video link.');
    } finally {
      setIsLoadingSingle(false);
    }
  };

  const handleConnectChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputUrl.trim()) return;
    setIsLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      await onAddChannel(inputUrl.trim(), autoAssignBuiltIn, autoExpandSlots);
      setSuccessMessage('Channel connected, live view snapshots recorded, and videos assigned to player slots.');
      setInputUrl('');
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to connect channel. Please check the URL or API configuration.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleRefreshWithSpinner = async (channelId: string) => {
    setSyncingChannelId(channelId);
    setErrorMessage(null);
    try {
      await onRefreshChannel(channelId);
      setSuccessMessage('Live channel & video views updated against your recorded Before baseline.');
      setTimeout(() => setSuccessMessage(null), 4000);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to refresh channel views.');
    } finally {
      setSyncingChannelId(null);
    }
  };

  const handleReimportFromArchive = async (snap: ChannelViewSnapshot) => {
    setSyncingChannelId(snap.channelId);
    setErrorMessage(null);
    try {
      await onAddChannel(snap.customUrl || snap.channelId, autoAssignBuiltIn, autoExpandSlots);
      setSuccessMessage(`Re-imported "${snap.title}" and compared fresh views against its saved baseline.`);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to re-import channel.');
    } finally {
      setSyncingChannelId(null);
    }
  };

  const handleTriggerAutoAssign = () => {
    if (includedCount === 0) {
      setErrorMessage('Select at least one video first before pushing to players.');
      return;
    }
    if (onAutoAssignAllToBuiltIn) {
      setErrorMessage(null);
      onAutoAssignAllToBuiltIn();
      setSuccessMessage(`Pushed ${includedCount} selected video${includedCount === 1 ? '' : 's'} to player slots (excluded videos left out).`);
      setTimeout(() => setSuccessMessage(null), 4000);
    }
  };

  // Filtering & Sorting for active library videos
  const filteredVideos = videos.filter(v => {
    const matchesCategory = filterCategory === 'All' || v.category === filterCategory;
    const matchesStatus = 
      filterStatus === 'All' ? true :
      filterStatus === 'Available' ? v.availability === 'Available' :
      filterStatus === 'Unavailable' ? v.availability !== 'Available' :
      filterStatus === 'Included' ? v.included :
      filterStatus === 'Excluded' ? !v.included : true;

    const matchesSearch = v.title.toLowerCase().includes(searchQuery.toLowerCase()) || 
                          v.videoId.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesCategory && matchesStatus && matchesSearch;
  }).sort((a, b) => {
    if (sortBy === 'Newest') return new Date(b.publicationDate).getTime() - new Date(a.publicationDate).getTime();
    if (sortBy === 'Oldest') return new Date(a.publicationDate).getTime() - new Date(b.publicationDate).getTime();
    if (sortBy === 'Duration') return b.durationSeconds - a.durationSeconds;
    if (sortBy === 'Title') return a.title.localeCompare(b.title);
    if (sortBy === 'ViewsGained') {
      const gainA = (a.viewCount ?? 0) - (a.initialViewCount ?? a.viewCount ?? 0);
      const gainB = (b.viewCount ?? 0) - (b.initialViewCount ?? b.viewCount ?? 0);
      return gainB - gainA;
    }
    return 0;
  });

  const includedCount = videos.filter(v => v.included && v.availability === 'Available').length;

  // Aggregated view tracker snapshots (persisted even when channels are removed & re-imported)
  const snapshotList = (Object.values(viewSnapshots) as ChannelViewSnapshot[]).sort(
    (a, b) => new Date(b.latestCheckedAt).getTime() - new Date(a.latestCheckedAt).getTime()
  );

  const totalChannelsBefore = snapshotList.reduce((sum, s) => sum + s.initialViews, 0);
  const totalChannelsAfter = snapshotList.reduce((sum, s) => sum + s.latestViews, 0);
  const netChannelDelta = formatViewDelta(totalChannelsBefore, totalChannelsAfter);

  const allTrackedVideos = snapshotList.flatMap(snap =>
    Object.values(snap.videoSnapshots).map(vs => ({
      ...vs,
      channelCustomUrl: snap.customUrl
    }))
  ).filter(vs => {
    const matchesCh = trackerChannelFilter === 'All' || vs.channelId === trackerChannelFilter;
    const matchesQ = vs.title.toLowerCase().includes(trackerSearch.toLowerCase()) ||
                     vs.videoId.toLowerCase().includes(trackerSearch.toLowerCase());
    return matchesCh && matchesQ;
  }).sort((a, b) => {
    const diffA = a.latestViews - a.initialViews;
    const diffB = b.latestViews - b.initialViews;
    return diffB - diffA || b.latestViews - a.latestViews;
  });

  const returningAlertDelta = returningAlert
    ? formatViewDelta(returningAlert.viewsBefore, returningAlert.viewsAfter)
    : null;

  return (
    <div className="space-y-6">
      {/* 1. Channel Connection & Sub-Tab Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Library className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">YouTube Channel Library & View Tracker</h3>
              <p className="text-xs text-slate-500">
                Discover channels, automatically track Views Before vs Views After, and detect returning channels on re-import.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Sub-Tab Switcher */}
            <div className="bg-slate-100 p-1 rounded-xl flex items-center text-xs border border-slate-200">
              <button
                onClick={() => setSubTab('library')}
                className={`px-3 py-1.5 rounded-lg font-bold flex items-center space-x-1.5 transition-all ${
                  subTab === 'library'
                    ? 'bg-white text-blue-600 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Library className="w-3.5 h-3.5" />
                <span>Library & Videos</span>
              </button>
              <button
                onClick={() => setSubTab('view_tracker')}
                className={`px-3 py-1.5 rounded-lg font-bold flex items-center space-x-1.5 transition-all ${
                  subTab === 'view_tracker'
                    ? 'bg-white text-emerald-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <TrendingUp className="w-3.5 h-3.5" />
                <span>View Tracker (Before vs After)</span>
                {snapshotList.length > 0 && (
                  <span className="bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded-md text-[10px] font-extrabold tabular-nums">
                    {snapshotList.length}
                  </span>
                )}
              </button>
            </div>

            {videos.length > 0 && onAutoAssignAllToBuiltIn && (
              <button
                onClick={handleTriggerAutoAssign}
                disabled={includedCount === 0}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs transition-all whitespace-nowrap"
              >
                <Zap className="w-3.5 h-3.5 fill-white" />
                <span>Push Selected ({includedCount}) to Players</span>
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleConnectChannel} className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              placeholder="Enter channel name (e.g. Pope's house Studio), @handle, or YouTube channel URL"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              disabled={isLoading}
              className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={isLoading}
              className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-6 py-2.5 rounded-xl text-sm flex items-center justify-center space-x-2 transition-all shadow-md shadow-blue-600/20 disabled:opacity-50"
            >
              {isLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              <span>{isLoading ? 'Discovering...' : 'Add & Connect Channel'}</span>
            </button>
          </div>

          {/* Automatic Built-in Player Assignment Options */}
          <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <label className="flex items-center space-x-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={autoAssignBuiltIn}
                onChange={(e) => setAutoAssignBuiltIn(e.target.checked)}
                className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
              />
              <span className="font-semibold text-slate-800">
                Automatically assign all discovered videos to player slots in <span className="text-blue-600 font-bold">Built-in Player mode</span> upon connection
              </span>
            </label>

            {autoAssignBuiltIn && (
              <label className="flex items-center space-x-2 cursor-pointer text-slate-600 pl-6 sm:pl-0">
                <input
                  type="checkbox"
                  checked={autoExpandSlots}
                  onChange={(e) => setAutoExpandSlots(e.target.checked)}
                  className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300"
                />
                <span className="font-medium text-[11px]">Auto-expand player slots if needed to fit all videos</span>
              </label>
            )}
          </div>
        </form>

        {/* Load Single Video Link Across Multiple Players (Loop Multiple Times) */}
        {onLoadSingleVideo && (
          <form onSubmit={handleLoadSingle} className="pt-4 border-t border-slate-200/80 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Repeat className="w-4 h-4 text-purple-600" />
                <h4 className="text-xs font-extrabold text-slate-900">
                  Load Single Video Link Across Multiple Players (Play Multiple Times)
                </h4>
              </div>
              <span className="text-[11px] text-slate-500">Resets watch time to 0 and loops cleanly across all selected slots</span>
            </div>

            <div className="flex flex-col lg:flex-row gap-2.5">
              <input
                type="text"
                placeholder="Paste 1 YouTube video link or ID (e.g. https://youtu.be/... or watch?v=...)"
                value={singleVideoUrl}
                onChange={(e) => setSingleVideoUrl(e.target.value)}
                disabled={isLoadingSingle}
                className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-50"
              />

              <select
                value={singleVideoSlots}
                onChange={(e) => setSingleVideoSlots(Number(e.target.value))}
                className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500"
                title="How many players should load this video simultaneously"
              >
                <option value={1}>1 Player Slot</option>
                <option value={3}>3 Player Slots</option>
                <option value={5}>5 Player Slots</option>
                <option value={8}>8 Player Slots</option>
                <option value={10}>10 Player Slots</option>
                <option value={15}>15 Player Slots</option>
                <option value={25}>25 Player Slots</option>
                <option value={50}>50 Player Slots</option>
              </select>

              <select
                value={singleVideoRounds}
                onChange={(e) => setSingleVideoRounds(Number(e.target.value))}
                className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500"
                title="How many times each player repeats the video"
              >
                <option value={0}>Endless Loop</option>
                <option value={5}>Repeat 5x</option>
                <option value={10}>Repeat 10x</option>
                <option value={25}>Repeat 25x</option>
                <option value={50}>Repeat 50x</option>
                <option value={100}>Repeat 100x</option>
              </select>

              <button
                type="submit"
                disabled={isLoadingSingle || !singleVideoUrl.trim()}
                className="bg-purple-600 hover:bg-purple-700 disabled:bg-slate-300 text-white font-bold px-5 py-2 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-xs transition-all whitespace-nowrap"
              >
                {isLoadingSingle ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Repeat className="w-3.5 h-3.5" />}
                <span>{isLoadingSingle ? 'Loading Video...' : 'Load Video Across Players'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Returning Channel Recognized Banner */}
        {returningAlert && returningAlertDelta && (
          <div className="bg-gradient-to-r from-blue-50 to-emerald-50 border border-emerald-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-start space-x-3">
              <div className="w-9 h-9 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0 mt-0.5">
                <History className="w-4 h-4" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-extrabold text-slate-900">
                    Returning Channel Recognized: {returningAlert.title}
                  </span>
                  <span className="bg-blue-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                    Import #{returningAlert.importCount}
                  </span>
                </div>
                <div className="text-xs text-slate-700 mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
                  <span>
                    Channel Before: <strong className="text-slate-900">{returningAlert.viewsBefore.toLocaleString()}</strong>
                  </span>
                  <span>→</span>
                  <span>
                    Channel After: <strong className="text-slate-900">{returningAlert.viewsAfter.toLocaleString()}</strong>
                  </span>
                  <span className={`font-extrabold ${returningAlertDelta.diff >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    ({returningAlertDelta.formattedDiff} views · {returningAlertDelta.pct})
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => {
                  setTrackerChannelFilter(returningAlert.channelId);
                  setSubTab('view_tracker');
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3.5 py-2 rounded-lg transition-colors"
              >
                Compare Before / After →
              </button>
              <button
                onClick={onDismissReturningAlert}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 px-2 py-1"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {errorMessage && (
          <div className="mt-4 bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-xs flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{errorMessage}</span>
          </div>
        )}

        {successMessage && (
          <div className="mt-4 bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <CheckCircle className="w-4 h-4 shrink-0 text-emerald-600" />
              <span className="font-medium">{successMessage}</span>
            </div>
            {onNavigateTab && (
              <button
                onClick={() => onNavigateTab('players')}
                className="text-xs font-bold text-emerald-800 hover:underline flex items-center space-x-1 ml-3"
              >
                <span>View Players</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* VIEW MODE A: LIBRARY & VIDEOS */}
      {subTab === 'library' && (
        <>
          {/* 2. Connected Channels Info Panel */}
          {channels.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
              <div className="flex items-center justify-between mb-4">
                <h4 className="font-bold text-slate-900 text-sm">Connected Channels ({channels.length})</h4>
                <div className="flex items-center gap-4">
                  <button
                    onClick={() => setSubTab('view_tracker')}
                    className="text-xs font-bold text-emerald-700 hover:text-emerald-800 flex items-center space-x-1"
                  >
                    <TrendingUp className="w-3.5 h-3.5" />
                    <span>Open Before/After View Tracker</span>
                  </button>
                  {onAutoAssignAllToBuiltIn && (
                    <button
                      onClick={handleTriggerAutoAssign}
                      className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center space-x-1"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>Re-assign All Videos</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {channels.map((ch) => {
                  const snap = viewSnapshots[ch.id];
                  const beforeViews = snap?.initialViews ?? ch.initialViewCount ?? ch.viewCount ?? 0;
                  const afterViews = snap?.latestViews ?? ch.viewCount ?? 0;
                  const delta = formatViewDelta(beforeViews, afterViews);
                  const isSyncing = syncingChannelId === ch.id;

                  return (
                    <div key={ch.id} className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center space-x-2 min-w-0">
                            <h5 className="font-bold text-slate-900 text-sm truncate">{ch.title}</h5>
                            {(snap?.importCount ?? 1) > 1 && (
                              <span className="bg-blue-100 text-blue-800 text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0">
                                Returning #{snap.importCount}
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] font-semibold bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded-full shrink-0">
                            {ch.availability}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-1 line-clamp-2">{ch.description}</p>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3 pt-3 border-t border-slate-200/60 text-[11px] tabular-nums">
                          <div>
                            <span className="text-slate-400 block">Views Before</span>
                            <span className="font-bold text-slate-700">{beforeViews.toLocaleString()}</span>
                          </div>
                          <div>
                            <span className="text-slate-400 block">Views After</span>
                            <span className="font-bold text-slate-900">{afterViews.toLocaleString()}</span>
                          </div>
                          <div>
                            <span className="text-slate-400 block">Views Gained</span>
                            <span className={`font-extrabold ${delta.diff > 0 ? 'text-emerald-700' : 'text-slate-600'}`}>
                              {delta.formattedDiff} ({delta.pct})
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 block">Videos · Subs</span>
                            <span className="font-bold text-slate-800">{ch.videoCount} · {ch.subscriberCount}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-slate-200/60">
                        <button
                          onClick={() => handleRefreshWithSpinner(ch.id)}
                          disabled={isSyncing}
                          className="text-xs font-semibold text-blue-600 hover:underline flex items-center space-x-1 disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                          <span>{isSyncing ? 'Refreshing Views...' : 'Sync & Refresh Live Views'}</span>
                        </button>
                        <button
                          onClick={() => onRemoveChannel(ch.id)}
                          className="text-xs font-semibold text-rose-600 hover:underline flex items-center space-x-1"
                          title="Disconnect channel (View Before baseline remains saved if you re-import later)"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Video Library Table & Filters */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex flex-col lg:flex-row items-center justify-between gap-4 bg-slate-50/50">
              <div className="flex items-center space-x-3 w-full lg:w-auto">
                <div className="relative flex-1 lg:w-72">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    placeholder="Search video title or ID..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full bg-white border border-slate-200 rounded-xl pl-9 pr-3 py-2 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto justify-end">
                <select
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="All">All Categories</option>
                  <option value="Video">Videos</option>
                  <option value="Short">Shorts</option>
                  <option value="Livestream Recording">Livestream Recordings</option>
                </select>

                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="All">All Statuses</option>
                  <option value="Available">Available</option>
                  <option value="Unavailable">Unavailable</option>
                  <option value="Included">Selected</option>
                  <option value="Excluded">Unselected</option>
                </select>

                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="Newest">Newest First</option>
                  <option value="Oldest">Oldest First</option>
                  <option value="ViewsGained">Most Views Gained</option>
                  <option value="Duration">Longest Duration</option>
                  <option value="Title">Title (A-Z)</option>
                </select>

                <button
                  onClick={() => onSelectAll(true)}
                  className="bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 px-3 py-2 rounded-xl text-xs font-semibold"
                >
                  Select All
                </button>
                <button
                  onClick={() => onSelectAll(false)}
                  className="bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 px-3 py-2 rounded-xl text-xs font-semibold"
                >
                  Clear All
                </button>

                {onAutoAssignAllToBuiltIn && videos.length > 0 && (
                  <button
                    onClick={handleTriggerAutoAssign}
                    disabled={includedCount === 0}
                    className="bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-bold px-3.5 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs transition-all"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>Push Selected ({includedCount}) to Players</span>
                  </button>
                )}
              </div>
            </div>

            {videos.length > 0 && (
              <div className="px-6 py-2 bg-slate-50 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                <span>
                  <strong className="text-slate-900">{includedCount}</strong> of <strong>{videos.length}</strong> videos selected for players ({videos.length - includedCount} unselected) — your selections stay saved.
                </span>
                <span className="text-slate-400">
                  Tick only the videos you want, then click <strong>Push Selected</strong>.
                </span>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
                  <tr>
                    <th className="pl-5 pr-2 py-3 w-10">
                      <input
                        type="checkbox"
                        checked={filteredVideos.length > 0 && filteredVideos.every(v => v.included)}
                        onChange={(e) => onSelectAll(e.target.checked, filteredVideos.map(v => v.id))}
                        title="Select or deselect all visible videos"
                        className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
                      />
                    </th>
                    <th className="px-4 py-3">Video Title & ID</th>
                    <th className="px-5 py-3">Channel</th>
                    <th className="px-5 py-3">Duration</th>
                    <th className="px-5 py-3 text-right">Views Before</th>
                    <th className="px-5 py-3 text-right">Views After</th>
                    <th className="px-5 py-3 text-right">Gained</th>
                    <th className="px-5 py-3 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700 tabular-nums">
                  {filteredVideos.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-6 py-8 text-center text-slate-400">
                        No videos found matching the current filters or search query. Connect a channel above to begin discovery.
                      </td>
                    </tr>
                  ) : (
                    filteredVideos.map((video) => {
                      const beforeV = video.initialViewCount ?? video.viewCount ?? 0;
                      const afterV = video.viewCount ?? 0;
                      const delta = formatViewDelta(beforeV, afterV);

                      return (
                        <tr
                          key={video.id}
                          className={`transition-colors ${
                            video.included
                              ? 'hover:bg-blue-50/40 bg-white'
                              : 'hover:bg-slate-50 bg-slate-50/60 opacity-65'
                          }`}
                        >
                          <td className="pl-5 pr-2 py-3.5">
                            <input
                              type="checkbox"
                              checked={video.included}
                              onChange={() => onToggleInclude(video.id)}
                              className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
                            />
                          </td>
                          <td className="px-4 py-3.5">
                            <div
                              onClick={() => onToggleInclude(video.id)}
                              className="font-bold text-slate-900 max-w-xs truncate cursor-pointer hover:text-blue-600"
                              title="Click to select or unselect this video"
                            >
                              {video.title}
                            </div>
                            <div className="text-slate-400 font-mono text-[11px] mt-0.5 flex items-center flex-wrap gap-1.5">
                              <span>{video.videoId} · {video.category} · {video.publicationDate}</span>
                              {video.availability === 'Embed Disabled' && (
                                <span className="font-sans font-bold text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700">
                                  Embed Disabled
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-5 py-3.5 font-medium text-slate-600">{video.channelName}</td>
                          <td className="px-5 py-3.5 font-mono font-medium">{video.duration}</td>
                          <td className="px-5 py-3.5 text-right font-mono text-slate-600">
                            {beforeV.toLocaleString()}
                          </td>
                          <td className="px-5 py-3.5 text-right font-mono font-bold text-slate-900">
                            {afterV.toLocaleString()}
                          </td>
                          <td className="px-5 py-3.5 text-right font-mono">
                            <span className={`px-2 py-0.5 rounded-md font-bold text-[11px] ${
                              delta.diff > 0
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : delta.diff < 0
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-slate-100 text-slate-500'
                            }`}>
                              {delta.formattedDiff}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            <button
                              onClick={() => onToggleInclude(video.id)}
                              className={`px-3 py-1 rounded-lg font-semibold text-[11px] inline-flex items-center space-x-1 ${
                                video.included 
                                  ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200' 
                                  : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                              }`}
                            >
                              {video.included ? (
                                <>
                                  <CheckCircle className="w-3 h-3" />
                                  <span>Selected</span>
                                </>
                              ) : (
                                <>
                                  <XCircle className="w-3 h-3" />
                                  <span>Unselected</span>
                                </>
                              )}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* VIEW MODE B: DEDICATED BEFORE VS AFTER VIEW TRACKER */}
      {subTab === 'view_tracker' && (
        <div className="space-y-6">
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <p className="text-xs font-semibold text-slate-500">Tracked Channels History</p>
              <h4 className="text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">{snapshotList.length}</h4>
              <p className="text-[11px] text-slate-500 mt-0.5">Saved permanently for re-import detection</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <p className="text-xs font-semibold text-slate-500">Total Views Before</p>
              <h4 className="text-2xl font-extrabold text-slate-700 mt-1 tabular-nums">{totalChannelsBefore.toLocaleString()}</h4>
              <p className="text-[11px] text-slate-500 mt-0.5">Baseline recorded on first import</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
              <p className="text-xs font-semibold text-slate-500">Total Views After</p>
              <h4 className="text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">{totalChannelsAfter.toLocaleString()}</h4>
              <p className="text-[11px] text-slate-500 mt-0.5">Latest YouTube channel view count</p>
            </div>

            <div className="bg-white border border-emerald-200 rounded-2xl p-4 shadow-xs bg-emerald-50/30">
              <p className="text-xs font-semibold text-emerald-700">Net Views Gained</p>
              <div className="flex items-baseline space-x-2 mt-1 tabular-nums">
                <h4 className="text-2xl font-extrabold text-emerald-700">{netChannelDelta.formattedDiff}</h4>
                <span className="text-xs font-bold text-emerald-600">{netChannelDelta.pct}</span>
              </div>
              <p className="text-[11px] text-emerald-700/80 mt-0.5">Difference between Before and After</p>
            </div>
          </div>

          {/* Channel Before vs After Ledger */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 bg-slate-50/50">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">Channel View History (Active & Previously Imported)</h4>
                <p className="text-[11px] text-slate-500">
                  Even if you remove a channel and re-import it later, its original Views Before baseline stays saved here for comparison.
                </p>
              </div>
            </div>

            {snapshotList.length === 0 ? (
              <div className="p-10 text-center text-slate-400 text-xs">
                No channels imported yet. Connect a channel above to capture its Views Before baseline automatically.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {snapshotList.map((snap) => {
                  const isConnected = channels.some(c => c.id === snap.channelId);
                  const isBusy = syncingChannelId === snap.channelId;
                  const delta = formatViewDelta(snap.initialViews, snap.latestViews);
                  const videoCountTracked = Object.keys(snap.videoSnapshots).length;

                  return (
                    <div key={snap.channelId} className="p-5 flex flex-col xl:flex-row xl:items-center justify-between gap-4 hover:bg-slate-50/60 transition-colors">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h5 className="font-bold text-slate-900 text-sm">{snap.title}</h5>
                          <span className="text-[11px] font-mono text-slate-500">{snap.customUrl}</span>
                          {snap.importCount > 1 && (
                            <span className="bg-blue-100 text-blue-800 text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center space-x-1">
                              <Sparkles className="w-2.5 h-2.5" />
                              <span>Returning · Imported {snap.importCount}x</span>
                            </span>
                          )}
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            isConnected
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}>
                            {isConnected ? 'Currently Connected' : 'Archived (Removed)'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          Baseline recorded {new Date(snap.initialRecordedAt).toLocaleString()} · Last checked {new Date(snap.latestCheckedAt).toLocaleString()} · {videoCountTracked} videos tracked
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-6 shrink-0 tabular-nums">
                        <div className="text-right">
                          <span className="text-[10px] uppercase tracking-wide font-semibold text-slate-400 block">Views Before</span>
                          <span className="text-sm font-mono font-bold text-slate-700">{snap.initialViews.toLocaleString()}</span>
                        </div>

                        <div className="text-right">
                          <span className="text-[10px] uppercase tracking-wide font-semibold text-slate-400 block">Views After</span>
                          <span className="text-sm font-mono font-extrabold text-slate-900">{snap.latestViews.toLocaleString()}</span>
                        </div>

                        <div className="text-right min-w-[90px]">
                          <span className="text-[10px] uppercase tracking-wide font-semibold text-slate-400 block">Change</span>
                          <span className={`text-sm font-mono font-extrabold ${
                            delta.diff > 0 ? 'text-emerald-700' : delta.diff < 0 ? 'text-rose-700' : 'text-slate-500'
                          }`}>
                            {delta.formattedDiff} ({delta.pct})
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          {isConnected ? (
                            <button
                              onClick={() => handleRefreshWithSpinner(snap.channelId)}
                              disabled={isBusy}
                              className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg flex items-center space-x-1.5 disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`} />
                              <span>{isBusy ? 'Checking...' : 'Check Live Views'}</span>
                            </button>
                          ) : (
                            <button
                              onClick={() => handleReimportFromArchive(snap)}
                              disabled={isBusy}
                              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg flex items-center space-x-1.5 disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`} />
                              <span>{isBusy ? 'Re-importing...' : 'Re-import & Compare'}</span>
                            </button>
                          )}

                          <button
                            onClick={() => onResetBaseline(snap.channelId)}
                            className="bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold px-2.5 py-1.5 rounded-lg flex items-center space-x-1"
                            title="Reset Views Before baseline to current Views After for a new watch round"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>New Baseline</span>
                          </button>

                          <button
                            onClick={() => onDeleteSnapshot(snap.channelId)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            title="Remove channel record from View Tracker history"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Per-Video Before vs After Views Table */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
              <div className="flex items-center space-x-2">
                <Eye className="w-4 h-4 text-blue-600" />
                <h4 className="font-bold text-slate-900 text-sm">Per-Video Views Comparison ({allTrackedVideos.length})</h4>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    placeholder="Filter tracked videos..."
                    value={trackerSearch}
                    onChange={(e) => setTrackerSearch(e.target.value)}
                    className="bg-white border border-slate-200 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <select
                  value={trackerChannelFilter}
                  onChange={(e) => setTrackerChannelFilter(e.target.value)}
                  className="bg-white border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="All">All Tracked Channels</option>
                  {snapshotList.map(s => (
                    <option key={s.channelId} value={s.channelId}>{s.title}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
                  <tr>
                    <th className="px-6 py-3">Video Title & ID</th>
                    <th className="px-6 py-3">Channel</th>
                    <th className="px-6 py-3 text-right">Views Before</th>
                    <th className="px-6 py-3 text-right">Views After</th>
                    <th className="px-6 py-3 text-right">Views Gained</th>
                    <th className="px-6 py-3 text-right">Growth</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700 tabular-nums">
                  {allTrackedVideos.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-8 text-center text-slate-400">
                        No tracked videos found. Connect or re-import a channel to track before & after video views.
                      </td>
                    </tr>
                  ) : (
                    allTrackedVideos.map((vs) => {
                      const delta = formatViewDelta(vs.initialViews, vs.latestViews);
                      return (
                        <tr key={`${vs.channelId}-${vs.videoId}`} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-6 py-3.5">
                            <div className="font-bold text-slate-900 max-w-sm truncate">{vs.title}</div>
                            <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                              {vs.videoId} · Checked {new Date(vs.latestCheckedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </div>
                          </td>
                          <td className="px-6 py-3.5 font-medium text-slate-600">{vs.channelName}</td>
                          <td className="px-6 py-3.5 text-right font-mono text-slate-600">
                            {vs.initialViews.toLocaleString()}
                          </td>
                          <td className="px-6 py-3.5 text-right font-mono font-bold text-slate-900">
                            {vs.latestViews.toLocaleString()}
                          </td>
                          <td className="px-6 py-3.5 text-right font-mono font-bold">
                            <span className={delta.diff > 0 ? 'text-emerald-700' : delta.diff < 0 ? 'text-rose-700' : 'text-slate-500'}>
                              {delta.formattedDiff}
                            </span>
                          </td>
                          <td className="px-6 py-3.5 text-right">
                            <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                              delta.diff > 0
                                ? 'bg-emerald-100 text-emerald-800'
                                : delta.diff < 0
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-100 text-slate-500'
                            }`}>
                              {delta.pct}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
