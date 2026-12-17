/**
 * Runtime registry for rasters decoded inside the browser (demo mode).
 *
 * The demo bridge decodes uploaded GeoTIFFs with geotiff.js, registers a
 * `DemoRasterSource` under `descriptor.metadata.demoRasterId`, and the map
 * layer / terrain layer then pull tiles from this registry instead of a host
 * HTTP endpoint. Kept dependency-free so both bundles can import it cheaply.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface DemoElevationTile {
  values: number[]
  width: number
  height: number
  noDataValue: number
}

export interface DemoRasterSource {
  /** WGS84 extent used to zoom the map and build the tile layer's fullExtent. */
  extentWgs84: [number, number, number, number]
  /** Render one Web Mercator tile to a 256px canvas; null when outside the raster. */
  renderTile(level: number, row: number, col: number, size?: number): Promise<HTMLCanvasElement | null>
  /** Raw elevation values for a terrain tile (same shape as BaseElevationLayer.fetchTile). */
  elevationTile(level: number, row: number, col: number, size?: number): Promise<DemoElevationTile>
}

const registry = new Map<string, DemoRasterSource>()

export function registerDemoRaster(id: string, source: DemoRasterSource): void {
  registry.set(id, source)
}

export function getDemoRaster(id: string): DemoRasterSource | undefined {
  return registry.get(id)
}

export function unregisterDemoRaster(id: string): void {
  registry.delete(id)
}

/** A fully transparent canvas used for tiles outside the raster extent. */
export function blankTileCanvas(size = 256): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  return canvas
}
