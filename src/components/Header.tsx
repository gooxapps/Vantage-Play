import React, { useState, useEffect } from 'react';
import { RefreshCw, Menu, CheckCircle2 } from 'lucide-react';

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
    <header className="bg-white border-b border-slate-200 px-6 py-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4 sticky top-0 z-30 shadow-xs">
      {/* Left Title & Subtitle */}
      <div className="flex items-center space-x-4">
        <button 
          onClick={() => setMobileOpen(true)}
          className="lg:hidden p-2 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
          aria-label="Open Sidebar"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight">{title}</h2>
          <p className="text-sm text-slate-500 mt-0.5">{subtitle}</p>
        </div>
      </div>

      {/* Right Status, Time & Refresh */}
      <div className="flex flex-wrap items-center gap-4 text-sm">
        {/* System Online Badge */}
        <div className="flex items-center space-x-2 bg-emerald-50 text-emerald-700 px-3 py-1.5 rounded-full border border-emerald-200 text-xs font-semibold">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse inline-block" />
          <span>System Online</span>
        </div>

        {/* Date and Time */}
        <div className="hidden sm:flex items-center space-x-2 text-slate-600 bg-slate-50 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium">
          <span className="text-slate-400">🕒</span>
          <span>{currentTime}</span>
        </div>

        {/* Refresh Button */}
        <button
          onClick={handleRefreshClick}
          disabled={isRefreshing}
          className="flex items-center space-x-2 bg-slate-100 hover:bg-slate-200 text-slate-700 px-4 py-2 rounded-xl font-medium text-xs border border-slate-200 transition-all shadow-xs"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-600' : 'text-slate-500'}`} />
          <span>Refresh</span>
        </button>
      </div>
    </header>
  );
};
