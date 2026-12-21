import React, { useState, useEffect } from 'react';
import { RefreshCw, Menu, Clock } from 'lucide-react';

interface HeaderProps {
  title?: string;
  subtitle?: string;
  onRefresh?: () => void;
  setMobileOpen: (open: boolean) => void;
}

export const Header: React.FC<HeaderProps> = ({
  title = "Vantage Play Dashboard",
  subtitle = "Control and monitor your multi-player video playback.",
  onRefresh,
  setMobileOpen
}) => {
  const [currentTime, setCurrentTime] = useState<string>('Mon, Apr 28, 2025 14:32:17');
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    // Update live clock
    const updateClock = () => {
      const now = new Date();
      const options: Intl.DateTimeFormatOptions = { 
        weekday: 'short', 
        month: 'short', 
        day: 'numeric', 
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      };
      // Format to match "Mon, Apr 28, 2025 14:32:17"
      setCurrentTime(now.toLocaleString('en-US', options));
    };
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);

  const handleRefreshClick = () => {
    setIsRefreshing(true);
    if (onRefresh) onRefresh();
    setTimeout(() => setIsRefreshing(false), 750);
  };

  return (
    <header className="bg-white border-b border-slate-200 px-5 lg:px-7 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sticky top-0 z-30">
      {/* Left Title & Subtitle */}
      <div className="flex items-center space-x-3 min-w-0">
        <button 
          onClick={() => setMobileOpen(true)}
          className="lg:hidden p-2 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 shrink-0"
          aria-label="Open Sidebar"
        >
          <Menu className="w-4 h-4" />
        </button>
        <div className="min-w-0">
          <h2 className="text-lg lg:text-xl font-bold text-slate-900 tracking-tight truncate">{title}</h2>
          <p className="text-xs text-slate-500 mt-0.5 truncate">{subtitle}</p>
        </div>
      </div>

      {/* Right Status, Time & Refresh */}
      <div className="flex items-center gap-2.5 text-xs shrink-0">
        {/* System Online Badge */}
        <div className="flex items-center space-x-1.5 bg-emerald-50 text-emerald-700 px-2.5 py-1.5 rounded-full border border-emerald-200 font-semibold whitespace-nowrap">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse inline-block" />
          <span>System Online</span>
        </div>

        {/* Date and Time */}
        <div className="hidden md:flex items-center space-x-1.5 text-slate-600 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200 font-medium tabular-nums whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 text-slate-400" />
          <span>{currentTime}</span>
        </div>

        {/* Refresh Button */}
        <button
          onClick={handleRefreshClick}
          disabled={isRefreshing}
          className="flex items-center space-x-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1.5 rounded-xl font-medium border border-slate-200 transition-all whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-600' : 'text-slate-500'}`} />
          <span>Refresh</span>
        </button>
      </div>
    </header>
  );
};
