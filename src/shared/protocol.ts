import type { BBox, GeoError, GeoLayerDescriptor, GeoRef, SourceType, ViewType } from './types'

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
}

export type CustomBasemapType = 'wmts' | 'xyz' | 'tms' | 'mapserver' | 'imageserver'

/** User-defined basemap service; the two Tianditu entries are not stored here. */
export interface CustomBasemap {
  id: string
  name: string
  type: CustomBasemapType
  /**
   * WMTS: service URL or a full template containing {level}/{row}/{col}.
   * XYZ: tile root, `{level}/{col}/{row}` is appended (or `{z}/{x}/{y}` is translated).
   * TMS: tile root, `{level}/{col}/{row}` is appended with a flipped row.
   * MapServer / ImageServer: cached service root, `/tile/{level}/{row}/{col}` is appended.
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
  /** Host uploads return a hostAsset URL; the demo bridge returns an attachment ref backed by IndexedDB. */
  ref?: GeoRef
  error?: GeoError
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

/** Lists the feature layers inside a FileGDB without converting all of them. */
export interface GdbLayersResponse {
  ok: boolean
  layers?: string[]
  error?: GeoError
}

/**
 * What the panel should do with a queued item.
 *   - add: append/register the descriptor (geo_render)
 *   - update: patch an existing descriptor by id (geo_update)
 *   - remove: drop an existing descriptor by id (geo_remove)
 */
export type PendingAction = 'add' | 'update' | 'remove'

/** One item in the host -> panel render queue. */
export interface PendingItem {
  /** Monotonic sequence; also the attempt token echoed by the panel. */
  seq: number
  ts: number
  action: PendingAction
  /** Present for `add`; undefined for `update` / `remove`. */
  descriptor?: GeoLayerDescriptor
  /** Target descriptor id for `update` / `remove`. */
  id?: string
  /** Partial descriptor applied by `update`. */
  patch?: Partial<GeoLayerDescriptor>
  /** Calling session; the sidebar only consumes items for its own session. */
  sessionId?: string
}

export interface PendingListResponse {
  ok: boolean
  items: PendingItem[]
}

/** Queue health reported by the lightweight tab watcher. */
export interface PendingHeadDetails {
  /** Items dropped because the queue exceeded its hard cap. */
  dropped?: number
  /** Items expired by TTL before being consumed. */
  expired?: number
}

/**
 * Browser -> host render receipt for one descriptor queued by geo_render.
 * The host cannot know whether ArcGIS actually drew the layer, so the panel
 * reports the outcome back and geo_render waits for it.
 */
export interface RenderStatusRequest {
  id: string
  state: 'loaded' | 'failed' | 'skipped'
  /**
   * Which receipt this is. A terrain-enabled descriptor produces two receipts
   * (the operational layer and the ground/terrain layer) with the same id.
   * Defaults to `layer` for older panels.
   */
  role?: 'layer' | 'terrain'
  /**
   * Queue attempt (`seq`) this receipt answers. The panel echoes the seq of the
   * pending item it consumed, so a delayed receipt from an older attempt cannot
   * resolve a newer geo_render call. Undefined for legacy panels.
   */
  attempt?: number
  /** Vector layers only; undefined for tiles/services. */
  featureCount?: number
  /** [minX, minY, maxX, maxY] in the view spatial reference. */
  extent?: BBox
  /** WKID of `extent`, so the caller can interpret the numbers. */
  wkid?: number
  error?: GeoError
  note?: string
}

/**
 * Lightweight queue probe used by the always-on tab watcher. It deliberately
 * returns no descriptors: the panel owns consumption and acknowledgement.
 */
export interface PendingHeadResponse {
  ok: boolean
  /** Unconsumed items visible to the session. */
  count: number
  /** Highest sequence among them; 0 when the queue is empty for the session. */
  latestSeq: number
  /** Queue health, so the panel can warn instead of silently losing tasks. */
  dropped?: number
  expired?: number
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

/** Vector layer attributes for the attribute table. */
export interface LayerAttributesResponse {
  ok: boolean
  /** Property keys in discovery order. */
  columns?: string[]
  /** Row objects keyed by column name. */
  rows?: Array<Record<string, unknown>>
  /** Total feature count in the source layer (may exceed rows.length). */
  total?: number
  /** True when rows were capped at the response limit. */
  truncated?: boolean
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
