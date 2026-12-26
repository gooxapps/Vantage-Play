import express from 'express';
import fs from 'fs';
import net from 'net';
import path from 'path';
import tls from 'tls';
import { buildProfileManagerServerScript, type ProfileManagerProxy } from './profileManagerTemplate.ts';

function parseYouTubeChannelQuery(input: string): string {
  let cleaned = input.trim();
  if (!cleaned) return '';

  if (cleaned.includes('youtube.com') || cleaned.includes('youtu.be')) {
    try {
      cleaned = cleaned.split('?')[0];
      if (cleaned.endsWith('/')) cleaned = cleaned.slice(0, -1);

      const parts = cleaned.split('/');
      for (const part of parts) {
        if (part.startsWith('@')) {
          return part;
        }
      }

      const channelIdx = parts.findIndex(p => p === 'channel' || p === 'c' || p === 'user');
      if (channelIdx !== -1 && parts[channelIdx + 1]) {
        const val = parts[channelIdx + 1];
        if (val.startsWith('UC')) return val;
        return `@${val.replace('@', '')}`;
      }

      const subpages = ['shorts', 'videos', 'live', 'streams', 'featured', 'playlists', 'about'];
      const lastPart = parts[parts.length - 1];
      if (subpages.includes(lastPart.toLowerCase()) && parts.length > 1) {
        const parentPart = parts[parts.length - 2];
        if (parentPart.startsWith('@') || parentPart.startsWith('UC')) {
          return parentPart;
        }
        return `@${parentPart.replace('@', '')}`;
      }

      if (lastPart.startsWith('@') || lastPart.startsWith('UC')) {
        return lastPart;
      }
      return `@${lastPart.replace('@', '')}`;
    } catch {
      return cleaned;
    }
  }

  return cleaned.startsWith('@') || cleaned.startsWith('UC') ? cleaned : `@${cleaned}`;
}

type DetectedProxyType = 'HTTP' | 'HTTPS' | 'SOCKS4' | 'SOCKS5';

async function probeSocks5(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok: boolean) => {
      if (!done) {
        done = true;
        socket.destroy();
        resolve(ok);
      }
    };
    socket.setTimeout(1400);
    socket.on('connect', () => {
      // Greeting: VER=5, NMETHODS=2, NO_AUTH=0, USERPASS=2
      socket.write(Buffer.from([0x05, 0x02, 0x00, 0x02]));
    });
    socket.on('data', (chunk) => {
      finish(chunk.length >= 2 && chunk[0] === 0x05);
    });
    socket.on('timeout', () => finish(false));
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(false));
    try {
      socket.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

async function probeSocks4(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok: boolean) => {
      if (!done) {
        done = true;
        socket.destroy();
        resolve(ok);
      }
    };
    socket.setTimeout(1400);
    socket.on('connect', () => {
      // SOCKS4 CONNECT probe to 1.1.1.1:80
      socket.write(Buffer.from([0x04, 0x01, 0x00, 0x50, 0x01, 0x01, 0x01, 0x01, 0x00]));
    });
    socket.on('data', (chunk) => {
      finish(chunk.length >= 2 && chunk[0] === 0x00 && chunk[1] >= 0x5a && chunk[1] <= 0x5d);
    });
    socket.on('timeout', () => finish(false));
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(false));
    try {
      socket.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

async function probePlainHttp(host: string, port: number, username?: string, password?: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok: boolean) => {
      if (!done) {
        done = true;
        socket.destroy();
        resolve(ok);
      }
    };
    socket.setTimeout(1500);
    socket.on('connect', () => {
      let req = 'CONNECT www.youtube.com:443 HTTP/1.1\r\nHost: www.youtube.com:443\r\n';
      if (username) {
        const creds = Buffer.from(`${username}:${password || ''}`).toString('base64');
        req += `Proxy-Authorization: Basic ${creds}\r\n`;
      }
      req += '\r\n';
      socket.write(req);
    });
    socket.on('data', (chunk) => {
      const text = chunk.toString('utf8', 0, Math.min(chunk.length, 32));
      finish(/^HTTP\/1\.[01]\s+\d{3}/i.test(text) || /^HTTP\/2\s+/i.test(text));
    });
    socket.on('timeout', () => finish(false));
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(false));
    try {
      socket.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

async function probeHttpsTls(host: string, port: number, username?: string, password?: string): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    let socket: tls.TLSSocket | null = null;
    const finish = (ok: boolean) => {
      if (!done) {
        done = true;
        try { socket?.destroy(); } catch {}
        resolve(ok);
      }
    };
    try {
      socket = tls.connect({ host, port, rejectUnauthorized: false, servername: host }, () => {
        let req = 'CONNECT www.youtube.com:443 HTTP/1.1\r\nHost: www.youtube.com:443\r\n';
        if (username) {
          const creds = Buffer.from(`${username}:${password || ''}`).toString('base64');
          req += `Proxy-Authorization: Basic ${creds}\r\n`;
        }
        req += '\r\n';
        socket?.write(req);
      });
      socket.setTimeout(1600);
      socket.on('data', (chunk) => {
        const text = chunk.toString('utf8', 0, Math.min(chunk.length, 32));
        finish(/^HTTP\/1\.[01]\s+\d{3}/i.test(text) || /^HTTP\/2\s+/i.test(text));
      });
      socket.on('timeout', () => finish(false));
      socket.on('error', () => finish(false));
      socket.on('close', () => finish(false));
    } catch {
      finish(false);
    }
  });
}

function inferProxyTypeFromPort(port: number): DetectedProxyType {
  if ([1080, 1081, 9050, 9150, 10808, 10809].includes(port)) return 'SOCKS5';
  if ([4145, 4153].includes(port)) return 'SOCKS4';
  if ([443, 8443].includes(port)) return 'HTTPS';
  return 'HTTP';
}

async function detectProxyProtocol(
  host: string,
  port: number,
  username?: string,
  password?: string
): Promise<{ detectedType: DetectedProxyType; detectionMethod: 'handshake' | 'port-hint' }> {
  const [isHttp, isHttps, isSocks5, isSocks4] = await Promise.all([
    probePlainHttp(host, port, username, password),
    probeHttpsTls(host, port, username, password),
    probeSocks5(host, port),
    probeSocks4(host, port)
  ]);

  if (isHttps && !isHttp) return { detectedType: 'HTTPS', detectionMethod: 'handshake' };
  if (isSocks5 && !isHttp) return { detectedType: 'SOCKS5', detectionMethod: 'handshake' };
  if (isSocks4 && !isHttp && !isSocks5) return { detectedType: 'SOCKS4', detectionMethod: 'handshake' };
  if (isHttp && isSocks5) {
    // Dual-protocol proxy: prefer SOCKS5 on known SOCKS ports, otherwise HTTP
    const portHint = inferProxyTypeFromPort(port);
    return { detectedType: portHint === 'SOCKS5' ? 'SOCKS5' : 'HTTP', detectionMethod: 'handshake' };
  }
  if (isHttp) return { detectedType: 'HTTP', detectionMethod: 'handshake' };
  if (isHttps) return { detectedType: 'HTTPS', detectionMethod: 'handshake' };
  if (isSocks5) return { detectedType: 'SOCKS5', detectionMethod: 'handshake' };
  if (isSocks4) return { detectedType: 'SOCKS4', detectionMethod: 'handshake' };

  return { detectedType: inferProxyTypeFromPort(port), detectionMethod: 'port-hint' };
}

