/**
 * WavePilot Local Storage Layer
 * Primary persistence: IndexedDB (`wavepilot-db`) for settings, mappings,
 * calibration offsets, hands-free notes, and trained offline voice acoustic profiles.
 * Fast mirror: localStorage for immediate initial paint before IDB resolves.
 */

const DB_NAME = 'wavepilot-db';
const DB_VERSION = 1;
const LS_SETTINGS_KEY = 'wavepilot_settings_v1';

const STORES = {
  kv: 'kv',
  notes: 'notes',
  voiceProfiles: 'voiceProfiles',
  events: 'events'
};

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('Storage unavailable'));
      return;
    }
    const timer = setTimeout(() => reject(new Error('Storage timed out')), 900);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORES.kv)) {
          db.createObjectStore(STORES.kv, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORES.notes)) {
          db.createObjectStore(STORES.notes, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.voiceProfiles)) {
          db.createObjectStore(STORES.voiceProfiles, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.events)) {
          db.createObjectStore(STORES.events, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        resolve(req.result);
      };
      req.onerror = () => {
        clearTimeout(timer);
        reject(req.error || new Error('Failed to open storage'));
      };
      req.onblocked = () => {
        clearTimeout(timer);
        reject(new Error('Storage blocked'));
      };
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
  return dbPromise;
}

function txRun(storeName, mode, operation) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Storage op timed out')), 900);
        try {
          const tx = db.transaction(storeName, mode);
          const store = tx.objectStore(storeName);
          const req = operation(store);
          req.onsuccess = () => {
            clearTimeout(timer);
            resolve(req.result);
          };
          req.onerror = () => {
            clearTimeout(timer);
            reject(req.error);
          };
        } catch (err) {
          clearTimeout(timer);
          reject(err);
        }
      })
  );
}

export function readSettingsFast() {
  try {
    const raw = localStorage.getItem(LS_SETTINGS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeSettingsFast(settings) {
  try {
    localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in restricted browsing contexts
  }
}

export async function kvGet(key, fallback = null) {
  try {
    const record = await txRun(STORES.kv, 'readonly', (s) => s.get(key));
    return record ? record.value : fallback;
  } catch {
    return fallback;
  }
}

export async function kvSet(key, value) {
  if (key === 'settings') {
    writeSettingsFast(value);
  }
  try {
    await txRun(STORES.kv, 'readwrite', (s) => s.put({ key, value, updatedAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

export async function getAllNotes() {
  try {
    const items = await txRun(STORES.notes, 'readonly', (s) => s.getAll());
    return (items || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  } catch {
    return [];
  }
}

export async function saveNote(note) {
  try {
    await txRun(STORES.notes, 'readwrite', (s) => s.put(note));
    return true;
  } catch {
    return false;
  }
}

export async function deleteNote(id) {
  try {
    await txRun(STORES.notes, 'readwrite', (s) => s.delete(id));
    return true;
  } catch {
    return false;
  }
}

export async function getAllVoiceProfiles() {
  try {
    return (await txRun(STORES.voiceProfiles, 'readonly', (s) => s.getAll())) || [];
  } catch {
    return [];
  }
}

export async function saveVoiceProfile(profile) {
  try {
    await txRun(STORES.voiceProfiles, 'readwrite', (s) => s.put(profile));
    return true;
  } catch {
    return false;
  }
}

export async function deleteVoiceProfile(id) {
  try {
    await txRun(STORES.voiceProfiles, 'readwrite', (s) => s.delete(id));
    return true;
  } catch {
    return false;
  }
}

export async function getStorageSummary() {
  const summary = {
    kvCount: 0,
    notesCount: 0,
    voiceProfilesCount: 0,
    usageBytes: null,
    quotaBytes: null
  };
  try {
    const db = await openDb();
    const countStore = (name) =>
      new Promise((resolve) => {
        const tx = db.transaction(name, 'readonly');
        const req = tx.objectStore(name).count();
        req.onsuccess = () => resolve(req.result || 0);
        req.onerror = () => resolve(0);
      });
    summary.kvCount = await countStore(STORES.kv);
    summary.notesCount = await countStore(STORES.notes);
    summary.voiceProfilesCount = await countStore(STORES.voiceProfiles);
  } catch {
    // Fallback counts remain 0
  }
  if (navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const est = await navigator.storage.estimate();
      summary.usageBytes = est.usage ?? null;
      summary.quotaBytes = est.quota ?? null;
    } catch {
      // Ignore estimate failure
    }
  }
  return summary;
}

export async function exportAllData() {
  return {
    app: 'wavepilot',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: await kvGet('settings', null),
    handMappings: await kvGet('handMappings', null),
    headMappings: await kvGet('headMappings', null),
    voiceMappings: await kvGet('voiceMappings', null),
    notes: await getAllNotes(),
    voiceProfiles: await getAllVoiceProfiles()
  };
}
