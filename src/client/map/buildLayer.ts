import type { ArcgisModule } from '../arcgis'
import type { GeoLayerDescriptor, GeoRef } from '@shared/types'
import { geoError, toGeoError } from '@shared/errors'
import type { HostBridge } from '../hostBridge'
import { applyRenderer } from './renderers'
import { applyLabeling } from './labeling'
import { blankTileCanvas, getDemoRaster } from './demoRaster'
import { assertWebMercatorTileInfo, assertWmtsWebMercator } from '../tianditu'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface BuildLayerOptions {
  arcgis: ArcgisModule
  bridge: HostBridge
  signal?: AbortSignal
  viewType?: '2d' | '3d'
  /** Asset root used to resolve self-authored CIM symbols under `/symbols/`. */
  assetsBase?: string
  /** Called when demo GeoTIFF tile rendering fails (otherwise failures become blank tiles). */
  onRasterError?: (message: string) => void
}

export function refUrl(ref: GeoRef): string {
  switch (ref.kind) {
    case 'url':
      return ref.url
    case 'hostAsset':
      return ref.url
    case 'dataUri':
      return ref.dataUri
    case 'workspacePath':
    case 'attachment':
      throw geoError('HOST_UNAVAILABLE', '该数据引用需要 Host 预处理', '请先调用 prepare')
  }
}

function appendQuery(url: string, params: Record<string, string>): string {
  const base = typeof window === 'undefined' ? 'http://localhost/' : window.location.href
  const parsed = new URL(url, base)
  for (const [key, value] of Object.entries(params)) parsed.searchParams.set(key, value)
  return parsed.toString()
}

function isWgs84(crs?: string): boolean {
  if (!crs) return true
  const normalized = crs.trim().toLowerCase()
  return /(^|[^0-9])4326([^0-9]|$)/.test(normalized) || /crs:?84/.test(normalized)
}

const WEB_MERCATOR_ORIGIN = 20037508.342789244

function wgs84ToWebMercator(lon: number, lat: number): [number, number] {
  const x = (lon / 180) * WEB_MERCATOR_ORIGIN
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat))
  const y = (Math.log(Math.tan(Math.PI / 4 + (clampedLat * Math.PI) / 360)) / Math.PI) * WEB_MERCATOR_ORIGIN
  return [x, y]
}

/** 给 ArcGIS REST 服务拼接 token 与自定义 query（例如 `?token=...`）。 */
function arcgisQueryUrl(url: string, descriptor: GeoLayerDescriptor): string {
  const params = descriptor.arcgis?.query ?? {}
  const token = descriptor.arcgis?.token
  if (Object.keys(params).length === 0 && !token) return url
  return appendQuery(url, { ...params, ...(token ? { token } : {}) })
}

interface GeoJsonFetchResult {
  data: any
}

interface GeoJsonFetchCacheEntry {
  promise: Promise<GeoJsonFetchResult>
  expiresAt: number
}

/**
 * URL GeoJSON 短时共享缓存（默认 60s、最多 4 份）。
 * 同一次建层链路里 readRemoteGeoJsonCrs（检查 crs）与 buildVector（推断字段、构造 GeoJSONLayer）
 * 会先后读取同一 URL；缓存 Promise 保证只发起 1 次 HTTP 下载、只做 1 次完整 JSON.parse，
 * 并避免大文件同时常驻多份解析对象。失败与 abort 的 Promise 立即从缓存移除，不污染后续重试。
 */
const GEOJSON_FETCH_CACHE_TTL_MS = 60_000
const GEOJSON_FETCH_CACHE_MAX_ENTRIES = 4
const geoJsonFetchCache = new Map<string, GeoJsonFetchCacheEntry>()

function geoJsonCacheKey(url: string, headers?: Record<string, string>): string {
  const entries = headers ? Object.entries(headers).sort(([a], [b]) => a.localeCompare(b)) : []
  return JSON.stringify([url, entries])
}

