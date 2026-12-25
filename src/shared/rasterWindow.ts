import type { BBox } from './types'

/**
 * Shared GeoTIFF tile-window math and chunked reading used by both the browser
 * demo (`src/client/demo/geotiff.ts`) and the Node host (`src/host/tiles/geotiff-tiles.ts`).
 *
 * Key invariant: pixels read from the raster's intersection with a tile are written
 * ONLY into the sub-rectangle corresponding to that intersection on the 256x256 tile
 * canvas. Regions of the tile outside the raster stay transparent / NoData — never
 * stretch a clamped intersection window to fill the whole tile.
 *
 * Large source windows are split into <=1024x1024 source-pixel blocks so geotiff.js
 * never allocates multi-hundred-megabyte TypedArrays per tile (and OOMs in the browser),
 * and internal TIFF overviews (pyramid layers) are preferred when their resolution is
 * close to the requested output resolution.
 */

export const WEB_MERCATOR_ORIGIN = 20037508.342789244
/** Max source-pixel width/height decoded in one readRasters() call. */
export const MAX_BLOCK_DIM = 1024

export type RgbTriple = [number, number, number]

export interface RasterImageLike {
  getWidth(): number
  getHeight(): number
  readRasters(options: Record<string, unknown>): Promise<unknown>
}

export interface PyramidLevel {
  image: RasterImageLike
  width: number
  height: number
}

export interface RasterWindowJob {
  image: RasterImageLike
  /** Bounds in the source CRS (lon/lat for EPSG:4326-like, metres for EPSG:3857). */
  bbox: BBox
  is3857: boolean
  width: number
  height: number
  /** Effective number of rendered bands (after band selection). */
  bands: number
  /** 1-based sample indices when user selected specific bands. */
  samples?: number[]
  /** Optional internal overview layers (including the base image), sorted width-desc. */
  pyramid?: PyramidLevel[]
  nodata?: number
  /** Whether band index 3 is a real, non-degenerate alpha channel. */
  hasAlpha?: boolean
  /** Global 2%-98% stretch range for single-band rendering. */
  range: [number, number]
  colorRamp?: RgbTriple[]
  role: 'imagery' | 'elevation'
}

export interface TileChunk {
  data: ArrayLike<number>
  stride: number
  ox0: number
  oy0: number
  w: number
  h: number
}

const DEFAULT_STOPS: RgbTriple[] = [
  [43, 131, 186],
  [171, 221, 164],
  [255, 255, 191],
  [253, 174, 97],
  [215, 25, 28],
]

