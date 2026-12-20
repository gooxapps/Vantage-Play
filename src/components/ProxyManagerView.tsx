import React, { useState, useRef } from 'react';
import { 
  Globe, 
  Upload, 
  FileText, 
  CheckCircle, 
  RotateCcw, 
  Trash2, 
  ShieldCheck, 
  AlertCircle, 
  Check, 
  MapPin, 
  Shuffle, 
  Server, 
  ArrowRight,
  RefreshCw,
  Plus,
  Activity,
  Layers,
  Filter,
  Download,
  Wifi,
  WifiOff
} from 'lucide-react';
import { Player, ProxyItem, ProxyHealthStatus } from '../types';

interface ProxyManagerViewProps {
  players: Player[];
  proxies: ProxyItem[];
  onUpdateProxies: (proxies: ProxyItem[]) => void;
  onUpdatePlayers: (players: Player[]) => void;
  onNavigateTab: (tab: string) => void;
}

// Fallback country detector based on IP prefixes
export function detectLocationFallback(ip: string): { country: string; countryCode: string; flag: string; city: string } {
  if (ip.startsWith('2.57.')) return { country: 'United Kingdom', countryCode: 'GB', flag: '🇬🇧', city: 'London' };
  if (ip.startsWith('45.38.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'New York' };
  if (ip.startsWith('198.23.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'Chicago' };
  if (ip.startsWith('38.154.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'Los Angeles' };
  if (ip.startsWith('198.46.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'Dallas' };
  if (ip.startsWith('64.137.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'Miami' };
  if (ip.startsWith('104.164.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'Atlanta' };
  if (ip.startsWith('23.26.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'Seattle' };
  if (ip.startsWith('104.239.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'Denver' };
  if (ip.startsWith('23.229.')) return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'San Jose' };
  return { country: 'United States', countryCode: 'US', flag: '🇺🇸', city: 'General' };
}

function getFlagEmoji(countryCode: string) {
  if (!countryCode || countryCode.length !== 2) return '🌐';
  const codePoints = countryCode
    .toUpperCase()
    .split('')
    .map(char => 127397 + char.charCodeAt(0));
  return String.fromCodePoint(...codePoints);
}

export function parseProxyLines(rawText: string): ProxyItem[] {
  const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);
  return lines.map((line, idx) => {
    const parts = line.split(':');
    const host = parts[0] ? parts[0].trim() : '127.0.0.1';
    const port = parts[1] ? parts[1].trim() : '8080';
    const username = parts[2] ? parts[2].trim() : undefined;
    const password = parts[3] ? parts[3].trim() : undefined;
    const geo = detectLocationFallback(host);

    return {
      id: `proxy_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 6)}`,
      raw: line,
      host,
      port,
      username,
      password,
      city: geo.city,
      country: geo.country,
      countryCode: geo.countryCode,
      location: geo.city,
      status: 'unchecked' as ProxyHealthStatus
    };
  });
}

export const ProxyManagerView: React.FC<ProxyManagerViewProps> = ({
  players,
  proxies,
  onUpdateProxies,
  onUpdatePlayers,
  onNavigateTab
}) => {
  const [pasteText, setPasteText] = useState('');
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [filterTab, setFilterTab] = useState<'all' | 'online' | 'offline' | 'assigned'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [isValidatingAll, setIsValidatingAll] = useState(false);
  const [validatingProgress, setValidatingProgress] = useState<{ current: number; total: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const notify = (msg: string) => {
    setActionMessage(msg);
    setTimeout(() => setActionMessage(null), 4000);
  };

  // Helper to merge proxies (append or replace) with de-duplication
  const handleMergeProxies = (newItems: ProxyItem[]) => {
    if (newItems.length === 0) return;

    let merged: ProxyItem[] = [];
    if (importMode === 'replace') {
      merged = newItems;
    } else {
      // Append mode: avoid duplicates by host:port
      const existingKeys = new Set(proxies.map(p => `${p.host}:${p.port}`));
      const fresh = newItems.filter(p => !existingKeys.has(`${p.host}:${p.port}`));
      merged = [...proxies, ...fresh];
    }

    assignAndSaveProxies(merged);
    notify(`Imported ${newItems.length} proxies. Total proxy pool is now ${merged.length}.`);
  };

  // Multiple File Upload handler (.txt)
  const handleMultipleFilesUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    let combinedText = '';
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const text = await file.text();
      combinedText += '\n' + text;
    }

    const parsed = parseProxyLines(combinedText);
    if (parsed.length === 0) {
      alert('No valid proxies found in selected files. Please ensure format is IP:PORT or IP:PORT:USER:PASS.');
      return;
    }

    handleMergeProxies(parsed);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Textarea submit
  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteText.trim()) return;

    const parsed = parseProxyLines(pasteText);
    if (parsed.length === 0) {
      alert('Please enter at least one valid proxy (IP:PORT or IP:PORT:USER:PASS).');
      return;
    }

    handleMergeProxies(parsed);
    setPasteText('');
  };

  // Assign & rotate across players
  const assignAndSaveProxies = (proxyList: ProxyItem[]) => {
    if (proxyList.length === 0) {
      onUpdateProxies([]);
      onUpdatePlayers(players.map(p => ({ ...p, assignedProxy: null })));
      return;
    }

    // Map each player to a proxy (round-robin)
    const updatedPlayers = players.map((p, idx) => {
      const assigned = proxyList[idx % proxyList.length];
      return {
        ...p,
        assignedProxy: assigned
      };
    });

    // Mark proxy items with assigned player names
    const markedProxies = proxyList.map((prx) => {
      const matchedPlayers = updatedPlayers.filter(p => p.assignedProxy?.host === prx.host && p.assignedProxy?.port === prx.port);
      const names = matchedPlayers.map(p => p.name).join(', ');
      return {
        ...prx,
        assignedPlayerName: names || undefined
      };
    });

    onUpdateProxies(markedProxies);
    onUpdatePlayers(updatedPlayers);
  };

  // Single Proxy Validation
  const handleCheckSingleProxy = async (proxyId: string) => {
    const target = proxies.find(p => p.id === proxyId);
    if (!target) return;

    // Set checking state
    onUpdateProxies(proxies.map(p => p.id === proxyId ? { ...p, status: 'checking' } : p));

    try {
      const res = await fetch('/api/proxy/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: target.host, port: target.port, username: target.username, password: target.password })
      });
      const data = await res.json();
      
      const updatedList = proxies.map(p => {
        if (p.id !== proxyId) return p;
        return {
          ...p,
          status: (data.online ? 'online' : 'offline') as ProxyHealthStatus,
          latencyMs: data.latencyMs,
          country: data.country || p.country,
          countryCode: data.countryCode || p.countryCode,
          city: data.city || p.city,
          isp: data.isp || p.isp,
          lastChecked: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          error: data.error
        };
      });

      assignAndSaveProxies(updatedList);
    } catch (e: any) {
      onUpdateProxies(proxies.map(p => p.id === proxyId ? { ...p, status: 'offline', error: e.message } : p));
    }
  };

  // Batch Validate All Proxies
  const handleValidateAllProxies = async () => {
    if (proxies.length === 0) {
      alert('Please import or paste proxies before validating.');
      return;
    }

    setIsValidatingAll(true);
    setValidatingProgress({ current: 0, total: proxies.length });

    // Mark all as checking
    onUpdateProxies(proxies.map(p => ({ ...p, status: 'checking' })));

    let verifiedList = [...proxies];
    const batchSize = 5;

    for (let i = 0; i < proxies.length; i += batchSize) {
      const chunk = proxies.slice(i, i + batchSize);
      setValidatingProgress({ current: Math.min(i + batchSize, proxies.length), total: proxies.length });

      try {
        const res = await fetch('/api/proxy/batch-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ proxies: chunk })
        });
        const data = await res.json();
        
        if (data.results && Array.isArray(data.results)) {
          data.results.forEach((r: any) => {
            verifiedList = verifiedList.map(item => {
              if (item.host === r.host && item.port === String(r.port)) {
                return {
                  ...item,
                  status: (r.online ? 'online' : 'offline') as ProxyHealthStatus,
                  latencyMs: r.latencyMs,
                  country: r.country || item.country,
                  countryCode: r.countryCode || item.countryCode,
                  city: r.city || item.city,
                  isp: r.isp || item.isp,
                  lastChecked: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                  error: r.error
                };
              }
              return item;
            });
          });
        }
      } catch (e) {
        console.error('Batch validation error:', e);
      }
    }

    assignAndSaveProxies(verifiedList);
    setIsValidatingAll(false);
    setValidatingProgress(null);
    const onlineCount = verifiedList.filter(p => p.status === 'online').length;
    notify(`Batch validation complete: ${onlineCount} of ${verifiedList.length} proxies online.`);
  };

  // Re-shuffle & Rotate
  const handleManualRotate = () => {
    if (proxies.length === 0) {
      alert('Please import or paste proxies first.');
      return;
    }
    const shuffled = [...proxies].sort(() => 0.5 - Math.random());
    assignAndSaveProxies(shuffled);
    notify(`Rotated and redistributed ${proxies.length} proxies across all player slots.`);
  };

  // Remove Offline Proxies
  const handleRemoveOffline = () => {
    const activeOnes = proxies.filter(p => p.status !== 'offline');
    if (activeOnes.length === proxies.length) {
      alert('No offline proxies to remove.');
      return;
    }
    const removedCount = proxies.length - activeOnes.length;
    assignAndSaveProxies(activeOnes);
    notify(`Removed ${removedCount} offline proxies. Remaining healthy pool: ${activeOnes.length}.`);
  };

  // Clear All
  const handleClearAll = () => {
    if (window.confirm('Are you sure you want to remove all proxies?')) {
      onUpdateProxies([]);
      onUpdatePlayers(players.map(p => ({ ...p, assignedProxy: null })));
      notify('All proxies cleared.');
    }
  };

  // Export Proxies
  const handleExportProxies = () => {
    if (proxies.length === 0) return;
    const text = proxies.map(p => p.raw || `${p.host}:${p.port}${p.username ? `:${p.username}:${p.password}` : ''}`).join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vantage_play_proxies_${proxies.length}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Filtering
  const onlineCount = proxies.filter(p => p.status === 'online').length;
  const offlineCount = proxies.filter(p => p.status === 'offline').length;
  const assignedCount = players.filter(p => p.assignedProxy).length;

  const filteredProxies = proxies.filter(p => {
    if (filterTab === 'online') return p.status === 'online';
    if (filterTab === 'offline') return p.status === 'offline';
    if (filterTab === 'assigned') return Boolean(p.assignedPlayerName);
    return true;
  }).filter(p => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return p.host.toLowerCase().includes(q) || 
           (p.city && p.city.toLowerCase().includes(q)) || 
           (p.country && p.country.toLowerCase().includes(q)) ||
           (p.assignedPlayerName && p.assignedPlayerName.toLowerCase().includes(q));
  });

  return (
    <div className="space-y-6 max-w-6xl">
      {/* 1. Header Banner & Actions */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="text-lg font-bold text-slate-900">Batch Proxy Manager & Live Status Validation</h3>
              <span className="bg-blue-100 text-blue-800 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                {proxies.length} Total Proxies
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Import multiple proxy lists (append & expand to 50+), run real-time latency & IP connectivity checks, and auto-rotate.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Validate All Button */}
          <button
            onClick={handleValidateAllProxies}
            disabled={isValidatingAll || proxies.length === 0}
            className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs transition-all"
          >
            <Activity className={`w-3.5 h-3.5 ${isValidatingAll ? 'animate-spin' : ''}`} />
            <span>{isValidatingAll ? `Validating (${validatingProgress?.current}/${validatingProgress?.total})...` : 'Validate All Proxies'}</span>
          </button>

          {/* Re-shuffle & Rotate */}
          <button
            onClick={handleManualRotate}
            disabled={proxies.length === 0}
            className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs transition-all"
          >
            <Shuffle className="w-3.5 h-3.5" />
            <span>Re-Shuffle & Rotate</span>
          </button>

          {proxies.length > 0 && (
            <button
              onClick={handleExportProxies}
              className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold px-3 py-2.5 rounded-xl text-xs flex items-center space-x-1 border border-slate-200"
              title="Download Proxy List as .txt"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
            </button>
          )}

          {proxies.length > 0 && (
            <button
              onClick={handleClearAll}
              className="bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold px-3 py-2.5 rounded-xl text-xs flex items-center space-x-1 border border-rose-200"
              title="Clear all proxies"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {actionMessage && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs font-medium flex items-center space-x-2">
          <CheckCircle className="w-4 h-4 shrink-0 text-emerald-600" />
          <span>{actionMessage}</span>
        </div>
      )}

      {/* 2. Summary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Total Proxy Pool</p>
            <h4 className="text-2xl font-extrabold text-slate-900 mt-1">{proxies.length}</h4>
            <span className="text-[11px] text-blue-600 font-medium">Multi-batch scalable</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <Layers className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Verified Online</p>
            <h4 className="text-2xl font-extrabold text-emerald-600 mt-1">{onlineCount}</h4>
            <span className="text-[11px] text-emerald-700 font-medium">{offlineCount} offline / timeout</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <Wifi className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Assigned Slots</p>
            <h4 className="text-2xl font-extrabold text-blue-900 mt-1">{assignedCount} / {players.length}</h4>
            <span className="text-[11px] text-slate-400 font-medium">Independent players</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Server className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Geo Distribution</p>
            <h4 className="text-2xl font-extrabold text-slate-900 mt-1">
              {proxies.length > 0 ? '🇺🇸 US & 🇬🇧 UK' : 'None'}
            </h4>
            <span className="text-[11px] text-slate-400 font-medium">Multi-location</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
            <MapPin className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* 3. Batch Uploader: Append vs Replace Mode & Multiple Files */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center space-x-2">
            <Upload className="w-4 h-4 text-blue-600" />
            <h4 className="font-bold text-slate-900 text-sm">Batch Import More Proxies</h4>
          </div>

          {/* Import Mode Selector: Append vs Replace */}
          <div className="flex items-center space-x-2 bg-slate-100 p-1 rounded-xl text-xs font-semibold">
            <button
              onClick={() => setImportMode('append')}
              className={`px-3 py-1 rounded-lg transition-all ${importMode === 'append' ? 'bg-white text-blue-600 shadow-xs' : 'text-slate-600'}`}
            >
              Append (Add to {proxies.length})
            </button>
            <button
              onClick={() => setImportMode('replace')}
              className={`px-3 py-1 rounded-lg transition-all ${importMode === 'replace' ? 'bg-white text-rose-600 shadow-xs' : 'text-slate-600'}`}
            >
              Replace Existing
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* File Picker with MULTIPLE file support */}
          <div 
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-slate-200 hover:border-blue-500 bg-slate-50 hover:bg-blue-50/40 rounded-2xl p-6 text-center cursor-pointer transition-all flex flex-col items-center justify-center"
          >
            <FileText className="w-8 h-8 text-slate-400 mb-2" />
            <p className="text-xs font-bold text-slate-800">Choose .txt Proxy Files (Supports Multiple Files)</p>
            <p className="text-[11px] text-slate-400 mt-1">Select 1 or more text files to batch import 50+ proxies</p>
            <span className="mt-3 bg-white border border-slate-200 px-3 py-1 rounded-lg text-xs font-bold text-blue-600 shadow-2xs">
              Select Files
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt"
              multiple
              onChange={handleMultipleFilesUpload}
              className="hidden"
            />
          </div>

          {/* Paste textarea */}
          <form onSubmit={handlePasteSubmit} className="flex flex-col justify-between">
            <textarea
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Paste proxy list (one per line, e.g. 45.38.107.97:6014:user:pass)&#10;198.23.243.226:6361:user:pass"
              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <div className="flex justify-end mt-2">
              <button
                type="submit"
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-5 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{importMode === 'append' ? 'Add to Existing Pool' : 'Import & Replace'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* 4. Filter Bar & Search */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50/50">
          {/* Tabs: All, Online, Offline, Assigned */}
          <div className="flex items-center space-x-1 bg-slate-200/60 p-1 rounded-xl text-xs font-semibold">
            <button
              onClick={() => setFilterTab('all')}
              className={`px-3 py-1.5 rounded-lg transition-all ${filterTab === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              All ({proxies.length})
            </button>
            <button
              onClick={() => setFilterTab('online')}
              className={`px-3 py-1.5 rounded-lg transition-all ${filterTab === 'online' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'}`}
            >
              🟢 Online ({onlineCount})
            </button>
            <button
              onClick={() => setFilterTab('offline')}
              className={`px-3 py-1.5 rounded-lg transition-all ${filterTab === 'offline' ? 'bg-white text-rose-700 shadow-xs' : 'text-slate-600'}`}
            >
              🔴 Offline ({offlineCount})
            </button>
            <button
              onClick={() => setFilterTab('assigned')}
              className={`px-3 py-1.5 rounded-lg transition-all ${filterTab === 'assigned' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'}`}
            >
              Assigned ({assignedCount})
            </button>
          </div>

          {/* Search & Actions */}
          <div className="flex items-center space-x-2 w-full sm:w-auto">
            <input
              type="text"
              placeholder="Search IP, city, or player..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="bg-white border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 w-full sm:w-48"
            />
            {offlineCount > 0 && (
              <button
                onClick={handleRemoveOffline}
                className="bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap"
                title="Remove dead/offline proxies"
              >
                Purge Dead ({offlineCount})
              </button>
            )}
          </div>
        </div>

        {/* Proxy Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
              <tr>
                <th className="px-6 py-3">Proxy Host & Port</th>
                <th className="px-6 py-3">Geo-Location & City</th>
                <th className="px-6 py-3">Connection Health</th>
                <th className="px-6 py-3">Assigned Player Slot</th>
                <th className="px-6 py-3 text-right">Quick Test</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 font-mono">
              {filteredProxies.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-10 text-center font-sans text-slate-400">
                    No proxies found matching current filter. Use the uploader above to batch add more proxies.
                  </td>
                </tr>
              ) : (
                filteredProxies.map((proxy) => {
                  const flag = getFlagEmoji(proxy.countryCode || 'US');
                  const isOnline = proxy.status === 'online';
                  const isOffline = proxy.status === 'offline';
                  const isChecking = proxy.status === 'checking';

                  return (
                    <tr key={proxy.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-6 py-3.5 font-bold text-slate-900">
                        {proxy.host}:{proxy.port}
                        {proxy.username && (
                          <span className="block text-[11px] font-normal text-slate-400 mt-0.5">
                            Auth: {proxy.username}
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-3.5 font-sans">
                        <div className="flex items-center space-x-1.5">
                          <span className="text-base">{flag}</span>
                          <div>
                            <span className="font-bold text-slate-800 text-xs block">
                              {proxy.country || 'United States'}
                            </span>
                            <span className="text-[11px] text-slate-400">
                              {proxy.city || proxy.location || 'Node'} {proxy.isp ? `• ${proxy.isp}` : ''}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-3.5 font-sans">
                        {isChecking ? (
                          <span className="bg-amber-50 text-amber-700 px-2.5 py-1 rounded-full text-[11px] font-bold flex items-center space-x-1.5 w-max">
                            <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping inline-block" />
                            <span>Pinging IP...</span>
                          </span>
                        ) : isOnline ? (
                          <div className="flex items-center space-x-2">
                            <span className="bg-emerald-50 text-emerald-700 px-2.5 py-1 rounded-full text-[11px] font-bold flex items-center space-x-1.5">
                              <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                              <span>Live Online</span>
                            </span>
                            {proxy.latencyMs !== undefined && (
                              <span className="font-mono text-[11px] text-slate-500 font-semibold">
                                {proxy.latencyMs}ms
                              </span>
                            )}
                          </div>
                        ) : isOffline ? (
                          <div className="flex items-center space-x-2">
                            <span className="bg-rose-50 text-rose-700 px-2.5 py-1 rounded-full text-[11px] font-bold flex items-center space-x-1.5">
                              <span className="w-2 h-2 rounded-full bg-rose-500 inline-block" />
                              <span>Failed / Offline</span>
                            </span>
                            {proxy.error && (
                              <span className="text-[10px] text-slate-400 max-w-[120px] truncate" title={proxy.error}>
                                {proxy.error}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="bg-slate-100 text-slate-600 px-2.5 py-1 rounded-full text-[11px] font-medium">
                            ⚪ Ready to Test
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-3.5 font-sans">
                        {proxy.assignedPlayerName ? (
                          <span className="bg-blue-50 text-blue-700 font-bold px-2.5 py-1 rounded-lg border border-blue-200 text-xs inline-flex items-center space-x-1">
                            <Check className="w-3 h-3 text-blue-600" />
                            <span>{proxy.assignedPlayerName}</span>
                          </span>
                        ) : (
                          <span className="text-slate-400 italic text-xs">Standby Pool</span>
                        )}
                      </td>
                      <td className="px-6 py-3.5 text-right font-sans">
                        <button
                          onClick={() => handleCheckSingleProxy(proxy.id)}
                          disabled={isChecking}
                          className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1 rounded-lg text-xs font-semibold"
                        >
                          {isChecking ? '...' : 'Test IP'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {proxies.length > 0 && (
          <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-xs font-sans">
            <span className="text-slate-500">
              Showing {filteredProxies.length} of {proxies.length} proxies. Proxies automatically route when starting playback.
            </span>
            <button
              onClick={() => onNavigateTab('players')}
              className="text-blue-600 font-bold hover:underline flex items-center space-x-1"
            >
              <span>View in Player Manager</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
