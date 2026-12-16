import type {
  ExportResponse,
  GdbLayersResponse,
  HostConfig,
  HostConfigResponse,
  LayerAttributesResponse,
  LayersResponse,
  PendingHeadResponse,
  PendingItem,
  PrepareResponse,
  ProbePathResponse,
  RenderStatusRequest,
  SaveConfigRequest,
  UploadResponse,
  WorkspaceListingResponse,
} from '@shared/protocol'
import type { GeoLayerDescriptor, GeoRef } from '@shared/types'

export interface HostBridge {
  getConfig(): Promise<HostConfigResponse>
  saveConfig(patch: SaveConfigRequest): Promise<HostConfigResponse>
  prepare(descriptor: GeoLayerDescriptor): Promise<PrepareResponse>
  upload(name: string, base64: string, sessionId?: string): Promise<UploadResponse>
  probePath(path: string, sessionId?: string): Promise<ProbePathResponse>
  gdbLayers(ref: GeoRef): Promise<GdbLayersResponse>
  pending(since: number, sessionId?: string): Promise<{ items: PendingItem[] }>
  /** Cheap probe for the tab watcher; returns counts only, never descriptors. */
  pendingHead(sessionId?: string): Promise<PendingHeadResponse>
  /** Mark queued items as consumed so a page refresh cannot replay them. */
  pendingAck(upTo: number, sessionId?: string): Promise<{ ok: boolean; removed: number }>
  /** Render receipt: tells the host whether a queued layer actually loaded. */
  renderStatus(status: RenderStatusRequest): Promise<{ ok: boolean }>
  exportLayer(descriptor: GeoLayerDescriptor, format: 'geojson' | 'shapefile'): Promise<ExportResponse>
  /** Read vector attributes (columns + rows) for the attribute table. */
  attributes(descriptor: GeoLayerDescriptor, limit?: number): Promise<LayerAttributesResponse>
  /** Persisted layer list per session, so the map survives refresh / restart. */
  getLayers(sessionId?: string): Promise<LayersResponse>
  saveLayers(layers: GeoLayerDescriptor[], sessionId?: string): Promise<LayersResponse>
  /** Browse one directory of the current session workspace. */
  workspace(path: string, sessionId?: string): Promise<WorkspaceListingResponse>
  /** 移除图层时，清理 Host 端对应的 GeoTIFF 渲染任务，释放内存。 */
  cleanJobs(jobIds: string[]): Promise<{ ok: boolean; cleaned: number }>
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  if (!res.ok) {
    let message = `Host ${res.status}: ${url}`
    try {
      const body = (await res.json()) as { error?: string | { message?: string } }
      const detail = typeof body?.error === 'string' ? body.error : body?.error?.message
      if (detail) message = detail
    } catch {
      // 保留状态码信息即可。
    }
    throw new Error(message)
  }
  return (await res.json()) as T
}

/** Production bridge backed by the DSH plugin's /dsh-geo/api prefix route. */
export function createHostBridge(base = '/dsh-geo/api'): HostBridge {
  const root = base.replace(/\/+$/, '')
  return {
    getConfig: () => request<HostConfigResponse>(`${root}/config`),
    saveConfig: patch => request<HostConfigResponse>(`${root}/config`, { method: 'POST', body: JSON.stringify(patch) }),
    prepare: descriptor => request<PrepareResponse>(`${root}/prepare`, { method: 'POST', body: JSON.stringify({ descriptor }) }),
    upload: (name, base64, session) =>
      request<UploadResponse>(`${root}/upload`, {
        method: 'POST',
        body: JSON.stringify({ name, base64, ...(session ? { session } : {}) }),
      }),
    probePath: (path, session) =>
      request<ProbePathResponse>(`${root}/probe`, {
        method: 'POST',
        body: JSON.stringify({ path, ...(session ? { session } : {}) }),
      }),
    gdbLayers: ref =>
      request<GdbLayersResponse>(`${root}/gdb-layers`, {
        method: 'POST',
        body: JSON.stringify({ descriptor: { id: 'gdb-layers', sourceType: 'filegdb', ref } }),
      }),
    pending: (since, session) =>
      request<{ items: PendingItem[] }>(
        `${root}/pending?since=${since}${session ? `&session=${encodeURIComponent(session)}` : ''}`,
      ),
    pendingHead: session =>
      request<PendingHeadResponse>(
        `${root}/pending/head${session ? `?session=${encodeURIComponent(session)}` : ''}`,
      ),
    pendingAck: (upTo, session) =>
      request<{ ok: boolean; removed: number }>(`${root}/pending/ack`, {
        method: 'POST',
        body: JSON.stringify({ upTo, ...(session ? { session } : {}) }),
      }),
    renderStatus: status =>
      request<{ ok: boolean }>(`${root}/render-status`, { method: 'POST', body: JSON.stringify(status) }),
    exportLayer: (descriptor, format) =>
      request<ExportResponse>(`${root}/export`, { method: 'POST', body: JSON.stringify({ descriptor, format }) }),
    attributes: (descriptor, limit) =>
      request<LayerAttributesResponse>(`${root}/attributes`, {
        method: 'POST',
        body: JSON.stringify({ descriptor, ...(limit ? { limit } : {}) }),
      }),
    getLayers: session =>
      request<LayersResponse>(`${root}/layers${session ? `?session=${encodeURIComponent(session)}` : ''}`),
    saveLayers: (layers, session) =>
      request<LayersResponse>(`${root}/layers`, {
        method: 'POST',
        body: JSON.stringify({ layers, ...(session ? { session } : {}) }),
      }),
    workspace: (path, session) =>
      request<WorkspaceListingResponse>(
        `${root}/workspace?path=${encodeURIComponent(path)}${session ? `&session=${encodeURIComponent(session)}` : ''}`,
      ),
    cleanJobs: jobIds => request<{ ok: boolean; cleaned: number }>(`${root}/jobs/clean`, { method: 'POST', body: JSON.stringify({ jobIds }) }),
  }
}

