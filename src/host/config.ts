import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { HostConfig, SaveConfigRequest } from '@shared/protocol'

export function defaultConfig(): HostConfig {
  return {
    tianditu: {
      key: '',
      enabled: true,
      defaultLayer: 'vec',
      withAnnotation: true,
      subdomains: ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'],
      protocol: 'https',
      proxy: true,
    },
    offline: { allowOnlineBasemap: true, fallbackBasemap: 'none' },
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

function mergeConfig(base: HostConfig, patch: Partial<HostConfig>): HostConfig {
  return {
    tianditu: { ...base.tianditu, ...(patch.tianditu ?? {}) },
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
