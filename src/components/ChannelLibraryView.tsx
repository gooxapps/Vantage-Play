import React, { useState } from 'react';
import { 
  Library, 
  Plus, 
  RefreshCw, 
  Search, 
  CheckCircle, 
  XCircle, 
  Filter, 
  Trash2, 
  ExternalLink,
  AlertCircle,
  CheckSquare,
  Square,
  Play,
  MonitorPlay,
  Zap,
  Check
} from 'lucide-react';
import { VideoItem, ConnectedChannel } from '../types';

interface ChannelLibraryViewProps {
  videos: VideoItem[];
  channels: ConnectedChannel[];
  onToggleInclude: (id: string) => void;
  onSelectAll: (include: boolean) => void;
  onAddChannel: (channelUrl: string, autoAssignBuiltIn?: boolean, autoExpandSlots?: boolean) => Promise<void>;
  onRemoveChannel: (channelId: string) => void;
  onRefreshChannel: (channelId: string) => Promise<void>;
  onAutoAssignAllToBuiltIn?: () => void;
  onNavigateTab?: (tab: string) => void;
}

export const ChannelLibraryView: React.FC<ChannelLibraryViewProps> = ({
  videos,
  channels,
  onToggleInclude,
  onSelectAll,
  onAddChannel,
  onRemoveChannel,
  onRefreshChannel,
  onAutoAssignAllToBuiltIn,
  onNavigateTab
}) => {
  const [inputUrl, setInputUrl] = useState('');
  const [filterCategory, setFilterCategory] = useState<string>('All');
  const [filterStatus, setFilterStatus] = useState<string>('All');
  const [sortBy, setSortBy] = useState<string>('Newest');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Auto-assign options
  const [autoAssignBuiltIn, setAutoAssignBuiltIn] = useState<boolean>(true);
  const [autoExpandSlots, setAutoExpandSlots] = useState<boolean>(true);

  const handleConnectChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputUrl.trim()) return;
    setIsLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      await onAddChannel(inputUrl.trim(), autoAssignBuiltIn, autoExpandSlots);
      setSuccessMessage(`Channel connected, videos discovered, and automatically assigned to player slots in Built-in Player mode!`);
      setInputUrl('');
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to connect channel. Please check the URL or API configuration.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleTriggerAutoAssign = () => {
    if (onAutoAssignAllToBuiltIn) {
      onAutoAssignAllToBuiltIn();
      setSuccessMessage('Successfully assigned all eligible channel videos to player slots using Built-in Player mode!');
      setTimeout(() => setSuccessMessage(null), 4000);
    }
  };

  // Filtering & Sorting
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
    return 0;
  });

  const includedCount = videos.filter(v => v.included && v.availability === 'Available').length;

  return (
    <div className="space-y-6">
      {/* 1. Channel Connection Banner with Auto-Assign Built-in Option */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <Library className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">YouTube Channel Library & Discovery</h3>
              <p className="text-xs text-slate-500">Paste any YouTube channel link, handle (e.g. @EmmanuelKennyAdvisors), or ID for automatic video discovery.</p>
            </div>
          </div>

          {videos.length > 0 && onAutoAssignAllToBuiltIn && (
            <button
              onClick={handleTriggerAutoAssign}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs transition-all whitespace-nowrap self-start sm:self-auto"
            >
              <Zap className="w-3.5 h-3.5 fill-white" />
              <span>Assign All ({includedCount}) to Built-in Players</span>
            </button>
          )}
        </div>

        <form onSubmit={handleConnectChannel} className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              placeholder="Paste YouTube channel URL, ID or handle (e.g. https://www.youtube.com/@EmmanuelKennyAdvisors/shorts)"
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

      {/* 2. Connected Channels Info Panel */}
      {channels.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <h4 className="font-bold text-slate-900 text-sm">Connected Channels ({channels.length})</h4>
            {onAutoAssignAllToBuiltIn && (
              <button
                onClick={handleTriggerAutoAssign}
                className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center space-x-1"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>Re-assign All Videos to Built-in Players</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {channels.map((ch) => (
              <div key={ch.id} className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-center justify-between">
                    <h5 className="font-bold text-slate-900 text-sm">{ch.title}</h5>
                    <span className="text-[11px] font-semibold bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded-full">
                      {ch.availability}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-2">{ch.description}</p>
                  <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-slate-200/60 text-[11px]">
                    <div>
                      <span className="text-slate-400 block">Subscribers</span>
                      <span className="font-bold text-slate-800">{ch.subscriberCount}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Total Videos</span>
                      <span className="font-bold text-slate-800">{ch.videoCount}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Last Synced</span>
                      <span className="font-bold text-slate-800">{new Date(ch.lastSynced).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-200/60">
                  <button
                    onClick={() => onRefreshChannel(ch.id)}
                    className="text-xs font-semibold text-blue-600 hover:underline flex items-center space-x-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Synchronize Channel</span>
                  </button>
                  <button
                    onClick={() => onRemoveChannel(ch.id)}
                    className="text-xs font-semibold text-rose-600 hover:underline flex items-center space-x-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
            ))}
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
            {/* Category Filter */}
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

            {/* Status Filter */}
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="All">All Statuses</option>
              <option value="Available">Available</option>
              <option value="Unavailable">Unavailable</option>
              <option value="Included">Included</option>
              <option value="Excluded">Excluded</option>
            </select>

            {/* Sort By */}
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="Newest">Newest First</option>
              <option value="Oldest">Oldest First</option>
              <option value="Duration">Longest Duration</option>
              <option value="Title">Title (A-Z)</option>
            </select>

            {/* Select All / Exclude All Actions */}
            <button
              onClick={() => onSelectAll(true)}
              className="bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 px-3 py-2 rounded-xl text-xs font-semibold"
              title="Include all filtered videos"
            >
              Include All
            </button>
            <button
              onClick={() => onSelectAll(false)}
              className="bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 px-3 py-2 rounded-xl text-xs font-semibold"
              title="Exclude all filtered videos"
            >
              Exclude All
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
              <tr>
                <th className="px-6 py-3">Video Title & ID</th>
                <th className="px-6 py-3">Channel</th>
                <th className="px-6 py-3">Category</th>
                <th className="px-6 py-3">Duration</th>
                <th className="px-6 py-3">Published</th>
                <th className="px-6 py-3">Availability</th>
                <th className="px-6 py-3 text-right">Inclusion Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {filteredVideos.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-slate-400">
                    No videos found matching the current filters or search query. Connect a channel above to begin discovery.
                  </td>
                </tr>
              ) : (
                filteredVideos.map((video) => (
                  <tr key={video.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-6 py-3.5">
                      <div className="font-bold text-slate-900 max-w-sm truncate">{video.title}</div>
                      <div className="text-slate-400 font-mono text-[11px] mt-0.5">ID: {video.videoId}</div>
                    </td>
                    <td className="px-6 py-3.5 font-medium text-slate-600">{video.channelName}</td>
                    <td className="px-6 py-3.5">
                      <span className="bg-slate-100 text-slate-700 px-2.5 py-1 rounded-md font-medium text-[11px]">
                        {video.category}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 font-mono font-medium">{video.duration}</td>
                    <td className="px-6 py-3.5 text-slate-500">{video.publicationDate}</td>
                    <td className="px-6 py-3.5">
                      <span className={`px-2.5 py-0.5 rounded-full font-semibold text-[11px] ${
                        video.availability === 'Available' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                      }`}>
                        {video.availability}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <button
                        onClick={() => onToggleInclude(video.id)}
                        className={`px-3 py-1 rounded-lg font-semibold text-[11px] inline-flex items-center space-x-1 ${
                          video.included 
                            ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200' 
                            : 'bg-rose-100 text-rose-800 hover:bg-rose-200'
                        }`}
                      >
                        {video.included ? (
                          <>
                            <CheckCircle className="w-3 h-3" />
                            <span>Included</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3 h-3" />
                            <span>Excluded</span>
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
