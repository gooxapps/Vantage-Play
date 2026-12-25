import React, { useState, useRef, useMemo } from 'react';
import { 
  Globe, 
  Upload, 
  FileText, 
  CheckCircle, 
  Trash2, 
  AlertCircle, 
  Check, 
  MapPin, 
  Shuffle, 
  Server, 
  ArrowRight,
  Plus,
  Layers,
  Download,
  Wifi,
  Unplug,
  Link2,
  ShieldCheck,
  Square
} from 'lucide-react';
import { AppSettings, Player, ProxyItem, ProxyHealthStatus, ProxyType } from '../types';
import { nextUid } from '../utils/uid';

interface ProxyManagerViewProps {
  players: Player[];
  proxies: ProxyItem[];
  settings?: AppSettings;
  onUpdateProxies: (proxies: ProxyItem[]) => void;
  onUpdatePlayers: (players: Player[]) => void;
  onUpdateSettings?: (newSettings: Partial<AppSettings>) => void;
  onNavigateTab: (tab: string) => void;
}

const PROXY_TYPES: ProxyType[] = ['HTTP', 'HTTPS', 'SOCKS4', 'SOCKS5'];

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

function normalizeProtocolName(token: string): ProxyType | null {
  const upper = token.trim().toUpperCase();
  if (upper === 'HTTP') return 'HTTP';
  if (upper === 'HTTPS' || upper === 'SSL' || upper === 'TLS') return 'HTTPS';
  if (upper === 'SOCKS4' || upper === 'SOCKS4A') return 'SOCKS4';
  if (upper === 'SOCKS5' || upper === 'SOCKS5H' || upper === 'SOCKS') return 'SOCKS5';
  return null;
}

