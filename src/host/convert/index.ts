import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import proj4 from 'proj4'
import { unzipSync, zipSync } from 'fflate'
import { writeShapefileZip } from './shapefileExport'
import type { Feature, FeatureCollection } from 'geojson'
import type { BBox, GeoError, GeoLayerDescriptor } from '@shared/types'
import type { LayerAttributesResponse, LimitConfig, PrepareResponse } from '@shared/protocol'
import { geoError, toGeoError } from '@shared/errors'
import { materializeRef } from '../resolveRef'
import { TEMP_ROOT, ensureJobDir, newJobId, safeJoin, sanitizeFileName } from '../temp'
import { convertShapefileZip } from './shapefile'
import { convertFileGdb, listFileGdbLayers } from './filegdb'
import { convertCsvToGeoJson } from './csv'
import { loadGdal as loadGdalShared } from './gdal'
import { readFeatureServerAttributes } from './featureServer'
import { openRasterJob, type RasterJobInternal } from '../tiles/geotiff-tiles'

export interface PrepareDeps {
  limits: LimitConfig
  jobs: Map<string, RasterJobInternal>
  maxUploadBytes: number
}

function walkCoordinates(input: any, visit: (x: number, y: number) => void): void {
  if (!Array.isArray(input)) return
  if (typeof input[0] === 'number' && typeof input[1] === 'number') {
    visit(input[0], input[1])
    return
  }
  for (const item of input) walkCoordinates(item, visit)
}

export function computeBbox(features: Feature[]): BBox | undefined {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const feature of features) {
    if (!feature.geometry) continue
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

function posixRelative(fullPath: string): string {
  const relative = path.relative(TEMP_ROOT, fullPath).split(path.sep).join('/')
  return relative
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/')
}

async function writeGeoJson(collection: FeatureCollection): Promise<{ jobId: string; url: string; bbox?: BBox }> {
  const jobId = newJobId()
  const dir = await ensureJobDir(jobId)
  const target = path.join(dir, 'data.geojson')
  await fs.writeFile(target, JSON.stringify(collection), 'utf8')
  return { jobId, url: `/dsh-geo/files/${posixRelative(target)}`, bbox: computeBbox(collection.features) }
}

async function extractGdb(zipPath: string, jobId: string): Promise<string> {
  const bytes = await fs.readFile(zipPath)
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(new Uint8Array(bytes))
  } catch (error) {
    throw geoError('CONVERT_FAILED', `gdb zip 解压失败: ${error instanceof Error ? error.message : String(error)}`)
  }

  // Windows 自带压缩工具可能用反斜杠作为 zip 内路径分隔符。
  const normalizeEntryName = (name: string) => name.replace(/\\/g, '/')
  const gdbEntry = Object.keys(entries).map(normalizeEntryName).find(name => /\.gdb\//i.test(name))
  if (!gdbEntry) throw geoError('CONVERT_FAILED', 'zip 内未找到 .gdb 目录')

  const segments = gdbEntry.split('/')
  const gdbIndex = segments.findIndex(segment => /\.gdb$/i.test(segment))
  if (gdbIndex < 0) throw geoError('CONVERT_FAILED', '无法确定 .gdb 目录名')
  // Preserve any wrapper folder in the zip, e.g. data/roads.gdb/...
  const gdbRelative = segments.slice(0, gdbIndex + 1).join('/')

  const dir = await ensureJobDir(jobId)
  const extractRoot = path.join(dir, 'gdb')
  await fs.mkdir(extractRoot, { recursive: true })

  for (const [rawName, data] of Object.entries(entries)) {
    const name = normalizeEntryName(rawName)
    if (name.endsWith('/')) continue
    const target = safeJoin(extractRoot, name)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, data)
  }

  return safeJoin(extractRoot, gdbRelative)
}

