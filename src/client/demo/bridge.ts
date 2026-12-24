/**
 * Demo bridge: the standalone preview page has no DSH host, so every step that
 * normally happens in `src/host` runs in the browser instead:
 *
 *   - uploads are stored in IndexedDB and referenced with a synthetic
 *     `attachment` ref (`attachmentId: "demo:<uuid>"`);
 *   - `prepare` converts Shapefile (shpjs), CSV (lon/lat or WKT, any encoding),
 *     non-WGS84 GeoJSON (proj4) and GeoTIFF (geotiff.js) locally;
 *   - GeoTIFF tiles / elevation come from the in-memory `demoRaster` registry.
 *
 * FileGDB still needs GDAL and is reported with an explicit message.
 */
import shp from 'shpjs'
import proj4 from 'proj4'
import type { Feature, FeatureCollection } from 'geojson'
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
import type { BBox, CsvOptions, GeoLayerDescriptor, GeoRef } from '@shared/types'
import { geoError, toGeoError } from '@shared/errors'
import type { HostBridge } from '../hostBridge'
import { convertCsvToGeoJson } from '../../host/convert/csv'
import { decodeDemoGeoTiff } from './geotiff'
import { getDemoUpload, makeUploadId, putDemoUpload } from './uploads'

/* eslint-disable @typescript-eslint/no-explicit-any */

const DEMO_CONFIG_KEY = 'dsh-geo-map:demo-config'
const DEMO_LAYERS_KEY = 'dsh-geo-map:demo-layers'
const MAX_FEATURES = 200000
const MAX_RASTER_PIXELS = 500000000
const DEMO_ATTACHMENT_PREFIX = 'demo:'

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
  limits: { maxUploadBytes: 512 * 1024 * 1024, maxFeatures: MAX_FEATURES, maxRasterPixels: MAX_RASTER_PIXELS, conversionTimeoutMs: 300000 },
}

// ---------------------------------------------------------------------------
// Binary / data-URI helpers
// ---------------------------------------------------------------------------

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

function decodeDataUri(dataUri: string): { bytes: Uint8Array; mime: string; text: string } {
  const comma = dataUri.indexOf(',')
  if (comma < 0) throw new Error('无效的 data URI')
  const meta = dataUri.slice(0, comma)
  const payload = dataUri.slice(comma + 1)
  const mime = /^data:([^;,]*)/i.exec(meta)?.[1] || 'text/plain'
  if (/;base64/i.test(meta)) {
    const bytes = base64ToBytes(payload)
    return { bytes, mime, text: new TextDecoder().decode(bytes) }
  }
  const text = decodeURIComponent(payload)
  return { bytes: new TextEncoder().encode(text), mime, text }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

/** Blob URL for converted GeoJSON; the descriptor stored by the UI keeps the original ref. */
function blobUrlOfText(text: string, mime = 'application/geo+json'): string {
  return URL.createObjectURL(new Blob([text], { type: mime }))
}

// ---------------------------------------------------------------------------
// Conversion helpers (browser ports of src/host/convert)
// ---------------------------------------------------------------------------

function isWgs84(crs?: string): boolean {
  if (!crs) return true
  const normalized = crs.trim().toLowerCase()
  return /(^|[^0-9])4326([^0-9]|$)/.test(normalized) || /crs:?84/.test(normalized)
}

/** proj4 only ships a few definitions; register the Chinese geographic CRS the host also accepts. */
function ensureDemoProjDefs(): void {
  try {
    if (!proj4.defs('EPSG:4490')) proj4.defs('EPSG:4490', '+proj=longlat +ellps=GRS80 +no_defs')
    if (!proj4.defs('EPSG:4214')) proj4.defs('EPSG:4214', '+proj=longlat +ellps=krass +no_defs')
  } catch {
    // Definitions are best-effort approximations for previewing.
  }
}

function reprojectGeometry(geometry: any, source: string): any {
  if (!geometry || typeof geometry !== 'object') return geometry
  if (geometry.type === 'GeometryCollection') {
    return { ...geometry, geometries: (geometry.geometries ?? []).map((item: any) => reprojectGeometry(item, source)) }
  }
  const transform = (coordinates: any): any => {
    if (!Array.isArray(coordinates)) return coordinates
    if (typeof coordinates[0] === 'number' && typeof coordinates[1] === 'number') {
      const [x, y] = proj4(source, 'EPSG:4326', [coordinates[0], coordinates[1]]) as [number, number]
      return [x, y, ...coordinates.slice(2)]
    }
    return coordinates.map(transform)
  }
  return { ...geometry, coordinates: transform(geometry.coordinates) }
}

function asFeatureCollection(value: any): FeatureCollection {
  if (value?.type === 'FeatureCollection' && Array.isArray(value.features)) return value
  if (value?.type === 'Feature') return { type: 'FeatureCollection', features: [value] }
  if (value?.type && value?.coordinates) {
    return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: value }] }
  }
  if (value?.type === 'GeometryCollection') {
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'GeometryCollection', geometries: value.geometries ?? [] } as any }],
    }
  }
  throw geoError('INVALID_GEOJSON', 'GeoJSON 结构无效', '应为 FeatureCollection / Feature / Geometry')
}

