export interface ParsedAccountPresence {
  email: string;
  existingSlots: number[];
  isMissing: boolean;
}

export interface ParsedBrowserProfileFolder {
  id: string;
  dirName: string;
  rootPath: string;
  displayName: string;
  accounts: string[];
  accountDetails: ParsedAccountPresence[];
  existingAccounts: ParsedAccountPresence[];
  missingAccounts: string[];
  importStatus: 'all_imported' | 'partial_missing' | 'new_profile';
  fileCount: number;
  estimatedBytes: number;
  hasCookies: boolean;
}

export interface ProposedSlotPlan {
  slot: number;
  sourceDirName: string;
  displayName: string;
  email: string;
  authuserIndex: number;
  role: 'primary' | 'sub_account';
}

export interface SubAccountScanReport {
  scannedAt: string;
  existingAccountMap: Record<string, number[]>;
  profiles: ParsedBrowserProfileFolder[];
  proposedSlots: ProposedSlotPlan[];
  totals: {
    foldersScanned: number;
    alreadyExistsCount: number;
    partialMissingCount: number;
    newProfilesCount: number;
    totalAccountsDetected: number;
    missingSubAccountsCount: number;
  };
}

function safeParseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function extractEmailsFromPreferencesJson(prefs: any, localStateEntry?: any): {
  displayName: string;
  accounts: string[];
} {
  const emailMap = new Map<string, string>();
  const addEmail = (raw: unknown) => {
    const val = String(raw || '').trim();
    if (!val || !val.includes('@')) return;
    const key = val.toLowerCase();
    if (!emailMap.has(key)) emailMap.set(key, val);
  };

  let displayName = '';
  if (prefs && typeof prefs === 'object') {
    if (prefs.profile && prefs.profile.name) {
      displayName = String(prefs.profile.name).trim();
    }
    if (Array.isArray(prefs.account_info)) {
      for (const acc of prefs.account_info) {
        if (!acc || typeof acc !== 'object') continue;
        addEmail(acc.email);
      }
    }
    if (Array.isArray(prefs.last_downloaded_gaia_info)) {
      for (const acc of prefs.last_downloaded_gaia_info) {
        if (acc && typeof acc === 'object' && acc.email) addEmail(acc.email);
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
      for (const val of Object.values(prefs.profile.info_cache) as any[]) {
        if (val && val.user_name) addEmail(val.user_name);
      }
    }
  }

  if (localStateEntry && typeof localStateEntry === 'object') {
    if (!displayName && localStateEntry.name) {
      displayName = String(localStateEntry.name).trim();
    }
    if (localStateEntry.user_name) {
      addEmail(localStateEntry.user_name);
    }
    if (localStateEntry.gaia_name && String(localStateEntry.gaia_name).includes('@')) {
      addEmail(localStateEntry.gaia_name);
    }
  }

  return {
    displayName,
    accounts: Array.from(emailMap.values())
  };
}

export function extractExistingSlotsFromManagerState(managerStateJson: any): Record<string, number[]> {
  const map: Record<string, Set<number>> = {};
  const addSlot = (email: unknown, slot: number) => {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return;
    if (!map[clean]) map[clean] = new Set<number>();
    map[clean].add(slot);
  };

  if (managerStateJson && managerStateJson.profiles && typeof managerStateJson.profiles === 'object') {
    for (const [k, meta] of Object.entries(managerStateJson.profiles) as [string, any][]) {
      const slot = Number(k);
      if (!Number.isInteger(slot) || slot < 1 || !meta) continue;
      if (meta.primaryAccount) addSlot(meta.primaryAccount, slot);
      if (meta.email) addSlot(meta.email, slot);
      if (!meta.primaryAccount && Array.isArray(meta.accounts)) {
        for (const a of meta.accounts) addSlot(a, slot);
      }
    }
  }

  const out: Record<string, number[]> = {};
  for (const [k, set] of Object.entries(map)) {
    out[k] = Array.from(set).sort((a, b) => a - b);
  }
  return out;
}

export async function parseBrowserProfileFiles(
  files: FileList | File[],
  existingManagerStateText?: string
): Promise<SubAccountScanReport> {
  const fileArr = Array.from(files || []);
  const existingMapSets: Record<string, Set<number>> = {};

  const addExistingSlot = (email: string, slot: number) => {
    const key = email.trim().toLowerCase();
    if (!key) return;
    if (!existingMapSets[key]) existingMapSets[key] = new Set<number>();
    existingMapSets[key].add(slot);
  };

  if (existingManagerStateText) {
    const parsedState = safeParseJson(existingManagerStateText);
    const extracted = extractExistingSlotsFromManagerState(parsedState);
    for (const [k, slots] of Object.entries(extracted)) {
      for (const s of slots) addExistingSlot(k, s);
    }
  }

  // Group files by Chrome profile folder (handles both `User Data/Profile X/...` and `profiles/profile_N/Default/...`)
  interface FolderBucket {
    id: string;
    dirName: string;
    rootPath: string;
    isPortableSlot: boolean;
    portableSlotNum: number;
    fileCount: number;
    estimatedBytes: number;
    hasCookies: boolean;
    prefsText?: string;
    localStateText?: string;
  }

  const buckets = new Map<string, FolderBucket>();
  const rootLocalStates = new Map<string, any>();

  for (const file of fileArr) {
    const rel = String((file as any).webkitRelativePath || file.name || '').replace(/\\/g, '/');
    const parts = rel.split('/').filter(Boolean);

    // Check if user included manager-state.json in the selected folder
    if (parts[parts.length - 1] === 'manager-state.json') {
      try {
        const txt = await file.text();
        const st = safeParseJson(txt);
        const extracted = extractExistingSlotsFromManagerState(st);
        for (const [k, slots] of Object.entries(extracted)) {
          for (const s of slots) addExistingSlot(k, s);
        }
      } catch {}
      continue;
    }

    // Detect Local State at root of Chrome folder
    if (parts[parts.length - 1] === 'Local State') {
      try {
        const lsJson = safeParseJson(await file.text());
        const prefix = parts.slice(0, -1).join('/');
        if (lsJson) rootLocalStates.set(prefix, lsJson);
      } catch {}
      continue;
    }

    // Match portable slot `profile_12/Default/...`
    const portableIdx = parts.findIndex((seg) => /^profile_\d+$/i.test(seg));
    if (portableIdx !== -1) {
      const slotName = parts[portableIdx];
      const slotNum = Number(slotName.replace(/^profile_/i, '')) || 0;
      const key = 'portable:' + parts.slice(0, portableIdx + 1).join('/');
      if (!buckets.has(key)) {
        buckets.set(key, {
          id: key,
          dirName: slotName,
          rootPath: parts.slice(0, portableIdx + 1).join('/'),
          isPortableSlot: true,
          portableSlotNum: slotNum,
          fileCount: 0,
          estimatedBytes: 0,
          hasCookies: false
        });
      }
      const b = buckets.get(key)!;
      b.fileCount++;
      b.estimatedBytes += file.size || 0;
      const tail = parts.slice(portableIdx + 1).join('/');
      if (tail === 'Default/Preferences' || tail === 'Preferences') {
        try { b.prefsText = await file.text(); } catch {}
      } else if (tail.endsWith('/Cookies') || tail === 'Cookies') {
        b.hasCookies = true;
      }
      continue;
    }

    // Match Chrome `Default/...` or `Profile N/...`
    const chromeIdx = parts.findIndex((seg) => seg === 'Default' || /^Profile \d+$/i.test(seg));
    if (chromeIdx !== -1) {
      const dirName = parts[chromeIdx];
      const parentPrefix = parts.slice(0, chromeIdx).join('/');
      const key = 'chrome:' + parentPrefix + '/' + dirName;
      if (!buckets.has(key)) {
        buckets.set(key, {
          id: key,
          dirName,
          rootPath: parentPrefix || '(selected folder)',
          isPortableSlot: false,
          portableSlotNum: 0,
          fileCount: 0,
          estimatedBytes: 0,
          hasCookies: false
        });
      }
      const b = buckets.get(key)!;
      b.fileCount++;
      b.estimatedBytes += file.size || 0;
      const tail = parts.slice(chromeIdx + 1).join('/');
      if (tail === 'Preferences') {
        try { b.prefsText = await file.text(); } catch {}
      } else if (tail === 'Network/Cookies' || tail === 'Cookies') {
        b.hasCookies = true;
      }
      continue;
    }

    // Fallback if user selected standalone `Preferences` file(s) directly
    if (parts[parts.length - 1] === 'Preferences') {
      const dirName = parts.length >= 2 ? parts[parts.length - 2] : 'Selected Profile';
      const key = 'file:' + rel;
      const txt = await file.text().catch(() => '');
      buckets.set(key, {
        id: key,
        dirName,
        rootPath: rel,
        isPortableSlot: false,
        portableSlotNum: 0,
        fileCount: 1,
        estimatedBytes: file.size || 0,
        hasCookies: false,
        prefsText: txt
      });
    }
  }

  // Register any portable slots loaded inside the folder first so Chrome diff sees them as existing!
  for (const b of buckets.values()) {
    if (!b.isPortableSlot || b.portableSlotNum < 1 || !b.prefsText) continue;
    const prefs = safeParseJson(b.prefsText);
    const extracted = extractEmailsFromPreferencesJson(prefs);
    if (extracted.accounts.length === 1) {
      addExistingSlot(extracted.accounts[0], b.portableSlotNum);
    } else if (extracted.accounts.length > 1) {
      // Unsplit portable folder: mark its first email as occupying portableSlotNum
      addExistingSlot(extracted.accounts[0], b.portableSlotNum);
    }
  }

  const existingAccountMap: Record<string, number[]> = {};
  let maxUsedSlot = 0;
  for (const [emailKey, slotSet] of Object.entries(existingMapSets)) {
    const arr = Array.from(slotSet).sort((a, b) => a - b);
    existingAccountMap[emailKey] = arr;
    for (const s of arr) {
      if (s > maxUsedSlot) maxUsedSlot = s;
    }
  }
  for (const b of buckets.values()) {
    if (b.isPortableSlot && b.portableSlotNum > maxUsedSlot) {
      maxUsedSlot = b.portableSlotNum;
    }
  }

  const parsedFolders: ParsedBrowserProfileFolder[] = [];
  const proposedSlots: ProposedSlotPlan[] = [];
  let nextSlotCursor = maxUsedSlot + 1;

  // Sort buckets deterministically
  const sortedBuckets = Array.from(buckets.values()).sort((a, b) => {
    if (a.isPortableSlot !== b.isPortableSlot) return a.isPortableSlot ? -1 : 1;
    if (a.dirName === 'Default') return -1;
    if (b.dirName === 'Default') return 1;
    return a.dirName.localeCompare(b.dirName, undefined, { numeric: true });
  });

  for (const b of sortedBuckets) {
    const prefs = b.prefsText ? safeParseJson(b.prefsText) : null;
    const lsRoot = b.rootPath === '(selected folder)' ? '' : b.rootPath;
    const lsJson = rootLocalStates.get(lsRoot);
    const lsEntry = lsJson && lsJson.profile && lsJson.profile.info_cache
      ? lsJson.profile.info_cache[b.dirName]
      : null;

    const { displayName, accounts } = extractEmailsFromPreferencesJson(prefs, lsEntry);
    const cleanName = displayName || b.dirName;

    const accountDetails: ParsedAccountPresence[] = accounts.map((email) => {
      const slots = existingAccountMap[email.toLowerCase()] || [];
      return {
        email,
        existingSlots: slots,
        isMissing: slots.length === 0
      };
    });

    const existingAccounts = accountDetails.filter((a) => !a.isMissing);
    const missingAccounts = accountDetails.filter((a) => a.isMissing).map((a) => a.email);

    let importStatus: 'all_imported' | 'partial_missing' | 'new_profile' = 'new_profile';
    if (accounts.length > 0 && missingAccounts.length === 0) {
      importStatus = 'all_imported';
    } else if (existingAccounts.length > 0 && missingAccounts.length > 0) {
      importStatus = 'partial_missing';
    } else if (b.isPortableSlot && missingAccounts.length === 0) {
      importStatus = 'all_imported';
    } else if (b.isPortableSlot && missingAccounts.length > 0) {
      importStatus = 'partial_missing';
    }

    // Build separated sub-account slot plan for every MISSING account (zero duplicates!)
    const folderEmailsLower = accounts.map((e) => e.toLowerCase());
    for (const email of missingAccounts) {
      if (nextSlotCursor > 500) break;
      const authIdx = Math.max(0, folderEmailsLower.indexOf(email.toLowerCase()));
      proposedSlots.push({
        slot: nextSlotCursor++,
        sourceDirName: b.dirName,
        displayName: cleanName + ' · ' + email.split('@')[0],
        email,
        authuserIndex: authIdx,
        role: authIdx === 0 && existingAccounts.length === 0 ? 'primary' : 'sub_account'
      });
    }

    parsedFolders.push({
      id: b.id,
      dirName: b.dirName,
      rootPath: b.rootPath,
      displayName: cleanName,
      accounts,
      accountDetails,
      existingAccounts,
      missingAccounts,
      importStatus,
      fileCount: b.fileCount,
      estimatedBytes: b.estimatedBytes,
      hasCookies: b.hasCookies
    });
  }

  return {
    scannedAt: new Date().toISOString(),
    existingAccountMap,
    profiles: parsedFolders,
    proposedSlots,
    totals: {
      foldersScanned: parsedFolders.length,
      alreadyExistsCount: parsedFolders.filter((p) => p.importStatus === 'all_imported').length,
      partialMissingCount: parsedFolders.filter((p) => p.importStatus === 'partial_missing').length,
      newProfilesCount: parsedFolders.filter((p) => p.importStatus === 'new_profile').length,
      totalAccountsDetected: parsedFolders.reduce((s, p) => s + p.accounts.length, 0),
      missingSubAccountsCount: proposedSlots.length
    }
  };
}
