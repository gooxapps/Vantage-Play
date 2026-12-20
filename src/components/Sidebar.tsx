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
  Globe 
} from 'lucide-react';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  mobileOpen: boolean;
  setMobileOpen: (open: boolean) => void;
}

export const navItems = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'channels', label: 'Channel Library', icon: Library },
  { id: 'players', label: 'Player Manager', icon: MonitorPlay },
  { id: 'proxies', label: 'Proxy Manager', icon: Globe },
  { id: 'queue', label: 'Queue', icon: ListVideo },
  { id: 'history', label: 'Playback History', icon: History },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({ 
  activeTab, 
  setActiveTab, 
  mobileOpen, 
  setMobileOpen 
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
        fixed lg:static inset-y-0 left-0 z-50
        w-64 bg-[#0b172a] text-white flex flex-col justify-between
        transition-transform duration-300 ease-in-out
        ${mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
        shadow-xl lg:shadow-none
      `}>
        {/* Top Branding */}
        <div className="p-6">
          <div className="flex items-center space-x-3 mb-1">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-cyan-400 to-teal-400 flex items-center justify-center shadow-lg">
              <PlayCircle className="w-6 h-6 text-[#0b172a] fill-cyan-400" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white">Vantage Play</h1>
              <p className="text-xs text-cyan-300/80 font-medium">Multi-Player Control</p>
            </div>
          </div>
          <p className="text-[11px] text-slate-400 mt-2">
            by Vantage Talent Search Global
          </p>

          {/* Navigation Links */}
          <nav className="mt-8 space-y-1">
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
                    w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-medium text-sm
                    transition-all duration-150
                    ${isActive 
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30' 
                      : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                    }
                  `}
                >
                  <Icon className={`w-5 h-5 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Tagline & Subdomain */}
        <div className="p-6 border-t border-slate-800/80 bg-[#091220]">
          <p className="text-sm font-semibold text-slate-200 tracking-wide italic mb-3">
            Discover. Organize. Monitor.
          </p>
          <div className="h-[1px] bg-gradient-to-r from-cyan-500/50 via-teal-500/20 to-transparent mb-3" />
          <p className="text-xs text-cyan-400/90 font-mono truncate">
            play.vantagetalentsearchglobal.com
          </p>
        </div>
      </aside>
    </>
  );
};
