import React, { useState } from 'react';
import { 
  Monitor, 
  PlayCircle, 
  Clock, 
  CheckCircle, 
  ChevronDown, 
  Play, 
  Square, 
  ArrowRight,
  Volume2,
  VolumeX
} from 'lucide-react';
import { Player, RecentEvent, AppSettings } from '../types';
import { chartBars } from '../mockData';

interface OverviewDashboardProps {
  players: Player[];
  events: RecentEvent[];
  settings: AppSettings;
  onUpdateSettings: (newSettings: Partial<AppSettings>) => void;
  onStartPlayback: () => void;
  onPlayAll: () => void;
  onPauseAll: () => void;
  onTogglePlayerStatus: (playerId: string) => void;
  onNavigateTab: (tab: string) => void;
}

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  players,
  events,
  settings,
  onUpdateSettings,
  onStartPlayback,
  onPlayAll,
  onPauseAll,
  onTogglePlayerStatus,
  onNavigateTab
}) => {
  const [selectedTimeframe, setSelectedTimeframe] = useState('Today');
  const [localSettings, setLocalSettings] = useState<AppSettings>(settings);
  const [isMutedAll, setIsMutedAll] = useState(false);

  const handleSettingChange = (key: keyof AppSettings, value: any) => {
    const updated = { ...localSettings, [key]: value };
    setLocalSettings(updated);
    onUpdateSettings({ [key]: value });
  };

  const totalSlotsCount = players.length;
  const currentlyPlayingCount = players.filter(p => p.status === 'Playing').length;
  const totalCompletedCount = players.reduce((acc, p) => acc + (p.completedCount || 0), 0);
  const totalSeconds = players.reduce((acc, p) => acc + (p.currentSeconds || 0), 0);
  
  const formatWatchTime = (totalSecs: number) => {
    const hours = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    return `${hours}h ${mins}m`;
  };

  const watchTimeFormatted = formatWatchTime(totalSeconds);

  return (
    <div className="space-y-6">
      {/* 1. Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-gradient-to-br from-blue-50 to-indigo-50/50 border border-blue-100 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-blue-900/70">Player Slots</p>
            <h3 className="text-3xl font-extrabold text-blue-950 mt-1">
              {String(totalSlotsCount).padStart(2, '0')}
            </h3>
          </div>
          <div className="w-12 h-12 rounded-xl bg-blue-600/10 flex items-center justify-center text-blue-600">
            <Monitor className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-gradient-to-br from-emerald-50 to-teal-50/50 border border-emerald-100 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-emerald-900/70">Currently Playing</p>
            <h3 className="text-3xl font-extrabold text-emerald-950 mt-1">
              {String(currentlyPlayingCount).padStart(2, '0')}
            </h3>
          </div>
          <div className="w-12 h-12 rounded-xl bg-emerald-600/10 flex items-center justify-center text-emerald-600">
            <PlayCircle className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-slate-500">Recorded Watch Time</p>
            <h3 className="text-3xl font-extrabold text-slate-900 mt-1">{watchTimeFormatted}</h3>
          </div>
          <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600">
            <Clock className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-slate-500">Completed Videos</p>
            <h3 className="text-3xl font-extrabold text-slate-900 mt-1">{totalCompletedCount}</h3>
          </div>
          <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600">
            <CheckCircle className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Global Control Bar: Play All, Pause All, Mute All */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-2">
          <span className="text-xs font-bold text-slate-700">Global Controls:</span>
          <span className="bg-blue-50 text-blue-700 px-3 py-1 rounded-lg text-xs font-semibold border border-blue-200">
            Default Mode: Built-in Dashboard Player
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onPlayAll}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs"
          >
            <Play className="w-3.5 h-3.5 fill-white" />
            <span>Play All</span>
          </button>
          <button
            onClick={onPauseAll}
            className="bg-rose-600 hover:bg-rose-700 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs"
          >
            <Square className="w-3.5 h-3.5 fill-white" />
            <span>Pause All</span>
          </button>
          <button
            onClick={() => setIsMutedAll(!isMutedAll)}
            className="bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold px-4 py-2 rounded-xl text-xs flex items-center space-x-1.5 border border-slate-200"
          >
            {isMutedAll ? <VolumeX className="w-3.5 h-3.5 text-rose-600" /> : <Volume2 className="w-3.5 h-3.5 text-slate-600" />}
            <span>{isMutedAll ? 'Unmute All' : 'Mute All'}</span>
          </button>
        </div>
      </div>

      {/* 2. Middle Row: Player Activity & Quick Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Player Activity */}
        <div className="lg:col-span-2 bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden flex flex-col">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
            <div className="flex items-center space-x-2">
              <Monitor className="w-5 h-5 text-slate-700" />
              <h3 className="font-bold text-slate-900 text-base">Player Activity</h3>
            </div>
            <span className="text-xs font-semibold text-slate-500 bg-white px-3 py-1 rounded-lg border border-slate-200 shadow-2xs">
              Recorded Watch Time: {watchTimeFormatted}
            </span>
          </div>

          <div className="divide-y divide-slate-100 overflow-x-auto">
            {players.length === 0 ? (
              <div className="px-6 py-12 text-center text-slate-400 text-xs">
                No player slots configured. Add player slots in the Player Manager.
              </div>
            ) : (
              players.map((player) => {
                const statusColors = {
                  Playing: 'bg-emerald-100 text-emerald-800 border-emerald-300',
                  Paused: 'bg-amber-100 text-amber-800 border-amber-300',
                  Buffering: 'bg-blue-100 text-blue-800 border-blue-300',
                  Waiting: 'bg-blue-50 text-blue-700 border-blue-200',
                  Ended: 'bg-slate-100 text-slate-700 border-slate-300',
                  Stopped: 'bg-rose-100 text-rose-800 border-rose-300',
                  Error: 'bg-red-100 text-red-800 border-red-300'
                }[player.status] || 'bg-slate-100 text-slate-700 border-slate-300';

                return (
                  <div key={player.id} className="px-6 py-4 flex items-center justify-between hover:bg-slate-50/80 transition-colors gap-4">
                    <div className="min-w-[180px]">
                      <div className="flex items-center space-x-2">
                        <span className="font-bold text-slate-900">{player.name}</span>
                        <button 
                          onClick={() => onTogglePlayerStatus(player.id)}
                          className="text-xs text-blue-600 hover:text-blue-800 font-medium underline"
                          title="Click to toggle player status"
                        >
                          [toggle]
                        </button>
                      </div>
                      <p className="text-xs text-slate-500 truncate max-w-[220px] mt-0.5">
                        {player.assignedVideoTitle || 'No video assigned'} – {player.channelName}
                      </p>
                    </div>

                    <div>
                      <span className={`text-xs font-semibold px-3 py-1 rounded-full border ${statusColors} inline-block`}>
                        {player.status}
                      </span>
                    </div>

                    <div className="font-mono text-xs font-semibold text-slate-700">
                      {Math.floor(player.currentSeconds / 3600).toString().padStart(2, '0')}:
                      {Math.floor((player.currentSeconds % 3600) / 60).toString().padStart(2, '0')}:
                      {(player.currentSeconds % 60).toString().padStart(2, '0')}
                    </div>

                    <div className="hidden sm:flex items-center space-x-3 w-36">
                      <div className="flex-1 bg-slate-200 h-2 rounded-full overflow-hidden">
                        <div 
                          className={`h-full rounded-full ${player.status === 'Playing' ? 'bg-emerald-500' : 'bg-slate-400'}`}
                          style={{ width: `${player.progressPercent}%` }}
                        />
                      </div>
                      <span className="text-xs font-semibold text-slate-600 w-8 text-right">
                        {player.progressPercent}%
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Quick Settings */}
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center space-x-2 pb-4 border-b border-slate-100 mb-5">
              <span className="text-slate-700 text-lg">⚙️</span>
              <h3 className="font-bold text-slate-900 text-base">Quick Settings</h3>
            </div>

            <div className="space-y-4 text-sm">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5 flex items-center justify-between">
                  <span>Playback Mode</span>
                </label>
                <div className="relative">
                  <select
                    value={settings.playbackMode}
                    onChange={(e) => handleSettingChange('playbackMode', e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="Built-in Dashboard Player">Built-in Dashboard Player</option>
                    <option value="Chrome Tabs">Chrome Tabs</option>
                    <option value="Separate Chrome Windows">Separate Chrome Windows</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5 flex items-center justify-between">
                  <span>Players</span>
                </label>
                <div className="relative">
                  <select
                    value={settings.playerCount}
                    onChange={(e) => handleSettingChange('playerCount', Number(e.target.value))}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value={1}>1 Player</option>
                    <option value={3}>3 Players</option>
                    <option value={5}>5 Players</option>
                    <option value={8}>8 Players</option>
                    <option value={10}>10 Players</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">Video Assignment</label>
                <div className="relative">
                  <select
                    value={settings.videoAssignment}
                    onChange={(e) => handleSettingChange('videoAssignment', e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="Sequential">Sequential</option>
                    <option value="Simultaneous">Simultaneous</option>
                    <option value="Round-Robin">Round-Robin</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">Video Order</label>
                <div className="relative">
                  <select
                    value={settings.videoOrder}
                    onChange={(e) => handleSettingChange('videoOrder', e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="Random">Random</option>
                    <option value="Chronological">Chronological</option>
                    <option value="Custom">Custom</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">Preferred Quality</label>
                <div className="relative">
                  <select
                    value={settings.preferredQuality}
                    onChange={(e) => handleSettingChange('preferredQuality', e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-800 text-xs font-medium appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="144p (Lowest)">144p (Lowest)</option>
                    <option value="360p">360p</option>
                    <option value="720p">720p</option>
                    <option value="Auto">Auto</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <span className="text-xs font-semibold text-slate-600">Headless Mode</span>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={settings.headlessMode} 
                    onChange={(e) => handleSettingChange('headlessMode', e.target.checked)}
                    className="sr-only peer" 
                  />
                  <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"></div>
                </label>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100">
            <button
              onClick={onStartPlayback}
              className="w-full bg-[#107c41] hover:bg-[#0e6b37] text-white font-bold py-3 px-4 rounded-xl flex items-center justify-center space-x-2 transition-all shadow-md shadow-emerald-600/20 text-sm"
            >
              <Play className="w-4 h-4 fill-white" />
              <span>Start Playback</span>
            </button>
          </div>
        </div>
      </div>

      {/* 3. Bottom Row: Playback Overview & Recent Events */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Playback Overview Chart */}
        <div className="lg:col-span-2 bg-white border border-slate-200/80 rounded-2xl shadow-xs p-6 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center space-x-2">
              <span className="text-blue-600 text-lg">📊</span>
              <h3 className="font-bold text-slate-900 text-base">Playback Overview</h3>
            </div>
            <div className="relative">
              <select
                value={selectedTimeframe}
                onChange={(e) => setSelectedTimeframe(e.target.value)}
                className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 appearance-none pr-8 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="Today">Today</option>
                <option value="This Week">This Week</option>
                <option value="This Month">This Month</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4 pb-6 border-b border-slate-100">
            <div>
              <p className="text-xs text-slate-500 font-medium">Recorded Watch Time</p>
              <h4 className="text-2xl font-extrabold text-slate-900 mt-1">{watchTimeFormatted}</h4>
            </div>
            <div>
              <p className="text-xs text-slate-500 font-medium">Total Playback Time</p>
              <h4 className="text-2xl font-extrabold text-slate-900 mt-1">{watchTimeFormatted}</h4>
            </div>
            <div>
              <p className="text-xs text-slate-500 font-medium">Videos Completed</p>
              <h4 className="text-2xl font-extrabold text-slate-900 mt-1">{totalCompletedCount}</h4>
            </div>
          </div>

          <div className="pt-6">
            <div className="h-40 flex items-end justify-between space-x-1.5 px-2">
              {chartBars.map((bar, idx) => (
                <div key={idx} className="flex-1 flex flex-col items-center h-full justify-end group">
                  <div 
                    className="w-full bg-blue-500 group-hover:bg-blue-600 rounded-t-xs transition-all"
                    style={{ height: bar.height }}
                  />
                  {bar.hour && (
                    <span className="text-[10px] text-slate-400 font-medium mt-2 whitespace-nowrap">
                      {bar.hour}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Recent Events */}
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <span className="text-slate-700 text-lg">📑</span>
                <h3 className="font-bold text-slate-900 text-base">Recent Events</h3>
              </div>
              <button 
                onClick={() => onNavigateTab('history')}
                className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center space-x-1"
              >
                <span>View All</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            <div className="space-y-3.5">
              {events.length === 0 ? (
                <div className="py-8 text-center text-slate-400 text-xs">
                  No recent events recorded.
                </div>
              ) : (
                events.slice(0, 5).map((ev) => {
                  const dotColor = {
                    start: 'bg-emerald-500',
                    completed: 'bg-emerald-500',
                    stopped: 'bg-rose-500',
                    error: 'bg-red-500',
                    buffering: 'bg-amber-500',
                    waiting: 'bg-blue-500',
                    assigned: 'bg-purple-500',
                    skipped: 'bg-amber-500',
                    retry: 'bg-blue-500'
                  }[ev.type] || 'bg-slate-400';

                  return (
                    <div key={ev.id} className="flex items-start justify-between text-xs gap-3">
                      <div className="flex items-start space-x-2.5">
                        <span className={`w-2 h-2 rounded-full ${dotColor} mt-1 shrink-0`} />
                        <span className="text-slate-700 font-medium leading-relaxed">{ev.message}</span>
                      </div>
                      <span className="text-slate-400 font-mono shrink-0">{ev.timeString}</span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 text-center">
            <span className="text-xs text-slate-400 italic">Live telemetry feed active</span>
          </div>
        </div>

      </div>
    </div>
  );
};
