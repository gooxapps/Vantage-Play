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
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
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
const LEGACY_ROOT = path.join(os.homedir(), '.vantage-live-profiles');

fs.mkdirSync(PROFILE_ROOT, { recursive: true });
fs.mkdirSync(LAUNCHERS_DIR, { recursive: true });

// In-memory cache of IP/location + YouTube checks keyed by "scheme://user@host:port" or "direct"
const proxyCheckCache = new Map();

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
const VALID_TILE_LAYOUTS = ['auto', '2x2', '3x3', '4x4', 'off'];
const GROUP_COLOR_PALETTE = ['#22d3ee', '#34d399', '#fbbf24', '#a78bfa', '#f472b6', '#60a5fa', '#fb923c', '#2dd4bf'];

// In-memory disk size cache & clean auto-close timer
const diskSizeCache = new Map(); // idx -> { totalBytes, cacheBytes, checkedAt }
let autoCloseTimer = null;
let autoCloseEndsAt = 0;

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
      profileCount: Math.max(1, Math.min(50, Number(parsed.profileCount) || 10)),
      videoUrl: String(parsed.videoUrl || ''),
      defaultViewMode: dvm,
      proxyFilterMode: pfm,
      rotateOnLaunch: Boolean(parsed.rotateOnLaunch),
      portableBasicStore: Boolean(parsed.portableBasicStore),
      tileLayout: tl,
      screenWidth: Math.max(800, Math.min(7680, Number(parsed.screenWidth) || 1920)),
      screenHeight: Math.max(600, Math.min(4320, Number(parsed.screenHeight) || 1080)),
      batchSize: Math.max(1, Math.min(25, Number(parsed.batchSize) || 5)),
      batchDelaySec: Math.max(0, Math.min(30, Number.isFinite(Number(parsed.batchDelaySec)) ? Number(parsed.batchDelaySec) : 2)),
      savedLinks,
      snippets,
      groupColors,
      profiles: typeof parsed.profiles === 'object' && parsed.profiles ? parsed.profiles : {}
    };
  } catch {
    const pf = loadProxiesFile();
    const pCount = Math.max(pf.profileCount || 0, pf.proxies.length || 0, 10);
    return {
      profileCount: Math.min(50, pCount),
      videoUrl: String(pf.defaultVideoUrl || ''),
      defaultViewMode: 'desktop',
      proxyFilterMode: 'all_rotate',
      rotateOnLaunch: false,
      portableBasicStore: false,
      tileLayout: 'auto',
      screenWidth: 1920,
      screenHeight: 1080,
      batchSize: 5,
      batchDelaySec: 2,
      savedLinks: [],
      snippets: [],
      groupColors: {},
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

// Open a raw connected TCP tunnel socket to targetHost:targetPort via HTTP/HTTPS/SOCKS4/SOCKS5 or direct
function openTunnelSocket(proxy, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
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

    const scheme = String(proxy.scheme || 'http').toLowerCase();
    const sock = net.connect(proxy.port, proxy.host, () => {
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
    });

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

function connectClientViaProxy(proxy, targetHost, targetPort, clientSocket, head) {
  openTunnelSocket(proxy, targetHost, targetPort, 12000)
    .then(({ socket: upstream, rest }) => {
      clientSocket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
      if (head && head.length) upstream.write(head);
      if (rest && rest.length) clientSocket.write(rest);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
      upstream.on('error', () => { try { clientSocket.destroy(); } catch {} });
      clientSocket.on('error', () => { try { upstream.destroy(); } catch {} });
    })
    .catch((err) => {
      const code = /407/.test(err.message) ? '407 Proxy Authentication Required' : '502 Bad Gateway';
      try { clientSocket.end('HTTP/1.1 ' + code + '\\r\\n\\r\\n'); } catch {}
    });
}

function forwardPlainHttpViaProxy(proxy, req, res) {
  const targetUrl = req.url || '';
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    res.writeHead(400);
    res.end('Expected absolute HTTP URL');
    return;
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
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      }
    );
    upstreamReq.on('error', () => { try { res.writeHead(502); res.end('Proxy error'); } catch {} });
    req.pipe(upstreamReq);
    return;
  }

  // SOCKS4 / SOCKS5 plain HTTP forwarding via raw tunnel
  const port = Number(parsed.port) || 80;
  openTunnelSocket(proxy, parsed.hostname, port, 12000)
    .then(({ socket: upstream }) => {
      const pathAndQuery = (parsed.pathname || '/') + (parsed.search || '');
      let rawReq = (req.method || 'GET') + ' ' + pathAndQuery + ' HTTP/1.1\\r\\nHost: ' + parsed.host + '\\r\\nConnection: close\\r\\n';
      for (const [k, v] of Object.entries(req.headers)) {
        const lk = k.toLowerCase();
        if (lk === 'host' || lk === 'connection' || lk === 'proxy-connection' || lk === 'proxy-authorization') continue;
        rawReq += k + ': ' + (Array.isArray(v) ? v.join(', ') : v) + '\\r\\n';
      }
      rawReq += '\\r\\n';
      upstream.write(rawReq);
      req.pipe(upstream);
      upstream.pipe(res.socket || res);
    })
    .catch(() => { try { res.writeHead(502); res.end('SOCKS proxy error'); } catch {} });
}

