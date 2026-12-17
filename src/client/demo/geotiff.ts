/**
 * Browser-side GeoTIFF decoding and tile rendering for the standalone demo.
 *
 * Mirrors the host's `src/host/tiles/geotiff-tiles.ts` algorithm with two
 * browser substitutions: geotiff.js reads ranges from an in-memory ArrayBuffer
 * instead of a file, and tiles are drawn onto canvases instead of PNG buffers.
 * Limitations are the same as the host: EPSG:3857 / 4326 / 4490 / 4214 only,
 * no .tfw / .prj sidecars (the browser only receives the single file).
 */
import { fromArrayBuffer } from 'geotiff'
import { geoError } from '@shared/errors'
import type { BBox } from '@shared/types'
import { registerDemoRaster, type DemoElevationTile, type DemoRasterSource } from '../map/demoRaster'

/* eslint-disable @typescript-eslint/no-explicit-any */

const ORIGIN = 20037508.342789244
const TILE_SIZE = 256

export interface DecodeDemoRasterOptions {
  /** Registry id; usually `demo-raster:<uploadId>|<role>|<bands>`. */
  id: string
  role: 'imagery' | 'elevation'
  verticalUnit: 'meter' | 'foot'
  bands?: number[]
  nodata?: number
  colorRamp?: string[]
  maxPixels: number
}

export interface DecodedDemoRaster {
  extentWgs84: BBox
  minZoom: number
  maxZoom: number
  warnings: string[]
}

interface DemoRasterInternal {
  image: any
  bbox: BBox
  is3857: boolean
  width: number
  height: number
  bands: number
  samples?: number[]
  nodata?: number
  role: 'imagery' | 'elevation'
  verticalUnit: 'meter' | 'foot'
  colorRamp?: Array<[number, number, number]>
  /** Global 2%–98% value range for single-band rendering. */
  range: [number, number]
  cache: Map<string, HTMLCanvasElement>
}

