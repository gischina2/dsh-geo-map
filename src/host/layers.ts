import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { GeoLayerDescriptor, LayerGroupMeta } from '@shared/types'
import { configPath } from './config'

const MAX_LAYERS = 200
const MAX_GROUPS = 200
/** 会话 scope 上限：长期运行会产生大量已结束会话，保存时裁剪最老的，避免 layers.json 无限膨胀。 */
const MAX_SCOPES = 50
const FALLBACK_SCOPE = 'default'

function isDescriptor(value: unknown): value is GeoLayerDescriptor {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<GeoLayerDescriptor>
  return typeof item.id === 'string' && typeof item.sourceType === 'string' && typeof item.ref === 'object'
}

function normalizeGroup(value: unknown): LayerGroupMeta | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<LayerGroupMeta>
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.title !== 'string') return null
  return { id: raw.id, title: raw.title.slice(0, 120) || '未命名分组', expanded: raw.expanded !== false }
}

function normalizeGroups(values: unknown[]): LayerGroupMeta[] {
  const seen = new Set<string>()
  const result: LayerGroupMeta[] = []
  for (const value of values) {
    const group = normalizeGroup(value)
    if (!group || seen.has(group.id)) continue
    seen.add(group.id)
    result.push(group)
    if (result.length >= MAX_GROUPS) break
  }
  return result
}

type LayerScopes = Record<string, GeoLayerDescriptor[]>
type GroupScopes = Record<string, LayerGroupMeta[]>

/**
 * Descriptor lists persisted next to the plugin config, scoped by session so
 * two conversations never share a map. The data itself still lives in the
 * workspace / temp files referenced by each descriptor.
 * User-defined layer groups are stored in a sibling `*-groups.json` file so the
 * legacy layers.json format (including empty group definitions) stays untouched.
 */
export class LayerStore {
  readonly file: string
  readonly groupsFile: string
  private cache: LayerScopes | null = null
  private groupsCache: GroupScopes | null = null

  constructor(file = path.join(path.dirname(configPath()), 'layers.json')) {
    this.file = file
    this.groupsFile = /\.json$/i.test(file) ? file.replace(/\.json$/i, '-groups.json') : `${file}-groups.json`
  }

  private async load(): Promise<LayerScopes> {
    if (this.cache) return this.cache
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'))
      if (Array.isArray(parsed)) {
        // Legacy global list: keep it only for the fallback scope.
        this.cache = { [FALLBACK_SCOPE]: parsed.filter(isDescriptor) }
      } else if (parsed && typeof parsed === 'object') {
        const scopes: LayerScopes = {}
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (Array.isArray(value)) scopes[key] = value.filter(isDescriptor)
        }
        this.cache = scopes
      } else {
        this.cache = {}
      }
    } catch {
      this.cache = {}
    }
    return this.cache
  }

  private async loadGroups(): Promise<GroupScopes> {
    if (this.groupsCache) return this.groupsCache
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.groupsFile, 'utf8'))
      const scopes: GroupScopes = {}
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (Array.isArray(value)) scopes[key] = normalizeGroups(value)
        }
      }
      this.groupsCache = scopes
    } catch {
      this.groupsCache = {}
    }
    return this.groupsCache
  }

  async read(scope?: string): Promise<GeoLayerDescriptor[]> {
    const scopes = await this.load()
    return scopes[scope || FALLBACK_SCOPE] ?? []
  }

  async readGroups(scope?: string): Promise<LayerGroupMeta[]> {
    const scopes = await this.loadGroups()
    return scopes[scope || FALLBACK_SCOPE] ?? []
  }

  async save(layers: GeoLayerDescriptor[], scope?: string, groups?: LayerGroupMeta[]): Promise<GeoLayerDescriptor[]> {
    const scopes = await this.load()
    const activeScope = scope || FALLBACK_SCOPE
    const nextGroups = groups !== undefined ? normalizeGroups(Array.isArray(groups) ? groups : []) : undefined

    const next = layers
      .filter(isDescriptor)
      .slice(-MAX_LAYERS)
      .map(item =>
        nextGroups && item.groupId && !nextGroups.some(group => group.id === item.groupId)
          ? { ...item, groupId: undefined }
          : item,
      )
    scopes[activeScope] = next
    // 清理空会话与最老的会话，避免 layers.json 随使用时间无限增长。
    for (const [key, value] of Object.entries(scopes)) {
      if (key !== activeScope && value.length === 0) delete scopes[key]
    }
    const keys = Object.keys(scopes)
    if (keys.length > MAX_SCOPES) {
      for (const key of keys.slice(0, keys.length - MAX_SCOPES)) delete scopes[key]
    }
    await fs.mkdir(path.dirname(this.file), { recursive: true })
    await fs.writeFile(this.file, JSON.stringify(scopes, null, 2), 'utf8')

    if (nextGroups !== undefined) {
      const groupScopes = await this.loadGroups()
      groupScopes[activeScope] = nextGroups
      // 与图层 scope 对齐：仅保留仍存在的 scope 以及当前活跃 scope 的空分组定义。
      for (const key of Object.keys(groupScopes)) {
        if (!(key in scopes)) delete groupScopes[key]
      }
      await fs.writeFile(this.groupsFile, JSON.stringify(groupScopes, null, 2), 'utf8')
    }
    return next
  }
}