const DEMO_CONFIG_KEY = 'dsh-geo-map:demo-config'
const DEMO_LAYERS_KEY = 'dsh-geo-map:demo-layers'

const DEFAULT_CONFIG: HostConfig = {
  tianditu: {
    // 演示模式同样不内置 tk：由用户在“底图配置”里填写自己的密钥。
    key: '',
    hasKey: false,
    enabled: true,
    defaultLayer: 'vec',
    withAnnotation: true,
    subdomains: ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'],
    protocol: 'https',
    proxy: false,
  },
  basemaps: [],
  offline: { allowOnlineBasemap: true },
  limits: { maxUploadBytes: 512 * 1024 * 1024, maxFeatures: 200000, maxRasterPixels: 500000000, conversionTimeoutMs: 300000 },
}

/** Decode a data: URI (base64 or percent-encoded) into UTF-8 text. */
function decodeDataUriText(dataUri: string): string {
  const comma = dataUri.indexOf(',')
  if (comma < 0) throw new Error('无效的 data URI')
  const meta = dataUri.slice(0, comma)
  const payload = dataUri.slice(comma + 1)
  if (/;base64/i.test(meta)) {
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new TextDecoder().decode(bytes)
  }
  return decodeURIComponent(payload)
}

function columnsAndRowsFromFeatures(features: Array<{ properties?: Record<string, unknown> | null }>): LayerAttributesResponse {
  const columns: string[] = []
  const seen = new Set<string>()
  for (const feature of features) {
    for (const key of Object.keys(feature.properties ?? {})) {
      if (!seen.has(key)) {
        seen.add(key)
        columns.push(key)
      }
    }
  }
  const rows = features.map(feature => {
    const properties = feature.properties ?? {}
    const row: Record<string, unknown> = {}
    for (const column of columns) row[column] = properties[column] ?? null
    return row
  })
  return { ok: true, columns, rows, total: rows.length, truncated: false }
}

/** Parse one CSV line respecting double quotes; used by the demo bridge only. */
function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i++
        } else quoted = false
      } else current += ch
    } else if (ch === '"') quoted = true
    else if (ch === delimiter) {
      cells.push(current)
      current = ''
    } else current += ch
  }
  cells.push(current)
  return cells
}

function demoCsvAttributes(text: string, delimiter = ','): LayerAttributesResponse {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim() !== '')
  if (lines.length === 0) return { ok: true, columns: [], rows: [], total: 0, truncated: false }
  const header = splitCsvLine(lines[0]!, delimiter).map(cell => cell.trim())
  const lower = header.map(cell => cell.toLowerCase())
  const excluded = new Set<number>()
  const wktIndex = lower.findIndex(name => ['wkt', 'geometry', 'geom', 'the_geom', 'shape'].includes(name))
  if (wktIndex >= 0) excluded.add(wktIndex)
  const lonIndex = lower.findIndex(name => ['lon', 'lng', 'long', 'longitude', 'x'].includes(name))
  const latIndex = lower.findIndex(name => ['lat', 'latitude', 'y'].includes(name))
  if (lonIndex >= 0) excluded.add(lonIndex)
  if (latIndex >= 0) excluded.add(latIndex)
  const keep = header.map((_, index) => index).filter(index => !excluded.has(index))
  const columns = keep.map(index => header[index]!)
  const rows = lines.slice(1).map(line => {
    const cells = splitCsvLine(line, delimiter)
    const row: Record<string, unknown> = {}
    for (const index of keep) {
      const raw = cells[index] ?? ''
      const num = Number(raw)
      row[header[index]!] = raw.trim() !== '' && Number.isFinite(num) ? num : raw
    }
    return row
  })
  return { ok: true, columns, rows, total: rows.length, truncated: false }
}

/**
 * Demo bridge: no DSH host. Only direct URL/GeoJSON/CSV/XYZ/WMS/WMTS/service
 * formats work; Shapefile/FileGDB/GeoTIFF need the host half.
 */
