import { fromFile } from 'geotiff'
import { PNG } from 'pngjs'
import type { BBox } from '@shared/types'
import { geoError } from '@shared/errors'

/* eslint-disable @typescript-eslint/no-explicit-any */

const ORIGIN = 20037508.342789244

export interface RasterJobInternal {
  id: string
  filePath: string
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
  minZoom: number
  maxZoom: number
  createdAt: number
  cache: Map<string, Buffer>
}

function mercatorToLonLat(x: number, y: number): [number, number] {
  const lon = (x / ORIGIN) * 180
  const lat = ((2 * Math.atan(Math.exp((y / ORIGIN) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
  return [lon, lat]
}

function toUint8(data: ArrayLike<number>): Uint8Array {
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (data instanceof Uint16Array) {
    return Uint8Array.from(data, value => Math.round(value / 257))
  }
  if (data instanceof Int16Array) {
    return Uint8Array.from(data, value => Math.max(0, Math.min(255, Math.round(value / 128 + 128))))
  }
  // Float / Int32: normalise the current window. Fine for visual DEM previews.
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (let index = 0; index < data.length; index += 1) {
    const value = Number(data[index])
    if (!Number.isFinite(value)) continue
    if (value < min) min = value
    if (value > max) max = value
  }
  const span = max - min || 1
  const output = new Uint8Array(data.length)
  for (let index = 0; index < data.length; index += 1) {
    const value = Number(data[index])
    output[index] = Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(((value - min) / span) * 255))) : 0
  }
  return output
}

export async function openRasterJob(filePath: string, jobId: string, maxPixels: number): Promise<RasterJobInternal> {
  let tiff: any
  let image: any
  try {
    tiff = await fromFile(filePath)
    image = await tiff.getImage()
  } catch (error) {
    throw geoError('CONVERT_FAILED', `GeoTIFF 打开失败: ${error instanceof Error ? error.message : String(error)}`)
  }

  const width = image.getWidth() as number
  const height = image.getHeight() as number
  if (width * height > maxPixels) {
    throw geoError('LIMIT_EXCEEDED', `栅格像素数超过限制: ${width * height} > ${maxPixels}`)
  }

  const geoKeys = (image.getGeoKeys?.() ?? {}) as Record<string, number>
  const epsg = Number(geoKeys.ProjectedCSTypeGeoKey ?? geoKeys.GeographicTypeGeoKey ?? 0)
  const missingReference = () =>
    geoError(
      'CONVERT_FAILED',
      '缺少空间参考，无法定位到地图',
      '请提供带 GeoTIFF 地理标签的 TIFF，或先转换为 EPSG:3857 的 COG 后重新加载',
    )

  if (!Number.isFinite(epsg) || epsg <= 0) throw missingReference()

  try {
    const origin = image.getOrigin() as number[]
    const resolution = image.getResolution() as number[]
    if (!origin.every(Number.isFinite) || !resolution.every(Number.isFinite)) throw new Error('invalid affine')
  } catch {
    throw missingReference()
  }

  const is3857 = [3857, 900913, 102100, 102113].includes(epsg)
  const is4326 = [4326, 4490, 4214].includes(epsg)

  if (!is3857 && !is4326) {
    throw geoError(
      'CONVERT_FAILED',
      `不支持的空间参考 EPSG:${epsg}`,
      '请先转换为 EPSG:3857 的 COG 后重新加载',
    )
  }

  const bbox = image.getBoundingBox() as number[]
  if (!Array.isArray(bbox) || bbox.length < 4 || !bbox.every(Number.isFinite)) {
    throw missingReference()
  }
  const [bx0, by0, bx1, by1] = bbox as [number, number, number, number]
  if (
    bx1 <= bx0 ||
    by1 <= by0 ||
    (is4326 && (bx0 < -180.001 || bx1 > 180.001 || by0 < -90.001 || by1 > 90.001)) ||
    (is3857 && Math.max(Math.abs(bx0), Math.abs(bx1), Math.abs(by0), Math.abs(by1)) > ORIGIN * 1.01)
  ) {
    throw missingReference()
  }

  const sourceBbox: BBox = [bx0, by0, bx1, by1]
  const extentWgs84: BBox = is3857
    ? (() => {
        const [lon0, lat0] = mercatorToLonLat(sourceBbox[0], sourceBbox[1])
        const [lon1, lat1] = mercatorToLonLat(sourceBbox[2], sourceBbox[3])
        return [lon0, lat0, lon1, lat1]
      })()
    : sourceBbox

  let nodata: number | undefined
  try {
    const value = image.getGDALNoData()
    nodata = typeof value === 'number' && Number.isFinite(value) ? value : undefined
  } catch {
    nodata = undefined
  }

  return {
    id: jobId,
    filePath,
    image,
    bbox: sourceBbox,
    extentWgs84,
    is3857,
    is4326,
    width,
    height,
    bands: image.getSamplesPerPixel() as number,
    nodata,
    minZoom: 0,
    maxZoom: 18,
    createdAt: Date.now(),
    cache: new Map(),
  }
}

/** Pure-JS PNG encoder (pngjs); keeps the plugin free of native build steps. */
function encodePng(size: number, rgba: Buffer): Buffer {
  const png = new PNG({ width: size, height: size })
  rgba.copy(png.data)
  return PNG.sync.write(png)
}

function transparentPng(size: number): Promise<Buffer> {
  return Promise.resolve(encodePng(size, Buffer.alloc(size * size * 4)))
}

export async function renderRasterTile(job: RasterJobInternal, level: number, col: number, row: number, size = 256): Promise<Buffer> {
  const cacheKey = `${level}/${col}/${row}`
  const cached = job.cache.get(cacheKey)
  if (cached) return cached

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
  if (sx1 < bx0 || sx0 > bx1 || sy1 < by0 || sy0 > by1) {
    const empty = await transparentPng(size)
    job.cache.set(cacheKey, empty)
    return empty
  }

  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
  const px0 = clamp(((sx0 - bx0) / (bx1 - bx0)) * job.width, 0, job.width)
  const px1 = clamp(((sx1 - bx0) / (bx1 - bx0)) * job.width, 0, job.width)
  const py0 = clamp(((by1 - sy1) / (by1 - by0)) * job.height, 0, job.height)
  const py1 = clamp(((by1 - sy0) / (by1 - by0)) * job.height, 0, job.height)

  if (px1 - px0 < 0.5 || py1 - py0 < 0.5) {
    const empty = await transparentPng(size)
    job.cache.set(cacheKey, empty)
    return empty
  }

  let rasters: any
  try {
    rasters = await job.image.readRasters({
      window: [px0, py0, px1, py1],
      width: size,
      height: size,
      interleave: true,
      resampleMethod: 'bilinear',
    })
  } catch (error) {
    throw geoError('TILE_FAILED', `瓦片读取失败: ${error instanceof Error ? error.message : String(error)}`)
  }

  const data: ArrayLike<number> = Array.isArray(rasters) ? rasters[0] : rasters
  const bands = job.bands
  let png: Buffer

  if (bands >= 3) {
    const rgba = Buffer.alloc(size * size * 4)
    for (let index = 0; index < size * size; index += 1) {
      const offset = index * bands
      rgba[index * 4] = toUint8([Number(data[offset])])[0] ?? 0
      rgba[index * 4 + 1] = toUint8([Number(data[offset + 1])])[0] ?? 0
      rgba[index * 4 + 2] = toUint8([Number(data[offset + 2])])[0] ?? 0
      rgba[index * 4 + 3] = bands >= 4 ? (toUint8([Number(data[offset + 3])])[0] ?? 255) : 255
    }
    png = encodePng(size, rgba)
  } else {
    const gray = toUint8(data)
    const rgba = Buffer.alloc(size * size * 4)
    for (let index = 0; index < size * size; index += 1) {
      const value = gray[index] ?? 0
      rgba[index * 4] = value
      rgba[index * 4 + 1] = value
      rgba[index * 4 + 2] = value
      rgba[index * 4 + 3] = job.nodata !== undefined && Number(data[index]) === job.nodata ? 0 : 255
    }
    png = encodePng(size, rgba)
  }

  if (job.cache.size > 512) {
    const first = job.cache.keys().next().value
    if (first !== undefined) job.cache.delete(first)
  }
  job.cache.set(cacheKey, png)
  return png
}