function geojsonCrsName(value: any): string | undefined {
  const crs = value?.crs
  const name = crs?.properties?.name ?? (typeof crs === 'string' ? crs : undefined)
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : undefined
}

function walkCoordinates(input: any, visit: (x: number, y: number) => void): void {
  if (!Array.isArray(input)) return
  if (typeof input[0] === 'number' && typeof input[1] === 'number') {
    visit(input[0], input[1])
    return
  }
  for (const item of input) walkCoordinates(item, visit)
}

function computeBbox(features: Feature[]): BBox | undefined {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const feature of features) {
    if (!feature?.geometry) continue
    walkCoordinates((feature.geometry as any).coordinates, (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    })
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : undefined
}

async function parseShapefile(bytes: Uint8Array): Promise<FeatureCollection> {
  let parsed: unknown
  try {
    parsed = await (shp as unknown as (input: ArrayBuffer) => Promise<unknown>)(toArrayBuffer(bytes))
  } catch (error) {
    throw geoError(
      'CONVERT_FAILED',
      `Shapefile 解析失败: ${error instanceof Error ? error.message : String(error)}`,
      '请确认 zip 内包含同名 .shp / .shx / .dbf（建议带 .prj），且未被加密',
    )
  }
  const collections = (Array.isArray(parsed) ? parsed : [parsed]) as FeatureCollection[]
  const features = collections.flatMap(collection => (collection?.features ?? []) as Feature[]).slice(0, MAX_FEATURES)
  if (features.length === 0) {
    throw geoError('CONVERT_FAILED', 'Shapefile 没有要素', '请检查 zip 内是否包含有效的 .shp 与 .dbf')
  }
  return { type: 'FeatureCollection', features }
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

// ---------------------------------------------------------------------------
// Local file resolution
// ---------------------------------------------------------------------------

interface LocalFile {
  name?: string
  bytes: Uint8Array
}

async function readLocalFile(ref: GeoRef): Promise<LocalFile | null> {
  if (ref.kind === 'attachment') {
    const found = await getDemoUpload(ref.attachmentId)
    if (!found) {
      throw geoError(
        'INVALID_REF',
        `找不到演示模式上传的文件：${ref.name ?? ref.attachmentId}`,
        '浏览器未保留该文件，请刷新页面后重新添加',
      )
    }
    return { name: found.name, bytes: found.bytes }
  }
  if (ref.kind === 'dataUri') {
    const decoded = decodeDataUri(ref.dataUri)
    return { name: ref.name, bytes: decoded.bytes }
  }
  if (ref.kind === 'url' || ref.kind === 'hostAsset') {
    const response = await fetch(ref.url, { credentials: 'same-origin' }).catch(() => null)
    if (!response?.ok) {
      throw geoError('NETWORK_ERROR', `读取文件失败：${ref.url}`, '请确认地址可在浏览器直接访问（支持 CORS）')
    }
    return { bytes: new Uint8Array(await response.arrayBuffer()) }
  }
  return null
}


/** 演示模式下直接在浏览器中查询在线 FeatureServer（`application/x-www-form-urlencoded` 为 CORS 简单请求）。默认全量加载。 */
async function demoFeatureServerAttributes(
  descriptor: GeoLayerDescriptor,
  limit?: number,
  keyword?: string,
): Promise<LayerAttributesResponse> {
  if (descriptor.ref.kind !== 'url') {
    return { ok: false, error: geoError('INVALID_REF', 'FeatureServer 属性查询需要 url 地址') }
  }
  const layerUrl = new URL(descriptor.ref.url)
  for (const [key, value] of Object.entries(descriptor.arcgis?.query ?? {})) {
    layerUrl.searchParams.set(key, String(value))
  }
  if (descriptor.arcgis?.token) layerUrl.searchParams.set('token', descriptor.arcgis.token)
  layerUrl.pathname = layerUrl.pathname.replace(/\/+$/, '')
  if (!/\/\d+$/.test(layerUrl.pathname)) {
    layerUrl.pathname = `${layerUrl.pathname}/${descriptor.arcgis?.layerId ?? 0}`
  }

  const postQuery = async (params: Record<string, string>): Promise<any> => {
    const url = new URL(layerUrl.toString())
    url.pathname = `${url.pathname}/query`
    const body = new URLSearchParams()
    for (const [k, v] of url.searchParams.entries()) {
      if (k !== 'f' && !(k in params)) body.append(k, v)
    }
    for (const [k, v] of Object.entries(params)) body.set(k, v)
    body.set('f', 'json')
    url.search = '?f=json'
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: body.toString(),
      signal: AbortSignal.timeout(25000),
    })
    const json = await res.json().catch(() => null)
    if (!res.ok || json?.error) {
      throw new Error(json?.error?.message || `FeatureServer 查询失败（HTTP ${res.status}）`)
    }
    return json
  }

  const metaUrl = new URL(layerUrl.toString())
  metaUrl.searchParams.set('f', 'json')
  const meta = await fetch(metaUrl, { signal: AbortSignal.timeout(25000) }).then(r => r.json())
  if (meta?.error) return { ok: false, error: geoError('NETWORK_ERROR', `读取图层信息失败：${meta.error.message}`) }

  const fields: Array<{ name: string; type?: string }> = Array.isArray(meta?.fields) ? meta.fields : []
  const attrFields = fields.filter(f => f?.name && f.type !== 'esriFieldTypeBlob' && f.type !== 'esriFieldTypeGeometry')
  let columns = attrFields.map(f => f.name)
  const stringColumns = attrFields.filter(f => f.type === 'esriFieldTypeString').map(f => f.name)
  const maxRecordCount = Math.max(1, Math.floor(Number(meta?.maxRecordCount) > 0 ? Number(meta.maxRecordCount) : 2000))

  const baseWhere =
    typeof descriptor.arcgis?.query?.where === 'string' && descriptor.arcgis.query.where.trim()
      ? descriptor.arcgis.query.where.trim()
      : '1=1'
  const trimmed = (keyword ?? '').trim().slice(0, 200)
  let where = baseWhere
  if (trimmed && stringColumns.length > 0) {
    const kw = trimmed.replace(/'/g, "''")
    const clause = stringColumns
      .map(c => `${/^[A-Za-z_][A-Za-z0-9_]*$/.test(c) ? c : `"${c.replace(/"/g, '""')}"`} LIKE '%${kw}%'`)
      .join(' OR ')
    where = `(${baseWhere}) AND (${clause})`
  }

  const countJson = await postQuery({ where, returnCountOnly: 'true' })
  const total = Number(countJson.count) || 0
  const explicitLimit = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0
  const maxRows = explicitLimit > 0 ? Math.min(explicitLimit, total) : total

  const fetchRange = async (offset: number, count: number): Promise<{ features: any[]; done: boolean }> => {
    const pageSize = Math.max(1, count)
    const page = await postQuery({
      where,
      outFields: '*',
      returnGeometry: 'false',
      resultOffset: String(offset),
      resultRecordCount: String(pageSize),
    })
    const features: any[] = Array.isArray(page.features) ? page.features : []
    return { features, done: features.length < pageSize && page.exceededTransferLimit !== true }
  }

  // 先拉首页确定服务端实际单页步长，再并发拉剩余页（保持页序）。
  const allFeatures: any[] = []
  if (maxRows > 0) {
    const first = await fetchRange(0, Math.min(maxRecordCount, maxRows))
    allFeatures.push(...first.features)
    const stride = first.features.length
    if (!first.done && stride > 0 && stride < maxRows) {
      const totalPages = Math.ceil((maxRows - stride) / stride)
      const CONCURRENCY = 4
      let stopPaging = false
      for (let start = 0; start < totalPages && !stopPaging; start += CONCURRENCY) {
        const end = Math.min(totalPages, start + CONCURRENCY)
        const pages = await Promise.all(
          Array.from({ length: end - start }, (_, i) => {
            const offset = stride + (start + i) * stride
            return fetchRange(offset, Math.min(stride, maxRows - offset))
          }),
        )
        for (const result of pages) {
          allFeatures.push(...result.features)
          if (result.features.length === 0 || result.done) stopPaging = true
        }
      }
    }
  }

  if (columns.length === 0) {
    const seen = new Set<string>()
    for (const f of allFeatures) {
      for (const key of Object.keys(f?.attributes ?? {})) {
        if (!seen.has(key)) {
          seen.add(key)
          columns.push(key)
        }
      }
    }
  }
  const rows: Array<Record<string, unknown>> = allFeatures.map(f => {
    const attrs = f?.attributes ?? {}
    const row: Record<string, unknown> = {}
    for (const col of columns) row[col] = attrs[col] ?? null
    return row
  })
  return { ok: true, columns, rows, total, truncated: rows.length < total }
}

