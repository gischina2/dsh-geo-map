/**
 * Demo-mode upload store.
 *
 * The standalone demo has no host process, so uploaded files are kept in the
 * browser: memory first, IndexedDB for persistence across refreshes. Keys are
 * the attachmentId of the synthetic `attachment` ref the demo bridge returns,
 * e.g. `demo:<uuid>`.
 */
export interface DemoUpload {
  name: string
  bytes: Uint8Array
}

const DB_NAME = 'dsh-geo-demo-uploads'
const STORE = 'files'
const memory = new Map<string, DemoUpload>()
let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null)
        return
      }
      const request = indexedDB.open(DB_NAME, 1)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

export function makeUploadId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // fall through
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export async function putDemoUpload(key: string, upload: DemoUpload): Promise<void> {
  memory.set(key, upload)
  const db = await openDb()
  if (!db) return
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put({ name: upload.name, bytes: upload.bytes }, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function getDemoUpload(key: string): Promise<DemoUpload | undefined> {
  const cached = memory.get(key)
  if (cached) return cached
  const db = await openDb()
  if (!db) return undefined
  const stored = await new Promise<DemoUpload | undefined>(resolve => {
    try {
      const tx = db.transaction(STORE, 'readonly')
      const request = tx.objectStore(STORE).get(key)
      request.onsuccess = () => {
        const value = request.result as DemoUpload | undefined
        resolve(value && value.bytes ? { name: value.name, bytes: value.bytes } : undefined)
      }
      request.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
  if (stored) memory.set(key, stored)
  return stored
}

export async function deleteDemoUpload(key: string): Promise<void> {
  memory.delete(key)
  const db = await openDb()
  if (!db) return
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}