/** 列出 FileGDB 内的要素图层，供前端选择要转换的图层。 */
export async function listGdbLayers(
  descriptor: GeoLayerDescriptor,
  maxUploadBytes: number,
): Promise<string[]> {
  const workspaceGdb =
    descriptor.ref.kind === 'workspacePath' && /\.gdb$/i.test(descriptor.ref.path)
      ? descriptor.ref.path
      : undefined
  const materialized = workspaceGdb
    ? { path: workspaceGdb, fileName: path.basename(workspaceGdb) }
    : await materializeRef(descriptor.ref, maxUploadBytes)
  const isZip = !workspaceGdb && materialized.path.toLowerCase().endsWith('.zip')
  const jobId = newJobId()
  const gdbPath = isZip ? await extractGdb(materialized.path, jobId) : materialized.path
  return listFileGdbLayers(gdbPath)
}

/**
 * 工作区里可能是解压后的 .shp，需要把同目录的 .shx/.dbf/.prj/.cpg 一起打包，
 * 再交给 shpjs 解析；上传仍只接收 zip。
 */
async function readShapefile(inputPath: string): Promise<{ buffer: Uint8Array; warnings: string[] }> {
  if (!/\.shp$/i.test(inputPath)) {
    return { buffer: new Uint8Array(await fs.readFile(inputPath)), warnings: [] }
  }

  const dir = path.dirname(inputPath)
  const base = path.basename(inputPath, path.extname(inputPath)).toLowerCase()
  const names = await fs.readdir(dir)
  const byExtension = new Map(names.map(name => [name.toLowerCase(), name]))
  const files: Record<string, Uint8Array> = {}
  const missing: string[] = []

  for (const ext of ['.shp', '.shx', '.dbf', '.prj', '.cpg']) {
    const actual = byExtension.get(base + ext)
    if (!actual) {
      if (ext === '.dbf' || ext === '.prj') missing.push(ext)
      continue
    }
    files[actual] = new Uint8Array(await fs.readFile(path.join(dir, actual)))
  }

  const warnings: string[] = []
  if (missing.includes('.dbf')) warnings.push('Shapefile 缺少 .dbf，属性表为空')
  if (missing.includes('.prj')) warnings.push('Shapefile 缺少 .prj，无法做坐标系转换，坐标按原值加载')
  return { buffer: zipSync(files), warnings }
}

/** 从 GeoJSON 2008 的 crs 成员或 descriptor.crs 中取出坐标系名称。 */
function geojsonCrsName(value: any): string | undefined {
  const crs = value?.crs
  const name = crs?.properties?.name ?? (typeof crs === 'string' ? crs : undefined)
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : undefined
}

function isWgs84(crs?: string): boolean {
  if (!crs) return true
  const normalized = crs.trim().toLowerCase()
  return /(^|[^0-9])4326([^0-9]|$)/.test(normalized) || /crs:?84/.test(normalized)
}

