/**
 * Persists a user-selected FileSystemDirectoryHandle in IndexedDB (Chromium)
 * so recordings can be written directly into any folder chosen by the user.
 */

const DB_NAME = 'nukweb_fs_db';
const STORE_NAME = 'handles';
const KEY_DIR = 'custom_dir';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function supportsDirectoryPicker() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export async function getCustomDirectoryHandle() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(KEY_DIR);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function setCustomDirectoryHandle(handle) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).put(handle, KEY_DIR);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function clearCustomDirectoryHandle() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(KEY_DIR);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {}
}

export async function pickCustomDirectory() {
  if (!supportsDirectoryPicker()) {
    throw new Error('Folder picker is not supported in this browser.');
  }
  const handle = await window.showDirectoryPicker({
    id: 'nukweb-recordings',
    mode: 'readwrite',
    startIn: 'videos'
  });
  await setCustomDirectoryHandle(handle);
  return { name: handle.name };
}

export async function saveBlobToCustomDirectory(blob, filename, { requestInteractive = true } = {}) {
  const dirHandle = await getCustomDirectoryHandle();
  if (!dirHandle) {
    return { ok: false, missing: true };
  }

  let perm = await dirHandle.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted' && requestInteractive) {
    try {
      perm = await dirHandle.requestPermission({ mode: 'readwrite' });
    } catch {
      perm = 'denied';
    }
  }

  if (perm !== 'granted') {
    return { ok: false, needsPermission: true, folderName: dirHandle.name };
  }

  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();

  return {
    ok: true,
    folderName: dirHandle.name,
    filename
  };
}
