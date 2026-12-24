import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * PROJ >= 9 requires proj.db layout MINOR >= 4. Machines with PostGIS often export
 * PROJ_LIB / PROJ_DATA pointing at an older proj.db (e.g. layout 2), which makes
 * gdal-async fail every CRS lookup with "PROJ: proj_create_from_database ...".
 * Before the first gdal-async import we detect that mismatch and fall back to the
 * proj.db bundled with gdal-async, so Shapefile export / FileGDB / reprojection
 * keep working without touching the user's global environment.
 */
const PROJ_MIN_LAYOUT_MINOR = 4
let projEnvChecked = false

/** Read DATABASE.LAYOUT.VERSION.MINOR from a proj.db; undefined when absent/unreadable. */
function projLayoutMinor(dir: string | undefined): number | undefined {
  if (!dir) return undefined
  const db = path.join(dir, 'proj.db')
  if (!existsSync(db)) return undefined
  try {
    // proj.db is a few MB; metadata records are plain text inside SQLite pages.
    const text = readFileSync(db).toString('latin1')
    const match = /DATABASE\.LAYOUT\.VERSION\.MINOR(\d{1,3})/.exec(text)
    return match ? Number(match[1]) : undefined
  } catch {
    return undefined
  }
}

/** proj data directory shipped inside the installed gdal-async package. */
function bundledProjDataDir(): string | undefined {
  try {
    const require = createRequire(import.meta.url)
    const entry = require.resolve('gdal-async')
    const packageRoot = path.resolve(path.dirname(entry), '..')
    const dir = path.join(packageRoot, 'deps', 'libproj', 'proj', 'data')
    return existsSync(path.join(dir, 'proj.db')) ? dir : undefined
  } catch {
    return undefined
  }
}

/** One-shot env repair; safe to call before every gdal-async import. */
export function ensureGdalProjEnv(): void {
  if (projEnvChecked) return
  projEnvChecked = true
  const configured = [process.env.PROJ_DATA, process.env.PROJ_LIB].filter((item): item is string => Boolean(item))
  if (configured.length === 0) return
  const incompatible = configured.some(dir => {
    const minor = projLayoutMinor(dir)
    return minor !== undefined && minor < PROJ_MIN_LAYOUT_MINOR
  })
  if (!incompatible) return
  const bundled = bundledProjDataDir()
  if (!bundled) return
  process.env.PROJ_LIB = bundled
  process.env.PROJ_DATA = bundled
  console.warn(`[dsh-geo-map] 检测到不兼容的 PROJ 数据目录，已改用 gdal-async 自带 proj.db：${bundled}`)
}

export async function loadGdal(): Promise<any> {
  ensureGdalProjEnv()
  const mod = await import('gdal-async')
  return (mod as any).default ?? mod
}
