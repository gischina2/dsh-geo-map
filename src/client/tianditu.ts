import type { ArcgisModule } from './arcgis'
import type { CustomBasemap, HostConfig, TiandituConfig } from '@shared/protocol'

/**
 * Tianditu is an OGC WMTS service. We deliberately build WebTileLayer KVP URLs
 * instead of WMTSLayer so no GetCapabilities request is required, and the key
 * stays in the standard `tk` query parameter.
 *
 * Layers:
 *   vec_w + cva_w  vector + annotation
 *   img_w + cia_w  imagery + annotation
 *   ter_w + cta_w  terrain + annotation
 */
const LAYER_MAP = {
  vec: { base: 'vec', annotation: 'cva' },
  img: { base: 'img', annotation: 'cia' },
  ter: { base: 'ter', annotation: 'cta' },
} as const

const BASE_LABEL: Record<string, string> = {
  vec: '天地图矢量',
  img: '天地图影像',
  ter: '天地图地形',
}

function wmtsTemplate(protocol: string, layer: string, key: string): string {
  const params = new URLSearchParams({
    SERVICE: 'WMTS',
    REQUEST: 'GetTile',
    VERSION: '1.0.0',
    LAYER: layer,
    STYLE: 'default',
    TILEMATRIXSET: 'w',
    FORMAT: 'tiles',
    TILEMATRIX: '{level}',
    TILEROW: '{row}',
    TILECOL: '{col}',
    tk: key,
  })
  // URLSearchParams encodes {level} braces; restore the ArcGIS placeholders.
  const query = params.toString().replace(/%7B/g, '{').replace(/%7D/g, '}')
  // config.subdomains already contains t0..t7, so do not prepend another "t".
  return `${protocol}://{subDomain}.tianditu.gov.cn/${layer}_w/wmts?${query}`
}

export interface TiandituLayers {
  base: unknown | null
  annotation: unknown | null
}

export interface TiandituLayerOptions {
  /** e.g. `/dsh-geo/tianditu`; when set, the host injects the key. */
  tileBase?: string
  /** Overrides config.defaultLayer for runtime basemap switching. */
  layer?: 'vec' | 'img' | 'ter'
}

export function createTiandituLayers(
  arcgis: ArcgisModule,
  config: TiandituConfig,
  options: TiandituLayerOptions = {},
): TiandituLayers {
  const hasKey = (config.key ?? '').trim() !== '' || config.hasKey === true
  if (!config.enabled || !hasKey) return { base: null, annotation: null }

  const preset = LAYER_MAP[options.layer ?? config.defaultLayer] ?? LAYER_MAP.vec
  const subDomains = config.subdomains.length > 0 ? config.subdomains : ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7']
  const proxyBase = (options.tileBase ?? '').replace(/\/+$/, '')

  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const template = (layer: string): string => {
    if (config.proxy && proxyBase !== '') {
      // ArcGIS' tile loader requires an absolute URL template; a root-relative
      // template is silently ignored and no tiles are ever requested.
      return `${origin}${proxyBase}/${layer}/{level}/{col}/{row}.png`
    }
    if (!config.key) throw new Error('非代理模式下缺少天地图 tk')
    return wmtsTemplate(config.protocol, layer, config.key)
  }

  const base = new arcgis.WebTileLayer({
    id: `tianditu-${preset.base}`,
    title: BASE_LABEL[preset.base] ?? `天地图 ${preset.base}`,
    urlTemplate: template(preset.base),
    subDomains,
    copyright: '© 天地图',
  })

  const annotation = config.withAnnotation
    ? new arcgis.WebTileLayer({
        id: `tianditu-${preset.annotation}`,
        title: '天地图注记',
        urlTemplate: template(preset.annotation),
        subDomains,
        copyright: '© 天地图',
      })
    : null

  return { base, annotation }
}

/* eslint-disable @typescript-eslint/no-explicit-any */

/** TMS rows grow from the bottom, ArcGIS rows from the top. */
function tmsTileLayer(arcgis: ArcgisModule, props: Record<string, unknown>): any {
  const Base: any = arcgis.WebTileLayer
  class TmsWebTileLayer extends Base {
    constructor(args: Record<string, unknown>) {
      super(args)
    }

    getTileUrl(level: number, row: number, col: number): string {
      return Base.prototype.getTileUrl.call(this, level, 2 ** level - 1 - row, col)
    }
  }
  return new TmsWebTileLayer(props)
}

function requireHttpUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(trimmed)) throw new Error('底图地址必须以 http:// 或 https:// 开头')
  return trimmed
}

const WEB_MERCATOR_WKIDS = new Set([3857, 102100, 102113, 900913])

function webMercatorName(value?: string): boolean {
  if (!value) return false
  return /(GoogleMapsCompatible|WebMercator|Web_Mercator|3857|102100|102113|900913)/i.test(value)
}