// ---------------------------------------------------------------------------
// Demo bridge
// ---------------------------------------------------------------------------

/**
 * Demo bridge: no DSH host. Local files are parsed in the browser; ArcGIS
 * services / XYZ / WMS / WMTS and remote URLs work exactly as in the plugin.
 */
export function createDemoBridge(): HostBridge {
  /** Decoded GeoTIFF jobs keyed by upload + role + bands so repeated renders do not decode twice. */
  const rasterJobs = new Map<string, ReturnType<typeof decodeDemoGeoTiff>>()

  async function readConfig(): Promise<HostConfigResponse> {
    try {
      const raw = localStorage.getItem(DEMO_CONFIG_KEY)
      return { ok: true, config: raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : DEFAULT_CONFIG }
    } catch {
      return { ok: true, config: DEFAULT_CONFIG }
    }
  }

  async function prepareDescriptor(descriptor: GeoLayerDescriptor): Promise<PrepareResponse> {
    try {
      const d = descriptor
      const ref = d.ref

      if (ref.kind === 'workspacePath') {
        return {
          ok: false,
          error: geoError(
            'HOST_UNAVAILABLE',
            '演示模式没有 Host，无法读取工作区文件或附件',
            '请使用“从文件添加”上传文件，或把文件放到可访问的 URL',
          ),
        }
      }

      if (d.sourceType === 'filegdb') {
        return {
          ok: false,
          error: geoError(
            'HOST_UNAVAILABLE',
            '演示模式不支持 FileGDB（浏览器无法解析 .gdb）',
            '请在 DSH 插件中加载 FileGDB，或先将其导出为 Shapefile / GeoJSON',
          ),
        }
      }

      if (d.sourceType === 'shapefile') {
        const file = await readLocalFile(ref)
        if (!file) return { ok: false, error: geoError('HOST_UNAVAILABLE', '演示模式无法读取该 Shapefile 引用') }
        const collection = await parseShapefile(file.bytes)
        const { shapefile: _shapefile, geojson: _geojson, ...rest } = d
        return {
          ok: true,
          descriptor: {
            ...rest,
            sourceType: 'geojson',
            ref: { kind: 'url', url: blobUrlOfText(JSON.stringify(collection)) },
            crs: 'EPSG:4326',
            bbox: computeBbox(collection.features) ?? d.bbox,
            metadata: { ...d.metadata, convertedFrom: 'shapefile' },
          },
        }
      }

      if (d.sourceType === 'csv') {
        const file = await readLocalFile(ref)
        if (!file) return { ok: false, error: geoError('HOST_UNAVAILABLE', '演示模式无法读取该 CSV 引用') }
        const encoding = d.csv?.encoding ?? 'utf-8'
        let text: string
        try {
          text = new TextDecoder(encoding).decode(file.bytes)
        } catch {
          text = new TextDecoder('utf-8').decode(file.bytes)
        }
        const sourceCrs = d.crs ?? 'EPSG:4326'
        if (!isWgs84(sourceCrs)) ensureDemoProjDefs()
        const options: CsvOptions = d.csv ?? { geometryKind: 'coordinates' }
        const collection = convertCsvToGeoJson(text, options, MAX_FEATURES, sourceCrs)
        const { csv: _csv, geojson: _geojson, ...rest } = d
        return {
          ok: true,
          descriptor: {
            ...rest,
            sourceType: 'geojson',
            ref: { kind: 'url', url: blobUrlOfText(JSON.stringify(collection)) },
            crs: 'EPSG:4326',
            bbox: computeBbox(collection.features) ?? d.bbox,
            metadata: { ...d.metadata, convertedFrom: options.geometryKind === 'wkt' ? 'csv-wkt' : 'csv-coordinates' },
          },
          warnings: isWgs84(sourceCrs) ? [] : [`已从 ${sourceCrs} 动态投影到 WGS84`],
        }
      }

      if (d.sourceType === 'geojson') {
        const file = await readLocalFile(ref)
        if (!file) return { ok: true, descriptor: d }
        let parsed: any
        try {
          parsed = JSON.parse(new TextDecoder().decode(file.bytes))
        } catch (error) {
          throw geoError(
            'INVALID_GEOJSON',
            `GeoJSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
            '请检查文件是否为合法 JSON',
          )
        }
        const sourceCrs = d.crs ?? d.geojson?.sourceCrs ?? geojsonCrsName(parsed)
        let collection = asFeatureCollection(parsed)
        const warnings: string[] = []
        if (sourceCrs && !isWgs84(sourceCrs)) {
          ensureDemoProjDefs()
          try {
            proj4(sourceCrs, 'EPSG:4326', [0, 0])
          } catch (error) {
            throw geoError(
              'CONVERT_FAILED',
              `无法识别的坐标系 ${sourceCrs}：${error instanceof Error ? error.message : String(error)}`,
              '演示模式仅内置常用坐标系（EPSG:4326 / 3857 / 4490），其他坐标系请在 DSH 插件中使用',
            )
          }
          collection = {
            ...collection,
            features: collection.features.map(feature => ({
              ...feature,
              geometry: reprojectGeometry(feature.geometry, sourceCrs),
            })),
          }
          warnings.push(`已从 ${sourceCrs} 动态投影到 WGS84`)
        }
        // ArcGIS GeoJSONLayer rejects the legacy GeoJSON 2008 `crs` member; the
        // features are now WGS84, so drop it from the converted output.
        const clean: FeatureCollection = { type: 'FeatureCollection', features: collection.features }
        const { geojson: _geojson, ...rest } = d
        return {
          ok: true,
          descriptor: {
            ...rest,
            sourceType: 'geojson',
            ref: { kind: 'url', url: blobUrlOfText(JSON.stringify(clean)) },
            crs: 'EPSG:4326',
            bbox: d.bbox ?? computeBbox(clean.features),
            metadata: { ...d.metadata, ...(d.metadata?.convertedFrom ? {} : { convertedFrom: 'geojson' }) },
          },
          warnings,
        }
      }

      if (d.sourceType === 'geotiff') {
        const role = d.rasterRole ?? 'imagery'
        const bandKey = d.geotiff?.bands?.join(',') ?? ''
        const sourceKey =
          ref.kind === 'attachment'
            ? ref.attachmentId
            : ref.kind === 'dataUri'
              ? `uri:${ref.dataUri.slice(-24)}`
              : ref.kind === 'url' || ref.kind === 'hostAsset'
                ? `url:${ref.url}`
                : 'unknown'
        const id = `demo-raster:${sourceKey}|${role}|${bandKey}`
        let pending = rasterJobs.get(id)
        if (!pending) {
          const file = await readLocalFile(ref)
          if (!file) {
            return { ok: false, error: geoError('HOST_UNAVAILABLE', '演示模式无法读取该 GeoTIFF 引用') }
          }
          pending = decodeDemoGeoTiff(file.bytes, {
            id,
            role,
            verticalUnit: d.verticalUnit ?? 'meter',
            ...(d.geotiff?.bands ? { bands: d.geotiff.bands } : {}),
            ...(d.geotiff?.nodata !== undefined ? { nodata: d.geotiff.nodata } : {}),
            ...(d.geotiff?.colorRamp ? { colorRamp: d.geotiff.colorRamp } : {}),
            maxPixels: MAX_RASTER_PIXELS,
          })
          rasterJobs.set(id, pending)
          pending.catch(() => rasterJobs.delete(id))
        }
        const raster = await pending
        return {
          ok: true,
          descriptor: {
            ...d,
            ref: { kind: 'url', url: `demo-raster://${encodeURIComponent(id)}` },
            bbox: d.bbox ?? raster.extentWgs84,
            metadata: {
              ...d.metadata,
              demoRasterId: id,
              minZoom: raster.minZoom,
              maxZoom: raster.maxZoom,
            },
          },
          warnings: raster.warnings,
          extent: raster.extentWgs84,
        }
      }

      return { ok: true, descriptor: d }
    } catch (error) {
      return { ok: false, error: toGeoError(error, 'CONVERT_FAILED') }
    }
  }

  return {
    async getConfig() {
      return readConfig()
    },
    async saveConfig(patch: SaveConfigRequest) {
      const current = await readConfig()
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
      return prepareDescriptor(descriptor)
    },
    async upload(name, base64): Promise<UploadResponse> {
      try {
        const bytes = base64ToBytes(base64)
        if (bytes.byteLength === 0) {
          return { ok: false, error: geoError('INVALID_REF', `文件为空：${name}`) }
        }
        const key = `${DEMO_ATTACHMENT_PREFIX}${makeUploadId()}`
        await putDemoUpload(key, { name, bytes })
        // Stored as an attachment ref so the layer survives refresh (bytes live in IndexedDB).
        return { ok: true, ref: { kind: 'attachment', attachmentId: key, name } }
      } catch (error) {
        return { ok: false, error: toGeoError(error, 'INVALID_REF') }
      }
    },
    async probePath(): Promise<ProbePathResponse> {
      return { ok: false, error: geoError('HOST_UNAVAILABLE', '演示模式不支持工作区路径探测') }
    },
    async gdbLayers(): Promise<GdbLayersResponse> {
      return { ok: false, error: geoError('HOST_UNAVAILABLE', '演示模式不支持 FileGDB') }
    },
    async pending(): Promise<{ items: PendingItem[] }> {
      return { items: [] }
    },
    async pendingHead(): Promise<PendingHeadResponse> {
      return { ok: true, count: 0, latestSeq: 0 }
    },
    async pendingAck() {
      return { ok: true, removed: 0 }
    },
    async renderStatus(_status: RenderStatusRequest) {
      return { ok: false }
    },
    async commandResult() {
      // 演示模式没有宿主工具下发命令，面板不会收到 command 项。
      return { ok: false }
    },
    async exportLayer(descriptor, format): Promise<ExportResponse> {
      if (format !== 'geojson') {
        return {
          ok: false,
          error: geoError('HOST_UNAVAILABLE', '演示模式不支持导出 Shapefile（需要 gdal-async）', '请在 DSH 插件中导出 Shapefile'),
        }
      }
      const prepared = await prepareDescriptor(descriptor)
      if (!prepared.ok || !prepared.descriptor) {
        return { ok: false, error: prepared.error ?? geoError('CONVERT_FAILED', '导出失败') }
      }
      const d = prepared.descriptor
      if (d.sourceType !== 'geojson' || d.ref.kind !== 'url') {
        return {
          ok: false,
          error: geoError('UNSUPPORTED_FORMAT', `${descriptor.sourceType} 不支持导出 GeoJSON`, '仅支持 GeoJSON / CSV / Shapefile'),
        }
      }
      const response = await fetch(d.ref.url).catch(() => null)
      if (!response?.ok) return { ok: false, error: geoError('NETWORK_ERROR', '读取转换结果失败') }
      const text = await response.text()
      const parsed = JSON.parse(text) as FeatureCollection
      return {
        ok: true,
        url: blobUrlOfText(text, 'application/json'),
        name: `${(descriptor.title ?? 'layer').replace(/\.(geojson|json|csv|zip|shp)$/i, '')}.geojson`,
        featureCount: parsed.features?.length,
        bbox: computeBbox(parsed.features ?? []),
      }
    },
    async attributes(descriptor, limit, keyword): Promise<LayerAttributesResponse> {
      try {
        if (descriptor.sourceType === 'featureserver') {
          return await demoFeatureServerAttributes(descriptor, limit, keyword)
        }
        const prepared = await prepareDescriptor(descriptor)
        if (!prepared.ok || !prepared.descriptor) {
          return { ok: false, error: prepared.error ?? geoError('CONVERT_FAILED', '预处理失败') }
        }
        const d = prepared.descriptor
        if (d.sourceType === 'geotiff') {
          return { ok: false, error: geoError('UNSUPPORTED_FORMAT', '栅格图层没有属性表') }
        }
        if (d.sourceType !== 'geojson' && d.sourceType !== 'csv') {
          return { ok: false, error: geoError('UNSUPPORTED_FORMAT', `${descriptor.sourceType} 不支持属性表`) }
        }
        let text: string
        if (d.ref.kind === 'dataUri') text = decodeDataUri(d.ref.dataUri).text
        else if (d.ref.kind === 'url' || d.ref.kind === 'hostAsset') {
          const res = await fetch(d.ref.url, { credentials: 'same-origin' })
          if (!res.ok) throw new Error(`读取数据失败（HTTP ${res.status}）`)
          text = await res.text()
        } else {
          return { ok: false, error: geoError('HOST_UNAVAILABLE', '演示模式无法读取该数据源的属性表') }
        }
        if (d.sourceType === 'csv') {
          return demoCsvAttributes(text, d.csv?.delimiter ?? ',')
        }
        const parsed = JSON.parse(text) as any
        const features: Array<{ properties?: Record<string, unknown> | null }> =
          parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)
            ? parsed.features
            : parsed?.type === 'Feature'
              ? [parsed]
              : []
        const result = columnsAndRowsFromFeatures(features)
        const total = result.rows?.length ?? 0
        if (limit && result.rows && result.rows.length > limit) {
          return { ...result, rows: result.rows.slice(0, limit), truncated: true, total }
        }
        return result
      } catch (error) {
        return {
          ok: false,
          error: { code: 'INVALID_GEOJSON', message: error instanceof Error ? error.message : '读取属性失败' },
        }
      }
    },
    async getLayers(sessionId): Promise<LayersResponse> {
      try {
        const raw = localStorage.getItem(sessionId ? `${DEMO_LAYERS_KEY}:${sessionId}` : DEMO_LAYERS_KEY)
        return { ok: true, layers: raw ? (JSON.parse(raw) as GeoLayerDescriptor[]) : [] }
      } catch {
        return { ok: true, layers: [] }
      }
    },
    async saveLayers(layers, sessionId): Promise<LayersResponse> {
      try {
        localStorage.setItem(sessionId ? `${DEMO_LAYERS_KEY}:${sessionId}` : DEMO_LAYERS_KEY, JSON.stringify(layers))
      } catch {
        // Storage may be unavailable in private mode; rendering still works.
      }
      return { ok: true, layers }
    },
    async workspace(): Promise<WorkspaceListingResponse> {
      return { ok: false, error: geoError('HOST_UNAVAILABLE', '演示模式不支持浏览工作区') }
    },
    async cleanJobs() {
      return { ok: false, cleaned: 0 }
    },
  }
}
