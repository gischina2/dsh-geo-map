/**
 * ArcGIS Maps SDK ships its declaration files at the package root, but the
 * ESM subpath imports (`@arcgis/core/Map.js`) are not always resolved by
 * TypeScript's bundler resolution. The runtime objects are intentionally typed
 * as `any` here; the plugin's own boundary is `ArcgisModule`.
 */
declare module '@arcgis/core/*' {
  const value: any
  export default value
}

declare module 'wellknown' {
  const wellknown: {
    parse(wkt: string): any
    stringify(geometry: unknown): string
  }
  export default wellknown
}

declare module 'shpjs' {
  const shp: (input:
    | ArrayBuffer
    | Uint8Array
    | { shp: Uint8Array | DataView; dbf?: Uint8Array | DataView; cpg?: string; prj?: string }) => Promise<any>
  export function parseDbf(dbf: DataView, encoding?: string): Array<Record<string, unknown>>
  export default shp
}

/**
 * Optional native dependency, intentionally not installed with the plugin.
 * Declared as `any` so typecheck does not require it on every machine.
 */
declare module 'gdal-async' {
  const gdal: any
  export default gdal
}
