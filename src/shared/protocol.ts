import type { BBox, GeoError, GeoLayerDescriptor, SourceType, ViewType } from './types'

/** Persisted in the DSH profile workspace; the browser never receives the key in plaintext. */
export interface TiandituConfig {
  /** Host-only. Never returned by the config API in proxy mode. */
  key?: string
  /** Public flag: whether a key is stored on the host. */
  hasKey?: boolean
  enabled: boolean
  defaultLayer: 'vec' | 'img' | 'ter'
  withAnnotation: boolean
  subdomains: string[]
  protocol: 'https' | 'http'
  /**
   * true: the browser requests /dsh-geo/tianditu/... and the host injects `tk`.
   * false: the browser talks to tianditu.gov.cn directly (demo mode).
   */
  proxy: boolean
  /** Optional Referer for keys that enforce a domain whitelist on the host. */
  referer?: string
}

export interface OfflineConfig {
  /** When false, the Tianditu basemap is disabled even if a key exists. */
  allowOnlineBasemap: boolean
  /** Local fallback basemap: 'none' | 'grid'. */
  fallbackBasemap: 'none' | 'grid'
}

export type CustomBasemapType = 'wmts' | 'xyz' | 'tms' | 'mapserver'

/** User-defined basemap service; the two Tianditu entries are not stored here. */
export interface CustomBasemap {
  id: string
  name: string
  type: CustomBasemapType
  /**
   * WMTS: service URL or a full template containing {level}/{row}/{col}.
   * XYZ: tile root, `{level}/{col}/{row}` is appended (or `{z}/{x}/{y}` is translated).
   * TMS: tile root, `{level}/{col}/{row}` is appended with a flipped row.
   * MapServer: cached MapServer root, `/tile/{level}/{row}/{col}` is appended.
   */
  url: string
  /** WMTS layer identifier. */
  layer?: string
  style?: string
  /** WMTS tile matrix set, e.g. `w` or `GoogleMapsCompatible`. */
  tileMatrixSet?: string
  /** Tile image format; TMS reuses it as the file extension (png/jpg). */
  format?: string
  subdomains?: string[]
}

export interface LimitConfig {
  maxUploadBytes: number
  maxFeatures: number
  maxRasterPixels: number
  conversionTimeoutMs: number
}

export interface HostConfig {
  tianditu: TiandituConfig
  /** Extra basemaps shown after the two non-removable Tianditu entries. */
  basemaps: CustomBasemap[]
  offline: OfflineConfig
  limits: LimitConfig
}

export interface HostConfigResponse {
  ok: boolean
  config?: HostConfig
  /** Sanitised key, e.g. `abcd****wxyz`; the real key never leaves the host. */
  keyMasked?: string
  error?: GeoError
}

export interface SaveConfigRequest {
  tianditu?: Partial<TiandituConfig>
  basemaps?: CustomBasemap[]
  offline?: Partial<OfflineConfig>
  limits?: Partial<LimitConfig>
}

/** The host may rewrite a descriptor (converted file, local URL, token) before rendering. */
export interface PrepareResponse {
  ok: boolean
  descriptor?: GeoLayerDescriptor
  viewType?: ViewType
  warnings?: string[]
  extent?: BBox
  error?: GeoError
}

export interface UploadResponse {
  ok: boolean
  ref?: { kind: 'hostAsset'; url: string; name?: string }
  error?: GeoError
}

export interface ProbePathRequest {
  path: string
}

export interface ProbePathResponse {
  ok: boolean
  fileName?: string
  sizeBytes?: number
  zipEntries?: string[]
  sourceType?: SourceType
  crs?: string
  bbox?: BBox
  warnings?: string[]
  /** Full descriptor produced by geoProbe, ready to render. */
  descriptor?: GeoLayerDescriptor
  error?: GeoError
}

export interface ConvertRequest {
  descriptor: GeoLayerDescriptor
}

export interface ConvertResponse {
  ok: boolean
  descriptor?: GeoLayerDescriptor
  warnings?: string[]
  error?: GeoError
}

/** Lists the feature layers inside a FileGDB without converting all of them. */
export interface GdbLayersResponse {
  ok: boolean
  layers?: string[]
  error?: GeoError
}

/**
 * Browser -> host render receipt for one descriptor queued by geo_render.
 * The host cannot know whether ArcGIS actually drew the layer, so the panel
 * reports the outcome back and geo_render waits for it.
 */
export interface RenderStatusRequest {
  id: string
  state: 'loaded' | 'failed' | 'skipped'
  /** Vector layers only; undefined for tiles/services. */
  featureCount?: number
  /** [minX, minY, maxX, maxY] in the view spatial reference. */
  extent?: BBox
  /** WKID of `extent`, so the caller can interpret the numbers. */
  wkid?: number
  error?: GeoError
  note?: string
}

export interface ExportRequest {
  descriptor: GeoLayerDescriptor
}

/** GeoJSON written to the host temp dir and served through /dsh-geo/files/. */
export interface ExportResponse {
  ok: boolean
  url?: string
  name?: string
  featureCount?: number
  bbox?: BBox
  error?: GeoError
}

/** Descriptors persisted per profile so the map survives a page refresh. */
export interface LayersResponse {
  ok: boolean
  layers?: GeoLayerDescriptor[]
  error?: GeoError
}

export interface SaveLayersRequest {
  layers: GeoLayerDescriptor[]
  /** Session scope; each conversation keeps its own layer list. */
  session?: string
}

/** One child of a directory inside the workspace. */
export interface WorkspaceEntry {
  name: string
  kind: 'directory' | 'file'
  /** Absolute host path; used verbatim as a workspacePath ref. */
  absolutePath: string
  size?: number
  /** Directory (e.g. .gdb) or file extension the plugin can load. */
  spatial: boolean
}

export interface WorkspaceListingResponse {
  ok: boolean
  /** Resolved workspace root shown in the dialog. */
  root?: string
  /** Listed directory, workspace-relative with `/` (empty for the root). */
  path?: string
  entries?: WorkspaceEntry[]
  truncated?: boolean
  error?: GeoError
}

export interface RasterJob {
  id: string
  cogPath: string
  extent: BBox
  minZoom: number
  maxZoom: number
  width: number
  height: number
  bands: number
  nodata?: number
  createdAt: number
}

export interface TileRouterContext {
  jobs: Map<string, RasterJob>
}