/** proj4 内置定义有限，遇到 EPSG:4547 这类坐标系时借用 GDAL 生成 proj4 串。 */
async function registerProj4(crs: string): Promise<void> {
  try {
    proj4(crs, 'EPSG:4326', [0, 0])
    return
  } catch {
    // 继续尝试通过 GDAL 补充定义
  }

  const epsg = crs.match(/(\d{4,6})/)?.[1]
  let gdal: any = null
  try {
    gdal = await loadGdalShared()
  } catch {
    gdal = null
  }

  try {
    if (!gdal || !epsg) throw new Error('缺少 GDAL 或 EPSG 编号')
    const definition = gdal.SpatialReference.fromEPSG(Number(epsg)).toProj4?.()
    if (!definition) throw new Error('GDAL 未返回 proj4 定义')
    proj4.defs(`EPSG:${epsg}`, definition)
    proj4(crs, 'EPSG:4326', [0, 0])
  } catch (error) {
    throw geoError(
      'CONVERT_FAILED',
      `无法识别的坐标系 ${crs}：${error instanceof Error ? error.message : String(error)}`,
      '请把数据转换为 EPSG:4326，或安装 gdal-async 以支持该坐标系',
    )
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
  throw geoError('CONVERT_FAILED', 'GeoJSON 结构无效')
}

async function prepareWithHost(
  descriptor: GeoLayerDescriptor,
  deps: PrepareDeps,
): Promise<PrepareResponse> {
  const { limits } = deps

  if (descriptor.sourceType === 'shapefile') {
    const materialized = await materializeRef(descriptor.ref, deps.maxUploadBytes)
    const { buffer, warnings } = await readShapefile(materialized.path)
    const collection = await convertShapefileZip(buffer, limits.maxFeatures)
    const output = await writeGeoJson(collection)
    return {
      ok: true,
      descriptor: {
        ...descriptor,
        sourceType: 'geojson',
        ref: { kind: 'hostAsset', url: output.url },
        bbox: output.bbox ?? descriptor.bbox,
        metadata: { ...descriptor.metadata, convertedFrom: 'shapefile' },
      },
      warnings,
    }
  }

  if (descriptor.sourceType === 'filegdb') {
    // A FileGDB can be a .gdb directory in the workspace or a .zip containing it.
    const workspaceGdb =
      descriptor.ref.kind === 'workspacePath' && /\.gdb$/i.test(descriptor.ref.path)
        ? descriptor.ref.path
        : undefined
    const materialized = workspaceGdb
      ? { path: workspaceGdb, fileName: path.basename(workspaceGdb) }
      : await materializeRef(descriptor.ref, deps.maxUploadBytes)
    const isZip = !workspaceGdb && materialized.path.toLowerCase().endsWith('.zip')
    const jobId = newJobId()
    const gdbPath = isZip ? await extractGdb(materialized.path, jobId) : materialized.path
    const collection = await convertFileGdb(gdbPath, descriptor.filegdb?.layerName, limits.maxFeatures)
    const output = await writeGeoJson(collection)
    return {
      ok: true,
      descriptor: {
        ...descriptor,
        sourceType: 'geojson',
        ref: { kind: 'hostAsset', url: output.url },
        bbox: output.bbox ?? descriptor.bbox,
        metadata: { ...descriptor.metadata, convertedFrom: 'filegdb' },
      },
      warnings: [],
    }
  }

  if (
    descriptor.sourceType === 'csv' &&
    (descriptor.csv?.geometryKind === 'wkt' ||
      descriptor.csv?.hasHeader === false ||
      Boolean(descriptor.csv?.encoding && !/^utf-?8$/i.test(descriptor.csv.encoding)) ||
      !isWgs84(descriptor.crs))
  ) {
    const materialized = await materializeRef(descriptor.ref, deps.maxUploadBytes)
    const bytes = await fs.readFile(materialized.path)
    const text = new TextDecoder(descriptor.csv?.encoding ?? 'utf-8').decode(bytes)
    const sourceCrs = descriptor.crs ?? 'EPSG:4326'
    if (!isWgs84(sourceCrs)) await registerProj4(sourceCrs)
    const collection = convertCsvToGeoJson(
      text,
      descriptor.csv ?? { geometryKind: 'coordinates' },
      limits.maxFeatures,
      sourceCrs,
    )
    const output = await writeGeoJson(collection)
    return {
      ok: true,
      descriptor: {
        ...descriptor,
        sourceType: 'geojson',
        ref: { kind: 'hostAsset', url: output.url },
        bbox: output.bbox ?? descriptor.bbox,
        metadata: { ...descriptor.metadata, convertedFrom: descriptor.csv?.geometryKind === 'wkt' ? 'csv-wkt' : 'csv-coordinates' },
      },
      warnings: isWgs84(sourceCrs) ? [] : [`已从 ${sourceCrs} 动态投影到 WGS84`],
    }
  }

  if (descriptor.sourceType === 'geotiff') {
    const materialized = await materializeRef(descriptor.ref, deps.maxUploadBytes)
    // 同一源文件使用稳定 jobId：reload 或影像/地形同时 prepare 时替换同一条目，
    // 不再产生只能清理最新 UUID、旧文件句柄永久残留的问题。
    // 同文件但不同用途/波段需要独立 job，避免影像与地形互相覆盖。
    const role = descriptor.rasterRole ?? 'imagery'
    const bandKey = descriptor.geotiff?.bands?.join(',') ?? ''
    const jobId = createHash('sha256')
      .update(`${path.resolve(materialized.path)}|${role}|${bandKey}`)
      .digest('hex')
      .slice(0, 32)
    const raster = await openRasterJob(
      materialized.path,
      jobId,
      limits.maxRasterPixels,
      role,
      descriptor.verticalUnit ?? 'meter',
      {
        ...(descriptor.geotiff?.bands ? { bands: descriptor.geotiff.bands } : {}),
        ...(descriptor.geotiff?.nodata !== undefined ? { nodata: descriptor.geotiff.nodata } : {}),
        ...(descriptor.geotiff?.colorRamp ? { colorRamp: descriptor.geotiff.colorRamp } : {}),
      },
    )
    const previous = deps.jobs.get(jobId)
    if (previous && previous.tiff !== raster.tiff) {
      try {
        await previous.tiff?.close?.()
      } catch (error) {
        console.warn(`[dsh-geo-map] 替换 GeoTIFF job 时关闭失败 ${jobId}:`, error)
      }
    }
    deps.jobs.set(jobId, raster)
    const tileTemplate = `/dsh-geo/tiles/${jobId}/{level}/{col}/{row}.png`
    return {
      ok: true,
      descriptor: {
        ...descriptor,
        ref: { kind: 'url', url: tileTemplate },
        bbox: raster.extentWgs84,
        metadata: {
          ...descriptor.metadata,
          tileTemplate,
          jobId,
          minZoom: raster.minZoom,
          maxZoom: raster.maxZoom,
        },
      },
      warnings: [],
    }
  }

  // GeoJSON：本地文件统一规范化；URL/data URI 在声明或检测到非 WGS84 时也进入这里。
  if (
    descriptor.sourceType === 'geojson' &&
    (descriptor.ref.kind === 'workspacePath' ||
      descriptor.ref.kind === 'attachment' ||
      descriptor.ref.kind === 'url' ||
      descriptor.ref.kind === 'dataUri')
  ) {
    const materialized = await materializeRef(descriptor.ref, deps.maxUploadBytes)
    const text = await fs.readFile(materialized.path, 'utf8')
    let parsed: any
    try {
      parsed = JSON.parse(text)
    } catch {
      throw geoError('CONVERT_FAILED', 'GeoJSON 解析失败', '请检查文件是否为合法 JSON')
    }

    const sourceCrs = descriptor.crs ?? geojsonCrsName(parsed)
    const warnings: string[] = []
    let collection = asFeatureCollection(parsed)

    if (!isWgs84(sourceCrs)) {
      await registerProj4(sourceCrs!)
      collection = {
        ...collection,
        features: collection.features.map((feature: Feature) => ({
          ...feature,
          geometry: reprojectGeometry(feature.geometry, sourceCrs!),
        })),
      }
      warnings.push(`已从 ${sourceCrs} 动态投影到 WGS84`)
    }

    const output = await writeGeoJson(collection)
    return {
      ok: true,
      descriptor: {
        ...descriptor,
        ref: { kind: 'hostAsset', url: output.url },
        bbox: output.bbox ?? descriptor.bbox,
      },
      warnings,
    }
  }

  // 本地坐标 CSV：原样提供给浏览器，由 CSVLayer 读取。
  if (descriptor.sourceType === 'csv' && (descriptor.ref.kind === 'workspacePath' || descriptor.ref.kind === 'attachment')) {
    const materialized = await materializeRef(descriptor.ref, deps.maxUploadBytes)
    const jobId = newJobId()
    const dir = await ensureJobDir(jobId)
    const target = path.join(dir, materialized.fileName)
    await fs.copyFile(materialized.path, target)
    return {
      ok: true,
      descriptor: {
        ...descriptor,
        ref: { kind: 'hostAsset', url: `/dsh-geo/files/${posixRelative(target)}` },
      },
      warnings: [],
    }
  }

  return { ok: true, descriptor }
}

export async function prepareDescriptor(descriptor: GeoLayerDescriptor, deps: PrepareDeps): Promise<PrepareResponse> {
  try {
    return await prepareWithHost(descriptor, deps)
  } catch (error) {
    return { ok: false, error: toGeoError(error) }
  }
}

export interface ExportDeps {
  limits: LimitConfig
  maxUploadBytes: number
}

export type ExportFormat = 'geojson' | 'shapefile'

export type ExportResult =
  | { ok: true; url: string; name: string; featureCount: number; bbox?: BBox }
  | { ok: false; error: GeoError }

function toFeatureCollection(value: any): FeatureCollection {
  if (value && typeof value === 'object') {
    if (value.type === 'FeatureCollection' && Array.isArray(value.features)) return value as FeatureCollection
    if (value.type === 'Feature') return { type: 'FeatureCollection', features: [value as Feature] }
    if (typeof value.type === 'string') {
      return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: value }] }
    }
  }
  throw geoError('INVALID_GEOJSON', '文件不是有效的 GeoJSON')
}

