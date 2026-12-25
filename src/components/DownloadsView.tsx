import React, { useState } from 'react';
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
  Info
} from 'lucide-react';
import { LiveStreamConfig, ProxyItem } from '../types';
import { buildDesktopProxyLauncherScript } from '../utils/desktopProxyLauncher';
import { buildProfileManagerServerScript } from '../../api/profileManagerTemplate';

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
  const [copiedCmd, setCopiedCmd] = useState<'proxy' | 'existing' | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const usableProxies = proxies.filter(p => p.host && p.port && p.status !== 'offline');
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent);
  const proxyLauncherCmd = isWindows
    ? 'node %USERPROFILE%\\Downloads\\vantage-live-proxy-launcher.mjs'
    : 'node ~/Downloads/vantage-live-proxy-launcher.mjs';
  const existingProfilesCmd = `${proxyLauncherCmd} --existing`;

  const resolvedVideoUrl = liveConfig.videoId
    ? `https://www.youtube.com/watch?v=${liveConfig.videoId}`
    : (liveConfig.streamUrl || '').trim();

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

  const handleCopy = async (mode: 'proxy' | 'existing') => {
    try {
      await navigator.clipboard.writeText(mode === 'existing' ? existingProfilesCmd : proxyLauncherCmd);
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
                  <strong className="text-white block">Groups, Grid &amp; Timer</strong>
                  Custom names, tags, search filters, auto window tiling, batch wave launch &amp; auto-close timer.
                </div>
                <div className="bg-slate-900/80 border border-slate-800 rounded-xl px-3 py-2 text-[11px] text-slate-300">
                  <strong className="text-white block">Notes, Links &amp; Safety</strong>
                  Saved links, manual copy snippets, disk size scan, cache-only clean &amp; mobile/desktop views.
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
            <strong className="text-white">Already signed in before?</strong> You don&apos;t have to log in again on this computer — when you open the new Portable Profile Manager, click <strong className="text-cyan-300">Copy Existing Profiles Here</strong> in the top banner and it safely copies your saved profiles (from <span className="font-mono text-cyan-200">~/.vantage-live-profiles</span>) right into <span className="font-mono text-cyan-200">./profiles</span>.
          </span>
        </div>
      </div>

      {/* Section Header for Optional Separate Downloads */}
      <div className="pt-1">
        <h3 className="text-sm font-extrabold text-slate-900">Optional Separate Downloads</h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Only download these if you prefer terminal scripts or want to attach extensions to your regular Chrome profiles instead of using the all-in-one Portable Profile Manager above.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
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
