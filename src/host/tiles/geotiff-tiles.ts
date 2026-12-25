import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fromFile } from 'geotiff'
import { PNG } from 'pngjs'
import type { BBox } from '@shared/types'
import { geoError } from '@shared/errors'
import {
  computeGeoTiffBBox,
  detectAlphaChannel,
  renderElevationValues,
  renderRgbaTilePixels,
  sampleStretchRange,
  type PyramidLevel,
  type RgbTriple,
} from '@shared/rasterWindow'

/* eslint-disable @typescript-eslint/no-explicit-any */

const ORIGIN = 20037508.342789244

export interface RasterJobInternal {
  id: string
  filePath: string
  /** GeoTIFF 文件对象，移除图层时必须 close() 释放 Windows 文件句柄。 */
  tiff: any
  image: any
  /** Raster bounds in the source CRS. */
  bbox: BBox
  /** WGS84 extent used to zoom the map. */
  extentWgs84: BBox
  is3857: boolean
  is4326: boolean
  width: number
  height: number
  bands: number
  nodata?: number
  hasAlpha?: boolean
  pyramid?: PyramidLevel[]
  rasterRole: 'imagery' | 'elevation'
  /** Shared renderer role field. */
  role: 'imagery' | 'elevation'
  verticalUnit: 'meter' | 'foot'
  /** 1-based band selection; undefined means all bands in source order. */
  samples?: number[]
  /** Optional custom colour ramp for single-band rasters. */
  colorRamp?: RgbTriple[]
  /** Caller-provided NoData override. */
  nodataOverride?: number
  /** Global 2%-98% stretch range shared across all tiles. */
  range: [number, number]
  /** 高程拉伸范围（与 range 同步，保留字段以兼容历史引用）。 */
  elevationRange?: [number, number]
  minZoom: number
  maxZoom: number
  createdAt: number
  lastAccessed: number
  cache: Map<string, Buffer>
}