function exportBaseName(descriptor: GeoLayerDescriptor): string {
  const ref = descriptor.ref
  let raw: string
  if (ref.kind === 'workspacePath') raw = ref.path
  else if (ref.kind === 'attachment') raw = ref.name ?? ref.attachmentId
  else if (ref.kind === 'dataUri') raw = ref.name ?? 'data'
  else if (ref.kind === 'hostAsset') raw = ref.name ?? ref.url
  else raw = ref.url
  const last = raw.split(/[\\/]/).filter(Boolean).pop() ?? descriptor.sourceType
  const stripped = last.replace(/\.(geojson|json|zip|shp|gdb|csv|txt)$/i, '')
  return stripped || descriptor.sourceType
}

/** Load a vector descriptor as a GeoJSON FeatureCollection (shared by export and attributes). */
async function loadVectorCollection(descriptor: GeoLayerDescriptor, deps: ExportDeps): Promise<FeatureCollection> {
  switch (descriptor.sourceType) {
    case 'geojson': {
      const materialized = await materializeRef(descriptor.ref, deps.maxUploadBytes)
      const text = await fs.readFile(materialized.path, 'utf8')
      return toFeatureCollection(JSON.parse(text))
    }

    case 'csv': {
      const materialized = await materializeRef(descriptor.ref, deps.maxUploadBytes)
      const bytes = await fs.readFile(materialized.path)
      const text = new TextDecoder(descriptor.csv?.encoding ?? 'utf-8').decode(bytes)
      return convertCsvToGeoJson(
        text,
        descriptor.csv ?? { geometryKind: 'coordinates' },
        deps.limits.maxFeatures,
        descriptor.crs ?? 'EPSG:4326',
      )
    }

    case 'shapefile': {
      const materialized = await materializeRef(descriptor.ref, deps.maxUploadBytes)
      const buffer = await fs.readFile(materialized.path)
      return convertShapefileZip(new Uint8Array(buffer), deps.limits.maxFeatures)
    }

    case 'filegdb': {
      const workspaceGdb =
        descriptor.ref.kind === 'workspacePath' && /\.gdb$/i.test(descriptor.ref.path)
          ? descriptor.ref.path
          : undefined
      const materialized = workspaceGdb
        ? { path: workspaceGdb }
        : await materializeRef(descriptor.ref, deps.maxUploadBytes)
      const isZip = !workspaceGdb && materialized.path.toLowerCase().endsWith('.zip')
      const jobId = newJobId()
      const gdbPath = isZip ? await extractGdb(materialized.path, jobId) : materialized.path
      return convertFileGdb(gdbPath, descriptor.filegdb?.layerName, deps.limits.maxFeatures)
    }

    default:
      throw geoError(
        'UNSUPPORTED_FORMAT',
        `${descriptor.sourceType} 不支持读取矢量属性`,
        '仅支持 GeoJSON / CSV / Shapefile / FileGDB；栅格与在线服务请直接使用原始地址',
      )
  }
}

