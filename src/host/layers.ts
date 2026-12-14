import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { GeoLayerDescriptor } from '@shared/types'
import { configPath } from './config'

const MAX_LAYERS = 200
/** 会话 scope 上限：长期运行会产生大量已结束会话，保存时裁剪最老的，避免 layers.json 无限膨胀。 */
const MAX_SCOPES = 50
const FALLBACK_SCOPE = 'default'

function isDescriptor(value: unknown): value is GeoLayerDescriptor {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<GeoLayerDescriptor>
  return typeof item.id === 'string' && typeof item.sourceType === 'string' && typeof item.ref === 'object'
}

type LayerScopes = Record<string, GeoLayerDescriptor[]>

/**
 * Descriptor lists persisted next to the plugin config, scoped by session so
 * two conversations never share a map. The data itself still lives in the
 * workspace / temp files referenced by each descriptor.
 */
export class LayerStore {
  readonly file: string
  private cache: LayerScopes | null = null

  constructor(file = path.join(path.dirname(configPath()), 'layers.json')) {
    this.file = file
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

  async read(scope?: string): Promise<GeoLayerDescriptor[]> {
    const scopes = await this.load()
    return scopes[scope || FALLBACK_SCOPE] ?? []
  }

  async save(layers: GeoLayerDescriptor[], scope?: string): Promise<GeoLayerDescriptor[]> {
    const scopes = await this.load()
    const next = layers.filter(isDescriptor).slice(-MAX_LAYERS)
    const activeScope = scope || FALLBACK_SCOPE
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
    return next
  }
}