/** 缓存瓦片无法由 ArcGIS 动态重投影，加载前必须验证其 tileInfo。 */
export function assertWebMercatorTileInfo(meta: any, label: string): void {
  const tileInfo = meta?.tileInfo
  const spatialReference = tileInfo?.spatialReference ?? meta?.spatialReference
  const wkid = Number(spatialReference?.latestWkid ?? spatialReference?.wkid ?? 0)
  if (!tileInfo || !WEB_MERCATOR_WKIDS.has(wkid)) {
    throw new Error(`${label} 使用 EPSG:${wkid || '未知'}，当前地图仅支持 Web Mercator（EPSG:3857）缓存瓦片`)
  }
}

function xmlElements(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagNameNS('*', localName))
}

function xmlText(root: Document | Element, localName: string): string {
  return xmlElements(root, localName)[0]?.textContent?.trim() ?? ''
}

/** 校验 WMTS 当前 Layer 是否实际关联 Web Mercator TileMatrixSet。 */
export async function assertWmtsWebMercator(
  rawUrl: string,
  layerName?: string,
  requestedMatrixSet?: string,
  signal?: AbortSignal,
): Promise<void> {
  // 完整模板没有可靠的服务元数据入口；按界面声明的 Web Mercator 模板处理。
  if (/\{(level|col|row|z|x|y|TileMatrix)\}/i.test(rawUrl)) {
    if (requestedMatrixSet && !webMercatorName(requestedMatrixSet)) {
      throw new Error(`WMTS TileMatrixSet ${requestedMatrixSet} 不是 Web Mercator，无法加入当前地图`)
    }
    return
  }

  const url = new URL(requireHttpUrl(rawUrl))
  url.searchParams.set('SERVICE', 'WMTS')
  url.searchParams.set('REQUEST', 'GetCapabilities')
  const response = await fetch(url.toString(), { signal, credentials: 'same-origin' })
  if (!response.ok) throw new Error(`WMTS GetCapabilities 请求失败：HTTP ${response.status}`)
  const xml = new DOMParser().parseFromString(await response.text(), 'application/xml')
  if (xml.querySelector('parsererror')) throw new Error('WMTS GetCapabilities 返回的不是有效 XML')

  const layers = xmlElements(xml, 'Layer')
  const layer = layers.find(item => !layerName || xmlText(item, 'Identifier') === layerName)
  if (!layer) throw new Error(`WMTS 中不存在图层 ${layerName ?? ''}`)

  const linked = xmlElements(layer, 'TileMatrixSetLink')
    .map(item => xmlText(item, 'TileMatrixSet'))
    .filter(Boolean)
  if (requestedMatrixSet && linked.length > 0 && !linked.includes(requestedMatrixSet)) {
    throw new Error(`WMTS 图层 ${layerName ?? ''} 未关联 TileMatrixSet ${requestedMatrixSet}`)
  }
  const candidates = requestedMatrixSet ? [requestedMatrixSet] : linked
  if (candidates.length === 0) throw new Error('WMTS 图层没有声明 TileMatrixSet')

  const matrixSets = xmlElements(xml, 'TileMatrixSet')
  const compatible = candidates.some(id => {
    const matrix = matrixSets.find(item => xmlText(item, 'Identifier') === id)
    if (matrix) return webMercatorName(xmlText(matrix, 'SupportedCRS'))
    // 某些服务的 Capabilities 不完整，仅在标准矩阵名称明确时才放宽。
    return webMercatorName(id)
  })
  if (!compatible) {
    throw new Error(`WMTS 图层 ${layerName ?? ''} 不提供 Web Mercator（EPSG:3857）TileMatrixSet`)
  }
}

/** 元数据探测超时：内网地址“能解析但不回包”时若不设超时，添加按钮会一直转圈，用户感觉“无法添加”。 */
const VALIDATE_TIMEOUT_MS = 8000

/** 把外部 signal 与内部超时合并成一个 signal；超时走默认 abort（AbortError），从而被 isNetworkError 放行。 */
function withTimeout(external: AbortSignal | undefined, ms: number): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  const onAbort = () => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', onAbort, { once: true })
  }
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer)
      external?.removeEventListener('abort', onAbort)
    },
  }
}

/** 仅把“网络不可达/被拦截”视为可降级的错误：内网无 CORS、离线、断网时不阻塞添加。 */
function isNetworkError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false
  if (cause.name === 'TypeError' || cause.name === 'AbortError' || cause.name === 'NetworkError') return true
  return /failed to fetch|networkerror|load failed|net::|aborted|network request failed/i.test(cause.message)
}