function fetchGeoJsonOnce(
  url: string,
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<GeoJsonFetchResult> {
  const now = Date.now()
  for (const [key, entry] of geoJsonFetchCache) {
    if (entry.expiresAt <= now) geoJsonFetchCache.delete(key)
  }
  const key = geoJsonCacheKey(url, headers)
  const hit = geoJsonFetchCache.get(key)
  if (hit) return hit.promise

  const promise = (async (): Promise<GeoJsonFetchResult> => {
    const response = await fetch(url, { signal, credentials: 'same-origin', headers })
    if (!response.ok) throw new Error(`GeoJSON fetch failed: HTTP ${response.status}`)
    // 只保留解析结果，不常驻原始大字符串 text，避免 60s 缓存期内额外占用几十 MB 内存。
    const data = JSON.parse(await response.text())
    return { data }
  })()
  const entry: GeoJsonFetchCacheEntry = { promise, expiresAt: now + GEOJSON_FETCH_CACHE_TTL_MS }
  geoJsonFetchCache.set(key, entry)
  while (geoJsonFetchCache.size > GEOJSON_FETCH_CACHE_MAX_ENTRIES) {
    const oldestKey = geoJsonFetchCache.keys().next().value as string | undefined
    if (oldestKey === undefined) break
    geoJsonFetchCache.delete(oldestKey)
  }
  void promise.catch(() => {
    if (geoJsonFetchCache.get(key) === entry) geoJsonFetchCache.delete(key)
  })
  return promise
}

/** 从已解析 GeoJSON 读取 GeoJSON 2008 的 crs 名称（纯函数，便于单测）。 */
export function geoJsonCrsOf(data: any): string | undefined {
  const name = data?.crs?.properties?.name ?? (typeof data?.crs === 'string' ? data.crs : undefined)
  return typeof name === 'string' && name.trim() ? name.trim() : undefined
}

/** URL GeoJSON 也要识别 GeoJSON 2008 的旧版 crs；复用共享下载，读取失败时交给 ArcGIS 返回原错误。 */
async function readRemoteGeoJsonCrs(
  url: string,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<string | undefined> {
  try {
    const data = (await fetchGeoJsonOnce(url, headers, signal)).data
    return geoJsonCrsOf(data)
  } catch {
    return undefined
  }
}

/**
 * 读取 3D Tiles 的 tileset.json（不带 ArcGIS REST 的 f=json 参数）。
 * 读取失败时返回 null，由调用方按默认子类型处理。
 */
async function fetchTilesetJson(
  url: string,
  signal?: AbortSignal,
  timeoutMs = 10000,
  extraHeaders?: Record<string, string>,
): Promise<any | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(extraHeaders ?? {}) },
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** GeoScene Online 门户服务默认关闭服务目录，REST 请求必须显式带 `f=json`。 */
function isGeoSceneOnline(url: string): boolean {
  try {
    return /(^|\.)geosceneonline\.cn$/i.test(new URL(url, 'http://localhost/').hostname)
  } catch {
    return false
  }
}

/**
 * 3D Tiles 子类型自动解析（与 ArcGIS SDK 的判定一致）：
 * tileset 的 `3DTILES_content_gltf` 扩展声明 KHR_gaussian_splatting 时需要
 * GaussianSplatLayer，其余综合网格数据集使用 IntegratedMesh3DTilesLayer。
 */
function detectTiles3DSubtype(tileset: any): 'integratedmesh' | 'gaussiansplat' {
  if (!tileset || typeof tileset !== 'object') return 'integratedmesh'
  const gltf = tileset.extensions?.['3DTILES_content_gltf']
  const sets = [
    gltf?.extensionsRequired,
    gltf?.extensionsUsed,
    tileset.extensionsRequired,
    tileset.extensionsUsed,
  ]
  for (const list of sets) {
    if (Array.isArray(list) && list.includes('KHR_gaussian_splatting')) return 'gaussiansplat'
  }
  return 'integratedmesh'
}

async function fetchArcgisJson(
  url: string,
  signal?: AbortSignal,
  timeoutMs = 10000,
  extraHeaders?: Record<string, string>,
): Promise<any | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    const response = await fetch(appendQuery(url, { f: 'json' }), {
      signal: controller.signal,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(extraHeaders ?? {}) },
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

type SceneSubtype = 'scene' | 'building' | 'pointcloud' | 'integratedmesh' | 'voxel'

/**
 * 从 SceneServer 元数据判定图层子类型。优先取 layers[0].type（服务可能挂多个
 * 图层），再回退到服务根 type / layerType。判不出来一律按普通 SceneLayer 处理，
 * 与改动前行为一致。
 */
function detectSceneSubtype(meta: any): SceneSubtype {
  const layer = Array.isArray(meta?.layers) ? meta.layers[0] : undefined
  const raw = String(layer?.type ?? layer?.layerType ?? meta?.type ?? meta?.layerType ?? '').toLowerCase()
  if (/integrated.?mesh/.test(raw)) return 'integratedmesh'
  if (/point.?cloud/.test(raw)) return 'pointcloud'
  if (/building/.test(raw)) return 'building'
  if (/voxel/.test(raw)) return 'voxel'
  return 'scene'
}

/**
 * 构造 Scene 子图层的 URL。BuildingSceneLayer 用服务根，其余优先采用元数据
 * layers[].href（I3S 1.x 服务为 ./layers/0）；无 href 时回退旧版 /layerId。
 * URL 可能带 query（token），故用 URL 对象操作 pathname，避免把路径拼到 query 后面。
 */
function sceneLayerUrl(serviceUrl: string, layerId: number, subtype: SceneSubtype, meta?: any): string {
  const base = serviceUrl.replace(/\/+$/, '')
  if (subtype === 'building') return base
  const href = Array.isArray(meta?.layers)
    ? (meta.layers.find((item: any) => Number(item?.id) === layerId) ?? meta.layers[0])?.href
    : undefined
  try {
    const baseUrl = new URL(base, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)
    if (/\/layers\/\d+$/.test(baseUrl.pathname)) return baseUrl.toString()
    const query = baseUrl.search
    if (typeof href === 'string' && href.trim()) {
      const resolved = new URL(href.trim(), `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, '')}/`)
      resolved.search = query
      return resolved.toString()
    }
    if (/\/\d+$/.test(baseUrl.pathname)) return baseUrl.toString()
    baseUrl.pathname = `${baseUrl.pathname.replace(/\/+$/, '')}/${layerId}`
    return baseUrl.toString()
  } catch {
    if (typeof href === 'string' && href.trim()) return href.trim()
    return /\/\d+$/.test(base) ? base : `${base}/${layerId}`
  }
}

function tmsLayer(arcgis: ArcgisModule, props: Record<string, unknown>): any {
  const Base: any = arcgis.WebTileLayer
  class TmsWebTileLayer extends Base {
    constructor(args: Record<string, unknown>) {
      super(args)
    }

    getTileUrl(level: number, row: number, col: number): string {
      // TMS origin is bottom-left; ArcGIS rows are top-left.
      const flipped = 2 ** level - 1 - row
      return Base.prototype.getTileUrl.call(this, level, flipped, col)
    }
  }
  return new TmsWebTileLayer(props)
}

/**
 * Demo-mode GeoTIFF layer: tiles are rendered in the browser by the demo
 * bridge (geotiff.js, see `src/client/demo/geotiff.ts`) and pulled from the
 * `demoRaster` registry instead of a host `/dsh-geo/tiles/...` URL.
 */
function buildDemoRasterLayer(arcgis: ArcgisModule, descriptor: GeoLayerDescriptor, rasterId: string, onRasterError?: (message: string) => void): any {
  const Base = arcgis.BaseTileLayer
  if (!Base?.createSubclass) {
    throw geoError('OFFLINE_ASSET_MISSING', '当前离线包缺少自定义瓦片图层支持', '请重新执行 npm run build:arcgis')
  }
  let lastErrorReportAt = 0
  const DemoRasterLayer = Base.createSubclass({
    properties: { rasterId: {} },
    fetchTile(level: number, row: number, col: number) {
      const source = getDemoRaster(this.rasterId as string)
      if (!source) return Promise.resolve(blankTileCanvas(256))
      return source
        .renderTile(level, row, col, 256)
        .then(canvas => canvas ?? blankTileCanvas(256))
        .catch(cause => {
          const now = Date.now()
          if (now - lastErrorReportAt > 5000) {
            lastErrorReportAt = now
            const detail = cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : String(cause)
            console.error('[dsh-geo-map] GeoTIFF 瓦片渲染失败', cause)
            onRasterError?.(`GeoTIFF 瓦片渲染失败：${detail}。建议检查波段数或压缩格式，或转换为 EPSG:3857 的 COG 后重试`)
          }
          return blankTileCanvas(256)
        })
    },
  })
  const fullExtent = descriptor.bbox
    ? (() => {
        const [xmin, ymin] = wgs84ToWebMercator(descriptor.bbox![0], descriptor.bbox![1])
        const [xmax, ymax] = wgs84ToWebMercator(descriptor.bbox![2], descriptor.bbox![3])
        return new arcgis.Extent({ xmin, ymin, xmax, ymax, spatialReference: { wkid: 3857 } })
      })()
    : undefined
  const tileInfo = new arcgis.TileInfo({
    dpi: 96,
    rows: 256,
    cols: 256,
    origin: { x: -WEB_MERCATOR_ORIGIN, y: WEB_MERCATOR_ORIGIN, spatialReference: { wkid: 3857 } },
    spatialReference: { wkid: 3857 },
    lods: Array.from({ length: 19 }, (_, level) => ({
      level,
      resolution: 156543.03392800014 / 2 ** level,
      scale: 591657527.591555 / 2 ** level,
    })),
  })
  return new DemoRasterLayer({
    rasterId,
    title: descriptor.title,
    opacity: descriptor.opacity,
    visible: descriptor.visible,
    tileInfo,
    fullExtent,
  })
}

interface SimpleField {
  name: string
  alias: string
  type: 'string' | 'double' | 'boolean'
}

/**
 * GeoJSONLayer only exposes properties in popups/hitTest when its fields are
 * declared up front, so sample the already-parsed source to build a field list.
 * Pure function：复用同一份已解析 GeoJSON，不再为字段推断重复下载与 JSON.parse。
 */
export function inferGeoJsonFieldsFromData(data: any): SimpleField[] | undefined {
  if (!data || typeof data !== 'object') return undefined
  const features: any[] = Array.isArray(data?.features) ? data.features.slice(0, 50) : []
  const order: string[] = []
  const states = new Map<string, { numeric: boolean; boolean: boolean }>()
  for (const feature of features) {
    for (const [key, value] of Object.entries(feature?.properties ?? {})) {
      if (value === null || value === undefined) continue
      if (!states.has(key)) order.push(key)
      const state = states.get(key) ?? { numeric: true, boolean: true }
      if (typeof value === 'number' && Number.isFinite(value)) state.boolean = false
      else if (typeof value === 'boolean') state.numeric = false
      else {
        state.numeric = false
        state.boolean = false
      }
      states.set(key, state)
    }
  }
  return order.slice(0, 50).map(name => {
    const state = states.get(name)!
    return { name, alias: name, type: state.numeric ? 'double' : state.boolean ? 'boolean' : 'string' }
  })
}

/** Enable click popups showing all fields for vector layers. */
export function applyPopup(descriptor: GeoLayerDescriptor, layer: any, fields?: SimpleField[]): void {
  if (descriptor.popupEnabled === false) return
  layer.popupEnabled = true
  const popup = descriptor.popup
  // title：显式配置优先（允许空字符串表示无标题），否则回退图层标题。
  const title = popup && typeof popup.title === 'string' ? popup.title : descriptor.title ?? '属性'
  // fieldInfos：显式字段列表优先（含顺序/显示名），否则全字段 + 源 alias。
  let fieldInfos: Array<{ fieldName: string; label: string }> | undefined
  if (popup?.fields?.length) {
    fieldInfos = popup.fields.map(f => ({ fieldName: f.name, label: f.label ?? f.name }))
  } else if (fields?.length) {
    fieldInfos = fields.map(field => ({ fieldName: field.name, label: field.alias }))
  }
  layer.popupTemplate = {
    title,
    content: [
      {
        type: 'fields',
        ...(fieldInfos ? { fieldInfos } : {}),
      },
    ],
  }
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = []
  let value = ''
  let quoted = false
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          value += '"'
          index++
        } else {
          quoted = false
        }
      } else {
        value += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === delimiter) {
      cells.push(value.trim())
      value = ''
    } else {
      value += char
    }
  }
  cells.push(value.trim())
  return cells
}

