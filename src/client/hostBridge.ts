import type {
  CommandResultRequest,
  ExportResponse,
  GdbLayersResponse,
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
import type { GeoLayerDescriptor, GeoRef, LayerGroupMeta } from '@shared/types'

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
  /** Command receipt: returns the result of a panel command (smart style / attribute table). */
  commandResult(result: CommandResultRequest): Promise<{ ok: boolean }>
  exportLayer(descriptor: GeoLayerDescriptor, format: 'geojson' | 'shapefile'): Promise<ExportResponse>
  /** Read vector attributes (columns + rows) for the attribute table. */
  attributes(descriptor: GeoLayerDescriptor, limit?: number, keyword?: string): Promise<LayerAttributesResponse>
  /** Persisted layer list per session, so the map survives refresh / restart. */
  getLayers(sessionId?: string): Promise<LayersResponse>
  saveLayers(layers: GeoLayerDescriptor[], sessionId?: string, groups?: LayerGroupMeta[]): Promise<LayersResponse>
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
    commandResult: result =>
      request<{ ok: boolean }>(`${root}/command-result`, { method: 'POST', body: JSON.stringify(result) }),
    exportLayer: (descriptor, format) =>
      request<ExportResponse>(`${root}/export`, { method: 'POST', body: JSON.stringify({ descriptor, format }) }),
    attributes: (descriptor, limit, keyword) =>
      request<LayerAttributesResponse>(`${root}/attributes`, {
        method: 'POST',
        body: JSON.stringify({
          descriptor,
          ...(limit ? { limit } : {}),
          ...(keyword ? { keyword } : {}),
        }),
      }),
    getLayers: session =>
      request<LayersResponse>(`${root}/layers${session ? `?session=${encodeURIComponent(session)}` : ''}`),
    saveLayers: (layers, session, groups) =>
      request<LayersResponse>(`${root}/layers`, {
        method: 'POST',
        body: JSON.stringify({ layers, ...(session ? { session } : {}), ...(groups !== undefined ? { groups } : {}) }),
      }),
    workspace: (path, session) =>
      request<WorkspaceListingResponse>(
        `${root}/workspace?path=${encodeURIComponent(path)}${session ? `&session=${encodeURIComponent(session)}` : ''}`,
      ),
    cleanJobs: jobIds => request<{ ok: boolean; cleaned: number }>(`${root}/jobs/clean`, { method: 'POST', body: JSON.stringify({ jobIds }) }),
  }
}
