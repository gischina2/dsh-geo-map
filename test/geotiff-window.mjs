/**
 * GeoTIFF window mapping / rendering regression tests.
 *
 * Guards the root cause of "layer in list, blank map":
 * - clamped intersection windows were stretched to fill the entire 256x256 tile
 *   (duplicating/stretching content, filling non-covered tile areas);
 * - 4-band images with an all-zero 4th band rendered 100% transparent;
 * - large source windows decoded full-resolution pixels at once (hundreds of MB per tile);
 * - PixelIsArea bbox was shifted by half a pixel due to mixed resolution sign handling.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { writeArrayBuffer } from 'geotiff'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = path.join(root, '.temp')
fs.mkdirSync(tempDir, { recursive: true })
const stamp = Date.now()
const outFile = path.join(tempDir, `geotiff-window-test-${stamp}.mjs`)
const entryFile = path.join(tempDir, `geotiff-window-entry-${stamp}.ts`)
const workDir = path.join(tempDir, `geotiff-window-data-${stamp}`)
fs.mkdirSync(workDir, { recursive: true })

const posix = p => p.replace(/\\/g, '/')
fs.writeFileSync(
  entryFile,
  [
    `export * from '${posix(path.join(root, 'src/client/demo/geotiff'))}'`,
    `export { getDemoRaster } from '${posix(path.join(root, 'src/client/map/demoRaster'))}'`,
    `export { openRasterJob, renderRasterTile, renderElevationTile } from '${posix(path.join(root, 'src/host/tiles/geotiff-tiles'))}'`,
    `export { computeGeoTiffBBox, renderRgbaTilePixels, MAX_BLOCK_DIM } from '${posix(path.join(root, 'src/shared/rasterWindow'))}'`,
  ].join('\n') + '\n',
)

await build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node20'],
  packages: 'external',
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

// Minimal canvas mock for browser-side tile rendering in Node.
const canvasContexts = new WeakMap()
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'canvas')
    const ctx = {
      createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) } },
      putImageData(img) { this.pixels = img.data },
    }
    const canvas = { width: 256, height: 256, getContext: () => ctx }
    canvasContexts.set(canvas, ctx)
    return canvas
  },
}

const O = 20037508.342789244

try {
  const mod = await import(pathToFileURL(outFile).href)
  const { decodeDemoGeoTiff, getDemoRaster, openRasterJob, renderRasterTile, renderElevationTile, computeGeoTiffBBox, renderRgbaTilePixels, MAX_BLOCK_DIM } = mod

  // 1. Exact bbox for PixelIsArea vs PixelIsPoint (sy is negative from getResolution()).
  const areaBbox = computeGeoTiffBBox([116, 40, 0], [0.001, -0.001, 0], 1000, 1000, true)
  assert.deepEqual(areaBbox, [116, 39, 117, 40], `PixelIsArea bbox must not shift by half pixel: ${areaBbox}`)
  const pointBbox = computeGeoTiffBBox([116, 40, 0], [0.001, -0.001, 0], 1000, 1000, false)
  assert.ok(Math.abs(pointBbox[0] - 115.9995) < 1e-9 && Math.abs(pointBbox[3] - 40.0005) < 1e-9, `PixelIsPoint bbox expands half pixel: ${pointBbox}`)
  console.log('[ok] 1. PixelIsArea / PixelIsPoint bbox exact')

  // 2. Checkerboard 1024x1024 over 1deg x 1deg (lon 116..117, lat 39..40), red top-left quarter.
  const w = 1024, h = 1024
  const rgb = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 3
      if (x < 256 && y < 256) { rgb[i] = 255; rgb[i + 1] = 0; rgb[i + 2] = 0 }
      else if ((Math.floor(x / 64) + Math.floor(y / 64)) % 2 === 0) { rgb[i] = 255; rgb[i + 1] = 255; rgb[i + 2] = 255 }
      else { rgb[i] = 20; rgb[i + 1] = 20; rgb[i + 2] = 20 }
    }
  }
  const buf = await writeArrayBuffer(rgb, {
    width: w, height: h, GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1,
    ModelPixelScale: [1 / w, 1 / h, 0], ModelTiepoint: [0, 0, 0, 116, 40, 0],
  })
  const tifPath = path.join(workDir, 'checker.tif')
  fs.writeFileSync(tifPath, Buffer.from(buf))

  const meta = await decodeDemoGeoTiff(new Uint8Array(buf), { id: 'checker', role: 'imagery', verticalUnit: 'meter', maxPixels: 5e8 })
  assert.ok(Math.abs(meta.extentWgs84[0] - 116) < 1e-6 && Math.abs(meta.extentWgs84[1] - 39) < 1e-6 && Math.abs(meta.extentWgs84[2] - 117) < 1e-6 && Math.abs(meta.extentWgs84[3] - 40) < 1e-6, `demo extent matches 116..117 / 39..40: ${meta.extentWgs84}`)

  // Stitch all level-9 tiles overlapping [116..117]x[39..40] into a geographic mosaic via canvas pixels.
  const src = getDemoRaster('checker')
  const level = 9
  const span = (2 * O) / 2 ** level
  const lonToCol = lon => Math.floor(((lon / 180) * O + O) / span)
  const latToRow = lat => {
    const my = (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) * O
    return Math.floor((O - my) / span)
  }
  const colMin = lonToCol(116), colMax = lonToCol(117 - 1e-6)
  const rowMin = latToRow(40 - 1e-6), rowMax = latToRow(39)
  const gridCols = colMax - colMin + 1, gridRows = rowMax - rowMin + 1
  const bigW = gridCols * 256, bigH = gridRows * 256
  const mosaic = new Uint8ClampedArray(bigW * bigH * 4)

  for (let r = rowMin; r <= rowMax; r += 1) {
    for (let c = colMin; c <= colMax; c += 1) {
      const canvas = await src.renderTile(level, r, c, 256)
      const pixels = canvasContexts.get(canvas).pixels
      const ox = (c - colMin) * 256, oy = (r - rowMin) * 256
      for (let y = 0; y < 256; y += 1) {
        mosaic.set(pixels.subarray(y * 256 * 4, (y + 1) * 256 * 4), ((oy + y) * bigW + ox) * 4)
      }
    }
  }

  // Compute the expected pixel boundary of bbox [116..117]x[39..40] in this mosaic (in Mercator row space).
  const tileLeftMerc = -O + colMin * span, tileTopMerc = O - rowMin * span
  const expectedLeft = (((116 / 180) * O - tileLeftMerc) / span) * 256
  const expectedRight = (((117 / 180) * O - tileLeftMerc) / span) * 256
  const latToMerc = lat => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) * O
  const expectedTop = ((tileTopMerc - latToMerc(40)) / span) * 256
  const expectedBottom = ((tileTopMerc - latToMerc(39)) / span) * 256

  // Red pixel bounding box and count.
  let redMinX = Infinity, redMaxX = -1, redMinY = Infinity, redMaxY = -1, redCount = 0, opaqueInside = 0, outsideOpaque = 0
  const mL = Math.floor(expectedLeft), mR = Math.ceil(expectedRight), mT = Math.floor(expectedTop), mB = Math.ceil(expectedBottom)
  for (let y = 0; y < bigH; y += 1) {
    for (let x = 0; x < bigW; x += 1) {
      const i = (y * bigW + x) * 4
      const isCoreInside = x >= expectedLeft + 2 && x < expectedRight - 2 && y >= expectedTop + 2 && y < expectedBottom - 2
      const isFarOutside = x < expectedLeft - 3 || x >= expectedRight + 3 || y < expectedTop - 3 || y >= expectedBottom + 3
      if (isCoreInside) {
        if (mosaic[i + 3] > 0) opaqueInside++
      } else if (isFarOutside && mosaic[i + 3] > 0) {
        outsideOpaque++
      }
      if (mosaic[i] > 220 && mosaic[i + 1] < 30 && mosaic[i + 2] < 30 && mosaic[i + 3] > 200) {
        redCount++
        redMinX = Math.min(redMinX, x); redMaxX = Math.max(redMaxX, x)
        redMinY = Math.min(redMinY, y); redMaxY = Math.max(redMaxY, y)
      }
    }
  }
  const coreArea = (expectedRight - expectedLeft - 4) * (expectedBottom - expectedTop - 4)
  assert.equal(outsideOpaque, 0, `pixels more than 3px outside raster extent must stay transparent (got ${outsideOpaque})`)
  assert.ok(opaqueInside / coreArea > 0.99, `pixels inside raster extent must be rendered (got ${(opaqueInside / coreArea).toFixed(3)})`)
  const redWidth = redMaxX - redMinX + 1
  const expectedPatternW = expectedRight - expectedLeft
  assert.ok(redWidth / expectedPatternW > 0.22 && redWidth / expectedPatternW < 0.28, `red quarter width should be ~25% of pattern, got ${((redWidth / expectedPatternW) * 100).toFixed(1)}%`)
  assert.ok(redMinX - expectedLeft < expectedPatternW * 0.03 && redMinY - expectedTop < expectedPatternW * 0.03, 'red quarter anchored at top-left of raster')
  // Checkerboard black/white alternation across the middle horizontal line of the pattern (not stretched stripes).
  const midY = Math.round(expectedTop + (expectedBottom - expectedTop) * 0.62)
  let transitions = 0
  let prevDark = null
  for (let x = mL + 4; x < mR - 4; x += 1) {
    const i = (midY * bigW + x) * 4
    const dark = mosaic[i] < 100
    if (prevDark !== null && dark !== prevDark) transitions += 1
    prevDark = dark
  }
  // Along y=0.62 of pattern (row ~635px), horizontal band index floor(0.62*16) = 9 -> odd row, 64px squares -> ~16 cells across 1 deg.
  assert.ok(transitions >= 12 && transitions <= 19, `checkerboard alternation count in expected range (got ${transitions})`)
  console.log(`[ok] 2. exact intersection mapping: red=${(redWidth / expectedPatternW * 100).toFixed(1)}% width, transitions=${transitions}, outsideOpaque=${outsideOpaque}`)

  // 3. Host openRasterJob + renderRasterTile produce consistent mapping and exact bbox.
  const job = await openRasterJob(tifPath, 'host-checker', 5e8)
  assert.ok(Math.abs(job.bbox[0] - 116) < 1e-6 && Math.abs(job.bbox[3] - 40) < 1e-6, `host bbox exact: ${job.bbox}`)
  // Render the tile overlapping raster center at level 9 and compare with demo output.
  const cx = (116 + 117) / 2, cy = (39 + 40) / 2
  const cmx = (cx / 180) * O, cmy = latToMerc(cy)
  const ccol = Math.floor((cmx + O) / span), crow = Math.floor((O - cmy) / span)
  const hostPng = PNG.sync.read(await renderRasterTile(job, level, ccol, crow))
  const demoCanvas = await src.renderTile(level, crow, ccol, 256)
  const demoPixels = canvasContexts.get(demoCanvas).pixels
  let diffCount = 0
  for (let i = 0; i < demoPixels.length; i += 4) {
    if (Math.abs(hostPng.data[i] - demoPixels[i]) > 12) diffCount += 1
  }
  assert.ok(diffCount < 300, `host and demo tiles render consistently (diff pixels=${diffCount})`)
  await job.tiff.close()
  console.log(`[ok] 3. host & demo tile parity (diff=${diffCount})`)

  // 4. 4-band GeoTIFF with all-zero 4th band must NOT render fully transparent.
  const rgba0 = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i += 1) { rgba0[i * 4] = 200; rgba0[i * 4 + 1] = 120; rgba0[i * 4 + 2] = 60; rgba0[i * 4 + 3] = 0 }
  const buf4 = await writeArrayBuffer(rgba0, {
    width: w, height: h, GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1,
    ModelPixelScale: [1 / w, 1 / h, 0], ModelTiepoint: [0, 0, 0, 116, 40, 0],
  })
  await decodeDemoGeoTiff(new Uint8Array(buf4), { id: 'rgba0', role: 'imagery', verticalUnit: 'meter', maxPixels: 5e8 })
  const c4 = await getDemoRaster('rgba0').renderTile(level, crow, ccol, 256)
  const p4 = canvasContexts.get(c4).pixels
  let visible4 = 0
  for (let i = 3; i < p4.length; i += 4) if (p4[i] > 200) visible4 += 1
  assert.ok(visible4 > 10000, `4-band image with all-zero band 4 must still be visible (opaque pixels=${visible4})`)
  console.log(`[ok] 4. zero-band-4 alpha guard (opaque=${visible4})`)

  // 5. Large window chunked reads: every readRasters window stays <= MAX_BLOCK_DIM^2 source pixels.
  const windowsSeen = []
  const mockImage = {
    getWidth: () => 16000,
    getHeight: () => 8000,
    async readRasters(opts) {
      const [wx0, wy0, wx1, wy1] = opts.window
      windowsSeen.push((wx1 - wx0) * (wy1 - wy0))
      const out = new Uint8Array(opts.width * opts.height * 3).fill(150)
      return out
    },
  }
  const mSpan4 = (2 * O) / 16
  const mCol4 = Math.floor(((106 / 180) * O + O) / mSpan4)
  const mRow4 = Math.floor((O - (Math.log(Math.tan(Math.PI / 4 + (33 * Math.PI) / 360)) / Math.PI) * O) / mSpan4)
  const rgbaMock = await renderRgbaTilePixels({
    image: mockImage, bbox: [100, 30, 112, 36], is3857: false, width: 16000, height: 8000, bands: 3, range: [0, 1], role: 'imagery',
  }, 4, mCol4, mRow4, 256)
  assert.ok(windowsSeen.length > 1, `large window must be split into multiple blocks (got ${windowsSeen.length})`)
  assert.ok(Math.max(...windowsSeen) <= MAX_BLOCK_DIM * MAX_BLOCK_DIM, `each block must be <= ${MAX_BLOCK_DIM}^2 source pixels (max=${Math.max(...windowsSeen)})`)
  assert.ok(rgbaMock.length === 256 * 256 * 4)
  console.log(`[ok] 5. chunked bounded-memory reads (${windowsSeen.length} blocks, max=${Math.max(...windowsSeen)} px)`)

  // 6. Elevation NoData + pixel placement on partial tiles (host smoke 2x2 DEM geometry).
  const dem = new Float32Array([100, 200, 250, 0])
  const demBuf = await writeArrayBuffer(dem, {
    width: 2, height: 2, GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 2,
    ModelPixelScale: [90, 90, 0], ModelTiepoint: [0, 0, 0, -135, 45, 0], GDAL_NODATA: '0',
  })
  const demPath = path.join(workDir, 'dem.tif')
  fs.writeFileSync(demPath, Buffer.from(demBuf))
  const demJob = await openRasterJob(demPath, 'dem-check', 5e8, 'elevation', 'meter')
  const elev = Buffer.from(await renderElevationTile(demJob, 0, 0, 0))
  const w0 = elev.readUInt32LE(0), h0 = elev.readUInt32LE(4), nd = elev.readDoubleLE(8)
  const vals = []
  for (let i = 0; i < w0 * h0; i += 1) vals.push(elev.readFloatLE(16 + i * 4))
  const validVals = vals.filter(v => v !== nd)
  assert.ok(validVals.some(v => Math.abs(v - 100) < 1e-3) && validVals.some(v => Math.abs(v - 250) < 1e-3), 'elevation values 100 and 250 present')
  assert.ok(vals.some(v => v === nd), 'NoData preserved for nodata pixels and outside-raster pixels')
  await demJob.tiff.close()
  console.log('[ok] 6. elevation tile values + NoData placement')

  console.log('geotiff-window tests passed')
} finally {
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
  fs.rmSync(workDir, { recursive: true, force: true })
}