export function mercatorToLonLat(x: number, y: number): [number, number] {
  const lon = (x / WEB_MERCATOR_ORIGIN) * 180
  const lat = ((2 * Math.atan(Math.exp((y / WEB_MERCATOR_ORIGIN) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
  return [lon, lat]
}

/**
 * Compute raster bounds from origin/resolution returned by geotiff.js (or a sidecar).
 * geotiff.js `getResolution()` already returns negative `sy` for north-up images,
 * and `getOrigin()` is the top-left tiepoint. For PixelIsArea (default) the tiepoint
 * is the outer boundary of the top-left pixel; for PixelIsPoint it is the centre.
 */
export function computeGeoTiffBBox(
  origin: number[],
  resolution: number[],
  width: number,
  height: number,
  pixelIsArea: boolean,
): BBox {
  const sx = Number(resolution[0])
  const sy = Number(resolution[1])
  const left = Number(origin[0]) - (pixelIsArea ? 0 : sx / 2)
  const top = Number(origin[1]) - (pixelIsArea ? 0 : sy / 2)
  const right = left + sx * width
  const bottom = top + sy * height
  return [
    Math.min(left, right),
    Math.min(bottom, top),
    Math.max(left, right),
    Math.max(bottom, top),
  ]
}

/** Convert one decoded sample to 0-255 according to its typed-array storage. */
export function sampleToUint8(data: ArrayLike<number>, index: number): number {
  const value = Number(data[index])
  if (!Number.isFinite(value)) return 0
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) return value
  if (data instanceof Uint16Array) return Math.round(value / 257)
  if (data instanceof Int16Array) return Math.max(0, Math.min(255, Math.round(value / 128 + 128)))
  return Math.max(0, Math.min(255, Math.round(value)))
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * Pick the coarsest internal overview layer whose pixels are still fine enough
 * for the requested output size (avoids decoding full-res 20,000px images at low zoom).
 */
function pickPyramidLayer(job: RasterWindowJob, targetWidthPx: number, intersectSpanX: number): { image: RasterImageLike; width: number; height: number } {
  const layers = job.pyramid && job.pyramid.length > 0
    ? job.pyramid
    : [{ image: job.image, width: job.width, height: job.height }]
  const boxSpanX = job.bbox[2] - job.bbox[0] || 1
  // Desired maximum source window width on this layer: ~2.5 source pixels per output pixel.
  const maxSourceWindow = Math.max(targetWidthPx * 2.5, 8)
  // layers sorted width descending (coarsest-to-finest search from the bottom).
  for (let i = layers.length - 1; i >= 0; i -= 1) {
    const layer = layers[i]!
    const layerWindowW = (intersectSpanX / boxSpanX) * layer.width
    if (layerWindowW <= maxSourceWindow) return layer
  }
  return layers[0]!
}

/**
 * Read the portions of a Web-Mercator XYZ tile that overlap the raster, returning
 * decoded chunks positioned at their exact pixel offsets on the `size` x `size` tile.
 */
export async function readTileChunks(
  job: RasterWindowJob,
  level: number,
  col: number,
  row: number,
  size: number,
  resampleMethod: 'bilinear' | 'nearest',
): Promise<TileChunk[]> {
  const O = WEB_MERCATOR_ORIGIN
  const tileSpan = (2 * O) / 2 ** level
  const minX = -O + col * tileSpan
  const maxX = minX + tileSpan
  const maxY = O - row * tileSpan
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
  const ix0 = Math.max(sx0, bx0)
  const iy0 = Math.max(sy0, by0)
  const ix1 = Math.min(sx1, bx1)
  const iy1 = Math.min(sy1, by1)
  if (ix1 <= ix0 || iy1 <= iy0) return []

  // Exact sub-rectangle of this intersection on the size x size tile canvas.
  // Note ty measures downward from maxY (top of the tile).
  const tx0f = ((ix0 - sx0) / (sx1 - sx0)) * size
  const tx1f = ((ix1 - sx0) / (sx1 - sx0)) * size
  const ty0f = ((sy1 - iy1) / (sy1 - sy0)) * size
  const ty1f = ((sy1 - iy0) / (sy1 - sy0)) * size
  const tx0 = clamp(Math.round(tx0f), 0, size)
  const tx1 = clamp(Math.round(tx1f), 0, size)
  const ty0 = clamp(Math.round(ty0f), 0, size)
  const ty1 = clamp(Math.round(ty1f), 0, size)
  if (tx1 <= tx0 || ty1 <= ty0) return []

  const layer = pickPyramidLayer(job, tx1 - tx0, ix1 - ix0)
  const lw = layer.width
  const lh = layer.height
  const px0 = clamp(Math.floor(((ix0 - bx0) / (bx1 - bx0)) * lw), 0, lw - 1)
  const px1 = clamp(Math.ceil(((ix1 - bx0) / (bx1 - bx0)) * lw), px0 + 1, lw)
  const py0 = clamp(Math.floor(((by1 - iy1) / (by1 - by0)) * lh), 0, lh - 1)
  const py1 = clamp(Math.ceil(((by1 - iy0) / (by1 - by0)) * lh), py0 + 1, lh)
  if (px1 <= px0 || py1 <= py0) return []

  const spanX = px1 - px0
  const spanY = py1 - py0
  const nx = Math.max(1, Math.ceil(spanX / MAX_BLOCK_DIM))
  const ny = Math.max(1, Math.ceil(spanY / MAX_BLOCK_DIM))
  const stepX = Math.ceil(spanX / nx)
  const stepY = Math.ceil(spanY / ny)

  const samplesOpt = job.samples && job.samples.length > 0
    ? { samples: job.samples.map(band => band - 1) }
    : {}

  const chunks: TileChunk[] = []
  for (let byIdx = 0; byIdx < ny; byIdx += 1) {
    const wy0 = py0 + byIdx * stepY
    if (wy0 >= py1) continue
    const wy1 = Math.min(py1, wy0 + stepY)
    for (let bxIdx = 0; bxIdx < nx; bxIdx += 1) {
      const wx0 = px0 + bxIdx * stepX
      if (wx0 >= px1) continue
      const wx1 = Math.min(px1, wx0 + stepX)

      const ox0 = tx0 + Math.round(((wx0 - px0) / spanX) * (tx1 - tx0))
      const ox1 = bxIdx === nx - 1 ? tx1 : tx0 + Math.round(((wx1 - px0) / spanX) * (tx1 - tx0))
      const oy0 = ty0 + Math.round(((wy0 - py0) / spanY) * (ty1 - ty0))
      const oy1 = byIdx === ny - 1 ? ty1 : ty0 + Math.round(((wy1 - py0) / spanY) * (ty1 - ty0))
      const subW = clamp(ox1, ox0, size) - ox0
      const subH = clamp(oy1, oy0, size) - oy0
      if (subW <= 0 || subH <= 0) continue

      const rasters = await layer.image.readRasters({
        window: [wx0, wy0, wx1, wy1],
        width: subW,
        height: subH,
        interleave: true,
        resampleMethod,
        ...samplesOpt,
      })
      const data: ArrayLike<number> = Array.isArray(rasters) ? rasters[0] : (rasters as ArrayLike<number>)
      const stride = Math.max(1, Math.round(data.length / (subW * subH)))
      chunks.push({ data, stride, ox0, oy0, w: subW, h: subH })
    }
  }
  return chunks
}

/** Render one tile to interleaved RGBA bytes (length size*size*4, transparent outside raster). */
export async function renderRgbaTilePixels(
  job: RasterWindowJob,
  level: number,
  col: number,
  row: number,
  size: number,
): Promise<Uint8ClampedArray> {
  const rgba = new Uint8ClampedArray(size * size * 4)
  const chunks = await readTileChunks(job, level, col, row, size, 'bilinear')
  if (chunks.length === 0) return rgba

  if (job.bands >= 3) {
    const useAlpha = Boolean(job.hasAlpha)
    const nodata = job.nodata
    for (const c of chunks) {
      const { data, stride } = c
      for (let y = 0; y < c.h; y += 1) {
        for (let x = 0; x < c.w; x += 1) {
          const off = (y * c.w + x) * stride
          const dst = ((c.oy0 + y) * size + (c.ox0 + x)) * 4
          rgba[dst] = sampleToUint8(data, off)
          rgba[dst + 1] = sampleToUint8(data, off + 1)
          rgba[dst + 2] = sampleToUint8(data, off + 2)
          let alpha = useAlpha && stride >= 4 ? sampleToUint8(data, off + 3) : 255
          if (nodata !== undefined) {
            const rawR = Number(data[off])
            const rawG = Number(data[off + 1])
            const rawB = Number(data[off + 2])
            if (rawR === nodata && rawG === nodata && rawB === nodata) alpha = 0
          }
          rgba[dst + 3] = alpha
        }
      }
    }
  } else {
    const stops = job.colorRamp && job.colorRamp.length > 0 ? job.colorRamp : DEFAULT_STOPS
    const gray = job.role === 'elevation' && (!job.colorRamp || job.colorRamp.length === 0)
    const [lowRange, highRange] = job.range
    const span = highRange - lowRange || 1
    const nodata = job.nodata
    for (const c of chunks) {
      const { data, stride } = c
      for (let y = 0; y < c.h; y += 1) {
        for (let x = 0; x < c.w; x += 1) {
          const raw = Number(data[(y * c.w + x) * stride])
          const dst = ((c.oy0 + y) * size + (c.ox0 + x)) * 4
          if (!Number.isFinite(raw) || (nodata !== undefined && raw === nodata)) continue
          const t = Math.max(0, Math.min(1, (raw - lowRange) / span))
          if (gray) {
            const v = Math.round(t * 255)
            rgba[dst] = v
            rgba[dst + 1] = v
            rgba[dst + 2] = v
          } else {
            const position = t * (stops.length - 1)
            const lower = Math.max(0, Math.min(stops.length - 1, Math.floor(position)))
            const upper = Math.min(stops.length - 1, lower + 1)
            const ratio = position - lower
            const low = stops[lower]!
            const high = stops[upper]!
            rgba[dst] = Math.round(low[0] * (1 - ratio) + high[0] * ratio)
            rgba[dst + 1] = Math.round(low[1] * (1 - ratio) + high[1] * ratio)
            rgba[dst + 2] = Math.round(low[2] * (1 - ratio) + high[2] * ratio)
          }
          rgba[dst + 3] = 255
        }
      }
    }
  }
  return rgba
}

/** Render raw elevation values (size*size) with NoData for pixels outside the raster. */
export async function renderElevationValues(
  job: RasterWindowJob,
  level: number,
  col: number,
  row: number,
  size: number,
  verticalUnit: 'meter' | 'foot',
): Promise<{ values: number[]; noDataValue: number }> {
  const noDataValue = job.nodata ?? -9999
  const scale = verticalUnit === 'foot' ? 0.3048 : 1
  const values = new Array<number>(size * size).fill(noDataValue)
  const chunks = await readTileChunks(job, level, col, row, size, 'nearest')
  for (const c of chunks) {
    const { data, stride } = c
    for (let y = 0; y < c.h; y += 1) {
      for (let x = 0; x < c.w; x += 1) {
        const raw = Number(data[(y * c.w + x) * stride])
        if (!Number.isFinite(raw) || (job.nodata !== undefined && raw === job.nodata)) continue
        values[(c.oy0 + y) * size + (c.ox0 + x)] = raw * scale
      }
    }
  }
  return { values, noDataValue }
}

/** Sample a global 2%-98% stretch range for single-band rasters. */
export async function sampleStretchRange(
  image: RasterImageLike,
  sampleIndex: number,
  nodata?: number,
): Promise<[number, number]> {
  try {
    const raster = await image.readRasters({
      width: 64,
      height: 64,
      samples: [sampleIndex],
      interleave: true,
      resampleMethod: 'nearest',
    })
    const data: ArrayLike<number> = Array.isArray(raster) ? rastersFirst(raster) : (raster as ArrayLike<number>)
    const values: number[] = []
    for (let i = 0; i < data.length; i += 1) {
      const v = Number(data[i])
      if (!Number.isFinite(v) || (nodata !== undefined && v === nodata)) continue
      values.push(v)
    }
    if (values.length === 0) return [0, 1]
    values.sort((a, b) => a - b)
    const low = values[Math.floor((values.length - 1) * 0.02)]!
    const high = values[Math.floor((values.length - 1) * 0.98)]!
    return low === high ? [low, low + 1] : [low, high]
  } catch {
    return [0, 1]
  }
}

function rastersFirst(raster: unknown): ArrayLike<number> {
  return (raster as ArrayLike<number>[])[0]!
}

/**
 * Decide whether the 4th rendered band is a meaningful alpha channel.
 * Returns false when the 4th band is all zeros (which would otherwise make the
 * entire raster 100% transparent and invisible on the map).
 */
export async function detectAlphaChannel(image: RasterImageLike, sampleCount: number, bandsCount: number, selectedBands?: number[]): Promise<boolean> {
  if (bandsCount < 4) return false
  const alphaSample = selectedBands && selectedBands.length > 0 ? selectedBands[3]! - 1 : 3
  if (alphaSample < 0 || alphaSample >= sampleCount) return false
  try {
    const fd = (image as unknown as { getFileDirectory?: () => Record<string, any> }).getFileDirectory?.()
    const extra = fd?.ExtraSamples as number[] | undefined
    if (Array.isArray(extra) && extra.some(v => v === 1 || v === 2)) return true
    const probe = await image.readRasters({
      width: 32,
      height: 32,
      samples: [alphaSample],
      interleave: true,
      resampleMethod: 'nearest',
    })
    const data: ArrayLike<number> = Array.isArray(probe) ? rastersFirst(probe) : (probe as ArrayLike<number>)
    for (let i = 0; i < data.length; i += 1) {
      const v = Number(data[i])
      if (Number.isFinite(v) && v !== 0) return true
    }
    return false
  } catch {
    return false
  }
}
