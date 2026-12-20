import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import dotenv from 'dotenv';
import net from 'net';

dotenv.config();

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
    } catch (e) {
      return cleaned;
    }
  }

  return cleaned.startsWith('@') || cleaned.startsWith('UC') ? cleaned : `@${cleaned}`;
}

// Helper to test single proxy TCP connection and geo
async function testProxySingle(host: string, portStr: string | number) {
  const port = typeof portStr === 'number' ? portStr : parseInt(portStr, 10);
  if (isNaN(port) || port < 1 || port > 65535) {
    return { online: false, latencyMs: 0, error: 'Invalid port' };
  }

  const startTime = Date.now();

  const socketCheck = new Promise<{ online: boolean; latencyMs: number; error?: string }>((resolve) => {
    const socket = new net.Socket();
    let finished = false;

    socket.setTimeout(3500);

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
        resolve({ online: false, latencyMs: 3500, error: 'Connection timed out (3.5s)' });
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

  // Geo lookup with fallback
  let geo = {
    country: 'United States',
    countryCode: 'US',
    city: 'New York',
    isp: 'DataCenter Host'
  };

  try {
    const geoRes = await fetch(`http://ip-api.com/json/${host}?fields=status,country,countryCode,city,isp`, {
      signal: AbortSignal.timeout(2500)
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
  } catch (e) {
    // Fallback based on known IP prefixes
    if (host.startsWith('2.57.')) geo = { country: 'United Kingdom', countryCode: 'GB', city: 'London', isp: 'Webshare EU' };
    else if (host.startsWith('45.38.')) geo = { country: 'United States', countryCode: 'US', city: 'New York', isp: 'Webshare US' };
    else if (host.startsWith('198.23.')) geo = { country: 'United States', countryCode: 'US', city: 'Chicago', isp: 'Webshare US' };
    else if (host.startsWith('38.154.')) geo = { country: 'United States', countryCode: 'US', city: 'Los Angeles', isp: 'Webshare US' };
    else if (host.startsWith('198.46.')) geo = { country: 'United States', countryCode: 'US', city: 'Dallas', isp: 'Webshare US' };
    else if (host.startsWith('64.137.')) geo = { country: 'United States', countryCode: 'US', city: 'Miami', isp: 'Webshare US' };
  }

  return {
    host,
    port,
    online: connResult.online,
    latencyMs: connResult.latencyMs,
    error: connResult.error,
    country: geo.country,
    countryCode: geo.countryCode,
    city: geo.city,
    isp: geo.isp,
    checkedAt: new Date().toISOString()
  };
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '10mb' }));

  let serverYoutubeApiKey = process.env.YOUTUBE_API_KEY || '';

  app.post('/api/youtube/config', (req, res) => {
    const { apiKey } = req.body;
    if (typeof apiKey === 'string') {
      serverYoutubeApiKey = apiKey.trim();
      res.json({ success: true, message: 'API key configured successfully on server.' });
    } else {
      res.status(400).json({ success: false, error: 'Invalid API key format.' });
    }
  });

  app.get('/api/youtube/config', (req, res) => {
    res.json({ 
      configured: serverYoutubeApiKey.length > 0,
      maskedKey: serverYoutubeApiKey ? `••••••••${serverYoutubeApiKey.slice(-4)}` : null
    });
  });

  app.get('/api/youtube/channel', async (req, res) => {
    const rawQuery = (req.query.q as string || '').trim();
    if (!rawQuery) {
      return res.status(400).json({ error: 'Channel query is required.' });
    }

    if (!serverYoutubeApiKey) {
      return res.status(400).json({ 
        error: 'YouTube API key is not configured. Please enter your valid YouTube Data API v3 key in Settings.' 
      });
    }

    const query = parseYouTubeChannelQuery(rawQuery);

    try {
      let apiParam = '';
      if (query.startsWith('UC') && query.length === 24) {
        apiParam = `id=${query}`;
      } else if (query.startsWith('@')) {
        apiParam = `forHandle=${query}`;
      } else {
        apiParam = `forHandle=@${query.replace('@', '')}`;
      }

      const channelUrl = `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&${apiParam}&key=${serverYoutubeApiKey}`;
      const response = await fetch(channelUrl);
      const data = await response.json();

      if (!response.ok) {
        return res.status(response.status).json({ 
          error: data.error?.message || 'Failed to fetch channel from YouTube API.' 
        });
      }

      if (!data.items || data.items.length === 0) {
        return res.status(404).json({ error: `Channel not found for query "${rawQuery}" (parsed as "${query}"). Please verify the URL or handle.` });
      }

      const item = data.items[0];
      res.json({
        mock: false,
        channel: {
          id: item.id,
          title: item.snippet.title,
          description: item.snippet.description,
          customUrl: item.snippet.customUrl || rawQuery,
          subscriberCount: item.statistics.subscriberCount ? Number(item.statistics.subscriberCount).toLocaleString() : 'Public',
          videoCount: item.statistics.videoCount || '0',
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
    const pageToken = req.query.pageToken as string || '';

    if (!playlistId) {
      return res.status(400).json({ error: 'Playlist ID is required.' });
    }

    if (!serverYoutubeApiKey) {
      return res.status(400).json({ error: 'YouTube API key is not configured.' });
    }

    try {
      const playlistUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&maxResults=50&playlistId=${playlistId}${pageToken ? `&pageToken=${pageToken}` : ''}&key=${serverYoutubeApiKey}`;
      const plResponse = await fetch(playlistUrl);
      const plData = await plResponse.json();

      if (!plResponse.ok) {
        return res.status(plResponse.status).json({ error: plData.error?.message || 'Failed to fetch playlist items.' });
      }

      const items = plData.items || [];
      const videoIds = items.map((item: any) => item.contentDetails.videoId).filter(Boolean);

      if (videoIds.length === 0) {
        return res.json({ mock: false, videos: [], nextPageToken: null });
      }

      const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,status&id=${videoIds.join(',')}&key=${serverYoutubeApiKey}`;
      const vResponse = await fetch(detailsUrl);
      const vData = await vResponse.json();

      const videos = (vData.items || []).map((v: any) => {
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
          availability: v.status?.uploadStatus === 'processed' ? 'Available' : 'Unavailable',
          included: true,
          channelName: v.snippet.channelTitle || 'YouTube Channel'
        };
      });

      res.json({
        mock: false,
        videos,
        nextPageToken: plData.nextPageToken || null
      });
    } catch (err: any) {
      console.error('YouTube API video fetch error:', err);
      res.status(500).json({ error: err.message || 'Internal server error during video discovery.' });
    }
  });

  // Proxy Check Route: Single Proxy Validation & Geo
  app.post('/api/proxy/check', async (req, res) => {
    const { host, port } = req.body;
    if (!host || !port) {
      return res.status(400).json({ error: 'Host and port are required.' });
    }
    try {
      const result = await testProxySingle(host, port);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to check proxy' });
    }
  });

  // Proxy Check Route: Batch Proxies Validation & Geo
  app.post('/api/proxy/batch-check', async (req, res) => {
    const { proxies } = req.body;
    if (!Array.isArray(proxies)) {
      return res.status(400).json({ error: 'Proxies array is required.' });
    }

    try {
      const results: any[] = [];
      const batchSize = 5;
      for (let i = 0; i < proxies.length; i += batchSize) {
        const chunk = proxies.slice(i, i + batchSize);
        const chunkResults = await Promise.all(
          chunk.map(async (p: any) => {
            return testProxySingle(p.host, p.port);
          })
        );
        results.push(...chunkResults);
      }
      res.json({ results });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Batch check failed' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Vantage Play server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