function pickDelimiter(line: string, declared?: string): string {
  if (declared && declared.length === 1) return declared
  let best = ','
  let bestCount = line.split(best).length
  for (const candidate of [';', '\t', '|']) {
    const count = line.split(candidate).length
    if (count > bestCount) {
      best = candidate
      bestCount = count
    }
  }
  return best
}

/** CSVLayer needs explicit fieldInfos before loading, so read the header and sample values. */
async function inferCsvFields(
  url: string,
  declared?: string,
  headers?: Record<string, string>,
): Promise<SimpleField[] | undefined> {
  try {
    const response = await fetch(url, { credentials: 'same-origin', headers })
    if (!response.ok) return undefined
    const text = (await response.text()).replace(/^\uFEFF/, '')
    const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0).slice(0, 51)
    if (lines.length === 0) return undefined
    const delimiter = pickDelimiter(lines[0]!, declared)
    const header = parseCsvLine(lines[0]!, delimiter)
    if (header.length === 0) return undefined
    const states = header.map(() => ({ numeric: true, boolean: true }))
    for (const line of lines.slice(1)) {
      const cells = parseCsvLine(line, delimiter)
      for (let index = 0; index < header.length; index++) {
        const cell = cells[index]
        if (cell === undefined || cell === '') continue
        const state = states[index]!
        if (typeof cell === 'string' && cell.trim() !== '' && Number.isFinite(Number(cell))) state.boolean = false
        else if (/^(true|false)$/i.test(cell)) state.numeric = false
        else {
          state.numeric = false
          state.boolean = false
        }
      }
    }
    return header.slice(0, 60).map((name, index) => {
      const state = states[index]!
      return { name, alias: name, type: state.numeric ? 'double' : state.boolean ? 'boolean' : 'string' }
    })
  } catch {
    return undefined
  }
}

