import React, { useEffect, useState } from 'react';
import {
  CloudUpload,
  CloudDownload,
  GitBranch,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Lock,
  FolderArchive
} from 'lucide-react';

interface GithubSyncMeta {
  lastSync?: {
    timestamp: number;
    type: 'push' | 'pull';
    repo: string;
    keysCount: number;
    sizeBytes: number;
  } | null;
}

interface GithubSyncPanelProps {
  compact?: boolean;
  playerCount?: number;
  proxyCount?: number;
  channelCount?: number;
}

const META_STORAGE_KEY = 'vantage_github_sync_meta_v1';
const LEGACY_TOKEN_STORAGE_KEY = 'vantage_github_sync_token_v1';

const APP_BACKUP_KEYS = [
  'vantage_channels_v1',
  'vantage_videos_v1',
  'vantage_excluded_video_ids_v1',
  'vantage_players_v1',
  'vantage_proxies_v1',
  'vantage_queues_v1',
  'vantage_settings_v1',
  'vantage_history_v1',
  'vantage_watch_day_v1',
  'vantage_livestream_config_v1',
  'vantage_livestream_viewers_v1'
];

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export const GithubSyncPanel: React.FC<GithubSyncPanelProps> = ({
  compact = false,
  playerCount,
  proxyCount,
  channelCount
}) => {
  const [configured, setConfigured] = useState(false);
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [lastSync, setLastSync] = useState<GithubSyncMeta['lastSync']>(null);

  const [loadingStatus, setLoadingStatus] = useState(true);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState<'push' | 'pull' | null>(null);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState('');
  const [status, setStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchBackendStatus = async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/github/status');
      const data = await res.json();
      setConfigured(Boolean(data?.configured));
      setRepo(String(data?.repo || ''));
      setBranch(String(data?.branch || 'main'));
    } catch {
      setConfigured(false);
    } finally {
      setLoadingStatus(false);
    }
  };

  useEffect(() => {
    // Remove any previously saved browser token so credentials stay strictly backend-side
    try {
      localStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY);
      const rawMeta = localStorage.getItem(META_STORAGE_KEY);
      if (rawMeta) {
        const parsed = JSON.parse(rawMeta) as GithubSyncMeta;
        if (parsed.lastSync) setLastSync(parsed.lastSync);
      }
    } catch {}
    fetchBackendStatus();
  }, []);

  const persistLastSync = (nextLastSync: GithubSyncMeta['lastSync']) => {
    setLastSync(nextLastSync);
    try {
      localStorage.setItem(META_STORAGE_KEY, JSON.stringify({ lastSync: nextLastSync }));
    } catch {}
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setStatus(null);
    try {
      const res = await fetch('/api/github/test', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not verify backend GitHub connection.');
      }
      setConfigured(true);
      setRepo(data.fullName || repo);
      setStatus({
        type: 'ok',
        text: `Backend connected to ${data.fullName} (${data.isPrivate ? 'Private' : 'Public'} repo, branch: ${data.defaultBranch}).`
      });
    } catch (err: any) {
      setStatus({ type: 'err', text: err?.message || 'GitHub connection test failed.' });
    } finally {
      setTesting(false);
    }
  };

  const handlePush = async () => {
    setSyncing('push');
    setStatus(null);
    setProgress(25);
    setStage('Collecting players, proxies, channels & settings...');

    try {
      const dataMap: Record<string, any> = {};
      let keysCount = 0;
      for (const key of APP_BACKUP_KEYS) {
        const raw = localStorage.getItem(key);
        if (raw !== null) {
          try {
            dataMap[key] = JSON.parse(raw);
          } catch {
            dataMap[key] = raw;
          }
          keysCount++;
        }
      }

      const snapshot = {
        vantageWebConfigVersion: 1,
        exportedAt: new Date().toISOString(),
        summary: {
          players: playerCount ?? (Array.isArray(dataMap.vantage_players_v1) ? dataMap.vantage_players_v1.length : 0),
          proxies: proxyCount ?? (Array.isArray(dataMap.vantage_proxies_v1) ? dataMap.vantage_proxies_v1.length : 0),
          channels: channelCount ?? (Array.isArray(dataMap.vantage_channels_v1) ? dataMap.vantage_channels_v1.length : 0)
        },
        storage: dataMap
      };

      setProgress(65);
      setStage('Uploading snapshot securely via server backend...');

      const res = await fetch('/api/github/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshot })
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'GitHub push failed.');
      }

      persistLastSync({
        timestamp: Date.now(),
        type: 'push',
        repo: data.repo || repo,
        keysCount,
        sizeBytes: Number(data.sizeBytes) || 0
      });

      setProgress(100);
      setStage('Push complete!');
      setStatus({
        type: 'ok',
        text: `Uploaded ${keysCount} configuration section(s) (${fmtBytes(Number(data.sizeBytes) || 0)}) via backend.`
      });
    } catch (err: any) {
      setStatus({ type: 'err', text: `Push failed: ${err?.message || 'Unknown error'}` });
      setProgress(0);
      setStage('');
    } finally {
      setSyncing(null);
    }
  };

  const handlePull = async () => {
    setSyncing('pull');
    setStatus(null);
    setProgress(35);
    setStage('Downloading backup securely via server backend...');

    try {
      const res = await fetch('/api/github/pull', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'GitHub pull failed.');
      }

      const storageMap = data?.snapshot?.storage;
      if (!storageMap || typeof storageMap !== 'object') {
        throw new Error('Invalid backup format returned from repository.');
      }

      setProgress(80);
      setStage('Restoring players, proxies & settings...');

      let restored = 0;
      for (const key of APP_BACKUP_KEYS) {
        if (Object.prototype.hasOwnProperty.call(storageMap, key)) {
          const val = storageMap[key];
          localStorage.setItem(key, typeof val === 'string' ? val : JSON.stringify(val));
          restored++;
        }
      }

      persistLastSync({
        timestamp: Date.now(),
        type: 'pull',
        repo: data.repo || repo,
        keysCount: restored,
        sizeBytes: Number(data.sizeBytes) || 0
      });

      setProgress(100);
      setStage('Restore complete!');
      setStatus({
        type: 'ok',
        text: `Restored ${restored} configuration section(s) from backend cloud backup. Reload to view updated data.`
      });
    } catch (err: any) {
      setStatus({ type: 'err', text: `Pull failed: ${err?.message || 'Unknown error'}` });
      setProgress(0);
      setStage('');
    } finally {
      setSyncing(null);
    }
  };

  return (
    <div className={`bg-white border border-slate-200 rounded-2xl ${compact ? 'p-5' : 'p-6'} shadow-xs space-y-4`}>
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
        <div className="flex items-start space-x-3">
          <div className="w-10 h-10 rounded-xl bg-slate-900 text-cyan-300 flex items-center justify-center shrink-0">
            <GitBranch className="w-5 h-5" />
          </div>
          <div>
            <h4 className="font-bold text-slate-900 text-sm">GitHub Cloud Sync &amp; Config Backup</h4>
            <p className="text-xs text-slate-500 mt-0.5">
              Sync settings, proxies, channels, and player states through your backend server. No tokens are ever entered or displayed in the dashboard.
            </p>
          </div>
        </div>

        <span
          className={`inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
            loadingStatus
              ? 'bg-slate-50 text-slate-500 border-slate-200'
              : configured
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-amber-50 text-amber-800 border-amber-200'
          }`}
        >
          <Lock className="w-3 h-3" />
          <span>
            {loadingStatus
              ? 'Checking Backend...'
              : configured
              ? 'Backend Configured'
              : 'Backend Setup Needed'}
          </span>
        </span>
      </div>

      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="space-y-0.5">
          <div className="font-bold text-slate-800">
            {configured ? (
              <span>Connected Repository: <span className="font-mono text-blue-700">{repo}</span> ({branch})</span>
            ) : (
              <span>Configure <span className="font-mono text-slate-900">GITHUB_TOKEN</span> and <span className="font-mono text-slate-900">GITHUB_REPO</span> in your server environment / <span className="font-mono text-slate-900">.env</span></span>
            )}
          </div>
          <div className="text-[11px] text-slate-500">
            {lastSync ? (
              <span>
                Last {lastSync.type === 'push' ? 'pushed' : 'pulled'}:{' '}
                <strong className="text-slate-700">{new Date(lastSync.timestamp).toLocaleString()}</strong>{' '}
                ({fmtBytes(lastSync.sizeBytes)})
              </span>
            ) : (
              <span>Not synced yet</span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={handleTestConnection}
          disabled={testing || Boolean(syncing)}
          className="bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-800 font-bold px-3.5 py-2 rounded-xl text-xs flex items-center space-x-1.5 border border-slate-300"
        >
          {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />}
          <span>Test Connection</span>
        </button>
      </div>

      {(syncing || progress === 100) && (
        <div className="bg-slate-50 border border-blue-200 rounded-xl p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-blue-800 flex items-center space-x-1.5">
              {syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
              <span>{stage}</span>
            </span>
            <span className="font-mono font-bold text-blue-700">{progress}%</span>
          </div>
          <div className="w-full h-2 bg-blue-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-blue-600 to-cyan-500 transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      {status && (
        <div
          className={`px-3.5 py-2.5 rounded-xl text-xs font-medium flex flex-wrap items-center justify-between gap-2 border ${
            status.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center space-x-2">
            {status.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{status.text}</span>
          </div>
          {status.type === 'ok' && status.text.includes('Reload') && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center space-x-1 bg-emerald-700 hover:bg-emerald-800 text-white px-2.5 py-1 rounded-lg font-bold text-[11px]"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reload Now</span>
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5 pt-1">
        <button
          type="button"
          onClick={handlePush}
          disabled={!configured || Boolean(syncing) || testing}
          className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-sm shadow-blue-600/20"
        >
          {syncing === 'push' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
          <span>Push Config to GitHub</span>
        </button>

        <button
          type="button"
          onClick={handlePull}
          disabled={!configured || Boolean(syncing) || testing}
          className="bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-sm shadow-cyan-600/20"
        >
          {syncing === 'pull' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudDownload className="w-3.5 h-3.5" />}
          <span>Pull &amp; Restore Config</span>
        </button>
      </div>

      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-[11px] text-slate-600 flex items-start space-x-2">
        <FolderArchive className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <strong className="text-slate-800">Portable Profile Manager (<span className="font-mono">./profiles/</span>):</strong>{' '}
          Put your GitHub token and repo inside the local <span className="font-mono">.env</span> file next to <span className="font-mono">server.mjs</span> (rename <span className="font-mono">.env.example</span> to <span className="font-mono">.env</span>). Your token stays strictly on the backend and is never visible on the dashboard.
        </p>
      </div>
    </div>
  );
};
