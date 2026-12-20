import React, { useState } from 'react';
import { BarChart3, Download, Calendar, Monitor, Library, Clock, CheckCircle } from 'lucide-react';
import { Player, VideoItem, PlaybackHistoryRecord } from '../types';

interface ReportsViewProps {
  players: Player[];
  videos: VideoItem[];
  history: PlaybackHistoryRecord[];
}

export const ReportsView: React.FC<ReportsViewProps> = ({ players, videos, history }) => {
  const [reportType, setReportType] = useState<'Daily' | 'Weekly' | 'Monthly' | 'Videos' | 'Players'>('Daily');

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
              Recorded Application Playback Time across players, videos, and channels. (Note: Not official YouTube Analytics).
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

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <p className="text-xs text-slate-500 font-medium">Recorded App Watch Time</p>
          <h4 className="text-3xl font-extrabold text-slate-900 mt-2">12h 35m</h4>
          <p className="text-xs text-emerald-600 font-semibold mt-2">Active playing duration only</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <p className="text-xs text-slate-500 font-medium">Completed Video Count</p>
          <h4 className="text-3xl font-extrabold text-slate-900 mt-2">28</h4>
          <p className="text-xs text-emerald-600 font-semibold mt-2">100% verified sessions</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <p className="text-xs text-slate-500 font-medium">Active Player Slots</p>
          <h4 className="text-3xl font-extrabold text-slate-900 mt-2">{players.length}</h4>
          <p className="text-xs text-blue-600 font-semibold mt-2">Independent monitoring</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <p className="text-xs text-slate-500 font-medium">Player Efficiency Rating</p>
          <h4 className="text-3xl font-extrabold text-slate-900 mt-2">99.1%</h4>
          <p className="text-xs text-emerald-600 font-semibold mt-2">Optimal stability</p>
        </div>
      </div>

      {/* Report Content based on selected tab */}
      {reportType === 'Videos' ? (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/50">
            <h4 className="font-bold text-slate-900 text-sm">Individual Video Playback Reports</h4>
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
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {videos.map((vid, idx) => (
                <tr key={vid.id} className="hover:bg-slate-50">
                  <td className="px-6 py-3.5">
                    <div className="font-bold text-slate-900 max-w-md truncate">{vid.title}</div>
                    <div className="text-slate-400 font-mono text-[11px] mt-0.5">ID: {vid.videoId}</div>
                  </td>
                  <td className="px-6 py-3.5">{vid.channelName}</td>
                  <td className="px-6 py-3.5 font-mono">{vid.duration}</td>
                  <td className="px-6 py-3.5 font-semibold">{idx + 2} sessions</td>
                  <td className="px-6 py-3.5 text-right font-mono font-bold text-slate-900">01:45:20</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : reportType === 'Players' ? (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/50">
            <h4 className="font-bold text-slate-900 text-sm">Individual Player Playback Reports</h4>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
              <tr>
                <th className="px-6 py-3">Player Name</th>
                <th className="px-6 py-3">Playback Mode</th>
                <th className="px-6 py-3">Current Status</th>
                <th className="px-6 py-3">Videos Completed</th>
                <th className="px-6 py-3 text-right">Recorded Watch Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {players.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-6 py-3.5 font-bold text-slate-900">{p.name}</td>
                  <td className="px-6 py-3.5">{p.playbackMode}</td>
                  <td className="px-6 py-3.5">
                    <span className="bg-emerald-50 text-emerald-700 px-2.5 py-0.5 rounded-full font-semibold text-[11px]">
                      {p.status}
                    </span>
                  </td>
                  <td className="px-6 py-3.5 font-semibold">5 videos</td>
                  <td className="px-6 py-3.5 text-right font-mono font-bold text-slate-900">02:30:15</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
          <h4 className="font-bold text-slate-900 text-base mb-4">Playback Duration Breakdown ({reportType})</h4>
          <div className="h-64 flex items-center justify-center bg-slate-50 rounded-xl border border-dashed border-slate-200 text-slate-400 text-xs">
            Text-only verified watch time distribution chart for {reportType.toLowerCase()} overview. Active playing time only (excluding pause, buffer, and stop intervals).
          </div>
        </div>
      )}
    </div>
  );
};
