import React, { useRef, useState } from 'react';
import {
  Download,
  FolderArchive,
  Terminal,
  Puzzle,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Copy,
  Loader2,
  ArrowRight,
  Globe,
  MonitorPlay,
  Info,
  Sparkles,
  FolderSearch,
  Split,
  FileJson,
  Filter
} from 'lucide-react';
import { LiveStreamConfig, ProxyItem } from '../types';
import { buildDesktopProxyLauncherScript } from '../utils/desktopProxyLauncher';
import { buildProfileCleanupScript } from '../utils/profileCleanupScript';
import { buildProfileManagerServerScript } from '../../api/profileManagerTemplate';
import {
  parseBrowserProfileFiles,
  SubAccountScanReport
} from '../utils/profileAccountParser';
import { GithubSyncPanel } from './GithubSyncPanel';

interface DownloadsViewProps {
  proxies: ProxyItem[];
  liveConfig: LiveStreamConfig;
  playerCount: number;
  onNavigateTab: (tab: string) => void;
}

export const DownloadsView: React.FC<DownloadsViewProps> = ({
  proxies,
  liveConfig,
  playerCount,
  onNavigateTab
}) => {
  const [profileCount, setProfileCount] = useState<number>(
    Math.max(1, Math.min(50, liveConfig.concurrentSlots || playerCount || 10))
  );
  const [isDownloadingPM, setIsDownloadingPM] = useState(false);
  const [isDownloadingPack, setIsDownloadingPack] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<'proxy' | 'existing' | 'cleanupPreview' | 'cleanupCache' | 'cleanupBloat' | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const stateFileInputRef = useRef<HTMLInputElement | null>(null);
  const [managerStateText, setManagerStateText] = useState<string>('');
  const [managerStateLabel, setManagerStateLabel] = useState<string>('');
  const [lastScannedFiles, setLastScannedFiles] = useState<File[] | null>(null);
  const [scanReport, setScanReport] = useState<SubAccountScanReport | null>(null);
  const [isScanningFolder, setIsScanningFolder] = useState(false);
  const [showMissingOnly, setShowMissingOnly] = useState(false);

  const usableProxies = proxies.filter(p => p.host && p.port && p.status !== 'offline');
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent);
  const proxyLauncherCmd = isWindows
    ? 'node %USERPROFILE%\\Downloads\\vantage-live-proxy-launcher.mjs'
    : 'node ~/Downloads/vantage-live-proxy-launcher.mjs';
  const existingProfilesCmd = `${proxyLauncherCmd} --existing`;
  const cleanupBaseCmd = isWindows
    ? 'node %USERPROFILE%\\Downloads\\vantage-profile-cleanup.mjs'
    : 'node ~/Downloads/vantage-profile-cleanup.mjs';
  const cleanupPreviewCmd = `${cleanupBaseCmd} --preview`;
  const cleanupCacheCmd = `${cleanupBaseCmd} --cache-only`;
  const cleanupBloatCmd = `${cleanupBaseCmd} --strip-bloat`;

  const resolvedVideoUrl = liveConfig.videoId
    ? `https://www.youtube.com/watch?v=${liveConfig.videoId}`
    : (liveConfig.streamUrl || '').trim();

  const fmtBytesCompact = (bytes: number) => {
    const b = Number(bytes) || 0;
    if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  };

  const runFolderScan = async (files: File[], stateTxt: string) => {
    if (!files || files.length === 0) return;
    setIsScanningFolder(true);
    setStatusMsg(null);
    try {
      const report = await parseBrowserProfileFiles(files, stateTxt || undefined);
      setScanReport(report);
      if (report.totals.foldersScanned === 0) {
        setStatusMsg({
          type: 'err',
          text: 'No Chrome Default / Profile N or portable profile_N folders found inside that selection. Pick your Chrome User Data or vantage-profile-manager folder.'
        });
      } else {
        setStatusMsg({
          type: 'ok',
          text: `Scanned ${report.totals.foldersScanned} folder(s): detected ${report.totals.totalAccountsDetected} account(s), ${report.totals.alreadyExistsCount} already imported (skipped), and ${report.totals.missingSubAccountsCount} missing account slot(s) ready to separate.`
        });
      }
    } catch (err: any) {
      setStatusMsg({ type: 'err', text: err?.message || 'Could not parse selected folder.' });
    } finally {
      setIsScanningFolder(false);
    }
  };

  const handleFolderSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const picked = Array.from(fileList);
    setLastScannedFiles(picked);
    await runFolderScan(picked, managerStateText);
    e.target.value = '';
  };

  const handleStateFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      setManagerStateText(txt);
      setManagerStateLabel(file.name);
      if (lastScannedFiles && lastScannedFiles.length > 0) {
        await runFolderScan(lastScannedFiles, txt);
      } else {
        setStatusMsg({
          type: 'ok',
          text: `Loaded ${file.name}. Now click Scan Chrome / Profiles Folder to compare against your existing slots.`
        });
      }
    } catch {
      setStatusMsg({ type: 'err', text: 'Could not read manager-state.json file.' });
    } finally {
      e.target.value = '';
    }
  };

  const handleExportSlotPlan = () => {
    if (!scanReport) return;
    const blob = new Blob([JSON.stringify(scanReport, null, 2)], { type: 'application/json;charset=utf-8' });
    triggerBlobDownload(blob, 'vantage-separated-subaccounts-plan.json');
  };

  const triggerBlobDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Delay revocation so larger files like server.mjs never get truncated mid-download
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  };

  const handleDownloadProfileManager = async () => {
    setIsDownloadingPM(true);
    setStatusMsg(null);
    try {
      const payload = usableProxies.slice(0, 50).map(p => ({
        host: p.host,
        port: p.port,
        type: p.type || 'HTTP',
        username: p.username || '',
        password: p.password || ''
      }));

      const res = await fetch('/api/extension/download-profile-manager', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          proxies: payload,
          profileCount: Math.max(1, Math.min(50, profileCount || 10)),
          videoUrl: resolvedVideoUrl
        })
      });

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || contentType.includes('text/html')) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Could not generate Portable Profile Manager zip.');
      }

      const blob = await res.blob();
      triggerBlobDownload(blob, 'vantage-profile-manager.zip');
      setStatusMsg({
        type: 'ok',
        text: 'Downloaded the updated vantage-profile-manager.zip (full folder with mixed-file proxy import, auto-detect HTTP/HTTPS/SOCKS4/SOCKS5, type counts, rotate/filter selector, YouTube check, Mobile/Desktop view, and safe cache clearing).'
      });
    } catch (err: any) {
      setStatusMsg({ type: 'err', text: err.message || 'Download failed.' });
    } finally {
      setIsDownloadingPM(false);
    }
  };

  const handleDownloadServerOnly = () => {
    setStatusMsg(null);
    const scriptContent = buildProfileManagerServerScript();
    if (!scriptContent.includes('server.listen') || !scriptContent.trim().endsWith('}')) {
      setStatusMsg({
        type: 'err',
        text: 'Generated server.mjs looks incomplete. Please use Download Full Folder (.zip) instead.'
      });
      return;
    }
    const blob = new Blob([scriptContent], { type: 'text/javascript;charset=utf-8' });
    triggerBlobDownload(blob, 'server.mjs');
    setStatusMsg({
      type: 'ok',
      text: 'Downloaded the upgraded server.mjs (' + Math.round(scriptContent.length / 1024) + ' KB). Replace ONLY server.mjs inside ~/Downloads/vantage-profile-manager, then run: node ./server.mjs (it now stops any old server automatically!).'
    });
  };

  const handleDownloadProxiesJsonOnly = () => {
    setStatusMsg(null);
    const formatted = usableProxies.map(p => ({
      scheme: (['http', 'https', 'socks4', 'socks5'].includes(String(p.type || '').toLowerCase())
        ? String(p.type).toLowerCase()
        : 'http'),
      host: String(p.host || '').trim(),
      port: Number(p.port) || 80,
      username: String(p.username || '').trim(),
      password: String(p.password || '')
    }));
    const payload = {
      defaultVideoUrl: resolvedVideoUrl,
      profileCount: Math.max(1, Math.min(500, profileCount || formatted.length || 10)),
      proxies: formatted
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    triggerBlobDownload(blob, 'proxies.json');
    setStatusMsg({
      type: 'ok',
      text: `Downloaded proxies.json (${formatted.length} proxies). Drop it into ~/Downloads/vantage-profile-manager to sync your web Proxy Manager list without touching your profiles.`
    });
  };

  const handleDownloadLauncherScript = () => {
    setStatusMsg(null);
    const targetUrl = resolvedVideoUrl || 'https://www.youtube.com';
    const scriptContent = buildDesktopProxyLauncherScript(
      targetUrl,
      liveConfig.title || 'Live Stream',
      usableProxies,
      Math.max(1, Math.min(50, profileCount || 10))
    );
    const blob = new Blob([scriptContent], { type: 'text/javascript;charset=utf-8' });
    triggerBlobDownload(blob, 'vantage-live-proxy-launcher.mjs');
    setStatusMsg({
      type: 'ok',
      text: 'Downloaded vantage-live-proxy-launcher.mjs. Copy either terminal command below to run it.'
    });
  };

  const handleDownloadProxyPack = async () => {
    if (usableProxies.length === 0) {
      setStatusMsg({
        type: 'err',
        text: 'Add at least one online proxy in Proxy Manager first before downloading the proxy extensions pack.'
      });
      return;
    }
    setIsDownloadingPack(true);
    setStatusMsg(null);
    try {
      const payload = usableProxies.slice(0, 50).map(p => ({
        host: p.host,
        port: p.port,
        type: p.type || 'HTTP',
        username: p.username || '',
        password: p.password || ''
      }));
      const res = await fetch('/api/extension/download-proxy-pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proxies: payload })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Could not generate proxy extensions pack.');
      }
      const blob = await res.blob();
      triggerBlobDownload(blob, 'vantage-proxy-extensions-pack.zip');
      setStatusMsg({
        type: 'ok',
        text: `Downloaded ${payload.length} pre-configured proxy extension folder(s). Load unpacked only in existing Chrome profiles.`
      });
    } catch (err: any) {
      setStatusMsg({ type: 'err', text: err.message || 'Download failed.' });
    } finally {
      setIsDownloadingPack(false);
    }
  };

  const handleDownloadCleanupScript = () => {
    setStatusMsg(null);
    const scriptContent = buildProfileCleanupScript();
    const blob = new Blob([scriptContent], { type: 'text/javascript;charset=utf-8' });
    triggerBlobDownload(blob, 'vantage-profile-cleanup.mjs');
    setStatusMsg({
      type: 'ok',
      text: 'Downloaded vantage-profile-cleanup.mjs. It strips browser cache and extension bloat while keeping Cookies, Local Storage, Session Storage, Login Data, and IndexedDB untouched across YouTube and all other sites.'
    });
  };

  const handleCopy = async (mode: 'proxy' | 'existing' | 'cleanupPreview' | 'cleanupCache' | 'cleanupBloat') => {
    const cmdMap = {
      proxy: proxyLauncherCmd,
      existing: existingProfilesCmd,
      cleanupPreview: cleanupPreviewCmd,
      cleanupCache: cleanupCacheCmd,
      cleanupBloat: cleanupBloatCmd
    };
    try {
      await navigator.clipboard.writeText(cmdMap[mode]);
      setCopiedCmd(mode);
      setTimeout(() => setCopiedCmd(prev => (prev === mode ? null : prev)), 2500);
    } catch {}
  };

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Status Banner */}
      {statusMsg && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-medium flex items-center space-x-2 border ${
            statusMsg.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {statusMsg.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* Hero Card: All-in-One Portable Profile Manager */}
      <div className="bg-[#0b172a] border border-slate-800 rounded-2xl p-6 text-white shadow-sm space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5">
          <div className="flex items-start space-x-4 max-w-3xl">
            <div className="w-12 h-12 rounded-2xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0">
              <FolderArchive className="w-6 h-6 text-cyan-400" />
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold tracking-tight text-white">
                  Portable Profile Manager (.zip)
                </h2>
                <span className="text-[10px] font-extrabold uppercase tracking-wide px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                  Recommended · All-in-One
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  {usableProxies.length} Proxies Included
                </span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Everything lives inside <strong>one single folder</strong> (<span className="font-mono text-cyan-200">./profiles</span>, <span className="font-mono text-cyan-200">./proxies.json</span>, <span className="font-mono text-cyan-200">./launchers</span>, and optional <span className="font-mono text-cyan-200">./chrome</span>). Unzip it once and run <span className="font-mono text-cyan-200">node ./server.mjs</span> or <span className="font-mono text-cyan-200">Start-Profile-Manager</span> to open your local dashboard.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <div className="bg-slate-900/80 border border-slate-800 rounded-xl px-3 py-2 text-[11px] text-slate-300">
                  <strong className="text-white block">Mixed Proxies &amp; Export</strong>
                  One .txt/.csv import, auto-detect HTTP/SOCKS4/SOCKS5, active health check &amp; clean exports.
                </div>
                <div className="bg-slate-900/80 border border-slate-800 rounded-xl px-3 py-2 text-[11px] text-slate-300">
                  <strong className="text-white block">Phone Farm Grid &amp; Stagger Launch</strong>
                  Paste a link, pick 2–100 profiles, stagger opens every 2–3s &amp; fit up to 100 resizable Android screens in one grid.
                </div>
                <div className="bg-slate-900/80 border border-slate-800 rounded-xl px-3 py-2 text-[11px] text-slate-300">
                  <strong className="text-white block">GitHub Cloud Sync &amp; Multi-PC Pull</strong>
                  First-run Pull/Push screen lets another PC download all profiles, cookies &amp; proxies with a live progress bar (cache skipped).
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 lg:min-w-[230px] shrink-0">
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Initial Profile Count
              <input
                type="number"
                min={1}
                max={50}
                value={profileCount}
                onChange={(e) => setProfileCount(Math.max(1, Math.min(50, Number(e.target.value) || 10)))}
                className="mt-1 w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-cyan-400"
              />
            </label>
            <button
              type="button"
              onClick={handleDownloadProfileManager}
              disabled={isDownloadingPM}
              className="w-full bg-cyan-500 hover:bg-cyan-400 disabled:bg-slate-700 disabled:text-slate-400 text-[#0b172a] font-extrabold text-xs px-4 py-3 rounded-xl flex items-center justify-center space-x-2 transition-colors shadow-sm"
            >
              {isDownloadingPM ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Packaging Folder...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Download Full Folder (.zip)</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleDownloadServerOnly}
              className="w-full bg-slate-800 hover:bg-slate-700 border border-slate-600 text-cyan-200 font-bold text-[11px] px-3 py-2 rounded-xl flex items-center justify-center space-x-1.5 transition-colors"
              title="Replace only server.mjs inside your existing folder — keeps all signed-in profiles, proxies, and state intact"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Update server.mjs Only (Safe)</span>
            </button>
            {usableProxies.length > 0 && (
              <button
                type="button"
                onClick={handleDownloadProxiesJsonOnly}
                className="w-full bg-slate-800 hover:bg-slate-700 border border-emerald-500/40 text-emerald-200 font-bold text-[11px] px-3 py-2 rounded-xl flex items-center justify-center space-x-1.5 transition-colors"
                title="Download proxies.json to drop into your existing Portable Profile Manager folder"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Sync proxies.json ({usableProxies.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigateTab('proxies')}
              className="w-full text-[11px] font-semibold text-slate-300 hover:text-cyan-300 flex items-center justify-center space-x-1 py-1 transition-colors"
            >
              <Globe className="w-3 h-3" />
              <span>Manage proxies ({usableProxies.length} ready)</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        </div>

          <div className="bg-slate-900/90 border border-cyan-500/25 rounded-xl px-4 py-3 flex items-start space-x-2.5 text-[11px] text-slate-300">
          <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
          <span>
            <strong className="text-white">Zero-Duplicate Sub-Account Separation:</strong> The upgraded Portable Profile Manager automatically compares System Chrome &amp; existing <span className="font-mono text-cyan-200">./profiles/</span> folders against already-imported accounts, skips duplicates, and splits only missing nested sub-accounts into separate profile slots.
          </span>
        </div>
      </div>

      {/* GitHub Cloud Sync & Config Backup */}
      <GithubSyncPanel
        compact
        playerCount={playerCount}
        proxyCount={usableProxies.length}
      />

      {/* Auto-Detection Sub-Account & Duplicate Parser */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start space-x-3.5 max-w-2xl">
            <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center shrink-0">
              <Split className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-extrabold text-slate-900">
                  Sub-Account &amp; Duplicate Auto-Detection Parser
                </h3>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                  Dry-Run USB &amp; Folder Scanner
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Pick any folder on your <strong>PC or USB Flash Drive</strong> (<span className="font-mono text-slate-700">User Data</span> or <span className="font-mono text-slate-700">vantage-profile-manager</span>) to safely preview nested sub-accounts and skip duplicates here. To actually copy <strong>Login-Only essentials</strong> from your USB flash drive into <span className="font-mono text-slate-700">./profiles/</span>, click <strong>Import Chrome / USB</strong> inside the local Portable Profile Manager above.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={stateFileInputRef}
              type="file"
              accept=".json"
              onChange={handleStateFileSelected}
              className="hidden"
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              onChange={handleFolderSelected}
              className="hidden"
              {...({ webkitdirectory: 'true', directory: 'true' } as any)}
            />
            <button
              type="button"
              onClick={() => stateFileInputRef.current?.click()}
              className="bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 font-bold text-xs px-3 py-2.5 rounded-xl flex items-center space-x-1.5 transition-colors"
              title="Optional: load manager-state.json from another folder to compare against existing imported slots"
            >
              <FileJson className="w-3.5 h-3.5 text-slate-600" />
              <span>{managerStateLabel ? `State: ${managerStateLabel}` : 'Load manager-state.json'}</span>
            </button>
            <button
              type="button"
              disabled={isScanningFolder}
              onClick={() => folderInputRef.current?.click()}
              className="bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-extrabold text-xs px-4 py-2.5 rounded-xl flex items-center space-x-1.5 transition-colors shadow-xs"
            >
              {isScanningFolder ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Scanning...</span>
                </>
              ) : (
                <>
                  <FolderSearch className="w-3.5 h-3.5" />
                  <span>Scan PC / USB Folder</span>
                </>
              )}
            </button>
          </div>
        </div>

        {scanReport && (
          <div className="space-y-4 pt-2 border-t border-slate-100">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Folders Scanned</div>
                <div className="text-lg font-extrabold text-slate-900 tabular-nums mt-0.5">{scanReport.totals.foldersScanned}</div>
              </div>
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl px-3 py-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Already Imported</div>
                <div className="text-lg font-extrabold text-emerald-800 tabular-nums mt-0.5">{scanReport.totals.alreadyExistsCount}</div>
              </div>
              <div className="bg-amber-50/70 border border-amber-200 rounded-xl px-3 py-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-700">Partial Missing</div>
                <div className="text-lg font-extrabold text-amber-800 tabular-nums mt-0.5">{scanReport.totals.partialMissingCount}</div>
              </div>
              <div className="bg-blue-50/70 border border-blue-200 rounded-xl px-3 py-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-blue-700">New Profiles</div>
                <div className="text-lg font-extrabold text-blue-800 tabular-nums mt-0.5">{scanReport.totals.newProfilesCount}</div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2.5 text-white">
                <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">Missing Slots to Add</div>
                <div className="text-lg font-extrabold text-cyan-300 tabular-nums mt-0.5">{scanReport.totals.missingSubAccountsCount}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setShowMissingOnly(prev => !prev)}
                  className={`text-xs font-bold px-3 py-1.5 rounded-lg border flex items-center space-x-1.5 transition-colors ${
                    showMissingOnly
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Filter className="w-3.5 h-3.5" />
                  <span>{showMissingOnly ? 'Showing Missing / New Only' : 'Filter: Missing / New Only'}</span>
                </button>
                <span className="text-[11px] text-slate-500">
                  Existing accounts are auto-skipped so duplicates are never created.
                </span>
              </div>
              {scanReport.proposedSlots.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportSlotPlan}
                  className="text-xs font-bold px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white flex items-center space-x-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Split Plan (.json)</span>
                </button>
              )}
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3.5">Profile Folder</th>
                    <th className="py-2.5 px-3.5">Detected Accounts &amp; Sub-Accounts</th>
                    <th className="py-2.5 px-3.5">Status &amp; Duplicate Check</th>
                    <th className="py-2.5 px-3.5">Separated Slot Plan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {scanReport.profiles
                    .filter(p => !showMissingOnly || p.importStatus !== 'all_imported')
                    .map((p) => {
                      const folderPlans = scanReport.proposedSlots.filter(s => s.sourceDirName === p.dirName);
                      const statusBadge =
                        p.importStatus === 'all_imported'
                          ? { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'Already Imported · Skip' }
                          : p.importStatus === 'partial_missing'
                          ? { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: `Partial · ${p.missingAccounts.length} Missing` }
                          : { cls: 'bg-blue-50 text-blue-700 border-blue-200', label: `New · ${Math.max(1, p.missingAccounts.length)} Slot(s)` };
                      const statusInfo =
                        p.importStatus === 'all_imported'
                          ? `All ${p.accounts.length || 1} account(s) already exist — safe to skip`
                          : p.importStatus === 'partial_missing'
                          ? `${p.existingAccounts.length} already imported, ${p.missingAccounts.length} nested sub-account(s) missing`
                          : p.accounts.length > 1
                          ? `${p.accounts.length} nested accounts ready to split`
                          : p.accounts.length === 1
                          ? 'New account not yet in ./profiles/'
                          : p.hasCookies
                          ? 'Cookie session present (email pending sign-in)'
                          : 'Empty / uninitialized folder';

                      return (
                        <tr key={p.id} className="hover:bg-slate-50/70 align-top">
                          <td className="py-3 px-3.5 min-w-[170px]">
                            <div className="font-bold text-slate-900">{p.displayName}</div>
                            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                              {p.dirName} · {p.fileCount} files · {fmtBytesCompact(p.estimatedBytes)}
                            </div>
                          </td>
                          <td className="py-3 px-3.5 min-w-[240px]">
                            {p.accountDetails.length === 0 ? (
                              <span className="text-[11px] text-slate-400">No Google account email inside Preferences</span>
                            ) : (
                              <div className="space-y-1">
                                {p.accountDetails.map((acct) => (
                                  <div key={acct.email} className="flex items-center justify-between gap-2 text-[11px]">
                                    <span className="font-mono text-slate-800 break-all">{acct.email}</span>
                                    {acct.isMissing ? (
                                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold text-[10px]">
                                        MISSING
                                      </span>
                                    ) : (
                                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                        Slot #{acct.existingSlots.join(', #')}
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3.5 min-w-[210px]">
                            <span className={`inline-block text-[10px] font-extrabold px-2 py-0.5 rounded border ${statusBadge.cls}`}>
                              {statusBadge.label}
                            </span>
                            <div className="text-[11px] text-slate-600 mt-1">{statusInfo}</div>
                          </td>
                          <td className="py-3 px-3.5 min-w-[200px]">
                            {folderPlans.length > 0 ? (
                              <div className="space-y-1">
                                {folderPlans.map((plan) => (
                                  <div key={plan.slot} className="text-[11px] font-mono text-slate-700 flex items-center gap-1.5">
                                    <span className="px-1.5 py-0.5 rounded bg-slate-900 text-cyan-300 font-bold text-[10px]">
                                      Slot #{plan.slot}
                                    </span>
                                    <span className="truncate max-w-[165px]" title={plan.email}>{plan.email}</span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400">
                                {p.importStatus === 'all_imported' ? 'No import needed (0 duplicates)' : '1 slot if copied'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Section Header for Optional Separate Downloads */}
      <div className="pt-1">
        <h3 className="text-sm font-extrabold text-slate-900">Optional Separate Downloads</h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Only download these if you prefer terminal scripts or want to attach extensions to your regular Chrome profiles instead of using the all-in-one Portable Profile Manager above.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Card 0: Profile Bloat & Cache Cleanup Utility */}
        <div className="bg-white border border-amber-200 rounded-2xl p-5 shadow-xs flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2">
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
              100% Login-Safe · All Sites
            </span>
          </div>
          <div>
            <h4 className="text-sm font-extrabold text-slate-900">Profile Bloat Cleanup Utility (.mjs)</h4>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Automatically strips heavy browser caches, extension bloat, and junk files from imported Chrome profiles. <strong>Never clears logins or signs you out</strong> of YouTube or any other website — always preserves Cookies, Local Storage, Session Storage, Login Data, and IndexedDB (or use the built-in <strong>Clean Bloat &amp; Caches</strong> panel inside the Portable Profile Manager).
            </p>
          </div>
          <div className="space-y-1.5 text-[10px] font-mono">
            <div className="bg-slate-950 text-slate-200 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
              <span className="truncate" title={cleanupPreviewCmd}>{cleanupPreviewCmd}</span>
              <button
                type="button"
                onClick={() => handleCopy('cleanupPreview')}
                className="font-sans text-[10px] font-bold text-slate-200 hover:text-white shrink-0 flex items-center space-x-1"
              >
                {copiedCmd === 'cleanupPreview' ? <CheckCircle2 className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedCmd === 'cleanupPreview' ? 'Copied' : 'Preview'}</span>
              </button>
            </div>
            <div className="bg-slate-950 text-cyan-200 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
              <span className="truncate" title={cleanupCacheCmd}>{cleanupCacheCmd}</span>
              <button
                type="button"
                onClick={() => handleCopy('cleanupCache')}
                className="font-sans text-[10px] font-bold text-slate-200 hover:text-white shrink-0 flex items-center space-x-1"
              >
                {copiedCmd === 'cleanupCache' ? <CheckCircle2 className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedCmd === 'cleanupCache' ? 'Copied' : 'Cache Only'}</span>
              </button>
            </div>
            <div className="bg-slate-950 text-amber-200 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
              <span className="truncate" title={cleanupBloatCmd}>{cleanupBloatCmd}</span>
              <button
                type="button"
                onClick={() => handleCopy('cleanupBloat')}
                className="font-sans text-[10px] font-bold text-slate-200 hover:text-white shrink-0 flex items-center space-x-1"
              >
                {copiedCmd === 'cleanupBloat' ? <CheckCircle2 className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedCmd === 'cleanupBloat' ? 'Copied' : 'Strip Bloat'}</span>
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDownloadCleanupScript}
            className="mt-auto w-full bg-amber-500 hover:bg-amber-600 text-slate-950 font-extrabold text-xs px-4 py-2.5 rounded-xl flex items-center justify-center space-x-1.5 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Cleanup Utility (.mjs)</span>
          </button>
        </div>

        {/* Card 1: Terminal Launcher Script */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2">
            <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <Terminal className="w-4 h-4" />
            </div>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-600">
              Terminal Script
            </span>
          </div>
          <div>
            <h4 className="text-sm font-extrabold text-slate-900">Desktop Proxy Launcher (.mjs)</h4>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Single-file Node.js script that opens Chrome windows from your terminal (with isolated proxy windows or your existing Chrome profiles).
            </p>
          </div>
          <div className="space-y-2 text-[10px] font-mono">
            <div className="bg-slate-950 text-cyan-200 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
              <span className="truncate" title={proxyLauncherCmd}>{proxyLauncherCmd}</span>
              <button
                type="button"
                onClick={() => handleCopy('proxy')}
                className="font-sans text-[10px] font-bold text-slate-200 hover:text-white shrink-0 flex items-center space-x-1"
              >
                {copiedCmd === 'proxy' ? <CheckCircle2 className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedCmd === 'proxy' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <div className="bg-slate-950 text-emerald-200 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
              <span className="truncate" title={existingProfilesCmd}>{existingProfilesCmd}</span>
              <button
                type="button"
                onClick={() => handleCopy('existing')}
                className="font-sans text-[10px] font-bold text-slate-200 hover:text-white shrink-0 flex items-center space-x-1"
              >
                {copiedCmd === 'existing' ? <CheckCircle2 className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedCmd === 'existing' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDownloadLauncherScript}
            className="mt-auto w-full bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs px-4 py-2.5 rounded-xl flex items-center justify-center space-x-1.5 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download .mjs Script</span>
          </button>
        </div>

        {/* Card 2: Pre-Configured Proxy Extensions Pack */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
              Existing Profiles Only
            </span>
          </div>
          <div>
            <h4 className="text-sm font-extrabold text-slate-900">Proxy Extensions Pack (.zip)</h4>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Creates one ready-to-load Chrome extension folder per proxy (auto-auth enabled, no typing). <strong>Skip this</strong> if you use the Portable Profile Manager above.
            </p>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-[11px] text-slate-600">
            Ready to bundle: <strong className="text-slate-900">{Math.min(usableProxies.length, 50)} proxy folder(s)</strong>
          </div>
          <button
            type="button"
            onClick={handleDownloadProxyPack}
            disabled={isDownloadingPack || usableProxies.length === 0}
            className="mt-auto w-full bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-xs px-4 py-2.5 rounded-xl flex items-center justify-center space-x-1.5 transition-colors"
          >
            {isDownloadingPack ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Generating...</span>
              </>
            ) : (
              <>
                <Download className="w-3.5 h-3.5" />
                <span>Download Pack ({Math.min(usableProxies.length, 50)})</span>
              </>
            )}
          </button>
        </div>

        {/* Card 3: Chrome Tab Controller Extension */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2">
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Puzzle className="w-4 h-4" />
            </div>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
              v1.2.0
            </span>
          </div>
          <div>
            <h4 className="text-sm font-extrabold text-slate-900">Tab Controller Extension (.zip)</h4>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Lets this web dashboard open and coordinate YouTube tabs inside your regular Chrome browser when using Chrome Tabs mode.
            </p>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-[11px] text-slate-600 flex items-center space-x-2">
            <MonitorPlay className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span>Install once via <span className="font-mono text-slate-800">chrome://extensions</span></span>
          </div>
          <a
            href="/api/extension/download"
            download="vantage-play-extension.zip"
            className="mt-auto w-full bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs px-4 py-2.5 rounded-xl flex items-center justify-center space-x-1.5 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Extension (.zip)</span>
          </a>
        </div>
      </div>
    </div>
  );
};
