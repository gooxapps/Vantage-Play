import React, { useState } from 'react';
import { BarChart3, Download } from 'lucide-react';
import { Player, VideoItem, PlaybackHistoryRecord } from '../types';

interface ReportsViewProps {
  players: Player[];
  videos: VideoItem[];
  history: PlaybackHistoryRecord[];
}

function formatWatchDuration(totalSecs: number): string {
  const whole = Math.max(0, Math.floor(totalSecs));
  const hours = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hours === 0 && mins === 0) return `${secs}s`;
  return `${hours}h ${mins}m ${String(secs).padStart(2, '0')}s`;
}

function formatClockHMS(totalSecs: number): string {
  const whole = Math.max(0, Math.floor(totalSecs));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ players, videos, history }) => {
  const [reportType, setReportType] = useState<'Daily' | 'Weekly' | 'Monthly' | 'Videos' | 'Players'>('Daily');

  const totalWatchSeconds = Math.floor(players.reduce((sum, p) => sum + (p.totalWatchSeconds ?? 0), 0));
  const totalContentSeconds = Math.floor(players.reduce((sum, p) => sum + (p.totalContentSeconds ?? p.totalWatchSeconds ?? 0), 0));
  const totalCompleted = players.reduce((sum, p) => sum + (p.completedCount || 0), 0);
  const totalFailed = players.reduce((sum, p) => sum + (p.failedCount || 0), 0);
  const activePlayingCount = players.filter(p => p.status === 'Playing' && p.ytPlayerState === 1).length;
  const reliabilityRate = totalCompleted + totalFailed > 0
    ? `${((totalCompleted / (totalCompleted + totalFailed)) * 100).toFixed(1)}%`
    : (activePlayingCount > 0 ? '100%' : '—');

  const handleExportCSV = () => {
    const csvContent = "data:text/csv;charset=utf-8," + 
      ["Report Type,Player,Video Title,Channel,Accumulated Time,Status"]
      .concat(history.map(h => `"${reportType}","${h.playerName}","${h.videoTitle}","${h.channelName}","${h.accumulatedTime}","${h.completionStatus}"`))
      .join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `vantage_play_report_${reportType.toLowerCase()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      {/* Header & Subtitle */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-900">Playback Monitoring & Watch-Time Reports</h3>
            <p className="text-xs text-slate-500">
              Exact live-verified Recorded Watch Time across players, videos, and completed sessions.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex bg-slate-100 p-1 rounded-xl">
            {(['Daily', 'Weekly', 'Monthly', 'Videos', 'Players'] as const).map((type) => (
              <button
                key={type}
                onClick={() => setReportType(type)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  reportType === type ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {type}
              </button>
            ))}
          </div>

          <button
            onClick={handleExportCSV}
            className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Real-Time Summary Metric Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-5 tabular-nums">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <p className="text-xs text-slate-500 font-medium">Recorded App Watch Time</p>
          <h4 className="text-3xl font-extrabold text-slate-900 mt-2">{formatWatchDuration(totalWatchSeconds)}</h4>
          <p className="text-xs text-emerald-600 font-semibold mt-2">
            Total video playback covered: {formatWatchDuration(totalContentSeconds)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <p className="text-xs text-slate-500 font-medium">Completed Video Count</p>
          <h4 className="text-3xl font-extrabold text-slate-900 mt-2">{totalCompleted}</h4>
          <p className="text-xs text-slate-500 font-semibold mt-2">{history.length} session logs recorded</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <p className="text-xs text-slate-500 font-medium">Active Player Slots</p>
          <h4 className="text-3xl font-extrabold text-slate-900 mt-2">{activePlayingCount} / {players.length}</h4>
          <p className="text-xs text-blue-600 font-semibold mt-2">Confirmed playing live</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <p className="text-xs text-slate-500 font-medium">Session Completion Rate</p>
          <h4 className="text-3xl font-extrabold text-slate-900 mt-2">{reliabilityRate}</h4>
          <p className="text-xs text-slate-500 font-semibold mt-2">{totalFailed} failed playback events</p>
        </div>
      </div>

      {/* Report Content based on selected tab */}
      {reportType === 'Videos' ? (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/50">
            <h4 className="font-bold text-slate-900 text-sm">Individual Video Playback Reports ({videos.length})</h4>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
              <tr>
                <th className="px-6 py-3">Video Title & ID</th>
                <th className="px-6 py-3">Channel</th>
                <th className="px-6 py-3">Duration</th>
                <th className="px-6 py-3">Sessions Played</th>
                <th className="px-6 py-3 text-right">Recorded Watch Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 tabular-nums">
              {videos.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-slate-400">
                    No videos loaded yet. Connect a channel to track video playback reports.
                  </td>
                </tr>
              ) : (
                videos.map((vid) => {
                  const matchingHistory = history.filter(
                    h => h.videoId === vid.id || h.videoId === vid.videoId || h.videoTitle === vid.title
                  );
                  const activeWatchers = players.filter(
                    p => (p.assignedVideoId === vid.id || p.assignedVideoId === vid.videoId) && (p.currentSessionWatchSeconds ?? 0) > 0
                  );
                  const histSeconds = matchingHistory.reduce((s, h) => s + (h.watchSeconds || 0), 0);
                  const liveSeconds = activeWatchers.reduce((s, p) => s + (p.currentSessionWatchSeconds || 0), 0);
                  const totalVidSecs = Math.round(histSeconds + liveSeconds);
                  const sessionsCount = matchingHistory.length + activeWatchers.length;

                  return (
                    <tr key={vid.id} className="hover:bg-slate-50">
                      <td className="px-6 py-3.5">
                        <div className="font-bold text-slate-900 max-w-md truncate">{vid.title}</div>
                        <div className="text-slate-400 font-mono text-[11px] mt-0.5">ID: {vid.videoId}</div>
                      </td>
                      <td className="px-6 py-3.5">{vid.channelName}</td>
                      <td className="px-6 py-3.5 font-mono">{vid.duration}</td>
                      <td className="px-6 py-3.5 font-semibold">{sessionsCount} {sessionsCount === 1 ? 'session' : 'sessions'}</td>
                      <td className="px-6 py-3.5 text-right font-mono font-bold text-slate-900">
                        {formatClockHMS(totalVidSecs)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      ) : reportType === 'Players' ? (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/50">
            <h4 className="font-bold text-slate-900 text-sm">Individual Player Playback Reports ({players.length})</h4>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
              <tr>
                <th className="px-6 py-3">Player Name</th>
                <th className="px-6 py-3">Playback Mode</th>
                <th className="px-6 py-3">Current Status</th>
                <th className="px-6 py-3">Videos Completed</th>
                <th className="px-6 py-3 text-right">Recorded Watch Time</th>
                <th className="px-6 py-3 text-right">Total Playback Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 tabular-nums">
              {players.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-6 py-3.5 font-bold text-slate-900">{p.name}</td>
                  <td className="px-6 py-3.5">{p.playbackMode}</td>
                  <td className="px-6 py-3.5">
                    <span className={`px-2.5 py-0.5 rounded-full font-semibold text-[11px] ${
                      p.status === 'Playing'
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-slate-100 text-slate-700'
                    }`}>
                      {p.status}
                    </span>
                  </td>
                  <td className="px-6 py-3.5 font-semibold">{p.completedCount} {p.completedCount === 1 ? 'video' : 'videos'}</td>
                  <td className="px-6 py-3.5 text-right font-mono font-bold text-slate-900">
                    {formatClockHMS(p.totalWatchSeconds ?? 0)}
                  </td>
                  <td className="px-6 py-3.5 text-right font-mono font-semibold text-slate-700">
                    {formatClockHMS(p.totalContentSeconds ?? p.totalWatchSeconds ?? 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-slate-900 text-base">Verified Watch Time Breakdown ({reportType})</h4>
            <span className="text-xs font-mono font-semibold text-slate-600 tabular-nums">
              {formatWatchDuration(totalWatchSeconds)} recorded across {players.length} slots
            </span>
          </div>
          {players.length === 0 || totalWatchSeconds === 0 ? (
            <div className="h-44 flex items-center justify-center bg-slate-50 rounded-xl border border-dashed border-slate-200 text-slate-500 text-xs text-center px-6">
              0s recorded so far. Start playback on your player slots to record exact live watch time (pauses, buffering, and stopped states are never counted).
            </div>
          ) : (
            <div className="space-y-3">
              {players.map((p) => {
                const watched = Math.round(p.totalWatchSeconds ?? 0);
                const maxWatched = Math.max(1, ...players.map(pl => Math.round(pl.totalWatchSeconds ?? 0)));
                const barPct = Math.round((watched / maxWatched) * 100);
                return (
                  <div key={p.id} className="flex items-center gap-4 text-xs tabular-nums">
                    <span className="font-bold text-slate-800 w-24 shrink-0">{p.name}</span>
                    <div className="flex-1 bg-slate-100 h-2.5 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${p.status === 'Playing' ? 'bg-emerald-600' : 'bg-blue-600'}`}
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                    <span className="font-mono font-bold text-slate-900 w-28 text-right shrink-0">
                      {formatClockHMS(watched)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