export function extractExplicitProxyType(rawLine: string): { explicitType: ProxyType | null; cleanedLine: string } {
  let line = rawLine.trim();
  let explicitType: ProxyType | null = null;

  // 1. URL scheme: http://, https://, socks4://, socks4a://, socks5://, socks5h://
  const schemeMatch = line.match(/^(https?|socks4a?|socks5h?):\/\//i);
  if (schemeMatch) {
    explicitType = normalizeProtocolName(schemeMatch[1]);
    line = line.slice(schemeMatch[0].length).trim();
  }

  // 2. Trailing or inline bracket/hash/pipe tags e.g. [SOCKS5], (HTTPS), #SOCKS4, |HTTP
  if (!explicitType) {
    const tagMatch = line.match(/(?:\s*[\[\(#|]\s*(https?|socks4a?|socks5h?)\s*[\]\)]?\s*$)/i);
    if (tagMatch) {
      explicitType = normalizeProtocolName(tagMatch[1]);
      line = line.slice(0, tagMatch.index).trim();
    }
  }

  // 3. Space/comma separated leading or trailing protocol word e.g. "socks5 1.2.3.4:1080" or "1.2.3.4:1080 socks5"
  if (!explicitType) {
    const leadWord = line.match(/^(https?|socks4a?|socks5h?)[\s,;]+(.+)$/i);
    if (leadWord) {
      explicitType = normalizeProtocolName(leadWord[1]);
      line = leadWord[2].trim();
    } else {
      const trailWord = line.match(/^(.+?)[\s,;]+(https?|socks4a?|socks5h?)$/i);
      if (trailWord) {
        explicitType = normalizeProtocolName(trailWord[2]);
        line = trailWord[1].trim();
      }
    }
  }

  // 4. Colon-prefixed type e.g. SOCKS5:host:port
  if (!explicitType) {
    const colonLead = line.match(/^(https?|socks4a?|socks5h?):(.+)$/i);
    if (colonLead) {
      explicitType = normalizeProtocolName(colonLead[1]);
      line = colonLead[2].trim();
    }
  }

  return { explicitType, cleanedLine: line };
}

export function inferProxyTypeFromPort(portStr: string): ProxyType {
  const port = parseInt(portStr, 10);
  if ([1080, 1081, 9050, 9150, 10808, 10809].includes(port)) return 'SOCKS5';
  if ([4145, 4153].includes(port)) return 'SOCKS4';
  if ([443, 8443].includes(port)) return 'HTTPS';
  return 'HTTP';
}

const regionDisplayNames =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

function resolveGeoInfo(rawCountry?: string, rawCountryCode?: string, rawCity?: string, fallbackHost = '') {
  const fallback = detectLocationFallback(fallbackHost);
  let code = (rawCountryCode || '').trim().toUpperCase();
  let countryName = (rawCountry || '').trim();

  if (!code && countryName.length === 2 && /^[A-Z]{2}$/i.test(countryName)) {
    code = countryName.toUpperCase();
    countryName = '';
  }

  if (code && code !== 'ZZ' && !countryName && regionDisplayNames) {
    try {
      countryName = regionDisplayNames.of(code) || code;
    } catch {
      countryName = code;
    }
  }

  if (code === 'ZZ') {
    code = '';
    if (!countryName) countryName = 'Unknown Region';
  }

  const cityClean = rawCity && rawCity.trim().toLowerCase() !== 'unknown' ? rawCity.trim() : '';

  return {
    countryCode: code || fallback.countryCode,
    country: countryName || (code || fallback.country),
    city: cityClean || (countryName || fallback.city)
  };
}

function jsonEntryToProxyItem(entry: any, defaultType: ProxyType | 'AUTO'): ProxyItem | null {
  if (!entry || typeof entry !== 'object') return null;

  let host = String(entry.ip || entry.host || entry.address || '').trim();
  let port = entry.port !== undefined && entry.port !== null ? String(entry.port).trim() : '';
  let username = entry.username || entry.user ? String(entry.username || entry.user).trim() : undefined;
  let password = entry.password || entry.pass ? String(entry.password || entry.pass).trim() : undefined;
  let explicitType: ProxyType | null = null;

  if (typeof entry.protocol === 'string') {
    explicitType = normalizeProtocolName(entry.protocol);
  } else if (typeof entry.type === 'string') {
    explicitType = normalizeProtocolName(entry.type);
  } else if (typeof entry.scheme === 'string') {
    explicitType = normalizeProtocolName(entry.scheme);
  }

  const rawProxyStr = typeof entry.proxy === 'string' ? entry.proxy.trim() : typeof entry.url === 'string' ? entry.url.trim() : '';
  if (rawProxyStr) {
    const parsedPrefix = extractExplicitProxyType(rawProxyStr);
    if (!explicitType && parsedPrefix.explicitType) {
      explicitType = parsedPrefix.explicitType;
    }
    const addr = parsedPrefix.cleanedLine;
    if (addr.includes('@')) {
      const atIdx = addr.lastIndexOf('@');
      const authPart = addr.slice(0, atIdx);
      const addrPart = addr.slice(atIdx + 1);
      const [u, ...pwRest] = authPart.split(':');
      const [h, pt] = addrPart.split(':');
      if (!username && u) username = u.trim();
      if (!password && pwRest.length > 0) password = pwRest.join(':').trim();
      if (!host && h) host = h.trim();
      if (!port && pt) port = pt.trim();
    } else {
      const parts = addr.split(':');
      if (!host && parts[0]) host = parts[0].trim();
      if (!port && parts[1]) port = parts[1].trim();
      if (!username && parts[2]) username = parts[2].trim();
      if (!password && parts[3]) password = parts[3].trim();
    }
  }

  // Only upgrade HTTP -> HTTPS via boolean `https: true` when not already SOCKS4/SOCKS5
  if (entry.https === true && (!explicitType || explicitType === 'HTTP')) {
    explicitType = 'HTTPS';
  }

  if (!host || !port || isNaN(parseInt(port, 10))) {
    return null;
  }

  const resolvedType: ProxyType = explicitType
    ? explicitType
    : defaultType === 'AUTO'
      ? inferProxyTypeFromPort(port)
      : defaultType;

  const geoSource = entry.geolocation || entry.geo || entry.location || {};
  const rawCountry = typeof geoSource.country === 'string' ? geoSource.country : typeof entry.country === 'string' ? entry.country : undefined;
  const rawCountryCode =
    typeof geoSource.countryCode === 'string'
      ? geoSource.countryCode
      : typeof geoSource.country_code === 'string'
        ? geoSource.country_code
        : typeof entry.countryCode === 'string'
          ? entry.countryCode
          : typeof entry.country_code === 'string'
            ? entry.country_code
            : undefined;
  const rawCity = typeof geoSource.city === 'string' ? geoSource.city : typeof entry.city === 'string' ? entry.city : undefined;

  const geo = resolveGeoInfo(rawCountry, rawCountryCode, rawCity, host);
  const canonicalRaw =
    rawProxyStr && extractExplicitProxyType(rawProxyStr).explicitType
      ? rawProxyStr
      : `${resolvedType.toLowerCase()}://${username ? `${username}:${password || ''}@` : ''}${host}:${port}`;

  return {
    id: nextUid('proxy'),
    raw: canonicalRaw,
    type: resolvedType,
    host,
    port,
    username,
    password,
    city: geo.city,
    country: geo.country,
    countryCode: geo.countryCode,
    location: geo.city,
    isp: typeof entry.isp === 'string' ? entry.isp : typeof geoSource.isp === 'string' ? geoSource.isp : undefined,
    status: 'unchecked' as ProxyHealthStatus
  };
}

function tryParseJsonProxies(rawText: string, defaultType: ProxyType | 'AUTO'): ProxyItem[] | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
    return null;
  }

  const collectFromParsed = (data: any): ProxyItem[] => {
    const arr = Array.isArray(data)
      ? data
      : Array.isArray(data?.proxies)
        ? data.proxies
        : Array.isArray(data?.data)
          ? data.data
          : Array.isArray(data?.results)
            ? data.results
            : Array.isArray(data?.items)
              ? data.items
              : Array.isArray(data?.list)
                ? data.list
                : data && typeof data === 'object'
                  ? [data]
                  : [];

    return arr
      .map((item: any) => jsonEntryToProxyItem(item, defaultType))
      .filter((item: ProxyItem | null): item is ProxyItem => item !== null);
  };

  try {
    const parsed = JSON.parse(trimmed);
    const items = collectFromParsed(parsed);
    if (items.length > 0) return items;
  } catch {
    // Fallback for truncated JSON arrays or NDJSON (one JSON object per line)
    const items: ProxyItem[] = [];
    const objMatches = trimmed.match(/\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g);
    if (objMatches && objMatches.length > 0) {
      for (const block of objMatches) {
        try {
          const obj = JSON.parse(block);
          const item = jsonEntryToProxyItem(obj, defaultType);
          if (item) items.push(item);
        } catch {
          // skip invalid fragment
        }
      }
      if (items.length > 0) return items;
    }
  }

  return null;
}

export function parseProxyLines(rawText: string, defaultType: ProxyType | 'AUTO' = 'AUTO'): ProxyItem[] {
  // 1. Check JSON array/object formats first (e.g. [{ proxy: "socks4://...", protocol: "socks4", ip, port, geolocation }])
  const jsonItems = tryParseJsonProxies(rawText, defaultType);
  if (jsonItems && jsonItems.length > 0) {
    return jsonItems;
  }

  // 2. Fallback to line-by-line text formats
  const lines = rawText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.length > 0 && !l.startsWith('#') && !l.startsWith('//'));

  const results: ProxyItem[] = [];

  for (const rawLine of lines) {
    // Support individual NDJSON line inside mixed text
    if (rawLine.startsWith('{') && rawLine.endsWith('}')) {
      try {
        const objItem = jsonEntryToProxyItem(JSON.parse(rawLine), defaultType);
        if (objItem) {
          results.push(objItem);
          continue;
        }
      } catch {
        // continue as normal text
      }
    }

    const { explicitType, cleanedLine } = extractExplicitProxyType(rawLine);
    const line = cleanedLine;

    let host = '';
    let port = '8080';
    let username: string | undefined;
    let password: string | undefined;

    if (line.includes('@')) {
      const atIdx = line.lastIndexOf('@');
      const authPart = line.slice(0, atIdx);
      const addrPart = line.slice(atIdx + 1);
      const authPieces = authPart.split(':');
      const addrPieces = addrPart.split(':');
      username = authPieces[0]?.trim() || undefined;
      password = authPieces.slice(1).join(':').trim() || undefined;
      host = addrPieces[0]?.trim() || '';
      port = addrPieces[1]?.trim() || port;
    } else if (line.includes(',') || /\s+/.test(line)) {
      // Support CSV or space-delimited: host,port,user,pass or host:port user:pass
      const tokens = line.split(/[\s,;]+/).filter(Boolean);
      if (tokens[0] && tokens[0].includes(':') && tokens.length === 2 && tokens[1].includes(':')) {
        const [h, pt] = tokens[0].split(':');
        const [u, pw] = tokens[1].split(':');
        host = h?.trim() || '';
        port = pt?.trim() || port;
        username = u?.trim() || undefined;
        password = pw?.trim() || undefined;
      } else {
        host = tokens[0]?.trim() || '';
        port = tokens[1]?.trim() || port;
        username = tokens[2]?.trim() || undefined;
        password = tokens[3]?.trim() || undefined;
      }
    } else {
      const parts = line.split(':');
      host = parts[0] ? parts[0].trim() : '';
      port = parts[1] ? parts[1].trim() : port;
      username = parts[2] ? parts[2].trim() : undefined;
      password = parts[3] ? parts[3].trim() : undefined;
    }

    if (!host || !port || isNaN(parseInt(port, 10))) {
      continue;
    }

    const detectedType: ProxyType = explicitType
      ? explicitType
      : defaultType === 'AUTO'
        ? inferProxyTypeFromPort(port)
        : defaultType;

    const geo = detectLocationFallback(host);

    results.push({
      id: nextUid('proxy'),
      raw: rawLine,
      type: detectedType,
      host,
      port,
      username,
      password,
      city: geo.city,
      country: geo.country,
      countryCode: geo.countryCode,
      location: geo.city,
      status: 'unchecked' as ProxyHealthStatus
    });
  }

  return results;
}

export const ProxyManagerView: React.FC<ProxyManagerViewProps> = ({
  players,
  proxies,
  settings,
  onUpdateProxies,
  onUpdatePlayers,
  onUpdateSettings,
  onNavigateTab
}) => {
  const [pasteText, setPasteText] = useState('');
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [importProxyType, setImportProxyType] = useState<ProxyType | 'AUTO'>('AUTO');
  const [selectedAttachType, setSelectedAttachType] = useState<ProxyType | 'ALL'>(settings?.preferredProxyType || 'ALL');
  const [filterTab, setFilterTab] = useState<'all' | 'online' | 'offline' | 'assigned'>('all');
  const [typeFilter, setTypeFilter] = useState<ProxyType | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [isValidatingAll, setIsValidatingAll] = useState(false);
  const [validatingProgress, setValidatingProgress] = useState<{ current: number; total: number } | null>(null);
  const cancelProbeRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const pastePreviewSummary = useMemo(() => {
    if (!pasteText.trim()) return null;
    const preview = parseProxyLines(pasteText, importProxyType);
    if (preview.length === 0) return { count: 0, text: 'No valid proxy entries recognized yet.' };
    const summary = PROXY_TYPES
      .map(t => ({ t, n: preview.filter(p => p.type === t).length }))
      .filter(x => x.n > 0)
      .map(x => `${x.n} ${x.t}`)
      .join(', ');
    return {
      count: preview.length,
      text: `Detected (${preview.length}): ${summary}${importProxyType === 'AUTO' ? ' + live check' : ''}`
    };
  }, [pasteText, importProxyType]);

  const notify = (msg: string) => {
    setErrorMessage(null);
    setActionMessage(msg);
    setTimeout(() => setActionMessage(null), 4000);
  };

  const notifyError = (msg: string) => {
    setActionMessage(null);
    setErrorMessage(msg);
    setTimeout(() => setErrorMessage(null), 4500);
  };

  // Assign proxies matching active attach type (or all) across player slots
  const assignAndSaveProxies = (proxyList: ProxyItem[], attachType: ProxyType | 'ALL' = selectedAttachType) => {
    if (proxyList.length === 0) {
      onUpdateProxies([]);
      onUpdatePlayers(players.map(p => ({ ...p, assignedProxy: null })));
      return;
    }

    const eligiblePool = attachType === 'ALL'
      ? proxyList
      : proxyList.filter(p => (p.type || 'HTTP') === attachType);

    const updatedPlayers = players.map((p, idx) => {
      if (eligiblePool.length === 0) {
        return { ...p, assignedProxy: null };
      }
      const assigned = eligiblePool[idx % eligiblePool.length];
      return {
        ...p,
        assignedProxy: assigned
      };
    });

    const markedProxies = proxyList.map((prx) => {
      const matchedPlayers = updatedPlayers.filter(
        p => p.assignedProxy?.id === prx.id || (p.assignedProxy?.host === prx.host && p.assignedProxy?.port === prx.port && (p.assignedProxy?.type || 'HTTP') === (prx.type || 'HTTP'))
      );
      const names = matchedPlayers.map(p => p.name).join(', ');
      return {
        ...prx,
        type: prx.type || 'HTTP',
        assignedPlayerName: names || undefined
      };
    });

    onUpdateProxies(markedProxies);
    onUpdatePlayers(updatedPlayers);
  };

  const handleSelectAttachType = (nextType: ProxyType | 'ALL') => {
    setSelectedAttachType(nextType);
    onUpdateSettings?.({ preferredProxyType: nextType });
    const count = nextType === 'ALL' ? proxies.length : proxies.filter(p => (p.type || 'HTTP') === nextType).length;
    if (count === 0 && proxies.length > 0) {
      notifyError(`No ${nextType} proxies in pool. Import ${nextType} proxies or switch a proxy's type below.`);
      assignAndSaveProxies(proxies, nextType);
      return;
    }
    assignAndSaveProxies(proxies, nextType);
    notify(
      nextType === 'ALL'
        ? `Attached all available proxies (${proxies.length}) across ${players.length} browser player slots.`
        : `Attached ${count} ${nextType} ${count === 1 ? 'proxy' : 'proxies'} to stream across ${players.length} player slots.`
    );
  };

  const handleDetachAllFromPlayers = () => {
    onUpdatePlayers(players.map(p => ({ ...p, assignedProxy: null })));
    onUpdateProxies(proxies.map(p => ({ ...p, assignedPlayerName: undefined })));
    notify('Detached proxies from all player slots (Direct connection active).');
  };

  const handleChangeSingleProxyType = (proxyId: string, nextType: ProxyType) => {
    const updatedList = proxies.map(p => p.id === proxyId ? { ...p, type: nextType } : p);
    assignAndSaveProxies(updatedList, selectedAttachType);
    notify(`Updated proxy type to ${nextType}.`);
  };

  const handleRemoveSingleProxy = (proxyId: string) => {
    const target = proxies.find(p => p.id === proxyId);
    const remaining = proxies.filter(p => p.id !== proxyId);
    assignAndSaveProxies(remaining, selectedAttachType);
    if (target) {
      notify(`Removed ${target.type || 'HTTP'} proxy ${target.host}:${target.port}.`);
    }
  };

  const handleRemoveByType = (typeToRemove: ProxyType) => {
    const remaining = proxies.filter(p => (p.type || 'HTTP') !== typeToRemove);
    const removedCount = proxies.length - remaining.length;
    if (removedCount === 0) {
      notifyError(`No ${typeToRemove} proxies found to remove.`);
      return;
    }
    assignAndSaveProxies(remaining, selectedAttachType === typeToRemove ? 'ALL' : selectedAttachType);
    if (selectedAttachType === typeToRemove) {
      setSelectedAttachType('ALL');
      onUpdateSettings?.({ preferredProxyType: 'ALL' });
    }
    notify(`Removed ${removedCount} ${typeToRemove} ${removedCount === 1 ? 'proxy' : 'proxies'}. Remaining pool: ${remaining.length}.`);
  };

  // Run live protocol + health probing on a subset (or all) proxies
  const probeAndUpdateProxies = async (
    basePool: ProxyItem[],
    targetIds: string[],
    options: { forceHandshakeType?: boolean; summaryPrefix?: string } = {}
  ) => {
    const targetSet = new Set(targetIds);
    const targets = basePool.filter(p => targetSet.has(p.id));
    if (targets.length === 0) return;

    cancelProbeRef.current = false;
    setIsValidatingAll(true);
    setValidatingProgress({ current: 0, total: targets.length });
    onUpdateProxies(basePool.map(p => (targetSet.has(p.id) ? { ...p, status: 'checking' } : p)));

    let verifiedList = [...basePool];
    const batchSize = 10;

    for (let i = 0; i < targets.length; i += batchSize) {
      if (cancelProbeRef.current) break;

      const chunk = targets.slice(i, i + batchSize);
      setValidatingProgress({ current: Math.min(i + batchSize, targets.length), total: targets.length });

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
              if (!targetSet.has(item.id)) return item;
              if (item.host === r.host && item.port === String(r.port)) {
                const { explicitType } = extractExplicitProxyType(item.raw || '');
                const shouldUpdateType =
                  Boolean(r.detectedType) &&
                  (options.forceHandshakeType
                    ? r.detectionMethod === 'handshake' || !explicitType
                    : !explicitType && (r.detectionMethod === 'handshake' || r.online));

                return {
                  ...item,
                  type: (shouldUpdateType ? r.detectedType : item.type) as ProxyType,
                  status: (r.online ? 'online' : 'offline') as ProxyHealthStatus,
                  latencyMs: r.latencyMs,
                  country: item.country && item.country !== 'United States' ? item.country : r.country || item.country,
                  countryCode: item.countryCode && item.countryCode !== 'US' ? item.countryCode : r.countryCode || item.countryCode,
                  city: item.city && item.city !== 'General' ? item.city : r.city || item.city,
                  isp: r.isp || item.isp,
                  lastChecked: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                  error: r.error
                };
              }
              return item;
            });
          });

          // Live incremental update so table refreshes smoothly during large imports
          onUpdateProxies(verifiedList);
        }
      } catch (e) {
        console.error('Batch validation/detection error:', e);
      }
    }

    // Reset any unchecked remaining items if stopped early
    if (cancelProbeRef.current) {
      verifiedList = verifiedList.map(item =>
        targetSet.has(item.id) && item.status === 'checking'
          ? { ...item, status: 'unchecked' as ProxyHealthStatus }
          : item
      );
    }

    assignAndSaveProxies(verifiedList, selectedAttachType);
    setIsValidatingAll(false);
    setValidatingProgress(null);

    const probedItems = verifiedList.filter(p => targetSet.has(p.id));
    const onlineCount = probedItems.filter(p => p.status === 'online').length;
    const typeSummary = PROXY_TYPES
      .map(t => ({ t, count: probedItems.filter(p => (p.type || 'HTTP') === t).length }))
      .filter(x => x.count > 0)
      .map(x => `${x.count} ${x.t}`)
      .join(', ');

    notify(
      `${cancelProbeRef.current ? 'Stopped early — ' : ''}${options.summaryPrefix ? `${options.summaryPrefix} — ` : ''}Detected types: ${typeSummary || 'none'} (${onlineCount}/${probedItems.length} online).`
    );
  };

  // Helper to merge proxies (append or replace) with de-duplication
  const handleMergeProxies = (newItems: ProxyItem[]) => {
    if (newItems.length === 0) return;

    let merged: ProxyItem[] = [];
    let addedIds: string[] = [];

    if (importMode === 'replace') {
      merged = newItems;
      addedIds = newItems.map(i => i.id);
    } else {
      const existingKeys = new Set(proxies.map(p => `${p.host}:${p.port}:${p.username || ''}`));
      const fresh = newItems.filter(p => !existingKeys.has(`${p.host}:${p.port}:${p.username || ''}`));
      merged = [...proxies, ...fresh];
      addedIds = fresh.map(i => i.id);
    }

    assignAndSaveProxies(merged, selectedAttachType);

    if (addedIds.length === 0) {
      notify(`All ${newItems.length} proxies are already in your pool. Total: ${merged.length}.`);
      return;
    }

    if (importProxyType === 'AUTO') {
      notify(`Imported ${addedIds.length} proxies. Auto-detecting live proxy protocols...`);
      void probeAndUpdateProxies(merged, addedIds, {
        forceHandshakeType: false,
        summaryPrefix: `Imported ${addedIds.length} proxies`
      });
    } else {
      notify(`Imported ${addedIds.length} ${importProxyType} proxies. Total proxy pool is now ${merged.length}.`);
    }
  };

  // Multiple File Upload handler (.txt, .csv, .json)
  const handleMultipleFilesUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const parsed: ProxyItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const text = await file.text();
      parsed.push(...parseProxyLines(text, importProxyType));
    }

    if (parsed.length === 0) {
      notifyError('No valid proxies found in selected files. Supports JSON arrays, IP:PORT, IP:PORT:USER:PASS, or protocol://IP:PORT.');
      return;
    }

    handleMergeProxies(parsed);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Textarea submit
  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteText.trim()) return;

    const parsed = parseProxyLines(pasteText, importProxyType);
    if (parsed.length === 0) {
      notifyError('No valid proxies recognized. Paste JSON proxy arrays, IP:PORT, IP:PORT:USER:PASS, or protocol://IP:PORT.');
      return;
    }

    handleMergeProxies(parsed);
    setPasteText('');
  };

  // Single Proxy Validation + Protocol Detection
  const handleCheckSingleProxy = async (proxyId: string) => {
    const target = proxies.find(p => p.id === proxyId);
    if (!target) return;

    onUpdateProxies(proxies.map(p => p.id === proxyId ? { ...p, status: 'checking' } : p));

    try {
      const res = await fetch('/api/proxy/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: target.host, port: target.port, username: target.username, password: target.password, type: target.type || 'HTTP' })
      });
      const data = await res.json();

      const { explicitType } = extractExplicitProxyType(target.raw || '');
      const updatedType =
        data.detectedType && (data.detectionMethod === 'handshake' || !explicitType)
          ? (data.detectedType as ProxyType)
          : (target.type || 'HTTP');

      const updatedList = proxies.map(p => {
        if (p.id !== proxyId) return p;
        return {
          ...p,
          type: updatedType,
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

      assignAndSaveProxies(updatedList, selectedAttachType);
      if (data.online && data.detectedType) {
        notify(`${target.host}:${target.port} online — detected protocol: ${updatedType} (${data.detectionMethod === 'handshake' ? 'live handshake' : 'port hint'}).`);
      }
    } catch (e: any) {
      onUpdateProxies(proxies.map(p => p.id === proxyId ? { ...p, status: 'offline', error: e.message } : p));
    }
  };

  // Batch Validate & Detect All Proxies
  const handleValidateAllProxies = async () => {
    if (proxies.length === 0) {
      notifyError('Please import or paste proxies before validating.');
      return;
    }
    await probeAndUpdateProxies(proxies, proxies.map(p => p.id), {
      forceHandshakeType: true,
      summaryPrefix: 'Pool check complete'
    });
  };

  // Re-shuffle & Rotate
  const handleManualRotate = () => {
    if (proxies.length === 0) {
      notifyError('Please import or paste proxies first.');
      return;
    }
    const shuffled = [...proxies].sort(() => 0.5 - Math.random());
    assignAndSaveProxies(shuffled, selectedAttachType);
    notify(`Rotated and attached ${selectedAttachType === 'ALL' ? 'all' : selectedAttachType} proxies across player slots.`);
  };

  // Remove Offline Proxies
  const handleRemoveOffline = () => {
    const activeOnes = proxies.filter(p => p.status !== 'offline');
    if (activeOnes.length === proxies.length) {
      notifyError('No offline proxies to remove.');
      return;
    }
    const removedCount = proxies.length - activeOnes.length;
    assignAndSaveProxies(activeOnes, selectedAttachType);
    notify(`Removed ${removedCount} offline proxies. Remaining healthy pool: ${activeOnes.length}.`);
  };

  // Remove All Proxies (two-click inline confirmation, safe inside iframe)
  const handleClearAll = () => {
    if (!confirmClearAll) {
      setConfirmClearAll(true);
      setTimeout(() => setConfirmClearAll(false), 4000);
      return;
    }
    setConfirmClearAll(false);
    onUpdateProxies([]);
    onUpdatePlayers(players.map(p => ({ ...p, assignedProxy: null })));
    notify('All proxies removed from pool and detached from player slots.');
  };

  // Export Proxies
  const handleExportProxies = () => {
    if (proxies.length === 0) return;
    const text = proxies.map(p => `${(p.type || 'HTTP').toLowerCase()}://${p.username ? `${p.username}:${p.password || ''}@` : ''}${p.host}:${p.port}`).join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vantage_play_proxies_${proxies.length}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadProxyExtensionPack = async () => {
    const usable = proxies.filter(p => p.status !== 'offline' && p.host && p.port);
    if (usable.length === 0) {
      notifyError('No online proxies available to package into Chrome extensions.');
      return;
    }
    try {
      const payload = usable.slice(0, 50).map(p => ({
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
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to generate proxy extensions pack.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'vantage-proxy-extensions-pack.zip';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notify(`Downloaded ${payload.length} pre-configured Chrome proxy extension folder(s). Unzip and Load unpacked in each Chrome profile.`);
    } catch (err: any) {
      notifyError(err.message || 'Could not generate proxy extensions pack.');
    }
  };

  // Counts & Filtering
  const onlineCount = proxies.filter(p => p.status === 'online').length;
  const offlineCount = proxies.filter(p => p.status === 'offline').length;
  const assignedCount = players.filter(p => p.assignedProxy).length;

  const typeCounts: Record<ProxyType, number> = {
    HTTP: proxies.filter(p => (p.type || 'HTTP') === 'HTTP').length,
    HTTPS: proxies.filter(p => p.type === 'HTTPS').length,
    SOCKS4: proxies.filter(p => p.type === 'SOCKS4').length,
    SOCKS5: proxies.filter(p => p.type === 'SOCKS5').length
  };

  const filteredProxies = proxies.filter(p => {
    if (typeFilter !== 'ALL' && (p.type || 'HTTP') !== typeFilter) return false;
    if (filterTab === 'online') return p.status === 'online';
    if (filterTab === 'offline') return p.status === 'offline';
    if (filterTab === 'assigned') return Boolean(p.assignedPlayerName);
    return true;
  }).filter(p => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return p.host.toLowerCase().includes(q) || 
           (p.type && p.type.toLowerCase().includes(q)) ||
           (p.city && p.city.toLowerCase().includes(q)) || 
           (p.country && p.country.toLowerCase().includes(q)) ||
           (p.assignedPlayerName && p.assignedPlayerName.toLowerCase().includes(q));
  });

  const typeBadgeColor = (type?: ProxyType) => {
    switch (type) {
      case 'HTTPS': return 'bg-indigo-100 text-indigo-800 border-indigo-200';
      case 'SOCKS5': return 'bg-purple-100 text-purple-800 border-purple-200';
      case 'SOCKS4': return 'bg-amber-100 text-amber-800 border-amber-200';
      default: return 'bg-sky-100 text-sky-800 border-sky-200';
    }
  };

  return (
    <div className="space-y-6 max-w-6xl">
      {/* 1. Header Banner & Actions */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="text-lg font-bold text-slate-900">Batch Proxy Manager & Protocol Routing</h3>
              <span className="bg-blue-100 text-blue-800 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                {proxies.length} Total
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Choose which proxy protocol type (HTTP, HTTPS, SOCKS4, SOCKS5) to attach to browser player slots, or remove individual/type groups anytime.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleValidateAllProxies}
            disabled={isValidatingAll || proxies.length === 0}
            className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs transition-all"
            title="Test connection health and auto-detect proxy types (HTTP, HTTPS, SOCKS4, SOCKS5)"
          >
            <ShieldCheck className={`w-3.5 h-3.5 ${isValidatingAll ? 'animate-pulse' : ''}`} />
            <span>
              {isValidatingAll
                ? `Detecting (${validatingProgress?.current}/${validatingProgress?.total})...`
                : 'Detect Types & Validate'}
            </span>
          </button>

          {isValidatingAll && (
            <button
              onClick={() => { cancelProbeRef.current = true; }}
              className="bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-bold px-3 py-2.5 rounded-xl text-xs flex items-center space-x-1.5"
              title="Stop background checking"
            >
              <Square className="w-3 h-3 fill-amber-700" />
              <span>Stop</span>
            </button>
          )}

          <button
            onClick={handleManualRotate}
            disabled={proxies.length === 0}
            className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs transition-all"
          >
            <Shuffle className="w-3.5 h-3.5" />
            <span>Rotate & Attach</span>
          </button>

          {proxies.length > 0 && onNavigateTab && (
            <button
              type="button"
              onClick={() => onNavigateTab('downloads')}
              className="bg-[#0b172a] hover:bg-slate-800 text-white font-bold px-3 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs"
              title="Open the Downloads tab to get the Portable Profile Manager or proxy extensions pack"
            >
              <Download className="w-3.5 h-3.5 text-cyan-400" />
              <span>Downloads</span>
            </button>
          )}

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
              className={`font-bold px-3.5 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 border transition-all ${
                confirmClearAll
                  ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-700 shadow-sm'
                  : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
              }`}
              title="Remove all proxies from pool and players"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{confirmClearAll ? 'Confirm Remove All' : 'Remove All Proxies'}</span>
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

      {errorMessage && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-xs font-medium flex items-center space-x-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* 2. Select Proxy Type to Stream / Attach to Browser Players + Remove by Type */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center space-x-2">
              <Link2 className="w-4 h-4 text-blue-600" />
              <h4 className="font-bold text-slate-900 text-sm">Select Proxy Type to Attach to Browser Players</h4>
            </div>
            <p className="text-[11px] text-slate-500">
              Choose which protocol type attaches to your player slots and extension tab bridge. (Embedded iframes cannot override browser proxies directly without a browser profile/extension.)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(['ALL', ...PROXY_TYPES] as const).map((typeOpt) => {
              const count = typeOpt === 'ALL' ? proxies.length : typeCounts[typeOpt];
              const isSelected = selectedAttachType === typeOpt;
              return (
                <button
                  key={typeOpt}
                  onClick={() => handleSelectAttachType(typeOpt)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center space-x-1.5 ${
                    isSelected
                      ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                      : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                  }`}
                >
                  <span>{typeOpt === 'ALL' ? 'All Types' : typeOpt}</span>
                  <span className={`px-1.5 py-0.2 rounded-md text-[10px] ${isSelected ? 'bg-blue-500 text-white' : 'bg-slate-200 text-slate-600'}`}>
                    {count}
                  </span>
                </button>
              );
            })}

            {assignedCount > 0 && (
              <button
                onClick={handleDetachAllFromPlayers}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 flex items-center space-x-1"
                title="Keep proxy list saved, but set all player slots to Direct (No Proxy)"
              >
                <Unplug className="w-3.5 h-3.5" />
                <span>Detach from Players</span>
              </button>
            )}
          </div>
        </div>

        {/* Quick Remove by Proxy Type (e.g. Remove HTTPS) */}
        {proxies.length > 0 && (
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[11px] font-semibold text-slate-500">Remove a particular proxy type:</span>
            <div className="flex flex-wrap items-center gap-2">
              {PROXY_TYPES.map((t) => {
                const count = typeCounts[t];
                if (count === 0) return null;
                return (
                  <button
                    key={t}
                    onClick={() => handleRemoveByType(t)}
                    className="bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 px-3 py-1 rounded-lg text-[11px] font-bold flex items-center space-x-1 transition-colors"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Remove {t} ({count})</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 3. Summary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Total Proxy Pool</p>
            <h4 className="text-2xl font-extrabold text-slate-900 mt-1">{proxies.length}</h4>
            <span className="text-[11px] text-blue-600 font-medium">
              {PROXY_TYPES.filter(t => typeCounts[t] > 0).map(t => `${t}: ${typeCounts[t]}`).join(' · ') || 'Empty pool'}
            </span>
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
            <p className="text-xs font-semibold text-slate-500">Attached Slots</p>
            <h4 className="text-2xl font-extrabold text-blue-900 mt-1">{assignedCount} / {players.length}</h4>
            <span className="text-[11px] text-slate-400 font-medium">Active protocol: {selectedAttachType}</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Server className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Geo Distribution</p>
            <h4 className="text-2xl font-extrabold text-slate-900 mt-1">
              {proxies.length > 0 ? `${new Set(proxies.map(p => p.countryCode || 'US')).size} Region${new Set(proxies.map(p => p.countryCode || 'US')).size === 1 ? '' : 's'}` : 'None'}
            </h4>
            <span className="text-[11px] text-slate-400 font-medium">Multi-location pool</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
            <MapPin className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* 4. Batch Uploader: Proxy Type Selector + Append vs Replace Mode */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center space-x-2">
            <Upload className="w-4 h-4 text-blue-600" />
            <h4 className="font-bold text-slate-900 text-sm">Import Proxies</h4>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Import Proxy Type selector */}
            <div className="flex items-center space-x-2 text-xs">
              <span className="font-semibold text-slate-600">Proxy Type:</span>
              <select
                value={importProxyType}
                onChange={(e) => setImportProxyType(e.target.value as ProxyType | 'AUTO')}
                className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="AUTO">Auto-Detect (Recommended)</option>
                {PROXY_TYPES.map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>

            {/* Import Mode Selector: Append vs Replace */}
            <div className="flex items-center space-x-2 bg-slate-100 p-1 rounded-xl text-xs font-semibold">
              <button
                type="button"
                onClick={() => setImportMode('append')}
                className={`px-3 py-1 rounded-lg transition-all ${importMode === 'append' ? 'bg-white text-blue-600 shadow-xs' : 'text-slate-600'}`}
              >
                Append (Add to {proxies.length})
              </button>
              <button
                type="button"
                onClick={() => setImportMode('replace')}
                className={`px-3 py-1 rounded-lg transition-all ${importMode === 'replace' ? 'bg-white text-rose-600 shadow-xs' : 'text-slate-600'}`}
              >
                Replace Existing
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* File Picker with MULTIPLE file support */}
          <div 
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-slate-200 hover:border-blue-500 bg-slate-50 hover:bg-blue-50/40 rounded-2xl p-6 text-center cursor-pointer transition-all flex flex-col items-center justify-center"
          >
            <FileText className="w-8 h-8 text-slate-400 mb-2" />
            <p className="text-xs font-bold text-slate-800">
              Choose .txt, .csv, or .json Proxy Files ({importProxyType === 'AUTO' ? 'Auto-Detect Type' : importProxyType})
            </p>
            <p className="text-[11px] text-slate-400 mt-1">Supports JSON arrays, IP:PORT, IP:PORT:USER:PASS, or protocol://IP:PORT</p>
            <span className="mt-3 bg-white border border-slate-200 px-3 py-1 rounded-lg text-xs font-bold text-blue-600 shadow-2xs">
              Select Files
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.csv,.json,application/json"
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
              placeholder={`Paste JSON array or lines — protocols & locations auto-detect:\n[{"proxy":"socks4://37.26.86.206:4145","protocol":"socks4",...}]\n45.38.107.97:6014:user:pass\nsocks5://198.23.243.226:6361`}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <div className="flex items-center justify-between gap-2 mt-2">
              <div className="text-[11px] text-slate-500 font-medium truncate">
                {pastePreviewSummary
                  ? pastePreviewSummary.text
                  : importProxyType === 'AUTO'
                    ? 'Auto-detects JSON proxy lists, schemes, ports, and live handshakes.'
                    : `Forcing unschemed entries to ${importProxyType}.`}
              </div>
              <button
                type="submit"
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-5 py-2 rounded-xl text-xs flex items-center space-x-1.5 shadow-xs shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {importMode === 'append'
                    ? `Import${importProxyType === 'AUTO' ? ' & Detect' : ` ${importProxyType}`}`
                    : `Replace${importProxyType === 'AUTO' ? ' & Detect' : ` (${importProxyType})`}`}
                </span>
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* 5. Filter Bar, Search & Table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col lg:flex-row items-center justify-between gap-3 bg-slate-50/50">
          <div className="flex flex-wrap items-center gap-2">
            {/* Status Filter Tabs */}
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
                Online ({onlineCount})
              </button>
              <button
                onClick={() => setFilterTab('offline')}
                className={`px-3 py-1.5 rounded-lg transition-all ${filterTab === 'offline' ? 'bg-white text-rose-700 shadow-xs' : 'text-slate-600'}`}
              >
                Offline ({offlineCount})
              </button>
              <button
                onClick={() => setFilterTab('assigned')}
                className={`px-3 py-1.5 rounded-lg transition-all ${filterTab === 'assigned' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'}`}
              >
                Attached ({assignedCount})
              </button>
            </div>

            {/* Table Type Filter Dropdown */}
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as ProxyType | 'ALL')}
              className="bg-white border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="ALL">Filter: All Types</option>
              {PROXY_TYPES.map(t => (
                <option key={t} value={t}>Filter: {t} ({typeCounts[t]})</option>
              ))}
            </select>
          </div>

          {/* Search & Purge */}
          <div className="flex items-center space-x-2 w-full lg:w-auto">
            <input
              type="text"
              placeholder="Search IP, type, city, or player..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="bg-white border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 w-full lg:w-52"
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
                <th className="px-6 py-3">Proxy Type</th>
                <th className="px-6 py-3">Proxy Host & Port</th>
                <th className="px-6 py-3">Geo-Location & City</th>
                <th className="px-6 py-3">Connection Health</th>
                <th className="px-6 py-3">Attached Player</th>
                <th className="px-6 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 font-mono">
              {filteredProxies.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center font-sans text-slate-400">
                    {proxies.length === 0
                      ? 'Proxy pool is empty. Import HTTP, HTTPS, SOCKS4, or SOCKS5 proxies above.'
                      : 'No proxies match the current filters.'}
                  </td>
                </tr>
              ) : (
                filteredProxies.map((proxy) => {
                  const flag = getFlagEmoji(proxy.countryCode || 'US');
                  const isOnline = proxy.status === 'online';
                  const isOffline = proxy.status === 'offline';
                  const isChecking = proxy.status === 'checking';
                  const currentType: ProxyType = proxy.type || 'HTTP';

                  return (
                    <tr key={proxy.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-6 py-3.5 font-sans">
                        <select
                          value={currentType}
                          onChange={(e) => handleChangeSingleProxyType(proxy.id, e.target.value as ProxyType)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border cursor-pointer focus:outline-none ${typeBadgeColor(currentType)}`}
                          title="Change protocol type for this proxy"
                        >
                          {PROXY_TYPES.map(t => (
                            <option key={t} value={t}>{t}</option>
                          ))}
                        </select>
                      </td>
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
                            Ready to Test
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
                        <div className="inline-flex items-center space-x-1.5">
                          <button
                            onClick={() => handleCheckSingleProxy(proxy.id)}
                            disabled={isChecking}
                            className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1 rounded-lg text-xs font-semibold"
                          >
                            {isChecking ? '...' : 'Test IP'}
                          </button>
                          <button
                            onClick={() => handleRemoveSingleProxy(proxy.id)}
                            className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-colors"
                            title={`Remove ${currentType} proxy ${proxy.host}:${proxy.port}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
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
              Showing {filteredProxies.length} of {proxies.length} proxies.
            </span>
            <button
              onClick={() => onNavigateTab('players')}
              className="text-blue-600 font-bold hover:underline flex items-center space-x-1"
            >
              <span>Attach & Manage in Player Manager</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
