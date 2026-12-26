export interface ProfileManagerProxy {
  scheme: 'http' | 'https' | 'socks4' | 'socks5';
  host: string;
  port: number;
  username: string;
  password: string;
  autoDetect?: boolean;
}

export function buildProfileManagerServerScript(): string {
  return `#!/usr/bin/env node
/**
 * Vantage Play — Portable Desktop Profile Manager
 * Runs strictly on http://127.0.0.1:4789
 * Everything lives inside this ONE folder:
 *   ./profiles/            (isolated Chrome profile folders — NEVER touched by proxy tools)
 *   ./proxies.json         (your imported proxies — zero extensions needed)
 *   ./manager-state.json   (profile count, video link, assignments)
 *   ./launchers/           (optional per-profile shortcut launchers)
 *   ./chrome/              (optional portable Chrome/Chromium binary)
 *
 * Safe update: replacing ONLY server.mjs keeps all signed-in profiles, proxies, and state intact.
 */

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.VANTAGE_PM_PORT || 4789);

// All data lives right inside this folder so you can back it up or copy it as one unit
const PROFILE_ROOT = path.join(__dirname, 'profiles');
const STATE_FILE = path.join(__dirname, 'manager-state.json');
const LAUNCHERS_DIR = path.join(__dirname, 'launchers');
const PROXIES_FILE = path.join(__dirname, 'proxies.json');
const PORTABLE_CHROME_DIR = path.join(__dirname, 'chrome');
const PID_FILE = path.join(__dirname, 'manager.pid');
const IMPORT_JOB_FILE = path.join(__dirname, 'import-chrome-progress.json');
const LEGACY_ROOT = path.join(os.homedir(), '.vantage-live-profiles');

fs.mkdirSync(PROFILE_ROOT, { recursive: true });
fs.mkdirSync(LAUNCHERS_DIR, { recursive: true });

// Load backend-only environment variables from ./.env (never exposed to browser)
const ENV_FILE = path.join(__dirname, '.env');
const SYNC_CONFIG_FILE = path.join(__dirname, 'sync-config.json');

function loadLocalEnvFile() {
  try {
    if (!fs.existsSync(ENV_FILE)) return;
    const raw = fs.readFileSync(ENV_FILE, 'utf8');
    for (const line of raw.split(/\\r?\\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {}
}

function getGithubBackendConfig() {
  loadLocalEnvFile();
  let fileCfg = {};
  try {
    if (fs.existsSync(SYNC_CONFIG_FILE)) {
      fileCfg = JSON.parse(fs.readFileSync(SYNC_CONFIG_FILE, 'utf8')) || {};
    }
  } catch {}
  const st = loadState();

  const envToken = String(process.env.GITHUB_TOKEN || '').trim();
  const envRepo = String(process.env.GITHUB_REPO || '').trim();
  const envBranch = String(process.env.GITHUB_BRANCH || '').trim();

  const fileToken = String(fileCfg.githubToken || fileCfg.token || '').trim();
  const fileRepo = String(fileCfg.githubRepo || fileCfg.repo || '').trim();
  const fileBranch = String(fileCfg.githubBranch || fileCfg.branch || '').trim();

  const token = envToken || fileToken || String(st.githubToken || '').trim();
  const repo = envRepo || fileRepo || String(st.githubRepo || '').trim();
  const branch = envBranch || fileBranch || String(st.githubBranch || 'main').trim() || 'main';

  let source = 'none';
  if (envToken && envRepo) source = '.env';
  else if (fileToken && fileRepo) source = 'sync-config.json';
  else if (st.githubToken && st.githubRepo) source = 'manager-state.json';

  return { token, repo, branch, configured: Boolean(token && repo), source };
}

loadLocalEnvFile();

// In-memory cache of IP/location + YouTube checks keyed by "scheme://user@host:port" or "direct"
const proxyCheckCache = new Map();
let hostPublicIp = null; // { ip, country, countryCode, city, isp, checkedAt }
let hostIpFetching = null;

async function getHostPublicIp() {
  if (hostPublicIp && Date.now() - (hostPublicIp.checkedAt || 0) < 300000) return hostPublicIp;
  if (hostIpFetching) return hostIpFetching;
  hostIpFetching = (async () => {
    try {
      const res = await checkProxyIpOnly(null, 6000);
      if (res && res.ok && res.ip) {
        hostPublicIp = {
          ip: res.ip,
          country: res.country || '',
          countryCode: res.countryCode || '',
          city: res.city || '',
          isp: res.isp || '',
          checkedAt: Date.now()
        };
      }
    } catch {}
    hostIpFetching = null;
    return hostPublicIp;
  })();
  return hostIpFetching;
}

function proxyKey(proxy) {
  if (!proxy) return 'direct';
  if (proxy.autoDetect) {
    return 'auto://' + (proxy.username || '') + '@' + proxy.host + ':' + proxy.port;
  }
  return String(proxy.scheme || 'http').toLowerCase() + '://' + (proxy.username || '') + '@' + proxy.host + ':' + proxy.port;
}

function loadProxiesFile() {
  try {
    const raw = fs.readFileSync(PROXIES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      defaultVideoUrl: String(parsed.defaultVideoUrl || ''),
      profileCount: Number(parsed.profileCount) || 0,
      proxies: Array.isArray(parsed.proxies) ? parsed.proxies : []
    };
  } catch {
    return { defaultVideoUrl: '', profileCount: 0, proxies: [] };
  }
}

function loadProxies() {
  return loadProxiesFile().proxies;
}

function saveProxies(proxies, extra) {
  const existing = loadProxiesFile();
  const payload = {
    defaultVideoUrl: extra && typeof extra.defaultVideoUrl === 'string' ? extra.defaultVideoUrl : existing.defaultVideoUrl,
    profileCount: extra && Number.isFinite(extra.profileCount) ? extra.profileCount : existing.profileCount,
    proxies
  };
  fs.writeFileSync(PROXIES_FILE, JSON.stringify(payload, null, 2), 'utf8');
}

const VALID_FILTER_MODES = ['all_rotate', 'socks5', 'socks4', 'socks_all', 'http', 'https', 'http_all'];
const VALID_TILE_LAYOUTS = ['auto', 'mobile_row', 'phone_farm_auto', '2x2', '3x3', '4x4', '5x2', '6x2', '8x2', '10x1', '10x2', '10x3', '10x4', '10x5', '12x4', '15x4', '20x5', '25x4', '10x10', 'off'];
const VALID_SEARCH_ENGINES = ['google', 'youtube', 'bing', 'duckduckgo'];
const GROUP_COLOR_PALETTE = ['#22d3ee', '#34d399', '#fbbf24', '#a78bfa', '#f472b6', '#60a5fa', '#fb923c', '#2dd4bf'];

// In-memory disk size cache, clean auto-close timer, and sequential launch queue
const diskSizeCache = new Map(); // idx -> { totalBytes, cacheBytes, checkedAt }
let autoCloseTimer = null;
let autoCloseEndsAt = 0;
let activeLaunchJob = null;
let launchCancelRequested = false;

function sanitizeList(arr, mapper, limit) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    const mapped = mapper(item);
    if (mapped) out.push(mapped);
    if (out.length >= (limit || 100)) break;
  }
  return out;
}

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const dvm = ['desktop', 'android', 'iphone'].includes(parsed.defaultViewMode) ? parsed.defaultViewMode : 'desktop';
    const pfm = VALID_FILTER_MODES.includes(parsed.proxyFilterMode) ? parsed.proxyFilterMode : 'all_rotate';
    const tl = VALID_TILE_LAYOUTS.includes(parsed.tileLayout) ? parsed.tileLayout : 'auto';
    const lvo = ['', 'android', 'iphone', 'desktop'].includes(parsed.launchViewOverride) ? parsed.launchViewOverride : '';
    const savedLinks = sanitizeList(parsed.savedLinks, (x) => {
      if (!x || typeof x.url !== 'string' || !x.url.trim()) return null;
      return { id: String(x.id || ('lnk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6))), label: String(x.label || '').trim().slice(0, 60) || 'Saved Link', url: x.url.trim().slice(0, 500) };
    }, 50);
    const snippets = sanitizeList(parsed.snippets, (x) => {
      if (!x || typeof x.text !== 'string' || !x.text.trim()) return null;
      return { id: String(x.id || ('snp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6))), label: String(x.label || '').trim().slice(0, 60) || 'Draft', text: x.text.trim().slice(0, 1000) };
    }, 100);
    const groupColors = parsed.groupColors && typeof parsed.groupColors === 'object' ? parsed.groupColors : {};
    return {
      profileCount: Math.max(1, Math.min(500, Number(parsed.profileCount) || 10)),
      videoUrl: String(parsed.videoUrl || ''),
      defaultViewMode: dvm,
      launchViewOverride: lvo,
      proxyFilterMode: pfm,
      rotateOnLaunch: Boolean(parsed.rotateOnLaunch),
      portableBasicStore: Boolean(parsed.portableBasicStore),
      tileLayout: tl,
      tileCompactApp: parsed.tileCompactApp !== undefined ? Boolean(parsed.tileCompactApp) : true,
      tileCustomW: Number.isFinite(Number(parsed.tileCustomW)) && Number(parsed.tileCustomW) > 0 ? Math.max(60, Math.min(1200, Math.round(Number(parsed.tileCustomW)))) : 0,
      tileCustomH: Number.isFinite(Number(parsed.tileCustomH)) && Number(parsed.tileCustomH) > 0 ? Math.max(80, Math.min(1400, Math.round(Number(parsed.tileCustomH)))) : 0,
      mobileScaleFactor: Number.isFinite(Number(parsed.mobileScaleFactor)) && Number(parsed.mobileScaleFactor) > 0 ? Math.max(0.2, Math.min(1.5, Number(parsed.mobileScaleFactor))) : 0,
      autoCleanCacheOnExit: Boolean(parsed.autoCleanCacheOnExit),
      searchEngine: VALID_SEARCH_ENGINES.includes(parsed.searchEngine) ? parsed.searchEngine : 'google',
      screenWidth: Math.max(800, Math.min(7680, Number(parsed.screenWidth) || 1920)),
      screenHeight: Math.max(600, Math.min(4320, Number(parsed.screenHeight) || 1080)),
      batchSize: Math.max(1, Math.min(25, Number(parsed.batchSize) || 5)),
      batchDelaySec: Math.max(0, Math.min(30, Number.isFinite(Number(parsed.batchDelaySec)) ? Number(parsed.batchDelaySec) : 2)),
      staggerDelaySec: Math.max(0, Math.min(30, Number.isFinite(Number(parsed.staggerDelaySec)) ? Number(parsed.staggerDelaySec) : 3)),
      savedLinks,
      snippets,
      groupColors,
      githubToken: typeof parsed.githubToken === 'string' ? parsed.githubToken.trim() : '',
      githubRepo: typeof parsed.githubRepo === 'string' ? parsed.githubRepo.trim() : '',
      githubBranch: typeof parsed.githubBranch === 'string' && parsed.githubBranch.trim() ? parsed.githubBranch.trim() : 'main',
      githubLastSync: parsed.githubLastSync && typeof parsed.githubLastSync === 'object' ? parsed.githubLastSync : null,
      profiles: typeof parsed.profiles === 'object' && parsed.profiles ? parsed.profiles : {}
    };
  } catch {
    const pf = loadProxiesFile();
    const pCount = Math.max(pf.profileCount || 0, pf.proxies.length || 0, 10);
    return {
      profileCount: Math.min(500, pCount),
      videoUrl: String(pf.defaultVideoUrl || ''),
      defaultViewMode: 'desktop',
      launchViewOverride: '',
      proxyFilterMode: 'all_rotate',
      rotateOnLaunch: false,
      portableBasicStore: false,
      tileLayout: 'auto',
      tileCompactApp: true,
      tileCustomW: 0,
      tileCustomH: 0,
      mobileScaleFactor: 0,
      autoCleanCacheOnExit: false,
      searchEngine: 'google',
      screenWidth: 1920,
      screenHeight: 1080,
      batchSize: 5,
      batchDelaySec: 2,
      staggerDelaySec: 3,
      savedLinks: [],
      snippets: [],
      groupColors: {},
      githubToken: '',
      githubRepo: '',
      githubBranch: 'main',
      githubLastSync: null,
      profiles: {}
    };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function normalizeSchemeName(raw) {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'socks5' || s === 'socks5h' || s === 's5') return 'socks5';
  if (s === 'socks4' || s === 'socks4a' || s === 's4') return 'socks4';
  if (s === 'https' || s === 'ssl') return 'https';
  if (s === 'http') return 'http';
  return '';
}

function detectSectionScheme(line) {
  const t = String(line || '').trim();
  if (!t) return '';
  // Match headers like "# SOCKS5", "[HTTP]", "--- HTTPS Proxies ---", "SOCKS4:"
  if (t.includes(':') && /\\d{1,5}/.test(t) && !/^[a-zA-Z0-9\\s\\[\\]#=-]+:$/.test(t)) return '';
  const m = t.match(/^[#\\s\\[\\(\\-=*_]*(socks5h?|socks4a?|https?)[\\s\\]\\)\\-=*_:]*(?:proxies?|list|servers?)?[\\s\\]\\)\\-=*_:]*$/i);
  if (m) return normalizeSchemeName(m[1]);
  return '';
}

function parseSingleProxyLine(line, defaultScheme, sectionScheme) {
  let clean = String(line || '').trim();
  if (!clean || clean.startsWith('#') || clean.startsWith('//')) return null;
  clean = clean.replace(/,+$/, '').trim();
  if (!clean) return null;

  let explicitScheme = '';
  // 1) URI scheme prefix: socks5://..., http://..., socks4a://..., socks5h://...
  const schemeMatch = clean.match(/^([a-zA-Z0-9]+):\\/\\/(.+)$/);
  if (schemeMatch) {
    explicitScheme = normalizeSchemeName(schemeMatch[1]);
    clean = schemeMatch[2].trim();
  } else {
    // 2) Space, tab, semicolon, or CSV inline protocol token: "socks5 1.2.3.4:1080" or "http,1.2.3.4,8080,user,pass" or "1.2.3.4:8080 http"
    const csvParts = clean.split(/[,;\\t]+/).map(x => x.trim()).filter(Boolean);
    if (csvParts.length >= 3 && normalizeSchemeName(csvParts[0])) {
      explicitScheme = normalizeSchemeName(csvParts[0]);
      const rest = csvParts.slice(1);
      if (rest.length === 1) clean = rest[0];
      else if (rest.length === 2) clean = rest[0] + ':' + rest[1];
      else if (rest.length >= 4) clean = rest[0] + ':' + rest[1] + ':' + rest[2] + ':' + rest.slice(3).join(':');
      else clean = rest.join(':');
    } else if (csvParts.length >= 2 && normalizeSchemeName(csvParts[csvParts.length - 1])) {
      explicitScheme = normalizeSchemeName(csvParts[csvParts.length - 1]);
      const rest = csvParts.slice(0, -1);
      clean = rest.length === 1 ? rest[0] : rest.join(':');
    } else if (csvParts.length >= 2 && /^\\d{1,3}(?:\\.\\d{1,3}){3}$/.test(csvParts[0]) && /^\\d{1,5}$/.test(csvParts[1])) {
      // Bare CSV: "1.2.3.4,8080" or "1.2.3.4,8080,user,pass"
      clean = csvParts.join(':');
    } else {
      const spLead = clean.match(/^(socks5h?|socks4a?|https?)\\s+(.+)$/i);
      const spTrail = clean.match(/^(.+?)\\s+(socks5h?|socks4a?|https?)$/i);
      if (spLead) {
        explicitScheme = normalizeSchemeName(spLead[1]);
        clean = spLead[2].trim();
      } else if (spTrail) {
        explicitScheme = normalizeSchemeName(spTrail[2]);
        clean = spTrail[1].trim();
      }
    }
  }

  let autoDetect = false;
  let scheme = explicitScheme;
  if (!scheme) {
    if (sectionScheme) {
      scheme = sectionScheme;
    } else if (defaultScheme === 'auto' || !['http', 'https', 'socks4', 'socks5'].includes(defaultScheme)) {
      scheme = 'socks5';
      autoDetect = true;
    } else {
      scheme = defaultScheme;
    }
  }

  // Strip trailing comments after whitespace if present
  clean = clean.split(/\\s+#/)[0].trim();

  let host = '';
  let port = 0;
  let username = '';
  let password = '';

  if (clean.includes('@')) {
    const atIdx = clean.lastIndexOf('@');
    const authPart = clean.slice(0, atIdx);
    const hostPart = clean.slice(atIdx + 1);
    const colonAuth = authPart.indexOf(':');
    if (colonAuth !== -1) {
      username = decodeURIComponent(authPart.slice(0, colonAuth));
      password = decodeURIComponent(authPart.slice(colonAuth + 1));
    } else {
      username = decodeURIComponent(authPart);
    }
    const colonHost = hostPart.lastIndexOf(':');
    if (colonHost === -1) return null;
    host = hostPart.slice(0, colonHost).replace(/^\\[|\\]$/g, '').trim();
    port = Number(hostPart.slice(colonHost + 1).replace(/\\/.*$/, ''));
  } else {
    const parts = clean.split(':');
    if (parts.length === 2) {
      host = parts[0].trim();
      port = Number(parts[1].replace(/\\/.*$/, ''));
    } else if (parts.length >= 4) {
      host = parts[0].trim();
      port = Number(parts[1]);
      username = parts[2];
      password = parts.slice(3).join(':');
    } else {
      return null;
    }
  }

  if (!host || !Number.isFinite(port) || port <= 0 || port > 65535) return null;
  if (!/^[a-zA-Z0-9.-]+$/.test(host) && !host.includes(':')) return null;
  return {
    scheme,
    host,
    port,
    username: username || '',
    password: password || '',
    autoDetect: Boolean(autoDetect)
  };
}

function parseProxiesText(rawText, defaultScheme) {
  const lines = String(rawText || '').split(/\\r?\\n/);
  const out = [];
  const seen = new Set();
  const counts = { http: 0, https: 0, socks4: 0, socks5: 0, auto: 0 };
  let skipped = 0;
  let sectionScheme = '';

  for (const line of lines) {
    const trimmed = String(line || '').trim();
    if (!trimmed) continue;
    const sec = detectSectionScheme(trimmed);
    if (sec) {
      sectionScheme = sec;
      continue;
    }
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    const parsed = parseSingleProxyLine(trimmed, defaultScheme, sectionScheme);
    if (!parsed) {
      skipped++;
      continue;
    }
    const k = parsed.autoDetect
      ? 'auto://' + (parsed.username || '') + '@' + parsed.host + ':' + parsed.port
      : proxyKey(parsed);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(parsed);
    if (parsed.autoDetect) counts.auto++;
    else counts[parsed.scheme] = (counts[parsed.scheme] || 0) + 1;
    if (out.length >= 1000) break;
  }
  return { proxies: out, skipped, counts };
}

function findBrowserExecutable() {
  const platform = process.platform;
  const portableCandidates =
    platform === 'win32'
      ? [
          path.join(PORTABLE_CHROME_DIR, 'chrome.exe'),
          path.join(PORTABLE_CHROME_DIR, 'Application', 'chrome.exe'),
          path.join(PORTABLE_CHROME_DIR, 'chrome-win64', 'chrome.exe')
        ]
      : platform === 'darwin'
      ? [
          path.join(PORTABLE_CHROME_DIR, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
          path.join(PORTABLE_CHROME_DIR, 'Chromium.app', 'Contents', 'MacOS', 'Chromium')
        ]
      : [
          path.join(PORTABLE_CHROME_DIR, 'chrome'),
          path.join(PORTABLE_CHROME_DIR, 'chrome-linux64', 'chrome'),
          path.join(PORTABLE_CHROME_DIR, 'chromium')
        ];

  for (const p of portableCandidates) {
    if (p && fs.existsSync(p)) return { bin: p, isPortable: true };
  }

  const systemCandidates =
    platform === 'win32'
      ? [
          path.join(process.env['PROGRAMFILES'] || 'C:\\\\Program Files', 'Google\\\\Chrome\\\\Application\\\\chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\\\Program Files (x86)', 'Google\\\\Chrome\\\\Application\\\\chrome.exe'),
          path.join(process.env['LOCALAPPDATA'] || '', 'Google\\\\Chrome\\\\Application\\\\chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\\\Program Files (x86)', 'Microsoft\\\\Edge\\\\Application\\\\msedge.exe'),
          path.join(process.env['PROGRAMFILES'] || 'C:\\\\Program Files', 'Microsoft\\\\Edge\\\\Application\\\\msedge.exe')
        ]
      : platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/opt/google/chrome/chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/brave-browser',
          '/usr/bin/microsoft-edge'
        ];
  for (const p of systemCandidates) {
    if (p && fs.existsSync(p)) return { bin: p, isPortable: false };
  }
  return { bin: platform === 'win32' ? 'chrome.exe' : 'google-chrome', isPortable: false };
}

// Local proxy auth bridges (one kept alive per running profile index)
const activeRelays = new Map(); // index -> { server, port }
const runningProcs = new Map(); // index -> { child, mode, startedAt, initialCookiesSize, initialCookiesMtime, proxySig }

function isIpv4(host) {
  const parts = String(host || '').split('.');
  if (parts.length !== 4) return false;
  return parts.every(p => /^\\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

// Build SOCKS4 / SOCKS4a CONNECT request packet
function buildSocks4ConnectPacket(host, port, userId) {
  const userBuf = Buffer.from(String(userId || ''), 'utf8');
  if (isIpv4(host)) {
    const octets = host.split('.').map(Number);
    const req = Buffer.alloc(9 + userBuf.length);
    req[0] = 0x04;
    req[1] = 0x01;
    req.writeUInt16BE(Number(port) || 443, 2);
    req[4] = octets[0];
    req[5] = octets[1];
    req[6] = octets[2];
    req[7] = octets[3];
    userBuf.copy(req, 8);
    req[8 + userBuf.length] = 0x00;
    return req;
  }
  // SOCKS4a: 0.0.0.1 + null-terminated hostname
  const hostBuf = Buffer.from(String(host), 'utf8');
  const req = Buffer.alloc(10 + userBuf.length + hostBuf.length);
  req[0] = 0x04;
  req[1] = 0x01;
  req.writeUInt16BE(Number(port) || 443, 2);
  req[4] = 0x00;
  req[5] = 0x00;
  req[6] = 0x00;
  req[7] = 0x01;
  userBuf.copy(req, 8);
  req[8 + userBuf.length] = 0x00;
  hostBuf.copy(req, 9 + userBuf.length);
  req[9 + userBuf.length + hostBuf.length] = 0x00;
  return req;
}

// Open a raw connected TCP/TLS tunnel socket to targetHost:targetPort via HTTP/HTTPS/SOCKS4/SOCKS5 or direct
function openTunnelSocketViaScheme(proxy, scheme, targetHost, targetPort, timeoutMs, useTlsWrap) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let sock = null;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (sock) sock.destroy(); } catch {}
      reject(err instanceof Error ? err : new Error(String(err || 'Tunnel failed')));
    };
    const finishOk = (extraBuf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ socket: sock, rest: extraBuf || Buffer.alloc(0) });
    };

    const timer = setTimeout(() => finishErr(new Error('Timed out (' + Math.round(timeoutMs / 1000) + 's)')), timeoutMs);

    if (!proxy) {
      const sockDirect = net.connect(targetPort, targetHost, () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ socket: sockDirect, rest: Buffer.alloc(0) });
      });
      sockDirect.on('error', finishErr);
      return;
    }

    const onConnected = () => {
      if (scheme === 'socks5') {
        const hasAuth = Boolean(proxy.username);
        sock.write(Buffer.from(hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]));
      } else if (scheme === 'socks4') {
        sock.write(buildSocks4ConnectPacket(targetHost, targetPort, proxy.username));
      } else {
        const authHeader = proxy.username
          ? 'Proxy-Authorization: Basic ' + Buffer.from(proxy.username + ':' + (proxy.password || '')).toString('base64') + '\\r\\n'
          : '';
        const target = targetHost + ':' + targetPort;
        sock.write('CONNECT ' + target + ' HTTP/1.1\\r\\nHost: ' + target + '\\r\\n' + authHeader + 'Connection: keep-alive\\r\\n\\r\\n');
      }
    };

    sock = useTlsWrap
      ? tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host, rejectUnauthorized: false }, onConnected)
      : net.connect(proxy.port, proxy.host, onConnected);

    let stage = scheme === 'socks5' ? 's5_greet' : scheme === 'socks4' ? 's4_resp' : 'http_resp';
    let buf = Buffer.alloc(0);

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'http_resp') {
        const idx = buf.indexOf('\\r\\n\\r\\n');
        if (idx === -1) return;
        const headerStr = buf.slice(0, idx).toString('utf8');
        const rest = buf.slice(idx + 4);
        sock.removeListener('data', onData);
        if (/^HTTP\\/1\\.[01]\\s+200\\b/i.test(headerStr)) {
          finishOk(rest);
        } else if (/\\s407\\b/.test(headerStr)) {
          finishErr(new Error('Proxy auth rejected (407)'));
        } else {
          const line = headerStr.split('\\r\\n')[0] || 'CONNECT rejected';
          finishErr(new Error(line.slice(0, 60)));
        }
        return;
      }

      if (stage === 's4_resp') {
        if (buf.length < 8) return;
        const rep = buf[1];
        const rest = buf.slice(8);
        sock.removeListener('data', onData);
        if (rep === 0x5a) {
          finishOk(rest);
        } else {
          finishErr(new Error('SOCKS4 rejected (' + rep + ')'));
        }
        return;
      }

      if (stage === 's5_greet') {
        if (buf.length < 2) return;
        const method = buf[1];
        buf = buf.slice(2);
        if (method === 0x02) {
          stage = 's5_auth';
          const u = Buffer.from(proxy.username || '', 'utf8');
          const p = Buffer.from(proxy.password || '', 'utf8');
          sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
        } else if (method === 0x00) {
          stage = 's5_connect';
          const hostBuf = Buffer.from(targetHost, 'utf8');
          const req = Buffer.alloc(7 + hostBuf.length);
          req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x03;
          req[4] = hostBuf.length;
          hostBuf.copy(req, 5);
          req.writeUInt16BE(Number(targetPort) || 443, 5 + hostBuf.length);
          sock.write(req);
        } else {
          sock.removeListener('data', onData);
          finishErr(new Error('SOCKS5 auth method rejected'));
        }
        return;
      }

      if (stage === 's5_auth') {
        if (buf.length < 2) return;
        const status = buf[1];
        buf = buf.slice(2);
        if (status !== 0x00) {
          sock.removeListener('data', onData);
          finishErr(new Error('SOCKS5 login failed'));
          return;
        }
        stage = 's5_connect';
        const hostBuf = Buffer.from(targetHost, 'utf8');
        const req = Buffer.alloc(7 + hostBuf.length);
        req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x03;
        req[4] = hostBuf.length;
        hostBuf.copy(req, 5);
        req.writeUInt16BE(Number(targetPort) || 443, 5 + hostBuf.length);
        sock.write(req);
        return;
      }

      if (stage === 's5_connect') {
        if (buf.length < 4) return;
        const rep = buf[1];
        const atyp = buf[3];
        const need = atyp === 0x01 ? 10 : atyp === 0x04 ? 22 : buf.length >= 5 ? 5 + buf[4] + 2 : 999;
        if (buf.length < need) return;
        const rest = buf.slice(need);
        sock.removeListener('data', onData);
        if (rep === 0x00) {
          finishOk(rest);
        } else {
          finishErr(new Error('SOCKS5 connect failed (' + rep + ')'));
        }
      }
    };

    sock.on('data', onData);
    sock.on('error', finishErr);
  });
}

async function openTunnelSocket(proxy, targetHost, targetPort, timeoutMs) {
  if (!proxy) return openTunnelSocketViaScheme(null, 'direct', targetHost, targetPort, timeoutMs, false);
  const scheme = String(proxy.scheme || 'http').toLowerCase();
  if (scheme === 'https') {
    try {
      return await openTunnelSocketViaScheme(proxy, 'https', targetHost, targetPort, timeoutMs, false);
    } catch (plainErr) {
      if (plainErr && /407/.test(plainErr.message || '')) throw plainErr;
      return await openTunnelSocketViaScheme(proxy, 'https', targetHost, targetPort, timeoutMs, true);
    }
  }
  return openTunnelSocketViaScheme(proxy, scheme, targetHost, targetPort, timeoutMs, false);
}

function connectClientViaProxy(proxy, targetHost, targetPort, clientSocket, head, stats) {
  if (stats) {
    stats.connections++;
    stats.lastTarget = targetHost + ':' + targetPort;
  }
  openTunnelSocket(proxy, targetHost, targetPort, 15000)
    .then(({ socket: upstream, rest }) => {
      if (stats) stats.lastError = '';
      clientSocket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
      if (head && head.length) upstream.write(head);
      if (rest && rest.length) clientSocket.write(rest);
      upstream.on('data', (c) => { if (stats) stats.bytesDown += c.length; });
      clientSocket.on('data', (c) => { if (stats) stats.bytesUp += c.length; });
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
      upstream.on('error', () => { try { clientSocket.destroy(); } catch {} });
      clientSocket.on('error', () => { try { upstream.destroy(); } catch {} });
    })
    .catch((err) => {
      if (stats) {
        stats.lastError = (err && err.message) ? err.message.slice(0, 80) : 'Proxy error';
        stats.lastErrorAt = Date.now();
      }
      const code = /407/.test((err && err.message) || '') ? '407 Proxy Authentication Required' : '502 Bad Gateway';
      try { clientSocket.end('HTTP/1.1 ' + code + '\\r\\n\\r\\n'); } catch {}
    });
}

function forwardPlainHttpViaProxy(proxy, req, res, stats) {
  const targetUrl = req.url || '';
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    res.writeHead(400);
    res.end('Expected absolute HTTP URL');
    return;
  }
  if (stats) {
    stats.connections++;
    stats.lastTarget = parsed.host;
  }
  const scheme = String(proxy.scheme || 'http').toLowerCase();
  if (scheme === 'http' || scheme === 'https') {
    const headers = { ...req.headers };
    if (proxy.username) {
      headers['proxy-authorization'] = 'Basic ' + Buffer.from(proxy.username + ':' + (proxy.password || '')).toString('base64');
    }
    headers.host = parsed.host;
    const upstreamReq = http.request(
      { host: proxy.host, port: proxy.port, method: req.method, path: targetUrl, headers },
      (upstreamRes) => {
        if (stats) stats.lastError = '';
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.on('data', (c) => { if (stats) stats.bytesDown += c.length; });
        upstreamRes.pipe(res);
      }
    );
    upstreamReq.on('error', (err) => {
      if (stats) {
        stats.lastError = (err && err.message) ? err.message.slice(0, 80) : 'Proxy error';
        stats.lastErrorAt = Date.now();
      }
      try { res.writeHead(502); res.end('Proxy error'); } catch {}
    });
    req.pipe(upstreamReq);
    return;
  }

  // SOCKS4 / SOCKS5 plain HTTP forwarding via raw tunnel
  const port = Number(parsed.port) || 80;
  openTunnelSocket(proxy, parsed.hostname, port, 15000)
    .then(({ socket: upstream, rest }) => {
      if (stats) stats.lastError = '';
      const rawSock = req.socket || res.socket;
      const pathAndQuery = (parsed.pathname || '/') + (parsed.search || '');
      let rawReq = (req.method || 'GET') + ' ' + pathAndQuery + ' HTTP/1.1\\r\\nHost: ' + parsed.host + '\\r\\nConnection: close\\r\\n';
      for (const [k, v] of Object.entries(req.headers)) {
        const lk = k.toLowerCase();
        if (lk === 'host' || lk === 'connection' || lk === 'proxy-connection' || lk === 'proxy-authorization') continue;
        rawReq += k + ': ' + (Array.isArray(v) ? v.join(', ') : v) + '\\r\\n';
      }
      rawReq += '\\r\\n';
      upstream.write(rawReq);
      if (rest && rest.length && rawSock) rawSock.write(rest);
      upstream.on('data', (c) => { if (stats) stats.bytesDown += c.length; });
      req.pipe(upstream);
      if (rawSock) {
        upstream.pipe(rawSock);
        rawSock.on('error', () => { try { upstream.destroy(); } catch {} });
      }
      upstream.on('error', () => { try { if (rawSock) rawSock.destroy(); } catch {} });
    })
    .catch((err) => {
      if (stats) {
        stats.lastError = (err && err.message) ? err.message.slice(0, 80) : 'SOCKS error';
        stats.lastErrorAt = Date.now();
      }
      try { res.writeHead(502); res.end('SOCKS proxy error'); } catch {}
    });
}

function ensureRelay(idx, proxy) {
  return new Promise((resolve, reject) => {
    const existing = activeRelays.get(idx);
    if (existing) {
      try { existing.server.close(); } catch {}
      activeRelays.delete(idx);
    }

    const stats = {
      scheme: String(proxy.scheme || 'http').toUpperCase(),
      host: proxy.host,
      portNum: proxy.port,
      connections: 0,
      bytesUp: 0,
      bytesDown: 0,
      lastTarget: '',
      lastError: '',
      lastErrorAt: 0,
      startedAt: Date.now()
    };

    const server = http.createServer((req, res) => {
      forwardPlainHttpViaProxy(proxy, req, res, stats);
    });

    server.on('connect', (req, clientSocket, head) => {
      const targetStr = String(req.url || '');
      const lastColon = targetStr.lastIndexOf(':');
      const host = (lastColon > 0 ? targetStr.slice(0, lastColon) : targetStr).replace(/^\\[|\\]$/g, '');
      const port = lastColon > 0 ? (Number(targetStr.slice(lastColon + 1)) || 443) : 443;
      connectClientViaProxy(proxy, host, port, clientSocket, head, stats);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const info = { server, port: addr.port, stats };
      activeRelays.set(idx, info);
      resolve(info);
    });
  });
}

function closeRelay(idx) {
  const existing = activeRelays.get(idx);
  if (existing) {
    try { existing.server.close(); } catch {}
    activeRelays.delete(idx);
  }
}

function parseHttpJsonResponse(raw) {
  const sep = raw.indexOf('\\r\\n\\r\\n');
  if (sep === -1) return null;
  const headerPart = raw.slice(0, sep);
  const statusMatch = headerPart.match(/^HTTP\\/1\\.[01]\\s+(\\d+)/i);
  const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
  if (statusCode === 407) throw new Error('Proxy auth rejected (407)');
  if (statusCode < 200 || statusCode >= 300) throw new Error('HTTP ' + statusCode);
  const body = raw.slice(sep + 4).trim();
  const braceStart = body.indexOf('{');
  const braceEnd = body.lastIndexOf('}');
  if (braceStart === -1 || braceEnd === -1) throw new Error('Invalid JSON response');
  return JSON.parse(body.slice(braceStart, braceEnd + 1));
}

// Step 1: Check real exit IP & location via HTTP, HTTPS, SOCKS4, SOCKS5, or direct
async function checkProxyIpOnly(proxy, timeoutMs) {
  const targetPath = '/json/?fields=status,message,country,countryCode,regionName,city,isp,query';
  const started = Date.now();

  if (!proxy) {
    return new Promise((resolve) => {
      const req = http.get('http://ip-api.com' + targetPath, { timeout: timeoutMs }, (res) => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => {
          try {
            const j = JSON.parse(data);
            if (j.status !== 'success') return resolve({ ok: false, error: j.message || 'Lookup failed', latencyMs: Date.now() - started });
            resolve({ ok: true, ip: j.query, country: j.country, countryCode: j.countryCode, region: j.regionName, city: j.city, isp: j.isp, latencyMs: Date.now() - started });
          } catch { resolve({ ok: false, error: 'Parse error', latencyMs: Date.now() - started }); }
        });
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Timed out', latencyMs: Date.now() - started }); });
      req.on('error', (e) => resolve({ ok: false, error: e.message || 'Network error', latencyMs: Date.now() - started }));
    });
  }

  const scheme = String(proxy.scheme || 'http').toLowerCase();

  // For HTTP/HTTPS proxies use direct absolute-URI GET first (works even if CONNECT to port 80 is restricted)
  if (scheme === 'http' || scheme === 'https') {
    return new Promise((resolve) => {
      let settled = false;
      const done = (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        resolve({ ...r, latencyMs: Date.now() - started });
      };
      const t = setTimeout(() => { try { req.destroy(); } catch {} done({ ok: false, error: 'Timed out (' + Math.round(timeoutMs / 1000) + 's)' }); }, timeoutMs);
      const headers = { Host: 'ip-api.com', Connection: 'close' };
      if (proxy.username) {
        headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(proxy.username + ':' + (proxy.password || '')).toString('base64');
      }
      const req = http.request(
        { host: proxy.host, port: proxy.port, method: 'GET', path: 'http://ip-api.com' + targetPath, headers },
        (res) => {
          let data = '';
          res.on('data', c => { data += c; });
          res.on('end', () => {
            if (res.statusCode === 407) return done({ ok: false, error: 'Proxy auth rejected (407)' });
            if (res.statusCode < 200 || res.statusCode >= 300) return done({ ok: false, error: 'HTTP ' + res.statusCode });
            try {
              const j = JSON.parse(data);
              if (j.status !== 'success') return done({ ok: false, error: j.message || 'Lookup failed' });
              done({ ok: true, ip: j.query, country: j.country, countryCode: j.countryCode, region: j.regionName, city: j.city, isp: j.isp });
            } catch { done({ ok: false, error: 'Invalid response' }); }
          });
        }
      );
      req.on('error', (e) => done({ ok: false, error: e.message || 'Connection failed' }));
      req.end();
    });
  }

  // SOCKS4 / SOCKS4a / SOCKS5
  try {
    const { socket } = await openTunnelSocket(proxy, 'ip-api.com', 80, timeoutMs);
    const respStr = await new Promise((resolve, reject) => {
      let data = '';
      let done = false;
      const t = setTimeout(() => {
        if (done) return;
        done = true;
        try { socket.destroy(); } catch {}
        reject(new Error('Timed out (' + Math.round(timeoutMs / 1000) + 's)'));
      }, timeoutMs);
      socket.on('data', (c) => { data += c.toString('utf8'); });
      socket.on('end', () => { if (!done) { done = true; clearTimeout(t); resolve(data); } });
      socket.on('error', (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
      socket.write('GET ' + targetPath + ' HTTP/1.1\\r\\nHost: ip-api.com\\r\\nConnection: close\\r\\n\\r\\n');
    });
    const j = parseHttpJsonResponse(respStr);
    if (!j || j.status !== 'success') {
      return { ok: false, error: (j && j.message) || 'Lookup failed', latencyMs: Date.now() - started };
    }
    return { ok: true, ip: j.query, country: j.country, countryCode: j.countryCode, region: j.regionName, city: j.city, isp: j.isp, latencyMs: Date.now() - started };
  } catch (e) {
    return { ok: false, error: e.message || 'SOCKS check failed', latencyMs: Date.now() - started };
  }
}

// Step 2: Real encrypted HTTPS check against www.youtube.com:443 through the exact same proxy
async function checkYouTubeViaProxy(proxy, timeoutMs) {
  const started = Date.now();
  try {
    const { socket: tunnelSock } = await openTunnelSocket(proxy, 'www.youtube.com', 443, timeoutMs);
    return await new Promise((resolve) => {
      let settled = false;
      let raw = '';
      let tlsSock = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        try { if (tlsSock) tlsSock.destroy(); } catch {}
        try { tunnelSock.destroy(); } catch {}
        resolve({ ...result, latencyMs: Date.now() - started });
      };

      const t = setTimeout(() => {
        if (raw.length > 0 && /^HTTP\\/1\\.[01]\\s+200\\b/i.test(raw)) {
          return finish(classifyYouTubeResponse(raw));
        }
        finish({ status: 'blocked', reason: 'YouTube timed out' });
      }, timeoutMs);

      tlsSock = tls.connect({ socket: tunnelSock, servername: 'www.youtube.com', rejectUnauthorized: true }, () => {
        tlsSock.write(
          'GET /watch?v=aqz-KE-bpKQ HTTP/1.1\\r\\n' +
          'Host: www.youtube.com\\r\\n' +
          'User-Agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36\\r\\n' +
          'Accept-Language: en-US,en;q=0.9\\r\\n' +
          'Connection: close\\r\\n\\r\\n'
        );
      });

      tlsSock.on('data', (chunk) => {
        raw += chunk.toString('utf8');
        if (raw.length >= 65536 || /"playabilityStatus"\\s*:/.test(raw) || /Location:.*\\/sorry\\//i.test(raw)) {
          finish(classifyYouTubeResponse(raw));
        }
      });

      tlsSock.on('end', () => finish(classifyYouTubeResponse(raw)));
      tlsSock.on('error', (e) => finish({ status: 'blocked', reason: (e && e.message) ? e.message.slice(0, 60) : 'TLS error' }));
      tunnelSock.on('error', (e) => finish({ status: 'blocked', reason: (e && e.message) ? e.message.slice(0, 60) : 'Tunnel reset' }));
    });
  } catch (e) {
    return { status: 'blocked', reason: (e && e.message) ? e.message.slice(0, 60) : 'Cannot reach YouTube', latencyMs: Date.now() - started };
  }
}

function classifyYouTubeResponse(raw) {
  const sep = raw.indexOf('\\r\\n\\r\\n');
  const headers = sep === -1 ? raw : raw.slice(0, sep);
  const body = sep === -1 ? '' : raw.slice(sep + 4);
  const statusMatch = headers.match(/^HTTP\\/1\\.[01]\\s+(\\d+)/i);
  const code = statusMatch ? Number(statusMatch[1]) : 0;

  if (!code) return { status: 'blocked', reason: 'Empty YouTube response' };
  if (/Location:.*\\/sorry\\//i.test(headers) || /google\\.com\\/sorry/i.test(body)) {
    return { status: 'flagged', reason: 'Google CAPTCHA (/sorry/)' };
  }
  if (code === 429) return { status: 'blocked', reason: 'Rate limited (429)' };
  if (code === 403) return { status: 'blocked', reason: 'Blocked (403)' };
  if (code >= 500) return { status: 'blocked', reason: 'Server error (' + code + ')' };

  if (/"status"\\s*:\\s*"LOGIN_REQUIRED"/i.test(body) || /"SIGNIN_REQUIRED"/i.test(body) || /g-recaptcha/i.test(body)) {
    return { status: 'flagged', reason: 'Sign-In / Bot flag' };
  }
  if (code >= 200 && code < 400) {
    return { status: 'ok', reason: 'YouTube OK' };
  }
  return { status: 'blocked', reason: 'HTTP ' + code };
}

function guessProbeOrder(proxy) {
  const port = Number(proxy.port) || 0;
  // Common HTTP proxy ports try HTTP first; SOCKS ports try SOCKS5 then SOCKS4 first
  if ([80, 8080, 3128, 8000, 8888, 8118, 6014].includes(port)) {
    return ['http', 'socks5', 'socks4'];
  }
  if ([1080, 1081, 1085, 9050, 9150, 4145, 5678].includes(port)) {
    return ['socks5', 'socks4', 'http'];
  }
  if ([443, 8443].includes(port)) {
    return ['http', 'socks5', 'socks4'];
  }
  return ['socks5', 'http', 'socks4'];
}

async function checkProxyFull(proxy, checkYouTube) {
  if (!proxy) {
    const ipRes = await checkProxyIpOnly(null, 8000);
    const out = { ...ipRes, youtube: null, checkedAt: new Date().toISOString() };
    if (ipRes.ok && checkYouTube) out.youtube = await checkYouTubeViaProxy(null, 9000);
    proxyCheckCache.set(proxyKey(null), out);
    return out;
  }

  let effectiveProxy = proxy;
  let ipRes = null;
  let discoveredScheme = '';

  if (proxy.autoDetect) {
    const order = guessProbeOrder(proxy);
    for (const candidate of order) {
      const attempt = { ...proxy, scheme: candidate, autoDetect: false };
      const r = await checkProxyIpOnly(attempt, 4500);
      if (r.ok) {
        effectiveProxy = attempt;
        ipRes = r;
        discoveredScheme = candidate;
        break;
      }
      ipRes = r;
    }
    if (!ipRes) {
      ipRes = { ok: false, error: 'Could not detect protocol', latencyMs: 0 };
    }
  } else {
    ipRes = await checkProxyIpOnly(proxy, 8000);
  }

  const out = {
    ...ipRes,
    detectedScheme: discoveredScheme || (proxy.autoDetect ? '' : proxy.scheme),
    youtube: null,
    checkedAt: new Date().toISOString()
  };

  if (ipRes.ok && checkYouTube) {
    out.youtube = await checkYouTubeViaProxy(effectiveProxy, 9000);
  }

  proxyCheckCache.set(proxyKey(effectiveProxy), out);
  if (effectiveProxy !== proxy) {
    proxyCheckCache.set(proxyKey(proxy), out);
  }
  return out;
}

function getProfileDir(idx) {
  return path.join(PROFILE_ROOT, 'profile_' + idx);
}

function getCookiesFileInfo(profileDir) {
  const candidates = [
    path.join(profileDir, 'Default', 'Network', 'Cookies'),
    path.join(profileDir, 'Default', 'Cookies')
  ];
  for (const c of candidates) {
    try {
      const stat = fs.statSync(c);
      return { exists: true, size: stat.size, mtimeMs: stat.mtimeMs };
    } catch {}
  }
  return { exists: false, size: 0, mtimeMs: 0 };
}

// Inspect non-sensitive Chrome Preferences metadata only (never reads or copies cookie values)
function extractProfileAccountsFromPrefDir(prefFolderDir, localStateCacheEntry) {
  const emailMap = new Map();
  let fullName = '';

  const addEmail = (raw) => {
    const val = String(raw || '').trim();
    if (!val) return;
    const key = val.toLowerCase();
    if (!emailMap.has(key)) emailMap.set(key, val);
  };

  try {
    const prefPath = path.join(prefFolderDir, 'Preferences');
    if (fs.existsSync(prefPath)) {
      const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
      if (prefs.profile && prefs.profile.name && !fullName) {
        fullName = String(prefs.profile.name).trim();
      }
      if (Array.isArray(prefs.account_info)) {
        for (const acc of prefs.account_info) {
          if (!acc) continue;
          if (!fullName && acc.full_name) fullName = String(acc.full_name).trim();
          if (acc.email) addEmail(acc.email);
        }
      }
      if (Array.isArray(prefs.last_downloaded_gaia_info)) {
        for (const acc of prefs.last_downloaded_gaia_info) {
          if (acc && acc.email) addEmail(acc.email);
        }
      }
      if (prefs.signin) {
        if (prefs.signin.signedin_user) addEmail(prefs.signin.signedin_user);
        if (prefs.signin.allowed_username) addEmail(prefs.signin.allowed_username);
      }
      if (prefs.google && prefs.google.services) {
        if (prefs.google.services.username) addEmail(prefs.google.services.username);
        if (prefs.google.services.last_username) addEmail(prefs.google.services.last_username);
      }
      if (prefs.profile && prefs.profile.info_cache && typeof prefs.profile.info_cache === 'object') {
        for (const val of Object.values(prefs.profile.info_cache)) {
          if (val && val.user_name) addEmail(val.user_name);
        }
      }
      if (emailMap.size === 0 && fullName && fullName.includes('@')) addEmail(fullName);
    }
  } catch {}

  try {
    if (localStateCacheEntry) {
      if (localStateCacheEntry.user_name) addEmail(localStateCacheEntry.user_name);
      if (localStateCacheEntry.gaia_name && String(localStateCacheEntry.gaia_name).includes('@')) {
        addEmail(localStateCacheEntry.gaia_name);
      }
    }
  } catch {}

  if (emailMap.size === 0) return null;
  const accounts = Array.from(emailMap.values());
  return { email: accounts[0] || '', fullName, accounts, accountCount: accounts.length };
}

function readLocalStateInfoCache(rootDir) {
  try {
    const lsPath = path.join(rootDir, 'Local State');
    if (!fs.existsSync(lsPath)) return {};
    const ls = JSON.parse(fs.readFileSync(lsPath, 'utf8'));
    if (ls && ls.profile && ls.profile.info_cache && typeof ls.profile.info_cache === 'object') {
      return ls.profile.info_cache;
    }
  } catch {}
  return {};
}

function detectAccountFromPreferences(profileDir) {
  const infoCache = readLocalStateInfoCache(profileDir);
  return extractProfileAccountsFromPrefDir(path.join(profileDir, 'Default'), infoCache.Default || null);
}

function isProfileSignedIn(idx, state) {
  const meta = state.profiles[String(idx)] || {};
  if (meta.manualStatus === 'signed_in') return true;
  if (meta.manualStatus === 'not_signed_in') return false;
  const dir = getProfileDir(idx);
  if (detectAccountFromPreferences(dir)) return true;
  const cookieInfo = getCookiesFileInfo(dir);
  return cookieInfo.size >= 28672 && Boolean(meta.lastClosedAt);
}

function proxyMatchesFilterMode(proxy, mode) {
  if (!proxy) return false;
  if (!mode || mode === 'all_rotate') return true;
  if (proxy.autoDetect) return false;
  const s = String(proxy.scheme || 'http').toLowerCase();
  if (mode === 'socks5') return s === 'socks5';
  if (mode === 'socks4') return s === 'socks4';
  if (mode === 'socks_all') return s === 'socks4' || s === 'socks5';
  if (mode === 'http') return s === 'http';
  if (mode === 'https') return s === 'https';
  if (mode === 'http_all') return s === 'http' || s === 'https';
  return true;
}

function filterModeLabel(mode) {
  if (mode === 'socks5') return 'SOCKS5 Only';
  if (mode === 'socks4') return 'SOCKS4 Only';
  if (mode === 'socks_all') return 'SOCKS4 + SOCKS5';
  if (mode === 'http') return 'HTTP Only';
  if (mode === 'https') return 'HTTPS Only';
  if (mode === 'http_all') return 'HTTP + HTTPS';
  return 'All Types (Rotate)';
}

function getEligibleProxyIndices(proxies, mode, preferAlive) {
  const matching = [];
  for (let i = 0; i < proxies.length; i++) {
    if (proxyMatchesFilterMode(proxies[i], mode)) matching.push(i);
  }
  if (!preferAlive) return matching;

  const nonDead = matching.filter((i) => {
    const loc = proxyCheckCache.get(proxyKey(proxies[i]));
    return !loc || loc.ok;
  });
  if (preferAlive === 'non_dead') {
    return nonDead.length > 0 ? nonDead : matching;
  }

  const alive = [];
  const unchecked = [];
  for (const i of nonDead) {
    const loc = proxyCheckCache.get(proxyKey(proxies[i]));
    if (loc && loc.ok) alive.push(i);
    else unchecked.push(i);
  }
  if (alive.length > 0) {
    alive.sort((a, b) => {
      const la = proxyCheckCache.get(proxyKey(proxies[a]));
      const lb = proxyCheckCache.get(proxyKey(proxies[b]));
      const aYt = la && la.youtube && la.youtube.status === 'ok' ? 0 : (la && la.youtube && la.youtube.status === 'flagged' ? 1 : 2);
      const bYt = lb && lb.youtube && lb.youtube.status === 'ok' ? 0 : (lb && lb.youtube && lb.youtube.status === 'flagged' ? 1 : 2);
      if (aYt !== bYt) return aYt - bYt;
      return ((la && la.latencyMs) || 99999) - ((lb && lb.latencyMs) || 99999);
    });
    return [...alive, ...unchecked];
  }
  return nonDead;
}

function resolveProxyForProfile(idx, meta, proxies, state) {
  const choice = meta.proxyChoice || 'auto';
  if (choice === 'direct') return { proxy: null, choice: 'direct', resolvedIndex: -1 };
  if (choice.startsWith('idx:')) {
    const pIdx = Number(choice.slice(4));
    if (Number.isInteger(pIdx) && pIdx >= 0 && pIdx < proxies.length) {
      return { proxy: proxies[pIdx], choice, resolvedIndex: pIdx };
    }
  }
  if (proxies.length > 0) {
    const filterMode = (state && state.proxyFilterMode) || 'all_rotate';
    const pool = getEligibleProxyIndices(proxies, filterMode, 'non_dead');
    if (pool.length > 0) {
      const autoIdx = pool[(idx - 1) % pool.length];
      return { proxy: proxies[autoIdx], choice: 'auto', resolvedIndex: autoIdx };
    }
    const fallbackIdx = (idx - 1) % proxies.length;
    return { proxy: proxies[fallbackIdx], choice: 'auto', resolvedIndex: fallbackIdx };
  }
  return { proxy: null, choice: 'auto', resolvedIndex: -1 };
}

function detectLegacyProfiles() {
  try {
    if (!fs.existsSync(LEGACY_ROOT)) return { count: 0, sampleEmail: '' };
    const entries = fs.readdirSync(LEGACY_ROOT).filter(name => /^profile_\\d+$/.test(name));
    let unmigrated = 0;
    let sampleEmail = '';
    for (const name of entries) {
      const src = path.join(LEGACY_ROOT, name);
      const dst = path.join(PROFILE_ROOT, name);
      if (!fs.existsSync(dst)) {
        unmigrated++;
        if (!sampleEmail) {
          const acc = detectAccountFromPreferences(src);
          if (acc && acc.email) sampleEmail = acc.email;
        }
      }
    }
    return { count: unmigrated, sampleEmail };
  } catch {
    return { count: 0, sampleEmail: '' };
  }
}

function migrateLegacyProfiles() {
  if (!fs.existsSync(LEGACY_ROOT)) return { copied: 0 };
  const entries = fs.readdirSync(LEGACY_ROOT).filter(name => /^profile_\\d+$/.test(name));
  let copied = 0;
  let maxIdx = 0;
  for (const name of entries) {
    const num = Number(name.replace('profile_', ''));
    if (num > maxIdx) maxIdx = num;
    const src = path.join(LEGACY_ROOT, name);
    const dst = path.join(PROFILE_ROOT, name);
    if (fs.existsSync(dst)) continue;
    fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: false });
    copied++;
  }
  const st = loadState();
  try {
    const legacyStatePath = path.join(LEGACY_ROOT, 'manager-state.json');
    if (fs.existsSync(legacyStatePath)) {
      const ls = JSON.parse(fs.readFileSync(legacyStatePath, 'utf8'));
      if (ls.videoUrl && !st.videoUrl) st.videoUrl = String(ls.videoUrl);
      if (ls.profiles && typeof ls.profiles === 'object') {
        for (const [k, v] of Object.entries(ls.profiles)) {
          if (!st.profiles[k]) st.profiles[k] = v;
        }
      }
    }
  } catch {}
  if (maxIdx > st.profileCount) st.profileCount = Math.min(500, maxIdx);
  saveState(st);
  writePerProfileLauncherFiles(st.profileCount);
  return { copied };
}

function findSystemChromeUserDataDir() {
  const home = os.homedir();
  const platform = process.platform;
  const candidates =
    platform === 'win32'
      ? [
          path.join(process.env['LOCALAPPDATA'] || '', 'Google\\\\Chrome\\\\User Data'),
          path.join(process.env['LOCALAPPDATA'] || '', 'Microsoft\\\\Edge\\\\User Data'),
          path.join(process.env['LOCALAPPDATA'] || '', 'BraveSoftware\\\\Brave-Browser\\\\User Data')
        ]
      : platform === 'darwin'
      ? [
          path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
          path.join(home, 'Library', 'Application Support', 'Microsoft Edge'),
          path.join(home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser')
        ]
      : [
          path.join(home, '.config', 'google-chrome'),
          path.join(home, '.config', 'chromium'),
          path.join(home, '.config', 'google-chrome-beta'),
          path.join(home, '.config', 'BraveSoftware', 'Brave-Browser'),
          path.join(home, '.config', 'microsoft-edge')
        ];

  for (const dir of candidates) {
    if (!dir || !fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const hasProfile = entries.some(e => e.isDirectory() && (e.name === 'Default' || /^Profile \\d+$/.test(e.name)));
      if (hasProfile) return dir;
    } catch {}
  }
  return '';
}

function detectExternalDrives() {
  const drives = [];
  const seen = new Set();
  const addDrive = (dirPath, label, kind) => {
    if (!dirPath) return;
    let resolved = dirPath;
    try { resolved = fs.realpathSync(dirPath); } catch {}
    const normKey = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(normKey)) return;
    try {
      if (!fs.existsSync(dirPath)) return;
      const st = fs.statSync(dirPath);
      if (!st.isDirectory()) return;
      let nonEmpty = false;
      try {
        nonEmpty = fs.readdirSync(dirPath).some(n => n !== '$RECYCLE.BIN' && n !== 'System Volume Information' && !n.startsWith('.'));
      } catch {}
      seen.add(normKey);
      drives.push({ path: dirPath, label: label || path.basename(dirPath) || dirPath, kind: kind || 'usb', nonEmpty });
    } catch {}
  };

  const platform = process.platform;
  if (platform === 'win32') {
    const letters = 'DEFGHIJKLMNOPQRSTUVWXYZ';
    for (let i = 0; i < letters.length; i++) {
      const root = letters[i] + ':\\\\';
      addDrive(root, letters[i] + ': Drive', 'drive');
    }
  } else if (platform === 'darwin') {
    try {
      const vols = fs.readdirSync('/Volumes', { withFileTypes: true });
      for (const ent of vols) {
        if (ent.name.startsWith('.')) continue;
        const full = path.join('/Volumes', ent.name);
        try {
          const real = fs.realpathSync(full);
          if (real === '/') continue;
        } catch {}
        addDrive(full, ent.name, 'usb');
      }
    } catch {}
  } else {
    let username = '';
    try { username = os.userInfo().username || ''; } catch {}
    const scanMounts = [];
    if (username) {
      scanMounts.push(path.join('/media', username));
      scanMounts.push(path.join('/run/media', username));
    }
    scanMounts.push('/media');
    scanMounts.push('/mnt');
    for (const parent of scanMounts) {
      try {
        if (!fs.existsSync(parent)) continue;
        const ents = fs.readdirSync(parent, { withFileTypes: true });
        for (const ent of ents) {
          if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
          if (parent === '/media' && username && ent.name === username) continue;
          const full = path.join(parent, ent.name);
          addDrive(full, ent.name, 'usb');
        }
      } catch {}
    }
  }
  return drives;
}

function openNativeFolderDialog() {
  return new Promise((resolve) => {
    const finish = (payload) => resolve(payload);
    const platform = process.platform;
    if (platform === 'darwin') {
      execFile(
        'osascript',
        ['-e', 'POSIX path of (choose folder with prompt "Select your USB flash drive or Chrome backup folder")'],
        { timeout: 120000 },
        (err, stdout) => {
          if (!err && stdout && stdout.trim()) {
            finish({ ok: true, path: stdout.trim().replace(/\\/+$/, '') || '/' });
          } else if (err && (err.code === 1 || /User canceled|-128/i.test(String(err.message || '')))) {
            finish({ ok: true, cancelled: true, path: '' });
          } else {
            finish({ ok: false, fallback: true, error: 'Could not open macOS folder picker — click a drive button or paste the path.' });
          }
        }
      );
      return;
    }

    if (platform === 'win32') {
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
        "$f.Description = 'Select your USB flash drive or Chrome backup folder'",
        '$f.ShowNewFolderButton = $false',
        "if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath }"
      ].join('; ');
      execFile(
        'powershell.exe',
        ['-NoProfile', '-STA', '-Command', psScript],
        { timeout: 120000 },
        (err, stdout) => {
          if (!err && stdout && stdout.trim()) {
            finish({ ok: true, path: stdout.trim() });
          } else if (!err) {
            finish({ ok: true, cancelled: true, path: '' });
          } else {
            finish({ ok: false, fallback: true, error: 'Could not open Windows folder picker — click a drive button or paste the path (e.g. E:\\\\).' });
          }
        }
      );
      return;
    }

    execFile(
      'zenity',
      ['--file-selection', '--directory', '--title=Select Flash Drive or Chrome Backup Folder'],
      { timeout: 120000 },
      (err, stdout) => {
        if (!err && stdout && stdout.trim()) {
          finish({ ok: true, path: stdout.trim() });
          return;
        }
        if (err && err.code === 1) {
          finish({ ok: true, cancelled: true, path: '' });
          return;
        }
        execFile(
          'kdialog',
          ['--getexistingdirectory', os.homedir(), '--title', 'Select Flash Drive or Chrome Backup Folder'],
          { timeout: 120000 },
          (err2, stdout2) => {
            if (!err2 && stdout2 && stdout2.trim()) {
              finish({ ok: true, path: stdout2.trim() });
            } else if (err2 && err2.code === 1) {
              finish({ ok: true, cancelled: true, path: '' });
            } else {
              finish({ ok: false, fallback: true, error: 'Desktop folder dialog unavailable — click a detected drive button above or paste the folder path.' });
            }
          }
        );
      }
    );
  });
}

function resolveRequestedSourceDir(rawSourcePath) {
  const cleaned = String(rawSourcePath || '').trim().replace(/^["']+|["']+$/g, '');
  if (!cleaned) return '';
  return path.resolve(cleaned);
}

const DISCOVER_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '$RECYCLE.BIN',
  'System Volume Information',
  'lost+found',
  'Extensions',
  'Extension State',
  'Extension Rules',
  'Local Extension Settings',
  'Sync Extension Settings',
  'Managed Extension Settings',
  'IndexedDB',
  'Service Worker',
  'File System',
  'launchers',
  'chrome',
  '__MACOSX'
]);

function isChromeProfileLeafDir(dirPath) {
  return (
    fs.existsSync(path.join(dirPath, 'Preferences')) ||
    fs.existsSync(path.join(dirPath, 'Secure Preferences')) ||
    fs.existsSync(path.join(dirPath, 'Network', 'Cookies')) ||
    fs.existsSync(path.join(dirPath, 'Cookies'))
  );
}

function discoverProfileDirsInSource(rootDir, isSystemDefault) {
  if (isSystemDefault) {
    let entries = [];
    try {
      entries = fs
        .readdirSync(rootDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && (e.name === 'Default' || /^Profile \\d+$/.test(e.name)))
        .map(e => ({
          dirName: e.name,
          relPath: e.name,
          sourceKey: e.name,
          pDir: path.join(rootDir, e.name),
          localStateDir: rootDir,
          infoCacheKey: e.name
        }));
    } catch {}
    entries.sort((a, b) => {
      if (a.dirName === 'Default') return -1;
      if (b.dirName === 'Default') return 1;
      const na = Number(a.dirName.replace('Profile ', '')) || 0;
      const nb = Number(b.dirName.replace('Profile ', '')) || 0;
      return na - nb;
    });
    return entries;
  }

  const results = [];
  const seenDirs = new Set();

  const walk = (curDir, depth) => {
    if (results.length >= 500) return;
    let real = curDir;
    try { real = fs.realpathSync(curDir); } catch {}
    if (seenDirs.has(real)) return;
    seenDirs.add(real);

    if (isChromeProfileLeafDir(curDir)) {
      const posixRel = path.relative(rootDir, curDir).split(path.sep).join('/') || '.';
      const base = path.basename(curDir);
      const parentDir = path.dirname(curDir);
      const parentBase = path.basename(parentDir);
      // Portable profile_N/Default wrapper -> label nicely with profile_N while still reading inside Default
      const isPortableWrapper = base === 'Default' && /^profile_\\d+$/i.test(parentBase);
      const labelDirName = posixRel === '.'
        ? (path.basename(rootDir) || 'SelectedFolder')
        : (isPortableWrapper ? parentBase : base);
      results.push({
        dirName: labelDirName,
        relPath: posixRel,
        sourceKey: posixRel,
        pDir: curDir,
        localStateDir: fs.existsSync(path.join(parentDir, 'Local State')) ? parentDir : rootDir,
        infoCacheKey: base
      });
      return;
    }

    if (depth >= 4) return;
    let ents = [];
    try { ents = fs.readdirSync(curDir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      if (ent.name.startsWith('.') || SKIP_COPY_NAMES.has(ent.name) || DISCOVER_SKIP_DIRS.has(ent.name)) continue;
      walk(path.join(curDir, ent.name), depth + 1);
      if (results.length >= 500) break;
    }
  };

  walk(rootDir, 0);

  results.sort((a, b) => {
    if (a.dirName === 'Default' && b.dirName !== 'Default') return -1;
    if (b.dirName === 'Default' && a.dirName !== 'Default') return 1;
    const numA = a.dirName.match(/(\\d+)$/);
    const numB = b.dirName.match(/(\\d+)$/);
    if (numA && numB && a.dirName.replace(/\\d+$/, '') === b.dirName.replace(/\\d+$/, '')) {
      return Number(numA[1]) - Number(numB[1]);
    }
    return a.relPath.localeCompare(b.relPath);
  });

  return results;
}

const SKIP_COPY_NAMES = new Set([
  'SingletonLock',
  'SingletonSocket',
  'SingletonCookie',
  'lockfile',
  'Cache',
  'Code Cache',
  'GPUCache',
  'Media Cache',
  'CacheStorage',
  'ScriptCache',
  'ShaderCache',
  'GrShaderCache',
  'Crashpad',
  'BrowserMetrics'
]);

const LOGIN_ONLY_ROOT_FILES = new Set([
  'Preferences',
  'Secure Preferences',
  'Cookies',
  'Cookies-journal',
  'Login Data',
  'Login Data-journal',
  'Login Data For Account',
  'Login Data For Account-journal',
  'Web Data',
  'Web Data-journal',
  'Account Web Data',
  'Account Web Data-journal',
  'Trust Tokens',
  'Trust Tokens-journal',
  'First Party Sets',
  'First Party Sets-journal',
  'Affiliation Database',
  'Affiliation Database-journal',
  'Google Profile.ico',
  'README'
]);

const LOGIN_ONLY_SUBDIRS = new Set([
  'Network',
  'Local Storage',
  'Session Storage',
  'GCM Store',
  'Sync Data',
  'Accounts'
]);

function shouldIncludeForCopyMode(relPosix, isDir, copyMode) {
  if (copyMode !== 'login_only') return true;
  if (!relPosix) return true;
  const parts = relPosix.split('/').filter(Boolean);
  if (parts.length === 0) return true;
  const top = parts[0];
  if (parts.length === 1) {
    return isDir ? LOGIN_ONLY_SUBDIRS.has(top) : LOGIN_ONLY_ROOT_FILES.has(top);
  }
  return LOGIN_ONLY_SUBDIRS.has(top);
}

function computeCopySize(dirPath, copyMode, baseDir) {
  const mode = copyMode === 'login_only' ? 'login_only' : 'full';
  const root = baseDir || dirPath;
  let totalBytes = 0;
  let fileCount = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return { totalBytes: 0, fileCount: 0 };
  }
  for (const ent of entries) {
    if (SKIP_COPY_NAMES.has(ent.name) || ent.name.endsWith('.vp_part')) continue;
    if (ent.isSymbolicLink()) continue;
    const full = path.join(dirPath, ent.name);
    const relPosix = path.relative(root, full).split(path.sep).join('/');
    if (!shouldIncludeForCopyMode(relPosix, ent.isDirectory(), mode)) continue;
    try {
      if (ent.isDirectory()) {
        const sub = computeCopySize(full, mode, root);
        totalBytes += sub.totalBytes;
        fileCount += sub.fileCount;
      } else if (ent.isFile()) {
        totalBytes += fs.statSync(full).size;
        fileCount++;
      }
    } catch {}
  }
  return { totalBytes, fileCount };
}

function collectExistingImportedAccountsIndex(st) {
  const ownedSlotsMap = new Map();
  const hostedSlotsMap = new Map();
  const importedDirsMap = new Map();

  const addToMap = (map, rawKey, val) => {
    const key = String(rawKey || '').trim().toLowerCase();
    if (!key) return;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(val);
  };

  const maxScan = Math.max(Number(st.profileCount) || 0, 1);
  let diskMax = maxScan;
  try {
    const dirs = fs.readdirSync(PROFILE_ROOT, { withFileTypes: true });
    for (const d of dirs) {
      if (d.isDirectory() && /^profile_\\d+$/.test(d.name)) {
        const n = Number(d.name.replace('profile_', '')) || 0;
        if (n > diskMax && n <= 500) diskMax = n;
      }
    }
  } catch {}

  for (let i = 1; i <= diskMax; i++) {
    const dir = getProfileDir(i);
    if (!fs.existsSync(dir)) continue;
    const meta = (st.profiles && st.profiles[String(i)]) || {};
    const prefInfo = detectAccountFromPreferences(dir);

    if (meta.sourceChromeDir) {
      addToMap(importedDirsMap, meta.sourceChromeDir, i);
    }
    if (meta.splitFrom) {
      const m = String(meta.splitFrom).match(/^(Default|Profile \\d+)\\b/i);
      if (m) addToMap(importedDirsMap, m[1], i);
    }

    if (meta.primaryAccount) {
      addToMap(ownedSlotsMap, meta.primaryAccount, i);
    } else if (meta.email) {
      addToMap(ownedSlotsMap, meta.email, i);
    } else if (prefInfo && Array.isArray(prefInfo.accounts) && prefInfo.accounts.length > 0) {
      addToMap(ownedSlotsMap, prefInfo.accounts[0], i);
    } else if (Array.isArray(meta.accounts) && meta.accounts.length > 0) {
      addToMap(ownedSlotsMap, meta.accounts[0], i);
    }

    if (meta.primaryAccount) addToMap(hostedSlotsMap, meta.primaryAccount, i);
    if (meta.email) addToMap(hostedSlotsMap, meta.email, i);
    if (Array.isArray(meta.accounts)) {
      for (const a of meta.accounts) addToMap(hostedSlotsMap, a, i);
    }
    if (prefInfo && Array.isArray(prefInfo.accounts)) {
      for (const a of prefInfo.accounts) addToMap(hostedSlotsMap, a, i);
    }
  }

  const mapToObj = (m) => {
    const out = {};
    for (const [k, s] of m.entries()) {
      out[k] = Array.from(s).sort((a, b) => a - b);
    }
    return out;
  };

  return {
    ownedByEmail: mapToObj(ownedSlotsMap),
    hostedByEmail: mapToObj(hostedSlotsMap),
    importedByDir: mapToObj(importedDirsMap)
  };
}

function listSystemChromeProfiles(customSourceDir) {
  const customResolved = resolveRequestedSourceDir(customSourceDir);
  const isCustom = Boolean(customResolved);
  const userDataDir = isCustom ? customResolved : findSystemChromeUserDataDir();

  if (!userDataDir) {
    return {
      found: false,
      sourceMode: isCustom ? 'custom' : 'system',
      sourcePath: '',
      userDataDir: '',
      isLocked: false,
      totalSizeBytes: 0,
      totalLoginOnlyBytes: 0,
      multiAccountCount: 0,
      alreadyExistsCount: 0,
      partialMissingCount: 0,
      newProfilesCount: 0,
      missingSubAccountsCount: 0,
      profiles: [],
      pendingJob: getImportJobSnapshot()
    };
  }

  if (isCustom) {
    let dirOk = false;
    try { dirOk = fs.existsSync(userDataDir) && fs.statSync(userDataDir).isDirectory(); } catch {}
    if (!dirOk) {
      return {
        found: false,
        sourceMode: 'custom',
        sourcePath: userDataDir,
        userDataDir,
        error: 'Folder or drive not found: ' + userDataDir,
        isLocked: false,
        totalSizeBytes: 0,
        totalLoginOnlyBytes: 0,
        multiAccountCount: 0,
        alreadyExistsCount: 0,
        partialMissingCount: 0,
        newProfilesCount: 0,
        missingSubAccountsCount: 0,
        profiles: [],
        pendingJob: getImportJobSnapshot()
      };
    }
  }

  const isLocked =
    fs.existsSync(path.join(userDataDir, 'SingletonLock')) ||
    fs.existsSync(path.join(userDataDir, 'lockfile'));

  const discovered = discoverProfileDirsInSource(userDataDir, !isCustom);
  const st = loadState();
  const existingIndex = collectExistingImportedAccountsIndex(st);
  const infoCacheMap = new Map();
  const getInfoCacheFor = (dirPath) => {
    if (!dirPath) return {};
    if (!infoCacheMap.has(dirPath)) {
      infoCacheMap.set(dirPath, readLocalStateInfoCache(dirPath));
    }
    return infoCacheMap.get(dirPath) || {};
  };

  let totalSizeBytes = 0;
  let totalLoginOnlyBytes = 0;
  let multiAccountCount = 0;
  let alreadyExistsCount = 0;
  let partialMissingCount = 0;
  let newProfilesCount = 0;
  let missingSubAccountsCount = 0;

  const profiles = discovered.map((item) => {
    const { dirName, relPath, sourceKey, pDir, localStateDir, infoCacheKey } = item;
    const infoCache = getInfoCacheFor(localStateDir);
    const lsEntry = infoCache[infoCacheKey] || infoCache[dirName] || null;
    let displayName = dirName;
    try {
      const prefPath = path.join(pDir, 'Preferences');
      if (fs.existsSync(prefPath)) {
        const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
        if (prefs.profile && prefs.profile.name) {
          displayName = String(prefs.profile.name).trim() || dirName;
        }
      } else if (lsEntry && lsEntry.name) {
        displayName = String(lsEntry.name).trim() || dirName;
      }
    } catch {}

    const acctInfo = extractProfileAccountsFromPrefDir(pDir, lsEntry);
    const email = acctInfo ? acctInfo.email : '';
    const accounts = acctInfo ? acctInfo.accounts : [];
    const accountCount = accounts.length;
    if (accountCount > 1) multiAccountCount++;

    const accountDetails = accounts.map((acctEmail) => {
      const key = String(acctEmail || '').trim().toLowerCase();
      const existingSlots = existingIndex.ownedByEmail[key] || [];
      const hostedSlots = existingIndex.hostedByEmail[key] || [];
      return {
        email: acctEmail,
        existingSlots,
        hostedSlots,
        isMissing: existingSlots.length === 0
      };
    });

    const existingAccounts = accountDetails.filter(a => !a.isMissing);
    const missingAccounts = accountDetails.filter(a => a.isMissing).map(a => a.email);
    const importedFolderSlots =
      existingIndex.importedByDir[sourceKey.toLowerCase()] ||
      existingIndex.importedByDir[dirName.toLowerCase()] ||
      [];

    let importStatus = 'new_profile';
    if (accounts.length > 0 && missingAccounts.length === 0) {
      importStatus = 'all_imported';
    } else if (existingAccounts.length > 0 && missingAccounts.length > 0) {
      importStatus = 'partial_missing';
    } else if (accounts.length === 0 && importedFolderSlots.length > 0) {
      importStatus = 'all_imported';
    }

    if (importStatus === 'all_imported') alreadyExistsCount++;
    else if (importStatus === 'partial_missing') partialMissingCount++;
    else newProfilesCount++;
    missingSubAccountsCount += missingAccounts.length;

    const hasCookies =
      fs.existsSync(path.join(pDir, 'Network', 'Cookies')) ||
      fs.existsSync(path.join(pDir, 'Cookies'));
    const fullSz = computeCopySize(pDir, 'full', pDir);
    const loginSz = computeCopySize(pDir, 'login_only', pDir);
    totalSizeBytes += fullSz.totalBytes;
    totalLoginOnlyBytes += loginSz.totalBytes;
    return {
      dirName,
      relPath,
      sourceKey,
      localStateDir,
      displayName,
      email,
      accounts,
      accountCount,
      accountDetails,
      existingAccounts,
      missingAccounts,
      importedFolderSlots,
      importStatus,
      hasCookies,
      sizeBytes: fullSz.totalBytes,
      fileCount: fullSz.fileCount,
      loginOnlySizeBytes: loginSz.totalBytes,
      loginOnlyFileCount: loginSz.fileCount
    };
  });

  return {
    found: profiles.length > 0,
    sourceMode: isCustom ? 'custom' : 'system',
    sourcePath: userDataDir,
    userDataDir,
    isLocked,
    totalSizeBytes,
    totalLoginOnlyBytes,
    multiAccountCount,
    alreadyExistsCount,
    partialMissingCount,
    newProfilesCount,
    missingSubAccountsCount,
    profiles,
    pendingJob: getImportJobSnapshot()
  };
}

function collectFilesToCopy(srcDir, dstDir, out, copyMode, baseDir) {
  const mode = copyMode === 'login_only' ? 'login_only' : 'full';
  const root = baseDir || srcDir;
  let entries = [];
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (SKIP_COPY_NAMES.has(ent.name) || ent.name.endsWith('.vp_part')) continue;
    if (ent.isSymbolicLink()) continue;
    const src = path.join(srcDir, ent.name);
    const dst = path.join(dstDir, ent.name);
    const relPosix = path.relative(root, src).split(path.sep).join('/');
    if (!shouldIncludeForCopyMode(relPosix, ent.isDirectory(), mode)) continue;
    try {
      if (ent.isDirectory()) {
        collectFilesToCopy(src, dst, out, mode, root);
      } else if (ent.isFile()) {
        const stat = fs.statSync(src);
        out.push({ src, dst, size: stat.size });
      }
    } catch {}
  }
}

function isProfileSlotOccupied(idx, st) {
  const dir = getProfileDir(idx);
  const meta = st.profiles[String(idx)] || {};
  if (meta.email || meta.manualStatus === 'signed_in') return true;
  if (getCookiesFileInfo(dir).size > 0) return true;
  if (fs.existsSync(path.join(dir, 'Default', 'Preferences'))) return true;
  return false;
}

// Persistent, resumable background Chrome import job state
let activeImportJob = null;
let importRunning = false;
let importCancelRequested = false;
let importRunStartedAt = 0;
let importRunCopiedBytes = 0;
let lastJobSaveAt = 0;

function loadImportJobFromDisk() {
  try {
    if (!fs.existsSync(IMPORT_JOB_FILE)) return null;
    const parsed = JSON.parse(fs.readFileSync(IMPORT_JOB_FILE, 'utf8'));
    if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) return null;
    // If previous process died mid-run (e.g. PC switched off), mark safely as paused so user can resume
    if (parsed.status === 'running' && !importRunning) {
      parsed.status = 'paused';
      for (const it of parsed.items) {
        if (it.status === 'copying') it.status = 'paused';
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveImportJobToDisk(job, force) {
  if (!job) return;
  const now = Date.now();
  if (!force && now - lastJobSaveAt < 900) return;
  lastJobSaveAt = now;
  job.updatedAt = new Date().toISOString();
  const tmp = IMPORT_JOB_FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(job, null, 2), 'utf8');
    fs.renameSync(tmp, IMPORT_JOB_FILE);
  } catch {}
}

function discardImportJob() {
  if (importRunning) return { ok: false, error: 'Stop the active copy before dismissing it.' };
  activeImportJob = null;
  try { if (fs.existsSync(IMPORT_JOB_FILE)) fs.unlinkSync(IMPORT_JOB_FILE); } catch {}
  const cachedLoc = proxy ? (proxyCheckCache.get(proxyKey(proxy)) || null) : null;
  const proxyLabel = proxy
    ? (String(proxy.scheme || 'http').toUpperCase() + '://' + proxy.host + ':' + proxy.port)
    : 'Direct (no proxy assigned)';
  return { ok: true, proxied: Boolean(proxy), relayPort, proxyLabel, location: cachedLoc };
}

function getImportJobSnapshot() {
  const job = activeImportJob || loadImportJobFromDisk();
  if (!job) {
    return { exists: false, running: false, resumable: false, status: 'idle', items: [], overall: null };
  }
  const now = Date.now();
  const elapsedSec = importRunning && importRunStartedAt ? Math.max(0.25, (now - importRunStartedAt) / 1000) : 0;
  const speedBps = importRunning && importRunCopiedBytes > 0 ? Math.round(importRunCopiedBytes / elapsedSec) : 0;

  let totalBytes = 0;
  let copiedBytes = 0;
  let completedFolders = 0;

  const items = job.items.map((it) => {
    const t = Math.max(0, Number(it.totalBytes) || 0);
    const c = Math.min(t || Number(it.copiedBytes) || 0, Math.max(0, Number(it.copiedBytes) || 0));
    totalBytes += t;
    copiedBytes += c;
    if (it.status === 'done') completedFolders++;
    const pct = t > 0 ? Math.min(100, Math.round((c / t) * 100)) : (it.status === 'done' ? 100 : 0);
    const remain = Math.max(0, t - c);
    const etaSec = it.status === 'done' ? 0 : (speedBps > 0 && remain > 0 ? Math.ceil(remain / speedBps) : null);
    return {
      dirName: it.dirName,
      displayName: it.displayName,
      email: it.email || '',
      accounts: Array.isArray(it.accounts) ? it.accounts : [],
      accountCount: Number(it.accountCount) || (Array.isArray(it.accounts) ? it.accounts.length : 0),
      subTargets: Array.isArray(it.subTargets) ? it.subTargets : [],
      toIndex: it.toIndex,
      status: it.status,
      totalBytes: t,
      copiedBytes: c,
      percent: pct,
      etaSec,
      fileCount: Number(it.fileCount) || 0,
      copiedFiles: Number(it.copiedFiles) || 0,
      skippedFiles: Number(it.skippedFiles) || 0,
      error: it.error || ''
    };
  });

  const overallPct = totalBytes > 0 ? Math.min(100, Math.round((copiedBytes / totalBytes) * 100)) : (job.status === 'done' ? 100 : 0);
  const overallRemain = Math.max(0, totalBytes - copiedBytes);
  const overallEta = job.status === 'done' ? 0 : (speedBps > 0 && overallRemain > 0 ? Math.ceil(overallRemain / speedBps) : null);
  const hasIncomplete = items.some(it => it.status !== 'done');

  return {
    exists: true,
    id: job.id,
    copyMode: job.copyMode === 'full' ? 'full' : 'login_only',
    splitSubAccounts: Boolean(job.splitSubAccounts),
    running: importRunning,
    resumable: !importRunning && hasIncomplete && job.status !== 'done',
    status: importRunning ? 'running' : job.status,
    userDataDir: job.userDataDir || '',
    isLocked: Boolean(job.isLocked),
    skippedLimit: Number(job.skippedLimit) || 0,
    error: job.error || '',
    overall: {
      totalBytes,
      copiedBytes,
      percent: overallPct,
      speedBytesPerSec: speedBps,
      etaSec: overallEta,
      completedFolders,
      totalFolders: items.length
    },
    items
  };
}

function cloneProfileLoginDirectorySync(srcRoot, dstRoot) {
  fs.mkdirSync(dstRoot, { recursive: true });
  const srcLocalState = path.join(srcRoot, 'Local State');
  if (fs.existsSync(srcLocalState)) {
    try { fs.copyFileSync(srcLocalState, path.join(dstRoot, 'Local State')); } catch {}
  }
  const srcDef = path.join(srcRoot, 'Default');
  const dstDef = path.join(dstRoot, 'Default');
  fs.mkdirSync(dstDef, { recursive: true });
  const files = [];
  collectFilesToCopy(srcDef, dstDef, files, 'login_only', srcDef);
  for (const f of files) {
    try {
      fs.mkdirSync(path.dirname(f.dst), { recursive: true });
      fs.copyFileSync(f.src, f.dst);
    } catch {}
  }
}

function scanExistingProfilesSubAccounts() {
  const st = loadState();
  const existingIndex = collectExistingImportedAccountsIndex(st);
  const profiles = [];
  let unsplitCount = 0;
  let totalMissingSubAccounts = 0;

  for (let i = 1; i <= st.profileCount; i++) {
    const dir = getProfileDir(i);
    if (!fs.existsSync(dir)) continue;
    const meta = (st.profiles && st.profiles[String(i)]) || {};
    const prefInfo = detectAccountFromPreferences(dir);

    const acctMap = new Map();
    const pushAcct = (v) => {
      const s = String(v || '').trim();
      if (s && !acctMap.has(s.toLowerCase())) acctMap.set(s.toLowerCase(), s);
    };
    if (meta.primaryAccount) pushAcct(meta.primaryAccount);
    if (prefInfo && Array.isArray(prefInfo.accounts)) prefInfo.accounts.forEach(pushAcct);
    if (Array.isArray(meta.accounts)) meta.accounts.forEach(pushAcct);
    if (prefInfo && prefInfo.email) pushAcct(prefInfo.email);
    if (meta.email) pushAcct(meta.email);

    const allDetected = Array.from(acctMap.values());
    if (allDetected.length === 0) continue;

    const slotOwnerEmail = meta.primaryAccount || meta.email || allDetected[0] || '';
    const accountDetails = allDetected.map((acctEmail) => {
      const key = acctEmail.toLowerCase();
      const existingSlots = existingIndex.ownedByEmail[key] || [];
      return {
        email: acctEmail,
        existingSlots,
        isOwnerOfThisSlot: slotOwnerEmail.toLowerCase() === key,
        isMissing: existingSlots.length === 0
      };
    });

    const missingAccounts = accountDetails.filter(a => a.isMissing).map(a => a.email);
    if (missingAccounts.length > 0) {
      unsplitCount++;
      totalMissingSubAccounts += missingAccounts.length;
    }

    profiles.push({
      index: i,
      displayName: String(meta.customName || '').trim() || ('Profile ' + i),
      ownerEmail: slotOwnerEmail,
      isOpen: runningProcs.has(i),
      allDetected,
      accountDetails,
      missingAccounts,
      alreadySeparatedCount: accountDetails.length - missingAccounts.length,
      needsSeparation: missingAccounts.length > 0
    });
  }

  return {
    scannedProfiles: profiles.length,
    unsplitCount,
    totalMissingSubAccounts,
    profiles: profiles.filter(p => p.allDetected.length > 1 || p.needsSeparation)
  };
}

function splitMissingSubAccountsInProfiles(requestedIndices) {
  const st = loadState();
  const scan = scanExistingProfilesSubAccounts();
  const allowedSet = Array.isArray(requestedIndices) && requestedIndices.length > 0
    ? new Set(requestedIndices.map(n => Number(n)).filter(n => Number.isInteger(n) && n >= 1))
    : null;

  const targets = scan.profiles.filter(p => p.needsSeparation && (!allowedSet || allowedSet.has(p.index)));
  if (targets.length === 0) {
    return { ok: false, statusCode: 400, error: 'All detected sub-accounts already have their own separate profile slots.' };
  }

  const createdSlots = [];
  const skippedOpen = [];
  const assignedLower = new Set(Object.keys(collectExistingImportedAccountsIndex(st).ownedByEmail));

  for (const prof of targets) {
    if (runningProcs.has(prof.index)) {
      skippedOpen.push(prof.index);
      continue;
    }
    const dir = getProfileDir(prof.index);
    const prevMeta = st.profiles[String(prof.index)] || {};
    const baseLabel = String(prevMeta.customName || '').trim() || ('Profile ' + prof.index);
    const ownerEmail = prof.ownerEmail || prof.allDetected[0];

    if (!prevMeta.primaryAccount && ownerEmail) {
      st.profiles[String(prof.index)] = {
        ...prevMeta,
        customName: baseLabel.includes('·') ? baseLabel : (baseLabel + ' · ' + ownerEmail.split('@')[0]),
        email: ownerEmail,
        primaryAccount: ownerEmail,
        authuserIndex: Number(prevMeta.authuserIndex) || 0,
        accounts: [ownerEmail],
        splitFrom: prevMeta.splitFrom || ('Profile ' + prof.index + ' (Main)'),
        manualStatus: 'signed_in',
        needsConfirmAfterClose: false
      };
      assignedLower.add(ownerEmail.toLowerCase());
    }

    const nowIso = new Date().toISOString();
    for (const subEmail of prof.missingAccounts) {
      const subKey = subEmail.toLowerCase();
      if (assignedLower.has(subKey)) continue;

      let freeSlot = 0;
      for (let cursor = 1; cursor <= 500; cursor++) {
        if (!isProfileSlotOccupied(cursor, st)) {
          freeSlot = cursor;
          break;
        }
      }
      if (!freeSlot) break;

      const authIdx = Math.max(1, prof.allDetected.findIndex(e => e.toLowerCase() === subKey));
      cloneProfileLoginDirectorySync(dir, getProfileDir(freeSlot));
      st.profiles[String(freeSlot)] = {
        customName: baseLabel.split(' · ')[0] + ' · ' + subEmail.split('@')[0],
        group: prevMeta.group || '',
        presetUrl: prevMeta.presetUrl || '',
        viewModeChoice: prevMeta.viewModeChoice || 'default',
        sourceChromeDir: prevMeta.sourceChromeDir || '',
        note: 'Separated missing sub-account #' + (authIdx + 1) + ' from Profile ' + prof.index + ' (' + subEmail + ')',
        email: subEmail,
        primaryAccount: subEmail,
        authuserIndex: authIdx,
        accounts: [subEmail],
        splitFrom: baseLabel + ' (Profile ' + prof.index + ')',
        manualStatus: 'signed_in',
        needsConfirmAfterClose: false,
        lastClosedAt: nowIso
      };
      if (freeSlot > st.profileCount) st.profileCount = freeSlot;
      assignedLower.add(subKey);
      createdSlots.push({ sourceIndex: prof.index, slot: freeSlot, email: subEmail });
    }
  }

  saveState(st);
  writePerProfileLauncherFiles(st.profileCount);
  return { ok: true, createdCount: createdSlots.length, createdSlots, skippedOpen };
}

function splitProfileAccounts(sourceIdx) {
  if (runningProcs.has(sourceIdx)) {
    return { ok: false, statusCode: 409, error: 'Close Profile ' + sourceIdx + ' first before splitting its sub-accounts.' };
  }
  const st = loadState();
  const dir = getProfileDir(sourceIdx);
  if (!fs.existsSync(dir)) {
    return { ok: false, statusCode: 404, error: 'Profile ' + sourceIdx + ' folder does not exist.' };
  }
  const prevMeta = st.profiles[String(sourceIdx)] || {};
  const existingIndex = collectExistingImportedAccountsIndex(st);
  const prefAccount = detectAccountFromPreferences(dir);
  const acctMap = new Map();
  const pushAcct = (v) => {
    const s = String(v || '').trim();
    if (s && !acctMap.has(s.toLowerCase())) acctMap.set(s.toLowerCase(), s);
  };
  if (prevMeta.primaryAccount) pushAcct(prevMeta.primaryAccount);
  if (prefAccount && Array.isArray(prefAccount.accounts)) prefAccount.accounts.forEach(pushAcct);
  if (Array.isArray(prevMeta.accounts)) prevMeta.accounts.forEach(pushAcct);
  if (prefAccount && prefAccount.email) pushAcct(prefAccount.email);
  if (prevMeta.email) pushAcct(prevMeta.email);
  const accounts = Array.from(acctMap.values());

  if (accounts.length < 2) {
    return { ok: false, statusCode: 400, error: 'Profile ' + sourceIdx + ' only has ' + accounts.length + ' detected Google account(s).' };
  }

  const mainEmail = prevMeta.primaryAccount || accounts[0];
  const missingSubs = accounts.filter((a) => {
    const key = a.toLowerCase();
    if (key === mainEmail.toLowerCase()) return false;
    const owned = existingIndex.ownedByEmail[key] || [];
    return owned.length === 0;
  });

  if (missingSubs.length === 0) {
    return { ok: false, statusCode: 400, error: 'All nested sub-accounts in Profile ' + sourceIdx + ' already exist in their own slots.' };
  }

  const freeSlots = [];
  let cursor = 1;
  while (freeSlots.length < missingSubs.length && cursor <= 500) {
    if (cursor !== sourceIdx && !isProfileSlotOccupied(cursor, st)) {
      freeSlots.push(cursor);
    }
    cursor++;
  }
  if (freeSlots.length < missingSubs.length) {
    return { ok: false, statusCode: 400, error: 'Not enough free slots (max 500) to split all ' + missingSubs.length + ' missing sub-account(s).' };
  }

  const baseLabel = String(prevMeta.customName || '').trim() || ('Profile ' + sourceIdx);
  if (!prevMeta.primaryAccount) {
    st.profiles[String(sourceIdx)] = {
      ...prevMeta,
      customName: baseLabel + ' · ' + mainEmail.split('@')[0],
      email: mainEmail,
      primaryAccount: mainEmail,
      authuserIndex: 0,
      accounts: [mainEmail],
      splitFrom: 'Profile ' + sourceIdx + ' (Main)',
      manualStatus: 'signed_in',
      needsConfirmAfterClose: false
    };
  }

  const createdSlots = [];
  const nowIso = new Date().toISOString();
  for (let k = 0; k < missingSubs.length; k++) {
    const subEmail = missingSubs[k];
    const authIdx = Math.max(1, accounts.findIndex(e => e.toLowerCase() === subEmail.toLowerCase()));
    const slot = freeSlots[k];
    cloneProfileLoginDirectorySync(dir, getProfileDir(slot));
    st.profiles[String(slot)] = {
      customName: baseLabel.split(' · ')[0] + ' · ' + subEmail.split('@')[0],
      group: prevMeta.group || '',
      presetUrl: prevMeta.presetUrl || '',
      viewModeChoice: prevMeta.viewModeChoice || 'default',
      sourceChromeDir: prevMeta.sourceChromeDir || '',
      note: 'Split missing sub-account #' + (authIdx + 1) + ' from ' + baseLabel + ' (' + subEmail + ')',
      email: subEmail,
      primaryAccount: subEmail,
      authuserIndex: authIdx,
      accounts: [subEmail],
      splitFrom: baseLabel + ' (Profile ' + sourceIdx + ')',
      manualStatus: 'signed_in',
      needsConfirmAfterClose: false,
      lastClosedAt: nowIso
    };
    if (slot > st.profileCount) st.profileCount = slot;
    createdSlots.push({ slot, email: subEmail });
  }

  saveState(st);
  writePerProfileLauncherFiles(st.profileCount);
  return { ok: true, sourceIndex: sourceIdx, totalAccounts: accounts.length, createdSlots };
}

function copyFileStreamAtomic(src, dst, expectedSize, onChunk, shouldCancel) {
  return new Promise((resolve, reject) => {
    try {
      if (fs.existsSync(dst)) {
        const st = fs.statSync(dst);
        if (st.size === expectedSize) {
          resolve({ skippedExisting: true, bytes: expectedSize });
          return;
        }
      }
    } catch {}

    const tmp = dst + '.vp_part';
    try { fs.mkdirSync(path.dirname(dst), { recursive: true }); } catch {}
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}

    const rs = fs.createReadStream(src);
    const ws = fs.createWriteStream(tmp);
    let settled = false;
    let written = 0;

    const cleanupFail = (err) => {
      if (settled) return;
      settled = true;
      try { rs.destroy(); } catch {}
      try { ws.destroy(); } catch {}
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      reject(err);
    };

    rs.on('data', (chunk) => {
      if (shouldCancel()) {
        cleanupFail(new Error('CANCELLED'));
        return;
      }
      written += chunk.length;
      if (onChunk) onChunk(chunk.length);
    });

    rs.on('error', cleanupFail);
    ws.on('error', cleanupFail);

    ws.on('finish', () => {
      if (settled) return;
      try {
        fs.renameSync(tmp, dst);
        settled = true;
        resolve({ skippedExisting: false, bytes: written });
      } catch (e) {
        cleanupFail(e);
      }
    });

    rs.pipe(ws);
  });
}

async function runImportJobAsync(job) {
  importRunning = true;
  importCancelRequested = false;
  importRunStartedAt = Date.now();
  importRunCopiedBytes = 0;
  activeImportJob = job;
  job.status = 'running';
  job.error = '';
  saveImportJobToDisk(job, true);

  const rootLocalStateSrc = path.join(job.userDataDir, 'Local State');

  try {
    for (const item of job.items) {
      if (importCancelRequested) {
        job.status = 'paused';
        saveImportJobToDisk(job, true);
        return;
      }
      if (item.status === 'done') continue;

      item.status = 'copying';
      item.error = '';
      item.copiedBytes = 0;
      item.copiedFiles = 0;
      item.skippedFiles = 0;
      item.startedAt = item.startedAt || new Date().toISOString();
      saveImportJobToDisk(job, true);

      const relSub = item.relPath ? String(item.relPath) : item.dirName;
      const srcProfileDir = relSub === '.'
        ? job.userDataDir
        : path.resolve(job.userDataDir, relSub);
      const dstRoot = getProfileDir(item.toIndex);
      const dstDefault = path.join(dstRoot, 'Default');
      fs.mkdirSync(dstDefault, { recursive: true });

      const jobCopyMode = job.copyMode === 'full' ? 'full' : 'login_only';
      const files = [];
      collectFilesToCopy(srcProfileDir, dstDefault, files, jobCopyMode, srcProfileDir);
      item.fileCount = files.length;
      item.totalBytes = files.reduce((acc, f) => acc + f.size, 0);

      for (const f of files) {
        if (importCancelRequested) {
          item.status = 'paused';
          job.status = 'paused';
          saveImportJobToDisk(job, true);
          return;
        }
        try {
          const r = await copyFileStreamAtomic(
            f.src,
            f.dst,
            f.size,
            (n) => {
              item.copiedBytes += n;
              importRunCopiedBytes += n;
              saveImportJobToDisk(job, false);
            },
            () => importCancelRequested
          );
          if (r.skippedExisting) {
            item.copiedBytes += r.bytes;
          }
          item.copiedFiles++;
        } catch (err) {
          if (err && err.message === 'CANCELLED') {
            item.status = 'paused';
            job.status = 'paused';
            saveImportJobToDisk(job, true);
            return;
          }
          item.skippedFiles++;
        }
        saveImportJobToDisk(job, false);
      }

      const itemLocalStateDir = item.localStateDir || path.dirname(srcProfileDir);
      const candidateLs = [
        path.join(itemLocalStateDir, 'Local State'),
        path.join(path.dirname(srcProfileDir), 'Local State'),
        rootLocalStateSrc
      ].find(p => p && fs.existsSync(p));
      if (candidateLs) {
        try { fs.copyFileSync(candidateLs, path.join(dstRoot, 'Local State')); } catch {}
      }

      const st = loadState();
      const prevMeta = st.profiles[String(item.toIndex)] || {};
      const cookieInfo = getCookiesFileInfo(dstRoot);
      const baseDisplayName = item.displayName && item.displayName !== item.dirName ? item.displayName : ('Chrome ' + item.dirName);
      const subTargets = Array.isArray(item.subTargets) ? item.subTargets : [];
      const primaryTarget = item.primaryTarget || null;
      const shouldSplit = Boolean(job.splitSubAccounts && (primaryTarget || subTargets.length > 0));
      const primaryAcct = primaryTarget ? primaryTarget.email : (shouldSplit && Array.isArray(item.accounts) && item.accounts.length > 0 ? item.accounts[0] : '');
      const primaryAuthIdx = primaryTarget ? (Number(primaryTarget.authuserIndex) || 0) : 0;
      const srcOriginLabel = job.sourceMode === 'custom' ? 'Flash/Folder' : 'System Chrome';

      const nextMeta = {
        ...prevMeta,
        sourceChromeDir: item.sourceKey || item.dirName,
        customName: prevMeta.customName || (shouldSplit && primaryAcct ? (baseDisplayName + ' · ' + primaryAcct.split('@')[0]) : baseDisplayName),
        note: prevMeta.note || ('Copied safely from ' + srcOriginLabel + ' (' + (item.relPath || item.dirName) + ' · ' + (jobCopyMode === 'login_only' ? 'Login-Only' : 'Full') + ')')
      };
      if (shouldSplit && primaryAcct) {
        nextMeta.email = primaryAcct;
        nextMeta.primaryAccount = primaryAcct;
        nextMeta.authuserIndex = primaryAuthIdx;
        nextMeta.accounts = [primaryAcct];
        nextMeta.splitFrom = item.dirName + (primaryAuthIdx === 0 ? ' (Main)' : ' (Missing Sub #' + (primaryAuthIdx + 1) + ')');
      } else {
        if (item.email) nextMeta.email = item.email;
        if (Array.isArray(item.accounts) && item.accounts.length > 0) nextMeta.accounts = item.accounts;
      }
      if (item.hasCookies && cookieInfo.size >= 28672) {
        nextMeta.lastClosedAt = new Date().toISOString();
      }
      st.profiles[String(item.toIndex)] = nextMeta;
      if (item.toIndex > st.profileCount) st.profileCount = item.toIndex;

      if (shouldSplit) {
        const nowIso = new Date().toISOString();
        for (const sub of subTargets) {
          if (!sub || !sub.toIndex || !sub.email) continue;
          cloneProfileLoginDirectorySync(dstRoot, getProfileDir(sub.toIndex));
          st.profiles[String(sub.toIndex)] = {
            sourceChromeDir: item.sourceKey || item.dirName,
            customName: baseDisplayName + ' · ' + sub.email.split('@')[0],
            note: 'Sub-account #' + ((Number(sub.authuserIndex) || 0) + 1) + ' from ' + item.dirName + ' (' + sub.email + ')',
            email: sub.email,
            primaryAccount: sub.email,
            authuserIndex: Number(sub.authuserIndex) || 0,
            accounts: [sub.email],
            splitFrom: item.dirName + ' (Profile ' + item.toIndex + ')',
            manualStatus: 'signed_in',
            lastClosedAt: nowIso
          };
          if (sub.toIndex > st.profileCount) st.profileCount = sub.toIndex;
        }
      }

      saveState(st);
      writePerProfileLauncherFiles(st.profileCount);

      item.copiedBytes = item.totalBytes;
      item.status = 'done';
      item.finishedAt = new Date().toISOString();
      saveImportJobToDisk(job, true);
    }

    job.status = 'done';
    saveImportJobToDisk(job, true);
  } catch (e) {
    job.status = 'error';
    job.error = (e && e.message) ? e.message : 'Copy stopped unexpectedly.';
    saveImportJobToDisk(job, true);
  } finally {
    importRunning = false;
    importCancelRequested = false;
  }
}

function startOrResumeSystemChromeImport(requestedDirNames, resume, copyMode, splitSubAccounts, skipDuplicates, customSourceDir) {
  if (importRunning) {
    return { ok: false, statusCode: 409, error: 'A Chrome profile copy is already running.' };
  }

  if (resume) {
    const saved = activeImportJob || loadImportJobFromDisk();
    if (!saved || !saved.items.some(it => it.status !== 'done')) {
      return { ok: false, statusCode: 400, error: 'No unfinished Chrome copy found to resume.' };
    }
    runImportJobAsync(saved);
    return { ok: true, started: true, resumed: true, job: getImportJobSnapshot() };
  }

  const normalizedMode = copyMode === 'full' ? 'full' : 'login_only';
  const wantSplit = Boolean(splitSubAccounts);
  const avoidDupes = skipDuplicates === undefined ? true : Boolean(skipDuplicates);
  const info = listSystemChromeProfiles(customSourceDir);
  if (!info.found) {
    return {
      ok: false,
      statusCode: 400,
      error: info.error || (info.sourceMode === 'custom'
        ? 'No Chrome or portable profile folders found inside: ' + info.userDataDir
        : 'No System Chrome profile folder found on this computer.')
    };
  }

  const requestedList = Array.isArray(requestedDirNames)
    ? requestedDirNames
        .map(x => String(x || '').trim())
        .filter(x => x && !x.includes('..') && !path.isAbsolute(x))
    : [];
  const allowedSet = requestedList.length > 0 ? new Set(requestedList) : null;

  const chosen = allowedSet
    ? info.profiles.filter(p => allowedSet.has(p.sourceKey) || allowedSet.has(p.dirName))
    : info.profiles;

  if (chosen.length === 0) {
    return { ok: false, statusCode: 400, error: 'No Chrome profiles selected to copy.' };
  }

  const st = loadState();
  const reserved = new Set();
  const allocNextFreeSlot = () => {
    for (let s = 1; s <= 500; s++) {
      if (!reserved.has(s) && !isProfileSlotOccupied(s, st)) {
        reserved.add(s);
        return s;
      }
    }
    return 0;
  };

  const items = [];
  let skippedLimit = 0;
  let skippedDuplicates = 0;

  for (const prof of chosen) {
    if (avoidDupes && prof.importStatus === 'all_imported') {
      skippedDuplicates++;
      continue;
    }

    const allAccts = Array.isArray(prof.accounts) ? prof.accounts : [];
    const targetAccts = (avoidDupes && Array.isArray(prof.missingAccounts) && prof.missingAccounts.length > 0)
      ? prof.missingAccounts
      : allAccts;

    const primarySlot = allocNextFreeSlot();
    if (!primarySlot) {
      skippedLimit++;
      continue;
    }

    let primaryTarget = null;
    const subTargets = [];
    if (wantSplit && targetAccts.length > 0) {
      const firstEmail = targetAccts[0];
      const firstIdx = Math.max(0, allAccts.findIndex(e => e.toLowerCase() === firstEmail.toLowerCase()));
      primaryTarget = { email: firstEmail, authuserIndex: firstIdx };
      for (let k = 1; k < targetAccts.length; k++) {
        const subEmail = targetAccts[k];
        const subIdx = Math.max(k, allAccts.findIndex(e => e.toLowerCase() === subEmail.toLowerCase()));
        const subSlot = allocNextFreeSlot();
        if (!subSlot) {
          skippedLimit++;
          break;
        }
        subTargets.push({ email: subEmail, authuserIndex: subIdx, toIndex: subSlot });
      }
    }

    const bytesForMode = normalizedMode === 'login_only' ? (prof.loginOnlySizeBytes || 0) : (prof.sizeBytes || 0);
    const filesForMode = normalizedMode === 'login_only' ? (prof.loginOnlyFileCount || 0) : (prof.fileCount || 0);
    items.push({
      dirName: prof.dirName,
      relPath: prof.relPath || prof.dirName,
      sourceKey: prof.sourceKey || prof.dirName,
      localStateDir: prof.localStateDir || info.userDataDir,
      displayName: prof.displayName,
      email: primaryTarget ? primaryTarget.email : (prof.email || ''),
      accounts: allAccts,
      accountCount: Number(prof.accountCount) || 0,
      primaryTarget,
      subTargets,
      hasCookies: Boolean(prof.hasCookies),
      toIndex: primarySlot,
      status: 'pending',
      totalBytes: bytesForMode,
      copiedBytes: 0,
      fileCount: filesForMode,
      copiedFiles: 0,
      skippedFiles: 0,
      error: ''
    });
  }

  if (items.length === 0) {
    if (skippedDuplicates > 0) {
      return { ok: false, statusCode: 400, error: 'All selected profiles are already imported (0 missing accounts found to copy).' };
    }
    return { ok: false, statusCode: 400, error: 'All 500 profile slots are already full.' };
  }

  const job = {
    id: 'imp_' + Date.now(),
    sourceMode: info.sourceMode || 'system',
    copyMode: normalizedMode,
    splitSubAccounts: wantSplit,
    skipDuplicates: avoidDupes,
    skippedDuplicates,
    userDataDir: info.userDataDir,
    isLocked: info.isLocked,
    skippedLimit,
    status: 'running',
    error: '',
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items
  };

  runImportJobAsync(job);
  return { ok: true, started: true, resumed: false, skippedDuplicates, job: getImportJobSnapshot() };
}

const VIEW_MODES = {
  desktop: {
    label: 'Desktop',
    ua: '',
    sizeWatch: '640,480',
    sizeSignIn: '960,720',
    mobileHost: false
  },
  android: {
    label: 'Android',
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    sizeWatch: '412,915',
    sizeSignIn: '412,915',
    mobileHost: true
  },
  iphone: {
    label: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    sizeWatch: '390,844',
    sizeSignIn: '390,844',
    mobileHost: true
  }
};

function resolveViewMode(meta, state) {
  const choice = ['default', 'desktop', 'android', 'iphone'].includes(meta.viewModeChoice) ? meta.viewModeChoice : 'default';
  const effective = choice === 'default' ? (state.defaultViewMode || 'desktop') : choice;
  return { choice, effective: VIEW_MODES[effective] ? effective : 'desktop' };
}

function getDirSizeBytes(dirPath) {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dirPath, ent.name);
      if (ent.isDirectory()) total += getDirSizeBytes(full);
      else if (ent.isFile()) {
        try { total += fs.statSync(full).size; } catch {}
      }
    }
  } catch {}
  return total;
}

function getSafeCachePaths(dir) {
  return [
    path.join(dir, 'Default', 'Cache'),
    path.join(dir, 'Default', 'Code Cache'),
    path.join(dir, 'Default', 'GPUCache'),
    path.join(dir, 'Default', 'Media Cache'),
    path.join(dir, 'Default', 'DawnCache'),
    path.join(dir, 'Default', 'DawnWebGPUCache'),
    path.join(dir, 'Default', 'Service Worker', 'CacheStorage'),
    path.join(dir, 'Default', 'Service Worker', 'ScriptCache'),
    path.join(dir, 'ShaderCache'),
    path.join(dir, 'GrShaderCache'),
    path.join(dir, 'Crashpad'),
    path.join(dir, 'BrowserMetrics'),
    path.join(dir, 'component_crx_cache')
  ];
}

// Extension & unnecessary Chrome bloat — NEVER includes Cookies, Network/, Preferences,
// Local Storage, Session Storage, Login Data, Web Data, Trust Tokens, GCM Store, or Local State.
function getHeavyBloatPaths(dir) {
  return [
    { key: 'ext', p: path.join(dir, 'Default', 'Extensions') },
    { key: 'ext', p: path.join(dir, 'Default', 'Extension State') },
    { key: 'ext', p: path.join(dir, 'Default', 'Extension Rules') },
    { key: 'ext', p: path.join(dir, 'Default', 'Extension Scripts') },
    { key: 'ext', p: path.join(dir, 'Default', 'Local Extension Settings') },
    { key: 'ext', p: path.join(dir, 'Default', 'Sync Extension Settings') },
    { key: 'ext', p: path.join(dir, 'Default', 'Managed Extension Settings') },
    { key: 'ext', p: path.join(dir, 'Default', 'Extension Cookies') },
    { key: 'ext', p: path.join(dir, 'Default', 'Extension Cookies-journal') },
    { key: 'ext', p: path.join(dir, 'Default', 'DNR Extension Rules') },
    { key: 'bloat', p: path.join(dir, 'Default', 'File System') },
    { key: 'bloat', p: path.join(dir, 'Default', 'blob_storage') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Storage') },
    { key: 'bloat', p: path.join(dir, 'Default', 'WebStorage') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Service Worker') },
    { key: 'bloat', p: path.join(dir, 'Default', 'History') },
    { key: 'bloat', p: path.join(dir, 'Default', 'History-journal') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Top Sites') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Top Sites-journal') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Visited Links') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Thumbnails') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Sessions') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Safe Browsing Cookies') },
    { key: 'bloat', p: path.join(dir, 'Default', 'Safe Browsing Cookies-journal') },
    { key: 'bloat', p: path.join(dir, 'Default', 'OptimizationGuidePredictionModels') },
    { key: 'bloat', p: path.join(dir, 'OptimizationGuidePredictionModels') },
    { key: 'bloat', p: path.join(dir, 'Safe Browsing') },
    { key: 'bloat', p: path.join(dir, 'WidevineCdm') }
  ];
}

// Deletes ONLY temporary cache directories — NEVER touches Cookies, Login Data, Preferences, Local Storage, Session Storage, or IndexedDB
// Safely deletes cache even while playing (safely skipping any temporarily locked file handle without crashing)
function clearProfileCacheOnly(idx) {
  const isRunning = runningProcs.has(idx);
  const dir = getProfileDir(idx);
  const safeCacheDirs = getSafeCachePaths(dir);
  let freedBytes = 0;
  for (const target of safeCacheDirs) {
    if (!fs.existsSync(target)) continue;
    try {
      if (isRunning) {
        const deleteDirSafe = (p) => {
          let b = 0;
          try {
            const items = fs.readdirSync(p, { withFileTypes: true });
            for (const it of items) {
              const full = path.join(p, it.name);
              try {
                if (it.isDirectory()) {
                  b += deleteDirSafe(full);
                  try { fs.rmdirSync(full); } catch {}
                } else if (it.isFile()) {
                  try {
                    const sz = fs.statSync(full).size;
                    fs.unlinkSync(full);
                    b += sz;
                  } catch {}
                }
              } catch {}
            }
          } catch {}
          return b;
        };
        freedBytes += deleteDirSafe(target);
      } else {
        const sz = getDirSizeBytes(target);
        freedBytes += sz;
        try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
      }
    } catch {}
  }
  const prev = diskSizeCache.get(idx);
  if (prev) {
    diskSizeCache.set(idx, {
      totalBytes: Math.max(0, prev.totalBytes - freedBytes),
      cacheBytes: 0,
      checkedAt: new Date().toISOString()
    });
  }
  return { skipped: false, freedBytes, wasLive: isRunning };
}

function getPathSizeSafe(targetPath) {
  try {
    if (!fs.existsSync(targetPath)) return 0;
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) return 0;
    if (st.isDirectory()) return getDirSizeBytes(targetPath);
    if (st.isFile()) return st.size;
  } catch {}
  return 0;
}

function scanProfilesCleanup() {
  const st = loadState();
  let totalBytes = 0;
  let cacheBytes = 0;
  let extensionBloatBytes = 0;
  let otherBloatBytes = 0;
  let indexedDbBytes = 0;
  const profiles = [];

  for (let i = 1; i <= st.profileCount; i++) {
    const dir = getProfileDir(i);
    if (!fs.existsSync(dir)) continue;
    const meta = st.profiles[String(i)] || {};
    const displayName = String(meta.customName || '').trim() || ('Profile ' + i);
    const isOpen = runningProcs.has(i);
    const tot = getDirSizeBytes(dir);

    let pCache = 0;
    for (const target of getSafeCachePaths(dir)) {
      pCache += getPathSizeSafe(target);
    }

    let pExt = 0;
    let pOther = 0;
    const swCache = getPathSizeSafe(path.join(dir, 'Default', 'Service Worker', 'CacheStorage')) +
      getPathSizeSafe(path.join(dir, 'Default', 'Service Worker', 'ScriptCache'));

    for (const item of getHeavyBloatPaths(dir)) {
      let sz = getPathSizeSafe(item.p);
      if (sz <= 0) continue;
      if (item.p.endsWith(path.join('Default', 'Service Worker'))) {
        sz = Math.max(0, sz - swCache);
      }
      if (item.key === 'ext') pExt += sz;
      else pOther += sz;
    }

    const pIdb = getPathSizeSafe(path.join(dir, 'Default', 'IndexedDB'));
    totalBytes += tot;
    cacheBytes += pCache;
    extensionBloatBytes += pExt;
    otherBloatBytes += pOther;
    indexedDbBytes += pIdb;

    if (tot > 0) {
      profiles.push({
        index: i,
        displayName,
        email: meta.primaryAccount || meta.email || '',
        isOpen,
        totalBytes: tot,
        cacheBytes: pCache,
        extensionBloatBytes: pExt,
        otherBloatBytes: pOther,
        indexedDbBytes: pIdb,
        reclaimSafeBytes: pCache,
        reclaimBloatBytes: pCache + pExt + pOther
      });
    }
  }

  return {
    profileCount: st.profileCount,
    totalBytes,
    cacheBytes,
    extensionBloatBytes,
    otherBloatBytes,
    indexedDbBytes,
    reclaimSafeBytes: cacheBytes,
    reclaimBloatBytes: cacheBytes + extensionBloatBytes + otherBloatBytes,
    autoCleanCacheOnExit: Boolean(st.autoCleanCacheOnExit),
    profiles
  };
}

function runProfilesCleanup(mode, includeIndexedDb, profileIndices) {
  const st = loadState();
  const cleanMode = mode === 'strip_bloat' ? 'strip_bloat' : 'cache_only';
  const stripIdb = Boolean(includeIndexedDb) && cleanMode === 'strip_bloat';
  const targetSet = Array.isArray(profileIndices) && profileIndices.length > 0
    ? new Set(profileIndices.map(n => Number(n)).filter(n => Number.isInteger(n) && n >= 1))
    : null;

  let freedBytes = 0;
  let cleanedProfiles = 0;
  let skippedOpen = 0;

  for (let i = 1; i <= st.profileCount; i++) {
    if (targetSet && !targetSet.has(i)) continue;
    const dir = getProfileDir(i);
    if (!fs.existsSync(dir)) continue;
    if (runningProcs.has(i)) {
      skippedOpen++;
      continue;
    }

    let profFreed = 0;
    for (const target of getSafeCachePaths(dir)) {
      const sz = getPathSizeSafe(target);
      if (sz > 0) {
        profFreed += sz;
        try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
      }
    }

    if (cleanMode === 'strip_bloat') {
      for (const item of getHeavyBloatPaths(dir)) {
        const sz = getPathSizeSafe(item.p);
        if (sz > 0) {
          profFreed += sz;
          try { fs.rmSync(item.p, { recursive: true, force: true }); } catch {}
        }
      }
      if (stripIdb) {
        const idbDir = path.join(dir, 'Default', 'IndexedDB');
        const idbSz = getPathSizeSafe(idbDir);
        if (idbSz > 0) {
          profFreed += idbSz;
          try { fs.rmSync(idbDir, { recursive: true, force: true }); } catch {}
        }
      }
    }

    freedBytes += profFreed;
    cleanedProfiles++;
    computeProfileDiskUsage(i);
  }

  return { ok: true, mode: cleanMode, includeIndexedDb: stripIdb, freedBytes, cleanedProfiles, skippedOpen };
}

function computeProfileDiskUsage(idx) {
  const dir = getProfileDir(idx);
  const totalBytes = getDirSizeBytes(dir);
  let cacheBytes = 0;
  for (const target of getSafeCachePaths(dir)) {
    if (fs.existsSync(target)) cacheBytes += getDirSizeBytes(target);
  }
  const info = { totalBytes, cacheBytes, checkedAt: new Date().toISOString() };
  diskSizeCache.set(idx, info);
  return info;
}

function computeTileGeometry(slotIndex, totalSlots, layout, screenW, screenH, isMobile, customOpts) {
  if (!layout || layout === 'off') return null;
  const topPad = 28;
  const bottomPad = 36;
  const sidePad = 4;
  const gap = 3;
  const usableW = Math.max(640, (Number(screenW) || 1920) - sidePad * 2);
  const usableH = Math.max(400, (Number(screenH) || 1080) - topPad - bottomPad);
  const n = Math.max(1, Number(totalSlots) || (isMobile ? 10 : 4));

  const customW = customOpts && Number(customOpts.customW) > 0 ? Math.max(60, Math.min(1200, Math.round(Number(customOpts.customW)))) : 0;
  const customH = customOpts && Number(customOpts.customH) > 0 ? Math.max(80, Math.min(1400, Math.round(Number(customOpts.customH)))) : 0;

  let cols = 2;
  let rows = 2;
  const explicit = String(layout || '').match(/^(\\d+)x(\\d+)$/);
  if (explicit) {
    cols = Math.max(1, Math.min(30, Number(explicit[1]) || 2));
    rows = Math.max(1, Math.min(20, Number(explicit[2]) || 2));
  } else if (customW > 0) {
    cols = Math.max(1, Math.min(30, Math.floor((usableW + gap) / (customW + gap))));
    rows = Math.max(1, customH > 0 ? Math.floor((usableH + gap) / (customH + gap)) : Math.ceil(n / cols));
  } else if (layout === 'phone_farm_auto' || layout === 'mobile_row' || (layout === 'auto' && isMobile)) {
    if (n === 1) {
      cols = 1; rows = 1;
    } else if (n <= 10) {
      cols = n; rows = 1;
    } else {
      // Pick grid dimensions that fit ALL n mobile windows neatly on 1 screen in portrait phone proportions
      let bestCols = 10;
      let bestRows = Math.ceil(n / 10);
      let bestScore = Infinity;
      for (let c = 2; c <= 26; c++) {
        const r = Math.ceil(n / c);
        if (r > 12) continue;
        const cw = (usableW - gap * (c - 1)) / c;
        const ch = (usableH - gap * (r - 1)) / r;
        const ratio = ch / Math.max(1, cw);
        const waste = (c * r - n) / Math.max(1, n);
        const ratioPenalty = Math.abs(ratio - 1.75) + (cw < 65 ? 4 : 0) + (ch < 95 ? 4 : 0);
        const score = ratioPenalty + waste * 1.4;
        if (score < bestScore) {
          bestScore = score;
          bestCols = c;
          bestRows = r;
        }
      }
      cols = bestCols;
      rows = bestRows;
    }
  } else {
    cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : n <= 16 ? 4 : n <= 25 ? 5 : Math.min(12, Math.ceil(Math.sqrt(n * (usableW / usableH))));
    rows = Math.max(1, Math.ceil(n / cols));
  }

  const slot = Math.max(0, Number(slotIndex) || 0) % (cols * rows);
  const col = slot % cols;
  const row = Math.floor(slot / cols);

  const cellW = customW > 0
    ? customW
    : Math.max(60, Math.floor((usableW - gap * (cols - 1)) / cols));
  const cellH = customH > 0
    ? customH
    : Math.max(85, Math.floor((usableH - gap * (rows - 1)) / rows));

  const finalW = (!explicit && !customW && isMobile && n <= 4) ? Math.min(cellW, 430) : cellW;
  const finalH = (!explicit && !customH && isMobile && n <= 4) ? Math.min(cellH, 860) : cellH;

  return {
    x: sidePad + col * (finalW + gap),
    y: topPad + row * (finalH + gap),
    width: finalW,
    height: finalH,
    cols,
    rows
  };
}

function stopRunningProfile(idx) {
  const info = runningProcs.get(idx);
  if (!info) return { ok: false, message: 'Profile ' + idx + ' is not currently open.' };
  try {
    info.child.kill('SIGTERM');
  } catch {}
  runningProcs.delete(idx);
  closeRelay(idx);
  return { ok: true, index: idx };
}

async function closeAllSequential(delayMs = 400) {
  const openIndices = Array.from(runningProcs.keys());
  let closed = 0;
  for (const idx of openIndices) {
    stopRunningProfile(idx);
    closed++;
    if (delayMs > 0 && closed < openIndices.length) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
  cancelAutoClose();
  return { ok: true, closed, total: openIndices.length };
}

function closeAllSimultaneously() {
  const openIndices = Array.from(runningProcs.keys());
  let closed = 0;
  for (const idx of openIndices) {
    stopRunningProfile(idx);
    closed++;
  }
  cancelAutoClose();
  return { ok: true, closed, total: openIndices.length };
}

function closeAllRunningProfiles() {
  return closeAllSimultaneously().closed;
}

async function controlChromeMedia(idx, action) {
  const port = 9222 + idx;
  const jsExpr = action === 'pause'
    ? "document.querySelectorAll('video, audio').forEach(m => { try { m.pause(); } catch {} }); true;"
    : "document.querySelectorAll('video, audio').forEach(m => { try { m.play(); } catch {} }); true;";
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok, msg) => {
      if (done) return;
      done = true;
      resolve({ ok, index: idx, action, message: msg });
    };
    const t = setTimeout(() => finish(false, 'Debug port timeout'), 1800);
    const req = http.get('http://127.0.0.1:' + port + '/json', { timeout: 1500 }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const targets = JSON.parse(data);
          const page = Array.isArray(targets) ? targets.find(x => x.type === 'page' && x.webSocketDebuggerUrl) : null;
          if (!page || !page.webSocketDebuggerUrl) {
            clearTimeout(t);
            return finish(false, 'No active page found in Chrome');
          }
          if (typeof WebSocket === 'function') {
            const ws = new WebSocket(page.webSocketDebuggerUrl);
            ws.onopen = () => {
              ws.send(JSON.stringify({ id: 101, method: 'Runtime.evaluate', params: { expression: jsExpr } }));
              setTimeout(() => {
                try { ws.close(); } catch {}
                clearTimeout(t);
                finish(true, 'Media ' + action + ' command executed');
              }, 120);
            };
            ws.onerror = () => { clearTimeout(t); finish(false, 'WebSocket failed'); };
          } else {
            clearTimeout(t);
            finish(false, 'WebSocket not available');
          }
        } catch (e) {
          clearTimeout(t);
          finish(false, e.message);
        }
      });
    });
    req.on('error', () => {
      clearTimeout(t);
      finish(false, 'Port ' + port + ' not open');
    });
  });
}

function cancelAutoClose() {
  if (autoCloseTimer) {
    clearTimeout(autoCloseTimer);
    autoCloseTimer = null;
  }
  autoCloseEndsAt = 0;
}

function scheduleAutoClose(minutes) {
  cancelAutoClose();
  const mins = Math.max(1, Math.min(1440, Number(minutes) || 0));
  if (!mins) return 0;
  autoCloseEndsAt = Date.now() + mins * 60000;
  autoCloseTimer = setTimeout(() => {
    closeAllRunningProfiles();
  }, mins * 60000);
  if (autoCloseTimer.unref) autoCloseTimer.unref();
  return autoCloseEndsAt;
}

function getGroupColor(name, state) {
  if (!name) return '';
  if (state.groupColors && state.groupColors[name]) return state.groupColors[name];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return GROUP_COLOR_PALETTE[Math.abs(hash) % GROUP_COLOR_PALETTE.length];
}

function formatProxyExportLine(p) {
  const sch = p.autoDetect ? '' : (String(p.scheme || 'http').toLowerCase() + '://');
  if (p.username) {
    return sch + encodeURIComponent(p.username) + ':' + encodeURIComponent(p.password || '') + '@' + p.host + ':' + p.port;
  }
  return sch + p.host + ':' + p.port;
}

function buildProfilesPayload() {
  const state = loadState();
  const proxies = loadProxies();
  const browser = findBrowserExecutable();
  const legacy = detectLegacyProfiles();
  const list = [];
  const groupMap = new Map();
  let activeDeadCount = 0;

  for (let i = 1; i <= state.profileCount; i++) {
    const dir = getProfileDir(i);
    fs.mkdirSync(dir, { recursive: true });
    const meta = state.profiles[String(i)] || {};
    const assigned = resolveProxyForProfile(i, meta, proxies, state);
    const viewInfo = resolveViewMode(meta, state);
    const proxy = assigned.proxy;
    const prefAccount = detectAccountFromPreferences(dir);
    const cookieInfo = getCookiesFileInfo(dir);
    const procInfo = runningProcs.get(i);
    const isOpen = Boolean(procInfo);

    let status = 'not_signed_in';
    let accounts = [];
    if (meta.primaryAccount) {
      accounts = [String(meta.primaryAccount).trim()];
    } else {
      const acctMap = new Map();
      const pushAcct = (v) => {
        const s = String(v || '').trim();
        if (s && !acctMap.has(s.toLowerCase())) acctMap.set(s.toLowerCase(), s);
      };
      if (prefAccount && Array.isArray(prefAccount.accounts)) prefAccount.accounts.forEach(pushAcct);
      if (Array.isArray(meta.accounts)) meta.accounts.forEach(pushAcct);
      if (prefAccount && prefAccount.email) pushAcct(prefAccount.email);
      if (meta.email) pushAcct(meta.email);
      accounts = Array.from(acctMap.values());
    }
    const detectedEmail = accounts[0] || '';

    if (isOpen) {
      status = 'open';
    } else if (meta.manualStatus === 'signed_in' || Boolean(prefAccount) || Boolean(meta.primaryAccount)) {
      status = 'signed_in';
    } else if (meta.manualStatus === 'not_signed_in') {
      status = 'not_signed_in';
    } else if (meta.needsConfirmAfterClose) {
      status = 'confirm';
    } else if (cookieInfo.size >= 28672 && meta.lastClosedAt) {
      status = 'signed_in';
    }

    const currentSig = proxyKey(proxy);
    const proxyChangedWhileOpen = isOpen && procInfo && procInfo.proxySig !== currentSig;
    const viewChangedWhileOpen = isOpen && procInfo && procInfo.viewMode !== viewInfo.effective;
    const location = proxyCheckCache.get(currentSig) || null;
    const isDeadProxy = Boolean(proxy && location && !location.ok);
    if (isDeadProxy && (status === 'signed_in' || isOpen)) activeDeadCount++;

    const customName = String(meta.customName || '').trim();
    const group = String(meta.group || '').trim();
    const groupColor = group ? getGroupColor(group, state) : '';
    const note = String(meta.note || '');
    const presetUrl = String(meta.presetUrl || '').trim();
    const diskSize = diskSizeCache.get(i) || null;

    if (group) {
      const g = groupMap.get(group) || { name: group, color: groupColor, count: 0, openCount: 0, signedInCount: 0 };
      g.count++;
      if (isOpen) g.openCount++;
      if (status === 'signed_in' || Boolean(prefAccount) || Boolean(meta.primaryAccount)) g.signedInCount++;
      groupMap.set(group, g);
    }

    const relayInfo = activeRelays.get(i);
    const isLeaking = Boolean(
      isOpen && (
        (!proxy && proxies.length > 0) ||
        (assigned.choice === 'direct' && proxies.length > 0) ||
        (location && location.ok && hostPublicIp && location.ip === hostPublicIp.ip)
      )
    );
    const leakIp = isLeaking
      ? (location && location.ok ? location.ip : (hostPublicIp ? hostPublicIp.ip : 'Real Host IP'))
      : '';
    const leakCountry = isLeaking
      ? (location && location.ok ? (location.country || location.countryCode || '') : (hostPublicIp ? (hostPublicIp.country || hostPublicIp.countryCode) : 'Local Network'))
      : '';

    list.push({
      index: i,
      name: 'Profile ' + i,
      customName,
      displayName: customName || ('Profile ' + i),
      group,
      groupColor,
      note,
      presetUrl,
      diskSize,
      folder: dir,
      status,
      isOpen,
      isDeadProxy,
      isLeaking,
      leakIp,
      leakCountry,
      relayStatus: relayInfo && relayInfo.stats
        ? { active: true, port: relayInfo.port, ...relayInfo.stats }
        : null,
      email: detectedEmail,
      accounts,
      accountCount: accounts.length,
      multiAccount: accounts.length > 1,
      isSplitSubAccount: Boolean(meta.splitFrom),
      splitFrom: meta.splitFrom || '',
      authuserIndex: Number(meta.authuserIndex) || 0,
      needsConfirm: Boolean(meta.needsConfirmAfterClose && !isOpen && status !== 'signed_in'),
      lastClosedAt: meta.lastClosedAt || null,
      proxyChoice: assigned.choice,
      resolvedProxyIndex: assigned.resolvedIndex,
      proxyChangedWhileOpen,
      viewModeChoice: viewInfo.choice,
      effectiveViewMode: viewInfo.effective,
      viewChangedWhileOpen,
      location,
      proxy: proxy
        ? {
            scheme: proxy.autoDetect ? 'AUTO' : String(proxy.scheme || 'http').toUpperCase(),
            host: proxy.host,
            port: proxy.port,
            hasAuth: Boolean(proxy.username),
            autoDetect: Boolean(proxy.autoDetect)
          }
        : null
    });
  }

  let aliveCount = 0;
  let deadCount = 0;
  let ytOkCount = 0;
  let ytFlaggedCount = 0;
  let uncheckedCount = 0;

  const emptyBucket = () => ({ total: 0, alive: 0, dead: 0, ytOk: 0, ytFlagged: 0, unchecked: 0 });
  const byScheme = {
    http: emptyBucket(),
    https: emptyBucket(),
    socks4: emptyBucket(),
    socks5: emptyBucket(),
    auto: emptyBucket()
  };

  const proxySummaries = proxies.map((p, idx) => {
    const loc = proxyCheckCache.get(proxyKey(p)) || null;
    const rawScheme = p.autoDetect ? 'auto' : String(p.scheme || 'http').toLowerCase();
    const bucket = byScheme[rawScheme] || byScheme.http;
    bucket.total++;

    if (!loc) {
      uncheckedCount++;
      bucket.unchecked++;
    } else if (loc.ok) {
      aliveCount++;
      bucket.alive++;
      if (loc.youtube && loc.youtube.status === 'ok') {
        ytOkCount++;
        bucket.ytOk++;
      } else if (loc.youtube && loc.youtube.status === 'flagged') {
        ytFlaggedCount++;
        bucket.ytFlagged++;
      }
    } else {
      deadCount++;
      bucket.dead++;
    }
    return {
      index: idx,
      scheme: p.autoDetect ? 'AUTO' : String(p.scheme || 'http').toUpperCase(),
      autoDetect: Boolean(p.autoDetect),
      host: p.host,
      port: p.port,
      hasAuth: Boolean(p.username),
      location: loc
    };
  });

  const groups = Array.from(groupMap.values()).sort((a, b) => a.name.localeCompare(b.name));

  return {
    appRoot: __dirname,
    profileRoot: PROFILE_ROOT,
    launchersDir: LAUNCHERS_DIR,
    portableChromeDir: PORTABLE_CHROME_DIR,
    browserIsPortable: browser.isPortable,
    browserBin: browser.bin,
    platform: process.platform,
    defaultViewMode: state.defaultViewMode,
    launchViewOverride: state.launchViewOverride || '',
    proxyFilterMode: state.proxyFilterMode || 'all_rotate',
    rotateOnLaunch: Boolean(state.rotateOnLaunch),
    portableBasicStore: state.portableBasicStore,
    tileLayout: state.tileLayout || 'auto',
    tileCompactApp: Boolean(state.tileCompactApp),
    tileCustomW: state.tileCustomW || 0,
    tileCustomH: state.tileCustomH || 0,
    mobileScaleFactor: state.mobileScaleFactor || 0,
    autoCleanCacheOnExit: Boolean(state.autoCleanCacheOnExit),
    searchEngine: state.searchEngine || 'google',
    screenWidth: state.screenWidth || 1920,
    screenHeight: state.screenHeight || 1080,
    batchSize: state.batchSize || 5,
    batchDelaySec: state.batchDelaySec,
    staggerDelaySec: state.staggerDelaySec !== undefined ? state.staggerDelaySec : 3,
    launchJob: getLaunchJobSnapshot(),
    autoCloseEndsAt: autoCloseEndsAt && autoCloseEndsAt > Date.now() ? autoCloseEndsAt : 0,
    activeDeadCount,
    hostIp: hostPublicIp ? hostPublicIp.ip : '',
    hostCountry: hostPublicIp ? (hostPublicIp.country || hostPublicIp.countryCode) : '',
    activeLeaksCount: list.filter(p => p.isOpen && p.isLeaking).length,
    groups,
    savedLinks: state.savedLinks || [],
    snippets: state.snippets || [],
    legacyCount: legacy.count,
    legacySampleEmail: legacy.sampleEmail,
    legacyRoot: LEGACY_ROOT,
    profileCount: state.profileCount,
    videoUrl: state.videoUrl,
    proxiesCount: proxies.length,
    proxyStats: {
      total: proxies.length,
      alive: aliveCount,
      dead: deadCount,
      ytOk: ytOkCount,
      ytFlagged: ytFlaggedCount,
      unchecked: uncheckedCount,
      byScheme
    },
    proxies: proxySummaries,
    profiles: list
  };
}

function writePerProfileLauncherFiles(count) {
  const scriptPath = path.join(__dirname, 'server.mjs');
  for (let i = 1; i <= count; i++) {
    const num = String(i).padStart(2, '0');
    if (process.platform === 'win32') {
      const bat = '@echo off\\r\\nnode "' + scriptPath + '" --open-profile=' + i + '\\r\\n';
      fs.writeFileSync(path.join(LAUNCHERS_DIR, 'Open_Profile_' + num + '.bat'), bat, 'utf8');
    } else {
      const sh = '#!/usr/bin/env bash\\nnode "' + scriptPath + '" --open-profile=' + i + '\\n';
      const target = path.join(LAUNCHERS_DIR, 'Open_Profile_' + num + '.sh');
      fs.writeFileSync(target, sh, 'utf8');
      try { fs.chmodSync(target, 0o755); } catch {}
    }
  }
}

function resolveTargetUrl(rawInput, searchEngine) {
  const s = String(rawInput || '').trim();
  if (!s) return 'https://www.youtube.com';
  if (/^https?:\\/\\//i.test(s)) return s;
  if (/^www\\./i.test(s)) return 'https://' + s;
  if (!/\\s/.test(s) && /^[a-zA-Z0-9_-]{11}$/.test(s)) {
    return 'https://www.youtube.com/watch?v=' + s;
  }
  if (!/\\s/.test(s) && (/^@?[a-zA-Z0-9_.-]{3,30}$/.test(s) || s.startsWith('UC') || s.startsWith('channel/'))) {
    const handle = s.startsWith('channel/') ? s : (s.startsWith('UC') ? s : (s.startsWith('@') ? s : ('@' + s)));
    return 'https://www.youtube.com/' + handle;
  }
  if (!/\\s/.test(s) && /^[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+(?::\\d+)?(?:\\/.*)?$/.test(s)) {
    return 'https://' + s;
  }
  const q = encodeURIComponent(s);
  const eng = VALID_SEARCH_ENGINES.includes(searchEngine) ? searchEngine : 'google';
  if (eng === 'youtube') return 'https://www.youtube.com/results?search_query=' + q;
  if (eng === 'bing') return 'https://www.bing.com/search?q=' + q;
  if (eng === 'duckduckgo') return 'https://duckduckgo.com/?q=' + q;
  return 'https://www.google.com/search?q=' + q;
}

function getLaunchJobSnapshot() {
  if (!activeLaunchJob) {
    return { exists: false, running: false, status: 'idle', total: 0, completed: 0, launched: 0, failed: 0, currentIndex: 0, currentName: '', staggerDelaySec: 3 };
  }
  const j = activeLaunchJob;
  return {
    exists: true,
    id: j.id,
    running: j.status === 'running',
    status: j.status,
    total: j.total,
    completed: j.completed,
    launched: j.launched,
    failed: j.failed,
    currentIndex: j.currentIndex,
    currentName: j.currentName,
    staggerDelaySec: j.staggerDelaySec,
    viewModeOverride: j.viewModeOverride || '',
    cols: j.cols || 0,
    rows: j.rows || 0
  };
}

async function sleepInterruptible(ms, shouldStop) {
  const step = 200;
  let left = Math.max(0, Number(ms) || 0);
  while (left > 0) {
    if (shouldStop()) return false;
    const wait = Math.min(step, left);
    await new Promise(r => setTimeout(r, wait));
    left -= wait;
  }
  return !shouldStop();
}

async function runLaunchQueueAsync(targets, opts) {
  launchCancelRequested = false;
  const delaySec = Math.max(0, Math.min(30, Number(opts.staggerDelaySec)));
  const perProfileDelayMs = delaySec * 1000;
  const state = loadState();
  const sampleView = opts.viewModeOverride && ['desktop', 'android', 'iphone'].includes(opts.viewModeOverride)
    ? opts.viewModeOverride
    : (state.defaultViewMode || 'desktop');
  const sampleIsMobile = sampleView === 'android' || sampleView === 'iphone';
  const sampleTile = computeTileGeometry(0, targets.length, opts.tileLayout || state.tileLayout || 'auto', state.screenWidth, state.screenHeight, sampleIsMobile, { customW: state.tileCustomW, customH: state.tileCustomH });

  activeLaunchJob = {
    id: 'lnch_' + Date.now(),
    status: 'running',
    total: targets.length,
    completed: 0,
    launched: 0,
    failed: 0,
    currentIndex: targets[0] ? targets[0].index : 0,
    currentName: targets[0] ? targets[0].displayName : '',
    staggerDelaySec: delaySec,
    viewModeOverride: opts.viewModeOverride || '',
    cols: sampleTile ? sampleTile.cols : 0,
    rows: sampleTile ? sampleTile.rows : 0,
    startedAt: Date.now()
  };

  try {
    for (let i = 0; i < targets.length; i++) {
      if (launchCancelRequested) {
        activeLaunchJob.status = 'stopped';
        return;
      }
      const t = targets[i];
      activeLaunchJob.currentIndex = t.index;
      activeLaunchJob.currentName = t.displayName || ('Profile ' + t.index);
      const perTargetUrl = opts.videoUrls && opts.videoUrls.length > 0
        ? opts.videoUrls[i % opts.videoUrls.length]
        : opts.videoUrl;
      const r = await launchChromeProfile(t.index, 'watch', perTargetUrl, {
        slotIndex: i,
        totalSlots: targets.length,
        viewModeOverride: opts.viewModeOverride || '',
        tileLayoutOverride: opts.tileLayout || ''
      });
      activeLaunchJob.completed++;
      if (r.ok) activeLaunchJob.launched++;
      else activeLaunchJob.failed++;

      if (i < targets.length - 1) {
        const waitMs = perProfileDelayMs > 0
          ? perProfileDelayMs
          : (((i + 1) % (opts.batchSize || 5) === 0) ? Math.max(700, (opts.batchDelaySec || 2) * 1000) : 450);
        const cont = await sleepInterruptible(waitMs, () => launchCancelRequested);
        if (!cont) {
          activeLaunchJob.status = 'stopped';
          return;
        }
      }
    }
    activeLaunchJob.status = 'done';
  } catch {
    if (activeLaunchJob) activeLaunchJob.status = 'error';
  } finally {
    launchCancelRequested = false;
  }
}

function cleanProfileLocksOnly(profileDir) {
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'lockfile']) {
    try { fs.rmSync(path.join(profileDir, name), { force: true }); } catch {}
  }
}

async function reclaimStaleProfileSession(profileDir, idx) {
  const lockPath = path.join(profileDir, 'SingletonLock');
  let lockTarget = '';
  try {
    lockTarget = fs.readlinkSync(lockPath);
  } catch {
    cleanProfileLocksOnly(profileDir);
    return;
  }
  const m = String(lockTarget || '').match(/-(\\d+)$/);
  const pid = m ? Number(m[1]) : 0;
  if (!pid || pid <= 0) {
    cleanProfileLocksOnly(profileDir);
    return;
  }

  let alive = false;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch {}
  if (!alive) {
    cleanProfileLocksOnly(profileDir);
    return;
  }

  // Verify PID genuinely belongs to this exact portable profile_N directory before touching it
  let matchesThisProfile = false;
  if (process.platform === 'linux') {
    try {
      const cmdline = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').replace(/\\0/g, ' ');
      if (cmdline.includes(profileDir) || cmdline.includes('profile_' + idx)) {
        matchesThisProfile = true;
      }
    } catch {}
  } else if (process.platform === 'darwin') {
    try {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (out.includes(profileDir) || out.includes('profile_' + idx)) matchesThisProfile = true;
    } catch {}
  }

  if (matchesThisProfile && !runningProcs.has(idx)) {
    try { process.kill(pid, 'SIGTERM'); } catch {}
    const waitEnd = Date.now() + 1400;
    while (Date.now() < waitEnd) {
      let stillThere = false;
      try { process.kill(pid, 0); stillThere = true; } catch {}
      if (!stillThere) break;
      await new Promise(r => setTimeout(r, 120));
    }
    cleanProfileLocksOnly(profileDir);
  }
}

async function resolveProxyReadyForLaunch(proxy, resolvedIndex, proxies) {
  if (!proxy) return null;
  const cached = proxyCheckCache.get(proxyKey(proxy));
  if (proxy.autoDetect) {
    if (cached && cached.ok && cached.detectedScheme) {
      return { ...proxy, scheme: cached.detectedScheme, autoDetect: false };
    }
    const probe = await checkProxyFull(proxy, false);
    if (probe && probe.ok && probe.detectedScheme) {
      const fixed = { ...proxy, scheme: probe.detectedScheme, autoDetect: false };
      if (resolvedIndex >= 0 && proxies && proxies[resolvedIndex]) {
        proxies[resolvedIndex] = fixed;
        try { saveProxies(proxies); } catch {}
      }
      return fixed;
    }
    return proxy;
  }
  if (!cached) {
    try { await checkProxyFull(proxy, false); } catch {}
  }
  return proxy;
}

async function launchChromeProfile(idx, mode, targetUrlOverride, tileHint) {
  if (runningProcs.has(idx)) {
    return { ok: false, error: 'Profile ' + idx + ' is already open. Close its Chrome window first.' };
  }

  const state = loadState();
  const proxies = loadProxies();
  const meta = state.profiles[String(idx)] || {};
  let assigned = resolveProxyForProfile(idx, meta, proxies, state);

  // Optional auto-rotate on Watch Video launch using the selected proxy type mode
  if (mode === 'watch' && state.rotateOnLaunch && meta.proxyChoice !== 'direct' && proxies.length > 1) {
    const pool = getEligibleProxyIndices(proxies, state.proxyFilterMode || 'all_rotate', true);
    if (pool.length > 1) {
      const curPos = pool.indexOf(assigned.resolvedIndex);
      const nextIdx = pool[(curPos + 1) % pool.length];
      state.profiles[String(idx)] = { ...meta, proxyChoice: 'idx:' + nextIdx };
      saveState(state);
      assigned = { proxy: proxies[nextIdx], choice: 'idx:' + nextIdx, resolvedIndex: nextIdx };
    }
  }

  let proxy = assigned.proxy;
  if (proxy) {
    proxy = await resolveProxyReadyForLaunch(proxy, assigned.resolvedIndex, proxies);
  }
  const profileDir = getProfileDir(idx);
  fs.mkdirSync(profileDir, { recursive: true });
  await reclaimStaleProfileSession(profileDir, idx);

  const browser = findBrowserExecutable();
  const args = [
    '--user-data-dir=' + profileDir,
    '--remote-debugging-port=' + (9222 + idx),
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-mode'
  ];

  if (process.platform === 'linux' && state.portableBasicStore) {
    args.push('--password-store=basic');
  }

  let relayPort = 0;
  if (proxy) {
    const relay = await ensureRelay(idx, proxy);
    relayPort = relay.port;
    args.push('--proxy-server=http://127.0.0.1:' + relay.port);
    args.push('--proxy-bypass-list=127.0.0.1;localhost');
    args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    args.push('--webrtc-ip-handling-policy=disable_non_proxied_udp');
    args.push('--enforce-webrtc-ip-permission-check');
    args.push('--disable-quic');
  }

  const viewInfo = resolveViewMode(meta, state);
  const overrideView = tileHint && ['desktop', 'android', 'iphone'].includes(tileHint.viewModeOverride) ? tileHint.viewModeOverride : '';
  const effectiveView = overrideView || viewInfo.effective;
  const vm = VIEW_MODES[effectiveView] || VIEW_MODES.desktop;

  if (vm.ua) {
    args.push('--user-agent=' + vm.ua);
  }

  const slotIndex = tileHint && Number.isFinite(tileHint.slotIndex) ? tileHint.slotIndex : runningProcs.size;
  const totalSlots = tileHint && Number.isFinite(tileHint.totalSlots) ? tileHint.totalSlots : Math.max(vm.mobileHost ? 10 : 4, runningProcs.size + 1);
  const activeLayout = (tileHint && tileHint.tileLayoutOverride && VALID_TILE_LAYOUTS.includes(tileHint.tileLayoutOverride))
    ? tileHint.tileLayoutOverride
    : (state.tileLayout || 'auto');
  const tile = computeTileGeometry(
    slotIndex,
    totalSlots,
    activeLayout,
    state.screenWidth || 1920,
    state.screenHeight || 1080,
    vm.mobileHost,
    { customW: state.tileCustomW, customH: state.tileCustomH }
  );

  let openUrl = meta.primaryAccount
    ? ('https://www.youtube.com/?authuser=' + encodeURIComponent(meta.primaryAccount))
    : 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com';
  if (mode === 'test_ip') {
    openUrl = 'https://browserleaks.com/ip';
  } else if (mode === 'watch') {
    const rawTarget = String(targetUrlOverride || '').trim() || String(meta.presetUrl || '').trim() || String(state.videoUrl || '').trim();
    openUrl = resolveTargetUrl(rawTarget, state.searchEngine || 'google');
    if (vm.mobileHost) {
      openUrl = openUrl.replace(/^https?:\\/\\/www\\.youtube\\.com\\b/i, 'https://m.youtube.com');
    }
    if (meta.primaryAccount) {
      try {
        const parsedOpen = new URL(openUrl);
        const h = parsedOpen.hostname.toLowerCase();
        if ((h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'youtu.be' || h === 'google.com' || h.endsWith('.google.com')) && !parsedOpen.searchParams.has('authuser')) {
          parsedOpen.searchParams.set('authuser', meta.primaryAccount);
          openUrl = parsedOpen.toString();
        }
      } catch {}
    }
  }

  if (tile) {
    args.push('--window-position=' + tile.x + ',' + tile.y);
    args.push('--window-size=' + tile.width + ',' + tile.height);
    if (vm.mobileHost) {
      const autoScale = Math.min(1, Math.max(0.22, Math.min(tile.width / 380, tile.height / 660)));
      const scaleVal = (state.mobileScaleFactor && state.mobileScaleFactor > 0)
        ? Math.max(0.2, Math.min(1.5, state.mobileScaleFactor))
        : autoScale;
      if (scaleVal < 0.98 || (state.mobileScaleFactor && state.mobileScaleFactor > 0)) {
        args.push('--force-device-scale-factor=' + Number(scaleVal.toFixed(2)));
      }
    }
  } else {
    args.push('--window-size=' + (mode === 'watch' ? vm.sizeWatch : vm.sizeSignIn));
  }
  const useCompactPhoneFrame = Boolean(mode === 'watch' && tile && (state.tileCompactApp || vm.mobileHost || totalSlots >= 6));
  if (useCompactPhoneFrame) {
    args.push('--app=' + openUrl);
  } else {
    args.push(openUrl);
  }

  const initialCookies = getCookiesFileInfo(profileDir);
  const child = spawn(browser.bin, args, { stdio: 'ignore', detached: false });

  runningProcs.set(idx, {
    child,
    mode,
    viewMode: viewInfo.effective,
    startedAt: Date.now(),
    initialCookiesSize: initialCookies.size,
    initialCookiesMtime: initialCookies.mtimeMs,
    proxySig: proxyKey(proxy)
  });

  child.on('exit', () => {
    const info = runningProcs.get(idx);
    runningProcs.delete(idx);
    closeRelay(idx);

    const freshState = loadState();
    const key = String(idx);
    const prevMeta = freshState.profiles[key] || {};
    const prefAccount = detectAccountFromPreferences(profileDir);
    const afterCookies = getCookiesFileInfo(profileDir);
    const cookieUpdated =
      info &&
      (afterCookies.size > info.initialCookiesSize + 2048 ||
        (afterCookies.size >= 28672 && afterCookies.mtimeMs > info.initialCookiesMtime + 3000));

    const nextMeta = {
      ...prevMeta,
      lastClosedAt: new Date().toISOString()
    };

    if (prevMeta.primaryAccount) {
      nextMeta.email = prevMeta.primaryAccount;
      nextMeta.accounts = [prevMeta.primaryAccount];
      nextMeta.manualStatus = 'signed_in';
      nextMeta.needsConfirmAfterClose = false;
    } else if (prefAccount && prefAccount.email) {
      nextMeta.email = prefAccount.email;
      if (Array.isArray(prefAccount.accounts) && prefAccount.accounts.length > 0) {
        nextMeta.accounts = prefAccount.accounts;
      }
      nextMeta.manualStatus = 'signed_in';
      nextMeta.needsConfirmAfterClose = false;
    } else if (info && info.mode === 'signin') {
      if (cookieUpdated) {
        nextMeta.needsConfirmAfterClose = false;
        nextMeta.manualStatus = 'signed_in';
      } else if (prevMeta.manualStatus !== 'signed_in') {
        nextMeta.needsConfirmAfterClose = true;
      }
    }

    freshState.profiles[key] = nextMeta;
    saveState(freshState);

    if (freshState.autoCleanCacheOnExit) {
      setTimeout(() => {
        if (!runningProcs.has(idx)) {
          try { clearProfileCacheOnly(idx); } catch {}
        }
      }, 350);
    }
  });

  child.on('error', () => {
    runningProcs.delete(idx);
    closeRelay(idx);
  });

  return { ok: true };
}

function openSystemFolder(dirPath) {
  const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(cmd, [dirPath], { stdio: 'ignore', detached: true });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function openDashboardInBrowser(url) {
  const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.unref();
  } catch {}
}

let githubSyncJob = {
  active: false,
  action: 'idle',
  percent: 0,
  stage: '',
  detail: '',
  error: null,
  done: false,
  startedAt: 0,
  finishedAt: 0
};

function updateGithubProgress(action, percent, stage, detail, error = null, done = false) {
  githubSyncJob = {
    active: !done && !error,
    action,
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    stage,
    detail,
    error: error ? String(error.message || error) : null,
    done,
    startedAt: githubSyncJob.startedAt || Date.now(),
    finishedAt: done || error ? Date.now() : 0
  };
}

function callGithubApi(pathname, options = {}, token, bodyData = null, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const isFullUrl = pathname.startsWith('http://') || pathname.startsWith('https://');
    const targetUrl = isFullUrl ? pathname : ('https://api.github.com' + pathname);
    const parsed = new URL(targetUrl);

    const headers = {
      'User-Agent': 'VantagePlay-ProfileManager/1.0',
      'Accept': 'application/vnd.github.v3+json',
      ...(options.headers || {})
    };
    if (token) {
      headers['Authorization'] = 'Bearer ' + token;
    }

    let payload = null;
    if (bodyData && typeof bodyData === 'object' && !Buffer.isBuffer(bodyData)) {
      payload = Buffer.from(JSON.stringify(bodyData), 'utf8');
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      headers['Content-Length'] = payload.length;
    } else if (Buffer.isBuffer(bodyData)) {
      payload = bodyData;
      headers['Content-Length'] = payload.length;
    }

    const req = https.request(parsed, {
      method: options.method || 'GET',
      headers,
      timeout: options.timeout || 60000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        return resolve(callGithubApi(res.headers.location, options, token, bodyData, redirectsLeft - 1));
      }

      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let parsedJson = null;
        try { parsedJson = JSON.parse(text); } catch {}

        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ status: res.statusCode, data: parsedJson || text, buffer: buf, headers: res.headers });
        } else {
          const errMsg = (parsedJson && parsedJson.message) ? parsedJson.message : (text.slice(0, 300) || ('HTTP ' + res.statusCode));
          reject(new Error(errMsg));
        }
      });
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('GitHub API request timed out')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function downloadBinaryWithRedirects(url, token, onProgress) {
  return new Promise((resolve, reject) => {
    function fetchStep(targetUrl, depth) {
      if (depth > 6) return reject(new Error('Too many download redirects'));
      const parsed = new URL(targetUrl);
      const mod = parsed.protocol === 'https:' ? https : http;
      const headers = {
        'User-Agent': 'VantagePlay-ProfileManager/1.0',
        'Accept': 'application/octet-stream'
      };
      if (token && !parsed.hostname.includes('amazonaws.com') && !parsed.hostname.includes('github-production-release-asset')) {
        headers['Authorization'] = 'Bearer ' + token;
      }

      const req = mod.get(parsed, { headers, timeout: 120000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return fetchStep(res.headers.location, depth + 1);
        }
        if (res.statusCode !== 200) {
          let errText = '';
          res.on('data', c => errText += c);
          res.on('end', () => reject(new Error('Download failed HTTP ' + res.statusCode + ': ' + errText.slice(0, 200))));
          return;
        }

        const totalBytes = Number(res.headers['content-length']) || 0;
        let received = 0;
        const chunks = [];
        res.on('data', (c) => {
          chunks.push(c);
          received += c.length;
          if (onProgress && totalBytes > 0) {
            onProgress(received, totalBytes);
          }
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.on('timeout', () => { req.destroy(); reject(new Error('Download stream timed out')); });
      req.on('error', reject);
    }
    fetchStep(url, 0);
  });
}

async function testGithubRepo(token, repoStr) {
  if (!token) {
    throw new Error('GitHub Personal Access Token is required.');
  }
  const cleanRepo = String(repoStr || '').trim().replace(/^https?:\\/\\/github\\.com\\//i, '').replace(/\\.git$/i, '').replace(/^\\/+|\\/+$/g, '');
  const parts = cleanRepo.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new Error('Repository must be in "owner/repository-name" format (e.g. myname/vantage-profiles).');
  }
  const owner = encodeURIComponent(parts[0]);
  const repo = encodeURIComponent(parts[1]);
  const res = await callGithubApi('/repos/' + owner + '/' + repo, { method: 'GET' }, token);
  const data = res.data;
  return {
    ok: true,
    fullName: data.full_name,
    owner: data.owner ? data.owner.login : parts[0],
    repoName: data.name,
    isPrivate: Boolean(data.private),
    defaultBranch: data.default_branch || 'main',
    permissions: data.permissions || {}
  };
}

function collectProfileFilesForSync() {
  const files = [];
  const excludePatterns = [
    'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
    'ShaderCache', 'GrShaderCache', 'Crashpad', 'Service Worker', 'logs', '.tmp',
    'lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket',
    'heavy_ad_intervention_opt_out', 'TransportSecurity', 'JumpListIcons', 'JumpListIconsRecent',
    'BrowserMetrics', 'Safe Browsing', 'component_crx_cache', 'extensions_crx_cache', 'Media Cache'
  ];

  function shouldExclude(rel) {
    const parts = rel.split(path.sep);
    return parts.some(p => excludePatterns.includes(p) || p.endsWith('.tmp') || p.startsWith('.org.chromium.Chromium'));
  }

  function walk(currentDir, baseDir) {
    if (!fs.existsSync(currentDir)) return;
    let entries = [];
    try { entries = fs.readdirSync(currentDir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(currentDir, ent.name);
      const rel = path.relative(baseDir, full);
      if (shouldExclude(rel)) continue;
      if (ent.isDirectory()) {
        walk(full, baseDir);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(full);
          if (st.size > 25 * 1024 * 1024) continue;
          const buf = fs.readFileSync(full);
          files.push({
            path: rel.replace(/\\\\/g, '/'),
            data: buf.toString('base64'),
            size: buf.length
          });
        } catch {}
      }
    }
  }

  walk(PROFILE_ROOT, PROFILE_ROOT);
  return files;
}

async function executeGithubPush(token, repoStr, branch = 'main') {
  if (!token) throw new Error('GitHub Personal Access Token is required.');
  if (!repoStr) throw new Error('GitHub repository (owner/repo) is required.');

  githubSyncJob.startedAt = Date.now();
  const repoInfo = await testGithubRepo(token, repoStr);
  const [ownerRaw, repoRaw] = repoInfo.fullName.split('/');
  const owner = encodeURIComponent(ownerRaw);
  const repo = encodeURIComponent(repoRaw);
  const targetBranch = String(branch || repoInfo.defaultBranch || 'main').trim();
  const st = loadState();

  updateGithubProgress('push', 8, 'Scanning profiles', 'Collecting browser cookies, login credentials, and presets (skipping cache bloat)...');
  const files = collectProfileFilesForSync();

  updateGithubProgress('push', 28, 'Compressing archive', 'Creating lightweight gzipped bundle (' + files.length + ' essential files)...');
  const bundlePayload = {
    vantageVersion: 1,
    exportedAt: Date.now(),
    profileCount: st.profileCount || 10,
    videoUrl: st.videoUrl || '',
    defaultViewMode: st.defaultViewMode || 'desktop',
    proxies: loadProxies(),
    state: {
      profileCount: st.profileCount,
      videoUrl: st.videoUrl,
      defaultViewMode: st.defaultViewMode,
      launchViewOverride: st.launchViewOverride,
      proxyFilterMode: st.proxyFilterMode,
      tileLayout: st.tileLayout,
      savedLinks: st.savedLinks,
      snippets: st.snippets,
      groupColors: st.groupColors,
      profiles: st.profiles
    },
    files
  };

  const jsonBuf = Buffer.from(JSON.stringify(bundlePayload), 'utf8');
  const gzBuf = zlib.gzipSync(jsonBuf, { level: 6 });
  const sizeMb = (gzBuf.length / (1024 * 1024)).toFixed(2);

  updateGithubProgress('push', 48, 'Connecting to GitHub', 'Preparing release asset (' + sizeMb + ' MB compressed)...');

  const releaseTag = 'vantage-profiles-backup';
  let release = null;
  try {
    const getRel = await callGithubApi('/repos/' + owner + '/' + repo + '/releases/tags/' + releaseTag, { method: 'GET' }, token);
    release = getRel.data;
  } catch {
    const createRel = await callGithubApi('/repos/' + owner + '/' + repo + '/releases', { method: 'POST' }, token, {
      tag_name: releaseTag,
      target_commitish: targetBranch,
      name: 'Vantage Play Profiles Cloud Backup',
      body: 'Automated backup of Vantage Play profiles, Google account sessions, cookies, and proxies. Updated on ' + new Date().toISOString(),
      draft: false,
      prerelease: false
    });
    release = createRel.data;
  }

  updateGithubProgress('push', 65, 'Uploading archive', 'Uploading ' + sizeMb + ' MB backup to private repository...');

  if (release && Array.isArray(release.assets) && release.assets.length > 0) {
    const oldAsset = release.assets.find(a => a.name === 'vantage-profiles-backup.gz');
    if (oldAsset) {
      try {
        await callGithubApi('/repos/' + owner + '/' + repo + '/releases/assets/' + oldAsset.id, { method: 'DELETE' }, token);
      } catch {}
    }
  }

  const uploadUrl = release.upload_url.replace(/\\{.*?\\}$/, '') + '?name=vantage-profiles-backup.gz';
  await callGithubApi(uploadUrl, {
    method: 'POST',
    timeout: 180000,
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Length': gzBuf.length
    }
  }, token, gzBuf);

  updateGithubProgress('push', 90, 'Updating manifest', 'Saving sync manifest to ' + repoInfo.fullName + '...');
  const manifestData = {
    vantageSyncVersion: 1,
    syncedAt: new Date().toISOString(),
    profileCount: st.profileCount,
    proxyCount: (bundlePayload.proxies || []).length,
    fileCount: files.length,
    archiveSizeCompressed: gzBuf.length,
    archiveSizeUncompressed: jsonBuf.length
  };

  try {
    let sha = undefined;
    try {
      const existing = await callGithubApi('/repos/' + owner + '/' + repo + '/contents/vantage-sync-manifest.json?ref=' + encodeURIComponent(targetBranch), { method: 'GET' }, token);
      if (existing.data && existing.data.sha) sha = existing.data.sha;
    } catch {}

    await callGithubApi('/repos/' + owner + '/' + repo + '/contents/vantage-sync-manifest.json', { method: 'PUT' }, token, {
      message: 'Vantage Play cloud sync: ' + st.profileCount + ' profiles (' + sizeMb + ' MB) [skip ci]',
      content: Buffer.from(JSON.stringify(manifestData, null, 2)).toString('base64'),
      branch: targetBranch,
      sha
    });
  } catch {}

  const lastSync = {
    timestamp: Date.now(),
    type: 'push',
    status: 'success',
    profileCount: st.profileCount,
    fileCount: files.length,
    sizeBytes: gzBuf.length,
    repo: repoInfo.fullName
  };

  st.githubToken = token;
  st.githubRepo = repoInfo.fullName;
  st.githubBranch = targetBranch;
  st.githubLastSync = lastSync;
  saveState(st);

  updateGithubProgress('push', 100, 'Sync Complete', 'Uploaded ' + st.profileCount + ' profiles and ' + files.length + ' files (' + sizeMb + ' MB) to GitHub!', null, true);
  return { ok: true, profileCount: st.profileCount, sizeMb, fileCount: files.length };
}

async function executeGithubPull(token, repoStr, branch = 'main') {
  if (!token) throw new Error('GitHub Personal Access Token is required.');
  if (!repoStr) throw new Error('GitHub repository (owner/repo) is required.');

  githubSyncJob.startedAt = Date.now();
  const repoInfo = await testGithubRepo(token, repoStr);
  const [ownerRaw, repoRaw] = repoInfo.fullName.split('/');
  const owner = encodeURIComponent(ownerRaw);
  const repo = encodeURIComponent(repoRaw);
  const targetBranch = String(branch || repoInfo.defaultBranch || 'main').trim();

  updateGithubProgress('pull', 10, 'Locating backup', 'Searching for latest profile archive in ' + repoInfo.fullName + '...');
  const releaseTag = 'vantage-profiles-backup';
  let release = null;
  try {
    const relRes = await callGithubApi('/repos/' + owner + '/' + repo + '/releases/tags/' + releaseTag, { method: 'GET' }, token);
    release = relRes.data;
  } catch {
    throw new Error('No cloud backup found in repository. Push profiles to this repo from your original PC first.');
  }

  const asset = (release && Array.isArray(release.assets) ? release.assets : []).find(a => a.name === 'vantage-profiles-backup.gz');
  if (!asset) {
    throw new Error('Backup asset "vantage-profiles-backup.gz" not found in release.');
  }

  updateGithubProgress('pull', 20, 'Downloading archive', 'Downloading profile archive from GitHub (' + (asset.size / (1024 * 1024)).toFixed(2) + ' MB)...');

  const downloadedBuf = await downloadBinaryWithRedirects(asset.url, token, (loaded, total) => {
    const pct = 20 + Math.round((loaded / (total || asset.size || 1)) * 50);
    const mLoaded = (loaded / (1024 * 1024)).toFixed(1);
    const mTotal = ((total || asset.size) / (1024 * 1024)).toFixed(1);
    updateGithubProgress('pull', pct, 'Downloading archive', mLoaded + ' MB / ' + mTotal + ' MB (' + pct + '%)');
  });

  updateGithubProgress('pull', 75, 'Extracting archive', 'Decompressing and validating profile bundle...');
  let uncompressed = null;
  try {
    uncompressed = zlib.gunzipSync(downloadedBuf);
  } catch (err) {
    throw new Error('Could not decompress profile archive: ' + err.message);
  }

  const bundle = JSON.parse(uncompressed.toString('utf8'));
  const fileList = Array.isArray(bundle.files) ? bundle.files : [];
  const rootResolved = path.resolve(PROFILE_ROOT);

  updateGithubProgress('pull', 85, 'Restoring sessions', 'Writing ' + fileList.length + ' profile files, logins & cookies...');

  for (const file of fileList) {
    if (!file || typeof file.path !== 'string' || typeof file.data !== 'string') continue;
    const safeRel = path.normalize(file.path).replace(/^(\\.\\.(\\/|\\\\|$))+/, '');
    const absPath = path.resolve(PROFILE_ROOT, safeRel);
    if (!absPath.startsWith(rootResolved + path.sep)) continue;
    try {
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, Buffer.from(file.data, 'base64'));
    } catch {}
  }

  if (Array.isArray(bundle.proxies) && bundle.proxies.length > 0) {
    saveProxies(bundle.proxies);
  }

  const curState = loadState();
  const nextProfileCount = Math.max(1, Math.min(500, Number(bundle.profileCount) || curState.profileCount || 10));
  const mergedProfiles = { ...(curState.profiles || {}), ...((bundle.state && bundle.state.profiles) || {}) };

  curState.profileCount = nextProfileCount;
  if (bundle.state && bundle.state.videoUrl) curState.videoUrl = bundle.state.videoUrl;
  if (bundle.state && bundle.state.defaultViewMode) curState.defaultViewMode = bundle.state.defaultViewMode;
  if (bundle.state && bundle.state.launchViewOverride !== undefined) curState.launchViewOverride = bundle.state.launchViewOverride;
  if (bundle.state && bundle.state.proxyFilterMode) curState.proxyFilterMode = bundle.state.proxyFilterMode;
  if (bundle.state && bundle.state.tileLayout) curState.tileLayout = bundle.state.tileLayout;
  if (bundle.state && Array.isArray(bundle.state.savedLinks)) curState.savedLinks = bundle.state.savedLinks;
  if (bundle.state && Array.isArray(bundle.state.snippets)) curState.snippets = bundle.state.snippets;
  if (bundle.state && bundle.state.groupColors) curState.groupColors = bundle.state.groupColors;
  curState.profiles = mergedProfiles;
  curState.githubToken = token;
  curState.githubRepo = repoInfo.fullName;
  curState.githubBranch = targetBranch;
  curState.githubLastSync = {
    timestamp: Date.now(),
    type: 'pull',
    status: 'success',
    profileCount: nextProfileCount,
    fileCount: fileList.length,
    sizeBytes: downloadedBuf.length,
    repo: repoInfo.fullName
  };

  saveState(curState);
  writePerProfileLauncherFiles(nextProfileCount);

  updateGithubProgress('pull', 100, 'Restore Complete', 'Restored ' + nextProfileCount + ' profiles and ' + fileList.length + ' login files from GitHub!', null, true);
  return { ok: true, profileCount: nextProfileCount, fileCount: fileList.length };
}

function renderDashboardHtml() {
  return \`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Vantage Play — Portable Profile Manager</title>
  <style>
    :root {
      --bg:#060d1b;
      --sidebar:#081326;
      --panel:#0d1b33;
      --panel2:#071224;
      --border:#192e52;
      --text:#f8fafc;
      --muted:#94a3b8;
      --accent:#2563eb;
      --cyan:#22d3ee;
      --green:#10b981;
      --amber:#f59e0b;
      --rose:#f43f5e;
      --purple:#a78bfa;
    }
    * { box-sizing:border-box; }
    body {
      margin:0;
      font-family:'Plus Jakarta Sans','DM Sans','Segoe UI',system-ui,-apple-system,sans-serif;
      background:var(--bg);
      color:var(--text);
      -webkit-font-smoothing:antialiased;
    }
    .app-shell { display:flex; min-height:100vh; width:100%; }
    .sidebar {
      width:268px;
      flex:0 0 268px;
      background:var(--sidebar);
      border-right:1px solid var(--border);
      display:flex;
      flex-direction:column;
      padding:18px 14px;
      gap:14px;
      position:sticky;
      top:0;
      height:100vh;
      overflow-y:auto;
      z-index:30;
    }
    .brand { display:flex; align-items:center; gap:10px; padding:2px 6px 10px; border-bottom:1px solid #132544; }
    .brand-mark {
      width:34px; height:34px; border-radius:10px;
      background:linear-gradient(135deg,#2563eb,#06b6d4);
      display:flex; align-items:center; justify-content:center;
      font-weight:900; font-size:15px; color:#fff; flex-shrink:0;
    }
    .brand-title { font-size:15px; font-weight:800; letter-spacing:-0.01em; color:#fff; line-height:1.2; }
    .brand-sub { font-size:11px; color:var(--muted); margin-top:1px; }
    .side-group-label {
      font-size:10px; font-weight:700; text-transform:uppercase;
      letter-spacing:.06em; color:#64748b; padding:0 8px; margin-bottom:5px;
    }
    .nav-list { display:flex; flex-direction:column; gap:4px; }
    .nav-btn {
      width:100%;
      display:flex; align-items:center; justify-content:space-between; gap:8px;
      background:transparent;
      color:#cbd5e1;
      border:1px solid transparent;
      border-radius:10px;
      padding:9px 11px;
      font-size:12.5px;
      font-weight:700;
      text-align:left;
      cursor:pointer;
      transition:background .15s,border-color .15s,color .15s;
    }
    .nav-btn:hover { background:rgba(37,99,235,.12); color:#fff; }
    .nav-btn.active {
      background:linear-gradient(90deg,#2563eb,#0284c7);
      color:#fff;
      border-color:rgba(96,165,250,.4);
    }
    .nav-count {
      font-size:11px; font-weight:700;
      font-variant-numeric:tabular-nums;
      color:#93c5fd;
    }
    .nav-btn.active .nav-count { color:#e0f2fe; }
    .side-box {
      background:var(--panel2);
      border:1px solid #152847;
      border-radius:12px;
      padding:11px;
      display:flex;
      flex-direction:column;
      gap:8px;
    }
    .side-actions { display:flex; flex-direction:column; gap:6px; }
    .side-actions button { width:100%; text-align:left; padding:8px 10px; font-size:11.5px; }
    .side-foot {
      margin-top:auto;
      padding-top:10px;
      border-top:1px solid #132544;
      font-size:10.5px;
      color:#64748b;
      line-height:1.45;
      word-break:break-all;
    }
    .main-area { flex:1; min-width:0; display:flex; flex-direction:column; }
    .wrap { width:100%; max-width:1680px; margin:0 auto; padding:20px 24px 28px; }
    .topbar {
      display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:14px;
      padding-bottom:14px; margin-bottom:16px; border-bottom:1px solid #132544;
    }
    .top-left { display:flex; align-items:center; gap:10px; min-width:0; }
    .mob-menu-btn { display:none; padding:7px 10px; font-size:12px; background:var(--panel); color:#e2e8f0; border:1px solid var(--border); }
    h1 { margin:0; font-size:20px; font-weight:800; letter-spacing:-0.02em; }
    .sub { font-size:12px; color:var(--muted); margin-top:3px; line-height:1.4; }
    .stats { display:flex; gap:10px; flex-wrap:wrap; }
    .stat {
      background:var(--panel); border:1px solid var(--border); border-radius:12px;
      padding:8px 14px; min-width:106px;
    }
    .stat .label { font-size:10px; color:var(--muted); text-transform:uppercase; font-weight:700; letter-spacing:.05em; }
    .stat .val { font-size:19px; font-weight:800; margin-top:2px; font-variant-numeric:tabular-nums; }
    .banner {
      background:rgba(34,211,238,.1); border:1px solid rgba(34,211,238,.35); border-radius:12px;
      padding:11px 15px; margin-bottom:14px; display:flex; flex-wrap:wrap; align-items:center;
      justify-content:space-between; gap:10px; font-size:12px; color:#cffafe;
    }
    .launch-bar {
      background:var(--panel); border:1px solid var(--border); border-radius:14px;
      padding:13px 15px; margin-bottom:14px;
    }
    .proxy-panel {
      background:var(--panel); border:1px solid var(--border); border-radius:14px;
      padding:16px; margin-bottom:16px;
    }
    .proxy-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; margin-bottom:12px; }
    .proxy-title { font-size:15px; font-weight:800; color:var(--cyan); }
    .proxy-note { font-size:11.5px; color:var(--muted); margin-top:3px; line-height:1.45; }
    label { display:block; font-size:10.5px; font-weight:700; color:var(--muted); text-transform:uppercase; margin-bottom:5px; letter-spacing:.04em; }
    .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
    input, select, textarea {
      background:var(--panel2); border:1px solid var(--border); color:var(--text);
      border-radius:10px; padding:8px 11px; font-size:12.5px; outline:none; font-family:inherit;
    }
    input, select { width:100%; }
    textarea { width:100%; min-height:76px; resize:vertical; font-family:'JetBrains Mono',ui-monospace,monospace; font-size:12px; line-height:1.45; }
    input:focus, select:focus, textarea:focus { border-color:var(--cyan); }
    button { border:0; border-radius:10px; padding:8px 13px; font-size:12px; font-weight:700; cursor:pointer; transition:opacity .15s; white-space:nowrap; }
    button:hover { opacity:.92; }
    button:disabled { opacity:.45; cursor:not-allowed; }
    .btn-cyan { background:var(--cyan); color:#061121; }
    .btn-blue { background:var(--accent); color:#fff; }
    .btn-green { background:var(--green); color:#03261d; }
    .btn-amber { background:var(--amber); color:#071120; }
    .btn-dark { background:#162542; color:#e2e8f0; border:1px solid #29416c; }
    .btn-rose { background:rgba(244,63,94,.16); color:#fda4af; border:1px solid rgba(244,63,94,.35); }
    .chk-row { display:flex; align-items:center; gap:6px; font-size:11.5px; color:#cbd5e1; cursor:pointer; user-select:none; }
    .chk-row input { width:auto; accent-color:var(--cyan); margin:0; }
    .progress-wrap { margin-top:12px; background:var(--panel2); border:1px solid var(--border); border-radius:12px; padding:10px 12px; display:none; }
    .progress-top { display:flex; justify-content:space-between; align-items:center; font-size:11px; margin-bottom:6px; gap:8px; }
    .progress-bar { height:7px; border-radius:999px; background:#162844; overflow:hidden; }
    .progress-fill { height:100%; background:linear-gradient(90deg,var(--cyan),var(--green)); width:0%; transition:width .2s; }
    .proxy-stats { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; font-size:11px; }
    .pill { padding:4px 9px; border-radius:999px; font-weight:700; border:1px solid var(--border); background:var(--panel2); color:#cbd5e1; }
    .p-ok { color:#6ee7b7; border-color:rgba(16,185,129,.4); background:rgba(16,185,129,.12); }
    .p-yt { color:#a7f3d0; border-color:rgba(16,185,129,.5); background:rgba(16,185,129,.2); }
    .p-flag { color:#fcd34d; border-color:rgba(245,158,11,.45); background:rgba(245,158,11,.14); }
    .p-dead { color:#fda4af; border-color:rgba(244,63,94,.4); background:rgba(244,63,94,.14); }
    .type-grid { display:flex; flex-wrap:wrap; gap:8px; margin-top:10px; }
    .type-chip { background:var(--panel2); border:1px solid var(--border); border-radius:10px; padding:7px 11px; font-size:11px; color:#cbd5e1; cursor:pointer; display:flex; flex-direction:column; gap:2px; min-width:112px; text-align:left; transition:border-color .15s,background .15s; }
    .type-chip:hover { border-color:var(--cyan); }
    .type-chip.active { border-color:var(--cyan); background:rgba(34,211,238,.12); color:#f8fafc; }
    .type-chip .tc-top { display:flex; align-items:center; justify-content:space-between; gap:8px; font-weight:800; font-size:11px; }
    .type-chip .tc-sub { font-size:10px; color:var(--muted); font-family:'JetBrains Mono',ui-monospace,monospace; }
    .type-chip .tc-ok { color:#6ee7b7; }
    .type-chip .tc-dead { color:#fda4af; }
    .mode-bar { margin-top:12px; background:var(--panel2); border:1px solid var(--border); border-radius:12px; padding:10px 12px; display:flex; flex-wrap:wrap; align-items:center; gap:10px; justify-content:space-between; }
    .ask-bar { margin-top:12px; background:rgba(34,211,238,.09); border:1px solid rgba(34,211,238,.45); border-radius:12px; padding:12px; display:none; }
    .ask-title { font-size:12px; font-weight:800; color:#cffafe; margin-bottom:4px; }
    .ask-sub { font-size:11px; color:#cbd5e1; margin-bottom:10px; line-height:1.45; }
    .proxy-list { margin-top:12px; max-height:260px; overflow-y:auto; border:1px solid var(--border); border-radius:12px; background:var(--panel2); display:none; }
    .px-item { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; padding:7px 10px; border-bottom:1px solid #132541; font-size:11px; font-family:'JetBrains Mono',ui-monospace,monospace; }
    .px-item:last-child { border-bottom:0; }
    .px-tag { font-family:inherit; font-size:10px; font-weight:800; padding:2px 6px; border-radius:6px; background:#1a2b49; color:#e2e8f0; }
    .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(310px,1fr)); gap:13px; }
    .card { background:var(--panel); border:1px solid var(--border); border-radius:14px; padding:14px; display:flex; flex-direction:column; gap:10px; }
    .card.signed_in { border-color:rgba(16,185,129,.45); }
    .card.open { border-color:rgba(34,211,238,.6); }
    .card.confirm { border-color:rgba(245,158,11,.6); }
    .card.selected { border-color:var(--cyan); box-shadow:0 0 0 1px rgba(34,211,238,.45); }
    .card.leak {
      border-color: #10b981;
      box-shadow: 0 0 16px rgba(16,185,129,.4), inset 0 0 10px rgba(16,185,129,.2);
      animation: pulseLeakCard 1.4s infinite ease-in-out;
    }
    @keyframes pulseLeakCard {
      0%, 100% { border-color: #10b981; box-shadow: 0 0 12px rgba(16,185,129,.4); }
      50% { border-color: #ef4444; box-shadow: 0 0 20px rgba(239,68,68,.6); }
    }
    @keyframes blinkLeakGreen {
      0%, 100% {
        background-color: #10b981;
        color: #ffffff;
        box-shadow: 0 0 12px #10b981, inset 0 0 6px #34d399;
        border-color: #34d399;
      }
      50% {
        background-color: #ef4444;
        color: #ffffff;
        box-shadow: 0 0 16px #ef4444, inset 0 0 8px #f87171;
        border-color: #f87171;
      }
    }
    .blink-leak {
      animation: blinkLeakGreen 1s infinite ease-in-out;
      font-weight: 800;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: .05em;
      padding: 3px 8px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border: 1px solid #10b981;
    }
    .master-bar {
      background: linear-gradient(180deg, #0f213d, #091528);
      border: 1px solid #1e3a67;
      border-radius: 12px;
      padding: 10px 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
    }
    .pick-chk { width:15px !important; height:15px; accent-color:var(--cyan); cursor:pointer; margin:0; flex-shrink:0; }
    .card-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    .pname { font-size:14.5px; font-weight:800; }
    .badge { font-size:10px; font-weight:800; padding:4px 8px; border-radius:999px; text-transform:uppercase; letter-spacing:.03em; }
    .b-signed_in { background:rgba(16,185,129,.18); color:#6ee7b7; border:1px solid rgba(16,185,129,.35); }
    .b-not_signed_in { background:rgba(148,163,184,.14); color:#cbd5e1; border:1px solid rgba(148,163,184,.25); }
    .b-open { background:rgba(34,211,238,.18); color:#67e8f9; border:1px solid rgba(34,211,238,.4); }
    .b-confirm { background:rgba(245,158,11,.2); color:#fcd34d; border:1px solid rgba(245,158,11,.45); }
    .meta { font-size:11px; color:var(--muted); font-family:'JetBrains Mono',ui-monospace,monospace; background:var(--panel2); border:1px solid #152847; border-radius:10px; padding:9px 10px; display:flex; flex-direction:column; gap:6px; }
    .proxy-select { padding:6px 8px; font-size:11px; border-radius:8px; font-family:'JetBrains Mono',ui-monospace,monospace; }
    .loc-ok { color:#6ee7b7; }
    .loc-flag { color:#fcd34d; }
    .loc-err { color:#fda4af; }
    .yt-line { font-family:inherit; font-size:10.5px; font-weight:700; display:inline-flex; align-items:center; gap:5px; }
    .warn-inline { font-size:10px; color:#fcd34d; background:rgba(245,158,11,.14); border:1px solid rgba(245,158,11,.35); border-radius:8px; padding:5px 8px; }
    .actions { display:flex; flex-wrap:wrap; gap:6px; margin-top:auto; }
    .actions button { flex:1; padding:7.5px 10px; font-size:11px; }
    .confirm-box { background:rgba(245,158,11,.12); border:1px solid rgba(245,158,11,.35); border-radius:10px; padding:8px; font-size:11px; color:#fde68a; }
    .confirm-box .row { margin-top:6px; }
    .toast { margin-bottom:14px; font-size:12px; padding:10px 14px; border-radius:10px; background:rgba(34,211,238,.14); border:1px solid rgba(34,211,238,.35); color:#cffafe; display:none; }
    .toast.err { background:rgba(244,63,94,.16); border-color:rgba(244,63,94,.4); color:#fecdd3; }
    .info-foot { margin-top:20px; background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:12px 15px; font-size:11.5px; color:var(--muted); line-height:1.55; }
    .info-foot strong { color:#e2e8f0; }
    .mono { font-family:'JetBrains Mono',ui-monospace,monospace; color:#67e8f9; }
    .toggle-row { display:flex; align-items:center; gap:8px; margin-top:8px; font-size:11px; color:#cbd5e1; }
    .toggle-row input { width:auto; accent-color:var(--cyan); }
    .mini-label { font-size:10px; font-weight:800; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
    .mini-input { padding:6px 9px; font-size:11.5px; border-radius:8px; width:auto; }
    .drawer { display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); gap:16px; }
    .drawer-box { background:var(--panel2); border:1px solid #162844; border-radius:12px; padding:14px; display:flex; flex-direction:column; gap:10px; }
    .drawer-title { font-size:13px; font-weight:800; color:var(--cyan); }
    .saved-item { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; background:var(--panel); border:1px solid var(--border); border-radius:9px; padding:8px 10px; font-size:11px; }
    .saved-item-main { min-width:0; flex:1; }
    .saved-item-label { font-weight:800; color:#f8fafc; margin-bottom:2px; }
    .saved-item-val { color:var(--muted); word-break:break-word; font-family:'JetBrains Mono',ui-monospace,monospace; font-size:10px; }
    .filter-bar { background:var(--panel); border:1px solid var(--border); border-radius:14px; padding:12px 14px; margin-bottom:14px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; }
    .fchip { background:var(--panel2); border:1px solid var(--border); color:#cbd5e1; border-radius:999px; padding:6px 11px; font-size:11px; font-weight:700; cursor:pointer; }
    .fchip:hover { border-color:var(--cyan); }
    .fchip.active { background:rgba(37,99,235,.25); border-color:#60a5fa; color:#fff; }
    .fchip.warn { border-color:rgba(244,63,94,.45); color:#fda4af; }
    .timer-pill { font-family:'JetBrains Mono',ui-monospace,monospace; font-size:11px; font-weight:800; color:#fcd34d; background:rgba(245,158,11,.15); border:1px solid rgba(245,158,11,.4); border-radius:999px; padding:4px 10px; display:none; }
    .grp-badge { font-size:10px; font-weight:800; padding:2px 7px; border-radius:6px; border:1px solid rgba(255,255,255,.15); color:#071120; }
    .note-preview { font-size:11px; color:#cbd5e1; background:rgba(15,23,42,.65); border:1px solid #1e3354; border-radius:8px; padding:6px 8px; white-space:pre-wrap; word-break:break-word; }
    .edit-box { background:var(--panel2); border:1px solid #23406b; border-radius:10px; padding:9px; display:flex; flex-direction:column; gap:7px; }
    .edit-box input, .edit-box textarea, .edit-box select { font-size:11px; padding:6px 8px; border-radius:8px; }
    .edit-box textarea { min-height:54px; font-family:inherit; }
    .alert-banner { background:rgba(244,63,94,.14); border:1px solid rgba(244,63,94,.45); border-radius:12px; padding:11px 15px; margin-bottom:14px; display:none; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; font-size:12px; color:#fecdd3; }
    .disk-tag { font-size:10px; color:#94a3b8; font-family:'JetBrains Mono',ui-monospace,monospace; }
    .export-row { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:10px; padding-top:10px; border-top:1px solid #162844; }
    .chrome-tbl-wrap { overflow-x:auto; border:1px solid var(--border); border-radius:12px; background:var(--panel2); margin-bottom:12px; }
    .chrome-tbl { width:100%; border-collapse:collapse; font-size:11.5px; text-align:left; }
    .chrome-tbl thead th { background:#0a1830; color:#94a3b8; font-size:10px; font-weight:800; text-transform:uppercase; letter-spacing:.05em; padding:9px 11px; border-bottom:1px solid var(--border); white-space:nowrap; }
    .chrome-tbl tbody tr { border-bottom:1px solid #132544; transition:background .12s; }
    .chrome-tbl tbody tr:last-child { border-bottom:0; }
    .chrome-tbl tbody tr:hover { background:rgba(34,211,238,.05); }
    .chrome-tbl tbody tr.row-dup { opacity:.76; }
    .chrome-tbl td { padding:9px 11px; vertical-align:top; }
    .acct-line { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:4px; font-family:'JetBrains Mono',ui-monospace,monospace; font-size:11px; }
    .acct-line:last-child { margin-bottom:0; }
    .acct-tag { font-family:inherit; font-size:9.5px; font-weight:800; padding:2px 6px; border-radius:5px; white-space:nowrap; }
    .acct-ok { background:rgba(16,185,129,.18); color:#6ee7b7; border:1px solid rgba(16,185,129,.35); }
    .acct-miss { background:rgba(245,158,11,.2); color:#fcd34d; border:1px solid rgba(245,158,11,.45); }
    .status-badge { display:inline-block; font-size:10px; font-weight:800; padding:3px 8px; border-radius:6px; white-space:nowrap; }
    .sb-ok { background:rgba(16,185,129,.15); color:#6ee7b7; border:1px solid rgba(16,185,129,.35); }
    .sb-part { background:rgba(245,158,11,.18); color:#fcd34d; border:1px solid rgba(245,158,11,.45); }
    .sb-new { background:rgba(37,99,235,.22); color:#93c5fd; border:1px solid rgba(96,165,250,.45); }
    @media (max-width: 960px) {
      .sidebar { position:fixed; left:-285px; transition:left .2s ease; height:100vh; }
      .sidebar.open { left:0; box-shadow:12px 0 36px rgba(0,0,0,.6); }
      .mob-menu-btn { display:inline-flex; align-items:center; gap:5px; }
      .wrap { padding:14px; }
    }
  </style>
</head>
<body>
  <div class="app-shell">
    <aside class="sidebar" id="appSidebar">
      <div class="brand">
        <div class="brand-mark">VP</div>
        <div>
          <div class="brand-title">Vantage Play</div>
          <div class="brand-sub">Portable Profile Manager</div>
        </div>
      </div>

      <div>
        <div class="side-group-label">Workspace</div>
        <div class="nav-list">
          <button type="button" class="nav-btn active" data-nav="profiles">
            <span>All Browser Profiles</span>
            <span class="nav-count" id="sideProfCount">0</span>
          </button>
          <button type="button" class="nav-btn" data-nav="import">
            <span>Import Chrome / USB</span>
            <span class="nav-count">Copy</span>
          </button>
          <button type="button" class="nav-btn" data-nav="proxies">
            <span>Proxies &amp; Auto-Detect</span>
            <span class="nav-count" id="sideProxyCount">0</span>
          </button>
          <button type="button" class="nav-btn" data-nav="grid">
            <span>Window Grid &amp; Timer</span>
            <span class="nav-count" id="sideTimerBadge">Grid</span>
          </button>
          <button type="button" class="nav-btn" data-nav="cleanup">
            <span>Bloat &amp; Cache Cleanup</span>
            <span class="nav-count" style="color:#6ee7b7">Safe</span>
          </button>
          <button type="button" class="nav-btn" data-nav="tools">
            <span>Launch Links &amp; Presets</span>
            <span class="nav-count" id="sideLinksCount">0</span>
          </button>
          <button type="button" class="nav-btn" data-nav="github">
            <span>☁️ GitHub Cloud Sync</span>
            <span class="nav-count" id="sideGithubBadge">Sync</span>
          </button>
        </div>
      </div>

      <div class="side-box">
        <div class="side-group-label" style="padding:0;margin:0">Profile Slots &amp; Default View</div>
        <div class="row" style="flex-wrap:nowrap">
          <input id="countInput" type="number" min="1" max="500" value="10" style="width:74px;padding:7px 9px" title="Total profile folders (1-500)" />
          <button class="btn-cyan" id="saveCountBtn" type="button" style="flex:1;padding:7px 9px;font-size:11px">Save Slots</button>
        </div>
        <select id="defaultViewMode" style="padding:7px 9px;font-size:11.5px">
          <option value="desktop">Default: Desktop View</option>
          <option value="android">Default: Mobile (Android)</option>
          <option value="iphone">Default: Mobile (iPhone)</option>
        </select>
      </div>

      <div class="side-box">
        <div class="side-group-label" style="padding:0;margin:0">Quick Utilities</div>
        <div class="side-actions">
          <button class="btn-dark" id="openFolderBtn" type="button">Open Profile Folder</button>
          <button class="btn-dark" id="checkDiskBtn" type="button">Check Disk Sizes</button>
          <button class="btn-dark" id="clearAllCacheBtn" type="button" title="Clears temporary cache only — all logins stay safe">Clear Temporary Caches</button>
          <button class="btn-rose" id="closeAllBtn" type="button" title="Closes all open profile browser windows cleanly">Close All Open Windows</button>
        </div>
      </div>

      <div class="side-foot">
        <div>Folder: <span id="rootPath" class="mono">./</span></div>
        <div style="margin-top:3px">Browser: <span id="browserPath" class="mono">System Chrome</span></div>
      </div>
    </aside>

    <div class="main-area">
      <div class="wrap">
        <div class="topbar">
          <div class="top-left">
            <button type="button" class="mob-menu-btn" id="mobileMenuBtn">Sidebar</button>
            <div>
              <h1 id="mainViewTitle">All Browser Profiles</h1>
              <div class="sub" id="mainViewSub">Every profile card displays account emails, proxy assignment, IP location, view mode &amp; direct actions right in front of you.</div>
            </div>
          </div>
          <div class="row" style="gap:10px;align-items:center">
            <div style="background:var(--panel2);border:1px solid var(--border);border-radius:10px;padding:3px;display:flex;align-items:center;gap:3px" title="One-click switch between Desktop and Android Phone view">
              <button type="button" id="dashViewDesktopBtn" class="btn-dark" style="padding:6px 12px;font-size:11px;border-radius:8px">Desktop</button>
              <button type="button" id="dashViewAndroidBtn" class="btn-dark" style="padding:6px 12px;font-size:11px;border-radius:8px">Android Phone</button>
            </div>
            <button type="button" id="topCloudSyncBtn" class="btn-cyan" style="padding:6px 12px;font-size:11px;border-radius:8px;display:flex;align-items:center;gap:5px;font-weight:800" title="Sync profiles directly with GitHub without USB drive">
              ☁️ Cloud Sync
            </button>
            <div class="stats">
              <div class="stat"><div class="label">Profiles</div><div class="val" id="statTotal">0</div></div>
              <div class="stat"><div class="label">Signed In</div><div class="val" style="color:#34d399" id="statSigned">0</div></div>
              <div class="stat"><div class="label">Open Now</div><div class="val" style="color:#22d3ee" id="statOpen">0</div></div>
              <div class="stat"><div class="label">Proxies</div><div class="val" style="color:#fbbf24" id="statProxies">0</div></div>
            </div>
          </div>
        </div>

        <div id="toast" class="toast"></div>

        <!-- FIRST-RUN & MULTI-PC CLOUD SYNC WELCOME HERO -->
        <div id="cloudSyncHeroBanner" class="cloud-sync-hero" style="background:linear-gradient(135deg,#0a1528,#0e2347);border:1px solid #1e40af;border-radius:16px;padding:18px;margin-bottom:16px;box-shadow:0 10px 25px -5px rgba(0,0,0,0.5)">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px">
            <div style="display:flex;align-items:center;gap:12px">
              <div style="width:42px;height:42px;border-radius:12px;background:linear-gradient(135deg,#2563eb,#06b6d4);display:flex;align-items:center;justify-content:center;font-size:22px;flex-shrink:0">☁️</div>
              <div>
                <h2 style="margin:0;font-size:16px;font-weight:800;color:#f8fafc">GitHub Cloud Sync &amp; Multi-PC Profile Transfer</h2>
                <div style="font-size:11.5px;color:#94a3b8;margin-top:2px">Move between PCs without USB flash drives. Sync all profiles, logged-in Google sessions, cookies, and proxies directly to your private GitHub repo.</div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px">
              <span id="heroSyncStatusBadge" style="font-size:10px;font-weight:800;padding:3px 8px;border-radius:999px;background:rgba(34,211,238,.15);color:#67e8f9;border:1px solid rgba(34,211,238,.3)">Cloud Ready</span>
              <button type="button" id="dismissHeroBannerBtn" class="btn-dark" style="padding:4px 9px;font-size:11px" title="Hide this banner">✕</button>
            </div>
          </div>

          <!-- 3 Big Action Choices -->
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:14px">
            <!-- 1. Pull Profiles -->
            <div style="background:var(--panel2);border:1px solid #1e3a6a;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:8px">
              <div style="display:flex;align-items:center;gap:8px">
                <span style="font-size:18px">📥</span>
                <span style="font-size:13px;font-weight:800;color:#38bdf8">Pull Profiles from GitHub</span>
              </div>
              <div style="font-size:11px;color:#94a3b8;line-height:1.45;flex:1">
                New PC? Download and restore all profiles, Google account sessions, proxies, and configurations into this folder in the background.
              </div>
              <button type="button" id="heroPullBtn" class="btn-cyan" style="width:100%;padding:9px;font-size:12px;font-weight:800;margin-top:4px">
                📥 Pull &amp; Restore Profiles
              </button>
            </div>

            <!-- 2. Push / Upload -->
            <div style="background:var(--panel2);border:1px solid #1e3a6a;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:8px">
              <div style="display:flex;align-items:center;gap:8px">
                <span style="font-size:18px">📤</span>
                <span style="font-size:13px;font-weight:800;color:#60a5fa">Push / Upload to GitHub</span>
              </div>
              <div style="font-size:11px;color:#94a3b8;line-height:1.45;flex:1">
                Sync current local profiles, logged-in sessions, and proxy lists to your private repo (automatically strips cache bloat so backup is tiny).
              </div>
              <button type="button" id="heroPushBtn" class="btn-blue" style="width:100%;padding:9px;font-size:12px;font-weight:800;margin-top:4px">
                📤 Push &amp; Sync to GitHub
              </button>
            </div>

            <!-- 3. Go to Dashboard -->
            <div style="background:var(--panel2);border:1px solid #1e3a6a;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:8px">
              <div style="display:flex;align-items:center;gap:8px">
                <span style="font-size:18px">🖥️</span>
                <span style="font-size:13px;font-weight:800;color:#34d399">Main Profile Dashboard</span>
              </div>
              <div style="font-size:11px;color:#94a3b8;line-height:1.45;flex:1">
                Already have profiles here? Directly manage, launch, tile windows, and watch streams with real-time leak protection.
              </div>
              <button type="button" id="heroGoDashBtn" class="btn-dark" style="width:100%;padding:9px;font-size:12px;font-weight:800;margin-top:4px">
                💻 Go to Profiles Dashboard
              </button>
            </div>
          </div>

          <!-- Live Progress Bar -->
          <div id="heroProgressWrap" style="display:none;background:var(--panel);border:1px solid #2563eb;border-radius:12px;padding:12px 14px;margin-bottom:8px">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
              <span id="heroProgressStage" style="font-size:12px;font-weight:800;color:#38bdf8">Sync in progress...</span>
              <span id="heroProgressPercent" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:800;color:#67e8f9">0%</span>
            </div>
            <div style="width:100%;height:8px;background:#09152b;border-radius:999px;overflow:hidden;border:1px solid #1e3a6a">
              <div id="heroProgressBar" style="width:0%;height:100%;background:linear-gradient(90deg,#2563eb,#06b6d4,#10b981);transition:width .2s ease"></div>
            </div>
            <div id="heroProgressDetail" style="font-size:11px;color:#94a3b8;margin-top:5px;font-family:'JetBrains Mono',monospace">Initializing...</div>
          </div>
          <div id="heroBackendHint" style="font-size:11px;color:#94a3b8;text-align:right">Credentials are kept strictly on the backend (<code style="color:#67e8f9">.env</code>) and never shown on the dashboard.</div>
        </div>

        <div id="legacyBanner" class="banner" style="display:none">
          <div>
            <strong>Existing profiles found in <span id="legacyPath" class="mono"></span></strong> —
            <span id="legacyDetail"></span>. Copy them into this single folder so everything stays together.
          </div>
          <button class="btn-cyan" id="migrateBtn" type="button">Copy Existing Profiles Here</button>
        </div>

        <div id="leakAlertBanner" class="alert-banner" style="display:none;background:#350c0c;border:1px solid #ef4444;color:#fef2f2">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <span class="blink-leak">⚠️ IP LEAK DETECTED</span>
            <div>
              <strong id="leakAlertTitle">Profile #X is open and exposing your real IP (Nigeria)!</strong>
              <div id="leakAlertDetail" style="font-size:11px;color:#fca5a5;margin-top:2px">Your real home network IP is exposed to websites. Close this browser or switch its proxy immediately.</div>
            </div>
          </div>
          <div class="row" style="gap:8px">
            <button class="btn-rose" id="stopLeakingNowBtn" type="button" style="padding:6px 12px;font-size:11px;font-weight:800">⏹️ Stop Leaking Window</button>
            <button class="btn-dark" id="dismissLeakWarningBtn" type="button" style="padding:6px 10px;font-size:11px">Continue Anyway</button>
          </div>
        </div>

        <div id="activeDeadBanner" class="alert-banner">
          <div><strong id="activeDeadText">Active profile proxy offline</strong></div>
          <div class="row">
            <button class="btn-rose" id="showDeadProfilesBtn" type="button" style="padding:6px 10px;font-size:11px">Show Dead Profiles</button>
            <button class="btn-dark" id="recheckActiveBannerBtn" type="button" style="padding:6px 10px;font-size:11px">Re-Check Active</button>
          </div>
        </div>

        <!-- SECTION: IMPORT CHROME & FLASH DRIVE PROFILES -->
        <div id="sysChromePanel" class="proxy-panel" style="display:none;border-color:rgba(34,211,238,.45)">
          <div class="proxy-head">
            <div>
              <div class="proxy-title">Scan &amp; Copy Profiles from System Chrome or External Flash Drive (Login-Only · Zero Duplicates)</div>
              <div class="proxy-note" id="sysChromeSubtitle">Scanning your computer for Chrome profiles, already-imported slots, and nested sub-accounts...</div>
            </div>
            <div class="row">
              <button class="btn-amber" id="sysChromeSelectMissingBtn" type="button" style="padding:6px 10px;font-size:11px">Select Missing / New Only</button>
              <button class="btn-dark" id="sysChromeMultiFilterBtn" type="button" style="padding:6px 10px;font-size:11px;display:none">Multi-Account Only (0)</button>
              <button class="btn-dark" id="sysChromeSelectAllBtn" type="button" style="padding:6px 10px;font-size:11px">Select All</button>
              <button class="btn-blue" id="sysChromeCloseBtn" type="button" style="padding:6px 12px;font-size:11px">Back to Profiles</button>
            </div>
          </div>

          <div style="background:var(--panel2);border:1px solid var(--border);border-radius:12px;padding:10px 12px;margin-bottom:10px;display:flex;flex-direction:column;gap:8px">
            <div class="row" style="justify-content:space-between;gap:8px;flex-wrap:wrap">
              <div class="row" style="gap:6px;flex-wrap:wrap">
                <span style="font-size:11px;font-weight:800;color:#cbd5e1;text-transform:uppercase;letter-spacing:.04em">Source Drive / Folder:</span>
                <button class="btn-cyan" id="srcSystemChromeBtn" type="button" style="padding:5px 10px;font-size:11px">This PC (System Chrome)</button>
                <span id="externalDrivesChips" class="row" style="gap:6px;flex-wrap:wrap"></span>
                <button class="btn-dark" id="refreshDrivesBtn" type="button" style="padding:5px 9px;font-size:11px" title="Detect newly plugged-in USB / flash drives">Refresh USB Drives</button>
              </div>
              <span id="sysSourceModeBadge" class="disk-tag">Source: System Chrome</span>
            </div>
            <div class="row" style="gap:8px;flex-wrap:nowrap">
              <input id="customSourcePathInput" type="text" placeholder="Paste USB / flash drive or backup folder path (e.g. E:\\ChromeBackup or /media/usb/profiles)..." style="flex:1;padding:7px 10px;font-size:12px" />
              <button class="btn-dark" id="browseSourceFolderBtn" type="button" style="padding:7px 11px;font-size:11px;white-space:nowrap">Browse Folder...</button>
              <button class="btn-cyan" id="scanSourceFolderBtn" type="button" style="padding:7px 12px;font-size:11px;white-space:nowrap">Scan Folder</button>
            </div>
          </div>
          <div class="mode-bar" style="margin-top:0;margin-bottom:10px">
            <div class="row" style="gap:10px;flex-wrap:wrap">
              <span style="font-size:11px;font-weight:800;color:#cbd5e1;text-transform:uppercase;letter-spacing:.04em">What To Copy:</span>
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0;background:var(--panel);border:1px solid rgba(34,211,238,.4);padding:6px 10px;border-radius:8px" title="Copies ONLY Cookies, Preferences, Local State & login storage — skips Extensions, IndexedDB & History so GBs shrink to MBs">
                <input type="radio" name="sysChromeCopyMode" id="sysModeLoginOnly" value="login_only" checked />
                <span><strong>Login-Only Fast Copy</strong> <span id="sysModeLoginSize" class="mono" style="font-size:10px"></span> (no extensions/bloat)</span>
              </label>
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0;background:var(--panel);border:1px solid var(--border);padding:6px 10px;border-radius:8px" title="Copies everything in the profile except temporary caches">
                <input type="radio" name="sysChromeCopyMode" id="sysModeFull" value="full" />
                <span><strong>Full Profile</strong> <span id="sysModeFullSize" class="mono" style="font-size:10px"></span></span>
              </label>
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0;background:rgba(167,139,250,.12);border:1px solid rgba(167,139,250,.4);padding:6px 10px;border-radius:8px" title="Creates 1 separate dashboard profile slot for each missing nested sub-account email inside a Chrome profile">
                <input type="checkbox" id="sysSplitSubAccountsToggle" checked />
                <span style="color:#e9d5ff"><strong>Split sub-accounts into separate slots</strong></span>
              </label>
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0;background:rgba(16,185,129,.12);border:1px solid rgba(16,185,129,.35);padding:6px 10px;border-radius:8px" title="Automatically skips accounts already present in ./profiles/ and imports ONLY missing accounts">
                <input type="checkbox" id="sysSkipDuplicatesToggle" checked />
                <span style="color:#a7f3d0"><strong>Skip existing (no duplicates)</strong></span>
              </label>
            </div>
            <span id="sysChromeMultiSummary" style="font-size:11px;color:#ddd6fe;display:none"></span>
          </div>
          <div id="sysChromeSummaryPills" class="proxy-stats" style="margin-top:0;margin-bottom:10px;display:none"></div>
          <div id="sysChromeResumeBanner" class="banner" style="display:none;margin-bottom:10px">
            <div>
              <strong id="sysChromeResumeTitle">Unfinished Chrome copy found!</strong>
              <div id="sysChromeResumeSub" style="font-size:11px;color:#cbd5e1;margin-top:2px"></div>
            </div>
            <div class="row">
              <button class="btn-green" id="sysChromeResumeBtn" type="button" style="padding:6px 11px;font-size:11px">Resume Where I Stopped</button>
              <button class="btn-dark" id="sysChromeDiscardBtn" type="button" style="padding:6px 10px;font-size:11px">Start Fresh</button>
            </div>
          </div>
          <div id="sysChromeLockWarn" class="warn-inline" style="display:none;margin-bottom:10px;font-size:11px;padding:8px 10px">
            Chrome looks like it is currently open. Close all System Chrome windows first so cookie files copy cleanly without being skipped.
          </div>
          <div id="sysChromeProgressBox" style="display:none;background:var(--panel2);border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:12px">
            <div class="row" style="justify-content:space-between;margin-bottom:6px">
              <strong id="sysChromeOverallText" style="font-size:12px;color:#f8fafc">Copying...</strong>
              <div class="row" style="gap:6px">
                <span id="sysChromeOverallEta" class="disk-tag"></span>
                <button class="btn-rose" id="sysChromeCancelBtn" type="button" style="padding:4px 9px;font-size:10px;display:none">Pause / Stop</button>
                <button class="btn-green" id="sysChromeResumeInlineBtn" type="button" style="padding:4px 10px;font-size:10px;display:none">Resume</button>
                <button class="btn-dark" id="sysChromeDismissJobBtn" type="button" style="padding:4px 9px;font-size:10px;display:none">Done</button>
              </div>
            </div>
            <div class="progress-bar" style="margin-bottom:10px"><div class="progress-fill" id="sysChromeOverallFill"></div></div>
            <div id="sysChromeItemProgress" style="display:flex;flex-direction:column;gap:8px;max-height:240px;overflow-y:auto"></div>
          </div>
          <div id="sysChromeList" class="chrome-tbl-wrap"></div>
          <div class="row" style="justify-content:space-between">
            <span id="sysChromeFooterInfo" style="font-size:11px;color:#94a3b8">Copies into <strong>new empty slots</strong> in <span class="mono">./profiles/</span> (skips existing accounts to avoid duplicates). Your original Chrome folder is <strong>never modified</strong>.</span>
            <button class="btn-green" id="sysChromeCopyBtn" type="button">Copy Selected Safely</button>
          </div>
        </div>

        <!-- SECTION: BLOAT & CACHE CLEANUP -->
        <div id="cleanupPanel" class="proxy-panel" style="display:none;border-color:rgba(16,185,129,.45)">
          <div class="proxy-head">
            <div>
              <div class="proxy-title" style="color:var(--green)">Profile Bloat &amp; Cache Cleanup Utility (Preserves All Logins)</div>
              <div class="proxy-note" id="cleanupSubtitle">Strips heavy browser caches, extension bloat &amp; unused files without ever signing you out of YouTube or any other website.</div>
            </div>
            <div class="row">
              <button class="btn-dark" id="cleanupScanBtn" type="button" style="padding:6px 10px;font-size:11px">Re-Scan Profiles</button>
              <button class="btn-blue" id="cleanupCloseBtn" type="button" style="padding:6px 12px;font-size:11px">Back to Profiles</button>
            </div>
          </div>

          <div style="background:rgba(16,185,129,.1);border:1px solid rgba(16,185,129,.35);border-radius:10px;padding:9px 12px;margin-bottom:12px;font-size:11px;color:#d1fae5;line-height:1.5">
            <strong>100% Login Safe Across Every Website:</strong> Clearing caches or stripping bloat <strong>NEVER deletes</strong> <span class="mono">Cookies</span>, <span class="mono">Preferences</span>, <span class="mono">Local Storage</span>, <span class="mono">Session Storage</span>, <span class="mono">Login Data</span>, <span class="mono">Web Data</span>, or <span class="mono">Local State</span>. You stay logged into YouTube AND all your other sites.
          </div>

          <div id="cleanupStatsGrid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin-bottom:12px">
            <div class="stat"><div class="label">Total Disk Used</div><div class="val" id="cleanupTotSize">0 MB</div></div>
            <div class="stat"><div class="label">Safe Cache Bloat</div><div class="val" style="color:#22d3ee" id="cleanupCacheSize">0 MB</div></div>
            <div class="stat"><div class="label">Extensions &amp; Bloat</div><div class="val" style="color:#fbbf24" id="cleanupBloatSize">0 MB</div></div>
            <div class="stat"><div class="label">IndexedDB (Kept Safe)</div><div class="val" style="color:#a7f3d0" id="cleanupIdbSize">0 MB</div></div>
          </div>

          <div class="mode-bar" style="margin-top:0;margin-bottom:12px">
            <div class="row" style="gap:14px;flex-wrap:wrap">
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0" title="Every time you close a profile window after watching or browsing, automatically removes temporary caches only — keeps ALL website logins 100% safe">
                <input type="checkbox" id="autoCleanOnExitToggle" />
                <span><strong>Auto-clean safe caches after closing any profile</strong> (never signs out any website)</span>
              </label>
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0" title="Leave unchecked so websites that store auth tokens inside IndexedDB remain signed in">
                <input type="checkbox" id="cleanupIncludeIdbToggle" />
                <span style="color:#fde68a">Also strip heavy IndexedDB during Bloat Strip (may log out offline/web-app sites)</span>
              </label>
            </div>
            <div class="row" style="gap:8px">
              <button class="btn-cyan" id="cleanupCacheOnlyBtn" type="button" style="padding:7px 12px;font-size:11px">Clean Caches Only (Safe Anytime)</button>
              <button class="btn-green" id="cleanupStripBloatBtn" type="button" style="padding:7px 12px;font-size:11px">Strip Extensions &amp; Bloat (Keep Logins)</button>
            </div>
          </div>

          <div id="cleanupProfileList" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:8px;max-height:360px;overflow-y:auto"></div>
        </div>

        <!-- SECTION: PROXIES & AUTO-DETECT -->
        <div id="proxiesSectionPanel" class="proxy-panel" style="display:none">
          <div class="proxy-head">
            <div>
              <div class="proxy-title">Proxies &amp; Mixed-File Auto-Detect (HTTP · HTTPS · SOCKS4 · SOCKS5)</div>
              <div class="proxy-note">Import <strong>one mixed file</strong> (<span class="mono">.txt</span> / <span class="mono">.csv</span>) or paste HTTP, HTTPS, SOCKS4 &amp; SOCKS5 together. Test alive vs dead &amp; YouTube HTTPS, and choose which type to rotate or assign.</div>
            </div>
            <div class="row">
              <button class="btn-dark" id="toggleListBtn" type="button">Show Proxy List (0)</button>
              <button class="btn-dark" id="toggleImportBtn" type="button">Hide Box</button>
              <button class="btn-blue" id="backFromProxiesBtn" type="button">Back to Profiles</button>
            </div>
          </div>

          <div id="importBody">
            <textarea id="proxyTextarea" placeholder="Mix any types together in one file or paste here:&#10;http://user:pass@1.2.3.4:8080&#10;socks4://5.6.7.8:1080&#10;socks5://user:pass@9.10.11.12:1080&#10;89.230.243.11:1080   (auto-detected when tested!)&#10;# HTTP&#10;45.38.107.97:6014:username:password"></textarea>
            <input type="file" id="proxyFileInput" accept=".txt,.csv,.list,.conf,.log" style="display:none" />
            <div class="row" style="margin-top:10px">
              <select id="defaultScheme" style="max-width:155px" title="Used only for bare ip:port lines without http:// or socks5://">
                <option value="auto">Auto-Detect Bare</option>
                <option value="socks5">Fallback: SOCKS5</option>
                <option value="socks4">Fallback: SOCKS4</option>
                <option value="http">Fallback: HTTP</option>
                <option value="https">Fallback: HTTPS</option>
              </select>
              <button class="btn-dark" id="importFileBtn" type="button">Import File (.txt/.csv)</button>
              <button class="btn-cyan" id="importReplaceBtn" type="button">Import &amp; Replace</button>
              <button class="btn-dark" id="importAppendBtn" type="button">Append</button>
              <button class="btn-green" id="checkAllIpsBtn" type="button">Test All Proxies</button>
              <button class="btn-amber" id="cleanAssignBtn" type="button">Remove Dead &amp; Assign</button>
              <button class="btn-rose" id="clearProxiesBtn" type="button">Clear All</button>
            </div>

            <div class="row" style="margin-top:10px;gap:16px">
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0">
                <input type="checkbox" id="ytCheckToggle" checked />
                <span>Also run HTTPS <strong>YouTube reachability check</strong> (blocks, CAPTCHA &amp; sign-in flags)</span>
              </label>
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0">
                <input type="checkbox" id="onlyYtOkToggle" />
                <span>Remove Dead keeps <strong>only YouTube OK</strong> proxies</span>
              </label>
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0">
                <input type="checkbox" id="stickySignedInToggle" checked />
                <span><strong>Sticky signed-in profiles</strong> (keep working IP on signed-in accounts)</span>
              </label>
            </div>
          </div>

          <div class="mode-bar">
            <div class="row" style="gap:10px">
              <span style="font-size:11px;font-weight:800;color:#cbd5e1;text-transform:uppercase;letter-spacing:.04em">Which Proxy Type To Use:</span>
              <select id="proxyFilterMode" style="max-width:215px;padding:7px 10px;font-size:12px">
                <option value="all_rotate">Rotate All Alive (Any Type)</option>
                <option value="socks5">Use Only SOCKS5</option>
                <option value="socks4">Use Only SOCKS4</option>
                <option value="socks_all">Use Only SOCKS (4 + 5)</option>
                <option value="http">Use Only HTTP</option>
                <option value="https">Use Only HTTPS</option>
                <option value="http_all">Use Only HTTP + HTTPS</option>
              </select>
              <button class="btn-cyan" id="rotateNowBtn" type="button" style="padding:7px 11px;font-size:11px">Rotate / Apply Now</button>
            </div>
            <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0">
              <input type="checkbox" id="rotateOnLaunchToggle" />
              <span>Auto-rotate IP on each <strong>Watch Video</strong> launch</span>
            </label>
          </div>

          <div class="export-row">
            <span class="mini-label">Health &amp; Export:</span>
            <button class="btn-dark" id="checkActiveProxiesBtn" type="button" style="padding:5px 10px;font-size:11px">Check Active Proxies</button>
            <button class="btn-dark" data-export-scope="alive" data-export-type="all" type="button" style="padding:5px 9px;font-size:11px">Export Alive (.txt)</button>
            <button class="btn-dark" data-export-scope="yt_ok" data-export-type="all" type="button" style="padding:5px 9px;font-size:11px">Export YouTube OK</button>
            <button class="btn-dark" data-export-scope="alive" data-export-type="http" type="button" style="padding:5px 9px;font-size:11px">HTTP</button>
            <button class="btn-dark" data-export-scope="alive" data-export-type="https" type="button" style="padding:5px 9px;font-size:11px">HTTPS</button>
            <button class="btn-dark" data-export-scope="alive" data-export-type="socks4" type="button" style="padding:5px 9px;font-size:11px">SOCKS4</button>
            <button class="btn-dark" data-export-scope="alive" data-export-type="socks5" type="button" style="padding:5px 9px;font-size:11px">SOCKS5</button>
          </div>

          <div class="proxy-stats" id="proxyStatsBar"></div>
          <div class="type-grid" id="proxyTypeGrid"></div>

          <div class="ask-bar" id="chooseModePrompt">
            <div class="ask-title" id="askTitle">Scan complete — which proxy type do you want to use?</div>
            <div class="ask-sub" id="askSub"></div>
            <div class="row" id="askButtons"></div>
          </div>

          <div class="progress-wrap" id="progressWrap">
            <div class="progress-top">
              <span id="progressText">Testing proxies...</span>
              <button class="btn-rose" type="button" id="stopCheckBtn" style="padding:4px 10px;font-size:10px">Stop</button>
            </div>
            <div class="progress-bar"><div class="progress-fill" id="progressFill"></div></div>
          </div>

          <div class="proxy-list" id="proxyList"></div>
        </div>

        <!-- SECTION: WINDOW GRID, BATCH WAVE & AUTO-CLOSE TIMER -->
        <div id="gridSectionPanel" class="proxy-panel" style="display:none">
          <div class="proxy-head">
            <div>
              <div class="proxy-title">Android Phone Farm Grid, Resizing &amp; Open Delay Timer</div>
              <div class="proxy-note">Resize miniature Android phone windows so 10, 20, 50, or 100 screens fit cleanly side-by-side without overlapping, and open one after another every 2–3 seconds.</div>
            </div>
            <div class="row">
              <button class="btn-cyan" id="setAllAndroidBtn" type="button" style="padding:6px 11px;font-size:11px">Switch All Profiles to Android Mode</button>
              <button class="btn-blue" id="backFromGridBtn" type="button">Back to Profiles</button>
            </div>
          </div>

          <div class="drawer" style="margin-bottom:14px">
            <div class="drawer-box">
              <div class="drawer-title">Phone Farm Grid &amp; Window Resize</div>
              <div>
                <label>Grid Layout Preset (up to 100 Windows on 1 Screen)</label>
                <select id="tileLayoutSelect" title="Works cleanly for Android Phone Farm, iPhone & Desktop windows">
                  <option value="auto">Auto Phone-Farm Fit (scales from 2 to 100 screens)</option>
                  <option value="phone_farm_auto">Portrait Phone Farm Auto (9:16 tiles)</option>
                  <option value="mobile_row">Android Row Strip (up to 10 across)</option>
                  <option value="10x1">10×1 Grid (10 windows)</option>
                  <option value="10x2">10×2 Grid (20 windows)</option>
                  <option value="10x3">10×3 Grid (30 windows)</option>
                  <option value="10x4">10×4 Grid (40 windows)</option>
                  <option value="10x5">10×5 Grid (50 windows)</option>
                  <option value="12x4">12×4 Grid (48 windows)</option>
                  <option value="15x4">15×4 Grid (60 windows)</option>
                  <option value="20x5">20×5 Grid (100 Phone Farm — Portrait)</option>
                  <option value="25x4">25×4 Grid (100 Phone Farm — Slim)</option>
                  <option value="10x10">10×10 Grid (100 Mini Tiles)</option>
                  <option value="8x2">8×2 Grid (16 windows)</option>
                  <option value="6x2">6×2 Grid (12 windows)</option>
                  <option value="5x2">5×2 Grid (10 windows)</option>
                  <option value="4x4">4×4 Grid (16 windows)</option>
                  <option value="3x3">3×3 Grid (9 windows)</option>
                  <option value="2x2">2×2 Grid (4 windows)</option>
                  <option value="off">Off</option>
                </select>
              </div>
              <div class="row">
                <div style="flex:1">
                  <label>Custom Window Width (px, 0=Auto)</label>
                  <input id="tileCustomWInput" type="number" min="0" max="1200" value="0" placeholder="0 = Auto-fit" />
                </div>
                <div style="flex:1">
                  <label>Custom Window Height (px, 0=Auto)</label>
                  <input id="tileCustomHInput" type="number" min="0" max="1400" value="0" placeholder="0 = Auto-fit" />
                </div>
                <div style="flex:1">
                  <label>Android App Zoom Scale (0=Auto)</label>
                  <input id="mobileScaleInput" type="number" min="0" max="1.5" step="0.05" value="0" placeholder="0 = Auto" title="Automatically shrinks webpage inside tiny 100-window tiles so video players fit cleanly" />
                </div>
              </div>
              <div class="row">
                <div style="flex:1">
                  <label>Your Monitor Width (px)</label>
                  <input id="screenWInput" type="number" min="800" max="7680" value="1920" />
                </div>
                <div style="flex:1">
                  <label>Your Monitor Height (px)</label>
                  <input id="screenHInput" type="number" min="600" max="4320" value="1080" />
                </div>
              </div>
              <div id="gridPreviewHint" style="background:rgba(34,211,238,.08);border:1px solid rgba(34,211,238,.3);border-radius:8px;padding:7px 10px;font-size:11px;color:#cffafe">
                20×5 fits 100 Android screens on 1920×1080 (~92×198px each)
              </div>
              <label class="chk-row" style="margin:0;text-transform:none;letter-spacing:0">
                <input type="checkbox" id="tileCompactAppToggle" checked />
                <span>Compact Android Frame (--app mode: removes tab/address bar so 100 phones fit cleanly)</span>
              </label>
            </div>

            <div class="drawer-box">
              <div class="drawer-title">One-By-One Open Delay &amp; Auto-Close Timer</div>
              <div class="row">
                <div style="flex:1">
                  <label>Open Next Profile Every (seconds)</label>
                  <input id="gridStaggerDelayInput" type="number" min="0" max="30" value="3" title="Opens Profile 1 -> waits 3s -> opens Profile 2 into next grid slot" />
                </div>
                <div style="flex:1">
                  <label>Wave Pause Size (if 0s above)</label>
                  <input id="batchSizeInput" type="number" min="1" max="25" value="5" />
                </div>
                <div style="flex:1">
                  <label>Wave Pause (sec)</label>
                  <input id="batchDelayInput" type="number" min="0" max="30" value="2" />
                </div>
              </div>
              <div class="row" style="gap:8px">
                <button class="btn-cyan" id="saveLayoutBtn" type="button" style="flex:1">Save Grid, Size &amp; Delay Settings</button>
                <button class="btn-dark" id="resetTileSizeBtn" type="button" title="Reset custom width/height/zoom back to Auto-Fit">Reset to Auto-Fit</button>
              </div>
              <div style="border-top:1px solid #162844;padding-top:10px;margin-top:4px">
                <label>Auto-Close All Open Windows After (Minutes)</label>
                <div class="row">
                  <input id="timerMinutesInput" type="number" min="1" max="1440" value="60" style="width:90px" />
                  <button class="btn-amber" id="startTimerBtn" type="button">Start Timer</button>
                  <button class="btn-dark" id="cancelTimerBtn" type="button" style="display:none">Cancel Timer</button>
                  <span id="timerCountdown" class="timer-pill"></span>
                </div>
              </div>
            </div>
          </div>

          <div class="info-foot" style="margin-top:0">
            <div><strong>One folder &amp; safe updates:</strong> Profiles (<span class="mono">./profiles/</span>), proxies (<span class="mono">./proxies.json</span>), and state (<span class="mono">./manager-state.json</span>) stay separate from <span class="mono">server.mjs</span>. Dropping a portable Chrome folder inside <span class="mono">./chrome/</span> works automatically.</div>
            <div id="linuxStoreRow" class="toggle-row" style="display:none">
              <input type="checkbox" id="basicStoreToggle" />
              <label for="basicStoreToggle" style="margin:0;text-transform:none;letter-spacing:0;color:#cbd5e1;font-weight:600;cursor:pointer">
                Linux Portable Login Mode (<span class="mono">--password-store=basic</span>) — helps keep new profiles readable across Linux PCs (do not toggle on already-signed-in profiles).
              </label>
            </div>
          </div>
        </div>

        <!-- SECTION: LAUNCH LINKS & PRESETS -->
        <div id="toolsDrawer" class="proxy-panel" style="display:none">
          <div class="proxy-head">
            <div>
              <div class="proxy-title">Launch Links &amp; Saved Presets</div>
              <div class="proxy-note">Paste a YouTube or website link to open profiles right away, or save favorite links and copy snippets for later.</div>
            </div>
            <button class="btn-blue" id="backFromToolsBtn" type="button">Back to Profiles</button>
          </div>

          <div style="background:rgba(16,185,129,.08);border:1px solid rgba(16,185,129,.35);border-radius:12px;padding:12px 14px;margin-bottom:14px">
            <div style="font-size:12px;font-weight:800;color:#6ee7b7;margin-bottom:8px">Quick Link Launchpad (Paste Link → Pick How Many Profiles → Start)</div>
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <input id="toolsLaunchUrlInput" type="text" placeholder="Paste YouTube video / channel link (https://www.youtube.com/watch?v=...)..." style="flex:2;min-width:240px" />
              <div class="row" style="gap:5px;flex-wrap:nowrap">
                <span class="mini-label">Profiles:</span>
                <input id="toolsLaunchCountInput" type="number" min="1" max="500" value="2" style="width:72px" title="How many profiles to open sequentially" />
              </div>
              <div class="row" style="gap:5px;flex-wrap:nowrap">
                <span class="mini-label">Delay(s):</span>
                <input id="toolsStaggerInput" type="number" min="0" max="30" value="3" style="width:62px" title="Seconds between opening each window" />
              </div>
              <button class="btn-green" id="toolsLaunchBtn" type="button">Start Opening in Grid</button>
            </div>
          </div>

          <div class="drawer">
            <div class="drawer-box">
              <div class="drawer-title">Saved Link Presets</div>
              <div class="row">
                <input id="newLinkLabel" class="mini-input" type="text" placeholder="Label (e.g. Main Video)" style="flex:1;min-width:120px" />
                <input id="newLinkUrl" class="mini-input" type="text" placeholder="https://youtube.com/..." style="flex:1.5;min-width:160px" />
                <button class="btn-cyan" id="addLinkBtn" type="button" style="padding:6px 10px;font-size:11px">Save Link</button>
              </div>
              <div id="savedLinksList" style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto"></div>
            </div>

            <div class="drawer-box">
              <div class="drawer-title">Saved Notes &amp; Text Snippets</div>
              <div class="row">
                <input id="newSnippetLabel" class="mini-input" type="text" placeholder="Note label" style="flex:1;min-width:120px" />
                <button class="btn-cyan" id="addSnippetBtn" type="button" style="padding:6px 10px;font-size:11px">Save Note</button>
              </div>
              <textarea id="newSnippetText" placeholder="Save notes or text snippets to copy manually..." style="min-height:58px;font-family:inherit;font-size:12px"></textarea>
              <div id="snippetsList" style="display:flex;flex-direction:column;gap:6px;max-height:230px;overflow-y:auto"></div>
            </div>
          </div>
        </div>

        <!-- SECTION: GITHUB CLOUD SYNC -->
        <div id="githubSyncPanel" class="proxy-panel" style="display:none;border-color:rgba(37,99,235,.45)">
          <div class="proxy-head">
            <div>
              <div class="proxy-title" style="color:#60a5fa">☁️ GitHub Cloud Sync &amp; Multi-PC Transfer</div>
              <div class="proxy-note">Sync and transfer all profiles, cookies, Google logins, proxies, and states directly to a private GitHub repository without USB flash drives.</div>
            </div>
            <button class="btn-blue" id="backFromGithubBtn" type="button">Back to Profiles</button>
          </div>

          <!-- Backend Connection Status Box (No Tokens Shown on Dashboard) -->
          <div style="background:var(--panel2);border:1px solid #1e3a6a;border-radius:14px;padding:16px;margin-bottom:16px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
              <div>
                <div style="font-size:13px;font-weight:800;color:#93c5fd">🔒 Backend Cloud Connection</div>
                <div style="font-size:11.5px;color:#94a3b8;margin-top:3px">
                  GitHub credentials stay hidden on your server backend — nothing is ever entered or displayed in the dashboard.
                </div>
              </div>
              <div class="row" style="gap:8px;align-items:center">
                <span id="ghConnStatusBadge" style="font-size:11px;font-weight:800;color:#94a3b8;padding:5px 10px;border-radius:999px;background:rgba(15,23,42,.8);border:1px solid #1e3a6a">Checking...</span>
                <button class="btn-dark" id="testGhConnBtn" type="button" style="padding:8px 14px;font-size:11.5px">Test Connection</button>
              </div>
            </div>

            <div id="ghBackendSetupNote" style="display:none;margin-top:12px;padding:10px 12px;border-radius:8px;background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.35);font-size:11px;color:#fde68a;line-height:1.5">
              <strong>Backend setup needed:</strong> Open the <code style="color:#fff">.env</code> file inside this folder (or copy <code style="color:#fff">.env.example</code> to <code style="color:#fff">.env</code>) and fill in <code style="color:#67e8f9">GITHUB_TOKEN</code>, <code style="color:#67e8f9">GITHUB_REPO</code> (<span class="mono">owner/repo</span>), and <code style="color:#67e8f9">GITHUB_BRANCH</code>, then click <strong>Test Connection</strong>.
            </div>
          </div>

          <!-- Actions Grid -->
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-bottom:16px">
            <!-- Push Card -->
            <div style="background:var(--panel2);border:1px solid #1e3a6a;border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:10px">
              <div style="display:flex;align-items:center;gap:10px">
                <span style="font-size:22px">📤</span>
                <div>
                  <div style="font-size:14px;font-weight:800;color:#60a5fa">Push Profiles to GitHub</div>
                  <div style="font-size:11px;color:#94a3b8">Upload local profiles, sessions, and proxies</div>
                </div>
              </div>
              <p style="font-size:11.5px;color:#cbd5e1;line-height:1.5;margin:0;flex:1">
                Compresses all profiles into a lightweight cloud backup. Temporary cache folders (<code style="color:#6ee7b7">Cache, Code Cache, GPUCache</code>) are automatically excluded so the backup is fast and compact (~15-25MB) while keeping 100% of cookies, logins, and accounts safe.
              </p>
              <button class="btn-blue" id="panelPushBtn" type="button" style="padding:10px;font-weight:800;font-size:12px">
                📤 Push &amp; Sync to GitHub Now
              </button>
            </div>

            <!-- Pull Card -->
            <div style="background:var(--panel2);border:1px solid #1e3a6a;border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:10px">
              <div style="display:flex;align-items:center;gap:10px">
                <span style="font-size:22px">📥</span>
                <div>
                  <div style="font-size:14px;font-weight:800;color:#38bdf8">Pull Profiles from GitHub</div>
                  <div style="font-size:11px;color:#94a3b8">Restore onto this PC from your private repo</div>
                </div>
              </div>
              <p style="font-size:11.5px;color:#cbd5e1;line-height:1.5;margin:0;flex:1">
                Moved to another laptop or PC? Click Pull to download your cloud backup directly into this folder. All 111 browser profiles, proxies, presets, and logged-in accounts will be immediately restored ready to launch!
              </p>
              <button class="btn-cyan" id="panelPullBtn" type="button" style="padding:10px;font-weight:800;font-size:12px">
                📥 Pull &amp; Restore Profiles Now
              </button>
            </div>
          </div>

          <!-- Progress Box -->
          <div id="panelProgressWrap" style="display:none;background:var(--panel2);border:1px solid #2563eb;border-radius:14px;padding:16px;margin-bottom:16px">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
              <span id="panelProgressStage" style="font-size:13px;font-weight:800;color:#38bdf8">Syncing...</span>
              <span id="panelProgressPercent" style="font-family:'JetBrains Mono',monospace;font-size:13px;font-weight:800;color:#67e8f9">0%</span>
            </div>
            <div style="width:100%;height:10px;background:#081326;border-radius:999px;overflow:hidden;border:1px solid #1e3a6a">
              <div id="panelProgressBar" style="width:0%;height:100%;background:linear-gradient(90deg,#2563eb,#06b6d4,#10b981);transition:width .2s ease"></div>
            </div>
            <div id="panelProgressDetail" style="font-size:11px;color:#94a3b8;margin-top:7px;font-family:'JetBrains Mono',monospace">Initializing connection...</div>
          </div>

          <!-- Sync History & Status Summary -->
          <div style="background:var(--panel2);border:1px solid #162844;border-radius:14px;padding:14px;font-size:11.5px;color:#cbd5e1">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
              <div>
                <span style="color:#94a3b8">Last Sync Status: </span>
                <strong id="panelLastSyncText" style="color:#f8fafc">Never synced</strong>
              </div>
              <div style="color:#94a3b8">
                Local Profiles: <span id="panelLocalCount" class="mono">0</span> | Configured Repo: <span id="panelRepoText" class="mono">Not set</span>
              </div>
            </div>
          </div>
        </div>

        <!-- SECTION: PROFILES MAIN VIEW -->
        <div id="profilesMainSection">
          <div class="launch-bar" style="border-color:rgba(16,185,129,.35)">
            <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:9px">
              <div style="flex:2;min-width:260px">
                <label style="margin-bottom:4px">1. Paste YouTube Link (or Type Search Keyword)</label>
                <div class="row" style="gap:6px;flex-wrap:nowrap">
                  <input id="urlInput" type="text" placeholder="https://www.youtube.com/watch?v=... (or paste multiple via Multi-Links)" style="flex:1" />
                  <button class="btn-dark" id="quickSaveUrlBtn" type="button" style="padding:8px 10px;font-size:11px;white-space:nowrap" title="Save this link into Launch Links & Presets">Save Link</button>
                </div>
              </div>
              <div style="min-width:130px">
                <label style="margin-bottom:4px">Search Engine</label>
                <select id="searchEngineSelect" style="padding:8px 10px;font-size:12px" title="Used if you type a keyword instead of a URL">
                  <option value="google">Google</option>
                  <option value="youtube">YouTube</option>
                  <option value="bing">Bing</option>
                  <option value="duckduckgo">DuckDuckGo</option>
                </select>
              </div>
              <div style="min-width:165px;max-width:210px">
                <label style="margin-bottom:4px">Saved Link Presets</label>
                <select id="savedLinksSelect" style="padding:8px 10px;font-size:12px">
                  <option value="">Load Saved Link...</option>
                </select>
              </div>
              <div style="align-self:flex-end">
                <button class="btn-dark" id="toggleMultiUrlBtn" type="button" style="padding:9px 12px">Multi-Links</button>
              </div>
            </div>

            <div class="row" style="gap:10px;flex-wrap:wrap;padding-top:9px;border-top:1px solid #152847;align-items:flex-end">
              <div>
                <label style="margin-bottom:4px">2. How Many Profiles?</label>
                <div class="row" style="gap:4px;flex-wrap:nowrap">
                  <input id="launchCountInput" type="number" min="1" max="500" placeholder="All" style="width:68px;padding:7px 9px;font-size:12px;font-weight:800" title="Exact number of profiles to open (e.g. 2, 10, 50, 100). Leave blank for All." />
                  <button type="button" class="btn-dark" data-qty="2" style="padding:6px 8px;font-size:10px">2</button>
                  <button type="button" class="btn-dark" data-qty="10" style="padding:6px 8px;font-size:10px">10</button>
                  <button type="button" class="btn-dark" data-qty="50" style="padding:6px 8px;font-size:10px">50</button>
                  <button type="button" class="btn-dark" data-qty="100" style="padding:6px 8px;font-size:10px">100</button>
                  <button type="button" class="btn-dark" data-qty="" style="padding:6px 8px;font-size:10px">All</button>
                </div>
              </div>

              <div>
                <label style="margin-bottom:4px">Open Scope</label>
                <select id="launchScopeSelect" style="width:auto;min-width:138px;padding:7px 9px;font-size:11.5px" title="Choose signed-in profiles only, or any closed profiles">
                  <option value="signed_in">Signed-In Profiles</option>
                  <option value="all_closed">All Closed Profiles</option>
                </select>
              </div>

              <div>
                <label style="margin-bottom:4px">3. Open Delay (each)</label>
                <div class="row" style="gap:4px;flex-wrap:nowrap">
                  <input id="staggerDelayInput" type="number" min="0" max="30" value="3" style="width:58px;padding:7px 8px;font-size:12px" title="Wait X seconds before opening the next window into its grid tile" />
                  <span class="disk-tag">sec</span>
                </div>
              </div>

              <div>
                <label style="margin-bottom:4px">4. Window Style &amp; Phone Farm Grid</label>
                <div class="row" style="gap:6px;flex-wrap:nowrap">
                  <select id="launchViewOverride" style="width:auto;min-width:148px;padding:7px 9px;font-size:11.5px" title="Force Android phone mode for all opening windows">
                    <option value="">Style: Profile Default</option>
                    <option value="android">Android Phone Farm</option>
                    <option value="iphone">iPhone Mini Grid</option>
                    <option value="desktop">Desktop Browser</option>
                  </select>
                  <select id="launchTilePreset" style="width:auto;min-width:160px;padding:7px 9px;font-size:11.5px" title="How opened windows arrange themselves across your screen">
                    <option value="auto">Grid: Auto Phone Fit</option>
                    <option value="phone_farm_auto">Grid: Portrait Farm</option>
                    <option value="10x2">Grid: 10×2 (20)</option>
                    <option value="10x5">Grid: 10×5 (50)</option>
                    <option value="20x5">Grid: 20×5 (100 Phones)</option>
                    <option value="10x10">Grid: 10×10 (100 Mini)</option>
                    <option value="25x4">Grid: 25×4 (100 Slim)</option>
                    <option value="off">Grid: Off</option>
                  </select>
                  <button type="button" class="btn-dark" id="openGridResizeBtn" style="padding:7px 9px;font-size:11px" title="Set exact Android window Width × Height or Zoom Scale">Resize...</button>
                </div>
              </div>

              <div style="margin-left:auto">
                <button class="btn-green" id="launchAllBtn" type="button" style="padding:9px 18px;font-size:13px">Start Opening Profiles</button>
              </div>
            </div>

            <div id="launchQueueBanner" class="banner" style="display:none;margin-top:10px;margin-bottom:0;padding:8px 12px">
              <div>
                <strong id="launchQueueText">Opening 1 of 2 (Profile 1) into grid...</strong>
                <div id="launchQueueSub" class="disk-tag" style="margin-top:2px;color:#cbd5e1"></div>
              </div>
              <button class="btn-rose" id="stopLaunchQueueBtn" type="button" style="padding:5px 11px;font-size:11px">Stop Queue</button>
            </div>

            <div id="multiUrlWrap" style="display:none;margin-top:8px">
              <textarea id="multiUrlInput" placeholder="Paste multiple website links or search keywords (one per line)&#10;Profile 1 opens line 1, Profile 2 opens line 2, rotating through your list..." style="min-height:66px"></textarea>
            </div>
          </div>

          <div class="filter-bar">
            <div class="row" style="gap:7px;flex:1;min-width:260px">
              <input id="profileSearchInput" class="mini-input" type="text" placeholder="Search name, email, group, note, IP, country..." style="flex:1;min-width:200px;max-width:340px" />
              <button type="button" class="fchip active" data-pfilter="all">All</button>
              <button type="button" class="fchip" data-pfilter="signed_in">Signed In</button>
              <button type="button" class="fchip" data-pfilter="multi_account" id="multiAcctFilterChip">Multi-Account</button>
              <button type="button" class="fchip" data-pfilter="open">Open Now</button>
              <button type="button" class="fchip" data-pfilter="dead_proxy" id="deadFilterChip">Dead Proxy</button>
              <button type="button" class="fchip" data-pfilter="leaking" id="leakingFilterChip" style="display:none;background:rgba(239,68,68,.16);color:#fca5a5;border-color:rgba(239,68,68,.4)">Leaking (0)</button>
              <button type="button" class="fchip" data-pfilter="mobile">Mobile View</button>
            </div>
            <div class="row" style="gap:8px">
              <select id="groupFilterSelect" class="mini-input" style="max-width:170px">
                <option value="">All Groups</option>
              </select>
              <button type="button" class="btn-green" id="launchGroupBtn" style="padding:6px 10px;font-size:11px;display:none">Launch Group</button>
              <button type="button" class="btn-rose" id="closeGroupBtn" style="padding:6px 10px;font-size:11px;display:none">Close Group</button>
              <button type="button" class="btn-cyan" id="scanSubAcctsBtn" style="padding:6px 10px;font-size:11px" title="Scan already-imported ./profiles/ to detect nested or missing sub-accounts and split them without duplicates">Scan Sub-Accounts</button>
              <span id="visibleCountLabel" class="disk-tag"></span>
            </div>
            <div class="row" style="gap:6px;width:100%;padding-top:8px;border-top:1px solid #152847">
              <span class="mini-label">Pick Profiles:</span>
              <button type="button" class="btn-dark" id="selectFirstNBtn" style="padding:5px 9px;font-size:11px">Select First N</button>
              <button type="button" class="btn-dark" id="selectVisibleBtn" style="padding:5px 9px;font-size:11px">Select Visible</button>
              <button type="button" class="btn-dark" id="clearSelectedBtn" style="padding:5px 9px;font-size:11px;display:none">Clear Selection</button>
              <button type="button" class="btn-green" id="launchSelectedBtn" style="padding:5px 11px;font-size:11px;display:none">Launch Selected (0)</button>
              <span id="selectedHintLabel" class="disk-tag">Tick checkboxes on cards to open exact profiles (e.g. 20 of 50)</span>
            </div>
            <div class="master-bar" style="width:100%;margin-top:10px">
              <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
                <span class="mini-label" style="color:#67e8f9">Master Controls:</span>
                <button type="button" class="btn-cyan" id="masterLaunchSelectedBtn" style="padding:6px 12px;font-size:11px;font-weight:800">🚀 Open All / Selected</button>
                <button type="button" class="btn-rose" id="masterCloseAllSeqBtn" style="padding:6px 12px;font-size:11px;font-weight:800" title="Closes all open browser windows one-by-one automatically">⏹️ Close All (One-by-One)</button>
                <button type="button" class="btn-dark" id="masterCloseAllInstantBtn" style="padding:6px 10px;font-size:11px" title="Immediately stops all running browser windows at once">Stop All (Instant)</button>
                <button type="button" class="btn-amber" id="masterPauseAllBtn" style="padding:6px 11px;font-size:11px" title="Pauses video across all open browsers">⏸️ Pause All</button>
                <button type="button" class="btn-green" id="masterPlayAllBtn" style="padding:6px 11px;font-size:11px" title="Plays / resumes video across all open browsers">▶️ Play All</button>
                <button type="button" class="btn-dark" id="masterClearCacheLiveBtn" style="padding:6px 11px;font-size:11px" title="Cleans temporary caches live across all profiles while playing (keeps logins safe!)">🧹 Clear Cache All (Live)</button>
              </div>
              <div class="row" style="gap:8px;align-items:center">
                <button type="button" class="btn-dark" id="testPamPamBtn" style="padding:5px 9px;font-size:10.5px" title="Test the pam-pam leak warning chime">🔊 Test "pam-pam" Alert</button>
                <label class="chk-row" style="margin:0;font-size:11px;color:#94a3b8;cursor:pointer" title="Enable or mute the audible pam-pam alarm on IP leaks">
                  <input type="checkbox" id="enablePamPamToggle" checked style="accent-color:#10b981" />
                  <span>Alarm On</span>
                </label>
              </div>
            </div>
          </div>

          <div id="subAcctScanPanel" class="proxy-panel" style="display:none;border-color:rgba(167,139,250,.45)">
            <div class="proxy-head">
              <div>
                <div class="proxy-title" style="color:#ddd6fe">Existing Profile Sub-Account Scanner (Zero-Duplicate Separation)</div>
                <div class="proxy-note" id="subAcctScanSub">Scanning ./profiles/ folders for nested sub-accounts missing their own slot...</div>
              </div>
              <div class="row">
                <button type="button" class="btn-dark" id="rescanSubAcctsBtn" style="padding:6px 10px;font-size:11px">Re-Scan Profiles</button>
                <button type="button" class="btn-green" id="splitAllMissingBtn" style="padding:6px 11px;font-size:11px;display:none">Separate All Missing</button>
                <button type="button" class="btn-blue" id="closeSubAcctScanBtn" style="padding:6px 10px;font-size:11px">Close</button>
              </div>
            </div>
            <div id="subAcctScanBody" class="chrome-tbl-wrap" style="margin-bottom:0"></div>
          </div>

          <div id="grid" class="grid"></div>
        </div>
      </div>
    </div>
  </div>

  <script>
    let latestState = null;
    let isCheckingAll = false;
    let cancelCheck = false;
    let activeListFilter = 'all'; // 'all' | 'http' | 'https' | 'socks4' | 'socks5' | 'auto' | 'alive' | 'dead'
    let showAskPrompt = false;
    let activeSection = 'profiles'; // 'profiles' | 'import' | 'proxies' | 'grid' | 'cleanup' | 'tools'
    let profileFilterStatus = 'all'; // 'all' | 'signed_in' | 'open' | 'dead_proxy' | 'leaking' | 'mobile'
    let profileFilterGroup = '';
    let profileSearchText = '';
    const editingProfiles = new Set();
    const selectedProfiles = new Set();
    const dismissedLeakProfiles = new Set();
    let lastAudioAlertTime = 0;
    let timerInterval = null;
    let audioCtx = null;

    function playPamPamAlert() {
      const toggle = document.getElementById('enablePamPamToggle');
      if (toggle && !toggle.checked) return;
      try {
        if (!audioCtx) {
          audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (audioCtx.state === 'suspended') {
          audioCtx.resume();
        }
        const now = audioCtx.currentTime;

        // Tone 1: "Pam" (587.33 Hz, D5)
        const osc1 = audioCtx.createOscillator();
        const gain1 = audioCtx.createGain();
        osc1.type = 'triangle';
        osc1.frequency.setValueAtTime(587.33, now);
        gain1.gain.setValueAtTime(0.32, now);
        gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc1.connect(gain1);
        gain1.connect(audioCtx.destination);
        osc1.start(now);
        osc1.stop(now + 0.16);

        // Tone 2: "Pam" (880 Hz, A5)
        const osc2 = audioCtx.createOscillator();
        const gain2 = audioCtx.createGain();
        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(880, now + 0.19);
        gain2.gain.setValueAtTime(0.38, now + 0.19);
        gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.40);
        osc2.connect(gain2);
        gain2.connect(audioCtx.destination);
        osc2.start(now + 0.19);
        osc2.stop(now + 0.40);
      } catch (e) {
        console.warn('Audio alert error:', e);
      }
    }

    const SECTION_META = {
      profiles: {
        title: 'All Browser Profiles',
        sub: 'Every profile card displays account emails, proxy assignment, IP location, view mode & direct actions right in front of you.'
      },
      import: {
        title: 'Import Chrome & External Flash Drive Profiles',
        sub: 'Scan System Chrome or any plugged-in USB/flash drive, auto-skip duplicates, split sub-accounts, and copy Login-Only data into ./profiles/.'
      },
      proxies: {
        title: 'Proxies & Mixed-File Auto-Detect',
        sub: 'Import HTTP, HTTPS, SOCKS4 & SOCKS5 lists together, run live & YouTube reachability tests, and rotate assignments.'
      },
      grid: {
        title: 'Window Grid, Batch Waves & Timer',
        sub: 'Configure 10-across phone tiling, screen dimensions, staggered launch waves, and automatic window close timers.'
      },
      cleanup: {
        title: 'Profile Bloat & Cache Cleanup Utility',
        sub: 'Free gigabytes of browser cache and extension bloat while keeping cookies, logins, and IndexedDB safe across all websites.'
      },
      tools: {
        title: 'Launch Links & Saved Presets',
        sub: 'Paste a YouTube link to start profiles cleanly, manage bookmark presets, and keep reusable notes.'
      },
      github: {
        title: 'GitHub Cloud Sync & Multi-PC Backup',
        sub: 'Sync all profiles, Google accounts, cookies, proxies & presets to your private GitHub repo without USB drives.'
      }
    };

    function setActiveSection(sec) {
      activeSection = SECTION_META[sec] ? sec : 'profiles';
      const meta = SECTION_META[activeSection];
      document.getElementById('mainViewTitle').textContent = meta.title;
      document.getElementById('mainViewSub').textContent = meta.sub;
      document.querySelectorAll('#appSidebar .nav-btn[data-nav]').forEach((b) => {
        b.classList.toggle('active', b.dataset.nav === activeSection);
      });
      document.getElementById('profilesMainSection').style.display = activeSection === 'profiles' ? 'block' : 'none';
      document.getElementById('sysChromePanel').style.display = activeSection === 'import' ? 'block' : 'none';
      document.getElementById('proxiesSectionPanel').style.display = activeSection === 'proxies' ? 'block' : 'none';
      document.getElementById('gridSectionPanel').style.display = activeSection === 'grid' ? 'block' : 'none';
      document.getElementById('cleanupPanel').style.display = activeSection === 'cleanup' ? 'block' : 'none';
      document.getElementById('toolsDrawer').style.display = activeSection === 'tools' ? 'block' : 'none';
      document.getElementById('githubSyncPanel').style.display = activeSection === 'github' ? 'block' : 'none';
      applyHeroBannerVisibility();
      document.getElementById('appSidebar').classList.remove('open');

      if (activeSection === 'import') openSysChromePanel();
      if (activeSection === 'cleanup') runCleanupScanUi();
      if (activeSection === 'github') refreshGithubUi();
    }

    document.querySelectorAll('#appSidebar .nav-btn[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => setActiveSection(btn.dataset.nav));
    });
    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      document.getElementById('appSidebar').classList.toggle('open');
    });
    document.getElementById('backFromProxiesBtn').addEventListener('click', () => setActiveSection('profiles'));
    document.getElementById('backFromGridBtn').addEventListener('click', () => setActiveSection('profiles'));
    document.getElementById('backFromToolsBtn').addEventListener('click', () => setActiveSection('profiles'));
    document.getElementById('backFromGithubBtn').addEventListener('click', () => setActiveSection('profiles'));

    function showToast(msg, isErr) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.className = isErr ? 'toast err' : 'toast';
      el.style.display = 'block';
      clearTimeout(window.__t);
      window.__t = setTimeout(() => { el.style.display = 'none'; }, 5500);
    }

    function esc(s) {
      return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    async function api(url, body) {
      const res = await fetch(url, body !== undefined ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      } : undefined);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Request failed');
      return data;
    }

    function badgeLabel(status) {
      if (status === 'open') return 'Browser Open';
      if (status === 'signed_in') return 'Signed In';
      if (status === 'confirm') return 'Closed — Confirm';
      return 'Not Signed In';
    }

    function formatLocation(loc) {
      if (!loc) return 'Location not checked yet';
      if (!loc.ok) return 'IP Check failed: ' + (loc.error || 'unreachable');
      const place = [loc.countryCode || loc.country, loc.city].filter(Boolean).join(', ');
      return (place ? place + ' · ' : '') + (loc.ip || '') + ' (' + loc.latencyMs + 'ms)';
    }

    function ytBadgeHtml(loc) {
      if (!loc || !loc.youtube) return '';
      const yt = loc.youtube;
      if (yt.status === 'ok') {
        return '<div class="yt-line loc-ok">● YouTube OK (' + yt.latencyMs + 'ms)</div>';
      }
      if (yt.status === 'flagged') {
        return '<div class="yt-line loc-flag">▲ ' + esc(yt.reason || 'Sign-In / Bot flag') + '</div>';
      }
      return '<div class="yt-line loc-err">✕ YouTube: ' + esc(yt.reason || 'Blocked') + '</div>';
    }

    function buildProxyOptionsHtml(profile, proxies) {
      const autoTarget = proxies.length > 0 ? proxies[(profile.index - 1) % proxies.length] : null;
      const autoLabel = autoTarget
        ? 'Auto (#' + (autoTarget.index + 1) + ' ' + autoTarget.scheme + ' ' + autoTarget.host + ':' + autoTarget.port + ')'
        : 'Auto (Direct — no proxies yet)';
      let html = '<option value="auto"' + (profile.proxyChoice === 'auto' ? ' selected' : '') + '>' + esc(autoLabel) + '</option>';
      html += '<option value="direct"' + (profile.proxyChoice === 'direct' ? ' selected' : '') + '>Direct (no proxy)</option>';
      for (const px of proxies) {
        const val = 'idx:' + px.index;
        const locHint = px.location && px.location.ok
          ? (px.location.countryCode ? ' [' + px.location.countryCode + ']' : '') + (px.location.youtube ? (px.location.youtube.status === 'ok' ? ' ✓YT' : px.location.youtube.status === 'flagged' ? ' !YT' : ' ✕YT') : '')
          : (px.location && !px.location.ok ? ' [DEAD]' : '');
        const label = '#' + (px.index + 1) + ' ' + px.scheme + ' ' + px.host + ':' + px.port + locHint;
        html += '<option value="' + val + '"' + (profile.proxyChoice === val ? ' selected' : '') + '>' + esc(label) + '</option>';
      }
      return html;
    }

    function modeLabelClient(mode) {
      if (mode === 'socks5') return 'SOCKS5 Only';
      if (mode === 'socks4') return 'SOCKS4 Only';
      if (mode === 'socks_all') return 'SOCKS4 + SOCKS5';
      if (mode === 'http') return 'HTTP Only';
      if (mode === 'https') return 'HTTPS Only';
      if (mode === 'http_all') return 'HTTP + HTTPS';
      return 'All Alive (Rotate)';
    }

    function renderAskPrompt(data) {
      const box = document.getElementById('chooseModePrompt');
      const s = data.proxyStats || {};
      const by = s.byScheme || {};
      const tested = (s.alive || 0) + (s.dead || 0);
      if (!showAskPrompt || !s.total || tested === 0) {
        box.style.display = 'none';
        return;
      }
      box.style.display = 'block';
      const parts = [];
      for (const [key, label] of [['http', 'HTTP'], ['https', 'HTTPS'], ['socks4', 'SOCKS4'], ['socks5', 'SOCKS5'], ['auto', 'Pending']]) {
        const b = by[key];
        if (!b || b.total === 0) continue;
        parts.push(b.total + ' ' + label + ' (' + b.alive + ' alive, ' + b.dead + ' dead)');
      }
      document.getElementById('askTitle').textContent = 'Which proxy type do you want to use? (' + s.alive + ' alive of ' + s.total + ' total)';
      document.getElementById('askSub').textContent = 'Detected in your list: ' + (parts.join(' · ') || 'none') + '. Choose one below to assign alive proxies right away (dead proxies are skipped; logins stay safe).';

      const socksTotalAlive = ((by.socks4 && by.socks4.alive) || 0) + ((by.socks5 && by.socks5.alive) || 0);
      const httpTotalAlive = ((by.http && by.http.alive) || 0) + ((by.https && by.https.alive) || 0);

      const choices = [
        { mode: 'all_rotate', label: 'Rotate All Alive (' + s.alive + ')', count: s.alive, cls: 'btn-cyan' },
        { mode: 'socks5', label: 'Only SOCKS5 (' + ((by.socks5 && by.socks5.alive) || 0) + ')', count: (by.socks5 && by.socks5.alive) || 0, cls: 'btn-green' },
        { mode: 'socks4', label: 'Only SOCKS4 (' + ((by.socks4 && by.socks4.alive) || 0) + ')', count: (by.socks4 && by.socks4.alive) || 0, cls: 'btn-green' },
        { mode: 'socks_all', label: 'SOCKS 4+5 (' + socksTotalAlive + ')', count: socksTotalAlive, cls: 'btn-dark' },
        { mode: 'http', label: 'Only HTTP (' + ((by.http && by.http.alive) || 0) + ')', count: (by.http && by.http.alive) || 0, cls: 'btn-dark' },
        { mode: 'https', label: 'Only HTTPS (' + ((by.https && by.https.alive) || 0) + ')', count: (by.https && by.https.alive) || 0, cls: 'btn-dark' },
        { mode: 'http_all', label: 'HTTP + HTTPS (' + httpTotalAlive + ')', count: httpTotalAlive, cls: 'btn-dark' }
      ];

      let html = choices
        .filter((c, i) => i === 0 || c.count > 0)
        .map(c => '<button type="button" class="' + c.cls + '" data-action="apply-mode" data-mode="' + c.mode + '"' + (c.count === 0 ? ' disabled' : '') + '>' + esc(c.label) + '</button>')
        .join('');
      html += '<button type="button" class="btn-amber" data-action="clean-from-prompt">Remove All Dead</button>';
      html += '<button type="button" class="btn-dark" data-action="dismiss-prompt">Dismiss</button>';
      document.getElementById('askButtons').innerHTML = html;
    }

    function renderProxyStats(data) {
      const s = data.proxyStats || { total: 0, alive: 0, dead: 0, ytOk: 0, ytFlagged: 0, unchecked: 0, byScheme: {} };
      const by = s.byScheme || {};
      const listEl = document.getElementById('proxyList');
      document.getElementById('toggleListBtn').textContent = (listEl.style.display === 'block' ? 'Hide' : 'Show') + ' Proxy List (' + s.total + ')';
      document.getElementById('proxyStatsBar').innerHTML =
        '<span class="pill">Total: ' + s.total + '</span>' +
        '<span class="pill p-ok">Alive: ' + s.alive + '</span>' +
        '<span class="pill p-yt">YouTube OK: ' + s.ytOk + '</span>' +
        '<span class="pill p-flag">YT Flagged: ' + s.ytFlagged + '</span>' +
        '<span class="pill p-dead">Dead: ' + s.dead + '</span>' +
        '<span class="pill">Unchecked: ' + s.unchecked + '</span>';

      const emptyB = { total: 0, alive: 0, dead: 0, ytOk: 0, unchecked: 0 };
      const chips = [
        { id: 'all', label: 'ALL TYPES', b: { total: s.total, alive: s.alive, dead: s.dead, unchecked: s.unchecked } },
        { id: 'http', label: 'HTTP', b: by.http || emptyB },
        { id: 'https', label: 'HTTPS', b: by.https || emptyB },
        { id: 'socks4', label: 'SOCKS4', b: by.socks4 || emptyB },
        { id: 'socks5', label: 'SOCKS5', b: by.socks5 || emptyB }
      ];
      if ((by.auto && by.auto.total > 0) || activeListFilter === 'auto') {
        chips.push({ id: 'auto', label: 'AUTO / PENDING', b: by.auto || emptyB });
      }
      if (s.alive > 0 || activeListFilter === 'alive') {
        chips.push({ id: 'alive', label: 'ALIVE ONLY', b: { total: s.alive, alive: s.alive, dead: 0, unchecked: 0 } });
      }
      if (s.dead > 0 || activeListFilter === 'dead') {
        chips.push({ id: 'dead', label: 'DEAD ONLY', b: { total: s.dead, alive: 0, dead: s.dead, unchecked: 0 } });
      }

      document.getElementById('proxyTypeGrid').innerHTML = chips.map((c) => {
        const sub = c.id === 'alive'
          ? '<span class="tc-ok">' + c.b.alive + ' working</span>'
          : c.id === 'dead'
          ? '<span class="tc-dead">' + c.b.dead + ' dead</span>'
          : '<span class="tc-ok">' + c.b.alive + ' OK</span> · <span class="tc-dead">' + c.b.dead + ' dead</span>' + (c.b.unchecked ? ' · ' + c.b.unchecked + '?' : '');
        return '<button type="button" class="type-chip' + (activeListFilter === c.id ? ' active' : '') + '" data-filter="' + c.id + '" title="Click to filter Proxy List">' +
          '<div class="tc-top"><span>' + c.label + '</span><span>' + c.b.total + '</span></div>' +
          '<div class="tc-sub">' + sub + '</div>' +
        '</button>';
      }).join('');

      renderAskPrompt(data);

      if (listEl.style.display === 'block') {
        const allProxies = data.proxies || [];
        const proxies = allProxies.filter((px) => {
          if (activeListFilter === 'all') return true;
          if (activeListFilter === 'alive') return Boolean(px.location && px.location.ok);
          if (activeListFilter === 'dead') return Boolean(px.location && !px.location.ok);
          if (activeListFilter === 'auto') return Boolean(px.autoDetect);
          return !px.autoDetect && String(px.scheme || '').toLowerCase() === activeListFilter;
        });

        if (allProxies.length === 0) {
          listEl.innerHTML = '<div class="px-item" style="color:#94a3b8;font-family:system-ui,sans-serif">No proxies loaded yet. Import a mixed file or paste your list above.</div>';
        } else if (proxies.length === 0) {
          listEl.innerHTML = '<div class="px-item" style="color:#94a3b8;font-family:system-ui,sans-serif">No proxies match the "' + esc(activeListFilter.toUpperCase()) + '" filter. Click ALL TYPES to see everything.</div>';
        } else {
          listEl.innerHTML = proxies.map((px) => {
            const loc = px.location;
            let statusHtml = '<span style="color:#94a3b8">Unchecked</span>';
            if (loc && loc.ok) {
              statusHtml = '<span class="loc-ok">' + esc((loc.countryCode || '') + ' ' + (loc.city || '') + ' · ' + loc.latencyMs + 'ms') + '</span>';
              if (loc.youtube) {
                if (loc.youtube.status === 'ok') statusHtml += ' <span class="pill p-yt" style="padding:1px 6px;font-size:9px">YT OK</span>';
                else if (loc.youtube.status === 'flagged') statusHtml += ' <span class="pill p-flag" style="padding:1px 6px;font-size:9px">' + esc(loc.youtube.reason) + '</span>';
                else statusHtml += ' <span class="pill p-dead" style="padding:1px 6px;font-size:9px">YT ' + esc(loc.youtube.reason) + '</span>';
              }
            } else if (loc && !loc.ok) {
              statusHtml = '<span class="loc-err">DEAD · ' + esc(loc.error || 'failed') + '</span>';
            }
            return '<div class="px-item">' +
              '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
                '<span class="px-tag">#' + (px.index + 1) + ' ' + esc(px.scheme) + '</span>' +
                '<span>' + esc(px.host + ':' + px.port) + (px.hasAuth ? ' [auth]' : '') + '</span>' +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
                statusHtml +
                '<button type="button" class="btn-rose" data-action="remove-proxy" data-px-index="' + px.index + '" style="padding:2px 7px;font-size:10px" title="Remove this proxy">✕</button>' +
              '</div>' +
            '</div>';
          }).join('');
        }
      }
    }

    function fmtBytesCompact(bytes) {
      const b = Number(bytes) || 0;
      if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
      return (b / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function renderSavedLists(data) {
      const links = data.savedLinks || [];
      const snippets = data.snippets || [];
      const sel = document.getElementById('savedLinksSelect');
      const curVal = sel.value;
      sel.innerHTML = '<option value="">Load Saved Link Preset (' + links.length + ')...</option>' +
        links.map(l => '<option value="' + esc(l.url) + '">' + esc(l.label) + '</option>').join('');
      if (curVal && links.some(l => l.url === curVal)) sel.value = curVal;

      const linksList = document.getElementById('savedLinksList');
      linksList.innerHTML = links.length === 0
        ? '<div class="proxy-note">No saved link presets yet. Paste one above to save &amp; launch anytime.</div>'
        : links.map(l =>
            '<div class="saved-item">' +
              '<div class="saved-item-main">' +
                '<div class="saved-item-label">' + esc(l.label) + '</div>' +
                '<div class="saved-item-val">' + esc(l.url) + '</div>' +
              '</div>' +
              '<div class="row" style="gap:4px;flex-wrap:nowrap">' +
                '<button type="button" class="btn-green" data-action="launch-link" data-url="' + esc(l.url) + '" style="padding:4px 9px;font-size:10px">Start</button>' +
                '<button type="button" class="btn-dark" data-action="use-link" data-url="' + esc(l.url) + '" style="padding:4px 8px;font-size:10px">Load</button>' +
                '<button type="button" class="btn-rose" data-action="del-link" data-id="' + esc(l.id) + '" style="padding:4px 7px;font-size:10px">✕</button>' +
              '</div>' +
            '</div>'
          ).join('');

      const snpList = document.getElementById('snippetsList');
      snpList.innerHTML = snippets.length === 0
        ? '<div class="proxy-note">No saved drafts yet. Save text here and copy it manually with one click.</div>'
        : snippets.map(s =>
            '<div class="saved-item">' +
              '<div class="saved-item-main">' +
                '<div class="saved-item-label">' + esc(s.label) + '</div>' +
                '<div class="saved-item-val" style="font-family:inherit;white-space:pre-wrap">' + esc(s.text) + '</div>' +
              '</div>' +
              '<div class="row" style="gap:4px;flex-wrap:nowrap">' +
                '<button type="button" class="btn-cyan" data-action="copy-snippet" data-id="' + esc(s.id) + '" style="padding:4px 8px;font-size:10px">Copy</button>' +
                '<button type="button" class="btn-rose" data-action="del-snippet" data-id="' + esc(s.id) + '" style="padding:4px 7px;font-size:10px">✕</button>' +
              '</div>' +
            '</div>'
          ).join('');
    }

    function renderGroupControls(data) {
      const groups = data.groups || [];
      const sel = document.getElementById('groupFilterSelect');
      if (!document.activeElement || document.activeElement !== sel) {
        sel.innerHTML = '<option value="">All Groups (' + groups.length + ')</option>' +
          groups.map(g => '<option value="' + esc(g.name) + '"' + (profileFilterGroup === g.name ? ' selected' : '') + '>' + esc(g.name) + ' (' + g.count + ')</option>').join('');
      }
      if (profileFilterGroup && !groups.some(g => g.name === profileFilterGroup)) {
        profileFilterGroup = '';
      }
      document.getElementById('launchGroupBtn').style.display = profileFilterGroup ? 'inline-block' : 'none';
      document.getElementById('closeGroupBtn').style.display = profileFilterGroup ? 'inline-block' : 'none';
    }

    function updateTimerUi(endsAt) {
      const pill = document.getElementById('timerCountdown');
      const cancelBtn = document.getElementById('cancelTimerBtn');
      const startBtn = document.getElementById('startTimerBtn');
      const sideBadge = document.getElementById('sideTimerBadge');
      if (!endsAt || endsAt <= Date.now()) {
        pill.style.display = 'none';
        cancelBtn.style.display = 'none';
        startBtn.style.display = 'inline-block';
        if (sideBadge) { sideBadge.textContent = 'Grid'; sideBadge.style.color = ''; }
        return;
      }
      const remainSec = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      const mm = Math.floor(remainSec / 60);
      const ss = String(remainSec % 60).padStart(2, '0');
      const txt = mm + ':' + ss;
      pill.textContent = 'Closing in ' + txt;
      pill.style.display = 'inline-block';
      cancelBtn.style.display = 'inline-block';
      startBtn.style.display = 'none';
      if (sideBadge) { sideBadge.textContent = txt; sideBadge.style.color = '#fcd34d'; }
    }

    function renderGrid(data) {
      const grid = document.getElementById('grid');
      if (document.activeElement && ['SELECT', 'INPUT', 'TEXTAREA'].includes(document.activeElement.tagName) && grid.contains(document.activeElement)) {
        return;
      }
      const proxies = data.proxies || [];
      const savedLinks = data.savedLinks || [];
      const q = profileSearchText.trim().toLowerCase();

      const filtered = data.profiles.filter((p) => {
        if (profileFilterStatus === 'signed_in' && p.status !== 'signed_in') return false;
        if (profileFilterStatus === 'multi_account' && !(p.accountCount > 1)) return false;
        if (profileFilterStatus === 'open' && !p.isOpen) return false;
        if (profileFilterStatus === 'dead_proxy' && !p.isDeadProxy) return false;
        if (profileFilterStatus === 'leaking' && !p.isLeaking) return false;
        if (profileFilterStatus === 'mobile' && p.effectiveViewMode === 'desktop') return false;
        if (profileFilterGroup && p.group !== profileFilterGroup) return false;
        if (q) {
          const hay = [
            p.name, p.customName, p.displayName, p.email, (p.accounts || []).join(' '), p.group, p.note,
            p.proxy ? (p.proxy.scheme + ' ' + p.proxy.host + ':' + p.proxy.port) : 'direct',
            p.location ? (p.location.country || '') + ' ' + (p.location.countryCode || '') + ' ' + (p.location.city || '') + ' ' + (p.location.ip || '') : '',
            p.effectiveViewMode
          ].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      document.getElementById('visibleCountLabel').textContent = 'Showing ' + filtered.length + ' of ' + data.profiles.length;

      if (filtered.length === 0) {
        grid.innerHTML = '<div style="grid-column:1/-1;background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:24px;text-align:center;color:var(--muted);font-size:13px">No profiles match your search or filter. Click <strong>All</strong> to view every profile.</div>';
        return;
      }

      grid.innerHTML = filtered.map((p) => {
        const locClass = !p.location ? '' : (p.location.ok ? 'loc-ok' : 'loc-err');
        const locText = formatLocation(p.location);
        const proxyMeta = p.proxy
          ? p.proxy.scheme + '://' + p.proxy.host + ':' + p.proxy.port + (p.proxy.hasAuth ? ' [auto-login]' : '')
          : 'Direct (no proxy assigned)';

        const viewLabel = p.effectiveViewMode === 'android' ? 'Android' : p.effectiveViewMode === 'iphone' ? 'iPhone' : 'Desktop';
        const viewChoice = p.viewModeChoice || 'default';
        const isEditing = editingProfiles.has(p.index);
        const diskTxt = p.diskSize
          ? fmtBytesCompact(p.diskSize.totalBytes) + ' (' + fmtBytesCompact(p.diskSize.cacheBytes) + ' cache)'
          : '';

        const accts = Array.isArray(p.accounts) ? p.accounts : (p.email ? [p.email] : []);
        const acctCount = accts.length;
        const extraAcctsHtml = acctCount > 1
          ? '<div style="background:rgba(167,139,250,.1);border:1px solid rgba(167,139,250,.3);border-radius:7px;padding:6px 8px;font-size:10px;color:#e9d5ff;line-height:1.4">' +
              '<div><strong>' + acctCount + ' Google Accounts Inside:</strong> ' + accts.map(a => esc(a)).join(', ') + '</div>' +
              '<button type="button" class="btn-cyan" data-action="split-accounts" data-index="' + p.index + '"' + (p.isOpen ? ' disabled' : '') + ' style="margin-top:5px;padding:4px 9px;font-size:10px">Split into ' + acctCount + ' Separate Profiles</button>' +
            '</div>'
          : '';

        const isSelected = selectedProfiles.has(p.index);
        return '<div class="card ' + esc(p.status) + (isSelected ? ' selected' : '') + (p.isLeaking ? ' leak' : '') + '">' +
          '<div class="card-head">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<input type="checkbox" class="pick-chk" data-action="select-profile" data-index="' + p.index + '"' + (isSelected ? ' checked' : '') + ' title="Select Profile ' + p.index + ' for batch launch" />' +
              '<span class="pname">' + esc(p.displayName || p.name) + '</span>' +
              (p.customName ? '<span class="disk-tag">#' + p.index + '</span>' : '') +
              (p.isLeaking ? '<span class="blink-leak" title="Exposing real home IP address!">⚠️ REAL IP LEAKING</span>' : '') +
              (acctCount > 1 ? '<span class="px-tag" style="background:rgba(167,139,250,.22);color:#e9d5ff;border:1px solid rgba(167,139,250,.45)" title="Contains ' + acctCount + ' Google accounts inside this profile">' + acctCount + ' Accounts</span>' : '') +
              (p.isSplitSubAccount ? '<span class="px-tag" style="background:rgba(167,139,250,.18);color:#ddd6fe" title="Split from ' + esc(p.splitFrom) + '">Sub #' + ((p.authuserIndex || 0) + 1) + '</span>' : '') +
              (p.group ? '<span class="grp-badge" style="background:' + esc(p.groupColor || '#22d3ee') + '">' + esc(p.group) + '</span>' : '') +
              '<span class="px-tag" title="Browser view mode">' + esc(viewLabel) + '</span>' +
            '</div>' +
            '<span class="badge b-' + esc(p.status) + '">' + badgeLabel(p.status) + '</span>' +
          '</div>' +
          (p.isLeaking
            ? '<div style="background:rgba(239,68,68,.18);border:1px solid #ef4444;border-radius:8px;padding:6px 9px;display:flex;align-items:center;justify-content:space-between;gap:8px">' +
                '<div style="font-size:11px;color:#fecaca"><strong>⚠️ IP LEAK:</strong> Real IP <strong>' + esc(p.leakIp) + '</strong> (' + esc(p.leakCountry) + ') exposed!</div>' +
                '<button type="button" class="btn-rose" data-action="stop-profile" data-index="' + p.index + '" style="padding:4px 8px;font-size:10px;font-weight:800">Stop</button>' +
              '</div>'
            : '') +
          '<div class="meta">' +
            (p.email ? '<div style="color:#6ee7b7">Account: ' + esc(p.email) + (acctCount > 1 ? ' <span style="color:#c4b5fd">(+' + (acctCount - 1) + ' more)</span>' : '') + '</div>' : '<div style="color:#94a3b8">Account: not signed in yet</div>') +
            extraAcctsHtml +
            (!p.proxy && proxies.length === 0
              ? '<div style="color:#fcd34d;font-weight:700">Proxy: Direct — 0 proxies loaded in ./proxies.json (click Proxies tab)</div>'
              : '<div>Proxy: ' + esc(proxyMeta) + '</div>') +
            '<div class="' + locClass + '">' + esc(locText) + '</div>' +
            (p.isOpen && p.relayStatus && p.relayStatus.active
              ? (p.relayStatus.lastError
                  ? '<div class="loc-err">Tunnel Error: ' + esc(p.relayStatus.lastError) + '</div>'
                  : '<div class="loc-ok">🔒 Proxy Tunnel Active (' + esc(p.relayStatus.scheme) + ' · ' + p.relayStatus.connections + ' reqs · WebRTC/DNS locked)</div>')
              : '') +
            ytBadgeHtml(p.location) +
            (diskTxt ? '<div class="disk-tag">Disk: ' + esc(diskTxt) + '</div>' : '') +
            '<select class="proxy-select" data-action="assign-proxy" data-index="' + p.index + '">' +
              buildProxyOptionsHtml(p, proxies) +
            '</select>' +
            '<select class="proxy-select" data-action="assign-view" data-index="' + p.index + '" title="Choose Desktop or Mobile User-Agent view">' +
              '<option value="default"' + (viewChoice === 'default' ? ' selected' : '') + '>View: Follow Default (' + esc(viewLabel) + ')</option>' +
              '<option value="desktop"' + (viewChoice === 'desktop' ? ' selected' : '') + '>View: Desktop Chrome</option>' +
              '<option value="android"' + (viewChoice === 'android' ? ' selected' : '') + '>View: Mobile (Android)</option>' +
              '<option value="iphone"' + (viewChoice === 'iphone' ? ' selected' : '') + '>View: Mobile (iPhone)</option>' +
            '</select>' +
          '</div>' +
          (p.note && !isEditing ? '<div class="note-preview">' + esc(p.note) + '</div>' : '') +
          (isEditing
            ? '<div class="edit-box" data-edit-box="' + p.index + '">' +
                '<input type="text" data-field="customName" placeholder="Custom name (e.g. Main Channel)" value="' + esc(p.customName) + '" />' +
                '<div class="row" style="flex-wrap:nowrap">' +
                  '<input type="text" data-field="group" placeholder="Group tag (e.g. Team A)" value="' + esc(p.group) + '" style="flex:1" />' +
                  '<input type="color" data-field="groupColor" value="' + esc(p.groupColor || '#22d3ee') + '" style="width:36px;padding:2px;height:28px" title="Group color" />' +
                '</div>' +
                '<select data-field="presetUrl">' +
                  '<option value="">Link: Follow Global URL</option>' +
                  savedLinks.map(l => '<option value="' + esc(l.url) + '"' + (p.presetUrl === l.url ? ' selected' : '') + '>' + esc(l.label) + '</option>').join('') +
                '</select>' +
                '<textarea data-field="note" placeholder="Personal notes for this profile...">' + esc(p.note) + '</textarea>' +
                '<div class="row" style="justify-content:flex-end">' +
                  '<button type="button" class="btn-dark" data-action="cancel-edit" data-index="' + p.index + '" style="padding:5px 9px;font-size:10px">Close</button>' +
                  '<button type="button" class="btn-cyan" data-action="save-meta" data-index="' + p.index + '" style="padding:5px 10px;font-size:10px">Save Details</button>' +
                '</div>' +
              '</div>'
            : '') +
          (p.proxyChangedWhileOpen
            ? '<div class="warn-inline">Proxy changed — close and reopen this window to apply the new location.</div>'
            : '') +
          (p.viewChangedWhileOpen
            ? '<div class="warn-inline">View changed — close and reopen this window to apply ' + esc(viewLabel) + ' mode.</div>'
            : '') +
          (p.needsConfirm
            ? '<div class="confirm-box">Window closed — did you sign in to YouTube?<div class="row">' +
                '<button class="btn-green" type="button" data-action="set-status" data-index="' + p.index + '" data-status="signed_in">Yes, Signed In</button>' +
                '<button class="btn-dark" type="button" data-action="set-status" data-index="' + p.index + '" data-status="not_signed_in">Not Yet</button>' +
              '</div></div>'
            : '') +
          '<div class="actions">' +
            (p.isOpen
              ? '<button class="btn-rose" type="button" data-action="stop-profile" data-index="' + p.index + '" style="font-weight:800;flex:1.4" title="Stop / close this open browser window">⏹️ Stop Window</button>' +
                '<button class="btn-amber" type="button" style="flex:0 0 auto" data-action="pause-profile" data-index="' + p.index + '" title="Pause video in this browser">⏸️</button>' +
                '<button class="btn-green" type="button" style="flex:0 0 auto" data-action="play-profile" data-index="' + p.index + '" title="Play/resume video in this browser">▶️</button>' +
                '<button class="btn-cyan" type="button" style="flex:0 0 auto" data-action="clear-cache" data-index="' + p.index + '" title="Clear cache live while playing (never logs you out)">🧹</button>'
              : '<button class="btn-cyan" type="button" data-action="launch" data-index="' + p.index + '" data-mode="signin">' + (p.status === 'signed_in' ? 'Open Account' : 'Sign In') + '</button>' +
                '<button class="btn-green" type="button" data-action="launch" data-index="' + p.index + '" data-mode="watch">Watch Video</button>' +
                '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="clear-cache" data-index="' + p.index + '" title="Clear temporary cache only">🧹</button>') +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="edit-meta" data-index="' + p.index + '" title="Edit name, group, preset link & notes">✎</button>' +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="check-ip" data-index="' + p.index + '" title="Check exit IP, country & YouTube">IP</button>' +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="launch" data-index="' + p.index + '" data-mode="test_ip"' + (p.isOpen ? ' disabled' : '') + ' title="Open this profile to browserleaks.com/ip to verify IP, Country &amp; 0 WebRTC leak inside Chrome">🌐</button>' +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="swap-proxy" data-index="' + p.index + '" title="Swap to next fastest alive proxy">↻</button>' +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="toggle-status" data-index="' + p.index + '" data-status="' + esc(p.status) + '" title="Toggle signed-in status">✓/✕</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    async function load() {
      try {
        const data = await api('/api/profiles');
        latestState = data;
        document.getElementById('rootPath').textContent = data.appRoot;
        document.getElementById('browserPath').textContent = (data.browserIsPortable ? 'Portable ./chrome ' : 'System ') + '(' + data.browserBin + ')';

        if (!document.activeElement || document.activeElement.id !== 'countInput') {
          document.getElementById('countInput').value = data.profileCount;
        }
        if ((!document.activeElement || document.activeElement.id !== 'urlInput') && !document.getElementById('urlInput').value && data.videoUrl) {
          document.getElementById('urlInput').value = data.videoUrl;
        }

        const signed = data.profiles.filter(p => p.status === 'signed_in').length;
        const openN = data.profiles.filter(p => p.isOpen).length;
        document.getElementById('statTotal').textContent = data.profiles.length;
        document.getElementById('statSigned').textContent = signed;
        document.getElementById('statOpen').textContent = openN;
        document.getElementById('statProxies').textContent = data.proxiesCount;
        document.getElementById('sideProfCount').textContent = data.profiles.length;
        document.getElementById('sideProxyCount').textContent = data.proxiesCount;
        document.getElementById('sideLinksCount').textContent = (data.savedLinks || []).length + (data.snippets || []).length;
        document.getElementById('closeAllBtn').disabled = openN === 0;

        const isAndroid = (data.defaultViewMode || 'desktop') === 'android';
        document.getElementById('dashViewDesktopBtn').className = isAndroid ? 'btn-dark' : 'btn-cyan';
        document.getElementById('dashViewAndroidBtn').className = isAndroid ? 'btn-cyan' : 'btn-dark';

        if (!document.activeElement || document.activeElement.id !== 'defaultViewMode') {
          document.getElementById('defaultViewMode').value = data.defaultViewMode || 'desktop';
        }
        if (!document.activeElement || document.activeElement.id !== 'searchEngineSelect') {
          document.getElementById('searchEngineSelect').value = data.searchEngine || 'google';
        }
        if (!document.activeElement || document.activeElement.id !== 'proxyFilterMode') {
          document.getElementById('proxyFilterMode').value = data.proxyFilterMode || 'all_rotate';
        }
        document.getElementById('rotateOnLaunchToggle').checked = Boolean(data.rotateOnLaunch);

        const activeElId = document.activeElement ? document.activeElement.id : '';
        if (activeElId !== 'toolsLaunchUrlInput' && !document.getElementById('toolsLaunchUrlInput').value && data.videoUrl) {
          document.getElementById('toolsLaunchUrlInput').value = data.videoUrl;
        }
        if (activeElId !== 'tileLayoutSelect') document.getElementById('tileLayoutSelect').value = data.tileLayout || 'auto';
        if (activeElId !== 'launchTilePreset') {
          const lpSel = document.getElementById('launchTilePreset');
          const tVal = data.tileLayout || 'auto';
          if (!Array.from(lpSel.options).some(o => o.value === tVal)) {
            const opt = document.createElement('option');
            opt.value = tVal;
            opt.textContent = 'Grid: ' + tVal;
            lpSel.appendChild(opt);
          }
          lpSel.value = tVal;
        }
        if (activeElId !== 'launchViewOverride') document.getElementById('launchViewOverride').value = data.launchViewOverride || '';
        document.getElementById('tileCompactAppToggle').checked = data.tileCompactApp !== false;
        if (activeElId !== 'tileCustomWInput') document.getElementById('tileCustomWInput').value = data.tileCustomW || 0;
        if (activeElId !== 'tileCustomHInput') document.getElementById('tileCustomHInput').value = data.tileCustomH || 0;
        if (activeElId !== 'mobileScaleInput') document.getElementById('mobileScaleInput').value = data.mobileScaleFactor || 0;
        if (activeElId !== 'screenWInput') document.getElementById('screenWInput').value = data.screenWidth || 1920;
        if (activeElId !== 'screenHInput') document.getElementById('screenHInput').value = data.screenHeight || 1080;
        if (activeElId !== 'batchSizeInput') document.getElementById('batchSizeInput').value = data.batchSize || 5;
        if (activeElId !== 'batchDelayInput') document.getElementById('batchDelayInput').value = data.batchDelaySec !== undefined ? data.batchDelaySec : 2;
        const stg = data.staggerDelaySec !== undefined ? data.staggerDelaySec : 3;
        if (activeElId !== 'staggerDelayInput') document.getElementById('staggerDelayInput').value = stg;
        if (activeElId !== 'gridStaggerDelayInput') document.getElementById('gridStaggerDelayInput').value = stg;
        if (activeElId !== 'toolsStaggerInput') document.getElementById('toolsStaggerInput').value = stg;

        updateGridPreviewHint();
        renderLaunchQueueBanner(data.launchJob);

        const deadBanner = document.getElementById('activeDeadBanner');
        const deadChip = document.getElementById('deadFilterChip');
        const multiChip = document.getElementById('multiAcctFilterChip');
        const multiCount = data.profiles.filter(p => p.accountCount > 1).length;
        if (multiChip) multiChip.textContent = multiCount > 0 ? 'Multi-Account (' + multiCount + ')' : 'Multi-Account';
        if (data.activeDeadCount > 0) {
          deadBanner.style.display = 'flex';
          document.getElementById('activeDeadText').textContent = data.activeDeadCount + ' active signed-in/open profile(s) currently have a DEAD proxy.';
          deadChip.classList.add('warn');
          deadChip.textContent = 'Dead Proxy (' + data.activeDeadCount + ')';
        } else {
          deadBanner.style.display = 'none';
          deadChip.classList.remove('warn');
          deadChip.textContent = 'Dead Proxy';
        }

        const leakingChip = document.getElementById('leakingFilterChip');
        const leakBanner = document.getElementById('leakAlertBanner');
        const leakingProfiles = (data.profiles || []).filter(p => p.isOpen && p.isLeaking);

        if (leakingProfiles.length > 0) {
          if (leakingChip) {
            leakingChip.style.display = '';
            leakingChip.textContent = 'Leaking (' + leakingProfiles.length + ')';
          }
          const unDismissed = leakingProfiles.filter(p => !dismissedLeakProfiles.has(p.index));
          if (unDismissed.length > 0) {
            const firstLeak = unDismissed[0];
            leakBanner.style.display = 'flex';
            document.getElementById('leakAlertTitle').textContent =
              'Profile #' + firstLeak.index + (leakingProfiles.length > 1 ? ' (+' + (leakingProfiles.length - 1) + ' more)' : '') +
              ' is open and exposing your real IP: ' + (firstLeak.leakIp || data.hostIp || 'Local') + ' (' + (firstLeak.leakCountry || data.hostCountry || 'Home') + ')!';
            document.getElementById('stopLeakingNowBtn').dataset.index = firstLeak.index;

            if (Date.now() - lastAudioAlertTime > 8000) {
              lastAudioAlertTime = Date.now();
              playPamPamAlert();
            }
          } else {
            leakBanner.style.display = 'none';
          }
        } else {
          if (leakingChip) leakingChip.style.display = 'none';
          leakBanner.style.display = 'none';
        }

        const banner = document.getElementById('legacyBanner');
        if (data.legacyCount > 0) {
          banner.style.display = 'flex';
          document.getElementById('legacyPath').textContent = data.legacyRoot;
          document.getElementById('legacyDetail').textContent = data.legacyCount + ' profile(s)' + (data.legacySampleEmail ? ' including ' + data.legacySampleEmail : '');
        } else {
          banner.style.display = 'none';
        }

        const linuxRow = document.getElementById('linuxStoreRow');
        if (data.platform === 'linux') {
          linuxRow.style.display = 'flex';
          document.getElementById('basicStoreToggle').checked = Boolean(data.portableBasicStore);
        }

        const autoCleanEl = document.getElementById('autoCleanOnExitToggle');
        if (autoCleanEl) autoCleanEl.checked = Boolean(data.autoCleanCacheOnExit);

        updateTimerUi(data.autoCloseEndsAt || 0);
        renderSavedLists(data);
        renderGroupControls(data);
        renderProxyStats(data);
        renderGrid(data);
      } catch {}
    }

    document.getElementById('saveCountBtn').addEventListener('click', async () => {
      try {
        const count = Math.max(1, Math.min(500, Number(document.getElementById('countInput').value) || 10));
        await api('/api/config', { profileCount: count, videoUrl: document.getElementById('urlInput').value.trim() });
        showToast('Saved ' + count + ' profile folders inside ./profiles/');
        await load();
      } catch (e) { showToast(e.message, true); }
    });

    document.getElementById('openFolderBtn').addEventListener('click', async () => {
      try {
        await api('/api/open-folder', {});
        showToast('Opened the portable Profile Manager folder.');
      } catch (e) { showToast(e.message, true); }
    });

    document.getElementById('migrateBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/migrate-legacy', {});
        showToast('Copied ' + res.copied + ' existing profile(s) into ./profiles/ — everything is now in one folder!');
        await load();
      } catch (e) { showToast(e.message, true); }
    });

    // Safe, Resumable System Chrome Profile Import Drawer
    let sysChromeProfilesCache = [];
    let sysChromePollTimer = null;
    let sysChromeOnlyMulti = false;
    let sysChromeSelectedSet = new Set();
    let activeSourcePath = '';

    function itemKeyOf(p) {
      return (p && (p.sourceKey || p.dirName)) || '';
    }

    function getSysChromeCopyMode() {
      const fullRadio = document.getElementById('sysModeFull');
      return (fullRadio && fullRadio.checked) ? 'full' : 'login_only';
    }

    function fmtEta(sec) {
      if (sec === null || sec === undefined || !Number.isFinite(sec)) return 'Calculating...';
      const s = Math.max(0, Math.round(sec));
      if (s === 0) return 'Done';
      if (s < 60) return '~' + s + 's left';
      const m = Math.floor(s / 60);
      const r = s % 60;
      if (m < 60) return '~' + m + 'm ' + r + 's left';
      const h = Math.floor(m / 60);
      return '~' + h + 'h ' + (m % 60) + 'm left';
    }

    function fmtSpeed(bps) {
      const b = Number(bps) || 0;
      if (b <= 0) return '';
      return (b / (1024 * 1024)).toFixed(1) + ' MB/s';
    }

    async function loadExternalDrives() {
      const wrap = document.getElementById('externalDrivesChips');
      if (!wrap) return;
      try {
        const res = await api('/api/external-drives');
        const list = res.drives || [];
        if (list.length === 0) {
          wrap.innerHTML = '<span class="disk-tag" style="padding:3px 6px">(No USB drive auto-detected — use Browse Folder or paste path)</span>';
          return;
        }
        wrap.innerHTML = list.map((d) => {
          const isActive = activeSourcePath && activeSourcePath.toLowerCase() === String(d.path || '').toLowerCase();
          return '<button type="button" class="' + (isActive ? 'btn-cyan' : 'btn-dark') + '" data-drive-path="' + esc(d.path) + '" style="padding:5px 10px;font-size:11px" title="Click to scan ' + esc(d.path) + '">USB: ' + esc(d.label) + '</button>';
        }).join('');
      } catch {
        wrap.innerHTML = '';
      }
    }

    function updateSourceButtonsUi() {
      const sysBtn = document.getElementById('srcSystemChromeBtn');
      const badge = document.getElementById('sysSourceModeBadge');
      if (sysBtn) sysBtn.className = activeSourcePath ? 'btn-dark' : 'btn-cyan';
      if (badge) {
        badge.textContent = activeSourcePath ? ('Source Folder: ' + activeSourcePath) : 'Source: This PC (System Chrome)';
      }
      document.querySelectorAll('#externalDrivesChips button[data-drive-path]').forEach((btn) => {
        const hit = activeSourcePath && activeSourcePath.toLowerCase() === String(btn.dataset.drivePath || '').toLowerCase();
        btn.className = hit ? 'btn-cyan' : 'btn-dark';
      });
    }

    function updateSysChromeSelectedTotal() {
      const footer = document.getElementById('sysChromeFooterInfo');
      const mode = getSysChromeCopyMode();
      const splitChk = document.getElementById('sysSplitSubAccountsToggle');
      const skipChk = document.getElementById('sysSkipDuplicatesToggle');
      const wantSplit = Boolean(splitChk && splitChk.checked);
      const skipDupes = Boolean(skipChk ? skipChk.checked : true);
      const chosenList = sysChromeProfilesCache.filter(p => sysChromeSelectedSet.has(itemKeyOf(p)));
      const effectiveChosen = skipDupes ? chosenList.filter(p => p.importStatus !== 'all_imported') : chosenList;
      const sum = effectiveChosen.reduce((acc, p) => acc + (mode === 'login_only' ? (Number(p.loginOnlySizeBytes) || 0) : (Number(p.sizeBytes) || 0)), 0);
      const resultingSlots = effectiveChosen.reduce((acc, p) => {
        const missCount = Array.isArray(p.missingAccounts) && p.missingAccounts.length > 0
          ? p.missingAccounts.length
          : Math.max(1, Number(p.accountCount) || 0);
        if (wantSplit) {
          return acc + (skipDupes ? missCount : Math.max(1, Number(p.accountCount) || 0));
        }
        return acc + 1;
      }, 0);
      const skippedCount = chosenList.length - effectiveChosen.length;
      const slotNote = wantSplit
        ? ' → adds <strong>' + resultingSlots + ' separate slot(s)</strong>'
        : '';
      const skipNote = skippedCount > 0 ? ' (' + skippedCount + ' already-imported folder(s) auto-skipped)' : '';
      const note = mode === 'login_only'
        ? '(Login-Only: copies cookies, logins &amp; Local State into ./profiles/ — skips extensions &amp; caches)'
        : '(Full Profile: skips caches &amp; locks; resumable if PC shuts off)';
      footer.innerHTML = 'Selected: <strong>' + effectiveChosen.length + ' folder(s)</strong>' + slotNote + skipNote + ' · Copy size: <strong class="mono">' + fmtBytesCompact(sum) + '</strong> ' + note;
    }

    function renderSysChromeCards() {
      const list = document.getElementById('sysChromeList');
      const mode = getSysChromeCopyMode();
      const splitChk = document.getElementById('sysSplitSubAccountsToggle');
      const skipChk = document.getElementById('sysSkipDuplicatesToggle');
      const wantSplit = Boolean(splitChk && splitChk.checked);
      const skipDupes = Boolean(skipChk ? skipChk.checked : true);
      const visible = sysChromeOnlyMulti
        ? sysChromeProfilesCache.filter(p => (p.accountCount || 0) > 1)
        : sysChromeProfilesCache;

      if (!sysChromeProfilesCache.length) return;
      if (visible.length === 0) {
        list.innerHTML = '<div style="font-size:12px;color:#94a3b8;padding:12px">No Chrome profiles have multiple Google accounts detected. Click <strong>Multi-Account Only</strong> again to view all profiles.</div>';
        updateSysChromeSelectedTotal();
        return;
      }

      const rowsHtml = visible.map((p) => {
        const skey = itemKeyOf(p);
        const isChecked = sysChromeSelectedSet.has(skey);
        const bytes = mode === 'login_only' ? (p.loginOnlySizeBytes || 0) : (p.sizeBytes || 0);
        const files = mode === 'login_only' ? (p.loginOnlyFileCount || 0) : (p.fileCount || 0);
        const fullNote = mode === 'login_only' && p.sizeBytes > p.loginOnlySizeBytes
          ? ' <span class="disk-tag">(full ' + fmtBytesCompact(p.sizeBytes) + ')</span>'
          : '';
        const details = Array.isArray(p.accountDetails) && p.accountDetails.length > 0
          ? p.accountDetails
          : (Array.isArray(p.accounts) ? p.accounts.map(e => ({ email: e, existingSlots: [], hostedSlots: [], isMissing: true })) : []);
        const missingList = Array.isArray(p.missingAccounts) ? p.missingAccounts : [];
        const acctCount = details.length;

        const acctsHtml = details.length === 0
          ? '<span style="font-size:11px;color:#94a3b8">' + esc(p.hasCookies ? 'Has cookies / session data' : 'No cookies detected') + '</span>'
          : details.map((d) => {
              let tagHtml = '';
              if (!d.isMissing) {
                tagHtml = '<span class="acct-tag acct-ok">Exists #' + d.existingSlots.join(', #') + '</span>';
              } else if (Array.isArray(d.hostedSlots) && d.hostedSlots.length > 0) {
                tagHtml = '<span class="acct-tag acct-miss">MISSING SLOT (inside #' + d.hostedSlots.join(', #') + ')</span>';
              } else {
                tagHtml = '<span class="acct-tag acct-miss">MISSING</span>';
              }
              return '<div class="acct-line"><span>' + esc(d.email) + '</span>' + tagHtml + '</div>';
            }).join('');

        let statusBadge = '<span class="status-badge sb-new">New Profile</span>';
        let statusInfo = acctCount > 1
          ? acctCount + ' nested accounts ready to split'
          : acctCount === 1
          ? 'New account not in ./profiles/'
          : (p.hasCookies ? 'Session ready to import' : 'Empty profile');

        if (p.importStatus === 'all_imported') {
          statusBadge = '<span class="status-badge sb-ok">Already Imported</span>';
          statusInfo = acctCount > 0
            ? 'All ' + acctCount + ' account(s) already exist — safe to skip'
            : 'Folder already copied earlier (Slot #' + (p.importedFolderSlots || []).join(', #') + ')';
        } else if (p.importStatus === 'partial_missing') {
          statusBadge = '<span class="status-badge sb-part">Partial · ' + missingList.length + ' Missing</span>';
          statusInfo = (acctCount - missingList.length) + ' already exists; ' + missingList.length + ' sub-account(s) missing';
        }

        let targetPlanHtml = '';
        if (skipDupes && p.importStatus === 'all_imported') {
          targetPlanHtml = '<span style="color:#6ee7b7;font-size:11px">Skip (0 duplicates)</span>';
        } else {
          const toImport = (skipDupes && missingList.length > 0) ? missingList : details.map(d => d.email);
          if (wantSplit && toImport.length > 0) {
            targetPlanHtml = '<div style="font-size:11px;color:#e9d5ff;font-weight:700">' + toImport.length + ' separate slot(s):</div>' +
              toImport.map(em => '<div class="disk-tag" style="color:#cbd5e1">+ ' + esc(em) + '</div>').join('');
          } else {
            targetPlanHtml = '<span style="font-size:11px;color:#93c5fd">1 slot (' + esc(p.dirName) + ')</span>';
          }
        }

        const isRowDup = p.importStatus === 'all_imported';
        const relLabel = (p.relPath && p.relPath !== p.dirName) ? p.relPath : p.dirName;
        return '<tr class="' + (isRowDup ? 'row-dup' : '') + '">' +
          '<td style="min-width:190px">' +
            '<label style="display:flex;align-items:flex-start;gap:8px;margin:0;cursor:pointer;text-transform:none;letter-spacing:0">' +
              '<input type="checkbox" class="pick-chk" data-sys-dir="' + esc(skey) + '"' + (isChecked ? ' checked' : '') + ' style="margin-top:2px" />' +
              '<div>' +
                '<div style="font-size:12px;font-weight:800;color:#f8fafc">' + esc(p.displayName) + (acctCount > 1 ? ' <span class="px-tag" style="background:rgba(167,139,250,.22);color:#e9d5ff">' + acctCount + ' Accts</span>' : '') + '</div>' +
                '<div class="disk-tag" title="' + esc(relLabel) + '">' + esc(relLabel) + ' · ' + files + ' files</div>' +
                '<div class="mono" style="font-size:10px;font-weight:800;margin-top:2px">' + fmtBytesCompact(bytes) + fullNote + '</div>' +
              '</div>' +
            '</label>' +
          '</td>' +
          '<td style="min-width:255px">' + acctsHtml + '</td>' +
          '<td style="min-width:195px">' + statusBadge + '<div style="font-size:11px;color:#cbd5e1;margin-top:4px;line-height:1.35">' + esc(statusInfo) + '</div></td>' +
          '<td style="min-width:170px">' + targetPlanHtml + '</td>' +
        '</tr>';
      }).join('');

      list.innerHTML = '<table class="chrome-tbl">' +
        '<thead><tr><th>Profile Folder &amp; Size</th><th>Detected Accounts &amp; Sub-Accounts</th><th>Status &amp; Duplicate Check</th><th>Separated Import Plan</th></tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>';
      updateSysChromeSelectedTotal();
    }

    function renderSysChromeProgress(job) {
      const box = document.getElementById('sysChromeProgressBox');
      const resumeBanner = document.getElementById('sysChromeResumeBanner');
      const cancelBtn = document.getElementById('sysChromeCancelBtn');
      const resumeInlineBtn = document.getElementById('sysChromeResumeInlineBtn');
      const dismissBtn = document.getElementById('sysChromeDismissJobBtn');
      const copyBtn = document.getElementById('sysChromeCopyBtn');

      if (!job || !job.exists) {
        box.style.display = 'none';
        resumeBanner.style.display = 'none';
        if (sysChromePollTimer) { clearInterval(sysChromePollTimer); sysChromePollTimer = null; }
        return;
      }

      const ov = job.overall || { totalBytes: 0, copiedBytes: 0, percent: 0, speedBytesPerSec: 0, etaSec: null, completedFolders: 0, totalFolders: 0 };
      const modeTag = job.copyMode === 'full' ? 'Full Profile' : 'Login-Only';

      if (job.resumable && !job.running) {
        resumeBanner.style.display = 'flex';
        document.getElementById('sysChromeResumeTitle').textContent = 'Unfinished ' + modeTag + ' copy (' + ov.completedFolders + ' of ' + ov.totalFolders + ' folders done · ' + ov.percent + '%)';
        document.getElementById('sysChromeResumeSub').textContent = 'Already copied ' + fmtBytesCompact(ov.copiedBytes) + ' of ' + fmtBytesCompact(ov.totalBytes) + '. Click Resume to continue right where you stopped without re-copying finished files.';
      } else {
        resumeBanner.style.display = 'none';
      }

      box.style.display = 'block';
      document.getElementById('sysChromeOverallFill').style.width = ov.percent + '%';
      const labelPrefix = job.running ? ('Copying (' + modeTag + ')') : (job.status === 'done' ? 'Finished!' : (job.status === 'paused' ? 'Paused (safe to resume)' : 'Stopped'));
      document.getElementById('sysChromeOverallText').textContent =
        labelPrefix + ' · ' + ov.completedFolders + '/' + ov.totalFolders + ' folders · ' +
        fmtBytesCompact(ov.copiedBytes) + ' / ' + fmtBytesCompact(ov.totalBytes) + ' (' + ov.percent + '%)';

      const spd = fmtSpeed(ov.speedBytesPerSec);
      const eta = job.running ? fmtEta(ov.etaSec) : (job.status === 'done' ? 'All copied!' : 'Resume anytime');
      document.getElementById('sysChromeOverallEta').textContent = (spd ? spd + ' · ' : '') + eta;

      cancelBtn.style.display = job.running ? 'inline-block' : 'none';
      resumeInlineBtn.style.display = job.resumable ? 'inline-block' : 'none';
      dismissBtn.style.display = !job.running ? 'inline-block' : 'none';
      copyBtn.disabled = Boolean(job.running) || sysChromeProfilesCache.length === 0;

      document.getElementById('sysChromeItemProgress').innerHTML = (job.items || []).map((it) => {
        const badgeColor = it.status === 'done' ? '#6ee7b7' : it.status === 'copying' ? '#22d3ee' : it.status === 'paused' ? '#fcd34d' : '#94a3b8';
        const statusTxt = it.status === 'done' ? 'Done' : it.status === 'copying' ? fmtEta(it.etaSec) : it.status === 'paused' ? 'Paused' : 'Waiting';
        const multiTag = (it.accountCount || 0) > 1 ? ' <span class="px-tag" style="background:rgba(167,139,250,.22);color:#e9d5ff">' + it.accountCount + ' accts</span>' : '';
        const splitExtra = (it.subTargets && it.subTargets.length) ? (' (+' + it.subTargets.length + ' split slots)') : '';
        return '<div style="background:var(--panel);border:1px solid var(--border);border-radius:9px;padding:8px 10px">' +
          '<div class="row" style="justify-content:space-between;font-size:11px;margin-bottom:5px">' +
            '<span><strong>' + esc(it.displayName) + '</strong>' + multiTag + ' <span class="disk-tag">(' + esc(it.relPath || it.dirName) + ' → Profile ' + it.toIndex + splitExtra + ')</span></span>' +
            '<span style="color:' + badgeColor + ';font-weight:700">' + esc(statusTxt) + '</span>' +
          '</div>' +
          '<div class="progress-bar" style="height:6px;margin-bottom:4px"><div class="progress-fill" style="width:' + it.percent + '%"></div></div>' +
          '<div class="row" style="justify-content:space-between;font-size:10px;color:#94a3b8;font-family:ui-monospace,monospace">' +
            '<span>' + fmtBytesCompact(it.copiedBytes) + ' / ' + fmtBytesCompact(it.totalBytes) + ' (' + it.percent + '%)</span>' +
            '<span>' + it.copiedFiles + '/' + it.fileCount + ' files' + (it.skippedFiles ? ' · ' + it.skippedFiles + ' skipped' : '') + '</span>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    function startSysChromePolling() {
      if (sysChromePollTimer) return;
      sysChromePollTimer = setInterval(async () => {
        try {
          const snap = await api('/api/import-system-chrome/status');
          renderSysChromeProgress(snap);
          if (!snap.running) {
            clearInterval(sysChromePollTimer);
            sysChromePollTimer = null;
            await load();
            if (activeSection === 'import') openSysChromePanel();
            if (snap.status === 'done') {
              showToast('Finished copying ' + snap.overall.completedFolders + ' profile(s) into ./profiles/!');
            }
          }
        } catch {}
      }, 650);
    }

    async function checkPendingSysChromeImportOnLoad() {
      try {
        const snap = await api('/api/import-system-chrome/status');
        if (snap && snap.exists && (snap.running || snap.resumable)) {
          setActiveSection('import');
          document.getElementById('sysChromeSubtitle').textContent = snap.running
            ? 'Copy in progress — safe to leave open while copying.'
            : 'Previous copy stopped before finishing — click Resume Where I Stopped to continue!';
          renderSysChromeProgress(snap);
          if (snap.running) startSysChromePolling();
        }
      } catch {}
    }

    async function openSysChromePanel(overrideSourcePath) {
      if (typeof overrideSourcePath === 'string') {
        activeSourcePath = overrideSourcePath.trim();
        document.getElementById('customSourcePathInput').value = activeSourcePath;
      }
      const panel = document.getElementById('sysChromePanel');
      const sub = document.getElementById('sysChromeSubtitle');
      const warn = document.getElementById('sysChromeLockWarn');
      const list = document.getElementById('sysChromeList');
      const copyBtn = document.getElementById('sysChromeCopyBtn');
      const multiBtn = document.getElementById('sysChromeMultiFilterBtn');
      const multiSum = document.getElementById('sysChromeMultiSummary');
      const sumPills = document.getElementById('sysChromeSummaryPills');
      panel.style.display = 'block';
      updateSourceButtonsUi();
      loadExternalDrives();
      sub.textContent = activeSourcePath
        ? ('Scanning external drive / folder "' + activeSourcePath + '" and comparing against ./profiles/...')
        : 'Scanning System Chrome profiles and comparing against ./profiles/ to skip duplicates...';
      warn.style.display = 'none';
      multiBtn.style.display = 'none';
      multiSum.style.display = 'none';
      sumPills.style.display = 'none';
      list.innerHTML = '';
      copyBtn.disabled = true;
      try {
        const url = activeSourcePath
          ? ('/api/system-chrome-profiles?sourcePath=' + encodeURIComponent(activeSourcePath))
          : '/api/system-chrome-profiles';
        const res = await api(url);
        if (res.pendingJob && res.pendingJob.exists) {
          renderSysChromeProgress(res.pendingJob);
          if (res.pendingJob.running) startSysChromePolling();
        }
        if (!res.found || !res.profiles.length) {
          sysChromeProfilesCache = [];
          sysChromeSelectedSet.clear();
          sub.textContent = res.error || (activeSourcePath
            ? ('No Chrome or portable profile folders found inside ' + activeSourcePath)
            : 'No System Chrome profile folder was found on this computer.');
          list.innerHTML = '<div style="font-size:12px;color:#94a3b8;padding:12px">' +
            (activeSourcePath
              ? 'Check the folder path above or pick a subfolder inside your USB flash drive containing Chrome profiles (Default, Profile 1, or profile_1).'
              : 'Click a detected USB drive button above or click Browse Folder to scan backups from a flash drive or external folder.') +
            '</div>';
          updateSysChromeSelectedTotal();
          return;
        }
        sysChromeProfilesCache = res.profiles;
        const missingOrNew = res.profiles.filter(p => p.importStatus !== 'all_imported').map(itemKeyOf);
        sysChromeSelectedSet = new Set(missingOrNew);
        sysChromeOnlyMulti = false;

        document.getElementById('sysModeLoginSize').textContent = '(' + fmtBytesCompact(res.totalLoginOnlyBytes || 0) + ')';
        document.getElementById('sysModeFullSize').textContent = '(' + fmtBytesCompact(res.totalSizeBytes || 0) + ')';

        sumPills.style.display = 'flex';
        sumPills.innerHTML =
          '<span class="pill p-ok">Already Imported (Skip): ' + (res.alreadyExistsCount || 0) + '</span>' +
          '<span class="pill p-flag">Partial Missing: ' + (res.partialMissingCount || 0) + '</span>' +
          '<span class="pill">New Folders: ' + (res.newProfilesCount || 0) + '</span>' +
          '<span class="pill" style="color:#e9d5ff;border-color:rgba(167,139,250,.45)">Missing Accounts to Import: ' + (res.missingSubAccountsCount || 0) + '</span>';

        if ((res.multiAccountCount || 0) > 0) {
          multiBtn.style.display = 'inline-block';
          multiBtn.className = 'btn-dark';
          multiBtn.textContent = 'Multi-Account Only (' + res.multiAccountCount + ')';
          multiSum.style.display = 'inline';
          multiSum.textContent = res.multiAccountCount + ' profile(s) contain 2+ Google accounts inside.';
        }

        sub.textContent = 'Found ' + res.profiles.length + ' profile folder(s) in ' + res.userDataDir + ' — ' + (res.alreadyExistsCount || 0) + ' already exist, ' + ((res.partialMissingCount || 0) + (res.newProfilesCount || 0)) + ' have missing/new accounts.';
        warn.style.display = res.isLocked ? 'block' : 'none';
        renderSysChromeCards();
        copyBtn.disabled = Boolean(res.pendingJob && res.pendingJob.running);
      } catch (err) {
        sub.textContent = 'Could not scan source folder: ' + (err.message || err);
      }
    }

    document.getElementById('srcSystemChromeBtn').addEventListener('click', () => openSysChromePanel(''));
    document.getElementById('refreshDrivesBtn').addEventListener('click', async () => {
      await loadExternalDrives();
      showToast('Refreshed connected external / USB drives.');
    });
    document.getElementById('externalDrivesChips').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-drive-path]');
      if (!btn) return;
      openSysChromePanel(btn.dataset.drivePath || '');
    });
    document.getElementById('scanSourceFolderBtn').addEventListener('click', () => {
      const val = document.getElementById('customSourcePathInput').value.trim();
      openSysChromePanel(val);
    });
    document.getElementById('customSourcePathInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        openSysChromePanel(e.target.value.trim());
      }
    });
    document.getElementById('browseSourceFolderBtn').addEventListener('click', async () => {
      const btn = document.getElementById('browseSourceFolderBtn');
      btn.disabled = true;
      btn.textContent = 'Opening...';
      try {
        const res = await api('/api/browse-folder', {});
        if (res.path) {
          openSysChromePanel(res.path);
        } else if (res.fallback) {
          showToast(res.error || 'Click a detected USB drive above or paste the folder path.', true);
          document.getElementById('customSourcePathInput').focus();
        }
      } catch (err) {
        showToast(err.message || 'Could not open folder picker — paste path instead.', true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Browse Folder...';
      }
    });

    document.getElementById('sysModeLoginOnly').addEventListener('change', renderSysChromeCards);
    document.getElementById('sysModeFull').addEventListener('change', renderSysChromeCards);
    document.getElementById('sysSplitSubAccountsToggle').addEventListener('change', renderSysChromeCards);
    document.getElementById('sysSkipDuplicatesToggle').addEventListener('change', renderSysChromeCards);

    document.getElementById('sysChromeSelectMissingBtn').addEventListener('click', () => {
      sysChromeSelectedSet = new Set(sysChromeProfilesCache.filter(p => p.importStatus !== 'all_imported').map(itemKeyOf));
      renderSysChromeCards();
      showToast('Selected ' + sysChromeSelectedSet.size + ' folder(s) with missing or new accounts (skipped already-imported duplicates).');
    });

    document.getElementById('sysChromeMultiFilterBtn').addEventListener('click', () => {
      sysChromeOnlyMulti = !sysChromeOnlyMulti;
      const btn = document.getElementById('sysChromeMultiFilterBtn');
      btn.className = sysChromeOnlyMulti ? 'btn-cyan' : 'btn-dark';
      renderSysChromeCards();
    });

    document.getElementById('sysChromeList').addEventListener('change', (e) => {
      const box = e.target.closest('input[data-sys-dir]');
      if (box) {
        if (box.checked) sysChromeSelectedSet.add(box.dataset.sysDir);
        else sysChromeSelectedSet.delete(box.dataset.sysDir);
        updateSysChromeSelectedTotal();
      }
    });

    document.getElementById('sysChromeCloseBtn').addEventListener('click', () => {
      setActiveSection('profiles');
    });

    document.getElementById('sysChromeSelectAllBtn').addEventListener('click', () => {
      const visibleBoxes = Array.from(document.querySelectorAll('#sysChromeList input[data-sys-dir]'));
      const allChecked = visibleBoxes.length > 0 && visibleBoxes.every(b => b.checked);
      visibleBoxes.forEach((b) => {
        b.checked = !allChecked;
        if (!allChecked) sysChromeSelectedSet.add(b.dataset.sysDir);
        else sysChromeSelectedSet.delete(b.dataset.sysDir);
      });
      document.getElementById('sysChromeSelectAllBtn').textContent = allChecked ? 'Select All' : 'Unselect All';
      updateSysChromeSelectedTotal();
    });

    document.getElementById('sysChromeCopyBtn').addEventListener('click', async () => {
      const chosen = Array.from(sysChromeSelectedSet);
      if (chosen.length === 0) {
        showToast('Tick at least one profile folder (with missing or new accounts) to copy.', true);
        return;
      }
      const copyMode = getSysChromeCopyMode();
      const splitSubAccounts = Boolean(document.getElementById('sysSplitSubAccountsToggle').checked);
      const skipDuplicates = Boolean(document.getElementById('sysSkipDuplicatesToggle').checked);
      try {
        const res = await api('/api/import-system-chrome', {
          dirNames: chosen,
          copyMode,
          splitSubAccounts,
          skipDuplicates,
          sourcePath: activeSourcePath
        });
        renderSysChromeProgress(res.job);
        startSysChromePolling();
        showToast('Started safe ' + (copyMode === 'login_only' ? 'Login-Only ' : '') + 'copy' + (res.skippedDuplicates ? ' (' + res.skippedDuplicates + ' duplicate folder(s) skipped)' : '') + '.');
      } catch (err) { showToast(err.message, true); }
    });

    async function runExistingSubAccountScanUi() {
      const panel = document.getElementById('subAcctScanPanel');
      const sub = document.getElementById('subAcctScanSub');
      const body = document.getElementById('subAcctScanBody');
      const splitAllBtn = document.getElementById('splitAllMissingBtn');
      panel.style.display = 'block';
      sub.textContent = 'Scanning ./profiles/profile_1..N for nested or missing sub-accounts...';
      splitAllBtn.style.display = 'none';
      body.innerHTML = '';
      try {
        const res = await api('/api/subaccounts/scan');
        const list = res.profiles || [];
        if (list.length === 0) {
          sub.textContent = 'Scanned ' + res.scannedProfiles + ' signed-in profile(s) — no unsplit multi-account folders detected.';
          body.innerHTML = '<div style="padding:12px;font-size:12px;color:#6ee7b7">All scanned profiles appear clean (0 unsplit nested sub-accounts found).</div>';
          return;
        }
        sub.textContent = 'Scanned ' + res.scannedProfiles + ' profile(s): ' + res.unsplitCount + ' profile(s) have ' + res.totalMissingSubAccounts + ' missing sub-account(s) ready to separate into their own slots.';
        if ((res.totalMissingSubAccounts || 0) > 0) {
          splitAllBtn.style.display = 'inline-block';
          splitAllBtn.textContent = 'Separate All Missing (' + res.totalMissingSubAccounts + ')';
        }

        const rows = list.map((p) => {
          const acctsHtml = (p.accountDetails || []).map((d) => {
            const tag = d.isMissing
              ? '<span class="acct-tag acct-miss">MISSING SLOT</span>'
              : '<span class="acct-tag acct-ok">Slot #' + d.existingSlots.join(', #') + '</span>';
            return '<div class="acct-line"><span>' + esc(d.email) + '</span>' + tag + '</div>';
          }).join('');
          const statusHtml = p.needsSeparation
            ? '<span class="status-badge sb-part">' + p.missingAccounts.length + ' Missing Sub-Account(s)</span>'
            : '<span class="status-badge sb-ok">All Separated (0 Duplicates)</span>';
          const actionHtml = p.needsSeparation
            ? '<button type="button" class="btn-cyan" data-action="split-missing-row" data-index="' + p.index + '"' + (p.isOpen ? ' disabled' : '') + ' style="padding:5px 10px;font-size:11px">' + (p.isOpen ? 'Close Profile First' : 'Separate Missing (' + p.missingAccounts.length + ')') + '</button>'
            : '<span style="font-size:11px;color:#6ee7b7">Up to date</span>';
          return '<tr>' +
            '<td><strong>' + esc(p.displayName) + '</strong> <span class="disk-tag">#' + p.index + '</span>' + (p.ownerEmail ? '<div class="disk-tag">' + esc(p.ownerEmail) + '</div>' : '') + '</td>' +
            '<td>' + acctsHtml + '</td>' +
            '<td>' + statusHtml + '</td>' +
            '<td>' + actionHtml + '</td>' +
          '</tr>';
        }).join('');

        body.innerHTML = '<table class="chrome-tbl">' +
          '<thead><tr><th>Profile Folder</th><th>Accounts Found Inside</th><th>Duplicate / Missing Status</th><th>Action</th></tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>';
      } catch (err) {
        sub.textContent = 'Sub-account scan failed: ' + (err.message || err);
      }
    }

    document.getElementById('scanSubAcctsBtn').addEventListener('click', runExistingSubAccountScanUi);
    document.getElementById('rescanSubAcctsBtn').addEventListener('click', runExistingSubAccountScanUi);
    document.getElementById('closeSubAcctScanBtn').addEventListener('click', () => {
      document.getElementById('subAcctScanPanel').style.display = 'none';
    });
    document.getElementById('splitAllMissingBtn').addEventListener('click', async () => {
      const btn = document.getElementById('splitAllMissingBtn');
      btn.disabled = true;
      try {
        const res = await api('/api/subaccounts/split-missing', {});
        showToast('Separated ' + res.createdCount + ' missing sub-account(s) into new profile slots (0 duplicates created)!' + (res.skippedOpen && res.skippedOpen.length ? ' Skipped open profile(s): ' + res.skippedOpen.join(', ') : ''));
        await load();
        await runExistingSubAccountScanUi();
      } catch (err) { showToast(err.message, true); } finally { btn.disabled = false; }
    });
    document.getElementById('subAcctScanBody').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action="split-missing-row"]');
      if (!btn) return;
      const idx = Number(btn.dataset.index);
      btn.disabled = true;
      try {
        const res = await api('/api/subaccounts/split-missing', { profileIndices: [idx] });
        showToast('Separated ' + res.createdCount + ' missing sub-account(s) from Profile ' + idx + ' into their own profile slots!');
        await load();
        await runExistingSubAccountScanUi();
      } catch (err) { showToast(err.message, true); btn.disabled = false; }
    });

    async function resumeSysChromeImport() {
      try {
        const res = await api('/api/import-system-chrome', { resume: true });
        renderSysChromeProgress(res.job);
        startSysChromePolling();
        showToast('Resuming right where you stopped — already-copied files are skipped automatically!');
      } catch (err) { showToast(err.message, true); }
    }

    document.getElementById('sysChromeResumeBtn').addEventListener('click', resumeSysChromeImport);
    document.getElementById('sysChromeResumeInlineBtn').addEventListener('click', resumeSysChromeImport);

    document.getElementById('sysChromeCancelBtn').addEventListener('click', async () => {
      try {
        await api('/api/import-system-chrome/cancel', {});
        showToast('Pausing copy safely — you can resume right where you stopped anytime.');
      } catch (err) { showToast(err.message, true); }
    });

    async function discardSysChromeJob() {
      try {
        await api('/api/import-system-chrome/discard', {});
        document.getElementById('sysChromeProgressBox').style.display = 'none';
        document.getElementById('sysChromeResumeBanner').style.display = 'none';
        document.getElementById('sysChromeCopyBtn').disabled = sysChromeProfilesCache.length === 0;
        await load();
      } catch (err) { showToast(err.message, true); }
    }

    document.getElementById('sysChromeDiscardBtn').addEventListener('click', discardSysChromeJob);
    document.getElementById('sysChromeDismissJobBtn').addEventListener('click', discardSysChromeJob);

    setTimeout(checkPendingSysChromeImportOnLoad, 400);

    let launchPollTimer = null;

    function updateGridPreviewHint() {
      const hint = document.getElementById('gridPreviewHint');
      if (!hint) return;
      const layout = document.getElementById('tileLayoutSelect').value || 'auto';
      const sw = Math.max(800, Number(document.getElementById('screenWInput').value) || 1920);
      const sh = Math.max(600, Number(document.getElementById('screenHInput').value) || 1080);
      const cw = Number(document.getElementById('tileCustomWInput').value) || 0;
      const ch = Number(document.getElementById('tileCustomHInput').value) || 0;
      if (cw > 0) {
        const fitCols = Math.max(1, Math.floor((sw - 8) / (cw + 3)));
        const fitRows = ch > 0 ? Math.max(1, Math.floor((sh - 64) / (ch + 3))) : 4;
        hint.textContent = 'Custom Android size ' + cw + '×' + (ch || 'auto') + 'px fits ' + fitCols + ' across × ' + fitRows + ' rows = ' + (fitCols * fitRows) + ' screens per monitor.';
        return;
      }
      const ex = layout.match(/^([0-9]+)x([0-9]+)$/);
      if (ex) {
        const cols = Number(ex[1]) || 1;
        const rows = Number(ex[2]) || 1;
        const w = Math.floor((sw - 8 - (cols - 1) * 3) / cols);
        const h = Math.floor((sh - 64 - (rows - 1) * 3) / rows);
        hint.textContent = layout + ' Grid fits up to ' + (cols * rows) + ' windows on ' + sw + '×' + sh + ' (~' + w + '×' + h + 'px per Android window).';
        return;
      }
      if (layout === 'off') {
        hint.textContent = 'Window Grid is turned Off — Chrome opens windows at default size.';
        return;
      }
      hint.textContent = 'Auto Phone-Farm Fit arranges any count (2, 20, 50, or 100 screens) side-by-side in portrait ratio to fit ' + sw + '×' + sh + '.';
    }

    function renderLaunchQueueBanner(job) {
      const ban = document.getElementById('launchQueueBanner');
      const startBtn = document.getElementById('launchAllBtn');
      if (!ban) return;
      if (!job || !job.exists || !job.running) {
        ban.style.display = 'none';
        if (startBtn) startBtn.disabled = false;
        if (launchPollTimer) { clearInterval(launchPollTimer); launchPollTimer = null; }
        return;
      }
      ban.style.display = 'flex';
      if (startBtn) startBtn.disabled = true;
      const doneN = Math.min(job.total, (job.completed || 0) + (job.completed < job.total ? 1 : 0));
      const modeTag = job.viewModeOverride ? (job.viewModeOverride.toUpperCase() + ' grid') : 'grid';
      document.getElementById('launchQueueText').textContent =
        'Opening profile ' + doneN + ' of ' + job.total + ' (' + (job.currentName || ('Profile ' + job.currentIndex)) + ') into ' + modeTag + (job.cols ? ' (' + job.cols + '×' + job.rows + ')' : '') + '...';
      document.getElementById('launchQueueSub').textContent =
        'Opened: ' + (job.launched || 0) + ' · Interval: ' + (job.staggerDelaySec || 0) + 's between each profile window';
    }

    function startLaunchQueuePolling() {
      if (launchPollTimer) return;
      launchPollTimer = setInterval(async () => {
        try {
          const snap = await api('/api/launch-status');
          renderLaunchQueueBanner(snap);
          if (!snap.running) {
            clearInterval(launchPollTimer);
            launchPollTimer = null;
            await load();
            if (snap.status === 'done') {
              showToast('Finished opening ' + snap.launched + ' profile(s) in your grid!');
            } else if (snap.status === 'stopped') {
              showToast('Stopped launch queue (' + snap.launched + ' of ' + snap.total + ' opened).');
            }
          }
        } catch {}
      }, 500);
    }

    function getLaunchLinksPayload() {
      const singleUrl = document.getElementById('urlInput').value.trim();
      const multiRaw = document.getElementById('multiUrlInput').value || '';
      const multiUrls = multiRaw.split(/\\\\r?\\\\n/).map(s => s.trim()).filter(Boolean);
      const countRaw = document.getElementById('launchCountInput').value.trim();
      const limitCount = countRaw ? Math.max(1, Math.min(500, Number(countRaw) || 0)) : 0;
      const staggerDelaySec = Math.max(0, Math.min(30, Number(document.getElementById('staggerDelayInput').value)));
      const viewModeOverride = document.getElementById('launchViewOverride').value || '';
      const tileLayout = document.getElementById('launchTilePreset').value || 'auto';
      const scope = document.getElementById('launchScopeSelect').value || 'signed_in';
      return { singleUrl, multiUrls, limitCount, staggerDelaySec: Number.isFinite(staggerDelaySec) ? staggerDelaySec : 3, viewModeOverride, tileLayout, scope };
    }

    async function triggerStaggeredLaunch(customUrlOverride, customCountOverride, customDelayOverride) {
      try {
        const cfg = getLaunchLinksPayload();
        const useUrl = customUrlOverride !== undefined ? String(customUrlOverride).trim() : cfg.singleUrl;
        const useCount = customCountOverride !== undefined ? customCountOverride : cfg.limitCount;
        const useDelay = customDelayOverride !== undefined ? customDelayOverride : cfg.staggerDelaySec;
        if (!useUrl && cfg.multiUrls.length === 0) {
          showToast('Paste a YouTube link or search keyword first.', true);
          return;
        }
        if (useUrl) {
          document.getElementById('urlInput').value = useUrl;
          await api('/api/config', { videoUrl: useUrl, staggerDelaySec: useDelay, launchViewOverride: cfg.viewModeOverride, tileLayout: cfg.tileLayout });
        }
        const payload = {
          videoUrl: useUrl,
          searchEngine: document.getElementById('searchEngineSelect').value,
          staggerDelaySec: useDelay,
          viewModeOverride: cfg.viewModeOverride,
          tileLayout: cfg.tileLayout,
          includeAllClosed: cfg.scope === 'all_closed'
        };
        if (cfg.multiUrls.length > 0 && customUrlOverride === undefined) payload.videoUrls = cfg.multiUrls;
        if (useCount > 0) payload.limitCount = useCount;
        const data = await api('/api/launch-signed-in', payload);
        if (data.job) {
          renderLaunchQueueBanner(data.job);
          startLaunchQueuePolling();
        }
        showToast('Starting ' + data.queued + ' profile(s) one-by-one every ' + useDelay + 's' + (cfg.viewModeOverride ? ' (' + cfg.viewModeOverride.toUpperCase() + ' Phone Grid)' : '') + '!');
        await load();
      } catch (e) { showToast(e.message, true); }
    }

    function updateSelectionUi() {
      const count = selectedProfiles.size;
      const launchSelBtn = document.getElementById('launchSelectedBtn');
      const clearSelBtn = document.getElementById('clearSelectedBtn');
      const hint = document.getElementById('selectedHintLabel');
      launchSelBtn.style.display = count > 0 ? 'inline-block' : 'none';
      clearSelBtn.style.display = count > 0 ? 'inline-block' : 'none';
      launchSelBtn.textContent = 'Launch Selected (' + count + ')';
      hint.textContent = count > 0
        ? count + ' profile(s) selected — click Launch Selected to open only these.'
        : 'Tick checkboxes on cards to open exact profiles (e.g. 20 of 50)';
    }

    document.getElementById('toggleMultiUrlBtn').addEventListener('click', () => {
      const wrap = document.getElementById('multiUrlWrap');
      const btn = document.getElementById('toggleMultiUrlBtn');
      const open = wrap.style.display === 'none';
      wrap.style.display = open ? 'block' : 'none';
      btn.textContent = open ? 'Hide Multi-Links' : 'Multi-Links';
    });

    document.querySelectorAll('button[data-qty]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('launchCountInput').value = btn.dataset.qty || '';
      });
    });

    document.getElementById('openGridResizeBtn').addEventListener('click', () => {
      setActiveSection('grid');
    });

    document.getElementById('launchViewOverride').addEventListener('change', async (e) => {
      try {
        await api('/api/config', { launchViewOverride: e.target.value });
      } catch {}
    });

    document.getElementById('launchTilePreset').addEventListener('change', async (e) => {
      const val = e.target.value;
      document.getElementById('tileLayoutSelect').value = val;
      updateGridPreviewHint();
      try {
        await api('/api/config', { tileLayout: val });
        showToast('Grid layout set to ' + val + '.');
      } catch {}
    });

    document.getElementById('staggerDelayInput').addEventListener('change', async (e) => {
      const sec = Math.max(0, Math.min(30, Number(e.target.value) || 0));
      document.getElementById('gridStaggerDelayInput').value = sec;
      document.getElementById('toolsStaggerInput').value = sec;
      try { await api('/api/config', { staggerDelaySec: sec }); } catch {}
    });

    document.getElementById('quickSaveUrlBtn').addEventListener('click', async () => {
      const url = document.getElementById('urlInput').value.trim();
      const lowUrl = url.toLowerCase();
      if (!url || (!lowUrl.startsWith('http://') && !lowUrl.startsWith('https://'))) {
        showToast('Paste a valid http:// or https:// link first.', true);
        return;
      }
      let autoLabel = 'Saved Link';
      try {
        const host = new URL(url).hostname;
        autoLabel = (host.startsWith('www.') ? host.slice(4) : host) + ' Link';
      } catch {}
      try {
        await api('/api/links/save', { label: autoLabel, url });
        showToast('Saved link into Launch Links & Presets!');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('stopLaunchQueueBtn').addEventListener('click', async () => {
      try {
        await api('/api/launch-stop', {});
        showToast('Stopping launch queue cleanly...');
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('searchEngineSelect').addEventListener('change', async (e) => {
      try {
        await api('/api/config', { searchEngine: e.target.value });
        showToast('Search engine set to ' + e.target.options[e.target.selectedIndex].text.replace('Search: ', '') + ' for keyword launches.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('launchAllBtn').addEventListener('click', () => triggerStaggeredLaunch());

    document.getElementById('toolsLaunchBtn').addEventListener('click', () => {
      const u = document.getElementById('toolsLaunchUrlInput').value.trim();
      const c = Math.max(1, Math.min(500, Number(document.getElementById('toolsLaunchCountInput').value) || 0));
      const d = Math.max(0, Math.min(30, Number(document.getElementById('toolsStaggerInput').value)));
      document.getElementById('launchCountInput').value = c || '';
      document.getElementById('staggerDelayInput').value = Number.isFinite(d) ? d : 3;
      triggerStaggeredLaunch(u, c, Number.isFinite(d) ? d : 3);
    });

    function fmtMb(bytes) {
      return ((Number(bytes) || 0) / (1024 * 1024)).toFixed(1) + ' MB';
    }

    document.getElementById('dashViewDesktopBtn').addEventListener('click', async () => {
      try {
        await api('/api/config', { defaultViewMode: 'desktop' });
        showToast('Switched default view to Desktop.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('dashViewAndroidBtn').addEventListener('click', async () => {
      try {
        await api('/api/config', { defaultViewMode: 'android' });
        showToast('Switched default view to Android Phone View.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('defaultViewMode').addEventListener('change', async (e) => {
      try {
        await api('/api/config', { defaultViewMode: e.target.value });
        showToast('Updated default browser view to ' + e.target.options[e.target.selectedIndex].text.replace('Default: ', '') + '.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('clearAllCacheBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/clear-cache', { all: true });
        showToast('Cleared ' + fmtMb(res.freedBytes) + ' of cache across ' + res.clearedProfiles + ' closed profile(s)' + (res.skippedOpen ? ' (' + res.skippedOpen + ' open skipped)' : '') + ' — all logins across YouTube & other sites stayed safe!');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    // Safe Profile Bloat & Cache Cleanup Utility UI
    async function runCleanupScanUi() {
      const sub = document.getElementById('cleanupSubtitle');
      const list = document.getElementById('cleanupProfileList');
      sub.textContent = 'Scanning all ./profiles/ folders for cache & extension bloat...';
      try {
        const res = await api('/api/cleanup/scan');
        document.getElementById('cleanupTotSize').textContent = fmtBytesCompact(res.totalBytes || 0);
        document.getElementById('cleanupCacheSize').textContent = fmtBytesCompact(res.cacheBytes || 0);
        document.getElementById('cleanupBloatSize').textContent = fmtBytesCompact((res.extensionBloatBytes || 0) + (res.otherBloatBytes || 0));
        document.getElementById('cleanupIdbSize').textContent = fmtBytesCompact(res.indexedDbBytes || 0);
        document.getElementById('autoCleanOnExitToggle').checked = Boolean(res.autoCleanCacheOnExit);
        sub.textContent = 'Reclaimable right now: ' + fmtBytesCompact(res.reclaimSafeBytes || 0) + ' cache · ' + fmtBytesCompact(res.reclaimBloatBytes || 0) + ' including extensions & bloat (all logins preserved).';
        const items = res.profiles || [];
        if (items.length === 0) {
          list.innerHTML = '<div style="font-size:12px;color:#94a3b8;grid-column:1/-1;padding:10px">No profile data found yet.</div>';
          return;
        }
        list.innerHTML = items.map((p) => {
          const extOther = (p.extensionBloatBytes || 0) + (p.otherBloatBytes || 0);
          return '<div style="background:var(--panel2);border:1px solid var(--border);border-radius:10px;padding:8px 10px;font-size:11px">' +
            '<div class="row" style="justify-content:space-between;margin-bottom:4px">' +
              '<strong>' + esc(p.displayName) + (p.isOpen ? ' <span class="px-tag" style="color:#67e8f9">OPEN</span>' : '') + '</strong>' +
              '<span class="mono" style="font-size:10px;font-weight:800">' + fmtBytesCompact(p.totalBytes) + '</span>' +
            '</div>' +
            (p.email ? '<div style="color:#6ee7b7;font-size:10px;margin-bottom:3px;word-break:break-all">' + esc(p.email) + '</div>' : '') +
            '<div class="disk-tag">Cache: ' + fmtBytesCompact(p.cacheBytes) + ' · Ext/Bloat: ' + fmtBytesCompact(extOther) + (p.indexedDbBytes ? ' · IDB: ' + fmtBytesCompact(p.indexedDbBytes) : '') + '</div>' +
          '</div>';
        }).join('');
      } catch (err) {
        sub.textContent = 'Scan failed: ' + (err.message || err);
      }
    }

    document.getElementById('cleanupCloseBtn').addEventListener('click', () => {
      setActiveSection('profiles');
    });

    document.getElementById('cleanupScanBtn').addEventListener('click', runCleanupScanUi);

    document.getElementById('autoCleanOnExitToggle').addEventListener('change', async (e) => {
      try {
        await api('/api/config', { autoCleanCacheOnExit: Boolean(e.target.checked) });
        showToast(e.target.checked
          ? 'Auto-clean enabled: closing any profile will remove temporary cache only and keep every site login intact.'
          : 'Auto-clean on exit turned off.');
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('cleanupCacheOnlyBtn').addEventListener('click', async () => {
      const btn = document.getElementById('cleanupCacheOnlyBtn');
      btn.disabled = true;
      try {
        const res = await api('/api/cleanup/run', { mode: 'cache_only', includeIndexedDb: false });
        showToast('Cleaned ' + fmtBytesCompact(res.freedBytes) + ' of safe cache across ' + res.cleanedProfiles + ' profile(s) — all logins across every website preserved!');
        await runCleanupScanUi();
        await load();
      } catch (err) { showToast(err.message, true); } finally { btn.disabled = false; }
    });

    document.getElementById('cleanupStripBloatBtn').addEventListener('click', async () => {
      const btn = document.getElementById('cleanupStripBloatBtn');
      btn.disabled = true;
      try {
        const includeIndexedDb = Boolean(document.getElementById('cleanupIncludeIdbToggle').checked);
        const res = await api('/api/cleanup/run', { mode: 'strip_bloat', includeIndexedDb });
        showToast('Stripped ' + fmtBytesCompact(res.freedBytes) + ' of extension/cache bloat across ' + res.cleanedProfiles + ' profile(s) — cookies & logins kept safe!');
        await runCleanupScanUi();
        await load();
      } catch (err) { showToast(err.message, true); } finally { btn.disabled = false; }
    });

    document.getElementById('closeAllBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/close-all', { mode: 'sequential', delayMs: 400 });
        showToast('Closed ' + res.closed + ' open Chrome window(s) one-by-one. All logins remain saved.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('masterLaunchSelectedBtn').addEventListener('click', () => {
      triggerStaggeredLaunch();
    });

    document.getElementById('masterCloseAllSeqBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/close-all', { mode: 'sequential', delayMs: 400 });
        showToast('Closed ' + res.closed + ' open Chrome window(s) one-by-one. All logins safe!');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('masterCloseAllInstantBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/close-all', { mode: 'simultaneous' });
        showToast('Stopped ' + res.closed + ' open Chrome window(s) immediately.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('masterPauseAllBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/profile/media-control', { index: 'all', action: 'pause' });
        showToast('Paused video across ' + res.controlled + ' open browser window(s)!');
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('masterPlayAllBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/profile/media-control', { index: 'all', action: 'play' });
        showToast('Resumed/playing video across ' + res.controlled + ' open browser window(s)!');
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('masterClearCacheLiveBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/clear-cache', { all: true });
        showToast('Cleared ' + fmtMb(res.freedBytes) + ' of live temporary cache across ' + res.clearedProfiles + ' profile(s) while playing — all logins safe!');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('testPamPamBtn').addEventListener('click', () => {
      playPamPamAlert();
      showToast('Played "pam-pam" warning alert sound!');
    });

    document.getElementById('stopLeakingNowBtn').addEventListener('click', async (e) => {
      const idx = Number(e.currentTarget.dataset.index);
      if (idx > 0) {
        try {
          await api('/api/profile/stop', { index: idx });
          showToast('Stopped leaking Profile ' + idx + ' window immediately.');
          await load();
        } catch (err) { showToast(err.message, true); }
      }
    });

    document.getElementById('dismissLeakWarningBtn').addEventListener('click', () => {
      const idx = Number(document.getElementById('stopLeakingNowBtn').dataset.index);
      if (idx > 0) dismissedLeakProfiles.add(idx);
      document.getElementById('leakAlertBanner').style.display = 'none';
      showToast('Dismissed alert banner. Blinking warning will remain on Profile card.');
    });

    document.getElementById('toggleImportBtn').addEventListener('click', () => {
      const body = document.getElementById('importBody');
      const btn = document.getElementById('toggleImportBtn');
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? 'block' : 'none';
      btn.textContent = hidden ? 'Hide Box' : 'Show Box';
    });

    document.getElementById('toggleListBtn').addEventListener('click', () => {
      const el = document.getElementById('proxyList');
      const open = el.style.display === 'block';
      el.style.display = open ? 'none' : 'block';
      if (latestState) renderProxyStats(latestState);
    });

    function formatImportSummary(res) {
      const c = res.counts || {};
      const parts = [];
      if (c.http) parts.push(c.http + ' HTTP');
      if (c.https) parts.push(c.https + ' HTTPS');
      if (c.socks4) parts.push(c.socks4 + ' SOCKS4');
      if (c.socks5) parts.push(c.socks5 + ' SOCKS5');
      if (c.auto) parts.push(c.auto + ' auto-detect');
      const detail = parts.length ? ' [' + parts.join(', ') + ']' : '';
      const skipTxt = res.skipped ? ' (' + res.skipped + ' invalid skipped)' : '';
      return 'Loaded ' + res.total + ' proxy(ies)' + detail + skipTxt + '. Click "Test All Proxies" to detect alive/dead!';
    }

    async function submitProxyImport(mode, rawOverride) {
      const raw = (rawOverride !== undefined ? rawOverride : document.getElementById('proxyTextarea').value).trim();
      if (!raw) { showToast('Paste proxies or pick a .txt / .csv file first.', true); return; }
      const defaultScheme = document.getElementById('defaultScheme').value;
      try {
        const res = await api('/api/proxies/import', { raw, defaultScheme, mode });
        if (rawOverride === undefined) document.getElementById('proxyTextarea').value = '';
        activeListFilter = 'all';
        showAskPrompt = false;
        showToast(formatImportSummary(res));
        await load();
      } catch (e) { showToast(e.message, true); }
    }

    document.getElementById('importFileBtn').addEventListener('click', () => {
      document.getElementById('proxyFileInput').click();
    });

    document.getElementById('proxyFileInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const existingCount = (latestState && latestState.proxiesCount) || 0;
        const mode = existingCount > 0 ? 'append' : 'replace';
        await submitProxyImport(mode, text);
      } catch (err) {
        showToast('Could not read file: ' + (err.message || err), true);
      } finally {
        e.target.value = '';
      }
    });

    const proxyTextarea = document.getElementById('proxyTextarea');
    proxyTextarea.addEventListener('dragover', (e) => { e.preventDefault(); proxyTextarea.style.borderColor = '#22d3ee'; });
    proxyTextarea.addEventListener('dragleave', () => { proxyTextarea.style.borderColor = ''; });
    proxyTextarea.addEventListener('drop', async (e) => {
      e.preventDefault();
      proxyTextarea.style.borderColor = '';
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      const text = await file.text();
      proxyTextarea.value = text;
      showToast('Loaded "' + file.name + '" into box — click Import & Replace or Append.');
    });

    document.getElementById('importReplaceBtn').addEventListener('click', () => submitProxyImport('replace'));
    document.getElementById('importAppendBtn').addEventListener('click', () => submitProxyImport('append'));

    document.getElementById('proxyFilterMode').addEventListener('change', async (e) => {
      try {
        await api('/api/config', { proxyFilterMode: e.target.value });
        showToast('Active proxy mode set to ' + modeLabelClient(e.target.value) + '. Click "Rotate / Apply Now" to update assigned profiles.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('rotateOnLaunchToggle').addEventListener('change', async (e) => {
      try {
        await api('/api/config', { rotateOnLaunch: Boolean(e.target.checked) });
        showToast(e.target.checked
          ? 'Auto-rotate on Watch Video launch enabled (uses ' + modeLabelClient(document.getElementById('proxyFilterMode').value) + ').'
          : 'Auto-rotate on launch turned off — profiles will keep their assigned IP.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('rotateNowBtn').addEventListener('click', async () => {
      try {
        const mode = document.getElementById('proxyFilterMode').value;
        const stickySignedIn = Boolean(document.getElementById('stickySignedInToggle').checked);
        const res = await api('/api/proxies/apply-mode', { mode, stickySignedIn });
        showToast('Applied ' + modeLabelClient(mode) + ' — assigned ' + res.assigned + ' profile(s) from ' + res.poolSize + ' eligible proxy(ies)' + (res.stickyKept ? ' (' + res.stickyKept + ' signed-in kept sticky)' : '') + '.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('proxyTypeGrid').addEventListener('click', (e) => {
      const chip = e.target.closest('button[data-filter]');
      if (!chip) return;
      activeListFilter = chip.dataset.filter;
      const listEl = document.getElementById('proxyList');
      listEl.style.display = 'block';
      if (latestState) renderProxyStats(latestState);
    });

    document.getElementById('chooseModePrompt').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'dismiss-prompt') {
        showAskPrompt = false;
        if (latestState) renderAskPrompt(latestState);
        return;
      }
      if (action === 'clean-from-prompt') {
        document.getElementById('cleanAssignBtn').click();
        return;
      }
      if (action === 'apply-mode') {
        const mode = btn.dataset.mode;
        const stickySignedIn = Boolean(document.getElementById('stickySignedInToggle').checked);
        try {
          const res = await api('/api/proxies/apply-mode', { mode, stickySignedIn, overrideSticky: false });
          document.getElementById('proxyFilterMode').value = mode;
          showAskPrompt = false;
          showToast('Switched to ' + modeLabelClient(mode) + ' — assigned ' + res.assigned + ' profile(s) across ' + res.poolSize + ' alive proxy(ies)!');
          await load();
        } catch (err) { showToast(err.message, true); }
      }
    });

    document.getElementById('clearProxiesBtn').addEventListener('click', async () => {
      try {
        await api('/api/proxies/clear', {});
        showAskPrompt = false;
        activeListFilter = 'all';
        showToast('Cleared all proxies. Profiles will use Direct connection until you import new ones.');
        await load();
      } catch (e) { showToast(e.message, true); }
    });

    document.getElementById('stopCheckBtn').addEventListener('click', () => {
      cancelCheck = true;
      document.getElementById('progressText').textContent = 'Stopping after current batch...';
    });

    document.getElementById('checkAllIpsBtn').addEventListener('click', async () => {
      if (isCheckingAll) return;
      await load();
      const total = (latestState && latestState.proxiesCount) || 0;
      if (total === 0) {
        showToast('No proxies to test. Import a file or paste your proxy list first.', true);
        return;
      }

      isCheckingAll = true;
      cancelCheck = false;
      const btn = document.getElementById('checkAllIpsBtn');
      const wrap = document.getElementById('progressWrap');
      const fill = document.getElementById('progressFill');
      const text = document.getElementById('progressText');
      const checkYouTube = Boolean(document.getElementById('ytCheckToggle').checked);

      btn.disabled = true;
      btn.textContent = 'Testing...';
      wrap.style.display = 'block';

      const batchSize = 5;
      let done = 0;
      try {
        for (let i = 0; i < total; i += batchSize) {
          if (cancelCheck) break;
          const indices = [];
          for (let j = i; j < Math.min(total, i + batchSize); j++) indices.push(j);
          text.textContent = 'Testing & detecting proxies ' + (i + 1) + '–' + Math.min(total, i + batchSize) + ' of ' + total + (checkYouTube ? ' (Protocol + IP + YouTube)...' : ' (Protocol + IP)...');
          fill.style.width = Math.round((done / total) * 100) + '%';
          await api('/api/proxies/check-batch', { indices, checkYouTube });
          done += indices.length;
          fill.style.width = Math.round((done / total) * 100) + '%';
          await load();
        }
        const st = latestState && latestState.proxyStats ? latestState.proxyStats : { alive: 0, dead: 0, ytOk: 0 };
        showAskPrompt = true;
        if (latestState) renderAskPrompt(latestState);
        showToast(
          (cancelCheck ? 'Stopped. ' : 'Done testing ' + total + ' proxies! ') +
          st.alive + ' alive' + (checkYouTube ? ' (' + st.ytOk + ' YouTube OK)' : '') + ', ' + st.dead + ' dead. Choose which type to use below!'
        );
      } catch (e) {
        showToast(e.message, true);
      } finally {
        isCheckingAll = false;
        btn.disabled = false;
        btn.textContent = 'Test All Proxies';
        setTimeout(() => { if (!isCheckingAll) wrap.style.display = 'none'; }, 1200);
      }
    });

    document.getElementById('cleanAssignBtn').addEventListener('click', async () => {
      try {
        const keepOnlyYouTubeOk = Boolean(document.getElementById('onlyYtOkToggle').checked);
        const stickySignedIn = Boolean(document.getElementById('stickySignedInToggle').checked);
        const filterMode = document.getElementById('proxyFilterMode').value;
        const res = await api('/api/proxies/clean-assign', { keepOnlyYouTubeOk, stickySignedIn, filterMode });
        showAskPrompt = false;
        showToast('Removed ' + res.removed + ' dead proxy(ies). Kept ' + res.kept + ' alive proxy(ies) and assigned ' + modeLabelClient(filterMode) + ' to your profiles!');
        await load();
      } catch (e) { showToast(e.message, true); }
    });

    document.getElementById('basicStoreToggle').addEventListener('change', async (e) => {
      try {
        await api('/api/config', { portableBasicStore: Boolean(e.target.checked) });
        showToast(e.target.checked
          ? 'Enabled Linux Portable Login Mode for future profile launches.'
          : 'Switched back to standard system keyring login storage.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('proxyList').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action="remove-proxy"]');
      if (!btn) return;
      const pxIndex = Number(btn.dataset.pxIndex);
      try {
        await api('/api/proxies/remove-one', { pxIndex });
        showToast('Removed proxy #' + (pxIndex + 1) + '.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('grid').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const index = Number(btn.dataset.index);
      try {
        if (action === 'launch') {
          const mode = btn.dataset.mode;
          const url = document.getElementById('urlInput').value.trim();
          const res = await api('/api/launch', { index, mode, videoUrl: url });
          if (!res.proxied) {
            showToast('Opened Profile ' + index + ' DIRECT (no proxy assigned in ./proxies.json — add proxies in Sidebar → Proxies).', true);
          } else {
            const locStr = res.location && res.location.ok ? (' [' + formatLocation(res.location) + ']') : '';
            const modeLabel = mode === 'test_ip' ? 'IP & WebRTC Leak Test' : mode === 'signin' ? 'Sign In' : 'Watch';
            showToast('Opened Profile ' + index + ' (' + modeLabel + ') via ' + (res.proxyLabel || 'proxy') + locStr + ' — WebRTC/DNS/QUIC locked!');
          }
          await load();
        } else if (action === 'set-status') {
          await api('/api/profile-status', { index, status: btn.dataset.status });
          await load();
        } else if (action === 'toggle-status') {
          const next = btn.dataset.status === 'signed_in' ? 'not_signed_in' : 'signed_in';
          await api('/api/profile-status', { index, status: next });
          await load();
        } else if (action === 'check-ip') {
          btn.disabled = true;
          btn.textContent = '...';
          const checkYouTube = Boolean(document.getElementById('ytCheckToggle').checked);
          const res = await api('/api/proxies/check-profile', { index, checkYouTube });
          const ytPart = res.youtube ? ' · ' + (res.youtube.status === 'ok' ? 'YouTube OK' : res.youtube.reason) : '';
          showToast(res.ok
            ? 'Profile ' + index + ': ' + formatLocation(res) + ytPart
            : 'Profile ' + index + ' check failed: ' + res.error, !res.ok);
          await load();
        } else if (action === 'stop-profile') {
          btn.disabled = true;
          btn.textContent = 'Stopping...';
          const res = await api('/api/profile/stop', { index });
          showToast('Stopped browser window for Profile ' + index + '.');
          await load();
        } else if (action === 'pause-profile') {
          await api('/api/profile/media-control', { index, action: 'pause' });
          showToast('Sent pause video command to Profile ' + index + '.');
        } else if (action === 'play-profile') {
          await api('/api/profile/media-control', { index, action: 'play' });
          showToast('Sent play/resume video command to Profile ' + index + '.');
        } else if (action === 'swap-proxy') {
          const res = await api('/api/profile-proxy-swap', { index });
          showToast('Swapped Profile ' + index + ' to ' + res.label + (res.note ? ' — ' + res.note : ''));
          await load();
        } else if (action === 'clear-cache') {
          const res = await api('/api/clear-cache', { index });
          const liveTxt = res.wasLive ? ' (live while playing)' : '';
          showToast('Cleared ' + fmtMb(res.freedBytes) + ' of temporary cache on Profile ' + index + liveTxt + ' — all logins 100% safe!');
          await load();
        } else if (action === 'split-accounts') {
          btn.disabled = true;
          btn.textContent = 'Splitting...';
          const res = await api('/api/split-profile-accounts', { index });
          showToast('Split Profile ' + index + ' into ' + res.totalAccounts + ' separate dashboard profiles!');
          await load();
        } else if (action === 'edit-meta') {
          if (editingProfiles.has(index)) editingProfiles.delete(index);
          else editingProfiles.add(index);
          if (latestState) renderGrid(latestState);
        } else if (action === 'cancel-edit') {
          editingProfiles.delete(index);
          if (latestState) renderGrid(latestState);
        } else if (action === 'save-meta') {
          const box = btn.closest('[data-edit-box]');
          const customName = box.querySelector('[data-field="customName"]').value;
          const group = box.querySelector('[data-field="group"]').value;
          const groupColor = box.querySelector('[data-field="groupColor"]').value;
          const presetUrl = box.querySelector('[data-field="presetUrl"]').value;
          const note = box.querySelector('[data-field="note"]').value;
          await api('/api/profile-meta', { index, customName, group, groupColor, presetUrl, note });
          editingProfiles.delete(index);
          showToast('Saved details for Profile ' + index + '.');
          await load();
        }
      } catch (err) {
        showToast(err.message, true);
        await load();
      }
    });

    document.getElementById('grid').addEventListener('change', async (e) => {
      const pickChk = e.target.closest('input[data-action="select-profile"]');
      if (pickChk) {
        const index = Number(pickChk.dataset.index);
        if (pickChk.checked) selectedProfiles.add(index);
        else selectedProfiles.delete(index);
        const card = pickChk.closest('.card');
        if (card) card.classList.toggle('selected', pickChk.checked);
        updateSelectionUi();
        return;
      }
      const proxySel = e.target.closest('select[data-action="assign-proxy"]');
      if (proxySel) {
        const index = Number(proxySel.dataset.index);
        const choice = proxySel.value;
        try {
          await api('/api/profile-proxy', { index, choice });
          showToast('Updated Profile ' + index + ' proxy assignment.');
          await load();
        } catch (err) { showToast(err.message, true); }
        return;
      }
      const viewSel = e.target.closest('select[data-action="assign-view"]');
      if (viewSel) {
        const index = Number(viewSel.dataset.index);
        const viewMode = viewSel.value;
        try {
          await api('/api/profile-view', { index, viewMode });
          showToast('Updated Profile ' + index + ' view mode. Applies next time the profile opens.');
          await load();
        } catch (err) { showToast(err.message, true); }
      }
    });

    // Saved Links & Snippets Section

    document.getElementById('savedLinksSelect').addEventListener('change', (e) => {
      if (!e.target.value) return;
      document.getElementById('urlInput').value = e.target.value;
      showToast('Loaded saved link preset into the launch box.');
    });

    document.getElementById('addLinkBtn').addEventListener('click', async () => {
      try {
        const label = document.getElementById('newLinkLabel').value.trim();
        const url = document.getElementById('newLinkUrl').value.trim() || document.getElementById('urlInput').value.trim();
        await api('/api/links/save', { label, url });
        document.getElementById('newLinkLabel').value = '';
        document.getElementById('newLinkUrl').value = '';
        showToast('Saved link preset.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('addSnippetBtn').addEventListener('click', async () => {
      try {
        const label = document.getElementById('newSnippetLabel').value.trim();
        const text = document.getElementById('newSnippetText').value.trim();
        await api('/api/snippets/save', { label, text });
        document.getElementById('newSnippetLabel').value = '';
        document.getElementById('newSnippetText').value = '';
        showToast('Saved draft snippet — click Copy anytime to paste manually.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('toolsDrawer').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      try {
        if (action === 'launch-link') {
          const url = btn.dataset.url || '';
          const c = Math.max(1, Math.min(500, Number(document.getElementById('toolsLaunchCountInput').value) || 0));
          const d = Math.max(0, Math.min(30, Number(document.getElementById('toolsStaggerInput').value)));
          document.getElementById('toolsLaunchUrlInput').value = url;
          document.getElementById('launchCountInput').value = c || '';
          triggerStaggeredLaunch(url, c, Number.isFinite(d) ? d : 3);
        } else if (action === 'use-link') {
          document.getElementById('urlInput').value = btn.dataset.url;
          document.getElementById('toolsLaunchUrlInput').value = btn.dataset.url;
          showToast('Loaded saved link into the launch box.');
        } else if (action === 'del-link') {
          await api('/api/links/delete', { id: btn.dataset.id });
          await load();
        } else if (action === 'del-snippet') {
          await api('/api/snippets/delete', { id: btn.dataset.id });
          await load();
        } else if (action === 'copy-snippet') {
          const id = btn.dataset.id;
          const found = latestState && (latestState.snippets || []).find(s => s.id === id);
          if (!found) return;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(found.text);
          } else {
            const ta = document.createElement('textarea');
            ta.value = found.text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          showToast('Copied "' + found.label + '" to clipboard.');
        }
      } catch (err) { showToast(err.message, true); }
    });

    // Window Tiling, Android Resize & Batch Delay Settings
    ['tileLayoutSelect', 'tileCustomWInput', 'tileCustomHInput', 'screenWInput', 'screenHInput'].forEach((elId) => {
      document.getElementById(elId).addEventListener('input', updateGridPreviewHint);
    });

    document.getElementById('setAllAndroidBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/profiles/bulk-view', { viewMode: 'android' });
        document.getElementById('defaultViewMode').value = 'android';
        document.getElementById('launchViewOverride').value = 'android';
        showToast('Switched default + all ' + res.updated + ' profiles to Android Phone Farm mode!');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('resetTileSizeBtn').addEventListener('click', async () => {
      document.getElementById('tileCustomWInput').value = 0;
      document.getElementById('tileCustomHInput').value = 0;
      document.getElementById('mobileScaleInput').value = 0;
      document.getElementById('tileLayoutSelect').value = 'auto';
      updateGridPreviewHint();
      try {
        await api('/api/config', { tileCustomW: 0, tileCustomH: 0, mobileScaleFactor: 0, tileLayout: 'auto' });
        showToast('Reset Android window size & scale to Auto-Fit.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('saveLayoutBtn').addEventListener('click', async () => {
      try {
        const stg = Math.max(0, Math.min(30, Number(document.getElementById('gridStaggerDelayInput').value)));
        await api('/api/config', {
          tileLayout: document.getElementById('tileLayoutSelect').value,
          tileCompactApp: Boolean(document.getElementById('tileCompactAppToggle').checked),
          tileCustomW: Number(document.getElementById('tileCustomWInput').value) || 0,
          tileCustomH: Number(document.getElementById('tileCustomHInput').value) || 0,
          mobileScaleFactor: Number(document.getElementById('mobileScaleInput').value) || 0,
          screenWidth: Number(document.getElementById('screenWInput').value) || 1920,
          screenHeight: Number(document.getElementById('screenHInput').value) || 1080,
          batchSize: Number(document.getElementById('batchSizeInput').value) || 5,
          batchDelaySec: Number(document.getElementById('batchDelayInput').value) || 0,
          staggerDelaySec: Number.isFinite(stg) ? stg : 3
        });
        updateGridPreviewHint();
        showToast('Saved Android grid, resize & open delay settings.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    // Auto-Close Timer
    document.getElementById('startTimerBtn').addEventListener('click', async () => {
      try {
        const minutes = Number(document.getElementById('timerMinutesInput').value) || 60;
        const res = await api('/api/timer/start', { minutes });
        updateTimerUi(res.endsAt);
        showToast('Auto-close timer started for ' + res.minutes + ' minute(s). Logins remain saved.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('cancelTimerBtn').addEventListener('click', async () => {
      try {
        await api('/api/timer/cancel', {});
        updateTimerUi(0);
        showToast('Auto-close timer cancelled.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    // Disk Sizes
    document.getElementById('checkDiskBtn').addEventListener('click', async () => {
      const btn = document.getElementById('checkDiskBtn');
      btn.disabled = true;
      btn.textContent = 'Scanning...';
      try {
        const res = await api('/api/disk-sizes', {});
        showToast('Total disk: ' + fmtBytesCompact(res.totalBytes) + ' (' + fmtBytesCompact(res.cacheBytes) + ' clearable cache across ' + res.profileCount + ' profiles).');
        await load();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Check Disk Sizes';
      }
    });

    // Search, Quick Filters & Group Actions
    document.getElementById('profileSearchInput').addEventListener('input', (e) => {
      profileSearchText = e.target.value;
      if (latestState) renderGrid(latestState);
    });

    document.querySelectorAll('button[data-pfilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        profileFilterStatus = btn.dataset.pfilter;
        document.querySelectorAll('button[data-pfilter]').forEach(b => b.classList.toggle('active', b === btn));
        if (latestState) renderGrid(latestState);
      });
    });

    document.getElementById('groupFilterSelect').addEventListener('change', (e) => {
      profileFilterGroup = e.target.value;
      if (latestState) {
        renderGroupControls(latestState);
        renderGrid(latestState);
      }
    });

    function getFilteredProfilesForSelection() {
      if (!latestState) return [];
      const q = profileSearchText.trim().toLowerCase();
      return latestState.profiles.filter((p) => {
        if (profileFilterStatus === 'signed_in' && p.status !== 'signed_in') return false;
        if (profileFilterStatus === 'multi_account' && !(p.accountCount > 1)) return false;
        if (profileFilterStatus === 'open' && !p.isOpen) return false;
        if (profileFilterStatus === 'dead_proxy' && !p.isDeadProxy) return false;
        if (profileFilterStatus === 'mobile' && p.effectiveViewMode === 'desktop') return false;
        if (profileFilterGroup && p.group !== profileFilterGroup) return false;
        if (q) {
          const hay = [
            p.name, p.customName, p.displayName, p.email, (p.accounts || []).join(' '), p.group, p.note,
            p.proxy ? (p.proxy.scheme + ' ' + p.proxy.host + ':' + p.proxy.port) : 'direct',
            p.location ? (p.location.country || '') + ' ' + (p.location.countryCode || '') + ' ' + (p.location.city || '') + ' ' + (p.location.ip || '') : '',
            p.effectiveViewMode
          ].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }

    document.getElementById('selectFirstNBtn').addEventListener('click', () => {
      const list = getFilteredProfilesForSelection().filter(p => !p.isOpen);
      const countRaw = document.getElementById('launchCountInput').value.trim();
      const n = countRaw ? Math.max(1, Math.min(500, Number(countRaw) || 20)) : Math.min(20, list.length);
      selectedProfiles.clear();
      list.slice(0, n).forEach(p => selectedProfiles.add(p.index));
      updateSelectionUi();
      if (latestState) renderGrid(latestState);
      showToast('Selected the first ' + selectedProfiles.size + ' closed visible profile(s).');
    });

    document.getElementById('selectVisibleBtn').addEventListener('click', () => {
      const list = getFilteredProfilesForSelection().filter(p => !p.isOpen);
      list.forEach(p => selectedProfiles.add(p.index));
      updateSelectionUi();
      if (latestState) renderGrid(latestState);
      showToast('Selected ' + selectedProfiles.size + ' closed profile(s).');
    });

    document.getElementById('clearSelectedBtn').addEventListener('click', () => {
      selectedProfiles.clear();
      updateSelectionUi();
      if (latestState) renderGrid(latestState);
    });

    document.getElementById('launchSelectedBtn').addEventListener('click', async () => {
      if (selectedProfiles.size === 0) return;
      try {
        const cfg = getLaunchLinksPayload();
        if (cfg.singleUrl) await api('/api/config', { videoUrl: cfg.singleUrl });
        const payload = {
          profileIndices: Array.from(selectedProfiles),
          videoUrl: cfg.singleUrl,
          staggerDelaySec: cfg.staggerDelaySec,
          viewModeOverride: cfg.viewModeOverride,
          tileLayout: cfg.tileLayout
        };
        if (cfg.multiUrls.length > 0) payload.videoUrls = cfg.multiUrls;
        const res = await api('/api/launch-signed-in', payload);
        if (res.job) {
          renderLaunchQueueBanner(res.job);
          startLaunchQueuePolling();
        }
        showToast('Opening ' + (res.queued || res.launched) + ' selected profile(s) sequentially...');
        selectedProfiles.clear();
        updateSelectionUi();
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('launchGroupBtn').addEventListener('click', async () => {
      if (!profileFilterGroup) return;
      try {
        const cfg = getLaunchLinksPayload();
        const payload = {
          group: profileFilterGroup,
          videoUrl: cfg.singleUrl,
          staggerDelaySec: cfg.staggerDelaySec,
          viewModeOverride: cfg.viewModeOverride,
          tileLayout: cfg.tileLayout
        };
        if (cfg.multiUrls.length > 0) payload.videoUrls = cfg.multiUrls;
        if (cfg.limitCount > 0) payload.limitCount = cfg.limitCount;
        const res = await api('/api/launch-signed-in', payload);
        if (res.job) {
          renderLaunchQueueBanner(res.job);
          startLaunchQueuePolling();
        }
        showToast('Opening ' + (res.queued || res.launched) + ' profile(s) in group "' + profileFilterGroup + '" sequentially...');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('closeGroupBtn').addEventListener('click', async () => {
      if (!profileFilterGroup) return;
      try {
        const res = await api('/api/close-group', { group: profileFilterGroup });
        showToast('Closed ' + res.closed + ' open window(s) in group "' + profileFilterGroup + '".');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    // Active Proxy Health Check & Dead Banner
    async function runCheckActiveProxies() {
      const btn = document.getElementById('checkActiveProxiesBtn');
      btn.disabled = true;
      btn.textContent = 'Checking...';
      try {
        const checkYouTube = Boolean(document.getElementById('ytCheckToggle').checked);
        const res = await api('/api/proxies/check-active', { checkYouTube });
        showToast('Checked ' + res.checked + ' active proxy(ies): ' + res.alive + ' alive, ' + res.dead + ' dead.', res.dead > 0);
        await load();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Check Active Proxies';
      }
    }

    document.getElementById('checkActiveProxiesBtn').addEventListener('click', runCheckActiveProxies);
    document.getElementById('recheckActiveBannerBtn').addEventListener('click', runCheckActiveProxies);
    document.getElementById('showDeadProfilesBtn').addEventListener('click', () => {
      setActiveSection('profiles');
      profileFilterStatus = 'dead_proxy';
      document.querySelectorAll('button[data-pfilter]').forEach(b => b.classList.toggle('active', b.dataset.pfilter === 'dead_proxy'));
      if (latestState) renderGrid(latestState);
    });

    // Clean Proxy Exports
    document.querySelectorAll('button[data-export-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const scope = btn.dataset.exportScope;
        const type = btn.dataset.exportType;
        const a = document.createElement('a');
        a.href = '/api/proxies/export?scope=' + encodeURIComponent(scope) + '&type=' + encodeURIComponent(type);
        a.download = '';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        showToast('Downloading ' + scope.replace('_', ' ') + (type !== 'all' ? ' ' + type.toUpperCase() : '') + ' proxy list (.txt).');
      });
    });

    // === GITHUB CLOUD SYNC & FIRST-RUN WELCOME HERO (BACKEND-ONLY CREDENTIALS) ===
    let ghProgressTimer = null;
    let ghConfigured = false;

    function applyHeroBannerVisibility() {
      const hero = document.getElementById('cloudSyncHeroBanner');
      if (!hero) return;
      const hidden = localStorage.getItem('vp_hide_cloud_hero') === '1';
      hero.style.display = (hidden || activeSection === 'github') ? 'none' : 'block';
    }

    function setHeroBannerHidden(hidden) {
      localStorage.setItem('vp_hide_cloud_hero', hidden ? '1' : '0');
      applyHeroBannerVisibility();
    }

    function formatSyncBytes(bytes) {
      const b = Number(bytes) || 0;
      if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + ' MB';
      if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
      return b + ' B';
    }

    function renderGithubProgress(job) {
      const heroWrap = document.getElementById('heroProgressWrap');
      const panelWrap = document.getElementById('panelProgressWrap');
      const show = Boolean(job && (job.active || job.done || job.error) && job.action !== 'idle');

      if (heroWrap) heroWrap.style.display = show ? 'block' : 'none';
      if (panelWrap) panelWrap.style.display = show ? 'block' : 'none';
      if (!show) return;

      const pct = Math.max(0, Math.min(100, Number(job.percent) || 0));
      const stageText = job.error
        ? ('Error: ' + (job.stage || 'Sync Failed'))
        : (job.stage || (job.action === 'pull' ? 'Pulling from GitHub...' : 'Pushing to GitHub...'));
      const detailText = job.error ? job.error : (job.detail || '');
      const barColor = job.error
        ? '#f43f5e'
        : job.done
          ? 'linear-gradient(90deg,#10b981,#22d3ee)'
          : 'linear-gradient(90deg,#2563eb,#06b6d4,#10b981)';

      [
        ['heroProgressStage', 'heroProgressPercent', 'heroProgressBar', 'heroProgressDetail'],
        ['panelProgressStage', 'panelProgressPercent', 'panelProgressBar', 'panelProgressDetail']
      ].forEach(([stId, pctId, barId, detId]) => {
        const stEl = document.getElementById(stId);
        const pctEl = document.getElementById(pctId);
        const barEl = document.getElementById(barId);
        const detEl = document.getElementById(detId);
        if (stEl) {
          stEl.textContent = stageText;
          stEl.style.color = job.error ? '#fda4af' : (job.done ? '#6ee7b7' : '#38bdf8');
        }
        if (pctEl) pctEl.textContent = pct + '%';
        if (barEl) {
          barEl.style.width = pct + '%';
          barEl.style.background = barColor;
        }
        if (detEl) detEl.textContent = detailText;
      });
    }

    function setGhButtonsBusy(busy) {
      ['heroPullBtn', 'heroPushBtn', 'panelPullBtn', 'panelPushBtn'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = busy;
      });
    }

    function stopGithubProgressPolling() {
      if (ghProgressTimer) {
        clearInterval(ghProgressTimer);
        ghProgressTimer = null;
      }
    }

    function startGithubProgressPolling() {
      stopGithubProgressPolling();
      const poll = async () => {
        try {
          const job = await api('/api/github/progress');
          renderGithubProgress(job);
          setGhButtonsBusy(Boolean(job.active));
          if (!job.active) {
            stopGithubProgressPolling();
            if (job.done) {
              showToast(job.detail || 'GitHub sync finished successfully!');
              await refreshGithubUi();
              await load();
            } else if (job.error) {
              showToast('GitHub sync error: ' + job.error, true);
            }
          }
        } catch {}
      };
      poll();
      ghProgressTimer = setInterval(poll, 700);
    }

    async function refreshGithubUi() {
      try {
        const st = await api('/api/github/status');
        ghConfigured = Boolean(st.configured);

        const connBadge = document.getElementById('ghConnStatusBadge');
        const heroBadge = document.getElementById('heroSyncStatusBadge');
        const sideBadge = document.getElementById('sideGithubBadge');
        const setupNote = document.getElementById('ghBackendSetupNote');

        if (st.configured) {
          if (connBadge) {
            connBadge.textContent = '✓ Ready (Backend Configured)';
            connBadge.style.color = '#6ee7b7';
            connBadge.style.borderColor = 'rgba(16,185,129,.45)';
          }
          if (heroBadge) {
            heroBadge.textContent = 'Connected';
            heroBadge.style.color = '#6ee7b7';
            heroBadge.style.borderColor = 'rgba(16,185,129,.45)';
          }
          if (sideBadge) { sideBadge.textContent = 'Ready'; sideBadge.style.color = '#6ee7b7'; }
          if (setupNote) setupNote.style.display = 'none';
        } else {
          if (connBadge) {
            connBadge.textContent = 'Backend Not Configured';
            connBadge.style.color = '#fcd34d';
            connBadge.style.borderColor = 'rgba(245,158,11,.45)';
          }
          if (heroBadge) {
            heroBadge.textContent = 'Backend Setup';
            heroBadge.style.color = '#fcd34d';
            heroBadge.style.borderColor = 'rgba(245,158,11,.45)';
          }
          if (sideBadge) { sideBadge.textContent = 'Sync'; sideBadge.style.color = '#93c5fd'; }
          if (setupNote) setupNote.style.display = 'block';
        }

        const localEl = document.getElementById('panelLocalCount');
        const repoTextEl = document.getElementById('panelRepoText');
        const lastSyncEl = document.getElementById('panelLastSyncText');
        if (localEl) localEl.textContent = st.localProfilesCount || 0;
        if (repoTextEl) repoTextEl.textContent = st.configured ? (st.repo || 'Configured') : 'Not configured';
        if (lastSyncEl) {
          if (st.lastSync && st.lastSync.timestamp) {
            const when = new Date(st.lastSync.timestamp).toLocaleString();
            const verb = st.lastSync.type === 'pull' ? 'Pulled' : 'Pushed';
            lastSyncEl.textContent = verb + ' ' + (st.lastSync.profileCount || 0) + ' profiles (' + formatSyncBytes(st.lastSync.sizeBytes) + ') at ' + when;
            lastSyncEl.style.color = '#6ee7b7';
          } else {
            lastSyncEl.textContent = 'Never synced';
            lastSyncEl.style.color = '#f8fafc';
          }
        }

        const job = await api('/api/github/progress');
        renderGithubProgress(job);
        if (job && job.active) {
          setGhButtonsBusy(true);
          startGithubProgressPolling();
        }
      } catch {}
    }

    async function handleTestGithubConn() {
      const badge = document.getElementById('ghConnStatusBadge');
      if (badge) { badge.textContent = 'Testing...'; badge.style.color = '#67e8f9'; }
      try {
        const res = await api('/api/github/test', {});
        const vis = res.isPrivate ? 'Private' : 'Public';
        const msg = 'Connected to ' + res.fullName + ' (' + vis + ', branch: ' + res.defaultBranch + ').';
        if (badge) { badge.textContent = '✓ Connected'; badge.style.color = '#6ee7b7'; }
        showToast(msg);
      } catch (err) {
        if (badge) { badge.textContent = '✕ Connection Failed'; badge.style.color = '#fda4af'; }
        showToast('GitHub test failed: ' + err.message, true);
      }
    }

    async function handleStartGithubSync(action) {
      if (!ghConfigured) {
        setActiveSection('github');
        showToast('Configure GITHUB_TOKEN and GITHUB_REPO in your folder .env file first.', true);
        return;
      }
      try {
        setGhButtonsBusy(true);
        await api(action === 'pull' ? '/api/github/pull' : '/api/github/push', {});
        showToast(action === 'pull' ? 'Downloading profiles from GitHub...' : 'Uploading profiles to GitHub...');
        startGithubProgressPolling();
      } catch (err) {
        setGhButtonsBusy(false);
        showToast(err.message, true);
      }
    }

    document.getElementById('topCloudSyncBtn').addEventListener('click', () => {
      setActiveSection('github');
      refreshGithubUi();
    });
    document.getElementById('dismissHeroBannerBtn').addEventListener('click', () => setHeroBannerHidden(true));
    document.getElementById('heroGoDashBtn').addEventListener('click', () => {
      setHeroBannerHidden(true);
      setActiveSection('profiles');
    });
    document.getElementById('heroPushBtn').addEventListener('click', () => handleStartGithubSync('push'));
    document.getElementById('heroPullBtn').addEventListener('click', () => handleStartGithubSync('pull'));

    document.getElementById('testGhConnBtn').addEventListener('click', handleTestGithubConn);
    document.getElementById('panelPushBtn').addEventListener('click', () => handleStartGithubSync('push'));
    document.getElementById('panelPullBtn').addEventListener('click', () => handleStartGithubSync('pull'));

    applyHeroBannerVisibility();
    refreshGithubUi();
    load();
    setInterval(() => { if (!isCheckingAll) load(); }, 2500);
    timerInterval = setInterval(() => {
      if (latestState && latestState.autoCloseEndsAt) updateTimerUi(latestState.autoCloseEndsAt);
    }, 1000);
  </script>
</body>
</html>\`;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; if (raw.length > 5e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function handleCliOpenProfile(profileIdx) {
  const state = loadState();
  const res = await launchChromeProfile(profileIdx, state.videoUrl ? 'watch' : 'signin', state.videoUrl);
  if (!res.ok) console.error(res.error);
}

const openArg = process.argv.find(a => a.startsWith('--open-profile='));
if (openArg) {
  const idx = parseInt(openArg.split('=')[1], 10) || 1;
  handleCliOpenProfile(idx);
} else {
  const server = http.createServer(async (req, res) => {
    const reqUrl = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && reqUrl === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderDashboardHtml());
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/profiles') {
      sendJson(res, 200, buildProfilesPayload());
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/github/status') {
      const cfg = getGithubBackendConfig();
      const st = loadState();
      sendJson(res, 200, {
        configured: cfg.configured,
        repo: cfg.repo || '',
        branch: cfg.branch || 'main',
        source: cfg.source,
        lastSync: st.githubLastSync || null,
        localProfilesCount: st.profileCount || 0
      });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/github/test') {
      const cfg = getGithubBackendConfig();
      if (!cfg.configured) {
        sendJson(res, 400, { ok: false, error: 'Set GITHUB_TOKEN and GITHUB_REPO in your folder .env file (backend only).' });
        return;
      }
      try {
        const repoInfo = await testGithubRepo(cfg.token, cfg.repo);
        sendJson(res, 200, repoInfo);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message || 'GitHub connection test failed' });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/github/progress') {
      sendJson(res, 200, githubSyncJob);
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/github/push') {
      const cfg = getGithubBackendConfig();
      if (!cfg.configured) {
        sendJson(res, 400, { error: 'GitHub backend credentials not configured. Add GITHUB_TOKEN and GITHUB_REPO to ./.env.' });
        return;
      }

      if (githubSyncJob.active) {
        sendJson(res, 409, { error: 'A sync task is already running (' + githubSyncJob.action + ').' });
        return;
      }

      updateGithubProgress('push', 0, 'Starting push', 'Connecting to GitHub repository...');
      executeGithubPush(cfg.token, cfg.repo, cfg.branch)
        .catch(err => {
          updateGithubProgress('push', 0, 'Failed', err.message, err, false);
        });

      sendJson(res, 200, { ok: true, message: 'Push started' });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/github/pull') {
      const cfg = getGithubBackendConfig();
      if (!cfg.configured) {
        sendJson(res, 400, { error: 'GitHub backend credentials not configured. Add GITHUB_TOKEN and GITHUB_REPO to ./.env.' });
        return;
      }

      if (githubSyncJob.active) {
        sendJson(res, 409, { error: 'A sync task is already running (' + githubSyncJob.action + ').' });
        return;
      }

      updateGithubProgress('pull', 0, 'Starting pull', 'Connecting to GitHub repository...');
      executeGithubPull(cfg.token, cfg.repo, cfg.branch)
        .catch(err => {
          updateGithubProgress('pull', 0, 'Failed', err.message, err, false);
        });

      sendJson(res, 200, { ok: true, message: 'Pull started' });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/config') {
      const body = await readJsonBody(req);
      const state = loadState();
      if (body.profileCount !== undefined) {
        state.profileCount = Math.max(1, Math.min(500, Number(body.profileCount) || 10));
        writePerProfileLauncherFiles(state.profileCount);
      }
      if (typeof body.videoUrl === 'string') {
        state.videoUrl = body.videoUrl.trim();
      }
      if (['desktop', 'android', 'iphone'].includes(body.defaultViewMode)) {
        state.defaultViewMode = body.defaultViewMode;
      }
      if (typeof body.launchViewOverride === 'string' && ['', 'desktop', 'android', 'iphone'].includes(body.launchViewOverride)) {
        state.launchViewOverride = body.launchViewOverride;
      }
      if (VALID_FILTER_MODES.includes(body.proxyFilterMode)) {
        state.proxyFilterMode = body.proxyFilterMode;
      }
      if (typeof body.rotateOnLaunch === 'boolean') {
        state.rotateOnLaunch = body.rotateOnLaunch;
      }
      if (typeof body.portableBasicStore === 'boolean') {
        state.portableBasicStore = body.portableBasicStore;
      }
      if (VALID_TILE_LAYOUTS.includes(body.tileLayout)) {
        state.tileLayout = body.tileLayout;
      }
      if (typeof body.tileCompactApp === 'boolean') {
        state.tileCompactApp = body.tileCompactApp;
      }
      if (body.tileCustomW !== undefined) {
        const cw = Number(body.tileCustomW) || 0;
        state.tileCustomW = cw > 0 ? Math.max(60, Math.min(1200, Math.round(cw))) : 0;
      }
      if (body.tileCustomH !== undefined) {
        const ch = Number(body.tileCustomH) || 0;
        state.tileCustomH = ch > 0 ? Math.max(80, Math.min(1400, Math.round(ch))) : 0;
      }
      if (body.mobileScaleFactor !== undefined) {
        const sc = Number(body.mobileScaleFactor) || 0;
        state.mobileScaleFactor = sc > 0 ? Math.max(0.2, Math.min(1.5, sc)) : 0;
      }
      if (typeof body.autoCleanCacheOnExit === 'boolean') {
        state.autoCleanCacheOnExit = body.autoCleanCacheOnExit;
      }
      if (VALID_SEARCH_ENGINES.includes(body.searchEngine)) {
        state.searchEngine = body.searchEngine;
      }
      if (body.screenWidth !== undefined) {
        state.screenWidth = Math.max(800, Math.min(7680, Number(body.screenWidth) || 1920));
      }
      if (body.screenHeight !== undefined) {
        state.screenHeight = Math.max(600, Math.min(4320, Number(body.screenHeight) || 1080));
      }
      if (body.batchSize !== undefined) {
        state.batchSize = Math.max(1, Math.min(25, Number(body.batchSize) || 5));
      }
      if (body.batchDelaySec !== undefined) {
        state.batchDelaySec = Math.max(0, Math.min(30, Number(body.batchDelaySec) || 0));
      }
      if (body.staggerDelaySec !== undefined) {
        state.staggerDelaySec = Math.max(0, Math.min(30, Number(body.staggerDelaySec) || 0));
      }
      saveState(state);
      sendJson(res, 200, buildProfilesPayload());
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/profiles/bulk-view') {
      const body = await readJsonBody(req);
      const vm = ['desktop', 'android', 'iphone'].includes(body.viewMode) ? body.viewMode : 'android';
      const state = loadState();
      state.defaultViewMode = vm;
      state.launchViewOverride = vm;
      for (let i = 1; i <= state.profileCount; i++) {
        const key = String(i);
        state.profiles[key] = { ...(state.profiles[key] || {}), viewModeChoice: 'default' };
      }
      saveState(state);
      sendJson(res, 200, { ok: true, viewMode: vm, updated: state.profileCount });
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/proxies/export') {
      const urlObj = new URL(req.url || '/api/proxies/export', 'http://127.0.0.1');
      const scope = String(urlObj.searchParams.get('scope') || 'alive').toLowerCase();
      const typeFilter = String(urlObj.searchParams.get('type') || 'all').toLowerCase();
      const proxies = loadProxies();
      const filtered = proxies.filter((p) => {
        if (typeFilter !== 'all' && (p.autoDetect || String(p.scheme || '').toLowerCase() !== typeFilter)) return false;
        const loc = proxyCheckCache.get(proxyKey(p));
        if (scope === 'yt_ok') return Boolean(loc && loc.ok && loc.youtube && loc.youtube.status === 'ok');
        if (scope === 'alive') return Boolean(loc && loc.ok);
        return true;
      });
      const text = filtered.map(formatProxyExportLine).join('\\n') + (filtered.length ? '\\n' : '');
      const fname = 'proxies-' + scope + (typeFilter !== 'all' ? '-' + typeFilter : '') + '.txt';
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="' + fname + '"'
      });
      res.end(text);
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/proxies/check-active') {
      const body = await readJsonBody(req);
      const checkYouTube = body.checkYouTube !== false;
      const st = loadState();
      const proxies = loadProxies();
      const activeIndices = new Set();
      for (let i = 1; i <= st.profileCount; i++) {
        const isOpen = runningProcs.has(i);
        const signed = isProfileSignedIn(i, st);
        if (!isOpen && !signed) continue;
        const r = resolveProxyForProfile(i, st.profiles[String(i)] || {}, proxies, st);
        if (r.resolvedIndex >= 0) activeIndices.add(r.resolvedIndex);
      }
      const indices = Array.from(activeIndices);
      let alive = 0;
      let dead = 0;
      let changed = false;
      for (let i = 0; i < indices.length; i += 5) {
        const batch = indices.slice(i, i + 5);
        await Promise.all(batch.map(async (pIdx) => {
          const resCheck = await checkProxyFull(proxies[pIdx], checkYouTube);
          if (resCheck.ok) {
            alive++;
            if (proxies[pIdx].autoDetect && resCheck.detectedScheme) {
              proxies[pIdx] = { ...proxies[pIdx], scheme: resCheck.detectedScheme, autoDetect: false };
              changed = true;
            }
          } else dead++;
        }));
      }
      if (changed) saveProxies(proxies);
      sendJson(res, 200, { ok: true, checked: indices.length, alive, dead });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/proxies/import') {
      const body = await readJsonBody(req);
      const result = parseProxiesText(body.raw || '', body.defaultScheme || 'auto');
      const parsed = result.proxies;
      if (parsed.length === 0) {
        sendJson(res, 400, { error: 'No valid proxies found. Use http://, https://, socks4://, socks5://, host:port:user:pass, user:pass@host:port, CSV, or bare host:port.' });
        return;
      }
      const mode = body.mode === 'append' ? 'append' : 'replace';
      let nextList = parsed;
      if (mode === 'append') {
        const existing = loadProxies();
        const keyOf = (p) => p.autoDetect ? ('auto://' + (p.username || '') + '@' + p.host + ':' + p.port) : proxyKey(p);
        const seen = new Set(existing.map(keyOf));
        nextList = [...existing];
        for (const p of parsed) {
          const k = keyOf(p);
          if (!seen.has(k)) {
            seen.add(k);
            nextList.push(p);
          }
        }
      }
      saveProxies(nextList);
      if (mode === 'replace') {
        proxyCheckCache.clear();
        const st = loadState();
        for (const k of Object.keys(st.profiles)) {
          if (st.profiles[k] && st.profiles[k].proxyChoice && st.profiles[k].proxyChoice.startsWith('idx:')) {
            st.profiles[k].proxyChoice = 'auto';
          }
        }
        saveState(st);
      }
      sendJson(res, 200, { ok: true, added: parsed.length, total: nextList.length, skipped: result.skipped, counts: result.counts });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/proxies/remove-one') {
      const body = await readJsonBody(req);
      const pxIndex = Number(body.pxIndex);
      const proxies = loadProxies();
      if (!Number.isInteger(pxIndex) || pxIndex < 0 || pxIndex >= proxies.length) {
        sendJson(res, 400, { error: 'Invalid proxy index.' });
        return;
      }
      const next = proxies.filter((_p, i) => i !== pxIndex);
      saveProxies(next);
      const st = loadState();
      for (const k of Object.keys(st.profiles)) {
        const ch = st.profiles[k] && st.profiles[k].proxyChoice;
        if (ch && ch.startsWith('idx:')) {
          const cur = Number(ch.slice(4));
          if (cur === pxIndex) st.profiles[k].proxyChoice = 'auto';
          else if (cur > pxIndex) st.profiles[k].proxyChoice = 'idx:' + (cur - 1);
        }
      }
      saveState(st);
      sendJson(res, 200, { ok: true, total: next.length });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/proxies/clear') {
      saveProxies([]);
      proxyCheckCache.clear();
      const st = loadState();
      for (const k of Object.keys(st.profiles)) {
        if (st.profiles[k]) st.profiles[k].proxyChoice = 'auto';
      }
      saveState(st);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/profile-proxy') {
      const body = await readJsonBody(req);
      const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
      const choice = String(body.choice || 'auto');
      if (choice !== 'auto' && choice !== 'direct' && !/^idx:\\d+$/.test(choice)) {
        sendJson(res, 400, { error: 'Invalid proxy assignment.' });
        return;
      }
      const st = loadState();
      const key = String(idx);
      st.profiles[key] = { ...(st.profiles[key] || {}), proxyChoice: choice };
      saveState(st);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/profile-proxy-swap') {
      const body = await readJsonBody(req);
      const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
      const st = loadState();
      const proxies = loadProxies();
      if (proxies.length === 0) {
        sendJson(res, 400, { error: 'No proxies loaded to swap to.' });
        return;
      }

      const current = resolveProxyForProfile(idx, st.profiles[String(idx)] || {}, proxies, st);
      const usedByOthers = new Set();
      for (let i = 1; i <= st.profileCount; i++) {
        if (i === idx) continue;
        const r = resolveProxyForProfile(i, st.profiles[String(i)] || {}, proxies, st);
        if (r.resolvedIndex >= 0) usedByOthers.add(r.resolvedIndex);
      }

      const mode = st.proxyFilterMode || 'all_rotate';
      const ranked = proxies
        .map((p, i) => ({ p, i, loc: proxyCheckCache.get(proxyKey(p)) || null }))
        .filter(item => item.i !== current.resolvedIndex)
        .filter(item => proxyMatchesFilterMode(item.p, mode))
        .filter(item => !item.loc || item.loc.ok)
        .sort((a, b) => {
          const aYt = a.loc && a.loc.youtube && a.loc.youtube.status === 'ok' ? 0 : (a.loc && a.loc.ok ? 1 : 2);
          const bYt = b.loc && b.loc.youtube && b.loc.youtube.status === 'ok' ? 0 : (b.loc && b.loc.ok ? 1 : 2);
          if (aYt !== bYt) return aYt - bYt;
          return ((a.loc && a.loc.latencyMs) || 99999) - ((b.loc && b.loc.latencyMs) || 99999);
        });

      const pick = ranked.find(item => !usedByOthers.has(item.i)) || ranked[0];
      if (!pick) {
        sendJson(res, 400, { error: 'No other alive proxy available for ' + filterModeLabel(mode) + '. Switch mode, import more proxies, or click Test All Proxies.' });
        return;
      }

      const key = String(idx);
      st.profiles[key] = { ...(st.profiles[key] || {}), proxyChoice: 'idx:' + pick.i };
      saveState(st);
      const label = '#' + (pick.i + 1) + ' ' + String(pick.p.scheme || 'http').toUpperCase() + ' ' + pick.p.host + ':' + pick.p.port + (pick.loc && pick.loc.countryCode ? ' [' + pick.loc.countryCode + ']' : '');
      const note = runningProcs.has(idx) ? 'close and reopen this profile to apply' : '';
      sendJson(res, 200, { ok: true, index: pick.i, label, note });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/proxies/check-profile') {
      const body = await readJsonBody(req);
      const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
      const checkYouTube = body.checkYouTube !== false;
      const st = loadState();
      const proxies = loadProxies();
      const assigned = resolveProxyForProfile(idx, st.profiles[String(idx)] || {}, proxies, st);
      const result = await checkProxyFull(assigned.proxy, checkYouTube);
      if (assigned.resolvedIndex >= 0 && assigned.proxy && assigned.proxy.autoDetect && result.ok && result.detectedScheme) {
        proxies[assigned.resolvedIndex] = { ...assigned.proxy, scheme: result.detectedScheme, autoDetect: false };
        saveProxies(proxies);
      }
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/proxies/check-batch') {
      const body = await readJsonBody(req);
      const proxies = loadProxies();
      const checkYouTube = body.checkYouTube !== false;
      const indices = Array.isArray(body.indices) ? body.indices.slice(0, 10) : [];
      let changed = false;
      const results = await Promise.all(
        indices.map(async (rawIdx) => {
          const idx = Number(rawIdx);
          if (!Number.isInteger(idx) || idx < 0 || idx >= proxies.length) return null;
          const resCheck = await checkProxyFull(proxies[idx], checkYouTube);
          if (proxies[idx].autoDetect && resCheck.ok && resCheck.detectedScheme) {
            proxies[idx] = { ...proxies[idx], scheme: resCheck.detectedScheme, autoDetect: false };
            changed = true;
          }
          return { index: idx, result: resCheck };
        })
      );
      if (changed) saveProxies(proxies);
      sendJson(res, 200, { ok: true, results: results.filter(Boolean) });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/proxies/apply-mode') {
      const body = await readJsonBody(req);
      const mode = VALID_FILTER_MODES.includes(body.mode) ? body.mode : 'all_rotate';
      const stickySignedIn = body.stickySignedIn !== false;
      const proxies = loadProxies();
      if (proxies.length === 0) {
        sendJson(res, 400, { error: 'No proxies loaded yet.' });
        return;
      }

      const pool = getEligibleProxyIndices(proxies, mode, true);
      if (pool.length === 0) {
        sendJson(res, 400, { error: 'No alive or unchecked proxies match ' + filterModeLabel(mode) + '. Click "Test All Proxies" or choose another type.' });
        return;
      }

      const st = loadState();
      st.proxyFilterMode = mode;

      const used = new Set();
      let stickyKept = 0;
      const stickySet = new Set();
      if (stickySignedIn && !body.overrideSticky) {
        for (let i = 1; i <= st.profileCount; i++) {
          if (!isProfileSignedIn(i, st)) continue;
          const prev = resolveProxyForProfile(i, st.profiles[String(i)] || {}, proxies, st);
          if (prev.proxy && prev.resolvedIndex >= 0 && pool.includes(prev.resolvedIndex)) {
            used.add(prev.resolvedIndex);
            stickySet.add(i);
            stickyKept++;
          }
        }
      }

      const freePool = pool.filter(i => !used.has(i));
      let cursor = 0;
      let assigned = 0;
      for (let i = 1; i <= st.profileCount; i++) {
        if (stickySet.has(i)) continue;
        const meta = st.profiles[String(i)] || {};
        if (meta.proxyChoice === 'direct') continue;
        const nextIdx = cursor < freePool.length
          ? freePool[cursor]
          : pool[(cursor - freePool.length) % pool.length];
        cursor++;
        st.profiles[String(i)] = { ...meta, proxyChoice: 'idx:' + nextIdx };
        assigned++;
      }

      saveState(st);
      sendJson(res, 200, { ok: true, mode, poolSize: pool.length, assigned, stickyKept });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/proxies/clean-assign') {
      const body = await readJsonBody(req);
      const keepOnlyYouTubeOk = Boolean(body.keepOnlyYouTubeOk);
      const stickySignedIn = body.stickySignedIn !== false;
      const proxies = loadProxies();
      if (proxies.length === 0) {
        sendJson(res, 400, { error: 'No proxies loaded.' });
        return;
      }

      const checkedCount = proxies.filter(p => proxyCheckCache.has(proxyKey(p))).length;
      if (checkedCount === 0) {
        sendJson(res, 400, { error: 'Click "Test All Proxies" first so I know which ones are alive and which ones are dead.' });
        return;
      }

      const alive = proxies
        .map((p, oldIdx) => ({ p, oldIdx, key: proxyKey(p), loc: proxyCheckCache.get(proxyKey(p)) || null }))
        .filter((item) => {
          if (!item.loc || !item.loc.ok) return false;
          if (keepOnlyYouTubeOk) {
            return Boolean(item.loc.youtube && item.loc.youtube.status === 'ok');
          }
          return true;
        })
        .sort((a, b) => {
          const aYt = a.loc && a.loc.youtube && a.loc.youtube.status === 'ok' ? 0 : (a.loc && a.loc.youtube && a.loc.youtube.status === 'flagged' ? 1 : 2);
          const bYt = b.loc && b.loc.youtube && b.loc.youtube.status === 'ok' ? 0 : (b.loc && b.loc.youtube && b.loc.youtube.status === 'flagged' ? 1 : 2);
          if (aYt !== bYt) return aYt - bYt;
          return ((a.loc && a.loc.latencyMs) || 99999) - ((b.loc && b.loc.latencyMs) || 99999);
        });

      if (alive.length === 0) {
        sendJson(res, 400, {
          error: keepOnlyYouTubeOk
            ? 'No proxies passed the YouTube OK check yet. Uncheck "only YouTube OK" to keep all alive proxies, or import fresh proxies.'
            : 'All tested proxies were dead. Import a fresh proxy list and test again.'
        });
        return;
      }

      const oldKeyToNewIdx = new Map();
      const nextProxies = alive.map((item, newIdx) => {
        oldKeyToNewIdx.set(item.key, newIdx);
        return item.p;
      });
      const removed = proxies.length - nextProxies.length;
      saveProxies(nextProxies);

      const st = loadState();
      const activeMode = VALID_FILTER_MODES.includes(body.filterMode) ? body.filterMode : (st.proxyFilterMode || 'all_rotate');
      st.proxyFilterMode = activeMode;
      const eligibleNewPool = getEligibleProxyIndices(nextProxies, activeMode, false);
      const assignPool = eligibleNewPool.length > 0 ? eligibleNewPool : nextProxies.map((_p, i) => i);

      const usedNewIndices = new Set();
      const stickyProfiles = new Set();

      if (stickySignedIn) {
        for (let i = 1; i <= st.profileCount; i++) {
          if (!isProfileSignedIn(i, st)) continue;
          const prev = resolveProxyForProfile(i, st.profiles[String(i)] || {}, proxies, st);
          if (prev.proxy) {
            const mapped = oldKeyToNewIdx.get(proxyKey(prev.proxy));
            if (mapped !== undefined) {
              st.profiles[String(i)] = { ...(st.profiles[String(i)] || {}), proxyChoice: 'idx:' + mapped };
              usedNewIndices.add(mapped);
              stickyProfiles.add(i);
            }
          }
        }
      }

      const freeOrder = assignPool.filter(idx => !usedNewIndices.has(idx));
      let cursor = 0;
      for (let i = 1; i <= st.profileCount; i++) {
        if (stickyProfiles.has(i)) continue;
        const meta = st.profiles[String(i)] || {};
        if (meta.proxyChoice === 'direct') continue;
        const assignedIdx = cursor < freeOrder.length
          ? freeOrder[cursor]
          : assignPool[(cursor - freeOrder.length) % assignPool.length];
        cursor++;
        st.profiles[String(i)] = { ...meta, proxyChoice: 'idx:' + assignedIdx };
      }

      saveState(st);
      sendJson(res, 200, { ok: true, kept: nextProxies.length, removed, stickyKept: stickyProfiles.size, filterMode: activeMode });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/migrate-legacy') {
      try {
        const result = migrateLegacyProfiles();
        sendJson(res, 200, { ok: true, copied: result.copied });
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not copy existing profiles.' });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/external-drives') {
      try {
        sendJson(res, 200, { drives: detectExternalDrives() });
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not detect external drives.' });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/browse-folder') {
      try {
        const picked = await openNativeFolderDialog();
        sendJson(res, 200, picked);
      } catch (e) {
        sendJson(res, 200, { ok: false, fallback: true, error: e.message || 'Could not open folder picker.' });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/system-chrome-profiles') {
      try {
        const urlObj = new URL(req.url || '/api/system-chrome-profiles', 'http://127.0.0.1');
        const sourcePath = urlObj.searchParams.get('sourcePath') || '';
        sendJson(res, 200, listSystemChromeProfiles(sourcePath));
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not scan profile folder.' });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/import-system-chrome') {
      try {
        const body = await readJsonBody(req);
        const copyMode = body.copyMode === 'full' ? 'full' : 'login_only';
        const splitSubAccounts = Boolean(body.splitSubAccounts);
        const skipDuplicates = body.skipDuplicates === undefined ? true : Boolean(body.skipDuplicates);
        const sourcePath = typeof body.sourcePath === 'string' ? body.sourcePath : '';
        const result = startOrResumeSystemChromeImport(body.dirNames, Boolean(body.resume), copyMode, splitSubAccounts, skipDuplicates, sourcePath);
        if (!result.ok) {
          sendJson(res, result.statusCode || 400, { error: result.error });
          return;
        }
        sendJson(res, 200, result);
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not copy profiles.' });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/subaccounts/scan') {
      try {
        sendJson(res, 200, scanExistingProfilesSubAccounts());
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not scan existing profiles for sub-accounts.' });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/subaccounts/split-missing') {
      try {
        const body = await readJsonBody(req);
        const result = splitMissingSubAccountsInProfiles(body.profileIndices);
        if (!result.ok) {
          sendJson(res, result.statusCode || 400, { error: result.error });
          return;
        }
        sendJson(res, 200, result);
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not separate missing sub-accounts.' });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/split-profile-accounts') {
      try {
        const body = await readJsonBody(req);
        const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
        const result = splitProfileAccounts(idx);
        if (!result.ok) {
          sendJson(res, result.statusCode || 400, { error: result.error });
          return;
        }
        sendJson(res, 200, result);
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not split sub-accounts.' });
      }
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/import-system-chrome/status') {
      sendJson(res, 200, getImportJobSnapshot());
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/import-system-chrome/cancel') {
      if (importRunning) importCancelRequested = true;
      sendJson(res, 200, { ok: true, cancelling: importRunning });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/import-system-chrome/discard') {
      const r = discardImportJob();
      if (!r.ok) { sendJson(res, 409, { error: r.error }); return; }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/launch') {
      const body = await readJsonBody(req);
      const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
      const mode = body.mode === 'watch' ? 'watch' : body.mode === 'test_ip' ? 'test_ip' : 'signin';
      if (typeof body.videoUrl === 'string' && body.videoUrl.trim()) {
        const st = loadState();
        st.videoUrl = body.videoUrl.trim();
        saveState(st);
      }
      const result = await launchChromeProfile(idx, mode, body.videoUrl);
      if (!result.ok) {
        sendJson(res, 409, { error: result.error });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        index: idx,
        proxied: Boolean(result.proxied),
        proxyLabel: result.proxyLabel || '',
        relayPort: result.relayPort || 0,
        location: result.location || null
      });
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/launch-status') {
      sendJson(res, 200, getLaunchJobSnapshot());
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/launch-stop') {
      if (activeLaunchJob && activeLaunchJob.status === 'running') {
        launchCancelRequested = true;
      }
      sendJson(res, 200, { ok: true, stopping: Boolean(activeLaunchJob && activeLaunchJob.status === 'running') });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/launch-signed-in') {
      if (activeLaunchJob && activeLaunchJob.status === 'running') {
        sendJson(res, 409, { error: 'A launch sequence is already opening profiles (' + activeLaunchJob.launched + '/' + activeLaunchJob.total + '). Wait or click Stop Queue.' });
        return;
      }
      const body = await readJsonBody(req);
      const st = loadState();
      const payload = buildProfilesPayload();
      const filterGroup = typeof body.group === 'string' ? body.group.trim() : '';
      const rawIndices = Array.isArray(body.profileIndices)
        ? Array.from(new Set(body.profileIndices.map(n => Number(n)).filter(n => Number.isInteger(n) && n >= 1)))
        : [];
      const limitCount = Number(body.limitCount);
      const includeAllClosed = Boolean(body.includeAllClosed);
      const activeEngine = VALID_SEARCH_ENGINES.includes(body.searchEngine) ? body.searchEngine : (st.searchEngine || 'google');
      const videoUrls = Array.isArray(body.videoUrls)
        ? body.videoUrls
            .map(u => String(u || '').trim())
            .filter(Boolean)
            .map(u => resolveTargetUrl(u, activeEngine))
        : [];

      let targets = payload.profiles.filter(p => !p.isOpen);
      if (rawIndices.length > 0) {
        const pickSet = new Set(rawIndices);
        targets = targets.filter(p => pickSet.has(p.index));
      } else if (filterGroup) {
        targets = targets.filter(p => p.group === filterGroup);
      } else if (!includeAllClosed) {
        targets = targets.filter(p => p.status === 'signed_in');
      }

      if (Number.isFinite(limitCount) && limitCount > 0) {
        targets = targets.slice(0, Math.floor(limitCount));
      }

      if (targets.length === 0) {
        sendJson(res, 400, {
          error: rawIndices.length > 0
            ? 'All selected profiles are already open.'
            : filterGroup
            ? ('No closed profiles found in group "' + filterGroup + '".')
            : includeAllClosed
            ? 'All profile slots are currently open.'
            : 'No signed-in closed profiles yet. Sign in first OR switch Open Scope to "All Closed Profiles".'
        });
        return;
      }

      const staggerDelaySec = body.staggerDelaySec !== undefined
        ? Math.max(0, Math.min(30, Number(body.staggerDelaySec) || 0))
        : (st.staggerDelaySec !== undefined ? st.staggerDelaySec : 3);
      const viewModeOverride = ['android', 'iphone', 'desktop'].includes(body.viewModeOverride)
        ? body.viewModeOverride
        : (st.launchViewOverride || '');
      const tileLayout = VALID_TILE_LAYOUTS.includes(body.tileLayout) ? body.tileLayout : (st.tileLayout || 'auto');
      const batchSize = Math.max(1, Math.min(25, Number(body.batchSize) || st.batchSize || 5));
      const batchDelaySec = Math.max(0, Math.min(30, body.batchDelaySec !== undefined ? Number(body.batchDelaySec) : (st.batchDelaySec || 2)));

      runLaunchQueueAsync(targets, {
        videoUrl: body.videoUrl,
        videoUrls,
        staggerDelaySec,
        viewModeOverride,
        tileLayout,
        batchSize,
        batchDelaySec
      });

      sendJson(res, 200, {
        ok: true,
        started: true,
        queued: targets.length,
        launched: targets.length,
        requested: targets.length,
        staggerDelaySec,
        usedMultiUrls: videoUrls.length,
        job: getLaunchJobSnapshot()
      });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/close-group') {
      const body = await readJsonBody(req);
      const group = String(body.group || '').trim();
      const st = loadState();
      let closed = 0;
      for (const [idx, info] of runningProcs.entries()) {
        const meta = st.profiles[String(idx)] || {};
        if (!group || String(meta.group || '').trim() === group) {
          try { info.child.kill('SIGTERM'); closed++; } catch {}
        }
      }
      sendJson(res, 200, { ok: true, closed, group });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/profile-meta') {
      const body = await readJsonBody(req);
      const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
      const st = loadState();
      const key = String(idx);
      const prev = st.profiles[key] || {};
      const next = { ...prev };
      if (typeof body.customName === 'string') next.customName = body.customName.trim().slice(0, 40);
      if (typeof body.group === 'string') next.group = body.group.trim().slice(0, 30);
      if (typeof body.note === 'string') next.note = body.note.slice(0, 500);
      if (typeof body.presetUrl === 'string') next.presetUrl = body.presetUrl.trim().slice(0, 500);
      if (next.group && typeof body.groupColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.groupColor)) {
        st.groupColors = { ...(st.groupColors || {}), [next.group]: body.groupColor };
      }
      st.profiles[key] = next;
      saveState(st);
      sendJson(res, 200, { ok: true, profile: next });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/links/save') {
      const body = await readJsonBody(req);
      const url = String(body.url || '').trim();
      const label = String(body.label || '').trim().slice(0, 60) || 'Saved Link';
      if (!url || !/^https?:\\/\\//i.test(url)) {
        sendJson(res, 400, { error: 'Enter a valid http:// or https:// URL.' });
        return;
      }
      const st = loadState();
      const list = Array.isArray(st.savedLinks) ? [...st.savedLinks] : [];
      const id = 'lnk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      list.push({ id, label, url: url.slice(0, 500) });
      st.savedLinks = list.slice(0, 50);
      saveState(st);
      sendJson(res, 200, { ok: true, savedLinks: st.savedLinks });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/links/delete') {
      const body = await readJsonBody(req);
      const id = String(body.id || '');
      const st = loadState();
      st.savedLinks = (st.savedLinks || []).filter(item => item.id !== id);
      saveState(st);
      sendJson(res, 200, { ok: true, savedLinks: st.savedLinks });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/snippets/save') {
      const body = await readJsonBody(req);
      const text = String(body.text || '').trim();
      const label = String(body.label || '').trim().slice(0, 60) || 'Draft';
      if (!text) {
        sendJson(res, 400, { error: 'Write some text for the snippet first.' });
        return;
      }
      const st = loadState();
      const list = Array.isArray(st.snippets) ? [...st.snippets] : [];
      const id = 'snp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      list.push({ id, label, text: text.slice(0, 1000) });
      st.snippets = list.slice(0, 100);
      saveState(st);
      sendJson(res, 200, { ok: true, snippets: st.snippets });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/snippets/delete') {
      const body = await readJsonBody(req);
      const id = String(body.id || '');
      const st = loadState();
      st.snippets = (st.snippets || []).filter(item => item.id !== id);
      saveState(st);
      sendJson(res, 200, { ok: true, snippets: st.snippets });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/disk-sizes') {
      const st = loadState();
      let totalBytes = 0;
      let cacheBytes = 0;
      for (let i = 1; i <= st.profileCount; i++) {
        const info = computeProfileDiskUsage(i);
        totalBytes += info.totalBytes;
        cacheBytes += info.cacheBytes;
      }
      sendJson(res, 200, { ok: true, totalBytes, cacheBytes, profileCount: st.profileCount });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/timer/start') {
      const body = await readJsonBody(req);
      const minutes = Math.max(1, Math.min(1440, Number(body.minutes) || 0));
      if (!minutes) {
        sendJson(res, 400, { error: 'Enter a valid number of minutes (1–1440).' });
        return;
      }
      const endsAt = scheduleAutoClose(minutes);
      sendJson(res, 200, { ok: true, endsAt, minutes });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/timer/cancel') {
      cancelAutoClose();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/profile-status') {
      const body = await readJsonBody(req);
      const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
      const st = loadState();
      const key = String(idx);
      st.profiles[key] = {
        ...(st.profiles[key] || {}),
        manualStatus: body.status === 'signed_in' ? 'signed_in' : 'not_signed_in',
        needsConfirmAfterClose: false
      };
      saveState(st);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/profile-view') {
      const body = await readJsonBody(req);
      const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
      const vm = ['default', 'desktop', 'android', 'iphone'].includes(body.viewMode) ? body.viewMode : 'default';
      const st = loadState();
      const key = String(idx);
      st.profiles[key] = { ...(st.profiles[key] || {}), viewModeChoice: vm };
      saveState(st);
      sendJson(res, 200, { ok: true, viewMode: vm });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/clear-cache') {
      const body = await readJsonBody(req);
      const st = loadState();
      let freedBytes = 0;
      let clearedProfiles = 0;
      let skippedOpen = 0;
      if (body.all) {
        for (let i = 1; i <= st.profileCount; i++) {
          const r = clearProfileCacheOnly(i);
          if (r.skipped) skippedOpen++;
          else { freedBytes += r.freedBytes; clearedProfiles++; }
        }
      } else {
        const idx = Math.max(1, Math.min(500, Number(body.index) || 1));
        const r = clearProfileCacheOnly(idx);
        if (r.skipped) skippedOpen++;
        else { freedBytes += r.freedBytes; clearedProfiles++; }
      }
      sendJson(res, 200, { ok: true, freedBytes, clearedProfiles, skippedOpen });
      return;
    }

    if (req.method === 'GET' && reqUrl === '/api/cleanup/scan') {
      try {
        sendJson(res, 200, scanProfilesCleanup());
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not scan profiles for cleanup.' });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/cleanup/run') {
      try {
        const body = await readJsonBody(req);
        const mode = body.mode === 'strip_bloat' ? 'strip_bloat' : 'cache_only';
        const includeIndexedDb = Boolean(body.includeIndexedDb);
        const profileIndices = Array.isArray(body.profileIndices) ? body.profileIndices : null;
        sendJson(res, 200, runProfilesCleanup(mode, includeIndexedDb, profileIndices));
      } catch (e) {
        sendJson(res, 500, { error: e.message || 'Could not clean profile bloat.' });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/profile/stop') {
      const body = await readJsonBody(req);
      const idx = Number(body.index);
      if (!Number.isInteger(idx) || idx <= 0) {
        sendJson(res, 400, { error: 'Invalid profile index.' });
        return;
      }
      const r = stopRunningProfile(idx);
      sendJson(res, 200, r);
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/profile/media-control') {
      const body = await readJsonBody(req);
      const action = body.action === 'play' ? 'play' : 'pause';
      const target = body.index;
      if (target === 'all') {
        const results = [];
        for (const idx of runningProcs.keys()) {
          results.push(await controlChromeMedia(idx, action));
        }
        sendJson(res, 200, { ok: true, action, controlled: results.length });
      } else {
        const idx = Number(target);
        const resCtrl = await controlChromeMedia(idx, action);
        sendJson(res, 200, resCtrl);
      }
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/close-all') {
      const body = await readJsonBody(req);
      const mode = body.mode || 'sequential'; // 'sequential' (one-by-one) or 'simultaneous'
      const delayMs = Number.isFinite(body.delayMs) ? Number(body.delayMs) : 350;
      if (mode === 'sequential') {
        const r = await closeAllSequential(delayMs);
        sendJson(res, 200, r);
      } else {
        const r = closeAllSimultaneously();
        sendJson(res, 200, r);
      }
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/open-folder') {
      openSystemFolder(__dirname);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/shutdown-self') {
      sendJson(res, 200, { ok: true, pid: process.pid });
      setTimeout(() => gracefulExit(0, false), 60);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  function removeOwnPidFile() {
    try {
      if (fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) {
        fs.unlinkSync(PID_FILE);
      }
    } catch {}
  }

  let shuttingDown = false;
  function gracefulExit(code, killBrowsers) {
    if (shuttingDown) return;
    shuttingDown = true;
    removeOwnPidFile();
    cancelAutoClose();
    if (killBrowsers) {
      for (const info of runningProcs.values()) {
        try { info.child.kill(); } catch {}
      }
    }
    for (const relay of activeRelays.values()) {
      try { relay.server.close(); } catch {}
    }
    try { server.close(); } catch {}
    setTimeout(() => process.exit(code), 120).unref();
  }

  function isPortBusy(port) {
    return new Promise((resolve) => {
      const sock = net.connect({ host: '127.0.0.1', port });
      sock.setTimeout(350);
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('timeout', () => { sock.destroy(); resolve(false); });
      sock.once('error', () => { sock.destroy(); resolve(false); });
    });
  }

  function tryHttpShutdown(port) {
    return new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/shutdown-self', method: 'POST', timeout: 800 }, (r) => {
        r.resume();
        r.on('end', () => resolve(r.statusCode === 200));
      });
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.on('error', () => resolve(false));
      req.end();
    });
  }

  async function waitForPortFree(port, maxMs) {
    const end = Date.now() + maxMs;
    while (Date.now() < end) {
      if (!(await isPortBusy(port))) return true;
      await new Promise(r => setTimeout(r, 150));
    }
    return !(await isPortBusy(port));
  }

  function findOtherServerPids() {
    const pids = new Set();
    try {
      if (fs.existsSync(PID_FILE)) {
        const p = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
        if (Number.isInteger(p) && p > 0 && p !== process.pid) pids.add(p);
      }
    } catch {}
    if (process.platform !== 'win32') {
      try {
        const out = execFileSync('pgrep', ['-f', 'server\\\\.mjs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        for (const line of out.split(/\\r?\\n/)) {
          const p = parseInt(line.trim(), 10);
          if (Number.isInteger(p) && p > 0 && p !== process.pid) pids.add(p);
        }
      } catch {}
    }
    return Array.from(pids);
  }

  async function ensurePortFreeBeforeStart() {
    const busy = await isPortBusy(PORT);
    if (!busy) return true;

    console.log('Previous Profile Manager server detected on port ' + PORT + ' — stopping it first...');
    // 1) Cross-platform graceful shutdown endpoint (works on Windows/macOS/Linux)
    await tryHttpShutdown(PORT);
    if (await waitForPortFree(PORT, 1500)) return true;

    // 2) Signal PID(s) recorded in manager.pid or running server.mjs
    const pids = findOtherServerPids();
    for (const p of pids) {
      try { process.kill(p, 'SIGTERM'); } catch {}
    }
    if (await waitForPortFree(PORT, 2000)) return true;

    // 3) Last resort: force-stop stubborn previous server.mjs PIDs
    for (const p of pids) {
      try { process.kill(p, 'SIGKILL'); } catch {}
    }
    return await waitForPortFree(PORT, 1500);
  }

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error('');
      console.error('Could not free port ' + PORT + ' automatically.');
      console.error('Another app (not server.mjs) may be using port ' + PORT + ', or stop it with: pkill -f "server.mjs"');
      console.error('');
      process.exit(1);
    }
    console.error('Server error:', err && err.message ? err.message : err);
    process.exit(1);
  });

  ensurePortFreeBeforeStart().then((isFree) => {
    if (!isFree) {
      console.error('Port ' + PORT + ' is still busy after trying to stop the old server.');
      process.exit(1);
    }
    server.listen(PORT, '127.0.0.1', () => {
      try { fs.writeFileSync(PID_FILE, String(process.pid), 'utf8'); } catch {}
      const url = 'http://127.0.0.1:' + PORT;
      const state = loadState();
      writePerProfileLauncherFiles(state.profileCount);
      console.log('');
      console.log('====================================================');
      console.log('  Vantage Play — Portable Profile Manager Running');
      console.log('  Dashboard: ' + url);
      console.log('  Folder   : ' + __dirname);
      console.log('  Profiles : ' + PROFILE_ROOT);
      console.log('  Keep this window open while launching profiles.');
      console.log('====================================================');
      console.log('');
      if (!process.env.NO_OPEN_BROWSER) openDashboardInBrowser(url);
    });
  });

  process.on('SIGINT', () => gracefulExit(0, true));
  process.on('SIGTERM', () => gracefulExit(0, false));
  process.on('exit', removeOwnPidFile);
}
`;
}
