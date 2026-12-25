import React from 'react';
import { 
  LayoutDashboard, 
  Library, 
  MonitorPlay, 
  ListVideo, 
  History, 
  BarChart3, 
  Settings, 
  PlayCircle,
  Globe,
  Radio,
  Download
} from 'lucide-react';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  mobileOpen: boolean;
  setMobileOpen: (open: boolean) => void;
  liveStreamActive?: boolean;
}

export const navItems = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'livestream', label: 'Live Stream', icon: Radio },
  { id: 'channels', label: 'Channel Library', icon: Library },
  { id: 'players', label: 'Player Manager', icon: MonitorPlay },
  { id: 'proxies', label: 'Proxy Manager', icon: Globe },
  { id: 'queue', label: 'Queue', icon: ListVideo },
  { id: 'history', label: 'Playback History', icon: History },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'downloads', label: 'Downloads', icon: Download },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({ 
  activeTab, 
  setActiveTab, 
  mobileOpen, 
  setMobileOpen,
  liveStreamActive = false
}) => {
  return (
    <>
      {/* Mobile Backdrop */}
      {mobileOpen && (
        <div 
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar Container */}
      <aside className={`
        fixed lg:sticky lg:top-0 lg:h-screen inset-y-0 left-0 z-50
        w-56 lg:w-48 bg-[#0b172a] text-white flex flex-col justify-between overflow-y-auto shrink-0
        transition-transform duration-300 ease-in-out
        ${mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
        shadow-xl lg:shadow-none
      `}>
        {/* Top Branding */}
        <div className="p-4">
          <div className="flex items-center space-x-2.5 mb-1">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-cyan-400 to-teal-400 flex items-center justify-center shadow-md shrink-0">
              <PlayCircle className="w-5 h-5 text-[#0b172a] fill-cyan-400" />
            </div>
            <div className="min-w-0">
              <h1 className="text-[15px] font-bold tracking-tight text-white leading-tight truncate">Vantage Play</h1>
              <p className="text-[10px] text-cyan-300/80 font-medium truncate">Multi-Player Control</p>
            </div>
          </div>
          <p className="text-[10px] text-slate-400 mt-1.5 leading-snug">
            by Vantage Talent Search Global
          </p>

          {/* Navigation Links */}
          <nav className="mt-5 space-y-0.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileOpen(false);
                  }}
                  className={`
                    w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium text-xs
                    transition-all duration-150
                    ${isActive 
                      ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/30' 
                      : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                    }
                  `}
                >
                  <span className="flex items-center space-x-2.5 min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${
                      isActive ? 'text-white' : item.id === 'livestream' && liveStreamActive ? 'text-rose-400' : 'text-slate-400'
                    }`} />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.id === 'livestream' && liveStreamActive && (
                    <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" title="Live Stream Running" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Tagline & Subdomain */}
        <div className="p-4 border-t border-slate-800/80 bg-[#091220]">
          <p className="text-[11px] font-semibold text-slate-200 tracking-wide italic mb-2">
            Discover. Organize. Monitor.
          </p>
          <div className="h-[1px] bg-gradient-to-r from-cyan-500/50 via-teal-500/20 to-transparent mb-2" />
          <p className="text-[10px] text-cyan-400/90 font-mono truncate">
            play.vantagetalentsearchglobal.com
          </p>
        </div>
      </aside>
    </>
  );
};
