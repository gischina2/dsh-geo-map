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
  const shp: (input: ArrayBuffer | Uint8Array) => Promise<any>
  export default shp
}