function mercatorToLonLat(x: number, y: number): [number, number] {
  const lon = (x / ORIGIN) * 180
  const lat = ((2 * Math.atan(Math.exp((y / ORIGIN) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
  return [lon, lat]
}

function parseColorRamp(ramp?: string[]): Array<[number, number, number]> | undefined {
  if (!ramp || ramp.length === 0) return undefined
  const colors: Array<[number, number, number]> = []
  for (const item of ramp) {
    const match = /^#?([0-9a-f]{6})$/i.exec(item.trim())
    if (!match) continue
    const value = Number.parseInt(match[1]!, 16)
    colors.push([(value >> 16) & 255, (value >> 8) & 255, value & 255])
  }
  return colors.length > 0 ? colors : undefined
}

/** Convert one decoded sample to 0–255 according to its typed-array storage. */
function sampleToUint8(data: ArrayLike<number>, index: number): number {
  const value = Number(data[index])
  if (!Number.isFinite(value)) return 0
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) return value
  if (data instanceof Uint16Array) return Math.round(value / 257)
  if (data instanceof Int16Array) return Math.max(0, Math.min(255, Math.round(value / 128 + 128)))
  return Math.max(0, Math.min(255, Math.round(value)))
}

function makeCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  return canvas
}

async function readRasterWindow(
  job: DemoRasterInternal,
  level: number,
  col: number,
  row: number,
  size: number,
  resampleMethod: 'bilinear' | 'nearest',
): Promise<ArrayLike<number> | null> {
  const tileSpan = (2 * ORIGIN) / 2 ** level
  const minX = -ORIGIN + col * tileSpan
  const maxX = minX + tileSpan
  const maxY = ORIGIN - row * tileSpan
  const minY = maxY - tileSpan

  let sx0: number
  let sy0: number
  let sx1: number
  let sy1: number
  if (job.is3857) {
    sx0 = minX
    sy0 = minY
    sx1 = maxX
    sy1 = maxY
  } else {
    const [lon0, lat0] = mercatorToLonLat(minX, minY)
    const [lon1, lat1] = mercatorToLonLat(maxX, maxY)
    sx0 = lon0
    sy0 = lat0
    sx1 = lon1
    sy1 = lat1
  }

  const [bx0, by0, bx1, by1] = job.bbox
  if (sx1 < bx0 || sx0 > bx1 || sy1 < by0 || sy0 > by1) return null

  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
  const px0 = clamp(((sx0 - bx0) / (bx1 - bx0)) * job.width, 0, job.width)
  const px1 = clamp(((sx1 - bx0) / (bx1 - bx0)) * job.width, 0, job.width)
  const py0 = clamp(((by1 - sy1) / (by1 - by0)) * job.height, 0, job.height)
  const py1 = clamp(((by1 - sy0) / (by1 - by0)) * job.height, 0, job.height)
  if (px1 - px0 < 0.5 || py1 - py0 < 0.5) return null

  const rasters = await job.image.readRasters({
    window: [Math.round(px0), Math.round(py0), Math.round(px1), Math.round(py1)],
    width: size,
    height: size,
    interleave: true,
    resampleMethod,
    ...(job.samples ? { samples: job.samples.map(band => band - 1) } : {}),
  })
  return Array.isArray(rasters) ? rasters[0] : rasters
}

async function renderTile(job: DemoRasterInternal, level: number, row: number, col: number, size = TILE_SIZE): Promise<HTMLCanvasElement | null> {
  const cacheKey = `${level}/${col}/${row}`
  const cached = job.cache.get(cacheKey)
  if (cached) return cached

  const data = await readRasterWindow(job, level, col, row, size, 'bilinear')
  if (!data) return null

  const canvas = makeCanvas(size)
  const context = canvas.getContext('2d')
  if (!context) return null
  const imageData = context.createImageData(size, size)
  const rgba = imageData.data

  if (job.bands >= 3) {
    for (let index = 0; index < size * size; index += 1) {
      const offset = index * job.bands
      rgba[index * 4] = sampleToUint8(data, offset)
      rgba[index * 4 + 1] = sampleToUint8(data, offset + 1)
      rgba[index * 4 + 2] = sampleToUint8(data, offset + 2)
      rgba[index * 4 + 3] = job.bands >= 4 ? sampleToUint8(data, offset + 3) : 255
    }
  } else {
    const stops: Array<[number, number, number]> = job.colorRamp ?? [
      [43, 131, 186],
      [171, 221, 164],
      [255, 255, 191],
      [253, 174, 97],
      [215, 25, 28],
    ]
    const gray = job.role === 'elevation' && !job.colorRamp
    const [lowRange, highRange] = job.range
    const span = highRange - lowRange || 1
    for (let index = 0; index < size * size; index += 1) {
      const raw = Number(data[index])
      const invalid = !Number.isFinite(raw) || (job.nodata !== undefined && raw === job.nodata)
      if (!invalid) {
        const t = Math.max(0, Math.min(1, (raw - lowRange) / span))
        if (gray) {
          const value = Math.round(t * 255)
          rgba[index * 4] = value
          rgba[index * 4 + 1] = value
          rgba[index * 4 + 2] = value
        } else {
          const position = t * (stops.length - 1)
          const lower = Math.max(0, Math.min(stops.length - 1, Math.floor(position)))
          const upper = Math.min(stops.length - 1, lower + 1)
          const ratio = position - lower
          const low = stops[lower]!
          const high = stops[upper]!
          rgba[index * 4] = Math.round(low[0] * (1 - ratio) + high[0] * ratio)
          rgba[index * 4 + 1] = Math.round(low[1] * (1 - ratio) + high[1] * ratio)
          rgba[index * 4 + 2] = Math.round(low[2] * (1 - ratio) + high[2] * ratio)
        }
        rgba[index * 4 + 3] = 255
      } else {
        rgba[index * 4 + 3] = 0
      }
    }
  }

  context.putImageData(imageData, 0, 0)
  if (job.cache.size > 256) {
    const first = job.cache.keys().next().value
    if (first !== undefined) job.cache.delete(first)
  }
  job.cache.set(cacheKey, canvas)
  return canvas
}

async function elevationTile(job: DemoRasterInternal, level: number, row: number, col: number, size = TILE_SIZE): Promise<DemoElevationTile> {
  const noDataValue = job.nodata ?? -9999
  const scale = job.verticalUnit === 'foot' ? 0.3048 : 1
  const values = new Array<number>(size * size).fill(noDataValue)
  const data = await readRasterWindow(job, level, col, row, size, 'nearest').catch(() => null)
  if (data) {
    const stride = job.bands
    for (let index = 0; index < size * size; index += 1) {
      const raw = Number(data[index * stride])
      if (!Number.isFinite(raw) || (job.nodata !== undefined && raw === job.nodata)) continue
      values[index] = raw * scale
    }
  }
  return { values, width: size, height: size, noDataValue }
}

function makeSource(job: DemoRasterInternal, extentWgs84: BBox): DemoRasterSource {
  return {
    extentWgs84: extentWgs84 as [number, number, number, number],
    renderTile: (level, row, col, size) => renderTile(job, level, row, col, size ?? TILE_SIZE),
    elevationTile: (level, row, col, size) => elevationTile(job, level, row, col, size ?? TILE_SIZE),
  }
}

/**
 * Decode a GeoTIFF entirely in the browser, register its tile source, and
 * return the metadata needed to build a descriptor (extent / zoom range).
 */
export async function decodeDemoGeoTiff(bytes: Uint8Array, options: DecodeDemoRasterOptions): Promise<DecodedDemoRaster> {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  let tiff: any
  let image: any
  try {
    tiff = await fromArrayBuffer(buffer as ArrayBuffer)
    image = await tiff.getImage()
  } catch (error) {
    throw geoError(
      'CONVERT_FAILED',
      `GeoTIFF 打开失败: ${error instanceof Error ? error.message : String(error)}`,
      '请确认文件是合法的 GeoTIFF / COG',
    )
  }

  try {
    const width = image.getWidth() as number
    const height = image.getHeight() as number
    if (width * height > options.maxPixels) {
      throw geoError(
        'LIMIT_EXCEEDED',
        `栅格像素数超过限制: ${width * height} > ${options.maxPixels}`,
        '演示模式建议使用较小的 GeoTIFF，或改用 DSH 插件',
      )
    }

    const geoKeys = (image.getGeoKeys?.() ?? {}) as Record<string, number>
    let epsg = Number(geoKeys.ProjectedCSTypeGeoKey ?? geoKeys.GeographicTypeGeoKey ?? 0)

    let origin: number[] | null = null
    let resolution: number[] | null = null
    try {
      origin = image.getOrigin() as number[] | null
      resolution = image.getResolution() as number[] | null
    } catch {
      origin = null
      resolution = null
    }

    if (!Number.isFinite(epsg) || epsg <= 0 || !origin || !resolution) {
      throw geoError(
        'CONVERT_FAILED',
        '缺少空间参考：该 GeoTIFF 文件头没有完整的 GeoKeys（EPSG 或仿射变换）',
        '请使用带地理标签的 GeoTIFF；同目录 .tfw / .prj 侧车文件仅 DSH 插件支持',
      )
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

    const [ox, oy] = origin as [number, number]
    const [sx, sy] = resolution as [number, number]
    const pxMin = ox - sx / 2
    const pyMax = oy - sy / 2
    const pxMax = pxMin + sx * width
    const pyMin = pyMax + sy * height
    const bbox: BBox = [
      Math.min(pxMin, pxMax),
      Math.min(pyMin, pyMax),
      Math.max(pxMin, pxMax),
      Math.max(pyMin, pyMax),
    ]
    if (
      bbox[2] <= bbox[0] ||
      bbox[3] <= bbox[1] ||
      (is4326 && (bbox[0] < -180.001 || bbox[2] > 180.001 || bbox[1] < -90.001 || bbox[3] > 90.001)) ||
      (is3857 && Math.max(Math.abs(bbox[0]), Math.abs(bbox[2]), Math.abs(bbox[1]), Math.abs(bbox[3])) > ORIGIN * 1.01)
    ) {
      throw geoError('CONVERT_FAILED', '计算出的边界范围异常，坐标参考或仿射变换可能有误')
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

    const sampleCount = Number(image.getSamplesPerPixel?.() ?? 1)
    const samples =
      options.bands && options.bands.length > 0
        ? options.bands.filter(band => Number.isInteger(band) && band >= 1 && band <= sampleCount)
        : undefined
    if (options.bands && options.bands.length > 0 && (!samples || samples.length === 0)) {
      throw geoError('INVALID_REF', `波段超出范围：该影像仅有 ${sampleCount} 个波段`)
    }
    const bands = samples ? samples.length : sampleCount

    // Global 2%–98% stretch range: one shared colour ramp across all tiles.
    let range: [number, number] = [0, 1]
    if (bands === 1) {
      try {
        const raster = await image.readRasters({
          width: 64,
          height: 64,
          samples: [samples ? samples[0]! - 1 : 0],
          interleave: true,
          resampleMethod: 'nearest',
        })
        const values: number[] = []
        const data: ArrayLike<number> = Array.isArray(raster) ? raster[0] : raster
        for (let index = 0; index < data.length; index += 1) {
          const value = Number(data[index])
          if (!Number.isFinite(value) || (effectiveNodata !== undefined && value === effectiveNodata)) continue
          values.push(value)
        }
        if (values.length > 0) {
          values.sort((a, b) => a - b)
          const low = values[Math.floor((values.length - 1) * 0.02)]!
          const high = values[Math.floor((values.length - 1) * 0.98)]!
          range = low === high ? [low, low + 1] : [low, high]
        }
      } catch {
        // Keep [0, 1]; tiles still render with clamped values.
      }
    }

    const colorRamp = parseColorRamp(options.colorRamp)
    const job: DemoRasterInternal = {
      image,
      bbox,
      is3857,
      width,
      height,
      bands,
      ...(samples ? { samples } : {}),
      nodata: effectiveNodata,
      role: options.role,
      verticalUnit: options.verticalUnit,
      ...(colorRamp ? { colorRamp } : {}),
      range,
      cache: new Map(),
    }
    registerDemoRaster(options.id, makeSource(job, extentWgs84))

    return { extentWgs84, minZoom: 0, maxZoom: 18, warnings: [] }
  } catch (error) {
    try {
      await tiff.close?.()
    } catch {
      // Keep the original error.
    }
    throw error
  }
}
