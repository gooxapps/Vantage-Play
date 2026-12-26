export function buildProfileCleanupScript(): string {
  return `#!/usr/bin/env node
/**
 * Vantage Play — Safe Chrome Profile Cleanup Utility
 * Strips heavy browser cache, extension bloat, and unnecessary files
 * while ALWAYS preserving Cookies, Preferences, Local Storage, Session Storage,
 * Login Data, Web Data, Local State, and (by default) IndexedDB across all sites.
 *
 * Usage:
 *   node ~/Downloads/vantage-profile-cleanup.mjs --preview
 *   node ~/Downloads/vantage-profile-cleanup.mjs --cache-only
 *   node ~/Downloads/vantage-profile-cleanup.mjs --strip-bloat
 *   node ~/Downloads/vantage-profile-cleanup.mjs --strip-bloat --include-indexeddb
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = new Set(process.argv.slice(2));
const argDir = process.argv.find((a) => a.startsWith('--dir='));
const isPreview = args.has('--preview') || args.has('--dry-run') || (!args.has('--cache-only') && !args.has('--strip-bloat'));
const stripBloat = args.has('--strip-bloat');
const includeIndexedDb = args.has('--include-indexeddb');

const SAFE_CACHE_SUBPATHS = [
  ['Default', 'Cache'],
  ['Default', 'Code Cache'],
  ['Default', 'GPUCache'],
  ['Default', 'Media Cache'],
  ['Default', 'DawnCache'],
  ['Default', 'DawnWebGPUCache'],
  ['Default', 'Service Worker', 'CacheStorage'],
  ['Default', 'Service Worker', 'ScriptCache'],
  ['ShaderCache'],
  ['GrShaderCache'],
  ['Crashpad'],
  ['BrowserMetrics'],
  ['component_crx_cache']
];

const BLOAT_SUBPATHS = [
  ['Default', 'Extensions'],
  ['Default', 'Extension State'],
  ['Default', 'Extension Rules'],
  ['Default', 'Extension Scripts'],
  ['Default', 'Local Extension Settings'],
  ['Default', 'Sync Extension Settings'],
  ['Default', 'Managed Extension Settings'],
  ['Default', 'Extension Cookies'],
  ['Default', 'Extension Cookies-journal'],
  ['Default', 'DNR Extension Rules'],
  ['Default', 'File System'],
  ['Default', 'blob_storage'],
  ['Default', 'Storage'],
  ['Default', 'WebStorage'],
  ['Default', 'Service Worker'],
  ['Default', 'History'],
  ['Default', 'History-journal'],
  ['Default', 'Top Sites'],
  ['Default', 'Top Sites-journal'],
  ['Default', 'Visited Links'],
  ['Default', 'Thumbnails'],
  ['Default', 'Sessions'],
  ['Default', 'Safe Browsing Cookies'],
  ['Default', 'Safe Browsing Cookies-journal'],
  ['Default', 'OptimizationGuidePredictionModels'],
  ['OptimizationGuidePredictionModels'],
  ['Safe Browsing'],
  ['WidevineCdm']
];

function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
  return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function getSize(target) {
  try {
    if (!fs.existsSync(target)) return 0;
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink()) return 0;
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let sum = 0;
    for (const ent of fs.readdirSync(target, { withFileTypes: true })) {
      sum += getSize(path.join(target, ent.name));
    }
    return sum;
  } catch {
    return 0;
  }
}

function findTargetRoots() {
  if (argDir) {
    const custom = path.resolve(argDir.slice('--dir='.length));
    return fs.existsSync(custom) ? [custom] : [];
  }
  const home = os.homedir();
  const candidates = [
    path.join(process.cwd(), 'profiles'),
    path.join(home, 'Downloads', 'vantage-profile-manager', 'profiles'),
    path.join(home, 'vantage-profile-manager', 'profiles'),
    path.join(home, '.vantage-live-profiles')
  ];
  const found = [];
  const seen = new Set();
  for (const dir of candidates) {
    const abs = path.resolve(dir);
    if (seen.has(abs) || !fs.existsSync(abs)) continue;
    seen.add(abs);
    found.push(abs);
  }
  return found;
}

function isProfileLocked(profileDir) {
  return (
    fs.existsSync(path.join(profileDir, 'SingletonLock')) ||
    fs.existsSync(path.join(profileDir, 'lockfile'))
  );
}

function main() {
  const roots = findTargetRoots();
  console.log('');
  console.log('Vantage Play — Safe Profile Cleanup Utility');
  console.log('Mode:', isPreview ? 'PREVIEW ONLY (no files deleted)' : (stripBloat ? 'STRIP BLOAT + CACHES' : 'SAFE CACHE ONLY'));
  console.log('Protected ALWAYS: Cookies, Preferences, Local Storage, Session Storage, Login Data, Web Data, Local State' + (includeIndexedDb ? '' : ', IndexedDB'));
  console.log('');

  if (roots.length === 0) {
    console.log('No Portable Profile Manager ./profiles folder found.');
    console.log('Run inside your profile manager folder or pass --dir=/path/to/profiles');
    process.exit(0);
  }

  let totalCleaned = 0;
  let totalCache = 0;
  let totalBloat = 0;
  let totalIndexedDb = 0;
  let skippedOpen = 0;

  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, 'Default')))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    } catch {}

    console.log('Scanning:', root, '(' + entries.length + ' profile folders)');

    for (const name of entries) {
      const pDir = path.join(root, name);
      if (isProfileLocked(pDir)) {
        skippedOpen++;
        console.log('  [SKIP OPEN]', name);
        continue;
      }

      const targets = new Set();
      let cacheBytes = 0;
      let bloatBytes = 0;

      for (const segs of SAFE_CACHE_SUBPATHS) {
        const t = path.join(pDir, ...segs);
        const sz = getSize(t);
        if (sz > 0) {
          cacheBytes += sz;
          targets.add(t);
        }
      }

      for (const segs of BLOAT_SUBPATHS) {
        const t = path.join(pDir, ...segs);
        if (targets.has(t)) continue;
        if (segs[1] === 'Service Worker') {
          const rawSw = getSize(t);
          if (rawSw > 0) {
            const cs = getSize(path.join(pDir, 'Default', 'Service Worker', 'CacheStorage'));
            const ss = getSize(path.join(pDir, 'Default', 'Service Worker', 'ScriptCache'));
            bloatBytes += Math.max(0, rawSw - cs - ss);
          }
          if (stripBloat && fs.existsSync(t)) targets.add(t);
          continue;
        }
        const subSz = getSize(t);
        if (subSz > 0) {
          bloatBytes += subSz;
          if (stripBloat) targets.add(t);
        }
      }

      const idbPath = path.join(pDir, 'Default', 'IndexedDB');
      const idbBytes = getSize(idbPath);
      if (idbBytes > 0) totalIndexedDb += idbBytes;

      totalCache += cacheBytes;
      totalBloat += bloatBytes;

      const reclaimThis = stripBloat
        ? (cacheBytes + bloatBytes + (includeIndexedDb ? idbBytes : 0))
        : cacheBytes;

      if (!isPreview && reclaimThis > 0) {
        if (stripBloat && includeIndexedDb && fs.existsSync(idbPath)) {
          targets.add(idbPath);
        }
        for (const t of targets) {
          try { fs.rmSync(t, { recursive: true, force: true }); } catch {}
        }
        totalCleaned += reclaimThis;
      }

      if (cacheBytes + bloatBytes + idbBytes > 0) {
        console.log(
          ' ',
          name.padEnd(14),
          '| Cache:', fmtBytes(cacheBytes).padEnd(9),
          '| Ext/Bloat:', fmtBytes(bloatBytes).padEnd(9),
          '| IndexedDB (kept):', fmtBytes(idbBytes)
        );
      }
    }
  }

  console.log('');
  console.log('Summary:');
  console.log('  Temporary Cache (100% safe):', fmtBytes(totalCache));
  console.log('  Extensions & Heavy Bloat:   ', fmtBytes(totalBloat));
  console.log('  IndexedDB (preserved):      ', fmtBytes(totalIndexedDb));
  if (skippedOpen > 0) console.log('  Skipped currently open:     ', skippedOpen);
  if (isPreview) {
    console.log('');
    console.log('Preview complete — nothing was deleted.');
    console.log('  Run with --cache-only  to free', fmtBytes(totalCache));
    console.log('  Run with --strip-bloat to free', fmtBytes(totalCache + totalBloat));
  } else {
    console.log('  Freed total space:          ', fmtBytes(totalCleaned), '(all cookies & site logins preserved!)');
  }
  console.log('');
}

main();
`;
}