/** Convert any supported vector descriptor into a downloadable GeoJSON or Shapefile. */
export async function exportDescriptor(
  descriptor: GeoLayerDescriptor,
  deps: ExportDeps,
  format: ExportFormat = 'geojson',
): Promise<ExportResult> {
  try {
    if (descriptor.sourceType !== 'geojson' && descriptor.sourceType !== 'csv' && descriptor.sourceType !== 'shapefile' && descriptor.sourceType !== 'filegdb') {
      return {
        ok: false,
        error: geoError(
          'UNSUPPORTED_FORMAT',
          `${descriptor.sourceType} 不支持导出 GeoJSON`,
          '仅支持 GeoJSON / CSV / Shapefile / FileGDB；栅格与在线服务请直接使用原始地址',
        ),
      }
    }
    const collection = await loadVectorCollection(descriptor, deps)

    const jobId = newJobId()
    const dir = await ensureJobDir(jobId)
    const featureCount = collection.features.length
    const bbox = computeBbox(collection.features)
    if (format === 'shapefile') {
      const { zipPath, name } = await writeShapefileZip(collection, exportBaseName(descriptor), dir)
      return { ok: true, url: `/dsh-geo/files/${posixRelative(zipPath)}`, name, featureCount, bbox }
    }
    const name = sanitizeFileName(`${exportBaseName(descriptor)}.geojson`)
    const target = path.join(dir, name)
    await fs.writeFile(target, JSON.stringify(collection), 'utf8')
    return {
      ok: true,
      url: `/dsh-geo/files/${posixRelative(target)}`,
      name,
      featureCount,
      bbox,
    }
  } catch (error) {
    return { ok: false, error: toGeoError(error) }
  }
}

