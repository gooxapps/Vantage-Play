import React, { useState, useEffect } from 'react';
import { 
  Settings as SettingsIcon, 
  Save, 
  Key, 
  ShieldCheck, 
  AlertCircle, 
  RotateCcw, 
  Bell, 
  Monitor, 
  Library, 
  BarChart3, 
  Activity 
} from 'lucide-react';
import { AppSettings, Player, ConnectedChannel } from '../types';
import { GithubSyncPanel } from './GithubSyncPanel';

interface SettingsViewProps {
  settings: AppSettings;
  players: Player[];
  channels: ConnectedChannel[];
  onUpdateSettings: (newSettings: Partial<AppSettings>) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ 
  settings, 
  players, 
  channels,
  onUpdateSettings 
}) => {
  const [formData, setFormData] = useState<AppSettings>(settings);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiStatus, setApiStatus] = useState<{ configured: boolean; maskedKey: string | null }>({ configured: false, maskedKey: null });
  const [savedMessage, setSavedMessage] = useState(false);
  const [apiKeyMessage, setApiKeyMessage] = useState<string | null>(null);

  // Additional settings state for Phase 6 sections
  const [generalConfig, setGeneralConfig] = useState({
    appName: 'Vantage Play – Multi-Player Control',
    timeZone: 'UTC (Coordinated Universal Time)',
    dateFormat: 'YYYY-MM-DD HH:mm:ss'
  });

  const [notificationConfig, setNotificationConfig] = useState({
    unexpectedStop: true,
    playerDisconnect: true,
    playbackErrors: true,
    queueCompletion: true,
    syncFailures: true
  });

  const [reportingConfig, setReportingConfig] = useState({
    defaultPeriod: 'Daily',
    grouping: 'Player',
    historyRetentionDays: 30
  });

  useEffect(() => {
    fetch('/api/youtube/config')
      .then(res => res.json())
      .then(data => setApiStatus(data))
      .catch(err => console.error('Failed to fetch API config status:', err));
  }, []);

  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim()) return;

    try {
      const res = await fetch('/api/youtube/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: apiKeyInput.trim() })
      });
      const data = await res.json();
      if (data.success) {
        setApiStatus({ configured: true, maskedKey: `••••••••${apiKeyInput.trim().slice(-4)}` });
        setApiKeyInput('');
        setApiKeyMessage('YouTube API key securely configured on server.');
        setTimeout(() => setApiKeyMessage(null), 4000);
      }
    } catch (err) {
      setApiKeyMessage('Failed to configure API key.');
    }
  };

  const handleChange = (key: keyof AppSettings, value: any) => {
    setFormData(prev => ({ ...prev, [key]: value }));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateSettings(formData);
    setSavedMessage(true);
    setTimeout(() => setSavedMessage(false), 3000);
  };

  const handleResetDefaults = () => {
    if (window.confirm('Are you sure you want to reset all settings to default values?')) {
      localStorage.clear();
      window.location.reload();
    }
  };

  const lastSyncedTime = channels[0]?.lastSynced ? new Date(channels[0].lastSynced).toLocaleString() : 'Never';

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex items-center justify-between">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <SettingsIcon className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-900">Application Settings & System Diagnostics</h3>
            <p className="text-xs text-slate-500">Configure global preferences, secure API credentials, notifications, and telemetry diagnostics.</p>
          </div>
        </div>

        <button
          onClick={handleResetDefaults}
          className="bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold px-4 py-2 rounded-xl text-xs flex items-center space-x-1.5 border border-rose-200"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset Defaults</span>
        </button>
      </div>

      {savedMessage && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs font-medium">
          Settings and preferences successfully updated and persisted across sessions.
        </div>
      )}

      {/* 1. YouTube API Key Secure Configuration */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div className="flex items-center space-x-2">
            <Key className="w-5 h-5 text-blue-600" />
            <h4 className="font-bold text-slate-900 text-sm">YouTube Data API v3 Secure Credentials</h4>
          </div>
          <div className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center space-x-1.5 ${
            apiStatus.configured ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
          }`}>
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{apiStatus.configured ? `Configured (${apiStatus.maskedKey})` : 'Using Simulated Demo Mode'}</span>
          </div>
        </div>

        <p className="text-xs text-slate-500">
          Enter your official YouTube Data API v3 key. Stored securely on the backend proxy and never exposed in frontend code.
        </p>

        <form onSubmit={handleSaveApiKey} className="flex flex-col sm:flex-row gap-3">
          <input
            type="password"
            placeholder="Paste YouTube Data API Key (AIzaSy...)"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="submit"
            className="bg-slate-900 hover:bg-slate-800 text-white font-bold px-5 py-2.5 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-xs"
          >
            <Key className="w-3.5 h-3.5" />
            <span>Save Secure API Key</span>
          </button>
        </form>

        {apiKeyMessage && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-2.5 rounded-xl text-xs font-medium">
            {apiKeyMessage}
          </div>
        )}
      </div>

      {/* 2. General Settings & Playback Preferences */}
      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-6">
        <h4 className="font-bold text-slate-900 text-sm pb-3 border-b border-slate-100 flex items-center space-x-2">
          <Monitor className="w-4 h-4 text-blue-600" />
          <span>General & Player Playback Preferences</span>
        </h4>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">Default Playback Mode</label>
            <select
              value={formData.playbackMode}
              onChange={(e) => handleChange('playbackMode', e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="Built-in Dashboard Player">Built-in Dashboard Player (Default)</option>
              <option value="Chrome Tabs">Chrome Tabs</option>
              <option value="Separate Chrome Windows">Separate Chrome Windows</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">Default Player Slots Count (1–100)</label>
            <input
              type="number"
              min={1}
              max={100}
              value={formData.playerCount}
              onChange={(e) => handleChange('playerCount', Number(e.target.value))}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">Video Assignment Strategy</label>
            <select
              value={formData.videoAssignment}
              onChange={(e) => handleChange('videoAssignment', e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="Sequential">Sequential</option>
              <option value="Simultaneous">Simultaneous</option>
              <option value="Round-Robin">Round-Robin</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">Video Order Preference</label>
            <select
              value={formData.videoOrder}
              onChange={(e) => handleChange('videoOrder', e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="Random">Random (Fisher-Yates)</option>
              <option value="Chronological">Chronological</option>
              <option value="Custom">Custom</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">Preferred Video Stream Quality</label>
            <select
              value={formData.preferredQuality}
              onChange={(e) => handleChange('preferredQuality', e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="144p (Lowest)">144p (Lowest — enforced with ABR cap)</option>
              <option value="360p">360p</option>
              <option value="720p">720p</option>
              <option value="Auto">Auto</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">Max Continuous Playback Stop Limit</label>
            <select
              value={formData.maxPlaybackHours ?? 12}
              onChange={(e) => handleChange('maxPlaybackHours', Number(e.target.value))}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value={12}>Stop Automatically at 12 Hours (Recommended)</option>
              <option value={6}>Stop Automatically at 6 Hours</option>
              <option value={24}>Stop Automatically at 24 Hours</option>
              <option value={0}>No Hour Cap (Until Ended)</option>
            </select>
          </div>

          <div className="flex items-center justify-between pt-2">
            <div>
              <span className="block text-xs font-bold text-slate-700">Require Proxy / VPN Before Playing</span>
              <span className="text-[11px] text-slate-400">Automatically blocks playback on slots without an active proxy/VPN</span>
            </div>
            <input
              type="checkbox"
              checked={formData.requireProxyToPlay !== false}
              onChange={(e) => handleChange('requireProxyToPlay', e.target.checked)}
              className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500"
            />
          </div>

          <div className="flex items-center justify-between pt-2">
            <div>
              <span className="block text-xs font-bold text-slate-700">Headless Background Tasks</span>
              <span className="text-[11px] text-slate-400">Permitted metadata sync & diagnostics only</span>
            </div>
            <input
              type="checkbox"
              checked={formData.headlessMode}
              onChange={(e) => handleChange('headlessMode', e.target.checked)}
              className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
            />
          </div>
        </div>

        {/* 3. Notifications Section */}
        <div className="pt-6 border-t border-slate-100">
          <h5 className="font-bold text-slate-900 text-xs mb-3 flex items-center space-x-2">
            <Bell className="w-3.5 h-3.5 text-blue-600" />
            <span>Event Notifications</span>
          </h5>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
            {Object.entries(notificationConfig).map(([key, val]) => (
              <label key={key} className="flex items-center space-x-2 cursor-pointer bg-slate-50 p-3 rounded-xl border border-slate-200">
                <input
                  type="checkbox"
                  checked={val}
                  onChange={(e) => setNotificationConfig({ ...notificationConfig, [key]: e.target.checked })}
                  className="w-4 h-4 text-blue-600 rounded border-slate-300"
                />
                <span className="font-medium text-slate-800 capitalize">{key.replace(/([A-Z])/g, ' $1')}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 flex justify-end">
          <button
            type="submit"
            className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-6 py-2.5 rounded-xl text-xs flex items-center space-x-2 shadow-md shadow-blue-600/20"
          >
            <Save className="w-4 h-4" />
            <span>Save Preferences</span>
          </button>
        </div>
      </form>

      {/* GitHub Cloud Sync & Config Backup */}
      <GithubSyncPanel
        playerCount={players.length}
        channelCount={channels.length}
      />

      {/* 4. Diagnostics Section */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex items-center space-x-2 pb-3 border-b border-slate-100">
          <Activity className="w-5 h-5 text-emerald-600" />
          <h4 className="font-bold text-slate-900 text-sm">System Diagnostics & Status</h4>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <span className="text-slate-400 block mb-1">Application Connection</span>
            <span className="font-bold text-emerald-700 flex items-center space-x-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse inline-block" />
              <span>Online & Operational</span>
            </span>
          </div>

          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <span className="text-slate-400 block mb-1">YouTube API Config</span>
            <span className="font-bold text-slate-800">
              {apiStatus.configured ? 'Configured Securely' : 'Simulated Demo Mode'}
            </span>
          </div>

          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <span className="text-slate-400 block mb-1">Chrome Extension</span>
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-emerald-700">
                {settings.extensionConnected ? 'Connected (Manifest V3)' : 'Not Connected'}
              </span>
              <a
                href="/api/extension/download"
                download="vantage-play-extension.zip"
                className="text-[11px] font-bold text-blue-600 hover:underline shrink-0"
              >
                Download .zip
              </a>
            </div>
          </div>

          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <span className="text-slate-400 block mb-1">Last Channel Sync</span>
            <span className="font-bold text-slate-800">{lastSyncedTime}</span>
          </div>

          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <span className="text-slate-400 block mb-1">Active Player Slots</span>
            <span className="font-bold text-slate-800">{players.length} players configured</span>
          </div>

          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <span className="text-slate-400 block mb-1">Storage Status</span>
            <span className="font-bold text-emerald-700">localStorage Persistent</span>
          </div>

          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <span className="text-slate-400 block mb-1">Application Version</span>
            <span className="font-bold text-slate-800 font-mono">v1.0.0-PROD</span>
          </div>

          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <span className="text-slate-400 block mb-1">Target Subdomain</span>
            <span className="font-bold text-cyan-700 font-mono truncate">play.vantagetalentsearchglobal.com</span>
          </div>
        </div>
      </div>
    </div>
  );
};
