import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fromFile } from 'geotiff'
import { PNG } from 'pngjs'
import type { BBox } from '@shared/types'
import { geoError } from '@shared/errors'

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
  rasterRole: 'imagery' | 'elevation'
  verticalUnit: 'meter' | 'foot'
  /** 1-based band selection; undefined means all bands in source order. */
  samples?: number[]
  /** Optional custom colour ramp for single-band rasters. */
  colorRamp?: string[]
  /** Caller-provided NoData override. */
  nodataOverride?: number
  /** 全图采样得到的高程拉伸范围，所有瓦片共用，避免逐瓦片色差。 */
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

async function sampleElevationRange(image: any, nodata?: number): Promise<[number, number] | undefined> {
  try {
    const rasters = await image.readRasters({ width: 64, height: 64, samples: [0], interleave: true, resampleMethod: 'nearest' })
    const data: ArrayLike<number> = Array.isArray(rasters) ? rasters[0] : rasters
    const values: number[] = []
    for (let index = 0; index < data.length; index += 1) {
      const value = Number(data[index])
      if (!Number.isFinite(value) || (nodata !== undefined && value === nodata)) continue
      values.push(value)
    }
    if (values.length === 0) return undefined
    values.sort((a, b) => a - b)
    const low = values[Math.floor((values.length - 1) * 0.02)]!
    const high = values[Math.floor((values.length - 1) * 0.98)]!
    return low === high ? [low, low + 1] : [low, high]
  } catch {
    return undefined
  }
}

/** 同目录侧车文件（.tfw + .prj）解析结果。 */
interface SidecarGeo {
  /** 仿射变换（originX, originY, 0, scaleX, scaleY, 0）——和 getOrigin/getResolution 返回值对齐。 */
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

  // .tfw / .wld：6 行 ASCII 仿射矩阵
  //   scaleX
  //   rotationY (shear)
  //   rotationX (shear)
  //   scaleY（通常为负值，y 轴向下）
  //   originX (center of top-left pixel)
  //   originY (center of top-left pixel)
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
          // .tfw 没有 rotation 时用 scaleX/Y 格式，这里统一输出标准 affine
          result.origin = [originX, originY, 0]
          // resolution[1] 必须为负值（y 轴向下）
          result.resolution = [scaleX, scaleY < 0 ? scaleY : -Math.abs(scaleY), 0]
          break
        }
      }
    } catch {
      // 文件不存在或解析失败 → 试下一个扩展名
    }
  }

  // .prj：WKT 字符串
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
 * 拿不到就返回 null（上层应报错）。
 */