function isVectorDescriptor(descriptor: GeoLayerDescriptor): boolean {
  return (
    descriptor.sourceType === 'geojson' ||
    descriptor.sourceType === 'csv' ||
    descriptor.sourceType === 'shapefile' ||
    descriptor.sourceType === 'filegdb'
  )
}

/** Read attribute columns/rows for a vector descriptor, used by the attribute table. limit 省略或非正数时返回全量。 */
export async function readDescriptorAttributes(
  descriptor: GeoLayerDescriptor,
  deps: ExportDeps,
  limit = 0,
  keyword?: string,
): Promise<LayerAttributesResponse> {
  try {
    if (descriptor.sourceType === 'featureserver') {
      return await readFeatureServerAttributes(descriptor, limit, keyword)
    }
    if (!isVectorDescriptor(descriptor)) {
      return {
        ok: false,
        error: geoError(
          'UNSUPPORTED_FORMAT',
          `${descriptor.sourceType} 不支持属性表`,
          '支持 GeoJSON / CSV / Shapefile / FileGDB 等本地矢量数据与在线 FeatureServer',
        ),
      }
    }
    const collection = await loadVectorCollection(descriptor, deps)
    const columns: string[] = []
    const seen = new Set<string>()
    for (const feature of collection.features) {
      const properties = (feature.properties ?? {}) as Record<string, unknown>
      for (const key of Object.keys(properties)) {
        if (!seen.has(key)) {
          seen.add(key)
          columns.push(key)
        }
      }
    }
    const total = collection.features.length
    const maxRows =
      typeof limit === 'number' && Number.isFinite(limit) && limit > 0
        ? Math.min(Math.floor(limit), total)
        : total
    const rows = collection.features.slice(0, maxRows).map(feature => {
      const properties = (feature.properties ?? {}) as Record<string, unknown>
      const row: Record<string, unknown> = {}
      for (const column of columns) {
        row[column] = properties[column] ?? null
      }
      return row
    })
    return { ok: true, columns, rows, total, truncated: total > maxRows }
  } catch (error) {
    return { ok: false, error: toGeoError(error) }
  }
}
