import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  onSnapshot,
  type Unsubscribe,
} from 'firebase/firestore';

export const CLIENT_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'client-' + Math.random().toString(36).slice(2) + Date.now();

export interface WheelData {
  id: string;
  title: string;
  options: string[];
  spinDuration: number; // in milliseconds
  updatedAt?: number;
}

export interface SpinResult {
  room: string;
  winner: string;
  winnerIndex: number;
  timestamp: number;
}

export type SaveStatus = 'cloud' | 'server' | 'local' | 'error';

export interface SaveResult {
  status: SaveStatus;
  error?: string;
  wheel: WheelData;
}

export const DEFAULT_PRESET_WHEEL: WheelData = {
  id: 'standard',
  title: 'Standard Glücksrad',
  spinDuration: 6000,
  updatedAt: 1,
  options: [
    '10 Punkte',
    'Popcorn (groß)',
    '5 Punkte',
    '20 Punkte',
    '5 Punkte',
    '10 Punkte',
    'Popcorn (klein)',
    '10 Punkte',
    'Niete',
    '20 Punkte',
    '30 Punkte',
    '5 Punkte',
    '10 Punkte',
    'Niete',
    '20 Punkte',
    '5 Punkte',
  ],
};

const firebaseConfig = {
  apiKey: 'AIzaSyD1-XPnOS110gaIOKw6SLjOkfUbs01ZNno',
  authDomain: 'gl-cksrad.firebaseapp.com',
  projectId: 'gl-cksrad',
  storageBucket: 'gl-cksrad.firebasestorage.app',
  messagingSenderId: '180016094432',
  appId: '1:180016094432:web:1c500d213e4dad85730485',
  measurementId: 'G-P0G7P4MX2L',
};

// Initialize Firebase safely
export const firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(firebaseApp);

const LOCAL_STORAGE_KEY = 'gluecksrad_saved_wheels';

function toTimestamp(val: any): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof val.toMillis === 'function') return val.toMillis();
  if (val && typeof val.seconds === 'number') return val.seconds * 1000;
  return 0;
}

function normalizeWheel(raw: any, fallbackId?: string): WheelData | null {
  const id = String(raw?.id || fallbackId || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]/g, '');
  if (!id) return null;
  const options = Array.isArray(raw?.options)
    ? raw.options.map((o: any) => String(o ?? '').trim()).filter((o: string) => o.length > 0)
    : [...DEFAULT_PRESET_WHEEL.options];
  return {
    id,
    title: String(raw?.title || id).trim().substring(0, 60) || id,
    options,
    spinDuration: Math.max(1000, Math.min(30000, Number(raw?.spinDuration) || 6000)),
    updatedAt: toTimestamp(raw?.updatedAt),
  };
}

function mergeWheelLists(...lists: WheelData[][]): WheelData[] {
  const map = new Map<string, WheelData>();

  for (const list of lists) {
    for (const item of list) {
      if (!item || !item.id) continue;
      const prev = map.get(item.id);
      if (!prev) {
        map.set(item.id, { ...item, options: [...item.options] });
      } else {
        const prevTs = prev.updatedAt || 0;
        const nextTs = item.updatedAt || 0;
        // Strict > so equal or missing timestamps never clobber local state
        if (nextTs > prevTs) {
          map.set(item.id, { ...item, options: [...item.options] });
        }
      }
    }
  }

  if (!map.has(DEFAULT_PRESET_WHEEL.id)) {
    map.set(DEFAULT_PRESET_WHEEL.id, { ...DEFAULT_PRESET_WHEEL, options: [...DEFAULT_PRESET_WHEEL.options] });
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.id === DEFAULT_PRESET_WHEEL.id) return -1;
    if (b.id === DEFAULT_PRESET_WHEEL.id) return 1;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
}

export function saveWheelLocally(wheel: WheelData): boolean {
  const local = getLocalWheels();
  const stamped: WheelData = {
    ...wheel,
    id: wheel.id.toLowerCase().trim().replace(/[^a-z0-9_-]/g, ''),
    options: wheel.options.map((o) => String(o).trim()).filter((o) => o.length > 0),
    updatedAt: wheel.updatedAt || Date.now(),
  };
  if (!stamped.id) return false;
  const existingIdx = local.findIndex((w) => w.id === stamped.id);
  if (existingIdx >= 0) {
    local[existingIdx] = stamped;
  } else {
    local.unshift(stamped);
  }
  return saveLocalWheels(local);
}

export function getLocalWheels(): WheelData[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const normalized = parsed
          .map((w) => normalizeWheel(w))
          .filter((w): w is WheelData => w !== null);
        if (normalized.length > 0) {
          return mergeWheelLists(normalized);
        }
      }
    }
  } catch (e) {
    console.warn('LocalStorage read error:', e);
  }
  return [{ ...DEFAULT_PRESET_WHEEL }];
}

export function saveLocalWheels(wheels: WheelData[]): boolean {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(wheels));
    return true;
  } catch (e) {
    console.warn('LocalStorage write error:', e);
    return false;
  }
}