async function wktToEpsg(wkt: string): Promise<number | null> {
  // 1) proj4 内置的 defs 里查
  try {
    const proj4 = (await import('proj4')).default
    // 已知的常见 WKT 里直接搜 EPSG 数字（CRS.registry 里有）
    // 先尝试用 ESRI WKT 的 AUTHORITY 标签
    const authMatch = /AUTHORITY\s*\(\s*"EPSG"\s*,\s*"(\d+)"\s*\)/i.exec(wkt)
    if (authMatch) return Number(authMatch[1])

    // proj4 自身可以用 proj4.defs 查，但那需要 WKT → proj4 string 转换
    // 简单的：尝试 proj4(wkt) 是否能构造
    proj4(wkt) // 能构造说明是合法投影，但拿不到 EPSG 数字
  } catch {
    // proj4 不认识这个 WKT
  }

  // 2) gdal-async fallback
  try {
    const gdalMod = await import('gdal-async')
    const gdal = gdalMod.default ?? gdalMod
    const srs = gdal.SpatialReference.fromWKT(wkt)
    // fromEPSG 的反查：先尝试 toEPSG，如果返回有效值就成功
    try {
      const epsg = srs.toEPSG?.()
      if (Number.isFinite(epsg) && epsg > 0) return Number(epsg)
    } catch {
      // 有些版本没有 toEPSG，试 toProj4 + proj4 反查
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

  // origin 需要 3 个分量（x, y, z），resolution 需要 3 个（sx, sy, sz）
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

  // 先试 TIFF 内嵌仿射变换，再试侧车 .tfw
  let affine: { origin: number[]; resolution: number[] } | null = null
  try {
    const tiffOrigin = image.getOrigin() as number[] | null
    const tiffResolution = image.getResolution() as number[] | null
    affine = mergeAffine(tiffOrigin, tiffResolution, {})
  } catch {
    // TIFF 里没有仿射变换 → 后面试侧车
  }

  // GeoKeys 拿不到 EPSG → 尝试 .prj 侧车文件
  let sidecarRead = false
  if (!Number.isFinite(epsg) || epsg <= 0 || affine === null) {
    sidecarRead = true
    const sidecar = await tryReadSidecar(filePath)

    // 仿射变换：TIFF 自身优先，侧车只在 TIFF 没有时补
    if (!affine) affine = mergeAffine(null, null, sidecar)

    // EPSG：GeoKeys 优先，侧车 .prj 只在 GeoKeys 没有时补
    if ((!Number.isFinite(epsg) || epsg <= 0) && sidecar.wkt) {
      const wktEpsg = await wktToEpsg(sidecar.wkt)
      if (wktEpsg) epsg = wktEpsg
    }
  }

  // 最终校验：EPSG 和仿射变换都必须有
  if (!Number.isFinite(epsg) || epsg <= 0) {
    if (sidecarRead) {
      // 已读侧车但还是拿不到 EPSG → 告诉用户缺什么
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

  // bounding box 直接用仿射变换自己算（因为 image.getBoundingBox() 在没有 ModelTransformationTag 时也能算，
  // 但如果用了侧车仿射，需要基于侧车的 origin/resolution 自己算）
  const [ox, oy] = affine.origin as [number, number]
  const [sx, sy] = affine.resolution as [number, number]
  // TIFF 约定：origin 是左上角像元的"中心"坐标，resolution[1] 通常为负（y 向下）
  // 把 origin 转换到左上角像元的"边界"坐标，然后推算四角
  const pxMin = ox - sx / 2
  const pyMax = oy - sy / 2
  const pxMax = pxMin + sx * width
  const pyMin = pyMax + sy * height // sy 为负时这里会是更小的值
  const bbox: [number, number, number, number] = [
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
    throw missingReference('计算出的边界范围异常，坐标参考或仿射变换可能有误')
  }

  const sourceBbox: BBox = bbox as BBox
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
  const effectiveNodata = options.nodata !== undefined ? options.nodata : nodata
  const samples =
    options.bands && options.bands.length > 0
      ? options.bands.filter(band => Number.isInteger(band) && band >= 1 && band <= (image.getSamplesPerPixel() as number))
      : undefined

  return {
    id: jobId,
    filePath,
    tiff,
    image,
    bbox: sourceBbox,
    extentWgs84,
    is3857,
    is4326,
    width,
    height,
    bands: samples ? samples.length : (image.getSamplesPerPixel() as number),
    nodata: effectiveNodata,
    rasterRole,
    verticalUnit,
    ...(samples ? { samples } : {}),
    ...(options.colorRamp && options.colorRamp.length > 0 ? { colorRamp: options.colorRamp } : {}),
    ...(options.nodata !== undefined ? { nodataOverride: options.nodata } : {}),
    elevationRange:
      rasterRole === 'elevation' ? await sampleElevationRange(image, effectiveNodata) : undefined,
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

/** Pure-JS PNG encoder (pngjs); keeps the plugin free of native build steps. */
function encodePng(size: number, rgba: Buffer): Buffer {
  const png = new PNG({ width: size, height: size })
  rgba.copy(png.data)
  return PNG.sync.write(png)
}

export async function transparentPng(size: number): Promise<Buffer> {
  return Promise.resolve(encodePng(size, Buffer.alloc(size * size * 4)))
}

async function readRasterWindow(
  job: RasterJobInternal,
  level: number,
  col: number,
  row: number,
  size: number,
  resampleMethod: 'bilinear' | 'nearest' = 'bilinear',
): Promise<{ data: ArrayLike<number>; bands: number } | null> {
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

  let rasters: any
  try {
    rasters = await job.image.readRasters({
      window: [Math.round(px0), Math.round(py0), Math.round(px1), Math.round(py1)],
      width: size,
      height: size,
      interleave: true,
      resampleMethod,
      // geotiff readRasters uses 0-based sample indexes.
      ...(job.samples ? { samples: job.samples.map(band => band - 1) } : {}),
    })
  } catch (error) {
    throw geoError('TILE_FAILED', `瓦片读取失败: ${error instanceof Error ? error.message : String(error)}`)
  }

  const data: ArrayLike<number> = Array.isArray(rasters) ? rasters[0] : rasters
  return { data, bands: job.bands }
}

export async function renderRasterTile(job: RasterJobInternal, level: number, col: number, row: number, size = 256): Promise<Buffer> {
  job.lastAccessed = Date.now()
  const cacheKey = `${level}/${col}/${row}`
  const cached = job.cache.get(cacheKey)
  if (cached) return cached

  const raster = await readRasterWindow(job, level, col, row, size)
  if (!raster) {
    const empty = await transparentPng(size)
    job.cache.set(cacheKey, empty)
    return empty
  }
  const { data, bands } = raster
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
    const gray = job.rasterRole === 'elevation' && !job.colorRamp ? toUint8(data) : undefined
    const rgba = Buffer.alloc(size * size * 4)
    const range = job.elevationRange ?? [0, 1]
    const customRamp = parseColorRamp(job.colorRamp)
    const stops = customRamp ?? [
      [0, 43, 131, 186],
      [0.25, 171, 221, 164],
      [0.5, 255, 255, 191],
      [0.75, 253, 174, 97],
      [1, 215, 25, 28],
    ]
    for (let index = 0; index < size * size; index += 1) {
      const raw = Number(data[index])
      const invalid = !Number.isFinite(raw) || (job.nodata !== undefined && raw === job.nodata)
      if (gray) {
        const value = gray[index] ?? 0
        rgba[index * 4] = value
        rgba[index * 4 + 1] = value
        rgba[index * 4 + 2] = value
      } else if (!invalid) {
        const t = Math.max(0, Math.min(1, (raw - range[0]) / (range[1] - range[0] || 1)))
        const position = t * (stops.length - 1)
        const lower = Math.max(0, Math.min(stops.length - 1, Math.floor(position)))
        const upper = Math.min(stops.length - 1, lower + 1)
        const ratio = position - lower
        const low = stops[lower] as number[]
        const high = stops[upper] as number[]
        for (let channel = 0; channel < 3; channel += 1) {
          const lowColor = customRamp ? low[channel]! : low[channel + 1]!
          const highColor = customRamp ? high[channel]! : high[channel + 1]!
          rgba[index * 4 + channel] = Math.round(lowColor * (1 - ratio) + highColor * ratio)
        }
      }
      rgba[index * 4 + 3] = invalid ? 0 : 255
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

  const noDataValue = job.nodata ?? -9999
  // 高程不能用普通双线性混插 NoData；先用最近邻保证无效像元语义不扩散。
  const raster = await readRasterWindow(job, level, col, row, size, 'nearest')
  const scale = job.verticalUnit === 'foot' ? 0.3048 : 1
  const output = raster
    ? encodeElevationTile(size, noDataValue, index => {
        const raw = Number(raster.data[index * raster.bands])
        if (!Number.isFinite(raw) || (job.nodata !== undefined && raw === job.nodata)) return noDataValue
        return raw * scale
      })
    : emptyElevationTile(size, noDataValue)

  if (job.cache.size > 512) {
    const first = job.cache.keys().next().value
    if (first !== undefined) job.cache.delete(first)
  }
  job.cache.set(cacheKey, output)
  return output
}
