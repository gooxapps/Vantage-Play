import React, { useState } from 'react';
import { History, Download, Search, CheckCircle } from 'lucide-react';
import { PlaybackHistoryRecord } from '../types';

interface PlaybackHistoryViewProps {
  history: PlaybackHistoryRecord[];
}

export const PlaybackHistoryView: React.FC<PlaybackHistoryViewProps> = ({ history }) => {
  const [searchQuery, setSearchQuery] = useState('');

  const filteredHistory = history.filter(h => 
    h.playerName.toLowerCase().includes(searchQuery.toLowerCase()) ||
    h.videoTitle.toLowerCase().includes(searchQuery.toLowerCase()) ||
    h.channelName.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleExportCSV = () => {
    const csvContent = "data:text/csv;charset=utf-8," + 
      ["Player,Video Title,Channel,Start,End,Accumulated Time,Status"]
      .concat(filteredHistory.map(h => `"${h.playerName}","${h.videoTitle}","${h.channelName}","${h.sessionStart}","${h.sessionEnd}","${h.accumulatedTime}","${h.completionStatus}"`))
      .join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", "vantage_play_history.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <History className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-900">Playback History & Audit Records</h3>
            <p className="text-xs text-slate-500">Recorded sessions, accumulated watch times, and completion statuses.</p>
          </div>
        </div>

        <button
          onClick={handleExportCSV}
          className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center justify-center space-x-2 shadow-md shadow-blue-600/20"
        >
          <Download className="w-4 h-4" />
          <span>Export CSV Report</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <div className="relative w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
            <input
              type="text"
              placeholder="Filter history records..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-white border border-slate-200 rounded-xl pl-9 pr-3 py-2 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <span className="text-xs text-slate-500 font-semibold">{filteredHistory.length} records found</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
              <tr>
                <th className="px-6 py-3">Player</th>
                <th className="px-6 py-3">Video Title</th>
                <th className="px-6 py-3">Channel</th>
                <th className="px-6 py-3">Session Start</th>
                <th className="px-6 py-3">Session End</th>
                <th className="px-6 py-3">Accumulated Time</th>
                <th className="px-6 py-3 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {filteredHistory.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="px-6 py-3.5 font-bold text-slate-900">{item.playerName}</td>
                  <td className="px-6 py-3.5 font-medium max-w-xs truncate">{item.videoTitle}</td>
                  <td className="px-6 py-3.5 text-slate-600">{item.channelName}</td>
                  <td className="px-6 py-3.5 text-slate-500 font-mono">{item.sessionStart}</td>
                  <td className="px-6 py-3.5 text-slate-500 font-mono">{item.sessionEnd}</td>
                  <td className="px-6 py-3.5 font-mono font-bold text-slate-800">{item.accumulatedTime}</td>
                  <td className="px-6 py-3.5 text-right">
                    <span className="bg-emerald-100 text-emerald-800 px-2.5 py-1 rounded-full font-semibold text-[11px] inline-flex items-center space-x-1">
                      <CheckCircle className="w-3 h-3" />
                      <span>{item.completionStatus}</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
