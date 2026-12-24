import { strFromU8, unzipSync } from 'fflate'
import type {
  CsvOptions,
  GeoLayerDescriptor,
  GeoProbeInput,
  GeoProbeResult,
  SourceType,
} from '@shared/types'
import { geoError } from '@shared/errors'

const ZIP_MAGIC = [0x50, 0x4b]
const TIFF_LE = [0x49, 0x49, 0x2a, 0x00]
const TIFF_BE = [0x4d, 0x4d, 0x00, 0x2a]

function makeId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `geo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  }
}

function hasPrefix(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) return false
  return prefix.every((value, index) => bytes[index] === value)
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && ZIP_MAGIC.includes(bytes[0] ?? -1) && [3, 5, 7].includes(bytes[2] ?? -1)
}

/** Windows 自带压缩工具可能用反斜杠作为 zip 内路径分隔符，统一成斜杠再判断。 */
function normalizeZipEntry(name: string): string {
  return name.replace(/\\/g, '/')
}

function extOf(name: string): string {
  const clean = name.split('?')[0]?.split('#')[0] ?? name
  const dot = clean.lastIndexOf('.')
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : ''
}

function baseName(refPath: string): string {
  const clean = refPath.split('?')[0]?.split('#')[0] ?? refPath
  const raw = clean.split(/[\\/]/).pop() ?? clean
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * 服务根地址的显示名：取服务类型段前一个路径段（.../Hosted/某服务/FeatureServer → 某服务），
 * 中文服务名在 URL 中会被百分号编码，这里解码后返回；无法判断时返回 undefined。
 */
function serviceNameFromUrl(raw: string): string | undefined {
  try {
    const parsed = new URL(raw, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)
    const segments = parsed.pathname
      .split('/')
      .filter(Boolean)
      .map(segment => {
        try {
          return decodeURIComponent(segment)
        } catch {
          return segment
        }
      })
    const idx = segments.findIndex(segment =>
      /^(featureserver|mapserver|imageserver|sceneserver|vectortileserver|wmsserver|wmts|3dtiles(server)?)$/i.test(segment),
    )
    if (idx > 0) return segments[idx - 1]
    if (idx === 0) return undefined
    return segments[segments.length - 1]
  } catch {
    return undefined
  }
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  } catch {
    return ''
  }
}

function parseCsvHeader(text: string): { delimiter: string; fields: string[] } | null {
  const firstLine = text.split(/\r?\n/).find(line => line.trim() !== '')
  if (!firstLine) return null
  const candidate = [',', ';', '\t', '|'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0] ?? ','
  const fields = firstLine
    .split(candidate)
    .map(field => field.trim().replace(/^"|"$/g, '').toLowerCase())
    .filter(Boolean)
  return fields.length > 0 ? { delimiter: candidate, fields } : null
}

function csvOptionsFromFields(fields: string[], delimiter: string): CsvOptions {
  const find = (names: string[]) => fields.find(field => names.includes(field))
  const wktField = find(['wkt', 'geometry', 'geom', 'the_geom', 'shape'])
  if (wktField) return { geometryKind: 'wkt', wktField, delimiter }

  const longitudeField = find(['lon', 'lng', 'long', 'longitude', 'x', 'xcoord', '经度'])
  const latitudeField = find(['lat', 'latitude', 'y', 'ycoord', '纬度'])
  return {
    geometryKind: 'coordinates',
    longitudeField,
    latitudeField,
    delimiter,
  }
}

function detectBytes(bytes: Uint8Array): { sourceType: SourceType; zipEntries?: string[]; csv?: CsvOptions; warning?: string } | null {
  if (hasPrefix(bytes, TIFF_LE) || hasPrefix(bytes, TIFF_BE)) return { sourceType: 'geotiff' }

  if (isZip(bytes)) {
    try {
      const entries = Object.keys(
        unzipSync(bytes, {
          filter: file => {
            const name = normalizeZipEntry(file.name)
            return /\.(shp|dbf|prj|shx|cpg)$/i.test(name) || /\.gdb\//i.test(name)
          },
        }),
      ).map(normalizeZipEntry)
      if (entries.some(name => /\.gdb\//i.test(name))) return { sourceType: 'filegdb', zipEntries: entries }
      if (entries.some(name => /\.shp$/i.test(name))) return { sourceType: 'shapefile', zipEntries: entries }
      return {
        sourceType: 'shapefile',
        zipEntries: entries,
        warning: 'zip 内未发现 .shp 或 .gdb，已按 Shapefile 处理，可能在转换阶段失败',
      }
    } catch {
      return { sourceType: 'shapefile', warning: 'zip 解压失败，按 Shapefile 处理' }
    }
  }

  const text = decodeText(bytes).trimStart()
  if (text.startsWith('{')) {
    try {
      const json = JSON.parse(text) as { type?: string }
      if (json.type === 'FeatureCollection' || json.type === 'Feature' || json.type === 'GeometryCollection') {
        return { sourceType: 'geojson' }
      }
      return { sourceType: 'geojson', warning: `JSON 的 type=${json.type ?? 'unknown'}，不一定是合法 GeoJSON` }
    } catch {
      return { sourceType: 'geojson', warning: 'JSON 解析失败，按 GeoJSON 处理' }
    }
  }

  const header = parseCsvHeader(text)
  if (header) return { sourceType: 'csv', csv: csvOptionsFromFields(header.fields, header.delimiter) }
  return null
}

interface UrlDetection {
  sourceType: SourceType
  confidence: number
  query?: URLSearchParams
  tileScheme?: 'xyz' | 'tms'
  /** 服务里可选的图层名（WMS/WMTS capabilities）。 */
  layers?: string[]
  warning?: string
}

function detectUrl(raw: string): UrlDetection | null {
  let parsed: URL
  try {
    parsed = new URL(raw, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)
  } catch {
    return null
  }
  const path = parsed.pathname.toLowerCase()
  const full = `${path}?${parsed.searchParams.toString()}`.toLowerCase()
  const service = (parsed.searchParams.get('SERVICE') ?? parsed.searchParams.get('service') ?? '').toLowerCase()

  // OGC 优先：`/MapServer/WMSServer` 同时含 `/mapserver`，先按 SERVICE 参数与 WMS/WMTS 端点判断，
  // 否则 WMS 会被误判为 ArcGIS MapServer。
  if (
    service === 'wms' ||
    path.endsWith('/wms') ||
    path.endsWith('/wmsserver') ||
    path.includes('/wms?') ||
    path.includes('/wmsserver?')
  ) {
    return { sourceType: 'wms', confidence: 0.95, query: parsed.searchParams }
  }
  if (
    service === 'wmts' ||
    path.endsWith('/wmts') ||
    path.includes('/wmts?') ||
    path.endsWith('/wmtsserver') ||
    path.endsWith('/wmtscapabilities.xml') ||
    parsed.searchParams.has('TILEMATRIXSET')
  ) {
    return { sourceType: 'wmts', confidence: 0.95, query: parsed.searchParams }
  }
  if (path.endsWith('tileset.json') || full.includes('3dtiles') || full.includes('3d-tiles') || full.includes('tileset.json')) {
    return { sourceType: 'tiles3d', confidence: 0.9, query: parsed.searchParams }
  }
  if (path.includes('/sceneserver')) return { sourceType: 'sceneserver', confidence: 0.98, query: parsed.searchParams }
  if (path.includes('/vectortileserver')) return { sourceType: 'vectortileserver', confidence: 0.98, query: parsed.searchParams }
  if (path.includes('/mapserver')) return { sourceType: 'mapserver', confidence: 0.98, query: parsed.searchParams }
  if (path.includes('/featureserver')) return { sourceType: 'featureserver', confidence: 0.98, query: parsed.searchParams }
  if (path.includes('/imageserver')) return { sourceType: 'imageserver', confidence: 0.98, query: parsed.searchParams }

  const template = `${parsed.pathname}${parsed.search}`.toLowerCase()
  if (/\{(z|x|y|level|col|row|tilematrix|tilerow|tilecol)\}/i.test(template)) {
    const tms = template.includes('{-y}') || template.includes('/tms/') || parsed.searchParams.get('scheme') === 'tms'
    return { sourceType: 'xyz', confidence: 0.9, query: parsed.searchParams, tileScheme: tms ? 'tms' : 'xyz' }
  }

  const ext = extOf(parsed.pathname)
  if (ext === 'geojson') return { sourceType: 'geojson', confidence: 0.95, query: parsed.searchParams }
  if (ext === 'csv') return { sourceType: 'csv', confidence: 0.85, query: parsed.searchParams }
  if (ext === 'zip') return { sourceType: 'shapefile', confidence: 0.6, query: parsed.searchParams, warning: 'zip 可能是 Shapefile 或 FileGDB，需要 Host 检查内部结构' }
  if (ext === 'tif' || ext === 'tiff' || ext === 'cog') return { sourceType: 'geotiff', confidence: 0.9, query: parsed.searchParams }

  return null
}

async function fetchText(url: string, timeoutMs: number): Promise<string | null> {
  if (typeof fetch !== 'function') return null
  const controller = typeof AbortController === 'undefined' ? null : new AbortController()
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const response = await fetch(url, { signal: controller?.signal, headers: { accept: '*/*' } })
    if (!response.ok) return null
    const text = await response.text()
    return text.length > 2_000_000 ? text.slice(0, 2_000_000) : text
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 网络探测：URL 路径无法判断类型时，按响应内容识别 ArcGIS REST / WMS / WMTS。
 * 只在调用方显式传入 fetchUrl 时执行。
 */async function probeServiceUrl(raw: string, timeoutMs: number): Promise<UrlDetection | 'unreachable' | null> {
  let base: URL
  try {
    base = new URL(raw, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)
  } catch {
    return null
  }

  // 先探测 OGC 服务：WMS/WMTS 的 GetCapabilities 响应通常是 XML。
  const capUrl = new URL(base.toString())
  capUrl.searchParams.set('SERVICE', 'WMS')
  capUrl.searchParams.set('REQUEST', 'GetCapabilities')
  capUrl.searchParams.set('VERSION', '1.3.0')
  const caps = await fetchText(capUrl.toString(), timeoutMs)
  if (caps) {
    if (/<WMS_Capabilities|<WMT_MS_Capabilities/i.test(caps)) {
      // 只解析 <Layer> 节点里的 <Name>，避免混入服务名和样式名。
      const layerBlocks = caps.match(/<Layer[^>]*>[\s\S]{0,20000}?<\/Layer>/gi) ?? []
      const names = [
        ...new Set(
          layerBlocks
            .map(block => block.match(/<Name>([^<]+)<\/Name>/i)?.[1]?.trim() ?? '')
            .filter(Boolean),
        ),
      ].slice(0, 100)
      const layer = names[0]
      if (layer) {
        const query = new URLSearchParams()
        query.set('LAYERS', layer)
        return { sourceType: 'wms', confidence: 0.85, query, layers: names }
      }
    }

    // 部分 WMTS 端点忽略 SERVICE=WMS，仍返回 WMTS Capabilities。
    if (/<Capabilities[^>]+xmlns=["']http:\/\/www\.opengis\.net\/wmts/i.test(caps) || /<TileMatrixSet>/.test(caps)) {
      const layerBlocks = caps.match(/<Layer>[\s\S]{0,20000}?<\/Layer>/gi) ?? []
      const names = layerBlocks
        .map(block => block.match(/<ows:Identifier>([^<]+)<\/ows:Identifier>/i)?.[1]?.trim() ?? '')
        .filter(Boolean)
      const layer = names[0]
      if (layer) {
        const query = new URLSearchParams()
        query.set('LAYER', layer)
        return { sourceType: 'wmts', confidence: 0.8, query, layers: names }
      }
    }
  }

  const jsonUrl = new URL(base.toString())
  jsonUrl.searchParams.set('f', 'json')
  const arcgisText = await fetchText(jsonUrl.toString(), timeoutMs)
  if (arcgisText) {
    try {
      const meta = JSON.parse(arcgisText) as { pixelType?: unknown; mapName?: unknown; layers?: unknown; tiles?: unknown; tileInfo?: unknown; type?: unknown }
      if (meta && typeof meta === 'object') {
        if (typeof meta.pixelType === 'string') return { sourceType: 'imageserver', confidence: 0.9 }
        if (typeof meta.mapName === 'string') return { sourceType: 'mapserver', confidence: 0.9 }
        // VectorTileServer 元数据：带 tiles / tileInfo，且不含栅格或地图服务特征。
        if (
          typeof meta.tileInfo === 'object' &&
          meta.tileInfo !== null &&
          (Array.isArray(meta.tiles) || meta.type === 'indexedVector' || meta.type === 'vector')
        ) {
          return { sourceType: 'vectortileserver', confidence: 0.85 }
        }
        if (Array.isArray(meta.layers) && meta.layers.length > 0) {
          return { sourceType: 'featureserver', confidence: 0.8 }
        }
      }
    } catch {
      // 非 JSON，无法识别
    }
  }

  // 两次请求都拿不到任何响应：更可能是跨域限制或网络不可达，而不是格式问题。
  if (caps === null && arcgisText === null) return 'unreachable'
  return null
}

/** Read the ArcGIS service name so layers are not titled with a bare layer id. */
async function fetchArcgisServiceName(raw: string, timeoutMs: number): Promise<string | null> {
  try {
    const parsed = new URL(raw, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)
    const layerId = parsed.pathname.match(/\/(\d+)\/?$/)?.[1]
    if (!layerId) return null
    const metaUrl = new URL(parsed.toString())
    metaUrl.search = ''
    metaUrl.searchParams.set('f', 'json')
    const text = await fetchText(metaUrl.toString(), timeoutMs)
    if (!text) return null
    const meta = JSON.parse(text) as { name?: unknown; mapName?: unknown }
    const serviceName = typeof meta.name === 'string' ? meta.name : typeof meta.mapName === 'string' ? meta.mapName : ''
    return serviceName ? `${serviceName} / ${layerId}` : null
  } catch {
    return null
  }
}

interface ArcgisFeatureSubLayer {
  id: number
  name: string
  geometryType?: string
}

/** 读取 FeatureServer 根元数据，列出全部子图层（保留 URL 中的 token 等 query）。 */
async function fetchArcgisFeatureLayers(
  raw: string,
  timeoutMs: number,
): Promise<{ serviceName?: string; layers: ArcgisFeatureSubLayer[] } | null> {
  try {
    const metaUrl = new URL(raw, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)
    metaUrl.searchParams.set('f', 'json')
    const text = await fetchText(metaUrl.toString(), timeoutMs)
    if (!text) return null
    const meta = JSON.parse(text) as { name?: unknown; serviceName?: unknown; layers?: unknown }
    const layers = Array.isArray(meta.layers)
      ? meta.layers
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .map(item => ({
            id: Number(item.id),
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `Layer ${String(item.id)}`,
            geometryType: typeof item.geometryType === 'string' ? item.geometryType : undefined,
          }))
          .filter(item => Number.isInteger(item.id) && item.id >= 0)
      : []
    if (layers.length === 0) return null
    const serviceName =
      typeof meta.name === 'string' && meta.name.trim()
        ? meta.name.trim()
        : typeof meta.serviceName === 'string' && meta.serviceName.trim()
          ? meta.serviceName.trim()
          : undefined
    return { serviceName, layers }
  } catch {
    return null
  }
}

function buildDescriptor(
  input: GeoProbeInput,
  sourceType: SourceType,
  name: string,
  extra: {
    csv?: CsvOptions
    zipEntries?: string[]
    url?: string
    query?: URLSearchParams
    tileScheme?: 'xyz' | 'tms'
    warning?: string
  },
): GeoLayerDescriptor {
  const descriptor: GeoLayerDescriptor = {
    version: 1,
    id: makeId(),
    sourceType,
    ref: input.ref,
    title: input.hint?.title ?? (name || sourceType),
    crs: input.hint?.crs,
  }

  if (sourceType === 'csv') {
    descriptor.csv = extra.csv ?? { geometryKind: 'coordinates' }
  }

  if (sourceType === 'xyz') {
    descriptor.xyz = { tileScheme: extra.tileScheme ?? 'xyz' }
  }

  if (sourceType === 'wms') {
    const layers = (extra.query?.get('LAYERS') ?? extra.query?.get('layers') ?? '')
      .split(',')
      .map(item => item.trim())
      .filter(Boolean)
    descriptor.wms = {
      layers,
      version: (extra.query?.get('VERSION') ?? extra.query?.get('version') ?? '1.3.0') as '1.1.1' | '1.3.0',
      transparent: true,
    }
  }

  if (sourceType === 'wmts') {
    descriptor.wmts = {
      layer: extra.query?.get('LAYER') ?? extra.query?.get('layer') ?? '',
      style: extra.query?.get('STYLE') ?? extra.query?.get('style') ?? undefined,
      tileMatrixSet: extra.query?.get('TILEMATRIXSET') ?? extra.query?.get('TileMatrixSet') ?? undefined,
      serviceMode: extra.url?.includes('{TileMatrix}') ? 'RESTful' : 'KVP',
    }
  }

  if (sourceType === 'mapserver' || sourceType === 'featureserver' || sourceType === 'imageserver' || sourceType === 'sceneserver') {
    const layerId = extra.url?.match(/\/(\d+)\/?$/)?.[1]
    descriptor.arcgis = { layerId: layerId ? Number(layerId) : undefined }
  }

  if (sourceType === 'tiles3d' && extra.url && extra.url.includes('tileset.json')) {
    descriptor.tiles3d = { tilesetUrl: extra.url }
  }

  return descriptor
}

/**
 * Palm-sized probe: extension/magic/zip structure for files, regex + optional
 * service metadata for URLs. Never throws; failures are returned as GeoError.
 */
export async function geoProbe(input: GeoProbeInput): Promise<GeoProbeResult> {
  const warnings: string[] = []
  try {
    if (!input?.ref || typeof input.ref !== 'object') {
      return { ok: false, confidence: 0, warnings, error: geoError('INVALID_REF', '缺少 ref') }
    }

    const ref = input.ref
    const refName = 'name' in ref ? ref.name : undefined
    const baseNameOrService =
      ref.kind === 'url' || ref.kind === 'hostAsset' ? serviceNameFromUrl(ref.url) ?? baseName(ref.url) : baseName(ref.kind === 'workspacePath' ? ref.path : ref.kind === 'attachment' ? ref.attachmentId : 'data')
    const name =
      input.fileName ??
      refName ??
      baseNameOrService ??
      'data'

    let detected: { sourceType: SourceType; csv?: CsvOptions; zipEntries?: string[]; warning?: string } | null = null

    // 解压后的 .shp 是二进制，先按扩展名识别，避免被误判为 CSV；
    // 上传仍只接受 zip，因此只对工作区/附件生效。
    const nameExt = extOf(name)
    if (nameExt === 'shp' && (ref.kind === 'workspacePath' || ref.kind === 'attachment')) {
      detected = { sourceType: 'shapefile' }
    } else if (input.bytes && input.bytes.length > 0) {
      detected = detectBytes(input.bytes)
    }

    if (!detected) {
      if (ref.kind === 'url' || ref.kind === 'hostAsset') {
        const networkError = (): GeoProbeResult => ({
          ok: false,
          confidence: 0,
          warnings,
          error: geoError(
            'NETWORK_ERROR',
            '无法访问该地址（可能是跨域限制或网络不可用）',
            '请确认地址可直接在浏览器打开，或改用支持 CORS 的服务',
          ),
        })

        let urlDetected = detectUrl(ref.url)

        // 路径已识别为 WMS/WMTS 但没带图层名时，仍需读取 capabilities
        // 才能得到图层列表（也用于前端多图层选择）。
        const needsLayerList =
          urlDetected !== null &&
          ((urlDetected.sourceType === 'wms' &&
            !(urlDetected.query?.get('LAYERS') ?? urlDetected.query?.get('layers'))) ||
            (urlDetected.sourceType === 'wmts' &&
              !(urlDetected.query?.get('LAYER') ?? urlDetected.query?.get('layer')) &&
              !/\{TileMatrix\}/i.test(ref.url)))
        if (needsLayerList && input.fetchUrl) {
          const enriched = await probeServiceUrl(ref.url, input.timeoutMs ?? 15000)
          if (enriched === 'unreachable') return networkError()
          if (enriched) urlDetected = enriched
        }

        if (!urlDetected && input.fetchUrl) {
          const probed = await probeServiceUrl(ref.url, input.timeoutMs ?? 15000)
          if (probed === 'unreachable') return networkError()
          urlDetected = probed
        }

        if (urlDetected) {
          let resolvedName = name
          let featureLayers: ArcgisFeatureSubLayer[] | undefined
          if (urlDetected.sourceType === 'featureserver' && input.fetchUrl) {
            const info = await fetchArcgisFeatureLayers(ref.url, input.timeoutMs ?? 15000)
            if (info) {
              featureLayers = info.layers
              if (info.serviceName) resolvedName = info.serviceName
            }
          }
          if (
            input.fetchUrl &&
            (urlDetected.sourceType === 'mapserver' ||
              urlDetected.sourceType === 'imageserver' ||
              urlDetected.sourceType === 'sceneserver' ||
              urlDetected.sourceType === 'vectortileserver')
          ) {
            const serviceName = await fetchArcgisServiceName(ref.url, input.timeoutMs ?? 15000)
            if (serviceName) resolvedName = serviceName
          }
          const descriptor = buildDescriptor(input, urlDetected.sourceType, resolvedName, {
            url: ref.url,
            query: urlDetected.query,
            tileScheme: urlDetected.tileScheme,
            warning: urlDetected.warning,
          })
          const multiFeatureLayers =
            Boolean(featureLayers && featureLayers.length > 1 && descriptor.arcgis?.layerId === undefined)
          if (multiFeatureLayers) {
            // 保存 id ↔ name 映射，供用户多选后按 layerId 生成独立 descriptor。
            descriptor.metadata = { ...(descriptor.metadata ?? {}), arcgisLayers: featureLayers }
          }
          if (urlDetected.warning) warnings.push(urlDetected.warning)
          const isLayerService = urlDetected.sourceType === 'wms' || urlDetected.sourceType === 'wmts'
          const options: GeoProbeResult['options'] =
            isLayerService && (urlDetected.layers?.length ?? 0) > 1
              ? { kind: urlDetected.sourceType as 'wms' | 'wmts', layers: urlDetected.layers! }
              : multiFeatureLayers
                ? { kind: 'featureserver', layers: featureLayers!.map(layer => layer.name) }
                : undefined
          return {
            ok: true,
            sourceType: urlDetected.sourceType,
            confidence: urlDetected.confidence,
            descriptor,
            options,
            details: { fileName: name, url: ref.url },
            warnings,
          }
        }
      }

      const ext = extOf(name)
      const map: Record<string, SourceType> = {
        geojson: 'geojson',
        zip: 'shapefile',
        gdb: 'filegdb',
        csv: 'csv',
        shp: 'shapefile',
        tif: 'geotiff',
        tiff: 'geotiff',
        cog: 'geotiff',
      }
      // 单独的 .shp 只在工作区/附件中加载，上传仍要求 zip（同名 .dbf/.prj 由宿主补齐）。
      const sourceType =
        input.hint?.sourceType ??
        (ext === 'shp' && ref.kind !== 'workspacePath' && ref.kind !== 'attachment' ? undefined : map[ext])
      if (sourceType) {
        if (ext === 'zip') warnings.push('zip 内是 Shapefile 还是 FileGDB 需要 Host 解压确认')
        const descriptor = buildDescriptor(input, sourceType, name, {})
        return {
          ok: true,
          sourceType,
          confidence: 0.65,
          descriptor,
          details: { fileName: name, url: ref.kind === 'url' || ref.kind === 'hostAsset' ? ref.url : undefined },
          warnings,
        }
      }
    }

    if (detected) {
      if (detected.warning) warnings.push(detected.warning)
      const descriptor = buildDescriptor(input, detected.sourceType, name, {
        csv: detected.csv,
        zipEntries: detected.zipEntries,
      })
      return {
        ok: true,
        sourceType: detected.sourceType,
        confidence: 0.95,
        descriptor,
        details: { fileName: name, zipEntries: detected.zipEntries },
        warnings,
      }
    }

    return {
      ok: false,
      confidence: 0,
      warnings,
      error: geoError('UNSUPPORTED_FORMAT', `无法识别格式: ${name}`, '支持 GeoJSON/Shapefile/FileGDB/CSV/GeoTIFF/XYZ/WMS/WMTS/3D Tiles/ArcGIS REST'),
    }
  } catch (error) {
    return {
      ok: false,
      confidence: 0,
      warnings,
      error: geoError('UNSUPPORTED_FORMAT', error instanceof Error ? error.message : String(error)),
    }
  }
}