export function createDemoBridge(): HostBridge {
  return {
    async getConfig() {
      try {
        const raw = localStorage.getItem(DEMO_CONFIG_KEY)
        return { ok: true, config: raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : DEFAULT_CONFIG }
      } catch {
        return { ok: true, config: DEFAULT_CONFIG }
      }
    },
    async saveConfig(patch) {
      const current = await this.getConfig()
      const merged: HostConfig = {
        tianditu: { ...(current.config ?? DEFAULT_CONFIG).tianditu, ...(patch.tianditu ?? {}) },
        basemaps: patch.basemaps ?? (current.config ?? DEFAULT_CONFIG).basemaps,
        offline: { ...(current.config ?? DEFAULT_CONFIG).offline, ...(patch.offline ?? {}) },
        limits: { ...(current.config ?? DEFAULT_CONFIG).limits, ...(patch.limits ?? {}) },
      }
      localStorage.setItem(DEMO_CONFIG_KEY, JSON.stringify(merged))
      return { ok: true, config: merged }
    },
    async prepare(descriptor) {
      if (descriptor.ref.kind === 'workspacePath' || descriptor.ref.kind === 'attachment') {
        return {
          ok: false,
          error: {
            code: 'HOST_UNAVAILABLE',
            message: '演示模式没有 Host，无法读取工作区文件或附件',
            hint: 'Shapefile / FileGDB / GeoTIFF / WKT CSV 请在 DSH 插件中使用',
          },
        }
      }
      return { ok: true, descriptor }
    },
    async upload() {
      return { ok: false, error: { code: 'HOST_UNAVAILABLE', message: '演示模式不支持上传' } }
    },
    async probePath() {
      return { ok: false, error: { code: 'HOST_UNAVAILABLE', message: '演示模式不支持工作区路径探测' } }
    },
    async gdbLayers() {
      return { ok: false, error: { code: 'HOST_UNAVAILABLE', message: '演示模式不支持 FileGDB' } }
    },
    async pending() {
      return { items: [] }
    },
    async pendingHead() {
      return { ok: true, count: 0, latestSeq: 0 }
    },
    async pendingAck() {
      return { ok: true, removed: 0 }
    },
    async renderStatus() {
      return { ok: false }
    },
    async exportLayer() {
      return { ok: false, error: { code: 'HOST_UNAVAILABLE', message: '演示模式不支持导出' } }
    },
    async attributes(descriptor, limit) {
      try {
        if (descriptor.sourceType !== 'geojson' && descriptor.sourceType !== 'csv') {
          return {
            ok: false,
            error: { code: 'UNSUPPORTED_FORMAT', message: `${descriptor.sourceType} 不支持属性表` },
          }
        }
        const ref = descriptor.ref
        let text: string
        if (ref.kind === 'dataUri') text = decodeDataUriText(ref.dataUri)
        else if (ref.kind === 'url' || ref.kind === 'hostAsset') {
          const res = await fetch(ref.url, { credentials: 'same-origin' })
          if (!res.ok) throw new Error(`读取数据失败（HTTP ${res.status}）`)
          text = await res.text()
        } else {
          return {
            ok: false,
            error: { code: 'HOST_UNAVAILABLE', message: '演示模式仅支持 GeoJSON / CSV 数据源的属性表' },
          }
        }
        if (descriptor.sourceType === 'csv') {
          return demoCsvAttributes(text, descriptor.csv?.delimiter ?? ',')
        }
        const parsed = JSON.parse(text) as any
        const features: Array<{ properties?: Record<string, unknown> | null }> =
          parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)
            ? parsed.features
            : parsed?.type === 'Feature'
              ? [parsed]
              : []
        const result = columnsAndRowsFromFeatures(features)
        if (limit && result.rows && result.rows.length > limit) {
          return {
            ...result,
            rows: result.rows.slice(0, limit),
            truncated: true,
            total: result.rows.length,
          }
        }
        return result
      } catch (error) {
        return {
          ok: false,
          error: { code: 'INVALID_GEOJSON', message: error instanceof Error ? error.message : '读取属性失败' },
        }
      }
    },
    async getLayers(sessionId) {
      try {
        const raw = localStorage.getItem(sessionId ? `${DEMO_LAYERS_KEY}:${sessionId}` : DEMO_LAYERS_KEY)
        return { ok: true, layers: raw ? (JSON.parse(raw) as GeoLayerDescriptor[]) : [] }
      } catch {
        return { ok: true, layers: [] }
      }
    },
    async saveLayers(layers, sessionId) {
      try {
        localStorage.setItem(sessionId ? `${DEMO_LAYERS_KEY}:${sessionId}` : DEMO_LAYERS_KEY, JSON.stringify(layers))
      } catch {
        // Storage may be unavailable in private mode; rendering still works.
      }
      return { ok: true, layers }
    },
    async workspace() {
      return { ok: false, error: { code: 'HOST_UNAVAILABLE', message: '演示模式不支持浏览工作区' } }
    },
    async cleanJobs() {
      return { ok: false, cleaned: 0 }
    },
  }
}