function mercatorToLonLat(x: number, y: number): [number, number] {
  const lon = (x / ORIGIN) * 180
  const lat = ((2 * Math.atan(Math.exp((y / ORIGIN) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
  return [lon, lat]
}

/** 同目录侧车文件（.tfw + .prj）解析结果。 */
interface SidecarGeo {
  /** 仿射变换（originX, originY, 0, scaleX, scaleY, 0）——origin 为左上角像元中心。 */
  origin?: [number, number, number]
  resolution?: [number, number, number]
  /** WKT 字符串（来自 .prj）。 */
  wkt?: string
}

/** 尝试读取同目录的世界文件（.tfw / .wld）和投影文件（.prj）。 */
async function tryReadSidecar(filePath: string): Promise<SidecarGeo> {
  const dir = path.dirname(filePath)
  const base = path.basename(filePath, path.extname(filePath))
  const result: SidecarGeo = {}

  for (const ext of ['.tfw', '.TFW', '.wld', '.WLD']) {
    const tfwPath = path.join(dir, `${base}${ext}`)
    try {
      const text = await fs.readFile(tfwPath, 'utf8')
      const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      if (lines.length >= 6) {
        const scaleX = Number(lines[0])
        const rotY = Number(lines[1])
        const rotX = Number(lines[2])
        const scaleY = Number(lines[3])
        const originX = Number(lines[4])
        const originY = Number(lines[5])
        if ([scaleX, rotY, rotX, scaleY, originX, originY].every(Number.isFinite)) {
          result.origin = [originX, originY, 0]
          result.resolution = [scaleX, scaleY < 0 ? scaleY : -Math.abs(scaleY), 0]
          break
        }
      }
    } catch {
      // 文件不存在或解析失败 → 试下一个扩展名
    }
  }

  for (const ext of ['.prj', '.PRJ']) {
    const prjPath = path.join(dir, `${base}${ext}`)
    try {
      const text = await fs.readFile(prjPath, 'utf8')
      if (text.trim()) {
        result.wkt = text.trim()
        break
      }
    } catch {
      // 不存在或空 → 试下一个
    }
  }

  return result
}

/**
 * 从 WKT 字符串反查 EPSG 数字。
 * 优先用 proj4 查表；proj4 不认识时 fallback 到 gdal-async（如果可用）。
 */
async function wktToEpsg(wkt: string): Promise<number | null> {
  try {
    const proj4 = (await import('proj4')).default
    const authMatch = /AUTHORITY\s*\(\s*"EPSG"\s*,\s*"(\d+)"\s*\)/i.exec(wkt)
    if (authMatch) return Number(authMatch[1])
    proj4(wkt)
  } catch {
    // proj4 不认识这个 WKT
  }

  try {
    const gdalMod = await import('gdal-async')
    const gdal = gdalMod.default ?? gdalMod
    const srs = gdal.SpatialReference.fromWKT(wkt)
    try {
      const epsg = srs.toEPSG?.()
      if (Number.isFinite(epsg) && epsg > 0) return Number(epsg)
    } catch {
      // 有些版本没有 toEPSG
    }
  } catch {
    // gdal 不可用或解析失败
  }

  return null
}

/** 合并侧车仿射到 TIFF 自身仿射（TIFF 优先，侧车只在 TIFF 没有时补）。 */
function mergeAffine(
  tiffOrigin: number[] | null,
  tiffResolution: number[] | null,
  sidecar: SidecarGeo,
): { origin: number[]; resolution: number[] } | null {
  let origin = tiffOrigin && tiffOrigin.every(Number.isFinite) ? tiffOrigin : sidecar.origin
  let resolution =
    tiffResolution && tiffResolution.every(Number.isFinite) ? tiffResolution : sidecar.resolution

  if (origin && origin.length < 3) origin = [...origin, 0]
  if (resolution && resolution.length < 3) resolution = [...resolution, 0]

  if (origin && resolution && origin.every(Number.isFinite) && resolution.every(Number.isFinite)) {
    return { origin: origin as number[], resolution: resolution as number[] }
  }
  return null
}

export interface RasterJobOptions {
  /** 1-based band list. */
  bands?: number[]
  nodata?: number
  colorRamp?: string[]
}

export async function openRasterJob(
  filePath: string,
  jobId: string,
  maxPixels: number,
  rasterRole: 'imagery' | 'elevation' = 'imagery',
  verticalUnit: 'meter' | 'foot' = 'meter',
  options: RasterJobOptions = {},
): Promise<RasterJobInternal> {
  let tiff: any
  let image: any
  try {
    tiff = await fromFile(filePath)
    image = await tiff.getImage()
  } catch (error) {
    throw geoError('CONVERT_FAILED', `GeoTIFF 打开失败: ${error instanceof Error ? error.message : String(error)}`)
  }

  try {
    const width = image.getWidth() as number
    const height = image.getHeight() as number
    if (width * height > maxPixels) {
      throw geoError('LIMIT_EXCEEDED', `栅格像素数超过限制: ${width * height} > ${maxPixels}`)
    }

    const geoKeys = (image.getGeoKeys?.() ?? {}) as Record<string, number>
    let epsg = Number(geoKeys.ProjectedCSTypeGeoKey ?? geoKeys.GeographicTypeGeoKey ?? 0)
    const missingReference = (detail?: string) =>
      geoError(
        'CONVERT_FAILED',
        detail ?? '缺少空间参考，无法定位到地图',
        '请提供带 GeoTIFF 地理标签的 TIFF，或同目录配套 .tfw + .prj 侧车文件，或先转换为 EPSG:3857 的 COG',
      )

    let affine: { origin: number[]; resolution: number[] } | null = null
    let usedSidecarAffine = false
    try {
      const tiffOrigin = image.getOrigin() as number[] | null
      const tiffResolution = image.getResolution() as number[] | null
      affine = mergeAffine(tiffOrigin, tiffResolution, {})
    } catch {
      affine = null
    }

    let sidecarRead = false
    if (!Number.isFinite(epsg) || epsg <= 0 || affine === null) {
      sidecarRead = true
      const sidecar = await tryReadSidecar(filePath)
      if (!affine) {
        affine = mergeAffine(null, null, sidecar)
        if (affine) usedSidecarAffine = true
      }
      if ((!Number.isFinite(epsg) || epsg <= 0) && sidecar.wkt) {
        const wktEpsg = await wktToEpsg(sidecar.wkt)
        if (wktEpsg) epsg = wktEpsg
      }
    }

    if (!Number.isFinite(epsg) || epsg <= 0) {
      if (sidecarRead) {
        const dir = path.dirname(filePath)
        throw missingReference(
          `缺少坐标参考系统（CRS）：该 TIFF 文件头没有 GeoKeys，同目录也没有能反推 EPSG 的 .prj 文件。请在 ${dir} 目录下放置同名 .prj 投影文件。`,
        )
      }
      throw missingReference()
    }

    if (!affine) {
      if (sidecarRead) {
        const dir = path.dirname(filePath)
        throw missingReference(
          `缺少仿射变换：该 TIFF 既没有内嵌 ModelPixelScale/ModelTiepoint，同目录也没有 .tfw / .wld 世界文件。请在 ${dir} 目录下放置同名 .tfw 文件。`,
        )
      }
      throw missingReference('TIFF 文件头没有地理标签（GeoKeys），也没有可读取的仿射变换')
    }

    const is3857 = [3857, 900913, 102100, 102113].includes(epsg)
    const is4326 = [4326, 4490, 4214].includes(epsg)

    if (!is3857 && !is4326) {
      throw geoError(
        'CONVERT_FAILED',
        `不支持的空间参考 EPSG:${epsg}`,
        '当前只支持 EPSG:3857 / 4326 / 4490 / 4214，请先转换为 EPSG:3857 的 COG 后重新加载',
      )
    }

    // geotiff.js 的 resolution[1] 已是负值（北向上），PixelIsPoint 或 .tfw 世界文件
    // 的 origin 是左上角像元中心，需向外扩半个像元得到外边界。
    const pixelIsArea = !usedSidecarAffine && geoKeys.GTRasterTypeGeoKey !== 2
    const bbox: BBox = computeGeoTiffBBox(affine.origin, affine.resolution, width, height, pixelIsArea)

    if (
      bbox[2] <= bbox[0] ||
      bbox[3] <= bbox[1] ||
      (is4326 && (bbox[0] < -180.001 || bbox[2] > 180.001 || bbox[1] < -90.001 || bbox[3] > 90.001)) ||
      (is3857 && Math.max(Math.abs(bbox[0]), Math.abs(bbox[2]), Math.abs(bbox[1]), Math.abs(bbox[3])) > ORIGIN * 1.01)
    ) {
      throw missingReference('计算出的边界范围异常，坐标参考或仿射变换可能有误')
    }

    const extentWgs84: BBox = is3857
      ? (() => {
          const [lon0, lat0] = mercatorToLonLat(bbox[0], bbox[1])
          const [lon1, lat1] = mercatorToLonLat(bbox[2], bbox[3])
          return [lon0, lat0, lon1, lat1]
        })()
      : bbox

    let nodata: number | undefined
    try {
      const value = image.getGDALNoData()
      nodata = typeof value === 'number' && Number.isFinite(value) ? value : undefined
    } catch {
      nodata = undefined
    }
    const effectiveNodata = options.nodata !== undefined ? options.nodata : nodata
    const sampleCount = image.getSamplesPerPixel() as number
    const samples =
      options.bands && options.bands.length > 0
        ? options.bands.filter(band => Number.isInteger(band) && band >= 1 && band <= sampleCount)
        : undefined
    if (options.bands && options.bands.length > 0 && (!samples || samples.length === 0)) {
      throw geoError('INVALID_REF', `波段超出范围：该影像仅有 ${sampleCount} 个波段`)
    }
    const bands = samples ? samples.length : sampleCount

    const range: [number, number] = bands === 1
      ? await sampleStretchRange(image, samples ? samples[0]! - 1 : 0, effectiveNodata)
      : [0, 1]

    const pyramid: PyramidLevel[] = [{ image, width, height }]
    try {
      const imageCount = Number(await tiff.getImageCount())
      for (let index = 1; index < imageCount; index += 1) {
        try {
          const ov = await tiff.getImage(index)
          const fd = (ov.getFileDirectory?.() ?? {}) as Record<string, number>
          const isOverview = (Number(fd.NewSubfileType ?? 0) & 1) === 1 || Number(fd.SubfileType ?? 0) === 2
          const ow = Number(ov.getWidth())
          const oh = Number(ov.getHeight())
          if (!Number.isFinite(ow) || !Number.isFinite(oh) || ow >= width || oh < 1) continue
          const ovKeys = (ov.getGeoKeys?.() ?? {}) as Record<string, number>
          const ovEpsg = Number(ovKeys.ProjectedCSTypeGeoKey ?? ovKeys.GeographicTypeGeoKey ?? 0)
          const sameAspect = oh > 0 && Math.abs(ow / oh / (width / height) - 1) < 0.03
          if ((isOverview || sameAspect) && (ovEpsg === 0 || ovEpsg === epsg)) {
            pyramid.push({ image: ov, width: ow, height: oh })
          }
        } catch {
          // 跳过无法读取的 overview 层
        }
      }
      pyramid.sort((a, b) => b.width - a.width)
    } catch {
      // 仅使用主图
    }

    const hasAlpha = await detectAlphaChannel(image, sampleCount, bands, samples)

    return {
      id: jobId,
      filePath,
      tiff,
      image,
      bbox,
      extentWgs84,
      is3857,
      is4326,
      width,
      height,
      bands,
      nodata: effectiveNodata,
      hasAlpha,
      pyramid,
      rasterRole,
      role: rasterRole,
      verticalUnit,
      ...(samples ? { samples } : {}),
      colorRamp: options.colorRamp && options.colorRamp.length > 0 ? parseColorRamp(options.colorRamp) : undefined,
      ...(options.nodata !== undefined ? { nodataOverride: options.nodata } : {}),
      range,
      elevationRange: range,
      minZoom: 0,
      maxZoom: 18,
      createdAt: Date.now(),
      lastAccessed: Date.now(),
      cache: new Map(),
    }
  } catch (error) {
    try {
      await tiff.close()
    } catch {
      // 保留原始校验错误。
    }
    throw error
  }
}

/** Parse `['#000000', '#ffffff']` into RGB triples; invalid entries are dropped. */
function parseColorRamp(ramp?: string[]): RgbTriple[] | undefined {
  if (!ramp || ramp.length === 0) return undefined
  const colors: RgbTriple[] = []
  for (const item of ramp) {
    const match = /^#?([0-9a-f]{6})$/i.exec(item.trim())
    if (!match) continue
    const value = Number.parseInt(match[1]!, 16)
    colors.push([(value >> 16) & 255, (value >> 8) & 255, value & 255])
  }
  return colors.length > 0 ? colors : undefined
}

/** Pure-JS PNG encoder (pngjs); keeps the plugin free of native build steps. */
function encodePng(size: number, rgba: Uint8ClampedArray): Buffer {
  const png = new PNG({ width: size, height: size })
  png.data.set(rgba)
  return PNG.sync.write(png)
}

export async function transparentPng(size: number): Promise<Buffer> {
  return Promise.resolve(encodePng(size, new Uint8ClampedArray(size * size * 4)))
}

export async function renderRasterTile(job: RasterJobInternal, level: number, col: number, row: number, size = 256): Promise<Buffer> {
  job.lastAccessed = Date.now()
  const cacheKey = `${level}/${col}/${row}`
  const cached = job.cache.get(cacheKey)
  if (cached) return cached

  let png: Buffer
  try {
    const rgba = await renderRgbaTilePixels(job, level, col, row, size)
    png = encodePng(size, rgba)
  } catch (error) {
    throw geoError('TILE_FAILED', `瓦片读取失败: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (job.cache.size > 512) {
    const first = job.cache.keys().next().value
    if (first !== undefined) job.cache.delete(first)
  }
  job.cache.set(cacheKey, png)
  return png
}

function encodeElevationTile(
  size: number,
  noDataValue: number,
  values?: (index: number) => number,
): Buffer {
  // 16 字节头：width UInt32LE、height UInt32LE、noDataValue Float64LE；随后是 Float32LE 高程。
  const output = Buffer.alloc(16 + size * size * 4)
  output.writeUInt32LE(size, 0)
  output.writeUInt32LE(size, 4)
  output.writeDoubleLE(noDataValue, 8)
  for (let index = 0; index < size * size; index += 1) {
    output.writeFloatLE(values ? values(index) : noDataValue, 16 + index * 4)
  }
  return output
}

export function emptyElevationTile(size = 256, noDataValue = -9999): Buffer {
  return encodeElevationTile(size, noDataValue)
}

/** 输出原始数值高程，而不是 PNG 颜色；仅供 BaseElevationLayer.fetchTile 使用。 */
export async function renderElevationTile(
  job: RasterJobInternal,
  level: number,
  col: number,
  row: number,
  size = 256,
): Promise<Buffer> {
  job.lastAccessed = Date.now()
  const cacheKey = `elevation/${level}/${col}/${row}`
  const cached = job.cache.get(cacheKey)
  if (cached) return cached

  const { values, noDataValue } = await renderElevationValues(job, level, col, row, size, job.verticalUnit)
  const output = encodeElevationTile(size, noDataValue, index => values[index] ?? noDataValue)

  if (job.cache.size > 512) {
    const first = job.cache.keys().next().value
    if (first !== undefined) job.cache.delete(first)
  }
  job.cache.set(cacheKey, output)
  return output
}