async function buildVector(
  arcgis: ArcgisModule,
  descriptor: GeoLayerDescriptor,
  url: string,
  kind: 'geojson' | 'csv' | 'feature',
  headers?: Record<string, string>,
  assetsBase?: string,
  scene = false,
): Promise<any> {
  const title = descriptor.title
  const opacity = descriptor.opacity
  const visible = descriptor.visible

  if (kind === 'geojson') {
    let fields: SimpleField[] | undefined
    try {
      // 短时共享缓存让 crs 检查与字段推断共用一次 HTTP 下载与一次主线程 JSON.parse。
      // GeoJSONLayer 仍读取原 URL（其在独立 worker 内请求与解析；实测 blob/data URL 在
      // 部分宿主 worker 配置下加载异常，且改传 layer 内 URL 会影响 layer.url 序列化）。
      const fetched = await fetchGeoJsonOnce(url, headers)
      fields = inferGeoJsonFieldsFromData(fetched.data)
    } catch {
      // 预取失败时回退由 GeoJSONLayer 自行请求并给出 SDK 原始错误。
      fields = undefined
    }
    const layer = new arcgis.GeoJSONLayer({
      url,
      title,
      opacity,
      visible,
      ...(fields?.length ? { fields } : {}),
      popupEnabled: descriptor.popupEnabled ?? true,
    })
    applyPopup(descriptor, layer, fields)
    await applyRenderer(arcgis, layer, descriptor.renderer, assetsBase)
    // 点/线/面复用同一个标注入口。
    applyLabeling(arcgis, layer, descriptor.labeling, { scene })
    return layer
  }

  if (kind === 'feature') {
    const layer = new arcgis.FeatureLayer({
      url,
      title,
      opacity,
      visible,
      popupEnabled: descriptor.popupEnabled ?? true,
    })
    applyPopup(descriptor, layer)
    // FeatureLayer 的字段要等元数据加载后才可用；先声明 fieldInfos，点击时才能看到属性。
    void layer
      .when()
      .then(() => {
        if (descriptor.popupEnabled === false) return
        const fields = (layer.fields ?? []).filter(
          (field: any) => field && field.type !== 'geometry' && field.type !== 'blob' && !String(field.name).startsWith('__'),
        )
        if (fields.length === 0 || !layer.popupTemplate) return
        layer.popupTemplate = {
          ...layer.popupTemplate,
          content: [
            {
              type: 'fields',
              fieldInfos: fields.slice(0, 60).map((field: any) => ({ fieldName: field.name, label: field.alias || field.name })),
            },
          ],
        }
      })
      .catch(() => undefined)
    // 服务型 FeatureLayer 自带原始 renderer（分类/分级/CIM 符号），
    // 未指定自定义样式时保留服务配色，不覆盖为内置默认青绿色。
    if (descriptor.renderer) await applyRenderer(arcgis, layer, descriptor.renderer, assetsBase)
    applyLabeling(arcgis, layer, descriptor.labeling, { scene })
    return layer
  }

  const csv = descriptor.csv
  const csvFields = await inferCsvFields(url, csv?.delimiter, headers)
  const layer = new arcgis.CSVLayer({
    url,
    title,
    opacity,
    visible,
    longitudeField: csv?.longitudeField,
    latitudeField: csv?.latitudeField,
    delimiter: csv?.delimiter,
    popupEnabled: descriptor.popupEnabled ?? true,
  })
  applyPopup(descriptor, layer, csvFields)
  await applyRenderer(arcgis, layer, descriptor.renderer, assetsBase)
  applyLabeling(arcgis, layer, descriptor.labeling, { scene })
  return layer
}

