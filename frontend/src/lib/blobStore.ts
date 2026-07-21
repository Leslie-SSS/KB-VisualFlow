// IndexedDB-backed blob storage so processed results survive a full page
// reload (object URLs created with URL.createObjectURL are invalidated when
// the page unloads). This keeps history local — matching the app's "Local
// History / 数据仅存本地" privacy design — instead of uploading results to
// the server (O13).

const DB_NAME = "kbimage";
const DB_VERSION = 1;
const STORE = "blobs";

// Hard cap on the number of persisted blobs. History entries are deduplicated
// by app-level eviction, but this is a belt-and-suspenders bound so IndexedDB
// never grows without limit on long-lived sessions (O15/B17).
const MAX_BLOBS = 200;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function putBlob(id: string, blob: Blob): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(blob, id);
    tx.oncomplete = () => {
      resolve();
      // Enforce the cap in the background (best effort). Ordering by key is an
      // approximation of age; the app-level 50-entry history is the real LRU.
      if (MAX_BLOBS > 0) {
        const countTx = db.transaction(STORE, "readonly");
        const creq = countTx.objectStore(STORE).getAllKeys();
        creq.onsuccess = () => {
          const keys = creq.result;
          if (keys.length > MAX_BLOBS) {
            const evictTx = db.transaction(STORE, "readwrite");
            keys.slice(0, keys.length - MAX_BLOBS).forEach((k) =>
              evictTx.objectStore(STORE).delete(k),
            );
          }
        };
      }
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function getBlob(id: string): Promise<Blob | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve((req.result as Blob) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteBlob(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearBlobs(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