async function testProxySingle(host: string, portStr: string | number, username?: string, password?: string) {
  const port = typeof portStr === 'number' ? portStr : parseInt(portStr, 10);
  if (isNaN(port) || port < 1 || port > 65535) {
    return { online: false, latencyMs: 0, error: 'Invalid port', detectedType: 'HTTP' as DetectedProxyType, detectionMethod: 'port-hint' as const };
  }

  const startTime = Date.now();

  const socketCheck = new Promise<{ online: boolean; latencyMs: number; error?: string }>((resolve) => {
    const socket = new net.Socket();
    let finished = false;

    socket.setTimeout(2200);

    socket.on('connect', () => {
      if (!finished) {
        finished = true;
        const latency = Date.now() - startTime;
        socket.destroy();
        resolve({ online: true, latencyMs: latency });
      }
    });

    socket.on('timeout', () => {
      if (!finished) {
        finished = true;
        socket.destroy();
        resolve({ online: false, latencyMs: 2200, error: 'Connection timed out (2.2s)' });
      }
    });

    socket.on('error', (err) => {
      if (!finished) {
        finished = true;
        socket.destroy();
        resolve({ online: false, latencyMs: Date.now() - startTime, error: err.message || 'Connection refused' });
      }
    });

    try {
      socket.connect(port, host);
    } catch (e: any) {
      if (!finished) {
        finished = true;
        resolve({ online: false, latencyMs: Date.now() - startTime, error: e.message });
      }
    }
  });

  const connResult = await socketCheck;

  const protocolPromise = connResult.online
    ? detectProxyProtocol(host, port, username, password)
    : Promise.resolve({ detectedType: inferProxyTypeFromPort(port), detectionMethod: 'port-hint' as const });

  let geo = {
    country: 'United States',
    countryCode: 'US',
    city: 'New York',
    isp: 'DataCenter Host'
  };

  try {
    const geoRes = await fetch(`http://ip-api.com/json/${host}?fields=status,country,countryCode,city,isp`, {
      signal: AbortSignal.timeout(1500)
    });
    if (geoRes.ok) {
      const data = await geoRes.json();
      if (data && data.status === 'success') {
        geo.country = data.country || geo.country;
        geo.countryCode = data.countryCode || geo.countryCode;
        geo.city = data.city || geo.city;
        geo.isp = data.isp || geo.isp;
      }
    }
  } catch {
    if (host.startsWith('2.57.')) geo = { country: 'United Kingdom', countryCode: 'GB', city: 'London', isp: 'Webshare EU' };
    else if (host.startsWith('45.38.')) geo = { country: 'United States', countryCode: 'US', city: 'New York', isp: 'Webshare US' };
    else if (host.startsWith('198.23.')) geo = { country: 'United States', countryCode: 'US', city: 'Chicago', isp: 'Webshare US' };
    else if (host.startsWith('38.154.')) geo = { country: 'United States', countryCode: 'US', city: 'Los Angeles', isp: 'Webshare US' };
    else if (host.startsWith('198.46.')) geo = { country: 'United States', countryCode: 'US', city: 'Dallas', isp: 'Webshare US' };
    else if (host.startsWith('64.137.')) geo = { country: 'United States', countryCode: 'US', city: 'Miami', isp: 'Webshare US' };
  }

  const protocolInfo = await protocolPromise;

  return {
    host,
    port,
    online: connResult.online,
    latencyMs: connResult.latencyMs,
    error: connResult.error,
    detectedType: protocolInfo.detectedType,
    detectionMethod: protocolInfo.detectionMethod,
    country: geo.country,
    countryCode: geo.countryCode,
    city: geo.city,
    isp: geo.isp,
    checkedAt: new Date().toISOString()
  };
}

function readCookieKey(req: express.Request): string {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return '';
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const name = pair.slice(0, idx).trim();
    if (name === 'vp_yt_key') {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return '';
      }
    }
  }
  return '';
}

