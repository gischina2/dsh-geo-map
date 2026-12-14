import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { CustomBasemap, HostConfig, SaveConfigRequest } from '@shared/protocol'

export function defaultConfig(): HostConfig {
  return {
    tianditu: {
      // 不内置默认 tk：天地图要求每个用户使用自己申请的密钥，内置 key 会共享配额、随时可能失效。
      // 请在地图面板「底图配置」中填写 tk，或直接编辑本配置文件的 tianditu.key。
      key: '',
      enabled: true,
      defaultLayer: 'vec',
      withAnnotation: true,
      subdomains: ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'],
      protocol: 'https',
      proxy: true,
    },
    basemaps: [],
    offline: { allowOnlineBasemap: true },
    limits: {
      maxUploadBytes: 512 * 1024 * 1024,
      maxFeatures: 200000,
      maxRasterPixels: 500000000,
      conversionTimeoutMs: 300000,
    },
  }
}

export function configPath(): string {
  const override = process.env.DSH_GEO_CONFIG?.trim()
  if (override) return override
  return path.join(os.homedir(), '.dsh', 'dsh-geo-map', 'config.json')
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** Keep only well-formed custom basemaps so a bad payload cannot bloat config. */
function sanitizeBasemaps(list: unknown): CustomBasemap[] {
  if (!Array.isArray(list)) return []
  const allowed = new Set(['wmts', 'xyz', 'tms', 'mapserver', 'imageserver'])
  return list.slice(0, 30).flatMap((raw, index) => {
    const item = raw as Partial<CustomBasemap>
    if (!item || !allowed.has(String(item.type))) return []
    const url = text(item.url, 2048)
    if (!/^https?:\/\//i.test(url)) return []
    const subdomains = Array.isArray(item.subdomains)
      ? item.subdomains.map(value => text(value, 64)).filter(Boolean).slice(0, 16)
      : []
    return [
      {
        id: text(item.id, 64) || `bm-${index}`,
        name: text(item.name, 80) || '自定义底图',
        type: item.type as CustomBasemap['type'],
        url,
        ...(text(item.layer, 128) ? { layer: text(item.layer, 128) } : {}),
        ...(text(item.style, 128) ? { style: text(item.style, 128) } : {}),
        ...(text(item.tileMatrixSet, 64) ? { tileMatrixSet: text(item.tileMatrixSet, 64) } : {}),
        ...(text(item.format, 64) ? { format: text(item.format, 64) } : {}),
        ...(subdomains.length > 0 ? { subdomains } : {}),
      },
    ]
  })
}

function mergeConfig(base: HostConfig, patch: Partial<HostConfig>): HostConfig {
  return {
    tianditu: { ...base.tianditu, ...(patch.tianditu ?? {}) },
    basemaps: Array.isArray(patch.basemaps) ? sanitizeBasemaps(patch.basemaps) : base.basemaps,
    offline: { ...base.offline, ...(patch.offline ?? {}) },
    limits: { ...base.limits, ...(patch.limits ?? {}) },
  }
}

export class ConfigStore {
  readonly file: string

  constructor(file = configPath()) {
    this.file = file
  }

  async read(): Promise<HostConfig> {
    try {
      const raw = await fs.readFile(this.file, 'utf8')
      return mergeConfig(defaultConfig(), JSON.parse(raw) as Partial<HostConfig>)
    } catch {
      return defaultConfig()
    }
  }

  async save(patch: SaveConfigRequest): Promise<HostConfig> {
    const current = await this.read()
    const merged = mergeConfig(current, patch as Partial<HostConfig>)
    await fs.mkdir(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    await fs.writeFile(tmp, JSON.stringify(merged, null, 2), 'utf8')
    await fs.rename(tmp, this.file)
    return merged
  }

  mask(key?: string): string | undefined {
    const value = (key ?? '').trim()
    if (value === '') return undefined
    if (value.length <= 8) return '****'
    return `${value.slice(0, 4)}****${value.slice(-4)}`
  }

  /** Strip the real key before sending config to the browser. */
  publicConfig(config: HostConfig): HostConfig {
    const { key, ...rest } = config.tianditu
    return {
      ...config,
      tianditu: { ...rest, hasKey: Boolean(key && key.trim() !== '') },
    }
  }
}
