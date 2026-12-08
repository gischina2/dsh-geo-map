import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'

export const TEMP_ROOT = path.join(os.tmpdir(), 'dsh-geo-map')

export async function ensureTemp(): Promise<void> {
  await fs.mkdir(TEMP_ROOT, { recursive: true })
}

export function newJobId(): string {
  return randomUUID()
}

export function jobDir(id: string): string {
  return path.join(TEMP_ROOT, id)
}

export async function ensureJobDir(id: string): Promise<string> {
  const dir = jobDir(id)
  await fs.mkdir(dir, { recursive: true })
  return dir
}

/** Prevent `..` / absolute-path escapes when mapping a URL segment to disk. */
export function safeJoin(root: string, relative: string): string {
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(resolvedRoot, relative)
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`path traversal: ${relative}`)
  }
  return resolved
}

export function sanitizeFileName(name: string): string {
  const base = path.basename(name).replace(/[^\w.\-()\u4e00-\u9fa5]+/g, '_')
  return base === '' ? 'upload.bin' : base.slice(0, 120)
}

export async function cleanupOldJobs(maxAgeMs = 24 * 60 * 60 * 1000): Promise<void> {
  await ensureTemp()
  const now = Date.now()
  const entries = await fs.readdir(TEMP_ROOT, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const full = path.join(TEMP_ROOT, entry.name)
    try {
      const stat = await fs.stat(full)
      if (now - stat.mtimeMs > maxAgeMs) await fs.rm(full, { recursive: true, force: true })
    } catch {
      // best effort
    }
  }
}