export function createApiApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  let serverYoutubeApiKey = process.env.YOUTUBE_API_KEY || '';

  const resolveYoutubeApiKey = (req: express.Request): string => {
    return (process.env.YOUTUBE_API_KEY || '').trim() || readCookieKey(req) || serverYoutubeApiKey;
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'vantage-play-api' });
  });

  app.post('/api/youtube/config', (req, res) => {
    const { apiKey } = req.body || {};
    if (typeof apiKey === 'string') {
      const cleaned = apiKey.trim();
      serverYoutubeApiKey = cleaned;
      const isSecure = req.headers['x-forwarded-proto'] === 'https' || req.secure;
      const cookieFlags = isSecure
        ? 'HttpOnly; SameSite=None; Secure; Path=/; Max-Age=2592000'
        : 'HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000';
      res.setHeader('Set-Cookie', `vp_yt_key=${encodeURIComponent(cleaned)}; ${cookieFlags}`);
      res.json({ success: true, message: 'API key configured successfully on server.' });
    } else {
      res.status(400).json({ success: false, error: 'Invalid API key format.' });
    }
  });

  app.get('/api/youtube/config', (req, res) => {
    const activeKey = resolveYoutubeApiKey(req);
    res.json({
      configured: activeKey.length > 0,
      maskedKey: activeKey ? `••••••••${activeKey.slice(-4)}` : null
    });
  });

  app.get('/api/youtube/channel', async (req, res) => {
    const rawQuery = ((req.query.q as string) || '').trim();
    if (!rawQuery) {
      return res.status(400).json({ error: 'Channel query is required.' });
    }

    const activeKey = resolveYoutubeApiKey(req);
    if (!activeKey) {
      return res.status(400).json({
        error: 'YouTube API key is not configured. Please enter your valid YouTube Data API v3 key in Settings.'
      });
    }

    const query = parseYouTubeChannelQuery(rawQuery);

    try {
      const hasSpaces = /\s/.test(rawQuery) && !rawQuery.includes('youtube.com') && !rawQuery.includes('youtu.be');
      let item: any = null;

      if (!hasSpaces) {
        let apiParam = '';
        if (query.startsWith('UC') && query.length === 24) {
          apiParam = `id=${query}`;
        } else if (query.startsWith('@')) {
          apiParam = `forHandle=${encodeURIComponent(query)}`;
        } else {
          apiParam = `forHandle=${encodeURIComponent(`@${query.replace('@', '')}`)}`;
        }

        const channelUrl = `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&${apiParam}&key=${activeKey}`;
        const response = await fetch(channelUrl);
        const data = await response.json();

        if (!response.ok) {
          return res.status(response.status).json({
            error: data.error?.message || 'Failed to fetch channel from YouTube API.'
          });
        }
        item = data.items?.[0] || null;
      }

      // Fallback: search by channel display name (e.g. "Pope's house Studio")
      if (!item) {
        const cleanSearchTerm = rawQuery.replace(/^@/, '');
        const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=channel&q=${encodeURIComponent(cleanSearchTerm)}&maxResults=1&key=${activeKey}`;
        const searchRes = await fetch(searchUrl);
        const searchData = await searchRes.json();

        if (!searchRes.ok) {
          return res.status(searchRes.status).json({
            error: searchData.error?.message || 'Failed to search channel from YouTube API.'
          });
        }

        const foundChannelId = searchData.items?.[0]?.id?.channelId || searchData.items?.[0]?.snippet?.channelId;
        if (foundChannelId) {
          const byIdRes = await fetch(
            `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&id=${encodeURIComponent(foundChannelId)}&key=${activeKey}`
          );
          const byIdData = await byIdRes.json();
          if (byIdRes.ok && byIdData.items?.[0]) {
            item = byIdData.items[0];
          }
        }
      }

      if (!item) {
        return res.status(404).json({ error: `Channel not found for query "${rawQuery}". Please verify the channel name, @handle, or URL.` });
      }
      res.json({
        mock: false,
        channel: {
          id: item.id,
          title: item.snippet.title,
          description: item.snippet.description,
          customUrl: item.snippet.customUrl || rawQuery,
          subscriberCount: item.statistics.subscriberCount ? Number(item.statistics.subscriberCount).toLocaleString() : 'Public',
          videoCount: item.statistics.videoCount || '0',
          viewCount: item.statistics.viewCount ? Number(item.statistics.viewCount) : 0,
          uploadsPlaylistId: item.contentDetails.relatedPlaylists.uploads,
          availability: 'Available',
          lastSynced: new Date().toISOString()
        }
      });
    } catch (err: any) {
      console.error('YouTube API channel fetch error:', err);
      res.status(500).json({ error: err.message || 'Internal server error during channel discovery.' });
    }
  });

  app.get('/api/youtube/videos', async (req, res) => {
    const playlistId = req.query.playlistId as string;
    const pageToken = (req.query.pageToken as string) || '';

    if (!playlistId) {
      return res.status(400).json({ error: 'Playlist ID is required.' });
    }

    const activeKey = resolveYoutubeApiKey(req);
    if (!activeKey) {
      return res.status(400).json({ error: 'YouTube API key is not configured.' });
    }

    try {
      const allVideoIds: string[] = [];
      let currentToken = pageToken;
      let pagesFetched = 0;
      const maxPages = pageToken ? 1 : 4; // Up to 200 videos automatically on initial channel load
      let lastNextPageToken: string | null = null;

      while (pagesFetched < maxPages) {
        const playlistUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&maxResults=50&playlistId=${playlistId}${currentToken ? `&pageToken=${currentToken}` : ''}&key=${activeKey}`;
        const plResponse = await fetch(playlistUrl);
        const plData = await plResponse.json();

        if (!plResponse.ok) {
          return res.status(plResponse.status).json({ error: plData.error?.message || 'Failed to fetch playlist items.' });
        }

        const items = plData.items || [];
        const pageIds = items.map((item: any) => item.contentDetails?.videoId).filter(Boolean);
        allVideoIds.push(...pageIds);
        lastNextPageToken = plData.nextPageToken || null;
        pagesFetched += 1;

        if (!lastNextPageToken) break;
        currentToken = lastNextPageToken;
      }

      if (allVideoIds.length === 0) {
        return res.json({ mock: false, videos: [], nextPageToken: null });
      }

      // Fetch full details in chunks of 50 (YouTube videos endpoint max)
      const detailItems: any[] = [];
      for (let i = 0; i < allVideoIds.length; i += 50) {
        const chunk = allVideoIds.slice(i, i + 50);
        const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,status,statistics&id=${chunk.join(',')}&key=${activeKey}`;
        const vResponse = await fetch(detailsUrl);
        const vData = await vResponse.json();
        if (vResponse.ok && Array.isArray(vData.items)) {
          detailItems.push(...vData.items);
        }
      }

      const videos = detailItems.map((v: any) => {
        const durationIso = v.contentDetails.duration || 'PT0S';
        const match = durationIso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
        const hours = parseInt(match?.[1] || '0', 10);
        const minutes = parseInt(match?.[2] || '0', 10);
        const seconds = parseInt(match?.[3] || '0', 10);
        const totalSecs = hours * 3600 + minutes * 60 + seconds;
        const formattedDuration = [
          hours > 0 ? String(hours).padStart(2, '0') : null,
          String(minutes).padStart(2, '0'),
          String(seconds).padStart(2, '0')
        ].filter(Boolean).join(':');

        const isShort = totalSecs <= 60;
        const isLive = v.snippet.liveBroadcastContent === 'closed' || v.snippet.title.toLowerCase().includes('live');
        const category = isShort ? 'Short' : isLive ? 'Livestream Recording' : 'Video';

        return {
          id: `v_${v.id}`,
          title: v.snippet.title,
          videoId: v.id,
          duration: formattedDuration.length === 5 ? `00:${formattedDuration}` : formattedDuration,
          durationSeconds: totalSecs,
          publicationDate: v.snippet.publishedAt ? v.snippet.publishedAt.split('T')[0] : '2025-01-01',
          category,
          availability:
            v.status?.embeddable === false
              ? 'Embed Disabled'
              : v.status?.uploadStatus === 'processed'
              ? 'Available'
              : 'Unavailable',
          included: v.status?.embeddable !== false,
          channelName: v.snippet.channelTitle || 'YouTube Channel',
          viewCount: v.statistics?.viewCount ? Number(v.statistics.viewCount) : 0
        };
      });

      res.json({
        mock: false,
        videos,
        nextPageToken: lastNextPageToken
      });
    } catch (err: any) {
      console.error('YouTube API video fetch error:', err);
      res.status(500).json({ error: err.message || 'Internal server error during video discovery.' });
    }
  });

  const extractYouTubeVideoId = (rawInput: string): string => {
    const trimmed = (rawInput || '').trim();
    if (!trimmed) return '';
    if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;

    try {
      const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const u = new URL(normalizedUrl);
      const host = u.hostname.toLowerCase();
      if (host.includes('youtu.be')) {
        const seg = u.pathname.replace(/^\/+/, '').split('/')[0];
        if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
      }
      if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
        const vParam = u.searchParams.get('v');
        if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;
        const parts = u.pathname.split('/').filter(Boolean);
        const typeIdx = parts.findIndex(p => ['shorts', 'live', 'embed', 'v'].includes(p.toLowerCase()));
        if (typeIdx !== -1 && parts[typeIdx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[typeIdx + 1])) {
          return parts[typeIdx + 1];
        }
      }
    } catch {
      // Fallback regex extraction below
    }

    const regexMatch = trimmed.match(/(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([a-zA-Z0-9_-]{11})/);
    return regexMatch?.[1] || '';
  };

  // Resolve channel live URLs like https://www.youtube.com/@handle/live or /channel/UC.../live
  const resolveChannelLiveVideoId = async (rawInput: string): Promise<string> => {
    const trimmed = (rawInput || '').trim();
    if (!trimmed || !/youtube\.com/i.test(trimmed)) return '';
    try {
      const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const u = new URL(normalizedUrl);
      if (!/\/live\/?$/i.test(u.pathname)) return '';
      const resp = await fetch(normalizedUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9'
        },
        redirect: 'follow'
      });
      if (!resp.ok) return '';
      const html = await resp.text();
      const canonicalMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']https?:\/\/(?:www\.)?youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})["']/i);
      if (canonicalMatch?.[1]) return canonicalMatch[1];
      const videoIdMatch = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
      return videoIdMatch?.[1] || '';
    } catch {
      return '';
    }
  };

  app.get('/api/youtube/video', async (req, res) => {
    const rawUrl = ((req.query.url as string) || (req.query.v as string) || (req.query.q as string) || '').trim();
    let videoId = extractYouTubeVideoId(rawUrl);

    if (!videoId) {
      videoId = await resolveChannelLiveVideoId(rawUrl);
    }

    if (!videoId) {
      return res.status(400).json({ error: 'Invalid YouTube link or ID. Paste a YouTube live stream link, /watch?v=..., /live/..., /@channel/live, or 11-character video ID.' });
    }

    const activeKey = resolveYoutubeApiKey(req);

    try {
      if (activeKey) {
        const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,status,statistics,liveStreamingDetails&id=${encodeURIComponent(videoId)}&key=${activeKey}`;
        const vResponse = await fetch(detailsUrl);
        const vData = await vResponse.json();

        if (!vResponse.ok) {
          return res.status(vResponse.status).json({ error: vData.error?.message || 'Failed to fetch video from YouTube API.' });
        }

        const v = vData.items?.[0];
        if (!v) {
          return res.status(404).json({ error: `YouTube video "${videoId}" was not found or is private.` });
        }

        const durationIso = v.contentDetails?.duration || 'PT0S';
        const match = durationIso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
        const hours = parseInt(match?.[1] || '0', 10);
        const minutes = parseInt(match?.[2] || '0', 10);
        const seconds = parseInt(match?.[3] || '0', 10);
        const totalSecs = hours * 3600 + minutes * 60 + seconds;
        const formattedDuration = [
          hours > 0 ? String(hours).padStart(2, '0') : null,
          String(minutes).padStart(2, '0'),
          String(seconds).padStart(2, '0')
        ].filter(Boolean).join(':');

        const broadcastState = (v.snippet?.liveBroadcastContent || 'none') as 'live' | 'upcoming' | 'none';
        const isShort = broadcastState === 'none' && totalSecs > 0 && totalSecs <= 60;
        const isLive = broadcastState === 'live' || broadcastState === 'upcoming' || Boolean(v.liveStreamingDetails?.actualStartTime);
        const category = isShort ? 'Short' : isLive ? 'Livestream Recording' : 'Video';
        const embedAllowed = v.status?.embeddable !== false;
        const streamPlayableStatus =
          v.status?.uploadStatus === 'processed' || broadcastState === 'live' || broadcastState === 'upcoming';
        const availability =
          !embedAllowed
            ? 'Embed Disabled'
            : streamPlayableStatus
            ? 'Available'
            : 'Unavailable';

        return res.json({
          video: {
            id: `v_${v.id}`,
            title: v.snippet?.title || `YouTube Video (${videoId})`,
            videoId: v.id,
            duration: broadcastState === 'live' ? 'LIVE' : formattedDuration.length === 5 ? `00:${formattedDuration}` : formattedDuration || '00:00',
            durationSeconds: totalSecs,
            publicationDate: v.snippet?.publishedAt ? v.snippet.publishedAt.split('T')[0] : new Date().toISOString().split('T')[0],
            category,
            availability,
            included: embedAllowed,
            channelName: v.snippet?.channelTitle || 'Live Stream',
            channelId: v.snippet?.channelId || undefined,
            viewCount: v.statistics?.viewCount ? Number(v.statistics.viewCount) : 0,
            liveBroadcastContent: broadcastState,
            concurrentViewers: v.liveStreamingDetails?.concurrentViewers ? Number(v.liveStreamingDetails.concurrentViewers) : undefined
          }
        });
      }

      // Fallback via YouTube oEmbed when API key isn't configured
      const oembedRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`);
      if (oembedRes.ok) {
        const meta = await oembedRes.json();
        const looksLive = /\/live(\/|$)/i.test(rawUrl);
        return res.json({
          video: {
            id: `v_${videoId}`,
            title: meta.title || `YouTube Video (${videoId})`,
            videoId,
            duration: looksLive ? 'LIVE' : '--:--',
            durationSeconds: 0,
            publicationDate: new Date().toISOString().split('T')[0],
            category: rawUrl.includes('/shorts/') ? 'Short' : looksLive ? 'Livestream Recording' : 'Video',
            availability: 'Available',
            included: true,
            channelName: meta.author_name || 'Live Stream',
            viewCount: 0,
            liveBroadcastContent: looksLive ? 'live' : 'none'
          }
        });
      }

      if (oembedRes.status === 401 || oembedRes.status === 403) {
        return res.json({
          video: {
            id: `v_${videoId}`,
            title: `YouTube Video (${videoId})`,
            videoId,
            duration: '--:--',
            durationSeconds: 0,
            publicationDate: new Date().toISOString().split('T')[0],
            category: rawUrl.includes('/shorts/') ? 'Short' : 'Video',
            availability: 'Embed Disabled',
            included: false,
            channelName: 'Live Stream',
            viewCount: 0
          }
        });
      }

      if (oembedRes.status === 404) {
        return res.status(404).json({ error: `YouTube video "${videoId}" was not found or is private.` });
      }

      return res.status(oembedRes.status >= 400 ? oembedRes.status : 502).json({
        error: `Could not verify embed availability for video "${videoId}" (YouTube returned status ${oembedRes.status}).`
      });
    } catch (err: any) {
      console.error('YouTube single video lookup error:', err);
      res.status(500).json({ error: err.message || 'Failed to resolve YouTube video link.' });
    }
  });

  app.get('/api/youtube/live-stats', async (req, res) => {
    const rawId = ((req.query.videoId as string) || '').trim();
    const videoId = extractYouTubeVideoId(rawId);
    if (!videoId) {
      return res.status(400).json({ error: 'Valid videoId is required.' });
    }
    const activeKey = resolveYoutubeApiKey(req);
    if (!activeKey) {
      return res.json({
        videoId,
        hasApiKey: false
      });
    }
    try {
      const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,liveStreamingDetails,statistics&id=${encodeURIComponent(videoId)}&key=${activeKey}`;
      const r = await fetch(detailsUrl);
      const data = await r.json();
      if (!r.ok) {
        return res.status(r.status).json({ error: data.error?.message || 'Failed to fetch live stats.' });
      }
      const v = data.items?.[0];
      if (!v) {
        return res.status(404).json({ error: 'Stream not found.' });
      }
      return res.json({
        videoId: v.id,
        hasApiKey: true,
        title: v.snippet?.title,
        channelName: v.snippet?.channelTitle,
        liveBroadcastContent: v.snippet?.liveBroadcastContent || 'none',
        concurrentViewers: v.liveStreamingDetails?.concurrentViewers ? Number(v.liveStreamingDetails.concurrentViewers) : undefined,
        viewCount: v.statistics?.viewCount ? Number(v.statistics.viewCount) : 0
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Live stats lookup failed.' });
    }
  });

  app.post('/api/proxy/check', async (req, res) => {
    const { host, port, username, password } = req.body || {};
    if (!host || !port) {
      return res.status(400).json({ error: 'Host and port are required.' });
    }
    try {
      const result = await testProxySingle(host, port, username, password);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to check proxy' });
    }
  });

  app.post('/api/proxy/batch-check', async (req, res) => {
    const { proxies } = req.body || {};
    if (!Array.isArray(proxies)) {
      return res.status(400).json({ error: 'Proxies array is required.' });
    }

    try {
      const results: any[] = [];
      const batchSize = 10;
      for (let i = 0; i < proxies.length; i += batchSize) {
        const chunk = proxies.slice(i, i + batchSize);
        const chunkResults = await Promise.all(
          chunk.map(async (p: any) => testProxySingle(p.host, p.port, p.username, p.password))
        );
        results.push(...chunkResults);
      }
      res.json({ results });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Batch check failed' });
    }
  });

  const buildZipBuffer = (files: Array<{ name: string; data: Buffer; mode?: number }>): Buffer => {
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[n] = c >>> 0;
    }
    const crc32 = (buf: Buffer): number => {
      let crc = 0xffffffff;
      for (let i = 0; i < buf.length; i++) {
        crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
      }
      return (crc ^ 0xffffffff) >>> 0;
    };

    const localChunks: Buffer[] = [];
    const centralChunks: Buffer[] = [];
    let offset = 0;

    for (const file of files) {
      const nameBuf = Buffer.from(file.name, 'utf8');
      const data = file.data;
      const crc = crc32(data);

      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4);
      localHeader.writeUInt16LE(0, 6);
      localHeader.writeUInt16LE(0, 8);
      localHeader.writeUInt16LE(0, 10);
      localHeader.writeUInt16LE(0, 12);
      localHeader.writeUInt32LE(crc, 14);
      localHeader.writeUInt32LE(data.length, 18);
      localHeader.writeUInt32LE(data.length, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28);

      localChunks.push(localHeader, nameBuf, data);

      const centralHeader = Buffer.alloc(46);
      centralHeader.writeUInt32LE(0x02014b50, 0);
      centralHeader.writeUInt16LE(file.mode ? 0x0314 : 20, 4);
      centralHeader.writeUInt16LE(20, 6);
      centralHeader.writeUInt16LE(0, 8);
      centralHeader.writeUInt16LE(0, 10);
      centralHeader.writeUInt16LE(0, 12);
      centralHeader.writeUInt16LE(0, 14);
      centralHeader.writeUInt32LE(crc, 16);
      centralHeader.writeUInt32LE(data.length, 20);
      centralHeader.writeUInt32LE(data.length, 24);
      centralHeader.writeUInt16LE(nameBuf.length, 28);
      centralHeader.writeUInt16LE(0, 30);
      centralHeader.writeUInt16LE(0, 32);
      centralHeader.writeUInt16LE(0, 34);
      centralHeader.writeUInt16LE(0, 36);
      centralHeader.writeUInt32LE(file.mode ? (((0o100000 | (file.mode & 0o7777)) << 16) >>> 0) : 0, 38);
      centralHeader.writeUInt32LE(offset, 42);

      centralChunks.push(centralHeader, nameBuf);
      offset += localHeader.length + nameBuf.length + data.length;
    }

    const centralDir = Buffer.concat(centralChunks);
    const endRecord = Buffer.alloc(22);
    endRecord.writeUInt32LE(0x06054b50, 0);
    endRecord.writeUInt16LE(0, 4);
    endRecord.writeUInt16LE(0, 6);
    endRecord.writeUInt16LE(files.length, 8);
    endRecord.writeUInt16LE(files.length, 10);
    endRecord.writeUInt32LE(centralDir.length, 12);
    endRecord.writeUInt32LE(offset, 16);
    endRecord.writeUInt16LE(0, 20);

    return Buffer.concat([...localChunks, centralDir, endRecord]);
  };

  const escapeHtml = (str: string) =>
    String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  app.get('/api/extension/download', (_req, res) => {
    try {
      const extDir = path.resolve(process.cwd(), 'public', 'extension');
      const fileNames = ['manifest.json', 'background.js', 'content.js', 'popup.html'].filter(name =>
        fs.existsSync(path.join(extDir, name))
      );
      if (fileNames.length === 0) {
        return res.status(404).json({ error: 'Extension files not found on server.' });
      }

      const files = fileNames.map(fileName => ({
        name: `vantage-play-extension/${fileName}`,
        data: fs.readFileSync(path.join(extDir, fileName))
      }));

      const zipBuf = buildZipBuffer(files);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="vantage-play-extension.zip"');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to package extension archive.' });
    }
  });

  app.post('/api/extension/download-proxy-pack', (req, res) => {
    try {
      const rawProxies = Array.isArray(req.body?.proxies) ? req.body.proxies : [];
      const usable = rawProxies
        .filter((p: any) => p && p.host && p.port)
        .slice(0, 50)
        .map((p: any) => {
          const rawType = String(p.type || 'HTTP').trim().toLowerCase();
          const scheme = ['http', 'https', 'socks4', 'socks5'].includes(rawType) ? rawType : 'http';
          const port = Number(p.port);
          return {
            scheme,
            host: String(p.host).trim(),
            port: Number.isFinite(port) && port > 0 && port <= 65535 ? port : 80,
            username: p.username ? String(p.username).trim() : '',
            password: p.password ? String(p.password) : ''
          };
        })
        .filter((p: any) => Boolean(p.host));

      if (usable.length === 0) {
        return res.status(400).json({ error: 'No valid proxies provided to package.' });
      }

      const zipFiles: Array<{ name: string; data: Buffer }> = [];
      const readmeLines = [
        'Vantage Play — Ready-to-Load Per-Profile Chrome Proxy Extensions',
        '================================================================',
        '',
        `Included folders: ${usable.length} proxy extension(s) (one per Chrome profile).`,
        '',
        'How to install in your existing logged-in Chrome profiles:',
        '1. Unzip this entire archive to a permanent folder (do NOT delete it later).',
        '2. Open Chrome Profile #1 -> go to chrome://extensions -> turn ON Developer mode.',
        '3. Click "Load unpacked" and select the folder "proxy_01_...".',
        '   It activates immediately with no IP/port/password typing needed!',
        '4. Repeat for Profile #2 -> "proxy_02_...", Profile #3 -> "proxy_03_...", etc.',
        '',
        'Each extension popup includes an ON/OFF toggle to pause or re-enable its proxy anytime.',
        '',
        'Note: Chrome only supports automatic username/password login on HTTP/HTTPS proxies.',
        'For SOCKS4/SOCKS5 proxies with passwords, use Option 1 (Desktop Proxy Launcher).',
        '',
        'Folders in this pack:'
      ];

      usable.forEach((proxy: { scheme: string; host: string; port: number; username: string; password: string }, idx: number) => {
        const num = String(idx + 1).padStart(2, '0');
        const safeHost = proxy.host.replace(/[^a-zA-Z0-9.-]/g, '-').slice(0, 32);
        const folderName = `vantage-proxy-pack/proxy_${num}_${safeHost}_${proxy.port}`;
        const hasAuth = Boolean(proxy.username) && (proxy.scheme === 'http' || proxy.scheme === 'https');
        const socksAuthWarning = Boolean(proxy.username) && (proxy.scheme === 'socks4' || proxy.scheme === 'socks5');

        readmeLines.push(`  - proxy_${num}_${safeHost}_${proxy.port}  (${proxy.scheme.toUpperCase()} ${proxy.host}:${proxy.port}${hasAuth ? ' [auto-auth]' : ''})`);

        const permissions = hasAuth
          ? ['proxy', 'storage', 'webRequest', 'webRequestAuthProvider']
          : ['proxy', 'storage'];

        const manifest: Record<string, any> = {
          manifest_version: 3,
          name: `Vantage Proxy #${num} (${proxy.host}:${proxy.port})`,
          version: '1.0.0',
          description: `Pre-configured ${proxy.scheme.toUpperCase()} proxy extension for Chrome Profile #${num}.`,
          permissions,
          host_permissions: ['<all_urls>'],
          background: {
            service_worker: 'background.js'
          },
          action: {
            default_popup: 'popup.html',
            default_title: `Vantage Proxy #${num}`
          }
        };

        const cfgJson = JSON.stringify({
          scheme: proxy.scheme,
          host: proxy.host,
          port: proxy.port,
          username: proxy.username,
          password: proxy.password,
          hasAuth
        });

        const backgroundJs = `const PROXY_CFG = ${cfgJson};

function applyProxySettings() {
  chrome.proxy.settings.set(
    {
      value: {
        mode: 'fixed_servers',
        rules: {
          singleProxy: {
            scheme: PROXY_CFG.scheme,
            host: PROXY_CFG.host,
            port: PROXY_CFG.port
          },
          bypassList: ['localhost', '127.0.0.1']
        }
      },
      scope: 'regular'
    },
    () => {}
  );
}

function clearProxySettings() {
  chrome.proxy.settings.clear({ scope: 'regular' }, () => {});
}

function syncFromStorage() {
  chrome.storage.local.get({ enabled: true }, (data) => {
    if (data.enabled) {
      applyProxySettings();
    } else {
      clearProxySettings();
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ enabled: true }, () => applyProxySettings());
});

chrome.runtime.onStartup.addListener(() => {
  syncFromStorage();
});

syncFromStorage();
${hasAuth ? `
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (details && details.isProxy) {
      callback({
        authCredentials: {
          username: PROXY_CFG.username,
          password: PROXY_CFG.password
        }
      });
      return;
    }
    callback({});
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking']
);
` : ''}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.action === 'getStatus') {
    chrome.storage.local.get({ enabled: true }, (data) => {
      sendResponse({ enabled: Boolean(data.enabled), scheme: PROXY_CFG.scheme.toUpperCase(), host: PROXY_CFG.host, port: PROXY_CFG.port, hasAuth: PROXY_CFG.hasAuth });
    });
    return true;
  }
  if (msg && msg.action === 'toggle') {
    const next = Boolean(msg.enabled);
    chrome.storage.local.set({ enabled: next }, () => {
      if (next) applyProxySettings();
      else clearProxySettings();
      sendResponse({ enabled: next });
    });
    return true;
  }
});
`;

        const popupHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Vantage Proxy #${num}</title>
  <style>
    body { font-family: system-ui, sans-serif; width: 270px; padding: 14px; margin: 0; background: #0b172a; color: #f8fafc; }
    h2 { font-size: 13px; margin: 0 0 4px 0; color: #38bdf8; }
    .meta { font-size: 11px; color: #cbd5e1; font-family: monospace; background: #132238; padding: 8px 10px; border-radius: 8px; margin: 10px 0; word-break: break-all; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; }
    .badge { font-size: 11px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #10b981; }
    .dot.off { background: #64748b; }
    button { border: 0; border-radius: 8px; padding: 7px 12px; font-size: 11px; font-weight: 700; cursor: pointer; background: #0ea5e9; color: #0b172a; }
    button.off { background: #334155; color: #e2e8f0; }
    .warn { font-size: 10px; color: #fcd34d; margin-top: 8px; line-height: 1.35; }
  </style>
</head>
<body>
  <h2>Vantage Proxy #${num}</h2>
  <div class="meta">${escapeHtml(proxy.scheme.toUpperCase())}://${escapeHtml(proxy.host)}:${proxy.port}${hasAuth ? '<br>Auto-login enabled' : ''}</div>
  <div class="row">
    <div class="badge"><span id="dot" class="dot"></span><span id="stateText">Proxy Active</span></div>
    <button id="toggleBtn" type="button">Turn Off</button>
  </div>
  ${socksAuthWarning ? '<div class="warn">Note: Chrome ignores proxy passwords for SOCKS4/SOCKS5 extensions.</div>' : ''}
  <script src="popup.js"></script>
</body>
</html>
`;

        const popupJs = `const dot = document.getElementById('dot');
const stateText = document.getElementById('stateText');
const toggleBtn = document.getElementById('toggleBtn');
let isEnabled = true;

function render(enabled) {
  isEnabled = Boolean(enabled);
  dot.className = isEnabled ? 'dot' : 'dot off';
  stateText.textContent = isEnabled ? 'Proxy Active' : 'Proxy Off (Direct)';
  toggleBtn.textContent = isEnabled ? 'Turn Off' : 'Turn On';
  toggleBtn.className = isEnabled ? '' : 'off';
}

chrome.runtime.sendMessage({ action: 'getStatus' }, (res) => {
  if (res && typeof res.enabled === 'boolean') render(res.enabled);
});

toggleBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'toggle', enabled: !isEnabled }, (res) => {
    if (res && typeof res.enabled === 'boolean') render(res.enabled);
  });
});
`;

        zipFiles.push(
          { name: `${folderName}/manifest.json`, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
          { name: `${folderName}/background.js`, data: Buffer.from(backgroundJs, 'utf8') },
          { name: `${folderName}/popup.html`, data: Buffer.from(popupHtml, 'utf8') },
          { name: `${folderName}/popup.js`, data: Buffer.from(popupJs, 'utf8') }
        );
      });

      zipFiles.unshift({
        name: 'vantage-proxy-pack/README.txt',
        data: Buffer.from(readmeLines.join('\n'), 'utf8')
      });

      const zipBuf = buildZipBuffer(zipFiles);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="vantage-proxy-extensions-pack.zip"');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to generate proxy extension pack.' });
    }
  });

  app.post('/api/extension/download-profile-manager', (req, res) => {
    try {
      const rawProxies = Array.isArray(req.body?.proxies) ? req.body.proxies : [];
      const usable: ProfileManagerProxy[] = rawProxies
        .filter((p: any) => p && p.host && p.port)
        .slice(0, 50)
        .map((p: any) => {
          const rawType = String(p.type || 'HTTP').trim().toLowerCase();
          const scheme = (['http', 'https', 'socks4', 'socks5'].includes(rawType)
            ? rawType
            : 'http') as ProfileManagerProxy['scheme'];
          const port = Number(p.port);
          return {
            scheme,
            host: String(p.host).trim(),
            port: Number.isFinite(port) && port > 0 && port <= 65535 ? port : 80,
            username: p.username ? String(p.username).trim() : '',
            password: p.password ? String(p.password) : ''
          };
        })
        .filter((p: ProfileManagerProxy) => Boolean(p.host));

      const rawCount = Number(req.body?.profileCount);
      const profileCount = Math.max(1, Math.min(50, Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : Math.max(10, usable.length || 10)));
      const defaultVideoUrl = typeof req.body?.videoUrl === 'string' ? req.body.videoUrl.trim() : '';

      const serverScript = buildProfileManagerServerScript();
      const proxiesJson = JSON.stringify(
        {
          defaultVideoUrl,
          profileCount,
          proxies: usable
        },
        null,
        2
      );

      const startSh = `#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/usr/local/bin:$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n1)/bin"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required. Install Node.js 18+ from https://nodejs.org and try again."
  [ -t 0 ] && read -r -p "Press Enter to close..." _
  exit 1
fi
if ! node --check "./server.mjs" >/dev/null 2>&1; then
  echo "ERROR: server.mjs looks incomplete or damaged. Please re-download server.mjs from the Downloads tab."
  node --check "./server.mjs"
  [ -t 0 ] && read -r -p "Press Enter to close..." _
  exit 1
fi
# Stop any previous Profile Manager server in case an older version is still running
pkill -f "$(pwd)/server.mjs" >/dev/null 2>&1 || true
node "./server.mjs"
EXIT_CODE=$?
if [ "$EXIT_CODE" -ne 0 ] && [ -t 0 ]; then
  echo ""
  echo "Profile Manager exited with code $EXIT_CODE."
  read -r -p "Press Enter to close..." _
fi
exit "$EXIT_CODE"
`;

      const startDesktop = `[Desktop Entry]
Type=Application
Name=Vantage Profile Manager
Comment=Launch Vantage Play Portable Profile Manager
Exec=sh -c 'cd "$(dirname "$1")" && exec bash ./Start-Profile-Manager.sh' _ %k
Terminal=true
Icon=utilities-terminal
Categories=Utility;Network;
`;

      const startCommand = `#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n1)/bin"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required. Install Node.js 18+ from https://nodejs.org and try again."
  read -r -p "Press Enter to close..." _
  exit 1
fi
if ! node --check "./server.mjs" >/dev/null 2>&1; then
  echo "ERROR: server.mjs looks incomplete or damaged. Please re-download server.mjs from the Downloads tab."
  node --check "./server.mjs"
  read -r -p "Press Enter to close..." _
  exit 1
fi
pkill -f "$(pwd)/server.mjs" >/dev/null 2>&1 || true
node "./server.mjs"
`;

      const startBat = `@echo off\r\ncd /d "%~dp0"\r\nwhere node >nul 2>nul\r\nif errorlevel 1 (\r\n  echo Node.js is required. Install Node.js 18+ from https://nodejs.org and try again.\r\n  pause\r\n  exit /b 1\r\n)\r\nnode ".\\server.mjs"\r\npause\r\n`;

      const readme = [
        'Vantage Play — Portable Desktop Profile Manager (Full Folder)',
        '=============================================================',
        '',
        'Everything lives inside THIS ONE folder:',
        '- ./profiles/            Isolated Chrome profiles (one per email account)',
        '- ./proxies.json         Your imported proxies (NO Chrome extensions needed)',
        '- ./manager-state.json   Profile count, video link, and proxy assignments',
        '- ./launchers/           Optional per-profile shortcut launchers',
        '- ./chrome/              Optional portable Chrome/Chromium folder (used first if present)',
        '- ./server.mjs           The Profile Manager app (safe to replace alone during future updates)',
        '',
        'How to start:',
        '1. Unzip this folder to a permanent location (e.g. ~/Downloads/vantage-profile-manager).',
        '2. Start the launcher:',
        '   - Linux:   Open Terminal inside this folder and run:',
        '              chmod +x Start-Profile-Manager.sh && ./Start-Profile-Manager.sh',
        '              (or run directly: node ./server.mjs)',
        '   - macOS:   Double-click Start-Profile-Manager.command',
        '   - Windows: Double-click Start-Profile-Manager.bat',
        '3. Your browser opens automatically to http://127.0.0.1:4789',
        '',
        'Features included:',
        '- HTTP, HTTPS, SOCKS4/4a, and SOCKS5 support (with or without username/password)',
        '- Test All Proxies with live progress bar and Stop button',
        '- Optional HTTPS YouTube reachability check (detects blocks, CAPTCHA & sign-in flags)',
        '- Remove Dead & Assign Alive (keeps fastest working proxies, optional "only YouTube OK")',
        '- Sticky signed-in profiles so working IPs stay pinned to already logged-in accounts',
        '- Full Proxy List inspector with per-proxy delete and one-click Swap (↻) on each card',
        '',
        'Safe future updates:',
        '- When upgrading later, replace ONLY server.mjs inside your existing folder.',
        '- Never delete ./profiles/, ./proxies.json, or ./manager-state.json — your logins stay safe.',
        '',
        'Moving to another computer:',
        '- On the same PC/backup, copying this entire folder keeps everything together.',
        '- Across DIFFERENT computers or OSes (e.g. Linux to Windows), Chrome encrypts logins with the OS keyring,',
        '  so you will usually need to sign in once again on the new machine.',
        '  (Linux users creating brand-new profiles can opt into Linux Portable Login Mode inside the dashboard.)',
        '',
        `Bundled proxies: ${usable.length}`,
        `Initial profile count: ${profileCount}`,
        '',
        'Privacy note:',
        'All profiles stay strictly on your own computer inside ./profiles/.',
        'The local server binds only to 127.0.0.1 and never reads or copies cookie values.',
        ''
      ].join('\n');

      const envExample = [
        '# Vantage Play Portable Profile Manager — Backend Cloud Sync Config',
        '# Rename this file to .env on your PC. Never commit .env or share your token.',
        '# Credentials stay strictly on your local backend and never appear on the dashboard.',
        'GITHUB_TOKEN=',
        'GITHUB_REPO=',
        'GITHUB_BRANCH=main',
        ''
      ].join('\n');

      const zipBuf = buildZipBuffer([
        { name: 'vantage-profile-manager/server.mjs', data: Buffer.from(serverScript, 'utf8'), mode: 0o755 },
        { name: 'vantage-profile-manager/proxies.json', data: Buffer.from(proxiesJson, 'utf8') },
        { name: 'vantage-profile-manager/.env.example', data: Buffer.from(envExample, 'utf8') },
        { name: 'vantage-profile-manager/Start-Profile-Manager.sh', data: Buffer.from(startSh, 'utf8'), mode: 0o755 },
        { name: 'vantage-profile-manager/Vantage-Profile-Manager.desktop', data: Buffer.from(startDesktop, 'utf8'), mode: 0o755 },
        { name: 'vantage-profile-manager/Start-Profile-Manager.command', data: Buffer.from(startCommand, 'utf8'), mode: 0o755 },
        { name: 'vantage-profile-manager/Start-Profile-Manager.bat', data: Buffer.from(startBat, 'utf8') },
        { name: 'vantage-profile-manager/README.txt', data: Buffer.from(readme, 'utf8') }
      ]);

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="vantage-profile-manager.zip"');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to generate Profile Manager package.' });
    }
  });

  app.get('/api/extension/download-profile-manager-server', (_req, res) => {
    try {
      const serverScript = buildProfileManagerServerScript();
      const buf = Buffer.from(serverScript, 'utf8');
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="server.mjs"');
      res.setHeader('Content-Length', String(buf.length));
      res.send(buf);
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to generate server.mjs.' });
    }
  });

  // Backend-only GitHub Cloud Sync proxy routes (credentials strictly in server env)
  const GITHUB_CONFIG_PATH = 'vantage-web-config.json';

  const getServerGithubConfig = () => {
    const token = String(process.env.GITHUB_TOKEN || '').trim();
    const rawRepo = String(process.env.GITHUB_REPO || '').trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    const parts = rawRepo.split('/').filter(Boolean);
    const owner = parts[0] || '';
    const repo = parts[1] || '';
    const branch = String(process.env.GITHUB_BRANCH || 'main').trim() || 'main';
    return {
      token,
      owner,
      repo,
      fullRepo: owner && repo ? `${owner}/${repo}` : '',
      branch,
      configured: Boolean(token && owner && repo)
    };
  };

  const serverGithubFetch = async (urlPath: string, token: string, init: RequestInit = {}) => {
    const response = await fetch(`https://api.github.com${urlPath}`, {
      ...init,
      headers: {
        'User-Agent': 'VantagePlay-Web/1.0',
        Accept: 'application/vnd.github.v3+json',
        Authorization: `Bearer ${token}`,
        ...(init.headers || {})
      }
    });
    const text = await response.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    if (!response.ok) {
      throw new Error(json?.message || `GitHub HTTP ${response.status}`);
    }
    return json;
  };

  app.get('/api/github/status', (_req, res) => {
    const cfg = getServerGithubConfig();
    res.json({
      configured: cfg.configured,
      repo: cfg.fullRepo || '',
      branch: cfg.branch
    });
  });

  app.post('/api/github/test', async (_req, res) => {
    const cfg = getServerGithubConfig();
    if (!cfg.configured) {
      return res.status(400).json({
        ok: false,
        error: 'Set GITHUB_TOKEN and GITHUB_REPO in your server environment variables.'
      });
    }
    try {
      const data = await serverGithubFetch(
        `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`,
        cfg.token
      );
      res.json({
        ok: true,
        fullName: data.full_name,
        isPrivate: Boolean(data.private),
        defaultBranch: data.default_branch || 'main'
      });
    } catch (e: any) {
      res.status(400).json({ ok: false, error: e?.message || 'GitHub connection test failed.' });
    }
  });

  app.post('/api/github/push', async (req, res) => {
    const cfg = getServerGithubConfig();
    if (!cfg.configured) {
      return res.status(400).json({
        error: 'GitHub backend credentials are not configured on the server.'
      });
    }
    try {
      const snapshot = req.body?.snapshot;
      if (!snapshot || typeof snapshot !== 'object') {
        return res.status(400).json({ error: 'Missing configuration snapshot.' });
      }
      const jsonText = JSON.stringify(snapshot, null, 2);
      const encoded = Buffer.from(jsonText, 'utf8').toString('base64');

      let existingSha: string | undefined;
      try {
        const existing = await serverGithubFetch(
          `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${GITHUB_CONFIG_PATH}?ref=${encodeURIComponent(cfg.branch)}`,
          cfg.token
        );
        if (existing?.sha) existingSha = existing.sha;
      } catch {}

      await serverGithubFetch(
        `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${GITHUB_CONFIG_PATH}`,
        cfg.token,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: 'Vantage Play web config sync [skip ci]',
            content: encoded,
            branch: cfg.branch,
            ...(existingSha ? { sha: existingSha } : {})
          })
        }
      );

      res.json({
        ok: true,
        repo: cfg.fullRepo,
        sizeBytes: Buffer.byteLength(jsonText, 'utf8')
      });
    } catch (e: any) {
      res.status(500).json({ error: e?.message || 'GitHub push failed.' });
    }
  });

  app.post('/api/github/pull', async (_req, res) => {
    const cfg = getServerGithubConfig();
    if (!cfg.configured) {
      return res.status(400).json({
        error: 'GitHub backend credentials are not configured on the server.'
      });
    }
    try {
      const fileRes = await serverGithubFetch(
        `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${GITHUB_CONFIG_PATH}?ref=${encodeURIComponent(cfg.branch)}`,
        cfg.token
      );
      if (!fileRes?.content) {
        return res.status(404).json({ error: `No ${GITHUB_CONFIG_PATH} backup found in repository.` });
      }
      const decoded = Buffer.from(String(fileRes.content).replace(/\s+/g, ''), 'base64').toString('utf8');
      const snapshot = JSON.parse(decoded);
      res.json({
        ok: true,
        repo: cfg.fullRepo,
        sizeBytes: Buffer.byteLength(decoded, 'utf8'),
        snapshot
      });
    } catch (e: any) {
      res.status(500).json({ error: e?.message || 'GitHub pull failed.' });
    }
  });

  return app;
}

const app = createApiApp();
export default app;