/**
 * Route one descriptor to the correct ArcGIS layer class.
 *
 * View constraints:
 *   - sceneserver / tiles3d are 3D-only; the caller must use SceneView.
 *   - everything else can live in either view, but is created for MapView by default.
 */
export async function buildArcGisLayer(descriptor: GeoLayerDescriptor, options: BuildLayerOptions): Promise<any> {
  const { arcgis, bridge, signal, assetsBase, onRasterError } = options
  let d = descriptor

  if (options.viewType === '2d' && (d.sourceType === 'sceneserver' || d.sourceType === 'tiles3d')) {
    throw geoError('INVALID_REF', `${d.title ?? d.sourceType} 需要三维视图，请切换到自动或三维模式`)
  }
  // 二维视图不加载地形，但高程栅格本身仍可作为普通影像图层显示，
  // 因此不再把 terrainEnabled 当成硬错误，否则图层会直接消失。

  // descriptor.crs 优先；URL 未显式声明时读取旧版 GeoJSON crs 成员。
  let declaredCrs = d.crs ?? d.geojson?.sourceCrs
  if (d.sourceType === 'geojson' && d.ref.kind === 'url' && !declaredCrs) {
    declaredCrs = await readRemoteGeoJsonCrs(d.ref.url, signal, d.ref.headers)
  }

  const needsHost =
    d.ref.kind === 'workspacePath' ||
    d.ref.kind === 'attachment' ||
    d.sourceType === 'shapefile' ||
    d.sourceType === 'filegdb' ||
    d.sourceType === 'geotiff' ||
    (d.sourceType === 'csv' &&
      (d.csv?.geometryKind === 'wkt' ||
        d.csv?.hasHeader === false ||
        Boolean(d.csv?.encoding && !/^utf-?8$/i.test(d.csv.encoding)) ||
        !isWgs84(declaredCrs))) ||
    (d.sourceType === 'geojson' &&
      (d.ref.kind === 'url' || d.ref.kind === 'dataUri') &&
      !isWgs84(declaredCrs))

  if (declaredCrs && declaredCrs !== d.crs) d = { ...d, crs: declaredCrs }

  if (needsHost) {
    signal?.throwIfAborted()
    const prepared = await bridge.prepare(d)
    if (!prepared.ok || !prepared.descriptor) {
      throw prepared.error ?? geoError('CONVERT_FAILED', 'Host 预处理失败')
    }
    d = prepared.descriptor
  }

  const url = refUrl(d.ref)
  const headers = d.ref.kind === 'url' ? d.ref.headers : undefined
  // 服务可能是 ArcGIS（token）或带自定义 query 的 WMS/WMTS；统一拼接后再使用。
  const serviceUrl = arcgisQueryUrl(url, d)
  const title = d.title

  try {
    switch (d.sourceType) {
      case 'geojson':
        return await buildVector(arcgis, d, url, 'geojson', headers, assetsBase, options.viewType === '3d')

      case 'csv':
        if (d.csv?.geometryKind === 'wkt') {
          throw geoError('CONVERT_FAILED', 'WKT CSV 必须由 Host 转换为 GeoJSON')
        }
        return await buildVector(arcgis, d, url, 'csv', headers, assetsBase, options.viewType === '3d')

      case 'shapefile':
      case 'filegdb':
        throw geoError('CONVERT_FAILED', 'Shapefile / FileGDB 必须由 Host 转换为 GeoJSON')

      case 'geotiff': {
        if (typeof d.metadata?.demoRasterId === 'string') {
          return buildDemoRasterLayer(arcgis, d, d.metadata.demoRasterId, onRasterError)
        }
        const rawTemplate = (d.metadata?.tileTemplate as string | undefined) ?? url
        // ArcGIS WebTileLayer urlTemplate 要求完整 URL，相对路径基于当前页面 origin 解析。
        const template = rawTemplate.startsWith('http')
          ? rawTemplate
          : `${typeof window !== 'undefined' ? window.location.origin : ''}${rawTemplate.startsWith('/') ? '' : '/'}${rawTemplate}`
        const fullExtent = d.bbox
          ? (() => {
              const [xmin, ymin] = wgs84ToWebMercator(d.bbox![0], d.bbox![1])
              const [xmax, ymax] = wgs84ToWebMercator(d.bbox![2], d.bbox![3])
              return new arcgis.Extent({ xmin, ymin, xmax, ymax, spatialReference: { wkid: 3857 } })
            })()
          : undefined
        const tileInfo = new arcgis.TileInfo({
          dpi: 96,
          rows: 256,
          cols: 256,
          origin: { x: -WEB_MERCATOR_ORIGIN, y: WEB_MERCATOR_ORIGIN, spatialReference: { wkid: 3857 } },
          spatialReference: { wkid: 3857 },
          lods: Array.from({ length: 19 }, (_, level) => ({
            level,
            resolution: 156543.03392800014 / 2 ** level,
            scale: 591657527.591555 / 2 ** level,
          })),
        })
        const layer = new arcgis.WebTileLayer({
          urlTemplate: template,
          title,
          opacity: d.opacity,
          visible: d.visible,
          copyright: d.metadata?.attribution as string | undefined,
          tileInfo,
          fullExtent,
        })
        return layer
      }

      case 'xyz': {
        // XYZ/TMS 瓦片是固定 Web Mercator 网格；声明 4326 时直接拒绝，避免空白图层。
        if (d.crs && /(^|[^0-9])(4326|4490|4214)([^0-9]|$)/i.test(d.crs) && !/(3857|102100|102113|900913|mercator)/i.test(d.crs)) {
          throw geoError(
            'UNSUPPORTED_FORMAT',
            `XYZ / TMS 只支持 Web Mercator（EPSG:3857），不支持 ${d.crs}`,
            '请改用 EPSG:3857 的瓦片服务，或通过 WMS / WMTS 加载',
          )
        }
        const { minZoom, maxZoom, tileSize } = d.xyz ?? {}
        for (const [label, value] of [['minZoom', minZoom], ['maxZoom', maxZoom]] as const) {
          if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 30)) {
            throw geoError('INVALID_REF', `XYZ 的 ${label} 必须是 0..30 的整数`)
          }
        }
        if (minZoom !== undefined && maxZoom !== undefined && minZoom > maxZoom) {
          throw geoError('INVALID_REF', 'XYZ 的 minZoom 不能大于 maxZoom')
        }
        if (tileSize !== undefined && (!Number.isInteger(tileSize) || tileSize <= 0 || tileSize > 4096)) {
          throw geoError('INVALID_REF', 'XYZ 的 tileSize 必须是 1..4096 的整数')
        }
        const levelScale = (level: number) => ((591657527.591555 * 256) / (tileSize ?? 256)) / 2 ** level
        const tileInfo = tileSize
          ? new arcgis.TileInfo({
              dpi: 96,
              rows: tileSize,
              cols: tileSize,
              origin: { x: -WEB_MERCATOR_ORIGIN, y: WEB_MERCATOR_ORIGIN, spatialReference: { wkid: 3857 } },
              spatialReference: { wkid: 3857 },
              lods: Array.from({ length: Math.max(18, minZoom ?? 0, maxZoom ?? 0) + 1 }, (_, level) => ({
                level,
                resolution: (156543.03392800014 * 256) / tileSize / 2 ** level,
                scale: levelScale(level),
              })),
            })
          : undefined
        const props = {
          urlTemplate: url,
          subDomains: d.xyz?.subDomains,
          title,
          opacity: d.opacity,
          visible: d.visible,
          copyright: d.xyz?.attribution,
          ...(tileInfo ? { tileInfo } : {}),
          // ArcGIS minScale 是最近显示比例，maxScale 是最远显示比例，与 zoom 增减方向相反。
          ...(minZoom !== undefined ? { maxScale: levelScale(minZoom) } : {}),
          ...(maxZoom !== undefined ? { minScale: levelScale(maxZoom) } : {}),
        }
        return d.xyz?.tileScheme === 'tms' ? tmsLayer(arcgis, props) : new arcgis.WebTileLayer(props)
      }

      case 'wms': {
        const wms = d.wms
        if (!wms || wms.layers.length === 0) {
          throw geoError('INVALID_REF', 'WMS 缺少 layers')
        }
        if (wms.styles?.length && wms.styles.length !== wms.layers.length) {
          throw geoError('INVALID_REF', 'WMS styles 数量必须与 layers 一致，默认样式可用空字符串占位')
        }
        const crs = wms.crs ?? d.crs
        const wkid = crs ? Number(/^(?:EPSG:)?(\d+)$/i.exec(crs.trim())?.[1]) : undefined
        if (crs && (!Number.isInteger(wkid) || (wkid ?? 0) <= 0)) {
          throw geoError('INVALID_REF', `WMS CRS ${crs} 无法识别，请使用 EPSG:<数字>`)
        }
        return new arcgis.WMSLayer({
          url: serviceUrl,
          title,
          opacity: d.opacity,
          visible: d.visible,
          version: wms.version,
          imageFormat: wms.format ?? 'image/png',
          imageTransparency: wms.transparent ?? true,
          ...(wkid ? { spatialReference: { wkid } } : {}),
          ...(wms.styles?.length ? { customLayerParameters: { STYLES: wms.styles.join(',') } } : {}),
          sublayers: wms.layers.map(name => ({ name })),
        })
      }

      case 'wmts': {
        const wmts = d.wmts
        if (!wmts?.layer) throw geoError('INVALID_REF', 'WMTS 缺少 layer')
        await assertWmtsWebMercator(serviceUrl, wmts.layer, wmts.tileMatrixSet, signal)
        return new arcgis.WMTSLayer({
          url: serviceUrl,
          title,
          opacity: d.opacity,
          visible: d.visible,
          serviceMode: wmts.serviceMode,
          activeLayer: {
            id: wmts.layer,
            ...(wmts.style ? { styleId: wmts.style } : {}),
            ...(wmts.tileMatrixSet ? { tileMatrixSetId: wmts.tileMatrixSet } : {}),
            ...(wmts.format ? { imageFormat: wmts.format } : {}),
          },
        })
      }

      case 'tiles3d': {
        let tileset =
          d.tiles3d?.tilesetUrl ??
          (/\.json(\?|$)/i.test(url) ? url : `${url.replace(/\/+$/, '')}/tileset.json`)
        // 部分 ArcGIS/GeoScene 服务器（如 GeoScene Online 的 3DTilesServer）关闭了服务目录，
        // tileset.json 与瓦片内容都必须带 `f=json` 才返回数据（否则 403 Services Directory disabled）。
        // SDK 的 3D Tiles 图层会移除 URL 上的查询参数，因此改用 customParameters 注入。
        let meta: any = null
        let needsFJson = false
        if (isGeoSceneOnline(tileset)) {
          const altMeta = await fetchTilesetJson(appendQuery(tileset, { f: 'json' }), signal, 10000, headers)
          if (altMeta && typeof altMeta === 'object') {
            meta = altMeta
            needsFJson = true
          }
        }
        if (!meta) {
          meta = await fetchTilesetJson(tileset, signal, 10000, headers)
          if (!meta) {
            const altMeta = await fetchTilesetJson(appendQuery(tileset, { f: 'json' }), signal, 10000, headers)
            if (altMeta && typeof altMeta === 'object') {
              meta = altMeta
              needsFJson = true
            }
          }
        }
        const customParameters = needsFJson ? { f: 'json' } : undefined
        // 子类型：显式指定优先；否则按 tileset 扩展自动解析（IntegratedMesh / GaussianSplat）。
        const subtype = d.tiles3d?.subtype ?? detectTiles3DSubtype(meta)
        if (subtype === 'gaussiansplat') {
          // GaussianSplatLayer.opacity 是只读属性，传入会在 Accessor 中抛错，这里不传。
          return new arcgis.GaussianSplatLayer({
            url: tileset,
            title,
            visible: d.visible,
            ...(customParameters ? { customParameters } : {}),
          })
        }
        return new arcgis.IntegratedMesh3DTilesLayer({
          url: tileset,
          title,
          visible: d.visible,
          ...(customParameters ? { customParameters } : {}),
        })
      }

      case 'mapserver': {
        const meta = await fetchArcgisJson(serviceUrl, signal, 10000, headers)
        if (meta?.singleFusedMapCache === true && !d.arcgis?.sublayers?.length) {
          assertWebMercatorTileInfo(meta, title ?? '缓存 MapServer')
          return new arcgis.TileLayer({ url: serviceUrl, title, opacity: d.opacity, visible: d.visible })
        }
        // 未显式选择子图层时不要传 sublayers: undefined：ArcGIS 4.x 会把它当成
        // 空集合，export 请求变成 layers=show:-1，导致整个动态 MapServer 空白。
        const sublayers = d.arcgis?.sublayers?.map(id => ({ id }))
        return new arcgis.MapImageLayer({
          url: serviceUrl,
          title,
          opacity: d.opacity,
          visible: d.visible,
          ...(sublayers?.length ? { sublayers } : {}),
        })
      }

      case 'featureserver': {
        const layerId = d.arcgis?.layerId ?? 0
        const base = serviceUrl.replace(/\/+$/, '')
        const featureUrl = /\/\d+$/.test(base) ? base : `${base}/${layerId}`
        return await buildVector(arcgis, d, featureUrl, 'feature', headers, assetsBase, options.viewType === '3d')
      }

      case 'imageserver': {
        const meta = await fetchArcgisJson(serviceUrl, signal, 10000, headers)
        if (meta?.singleFusedMapCache === true) {
          assertWebMercatorTileInfo(meta, title ?? '缓存 ImageServer')
          return new arcgis.ImageryTileLayer({ url: serviceUrl, title, opacity: d.opacity, visible: d.visible })
        }
        return new arcgis.ImageryLayer({ url: serviceUrl, title, opacity: d.opacity, visible: d.visible })
      }

      case 'vectortileserver': {
        // GeoScene VectorTileServer 矢量切片服务：直接交给 VectorTileLayer 加载。
        return new arcgis.VectorTileLayer({
          url: serviceUrl,
          title,
          opacity: d.opacity,
          visible: d.visible,
        })
      }

      case 'sceneserver': {
        // 显式 sceneSubtype 优先；否则读元数据自动解析（与 Map/ImageServer 同模式）。
        const meta = d.arcgis?.sceneSubtype ? undefined : await fetchArcgisJson(serviceUrl, signal, 10000, headers)
        const subtype: SceneSubtype = d.arcgis?.sceneSubtype ?? detectSceneSubtype(meta)
        const layerId = d.arcgis?.layerId ?? 0
        const layerUrl = sceneLayerUrl(serviceUrl, layerId, subtype, meta)
        const common = { url: layerUrl, title, opacity: d.opacity, visible: d.visible }
        switch (subtype) {
          case 'building':
            return new arcgis.BuildingSceneLayer(common)
          case 'pointcloud':
            return new arcgis.PointCloudLayer(common)
          case 'integratedmesh':
            return new arcgis.IntegratedMeshLayer(common)
          case 'voxel':
            return new arcgis.VoxelLayer(common)
          default:
            return new arcgis.SceneLayer(common)
        }
      }

      default: {
        const never: never = d.sourceType
        throw geoError('UNSUPPORTED_FORMAT', `不支持的 sourceType: ${String(never)}`)
      }
    }
  } catch (error) {
    throw toGeoError(error)
  }
}

