import type { RoomScanResult } from '../types';

const DB_NAME = 'roommap-3d-db';
const STORE_NAME = 'scans';
const DB_VERSION = 1;

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export type Project = Pick<RoomScanResult, 'id' | 'createdAt' | 'roomType' | 'title'> & { count: number };
export const summaryOf = ({ id, createdAt, roomType, title, objects }: RoomScanResult): Project => ({
  id,
  createdAt,
  roomType,
  title,
  count: objects.length,
});
// Keep only the row labels in memory. The schema and full scans remain unchanged.
const labels = new Map<string, Project>();

async function write(id: string, scan?: RoomScanResult) {
  const db = await openDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
      if (scan) store.put(scan);
      else store.delete(id);
    });
    if (scan) labels.set(id, summaryOf(scan));
    else labels.delete(id);
  } finally {
    db.close();
  }
}
export async function saveScanToLocal(scan: RoomScanResult) {
  if (!scan.isDemo) await write(scan.id, scan);
}
export async function deleteSavedScan(id: string) {
  await write(id);
}
export async function loadProject(id: string) {
  const db = await openDB();
  try {
    return await new Promise<RoomScanResult>((resolve, reject) => {
      const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => (req.result ? resolve(req.result) : reject(Error('项目已移除')));
    });
  } finally {
    db.close();
  }
}

export async function listSavedScans(): Promise<Project[]> {
  const db = await openDB();
  try {
    return await new Promise<Project[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly'),
        store = tx.objectStore(STORE_NAME);
      const keys = store.getAllKeys(),
        result: Project[] = [];
      tx.onerror = tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(result.sort((a, b) => b.createdAt - a.createdAt));
      keys.onsuccess = () => {
        let i = 0;
        function next() {
          while (i < keys.result.length) {
            const id = String(keys.result[i++]),
              saved = labels.get(id);
            if (saved) {
              result.push(saved);
              continue;
            }
            // Avoid cloning all of the project geometry and photographs at once.
            const req = store.get(id);
            req.onsuccess = () => {
              if (req.result) {
                const info = summaryOf(req.result);
                labels.set(id, info);
                result.push(info);
              }
              next();
            };
            return;
          }
        }
        next();
      };
    });
  } finally {
    db.close();
  }
}
