import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { WorkspaceEntry, WorkspaceListingResponse } from '@shared/protocol'
import { geoError } from '@shared/errors'

const SPATIAL_EXTENSIONS = new Set(['.geojson', '.zip', '.csv', '.shp', '.tif', '.tiff', '.cog'])
const MAX_ENTRIES = 1000

function isSpatial(name: string, isDirectory: boolean): boolean {
  const lower = name.toLowerCase()
  if (isDirectory) return lower.endsWith('.gdb')
  return SPATIAL_EXTENSIONS.has(path.extname(lower))
}

/**
 * List one directory inside the workspace. Paths are confined to `root`;
 * the picker only ever navigates downward and never leaves the workspace.
 */
export async function listWorkspace(root: string, relative: string): Promise<WorkspaceListingResponse> {
  const rootResolved = path.resolve(root)
  const safeRelative = relative.replace(/\\/g, '/').replace(/^\/+/, '')
  const target = path.resolve(rootResolved, safeRelative)
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    return { ok: false, error: geoError('INVALID_REF', '路径超出工作区范围') }
  }

  try {
    const stat = await fs.stat(target)
    if (!stat.isDirectory()) return { ok: false, error: geoError('INVALID_REF', '不是目录') }
  } catch {
    return { ok: false, error: geoError('INVALID_REF', `目录不存在: ${safeRelative || '/'}`) }
  }

  const dirents = await fs.readdir(target, { withFileTypes: true })
  const entries: WorkspaceEntry[] = []
  let truncated = false
  for (const dirent of dirents) {
    if (dirent.name.startsWith('.')) continue
    const isDirectory = dirent.isDirectory()
    const absolutePath = path.join(target, dirent.name)
    const spatial = isSpatial(dirent.name, isDirectory)
    // 文件只列出可加载的格式；目录保留用于继续向下浏览。
    if (!isDirectory && !spatial) continue
    let size: number | undefined
    if (spatial && !isDirectory) {
      size = await fs.stat(absolutePath).then(item => item.size).catch(() => undefined)
    }
    entries.push({ name: dirent.name, kind: isDirectory ? 'directory' : 'file', absolutePath, size, spatial })
    if (entries.length >= MAX_ENTRIES) {
      truncated = true
      break
    }
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })

  return {
    ok: true,
    root: rootResolved,
    path: path.relative(rootResolved, target).split(path.sep).join('/'),
    entries,
    truncated,
  }
}