/** 保存底图前完成可自动验证的坐标系检查；XYZ/TMS 按界面约定视为 3857。 */
export async function validateCustomBasemap(basemap: CustomBasemap, signal?: AbortSignal): Promise<void> {
  const url = requireHttpUrl(basemap.url)
  // 添加、保存两条路径都走这里：超时统一在此处理，调用方不需要各自再包一层 AbortController。
  const { signal: probeSignal, dispose } = withTimeout(signal, VALIDATE_TIMEOUT_MS)
  try {
    if (basemap.type === 'mapserver' || basemap.type === 'imageserver') {
      const label = basemap.type === 'mapserver' ? 'MapServer' : 'ImageServer'
      try {
        const parsed = new URL(url)
        parsed.searchParams.set('f', 'json')
        const response = await fetch(parsed.toString(), { signal: probeSignal, credentials: 'same-origin' })
        if (!response.ok) throw new Error(`${basemap.name}：${label} 元数据请求失败 HTTP ${response.status}`)
        const meta = await response.json()
        const cached = basemap.type === 'mapserver' ? meta?.singleFusedMapCache === true : Boolean(meta?.tileInfo)
        if (!cached) throw new Error(`${basemap.name}：不是缓存 ${label}，不能作为瓦片底图`)
        assertWebMercatorTileInfo(meta, basemap.name)
      } catch (cause) {
        // 内网服务常不带 CORS、或当前断网：元数据探测失败不代表底图不可用。
        // 用户在内网/离线环境仍需添加自定义底图，故网络级失败（含超时）放行，仅服务端明确报错才拦截。
        if (isNetworkError(cause)) {
          console.warn('[dsh-geo-map] 底图元数据探测跳过（网络不可达）：', basemap.name, cause)
          return
        }
        throw cause
      }
      return
    }
    if (basemap.type === 'wmts') {
      try {
        await assertWmtsWebMercator(url, basemap.layer, basemap.tileMatrixSet, probeSignal)
      } catch (cause) {
        if (isNetworkError(cause)) {
          console.warn('[dsh-geo-map] WMTS 元数据探测跳过（网络不可达）：', basemap.name, cause)
          return
        }
        throw cause
      }
    }
  } finally {
    dispose()
  }
}

/** Build the single tile layer behind a user-configured basemap. */
export function createCustomBasemapLayer(arcgis: ArcgisModule, basemap: CustomBasemap): any {
  const url = requireHttpUrl(basemap.url)
  const id = `dsh-geo-basemap-${basemap.id}`
  const title = basemap.name || basemap.type
  const subDomains = basemap.subdomains?.length ? basemap.subdomains : undefined

  if (basemap.type === 'mapserver' || basemap.type === 'imageserver') {
    return new arcgis.WebTileLayer({
      id,
      title,
      urlTemplate: `${url}/tile/{level}/{row}/{col}`,
      subDomains,
    })
  }

  if (basemap.type === 'xyz') {
    const extension = (basemap.format || 'png').trim().replace(/^\./, '') || 'png'
    const hasPlaceholders = /\{z\}|\{level\}/i.test(url)
    const template = hasPlaceholders
      ? url
          .replace(/\{z\}/gi, '{level}')
          .replace(/\{x\}/gi, '{col}')
          .replace(/\{y\}/gi, '{row}')
      : `${url}/{level}/{col}/{row}.${extension}`
    return new arcgis.WebTileLayer({ id, title, urlTemplate: template, subDomains })
  }

  if (basemap.type === 'tms') {
    const extension = (basemap.format || 'png').trim().replace(/^\./, '') || 'png'
    return tmsTileLayer(arcgis, {
      id,
      title,
      urlTemplate: `${url}/{level}/{col}/{row}.${extension}`,
      subDomains,
    })
  }

  // WMTS 完整模板与 XYZ 一样，统一转换为 ArcGIS 占位符。
  if (/\{(level|col|row|z|x|y)\}/i.test(url)) {
    const template = url
      .replace(/\{z\}/gi, '{level}')
      .replace(/\{x\}/gi, '{col}')
      .replace(/\{y\}/gi, '{row}')
    return new arcgis.WebTileLayer({ id, title, urlTemplate: template, subDomains })
  }
  const layer = (basemap.layer ?? '').trim()
  if (!layer) throw new Error('WMTS 底图需要填写 Layer 名称')
  const params = new URLSearchParams({
    SERVICE: 'WMTS',
    REQUEST: 'GetTile',
    VERSION: '1.0.0',
    LAYER: layer,
    STYLE: (basemap.style ?? '').trim() || 'default',
    TILEMATRIXSET: (basemap.tileMatrixSet ?? '').trim() || 'GoogleMapsCompatible',
    FORMAT: (basemap.format ?? '').trim() || 'image/png',
    TILEMATRIX: '{level}',
    TILEROW: '{row}',
    TILECOL: '{col}',
  })
  const query = params.toString().replace(/%7B/g, '{').replace(/%7D/g, '}')
  const separator = url.includes('?') ? '&' : '?'
  return new arcgis.WebTileLayer({ id, title, urlTemplate: `${url}${separator}${query}`, subDomains })
}

/**
 * Resolve a menu id (`vec`, `img`, or `custom:<id>`) into ArcGIS layers.
 * Returns null layers when the basemap is unavailable so callers can fall back.
 */
export function createBasemapLayers(
  arcgis: ArcgisModule,
  config: HostConfig,
  basemapId: string,
  options: TiandituLayerOptions = {},
): TiandituLayers {
  if (basemapId === 'vec' || basemapId === 'img') {
    if (!config.offline.allowOnlineBasemap) return { base: null, annotation: null }
    return createTiandituLayers(arcgis, config.tianditu, { ...options, layer: basemapId })
  }
  const custom = config.basemaps.find(item => `custom:${item.id}` === basemapId)
  if (!custom) return { base: null, annotation: null }
  return { base: createCustomBasemapLayer(arcgis, custom), annotation: null }
}
