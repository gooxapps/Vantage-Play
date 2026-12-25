import express from 'express';
import fs from 'fs';
import net from 'net';
import path from 'path';
import tls from 'tls';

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

  app.get('/api/extension/download', (_req, res) => {
    try {
      const extDir = path.resolve(process.cwd(), 'public', 'extension');
      const fileNames = ['manifest.json', 'background.js', 'content.js', 'popup.html'].filter(name =>
        fs.existsSync(path.join(extDir, name))
      );
      if (fileNames.length === 0) {
        return res.status(404).json({ error: 'Extension files not found on server.' });
      }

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

      for (const fileName of fileNames) {
        const data = fs.readFileSync(path.join(extDir, fileName));
        const nameBuf = Buffer.from(`vantage-play-extension/${fileName}`, 'utf8');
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
        centralHeader.writeUInt16LE(20, 4);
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
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralChunks.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + data.length;
      }

      const centralDir = Buffer.concat(centralChunks);
      const endRecord = Buffer.alloc(22);
      endRecord.writeUInt32LE(0x06054b50, 0);
      endRecord.writeUInt16LE(0, 4);
      endRecord.writeUInt16LE(0, 6);
      endRecord.writeUInt16LE(fileNames.length, 8);
      endRecord.writeUInt16LE(fileNames.length, 10);
      endRecord.writeUInt32LE(centralDir.length, 12);
      endRecord.writeUInt32LE(offset, 16);
      endRecord.writeUInt16LE(0, 20);

      const zipBuf = Buffer.concat([...localChunks, centralDir, endRecord]);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="vantage-play-extension.zip"');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to package extension archive.' });
    }
  });

  return app;
}

const app = createApiApp();
export default app;
