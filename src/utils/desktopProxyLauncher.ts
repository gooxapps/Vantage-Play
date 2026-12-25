import { ProxyItem } from '../types';

export interface LauncherProxyEntry {
  name: string;
  type: 'HTTP' | 'HTTPS' | 'SOCKS4' | 'SOCKS5';
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export function buildDesktopProxyLauncherScript(
  videoUrl: string,
  streamTitle: string,
  proxies: ProxyItem[],
  maxWindows = 10,
  useExistingProfiles = false
): string {
  const cappedWindows = Math.max(1, Math.min(50, maxWindows));
  const usable: LauncherProxyEntry[] = proxies
    .filter(p => p.host && p.port && p.status !== 'offline')
    .slice(0, cappedWindows)
    .map((p, i) => ({
      name: `Viewer_${i + 1}`,
      type: (p.type || 'HTTP') as LauncherProxyEntry['type'],
      host: p.host.trim(),
      port: Number(p.port),
      username: p.username?.trim() || '',
      password: p.password || ''
    }));

  const configJson = JSON.stringify({ videoUrl, streamTitle, maxWindows: cappedWindows, useExistingProfiles, proxies: usable }, null, 2);

  return `#!/usr/bin/env node
/**
 * Vantage Play — Desktop Multi-Proxy Chrome Launcher
 * Stream: ${streamTitle.replace(/\*\//g, '')}
 * Target URL: ${videoUrl}
 *
 * Requirements: Node.js 18+ and Google Chrome / Microsoft Edge installed.
 * Run with: node vantage-live-proxy-launcher.mjs
 */

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const CONFIG = ${configJson};

function findBrowserExecutable() {
  const platform = process.platform;
  const candidates =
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

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return platform === 'win32' ? 'chrome.exe' : 'google-chrome';
}

function connectViaHttpProxy(proxy, targetHost, targetPort, clientSocket, head) {
  const upstream = net.connect(proxy.port, proxy.host, () => {
    const authHeader = proxy.username
      ? \`Proxy-Authorization: Basic \${Buffer.from(\`\${proxy.username}:\${proxy.password || ''}\`).toString('base64')}\\r\\n\`
      : '';
    const target = \`\${targetHost}:\${targetPort}\`;
    upstream.write(\`CONNECT \${target} HTTP/1.1\\r\\nHost: \${target}\\r\\n\${authHeader}Connection: keep-alive\\r\\n\\r\\n\`);
  });

  let headerBuf = Buffer.alloc(0);
  let established = false;

  const onData = (chunk) => {
    if (established) return;
    headerBuf = Buffer.concat([headerBuf, chunk]);
    const idx = headerBuf.indexOf('\\r\\n\\r\\n');
    if (idx === -1) return;

    const headerStr = headerBuf.slice(0, idx).toString('utf8');
    const rest = headerBuf.slice(idx + 4);
    upstream.removeListener('data', onData);

    if (/^HTTP\\/1\\.[01]\\s+200\\b/i.test(headerStr)) {
      established = true;
      clientSocket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
      if (head && head.length) upstream.write(head);
      if (rest.length) clientSocket.write(rest);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    } else {
      clientSocket.end('HTTP/1.1 502 Bad Gateway\\r\\n\\r\\n');
      upstream.destroy();
    }
  };

  upstream.on('data', onData);
  upstream.on('error', () => { try { clientSocket.end('HTTP/1.1 502 Bad Gateway\\r\\n\\r\\n'); } catch {} });
  clientSocket.on('error', () => { try { upstream.destroy(); } catch {} });
}

function connectViaSocks5Proxy(proxy, targetHost, targetPort, clientSocket, head) {
  const upstream = net.connect(proxy.port, proxy.host, () => {
    const hasAuth = Boolean(proxy.username);
    upstream.write(Buffer.from(hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]));
  });

  let stage = 'greeting';
  let buf = Buffer.alloc(0);

  const sendConnectReq = () => {
    stage = 'connect';
    const hostBuf = Buffer.from(targetHost, 'utf8');
    const req = Buffer.alloc(7 + hostBuf.length);
    req[0] = 0x05;
    req[1] = 0x01;
    req[2] = 0x00;
    req[3] = 0x03;
    req[4] = hostBuf.length;
    hostBuf.copy(req, 5);
    req.writeUInt16BE(Number(targetPort) || 443, 5 + hostBuf.length);
    upstream.write(req);
  };

  const onData = (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (stage === 'greeting') {
      if (buf.length < 2) return;
      const method = buf[1];
      buf = buf.slice(2);
      if (method === 0x02) {
        stage = 'auth';
        const u = Buffer.from(proxy.username || '', 'utf8');
        const p = Buffer.from(proxy.password || '', 'utf8');
        const auth = Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]);
        upstream.write(auth);
      } else if (method === 0x00) {
        sendConnectReq();
      } else {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\\r\\n\\r\\n');
        upstream.destroy();
      }
      return;
    }

    if (stage === 'auth') {
      if (buf.length < 2) return;
      const status = buf[1];
      buf = buf.slice(2);
      if (status !== 0x00) {
        clientSocket.end('HTTP/1.1 407 Proxy Auth Failed\\r\\n\\r\\n');
        upstream.destroy();
        return;
      }
      sendConnectReq();
      return;
    }

    if (stage === 'connect') {
      if (buf.length < 4) return;
      const rep = buf[1];
      const atyp = buf[3];
      let expectedLen = 10;
      if (atyp === 0x01) expectedLen = 10;
      else if (atyp === 0x03) {
        if (buf.length < 5) return;
        expectedLen = 5 + buf[4] + 2;
      } else if (atyp === 0x04) expectedLen = 22;
      if (buf.length < expectedLen) return;

      const rest = buf.slice(expectedLen);
      upstream.removeListener('data', onData);
      if (rep === 0x00) {
        clientSocket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
        if (head && head.length) upstream.write(head);
        if (rest.length) clientSocket.write(rest);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      } else {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\\r\\n\\r\\n');
        upstream.destroy();
      }
    }
  };

  upstream.on('data', onData);
  upstream.on('error', () => { try { clientSocket.end('HTTP/1.1 502 Bad Gateway\\r\\n\\r\\n'); } catch {} });
  clientSocket.on('error', () => { try { upstream.destroy(); } catch {} });
}

function startLocalProxyBridge(proxy) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.writeHead(400);
      res.end('Use HTTPS CONNECT via this local proxy relay.');
    });

    server.on('connect', (req, clientSocket, head) => {
      const [host, portStr] = (req.url || '').split(':');
      const port = Number(portStr) || 443;
      if (proxy.type === 'SOCKS5') {
        connectViaSocks5Proxy(proxy, host, port, clientSocket, head);
      } else {
        connectViaHttpProxy(proxy, host, port, clientSocket, head);
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function findSystemChromeUserDataDir() {
  const platform = process.platform;
  const candidates =
    platform === 'win32'
      ? [
          path.join(process.env['LOCALAPPDATA'] || '', 'Google\\\\Chrome\\\\User Data'),
          path.join(process.env['LOCALAPPDATA'] || '', 'Microsoft\\\\Edge\\\\User Data')
        ]
      : platform === 'darwin'
      ? [
          path.join(os.homedir(), 'Library/Application Support/Google/Chrome'),
          path.join(os.homedir(), 'Library/Application Support/Microsoft Edge')
        ]
      : [
          path.join(os.homedir(), '.config/google-chrome'),
          path.join(os.homedir(), '.config/chromium'),
          path.join(os.homedir(), '.config/google-chrome-beta')
        ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return null;
}

function listExistingChromeProfiles(userDataDir) {
  if (!userDataDir || !fs.existsSync(userDataDir)) return ['Default'];
  const entries = fs.readdirSync(userDataDir, { withFileTypes: true });
  const profiles = entries
    .filter(e => e.isDirectory() && (e.name === 'Default' || /^Profile \\d+$/i.test(e.name)))
    .map(e => e.name)
    .sort((a, b) => {
      if (a === 'Default') return -1;
      if (b === 'Default') return 1;
      const numA = parseInt(a.replace(/\\D+/g, ''), 10) || 0;
      const numB = parseInt(b.replace(/\\D+/g, ''), 10) || 0;
      return numA - numB;
    });
  return profiles.length > 0 ? profiles : ['Default'];
}

async function main() {
  const browserBin = findBrowserExecutable();
  const useExisting = Boolean(CONFIG.useExistingProfiles || process.argv.includes('--existing'));
  console.log(\`[Vantage Play] Browser: \${browserBin}\`);

  if (useExisting) {
    const sysDir = findSystemChromeUserDataDir();
    const allProfiles = listExistingChromeProfiles(sysDir);
    const chosen = allProfiles.slice(0, CONFIG.maxWindows || allProfiles.length);
    console.log(\`[Vantage Play] Opening \${chosen.length} existing logged-in Chrome profile(s) from: \${sysDir || 'default'}\`);
    for (let i = 0; i < chosen.length; i++) {
      const prof = chosen[i];
      console.log(\`  -> [\${i + 1}/\${chosen.length}] Profile "\${prof}" -> \${CONFIG.videoUrl}\`);
      const child = spawn(
        browserBin,
        [
          \`--profile-directory=\${prof}\`,
          '--new-window',
          '--autoplay-policy=no-user-gesture-required',
          CONFIG.videoUrl
        ],
        { stdio: 'ignore', detached: true }
      );
      child.unref();
      await new Promise(r => setTimeout(r, 800));
    }
    console.log('\\nAll existing Chrome profiles launched straight to your video! (No pasting required)');
    return;
  }

  console.log(\`[Vantage Play] Launching \${CONFIG.proxies.length} isolated proxy browser window(s) for \${CONFIG.videoUrl}\`);

  if (CONFIG.proxies.length === 0) {
    console.error('No online proxies found in Proxy Manager.');
    process.exit(1);
  }

  const profileRoot = path.join(os.homedir(), '.vantage-live-profiles');
  fs.mkdirSync(profileRoot, { recursive: true });
  console.log(\`[Vantage Play] Persistent Profiles: \${profileRoot}\`);

  const relays = [];
  const children = [];

  for (let i = 0; i < CONFIG.proxies.length; i++) {
    const proxy = CONFIG.proxies[i];
    const profileDir = path.join(profileRoot, \`profile_\${i + 1}\`);
    let proxyFlag = '';

    if (proxy.type === 'SOCKS4' && !proxy.username) {
      proxyFlag = \`socks4://\${proxy.host}:\${proxy.port}\`;
    } else if (proxy.type === 'SOCKS5' && !proxy.username) {
      proxyFlag = \`socks5://\${proxy.host}:\${proxy.port}\`;
    } else if ((proxy.type === 'HTTP' || proxy.type === 'HTTPS') && !proxy.username) {
      proxyFlag = \`http://\${proxy.host}:\${proxy.port}\`;
    } else {
      const relay = await startLocalProxyBridge(proxy);
      relays.push(relay.server);
      proxyFlag = \`http://127.0.0.1:\${relay.port}\`;
    }

    const args = [
      \`--user-data-dir=\${profileDir}\`,
      \`--proxy-server=\${proxyFlag}\`,
      '--no-first-run',
      '--no-default-browser-check',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=480,360',
      CONFIG.videoUrl
    ];

    console.log(\`  -> [\${i + 1}/\${CONFIG.proxies.length}] \${proxy.name}: \${proxy.type} \${proxy.host}:\${proxy.port} (via \${proxyFlag})\`);
    const child = spawn(browserBin, args, { stdio: 'ignore', detached: false });
    children.push(child);

    // Slight stagger so windows boot cleanly
    await new Promise(r => setTimeout(r, 900));
  }

  console.log('\\nAll proxy browser windows are running! Press Ctrl+C in this terminal to stop all relays.');

  process.on('SIGINT', () => {
    for (const c of children) { try { c.kill(); } catch {} }
    for (const s of relays) { try { s.close(); } catch {} }
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;
}