function ensureRelay(idx, proxy) {
  return new Promise((resolve, reject) => {
    const existing = activeRelays.get(idx);
    if (existing) {
      try { existing.server.close(); } catch {}
      activeRelays.delete(idx);
    }

    const server = http.createServer((req, res) => {
      forwardPlainHttpViaProxy(proxy, req, res);
    });

    server.on('connect', (req, clientSocket, head) => {
      const [host, portStr] = (req.url || '').split(':');
      const port = Number(portStr) || 443;
      connectClientViaProxy(proxy, host, port, clientSocket, head);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const info = { server, port: addr.port };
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
function detectAccountFromPreferences(profileDir) {
  try {
    const prefPath = path.join(profileDir, 'Default', 'Preferences');
    if (!fs.existsSync(prefPath)) return null;
    const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
    if (Array.isArray(prefs.account_info) && prefs.account_info.length > 0) {
      const acc = prefs.account_info[0];
      const email = acc.email || acc.full_name || '';
      if (email) return { email, fullName: acc.full_name || '' };
    }
    if (prefs.signin && prefs.signin.signedin_user) {
      return { email: String(prefs.signin.signedin_user), fullName: '' };
    }
  } catch {}
  return null;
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
  const alive = matching.filter((i) => {
    const loc = proxyCheckCache.get(proxyKey(proxies[i]));
    return Boolean(loc && loc.ok);
  });
  if (alive.length > 0) {
    alive.sort((a, b) => {
      const la = proxyCheckCache.get(proxyKey(proxies[a]));
      const lb = proxyCheckCache.get(proxyKey(proxies[b]));
      const aYt = la && la.youtube && la.youtube.status === 'ok' ? 0 : (la && la.youtube && la.youtube.status === 'flagged' ? 1 : 2);
      const bYt = lb && lb.youtube && lb.youtube.status === 'ok' ? 0 : (lb && lb.youtube && lb.youtube.status === 'flagged' ? 1 : 2);
      if (aYt !== bYt) return aYt - bYt;
      return ((la && la.latencyMs) || 99999) - ((lb && lb.latencyMs) || 99999);
    });
    return alive;
  }
  // Fall back to unchecked ones of the requested type (exclude confirmed dead)
  return matching.filter((i) => {
    const loc = proxyCheckCache.get(proxyKey(proxies[i]));
    return !loc || loc.ok;
  });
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
    const pool = getEligibleProxyIndices(proxies, filterMode, true);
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
  if (maxIdx > st.profileCount) st.profileCount = Math.min(50, maxIdx);
  saveState(st);
  writePerProfileLauncherFiles(st.profileCount);
  return { copied };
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
    path.join(dir, 'Default', 'Service Worker', 'CacheStorage'),
    path.join(dir, 'Default', 'Service Worker', 'ScriptCache'),
    path.join(dir, 'ShaderCache'),
    path.join(dir, 'GrShaderCache')
  ];
}

// Deletes ONLY temporary cache directories — NEVER touches Cookies, Login Data, Preferences, or Local Storage
function clearProfileCacheOnly(idx) {
  if (runningProcs.has(idx)) return { skipped: true, freedBytes: 0 };
  const dir = getProfileDir(idx);
  const safeCacheDirs = getSafeCachePaths(dir);
  let freedBytes = 0;
  for (const target of safeCacheDirs) {
    if (!fs.existsSync(target)) continue;
    freedBytes += getDirSizeBytes(target);
    try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
  }
  const prev = diskSizeCache.get(idx);
  if (prev) {
    diskSizeCache.set(idx, {
      totalBytes: Math.max(0, prev.totalBytes - freedBytes),
      cacheBytes: 0,
      checkedAt: new Date().toISOString()
    });
  }
  return { skipped: false, freedBytes };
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

function computeTileGeometry(slotIndex, totalSlots, layout, screenW, screenH, isMobile) {
  if (!layout || layout === 'off') return null;
  const topPad = 36;
  const bottomPad = 48;
  const usableW = Math.max(640, (Number(screenW) || 1920) - 16);
  const usableH = Math.max(480, (Number(screenH) || 1080) - topPad - bottomPad);

  let cols = 2;
  let rows = 2;
  if (layout === '2x2') { cols = 2; rows = 2; }
  else if (layout === '3x3') { cols = 3; rows = 3; }
  else if (layout === '4x4') { cols = 4; rows = 4; }
  else {
    const n = Math.max(1, Number(totalSlots) || 4);
    cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
    rows = Math.max(1, Math.min(4, Math.ceil(n / cols)));
  }

  const slot = Math.max(0, Number(slotIndex) || 0) % (cols * rows);
  const col = slot % cols;
  const row = Math.floor(slot / cols);
  const cellW = Math.max(320, Math.floor(usableW / cols));
  const cellH = Math.max(240, Math.floor(usableH / rows));

  return {
    x: 8 + col * cellW,
    y: topPad + row * cellH,
    width: isMobile ? Math.min(cellW, 420) : cellW,
    height: cellH
  };
}

function closeAllRunningProfiles() {
  let closed = 0;
  for (const info of runningProcs.values()) {
    try { info.child.kill('SIGTERM'); closed++; } catch {}
  }
  cancelAutoClose();
  return closed;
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
    const detectedEmail = (prefAccount && prefAccount.email) || meta.email || '';

    if (isOpen) {
      status = 'open';
    } else if (meta.manualStatus === 'signed_in' || Boolean(prefAccount)) {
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
      if (status === 'signed_in' || Boolean(prefAccount)) g.signedInCount++;
      groupMap.set(group, g);
    }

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
      email: detectedEmail,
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
    proxyFilterMode: state.proxyFilterMode || 'all_rotate',
    rotateOnLaunch: Boolean(state.rotateOnLaunch),
    portableBasicStore: state.portableBasicStore,
    tileLayout: state.tileLayout || 'auto',
    screenWidth: state.screenWidth || 1920,
    screenHeight: state.screenHeight || 1080,
    batchSize: state.batchSize || 5,
    batchDelaySec: state.batchDelaySec,
    autoCloseEndsAt: autoCloseEndsAt && autoCloseEndsAt > Date.now() ? autoCloseEndsAt : 0,
    activeDeadCount,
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

  const proxy = assigned.proxy;
  const profileDir = getProfileDir(idx);
  fs.mkdirSync(profileDir, { recursive: true });

  const browser = findBrowserExecutable();
  const args = [
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required'
  ];

  if (process.platform === 'linux' && state.portableBasicStore) {
    args.push('--password-store=basic');
  }

  if (proxy) {
    const sch = String(proxy.scheme || 'http').toLowerCase();
    if (!proxy.autoDetect && !proxy.username && (sch === 'http' || sch === 'https' || sch === 'socks4' || sch === 'socks5')) {
      args.push('--proxy-server=' + sch + '://' + proxy.host + ':' + proxy.port);
    } else {
      const relay = await ensureRelay(idx, proxy);
      args.push('--proxy-server=http://127.0.0.1:' + relay.port);
    }
  }

  const viewInfo = resolveViewMode(meta, state);
  const vm = VIEW_MODES[viewInfo.effective] || VIEW_MODES.desktop;

  if (vm.ua) {
    args.push('--user-agent=' + vm.ua);
  }

  const slotIndex = tileHint && Number.isFinite(tileHint.slotIndex) ? tileHint.slotIndex : runningProcs.size;
  const totalSlots = tileHint && Number.isFinite(tileHint.totalSlots) ? tileHint.totalSlots : Math.max(4, runningProcs.size + 1);
  const tile = computeTileGeometry(slotIndex, totalSlots, state.tileLayout || 'auto', state.screenWidth || 1920, state.screenHeight || 1080, vm.mobileHost);

  let openUrl = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com';
  if (mode === 'watch') {
    openUrl = (String(targetUrlOverride || '').trim() || String(meta.presetUrl || '').trim() || String(state.videoUrl || '').trim() || 'https://www.youtube.com');
    if (vm.mobileHost) {
      openUrl = openUrl.replace(/^https?:\\/\\/www\\.youtube\\.com\\b/i, 'https://m.youtube.com');
    }
  }

  if (tile) {
    args.push('--window-position=' + tile.x + ',' + tile.y);
    args.push('--window-size=' + tile.width + ',' + tile.height);
  } else {
    args.push('--window-size=' + (mode === 'watch' ? vm.sizeWatch : vm.sizeSignIn));
  }
  args.push(openUrl);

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

    if (prefAccount && prefAccount.email) {
      nextMeta.email = prefAccount.email;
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

function renderDashboardHtml() {
  return \`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Vantage Play — Portable Profile Manager</title>
  <style>
    :root { --bg:#071120; --panel:#0f1d33; --panel2:#081426; --border:#1f3557; --text:#f8fafc; --muted:#94a3b8; --cyan:#22d3ee; --green:#10b981; --amber:#f59e0b; --rose:#f43f5e; --purple:#a78bfa; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    .wrap { max-width:1280px; margin:0 auto; padding:24px; }
    .top { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:16px; margin-bottom:16px; }
    h1 { margin:0; font-size:22px; font-weight:800; letter-spacing:-0.02em; }
    .sub { font-size:12px; color:var(--muted); margin-top:4px; line-height:1.45; }
    .stats { display:flex; gap:10px; flex-wrap:wrap; }
    .stat { background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:10px 14px; min-width:102px; }
    .stat .label { font-size:10px; color:var(--muted); text-transform:uppercase; font-weight:700; letter-spacing:.05em; }
    .stat .val { font-size:20px; font-weight:800; margin-top:2px; }
    .banner { background:rgba(34,211,238,.12); border:1px solid rgba(34,211,238,.4); border-radius:14px; padding:12px 16px; margin-bottom:14px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; font-size:12px; color:#cffafe; }
    .bar { background:var(--panel); border:1px solid var(--border); border-radius:16px; padding:16px; display:grid; grid-template-columns:repeat(auto-fit,minmax(290px,1fr)); gap:14px; margin-bottom:16px; }
    .proxy-panel { background:var(--panel); border:1px solid var(--border); border-radius:16px; padding:16px; margin-bottom:20px; }
    .proxy-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; margin-bottom:10px; }
    .proxy-title { font-size:14px; font-weight:800; color:var(--cyan); }
    .proxy-note { font-size:11px; color:var(--muted); margin-top:2px; }
    label { display:block; font-size:11px; font-weight:700; color:var(--muted); text-transform:uppercase; margin-bottom:6px; letter-spacing:.04em; }
    .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
    input, select, textarea { background:var(--panel2); border:1px solid var(--border); color:var(--text); border-radius:10px; padding:9px 12px; font-size:13px; outline:none; font-family:inherit; }
    input, select { width:100%; }
    textarea { width:100%; min-height:76px; resize:vertical; font-family:ui-monospace,monospace; font-size:12px; line-height:1.45; }
    input:focus, select:focus, textarea:focus { border-color:var(--cyan); }
    button { border:0; border-radius:10px; padding:9px 13px; font-size:12px; font-weight:700; cursor:pointer; transition:opacity .15s; white-space:nowrap; }
    button:hover { opacity:.9; }
    button:disabled { opacity:.45; cursor:not-allowed; }
    .btn-cyan { background:var(--cyan); color:#071120; }
    .btn-green { background:var(--green); color:#042f2e; }
    .btn-amber { background:var(--amber); color:#071120; }
    .btn-dark { background:#1e293b; color:#e2e8f0; border:1px solid #334155; }
    .btn-rose { background:rgba(244,63,94,.18); color:#fda4af; border:1px solid rgba(244,63,94,.35); }
    .chk-row { display:flex; align-items:center; gap:6px; font-size:11px; color:#cbd5e1; cursor:pointer; user-select:none; }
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
    .type-chip .tc-sub { font-size:10px; color:var(--muted); font-family:ui-monospace,monospace; }
    .type-chip .tc-ok { color:#6ee7b7; }
    .type-chip .tc-dead { color:#fda4af; }
    .mode-bar { margin-top:12px; background:var(--panel2); border:1px solid var(--border); border-radius:12px; padding:10px 12px; display:flex; flex-wrap:wrap; align-items:center; gap:10px; justify-content:space-between; }
    .ask-bar { margin-top:12px; background:rgba(34,211,238,.09); border:1px solid rgba(34,211,238,.45); border-radius:12px; padding:12px; display:none; }
    .ask-title { font-size:12px; font-weight:800; color:#cffafe; margin-bottom:4px; }
    .ask-sub { font-size:11px; color:#cbd5e1; margin-bottom:10px; line-height:1.45; }
    .proxy-list { margin-top:12px; max-height:240px; overflow-y:auto; border:1px solid var(--border); border-radius:12px; background:var(--panel2); display:none; }
    .px-item { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; padding:7px 10px; border-bottom:1px solid #132541; font-size:11px; font-family:ui-monospace,monospace; }
    .px-item:last-child { border-bottom:0; }
    .px-tag { font-family:system-ui,sans-serif; font-size:10px; font-weight:800; padding:2px 6px; border-radius:6px; background:#1e293b; color:#e2e8f0; }
    .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(305px,1fr)); gap:14px; }
    .card { background:var(--panel); border:1px solid var(--border); border-radius:16px; padding:15px; display:flex; flex-direction:column; gap:10px; }
    .card.signed_in { border-color:rgba(16,185,129,.45); }
    .card.open { border-color:rgba(34,211,238,.6); }
    .card.confirm { border-color:rgba(245,158,11,.6); }
    .card-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    .pname { font-size:15px; font-weight:800; }
    .badge { font-size:10px; font-weight:800; padding:4px 8px; border-radius:999px; text-transform:uppercase; letter-spacing:.03em; }
    .b-signed_in { background:rgba(16,185,129,.18); color:#6ee7b7; border:1px solid rgba(16,185,129,.35); }
    .b-not_signed_in { background:rgba(148,163,184,.14); color:#cbd5e1; border:1px solid rgba(148,163,184,.25); }
    .b-open { background:rgba(34,211,238,.18); color:#67e8f9; border:1px solid rgba(34,211,238,.4); }
    .b-confirm { background:rgba(245,158,11,.2); color:#fcd34d; border:1px solid rgba(245,158,11,.45); }
    .meta { font-size:11px; color:var(--muted); font-family:ui-monospace,monospace; background:var(--panel2); border:1px solid #162844; border-radius:10px; padding:9px 10px; display:flex; flex-direction:column; gap:6px; }
    .proxy-select { padding:6px 8px; font-size:11px; border-radius:8px; font-family:ui-monospace,monospace; }
    .loc-ok { color:#6ee7b7; }
    .loc-flag { color:#fcd34d; }
    .loc-err { color:#fda4af; }
    .yt-line { font-family:system-ui,sans-serif; font-size:10px; font-weight:700; display:inline-flex; align-items:center; gap:5px; }
    .warn-inline { font-size:10px; color:#fcd34d; background:rgba(245,158,11,.14); border:1px solid rgba(245,158,11,.35); border-radius:8px; padding:5px 8px; }
    .actions { display:flex; flex-wrap:wrap; gap:6px; margin-top:auto; }
    .actions button { flex:1; padding:8px 10px; font-size:11px; }
    .confirm-box { background:rgba(245,158,11,.12); border:1px solid rgba(245,158,11,.35); border-radius:10px; padding:8px; font-size:11px; color:#fde68a; }
    .confirm-box .row { margin-top:6px; }
    .toast { margin-bottom:14px; font-size:12px; padding:10px 14px; border-radius:10px; background:rgba(34,211,238,.14); border:1px solid rgba(34,211,238,.35); color:#cffafe; display:none; }
    .toast.err { background:rgba(244,63,94,.16); border-color:rgba(244,63,94,.4); color:#fecdd3; }
    .info-foot { margin-top:20px; background:var(--panel); border:1px solid var(--border); border-radius:14px; padding:14px 16px; font-size:12px; color:var(--muted); line-height:1.55; }
    .info-foot strong { color:#e2e8f0; }
    .mono { font-family:ui-monospace,monospace; color:#67e8f9; }
    .toggle-row { display:flex; align-items:center; gap:8px; margin-top:8px; font-size:11px; color:#cbd5e1; }
    .toggle-row input { width:auto; accent-color:var(--cyan); }
    .strip { background:var(--panel); border:1px solid var(--border); border-radius:14px; padding:12px 14px; margin-bottom:14px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; }
    .mini-label { font-size:10px; font-weight:800; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
    .mini-input { padding:6px 9px; font-size:11px; border-radius:8px; width:auto; }
    .drawer { background:var(--panel); border:1px solid var(--border); border-radius:16px; padding:16px; margin-bottom:16px; display:none; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:16px; }
    .drawer.open { display:grid; }
    .drawer-box { background:var(--panel2); border:1px solid #162844; border-radius:12px; padding:12px; display:flex; flex-direction:column; gap:10px; }
    .drawer-title { font-size:13px; font-weight:800; color:var(--cyan); }
    .saved-item { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; background:var(--panel); border:1px solid var(--border); border-radius:9px; padding:8px 10px; font-size:11px; }
    .saved-item-main { min-width:0; flex:1; }
    .saved-item-label { font-weight:800; color:#f8fafc; margin-bottom:2px; }
    .saved-item-val { color:var(--muted); word-break:break-word; font-family:ui-monospace,monospace; font-size:10px; }
    .filter-bar { background:var(--panel); border:1px solid var(--border); border-radius:14px; padding:12px 14px; margin-bottom:14px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; }
    .fchip { background:var(--panel2); border:1px solid var(--border); color:#cbd5e1; border-radius:999px; padding:6px 11px; font-size:11px; font-weight:700; cursor:pointer; }
    .fchip:hover { border-color:var(--cyan); }
    .fchip.active { background:rgba(34,211,238,.16); border-color:var(--cyan); color:#f8fafc; }
    .fchip.warn { border-color:rgba(244,63,94,.45); color:#fda4af; }
    .timer-pill { font-family:ui-monospace,monospace; font-size:11px; font-weight:800; color:#fcd34d; background:rgba(245,158,11,.15); border:1px solid rgba(245,158,11,.4); border-radius:999px; padding:4px 10px; display:none; }
    .grp-badge { font-size:10px; font-weight:800; padding:2px 7px; border-radius:6px; border:1px solid rgba(255,255,255,.15); color:#071120; }
    .note-preview { font-size:11px; color:#cbd5e1; background:rgba(15,23,42,.65); border:1px solid #1e3354; border-radius:8px; padding:6px 8px; white-space:pre-wrap; word-break:break-word; }
    .edit-box { background:var(--panel2); border:1px solid #23406b; border-radius:10px; padding:9px; display:flex; flex-direction:column; gap:7px; }
    .edit-box input, .edit-box textarea, .edit-box select { font-size:11px; padding:6px 8px; border-radius:8px; }
    .edit-box textarea { min-height:54px; font-family:inherit; }
    .alert-banner { background:rgba(244,63,94,.14); border:1px solid rgba(244,63,94,.45); border-radius:14px; padding:11px 15px; margin-bottom:14px; display:none; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; font-size:12px; color:#fecdd3; }
    .disk-tag { font-size:10px; color:#94a3b8; font-family:ui-monospace,monospace; }
    .export-row { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:10px; padding-top:10px; border-top:1px solid #162844; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <div>
        <h1>Vantage Play — Portable Profile Manager</h1>
        <div class="sub">
          Everything in one folder: <span id="rootPath" class="mono">./</span>
          · Browser: <span id="browserPath" class="mono">System Chrome</span>
        </div>
      </div>
      <div class="stats">
        <div class="stat"><div class="label">Profiles</div><div class="val" id="statTotal">0</div></div>
        <div class="stat"><div class="label">Signed In</div><div class="val" style="color:#34d399" id="statSigned">0</div></div>
        <div class="stat"><div class="label">Open Now</div><div class="val" style="color:#22d3ee" id="statOpen">0</div></div>
        <div class="stat"><div class="label">Proxies</div><div class="val" style="color:#fbbf24" id="statProxies">0</div></div>
      </div>
    </div>

    <div id="toast" class="toast"></div>

    <div id="legacyBanner" class="banner" style="display:none">
      <div>
        <strong>Existing profiles found in <span id="legacyPath" class="mono"></span></strong> —
        <span id="legacyDetail"></span>. Copy them into this single folder so everything stays together.
      </div>
      <button class="btn-cyan" id="migrateBtn" type="button">Copy Existing Profiles Here</button>
    </div>

    <div id="activeDeadBanner" class="alert-banner">
      <div><strong id="activeDeadText">Active profile proxy offline</strong></div>
      <div class="row">
        <button class="btn-rose" id="showDeadProfilesBtn" type="button" style="padding:6px 10px;font-size:11px">Show Dead Profiles</button>
        <button class="btn-dark" id="recheckActiveBannerBtn" type="button" style="padding:6px 10px;font-size:11px">Re-Check Active</button>
      </div>
    </div>

    <div class="bar">
      <div>
        <label>How many profiles do you want?</label>
        <div class="row" style="flex-wrap:nowrap">
          <input id="countInput" type="number" min="1" max="50" value="10" style="max-width:86px" />
          <button class="btn-cyan" id="saveCountBtn" type="button">Create / Save</button>
          <button class="btn-dark" id="openFolderBtn" type="button">Open Folder</button>
        </div>
        <div class="row" style="margin-top:10px">
          <select id="defaultViewMode" style="max-width:165px;padding:7px 10px;font-size:11px">
            <option value="desktop">Default: Desktop View</option>
            <option value="android">Default: Mobile (Android)</option>
            <option value="iphone">Default: Mobile (iPhone)</option>
          </select>
          <button class="btn-dark" id="clearAllCacheBtn" type="button" style="padding:7px 11px;font-size:11px" title="Clears temporary cache only — all Google/YouTube logins stay safe">Clear All Caches</button>
          <button class="btn-rose" id="closeAllBtn" type="button" style="padding:7px 11px;font-size:11px" title="Closes all open profile browser windows cleanly">Close All Open</button>
        </div>
      </div>

      <div>
        <label>YouTube Video / Live Link to Launch</label>
        <div class="row" style="flex-wrap:nowrap">
          <input id="urlInput" type="text" placeholder="https://www.youtube.com/watch?v=..." />
          <button class="btn-green" id="launchAllBtn" type="button">Launch Signed-In</button>
        </div>
        <div class="row" style="margin-top:10px">
          <select id="savedLinksSelect" style="max-width:220px;padding:6px 9px;font-size:11px">
            <option value="">Load Saved Link Preset...</option>
          </select>
          <button class="btn-dark" id="toggleToolsBtn" type="button" style="padding:6px 11px;font-size:11px">Saved Links &amp; Snippets</button>
          <button class="btn-dark" id="checkDiskBtn" type="button" style="padding:6px 11px;font-size:11px">Check Disk Sizes</button>
        </div>
      </div>
    </div>

    <div class="strip">
      <div class="row" style="gap:10px">
        <span class="mini-label">Window Grid:</span>
        <select id="tileLayoutSelect" class="mini-input">
          <option value="auto">Auto Grid</option>
          <option value="2x2">2×2 Grid</option>
          <option value="3x3">3×3 Grid</option>
          <option value="4x4">4×4 Grid</option>
          <option value="off">Off</option>
        </select>
        <input id="screenWInput" class="mini-input" type="number" min="800" max="7680" value="1920" style="width:68px" title="Screen width in px" />
        <span style="font-size:11px;color:var(--muted)">×</span>
        <input id="screenHInput" class="mini-input" type="number" min="600" max="4320" value="1080" style="width:68px" title="Screen height in px" />
        <span class="mini-label" style="margin-left:6px">Batch Wave:</span>
        <input id="batchSizeInput" class="mini-input" type="number" min="1" max="25" value="5" style="width:52px" title="Profiles launched per wave" />
        <input id="batchDelayInput" class="mini-input" type="number" min="0" max="30" value="2" style="width:50px" title="Pause seconds between waves" />
        <span style="font-size:10px;color:var(--muted)">s</span>
        <button class="btn-dark" id="saveLayoutBtn" type="button" style="padding:6px 10px;font-size:11px">Save</button>
      </div>
      <div class="row" style="gap:8px">
        <span class="mini-label">Auto-Close:</span>
        <input id="timerMinutesInput" class="mini-input" type="number" min="1" max="1440" value="60" style="width:60px" title="Minutes before cleanly closing open browsers" />
        <span style="font-size:10px;color:var(--muted)">min</span>
        <button class="btn-amber" id="startTimerBtn" type="button" style="padding:6px 10px;font-size:11px">Start Timer</button>
        <button class="btn-dark" id="cancelTimerBtn" type="button" style="padding:6px 10px;font-size:11px;display:none">Cancel</button>
        <span id="timerCountdown" class="timer-pill"></span>
      </div>
    </div>

    <div id="toolsDrawer" class="drawer">
      <div class="drawer-box">
        <div class="drawer-title">Saved Link Presets</div>
        <div class="row">
          <input id="newLinkLabel" class="mini-input" type="text" placeholder="Label (e.g. Main Channel)" style="flex:1;min-width:120px" />
          <input id="newLinkUrl" class="mini-input" type="text" placeholder="https://..." style="flex:1.5;min-width:160px" />
          <button class="btn-cyan" id="addLinkBtn" type="button" style="padding:6px 10px;font-size:11px">Save</button>
        </div>
        <div id="savedLinksList" style="display:flex;flex-direction:column;gap:6px;max-height:200px;overflow-y:auto"></div>
      </div>

      <div class="drawer-box">
        <div class="drawer-title">Saved Drafts &amp; Copy Snippets (Manual Copy Only)</div>
        <div class="row">
          <input id="newSnippetLabel" class="mini-input" type="text" placeholder="Draft label" style="flex:1;min-width:120px" />
          <button class="btn-cyan" id="addSnippetBtn" type="button" style="padding:6px 10px;font-size:11px">Save Draft</button>
        </div>
        <textarea id="newSnippetText" placeholder="Save notes or draft text to review and copy manually..." style="min-height:58px;font-family:inherit;font-size:12px"></textarea>
        <div id="snippetsList" style="display:flex;flex-direction:column;gap:6px;max-height:170px;overflow-y:auto"></div>
      </div>
    </div>

    <div class="proxy-panel">
      <div class="proxy-head">
        <div>
          <div class="proxy-title">Proxies &amp; Mixed-File Auto-Detect (HTTP · HTTPS · SOCKS4 · SOCKS5)</div>
          <div class="proxy-note">Import <strong>one mixed file</strong> (<span class="mono">.txt</span> / <span class="mono">.csv</span>) or paste HTTP, HTTPS, SOCKS4 &amp; SOCKS5 together. We detect counts for each type, auto-probe bare <span class="mono">ip:port</span> lines, test alive vs dead &amp; YouTube HTTPS, and let you choose which type to use or rotate.</div>
        </div>
        <div class="row">
          <button class="btn-dark" id="toggleListBtn" type="button">Show Proxy List (0)</button>
          <button class="btn-dark" id="toggleImportBtn" type="button">Hide Box</button>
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

    <div class="filter-bar">
      <div class="row" style="gap:8px;flex:1;min-width:260px">
        <input id="profileSearchInput" class="mini-input" type="text" placeholder="Search name, email, group, note, IP, country..." style="flex:1;min-width:200px;max-width:340px" />
        <button type="button" class="fchip active" data-pfilter="all">All</button>
        <button type="button" class="fchip" data-pfilter="signed_in">Signed In</button>
        <button type="button" class="fchip" data-pfilter="open">Open Now</button>
        <button type="button" class="fchip" data-pfilter="dead_proxy" id="deadFilterChip">Dead Proxy</button>
        <button type="button" class="fchip" data-pfilter="mobile">Mobile View</button>
      </div>
      <div class="row" style="gap:8px">
        <select id="groupFilterSelect" class="mini-input" style="max-width:170px">
          <option value="">All Groups</option>
        </select>
        <button type="button" class="btn-green" id="launchGroupBtn" style="padding:6px 10px;font-size:11px;display:none">Launch Group</button>
        <button type="button" class="btn-rose" id="closeGroupBtn" style="padding:6px 10px;font-size:11px;display:none">Close Group</button>
        <span id="visibleCountLabel" class="disk-tag"></span>
      </div>
    </div>

    <div id="grid" class="grid"></div>

    <div class="info-foot">
      <div><strong>One folder &amp; safe updates:</strong> Profiles (<span class="mono">./profiles/</span>), proxies (<span class="mono">./proxies.json</span>), and state (<span class="mono">./manager-state.json</span>) stay completely separate from <span class="mono">server.mjs</span> — replacing only <span class="mono">server.mjs</span> upgrades your dashboard without touching any signed-in accounts. You can also drop a portable Chrome/Chromium folder into <span class="mono">./chrome/</span>. Note: Chrome encrypts logins with your OS keyring, so moving a folder to a <em>different</em> PC/OS usually requires signing in once again.</div>
      <div id="linuxStoreRow" class="toggle-row" style="display:none">
        <input type="checkbox" id="basicStoreToggle" />
        <label for="basicStoreToggle" style="margin:0;text-transform:none;letter-spacing:0;color:#cbd5e1;font-weight:600;cursor:pointer">
          Linux Portable Login Mode (<span class="mono">--password-store=basic</span>) — helps keep new profiles readable when copied to another Linux PC (less protected on disk; do not toggle on already-signed-in profiles or Chrome will sign them out).
        </label>
      </div>
    </div>
  </div>

  <script>
    let latestState = null;
    let isCheckingAll = false;
    let cancelCheck = false;
    let activeListFilter = 'all'; // 'all' | 'http' | 'https' | 'socks4' | 'socks5' | 'auto' | 'alive' | 'dead'
    let showAskPrompt = false;
    let profileFilterStatus = 'all'; // 'all' | 'signed_in' | 'open' | 'dead_proxy' | 'mobile'
    let profileFilterGroup = '';
    let profileSearchText = '';
    const editingProfiles = new Set();
    let timerInterval = null;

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
        ? '<div class="proxy-note">No saved link presets yet. Add one above to switch links quickly.</div>'
        : links.map(l =>
            '<div class="saved-item">' +
              '<div class="saved-item-main">' +
                '<div class="saved-item-label">' + esc(l.label) + '</div>' +
                '<div class="saved-item-val">' + esc(l.url) + '</div>' +
              '</div>' +
              '<div class="row" style="gap:4px;flex-wrap:nowrap">' +
                '<button type="button" class="btn-dark" data-action="use-link" data-url="' + esc(l.url) + '" style="padding:4px 8px;font-size:10px">Use</button>' +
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
      if (!endsAt || endsAt <= Date.now()) {
        pill.style.display = 'none';
        cancelBtn.style.display = 'none';
        startBtn.style.display = 'inline-block';
        return;
      }
      const remainSec = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      const mm = Math.floor(remainSec / 60);
      const ss = String(remainSec % 60).padStart(2, '0');
      pill.textContent = 'Closing in ' + mm + ':' + ss;
      pill.style.display = 'inline-block';
      cancelBtn.style.display = 'inline-block';
      startBtn.style.display = 'none';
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
        if (profileFilterStatus === 'open' && !p.isOpen) return false;
        if (profileFilterStatus === 'dead_proxy' && !p.isDeadProxy) return false;
        if (profileFilterStatus === 'mobile' && p.effectiveViewMode === 'desktop') return false;
        if (profileFilterGroup && p.group !== profileFilterGroup) return false;
        if (q) {
          const hay = [
            p.name, p.customName, p.displayName, p.email, p.group, p.note,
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

        return '<div class="card ' + esc(p.status) + '">' +
          '<div class="card-head">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<span class="pname">' + esc(p.displayName || p.name) + '</span>' +
              (p.customName ? '<span class="disk-tag">#' + p.index + '</span>' : '') +
              (p.group ? '<span class="grp-badge" style="background:' + esc(p.groupColor || '#22d3ee') + '">' + esc(p.group) + '</span>' : '') +
              '<span class="px-tag" title="Browser view mode">' + esc(viewLabel) + '</span>' +
            '</div>' +
            '<span class="badge b-' + esc(p.status) + '">' + badgeLabel(p.status) + '</span>' +
          '</div>' +
          '<div class="meta">' +
            (p.email ? '<div style="color:#6ee7b7">Account: ' + esc(p.email) + '</div>' : '<div style="color:#94a3b8">Account: not signed in yet</div>') +
            '<div>Proxy: ' + esc(proxyMeta) + '</div>' +
            '<div class="' + locClass + '">' + esc(locText) + '</div>' +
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
            '<button class="btn-cyan" type="button" data-action="launch" data-index="' + p.index + '" data-mode="signin"' + (p.isOpen ? ' disabled' : '') + '>' + (p.isOpen ? 'Open...' : (p.status === 'signed_in' ? 'Open Account' : 'Sign In')) + '</button>' +
            '<button class="btn-green" type="button" data-action="launch" data-index="' + p.index + '" data-mode="watch"' + (p.isOpen ? ' disabled' : '') + '>Watch Video</button>' +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="edit-meta" data-index="' + p.index + '" title="Edit name, group, preset link & notes">✎</button>' +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="check-ip" data-index="' + p.index + '" title="Check exit IP, country & YouTube">IP</button>' +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="swap-proxy" data-index="' + p.index + '" title="Swap to next fastest alive proxy">↻</button>' +
            '<button class="btn-dark" type="button" style="flex:0 0 auto" data-action="clear-cache" data-index="' + p.index + '" title="Clear temporary cache only — keeps login safe">🧹</button>' +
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
        document.getElementById('closeAllBtn').disabled = openN === 0;

        if (!document.activeElement || document.activeElement.id !== 'defaultViewMode') {
          document.getElementById('defaultViewMode').value = data.defaultViewMode || 'desktop';
        }
        if (!document.activeElement || document.activeElement.id !== 'proxyFilterMode') {
          document.getElementById('proxyFilterMode').value = data.proxyFilterMode || 'all_rotate';
        }
        document.getElementById('rotateOnLaunchToggle').checked = Boolean(data.rotateOnLaunch);

        const activeElId = document.activeElement ? document.activeElement.id : '';
        if (activeElId !== 'tileLayoutSelect') document.getElementById('tileLayoutSelect').value = data.tileLayout || 'auto';
        if (activeElId !== 'screenWInput') document.getElementById('screenWInput').value = data.screenWidth || 1920;
        if (activeElId !== 'screenHInput') document.getElementById('screenHInput').value = data.screenHeight || 1080;
        if (activeElId !== 'batchSizeInput') document.getElementById('batchSizeInput').value = data.batchSize || 5;
        if (activeElId !== 'batchDelayInput') document.getElementById('batchDelayInput').value = data.batchDelaySec !== undefined ? data.batchDelaySec : 2;

        const deadBanner = document.getElementById('activeDeadBanner');
        const deadChip = document.getElementById('deadFilterChip');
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

        updateTimerUi(data.autoCloseEndsAt || 0);
        renderSavedLists(data);
        renderGroupControls(data);
        renderProxyStats(data);
        renderGrid(data);
      } catch {}
    }

    document.getElementById('saveCountBtn').addEventListener('click', async () => {
      try {
        const count = Math.max(1, Math.min(50, Number(document.getElementById('countInput').value) || 10));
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

    document.getElementById('launchAllBtn').addEventListener('click', async () => {
      try {
        const url = document.getElementById('urlInput').value.trim();
        if (!url) { showToast('Paste a YouTube video or live link first.', true); return; }
        await api('/api/config', { videoUrl: url });
        const data = await api('/api/launch-signed-in', { videoUrl: url });
        showToast('Launched ' + data.launched + ' signed-in profile(s) through their assigned proxies.');
        await load();
      } catch (e) { showToast(e.message, true); }
    });

    function fmtMb(bytes) {
      return ((Number(bytes) || 0) / (1024 * 1024)).toFixed(1) + ' MB';
    }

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
        showToast('Cleared ' + fmtMb(res.freedBytes) + ' of cache across ' + res.clearedProfiles + ' closed profile(s)' + (res.skippedOpen ? ' (' + res.skippedOpen + ' open skipped)' : '') + ' — all logins kept safe!');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('closeAllBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/close-all', {});
        showToast('Closed ' + res.closed + ' open Chrome window(s). All logins remain saved.');
        await load();
      } catch (err) { showToast(err.message, true); }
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
          await api('/api/launch', { index, mode, videoUrl: url });
          showToast(mode === 'signin'
            ? 'Opened Profile ' + index + ' for sign-in through its assigned proxy. Close the window when done.'
            : 'Opened Profile ' + index + ' to your video through its assigned proxy.');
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
        } else if (action === 'swap-proxy') {
          const res = await api('/api/profile-proxy-swap', { index });
          showToast('Swapped Profile ' + index + ' to ' + res.label + (res.note ? ' — ' + res.note : ''));
          await load();
        } else if (action === 'clear-cache') {
          const res = await api('/api/clear-cache', { index });
          showToast(res.skippedOpen
            ? 'Close Profile ' + index + ' first to clear its temporary cache.'
            : 'Cleared ' + fmtMb(res.freedBytes) + ' of cache on Profile ' + index + ' — login kept safe!', Boolean(res.skippedOpen));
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

    // Saved Links & Snippets Drawer
    document.getElementById('toggleToolsBtn').addEventListener('click', () => {
      document.getElementById('toolsDrawer').classList.toggle('open');
    });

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
        if (action === 'use-link') {
          document.getElementById('urlInput').value = btn.dataset.url;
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

    // Window Tiling & Batch Wave Settings
    document.getElementById('saveLayoutBtn').addEventListener('click', async () => {
      try {
        await api('/api/config', {
          tileLayout: document.getElementById('tileLayoutSelect').value,
          screenWidth: Number(document.getElementById('screenWInput').value) || 1920,
          screenHeight: Number(document.getElementById('screenHInput').value) || 1080,
          batchSize: Number(document.getElementById('batchSizeInput').value) || 5,
          batchDelaySec: Number(document.getElementById('batchDelayInput').value) || 0
        });
        showToast('Saved window grid & batch launch settings.');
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

    document.getElementById('launchGroupBtn').addEventListener('click', async () => {
      if (!profileFilterGroup) return;
      try {
        const url = document.getElementById('urlInput').value.trim();
        const res = await api('/api/launch-signed-in', { group: profileFilterGroup, videoUrl: url });
        showToast('Launched ' + res.launched + ' profile(s) in group "' + profileFilterGroup + '".');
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

    if (req.method === 'POST' && reqUrl === '/api/config') {
      const body = await readJsonBody(req);
      const state = loadState();
      if (body.profileCount !== undefined) {
        state.profileCount = Math.max(1, Math.min(50, Number(body.profileCount) || 10));
        writePerProfileLauncherFiles(state.profileCount);
      }
      if (typeof body.videoUrl === 'string') {
        state.videoUrl = body.videoUrl.trim();
      }
      if (['desktop', 'android', 'iphone'].includes(body.defaultViewMode)) {
        state.defaultViewMode = body.defaultViewMode;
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
      saveState(state);
      sendJson(res, 200, buildProfilesPayload());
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
      const idx = Math.max(1, Math.min(50, Number(body.index) || 1));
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
      const idx = Math.max(1, Math.min(50, Number(body.index) || 1));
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
      const idx = Math.max(1, Math.min(50, Number(body.index) || 1));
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

    if (req.method === 'POST' && reqUrl === '/api/launch') {
      const body = await readJsonBody(req);
      const idx = Math.max(1, Math.min(50, Number(body.index) || 1));
      const mode = body.mode === 'watch' ? 'watch' : 'signin';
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
      sendJson(res, 200, { ok: true, index: idx });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/launch-signed-in') {
      const body = await readJsonBody(req);
      const st = loadState();
      const payload = buildProfilesPayload();
      const filterGroup = typeof body.group === 'string' ? body.group.trim() : '';
      let targets = payload.profiles.filter(p => !p.isOpen);
      if (filterGroup) {
        targets = targets.filter(p => p.group === filterGroup);
      } else {
        targets = targets.filter(p => p.status === 'signed_in');
      }
      if (targets.length === 0) {
        sendJson(res, 400, { error: filterGroup ? ('No closed profiles found in group "' + filterGroup + '".') : 'No signed-in closed profiles yet. Sign into Profile 1, Profile 2, etc. first.' });
        return;
      }
      const batchSize = Math.max(1, Math.min(25, Number(body.batchSize) || st.batchSize || 5));
      const delayMs = Math.max(0, Math.min(30, body.batchDelaySec !== undefined ? Number(body.batchDelaySec) : (st.batchDelaySec || 2))) * 1000;
      let launched = 0;
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        const r = await launchChromeProfile(t.index, 'watch', body.videoUrl, { slotIndex: i, totalSlots: targets.length });
        if (r.ok) launched++;
        if (i < targets.length - 1) {
          const isWaveEnd = ((i + 1) % batchSize === 0);
          await new Promise(r2 => setTimeout(r2, isWaveEnd ? Math.max(700, delayMs) : 450));
        }
      }
      sendJson(res, 200, { ok: true, launched, batchSize });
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
      const idx = Math.max(1, Math.min(50, Number(body.index) || 1));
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
      const idx = Math.max(1, Math.min(50, Number(body.index) || 1));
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
      const idx = Math.max(1, Math.min(50, Number(body.index) || 1));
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
        const idx = Math.max(1, Math.min(50, Number(body.index) || 1));
        const r = clearProfileCacheOnly(idx);
        if (r.skipped) skippedOpen++;
        else { freedBytes += r.freedBytes; clearedProfiles++; }
      }
      sendJson(res, 200, { ok: true, freedBytes, clearedProfiles, skippedOpen });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/api/close-all') {
      const closed = closeAllRunningProfiles();
      sendJson(res, 200, { ok: true, closed });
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
      openDashboardInBrowser(url);
    });
  });

  process.on('SIGINT', () => gracefulExit(0, true));
  process.on('SIGTERM', () => gracefulExit(0, false));
  process.on('exit', removeOwnPidFile);
}
`;
}