async function fetchServerWheels(): Promise<WheelData[]> {
  try {
    const res = await fetch('/api/wheels', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data)) return [];
    return data.map((w) => normalizeWheel(w)).filter((w): w is WheelData => w !== null);
  } catch {
    return [];
  }
}

async function fetchFirestoreWheels(): Promise<WheelData[]> {
  try {
    const colRef = collection(db, 'wheels');
    const snapshot = await getDocs(colRef);
    const list: WheelData[] = [];
    snapshot.forEach((d) => {
      const normalized = normalizeWheel(d.data(), d.id);
      if (normalized) list.push(normalized);
    });
    return list;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore Read blockiert (Regeln prüfen). Server- & Lokalspeicher aktiv.');
    }
    return [];
  }
}

// Fetch all wheels from LocalStorage + Server API + Firestore merged by newest updatedAt
export async function fetchAllWheels(): Promise<WheelData[]> {
  const local = getLocalWheels();
  const [serverList, cloudList] = await Promise.all([
    fetchServerWheels(),
    fetchFirestoreWheels(),
  ]);

  const merged = mergeWheelLists(local, serverList, cloudList);
  saveLocalWheels(merged);
  return merged;
}

// Save wheel reliably to LocalStorage, Server API, and Firestore with honest status
export async function saveWheelToFirebase(wheel: WheelData): Promise<SaveResult> {
  const stamped: WheelData = {
    id: wheel.id.toLowerCase().trim().replace(/[^a-z0-9_-]/g, ''),
    title: wheel.title.trim() || wheel.id,
    options: wheel.options.map((o) => String(o).trim()).filter((o) => o.length > 0),
    spinDuration: Math.max(1000, Math.min(30000, Number(wheel.spinDuration) || 6000)),
    updatedAt: Date.now(),
  };

  if (!stamped.id) {
    return { status: 'error', error: 'Ungültige Rad-ID', wheel: stamped };
  }

  // 1. LocalStorage (sofortige Offline-Sicherung)
  const localOk = saveWheelLocally(stamped);

  // 2. Server REST API (zuverlässig auf localhost & Render, unabhängig von Firebase-Regeln)
  let serverOk = false;
  try {
    const res = await fetch('/api/wheels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...stamped, clientId: CLIENT_ID }),
    });
    serverOk = res.ok;
  } catch {
    serverOk = false;
  }

  // 3. Firestore Cloud-Sync (numeric updatedAt for consistent cross-source comparison)
  let cloudOk = false;
  let lastError: string | undefined;
  try {
    const docRef = doc(db, 'wheels', stamped.id);
    await setDoc(
      docRef,
      {
        id: stamped.id,
        title: stamped.title,
        options: stamped.options,
        spinDuration: stamped.spinDuration,
        updatedAt: stamped.updatedAt,
      },
      { merge: true }
    );
    cloudOk = true;
  } catch (err: any) {
    lastError = err?.code === 'permission-denied' ? 'Cloud-Regel blockiert' : err?.message;
  }

  if (cloudOk) {
    return { status: 'cloud', wheel: stamped };
  }
  if (serverOk) {
    return { status: 'server', error: lastError, wheel: stamped };
  }
  if (localOk) {
    return { status: 'local', error: lastError, wheel: stamped };
  }
  return { status: 'error', error: lastError || 'Speichern fehlgeschlagen', wheel: stamped };
}

// Delete wheel from LocalStorage, Server API, and Firestore
export async function deleteWheelFromFirebase(id: string): Promise<boolean> {
  const cleanId = id.toLowerCase().trim();
  const local = getLocalWheels().filter((w) => w.id !== cleanId);
  saveLocalWheels(local);

  const tasks: Promise<unknown>[] = [
    fetch(`/api/wheels/${encodeURIComponent(cleanId)}`, { method: 'DELETE' }).catch(() => null),
    deleteDoc(doc(db, 'wheels', cleanId)).catch(() => null),
  ];

  await Promise.allSettled(tasks);
  return true;
}

// Real-time listener merging Firestore snapshots safely with local/server state
export function subscribeToWheels(callback: (wheels: WheelData[]) => void): Unsubscribe {
  try {
    const colRef = collection(db, 'wheels');
    return onSnapshot(
      colRef,
      (snapshot) => {
        if (snapshot.empty || snapshot.metadata.hasPendingWrites) return;
        const cloudList: WheelData[] = [];
        snapshot.forEach((d) => {
          const normalized = normalizeWheel(d.data(), d.id);
          if (normalized) cloudList.push(normalized);
        });
        if (cloudList.length === 0) return;
        const local = getLocalWheels();
        const merged = mergeWheelLists(local, cloudList);
        // Only save & notify if something actually became strictly newer
        const changed = merged.some((w) => {
          const prev = local.find((l) => l.id === w.id);
          return !prev || (w.updatedAt || 0) > (prev.updatedAt || 0);
        });
        if (!changed) return;
        saveLocalWheels(merged);
        callback(merged);
      },
      () => {
        // Silent fallback — server/local persistence remains active
      }
    );
  } catch {
    return () => {};
  }
}
