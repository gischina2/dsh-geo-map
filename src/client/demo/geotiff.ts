/**
 * Browser-side GeoTIFF decoding and tile rendering for the standalone demo.
 *
 * Mirrors the host's `src/host/tiles/geotiff-tiles.ts` algorithm with two
 * browser substitutions: geotiff.js reads ranges from an in-memory ArrayBuffer
 * instead of a file, and tiles are drawn onto canvases instead of PNG buffers.
 * Both share `src/shared/rasterWindow.ts` for exact intersection mapping,
 * internal overview (pyramid) selection and bounded-memory chunked reads.
 *
 * Supported CRS: EPSG:3857 / 4326 / 4490 / 4214, no .tfw / .prj sidecars (the
 * browser only receives the single file).
 */
import { fromArrayBuffer } from 'geotiff'
import { geoError } from '@shared/errors'
import type { BBox } from '@shared/types'
import {
  computeGeoTiffBBox,
  detectAlphaChannel,
  renderElevationValues,
  renderRgbaTilePixels,
  sampleStretchRange,
  type PyramidLevel,
  type RgbTriple,
} from '@shared/rasterWindow'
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
  hasAlpha?: boolean
  pyramid?: PyramidLevel[]
  role: 'imagery' | 'elevation'
  verticalUnit: 'meter' | 'foot'
  colorRamp?: RgbTriple[]
  /** Global 2%–98% value range for single-band rendering. */
  range: [number, number]
  cache: Map<string, HTMLCanvasElement>
}

function mercatorToLonLat(x: number, y: number): [number, number] {
  const lon = (x / ORIGIN) * 180
  const lat = ((2 * Math.atan(Math.exp((y / ORIGIN) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
  return [lon, lat]
}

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

function makeCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  return canvas
}

async function renderTile(job: DemoRasterInternal, level: number, row: number, col: number, size = TILE_SIZE): Promise<HTMLCanvasElement | null> {
  const cacheKey = `${level}/${col}/${row}`
  const cached = job.cache.get(cacheKey)
  if (cached) return cached

  const rgba = await renderRgbaTilePixels(job, level, col, row, size)
  const canvas = makeCanvas(size)
  const context = canvas.getContext('2d')
  if (!context) return null
  const imageData = context.createImageData(size, size)
  imageData.data.set(rgba)
  context.putImageData(imageData, 0, 0)
  if (job.cache.size > 256) {
    const first = job.cache.keys().next().value
    if (first !== undefined) job.cache.delete(first)
  }
  job.cache.set(cacheKey, canvas)
  return canvas
}

async function elevationTile(job: DemoRasterInternal, level: number, row: number, col: number, size = TILE_SIZE): Promise<DemoElevationTile> {
  try {
    const { values, noDataValue } = await renderElevationValues(job, level, col, row, size, job.verticalUnit)
    return { values, width: size, height: size, noDataValue }
  } catch {
    const noDataValue = job.nodata ?? -9999
    return { values: new Array<number>(size * size).fill(noDataValue), width: size, height: size, noDataValue }
  }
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
    const epsg = Number(geoKeys.ProjectedCSTypeGeoKey ?? geoKeys.GeographicTypeGeoKey ?? 0)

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

    // GTRasterTypeGeoKey: 1 = PixelIsArea (tiepoint is outer boundary), 2 = PixelIsPoint (centre).
    const pixelIsArea = geoKeys.GTRasterTypeGeoKey !== 2
    const bbox = computeGeoTiffBBox(origin, resolution, width, height, pixelIsArea)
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

    const range: [number, number] = bands === 1
      ? await sampleStretchRange(image, samples ? samples[0]! - 1 : 0, effectiveNodata)
      : [0, 1]

    // Collect internal overview images (COG / pyramidal GeoTIFF) so low zoom tiles
    // read small overview layers instead of decoding the full-resolution image.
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
          // Skip unreadable overview pages.
        }
      }
      pyramid.sort((a, b) => b.width - a.width)
    } catch {
      // Keep base image only.
    }

    const hasAlpha = await detectAlphaChannel(image, sampleCount, bands, samples)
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
      hasAlpha,
      pyramid,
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
