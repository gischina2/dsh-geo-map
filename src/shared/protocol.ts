import type { BBox, GeoError, GeoLayerDescriptor, GeoRef, LayerGroupMeta, SourceType, ViewType } from './types'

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
  /** Optional per-layer feature counts (featureCount = 0 means an empty layer; -1 unknown). */
  layerDetails?: Array<{ name: string; featureCount: number }>
  error?: GeoError
}

/**
 * What the panel should do with a queued item.
 *   - add: append/register the descriptor (geo_render)
 *   - update: patch an existing descriptor by id (geo_update)
 *   - remove: drop an existing descriptor by id (geo_remove)
 */
export type PendingAction = 'add' | 'update' | 'remove' | 'command'

/**
 * 对话工具下发给地图面板的即时命令：不修改图层描述符本身，而是触发面板端行为
 * （字段驱动智能制图 / 打开属性表）。复用 pending 队列的会话路由与自动开页签，
 * 面板执行后通过 /api/command-result 回执结构化结果。
 */
export type ClientCommand =
  | {
      kind: 'smart-style'
      layerId: string
      /** 制图字段名；与 valueExpression 互斥；template 为 location 或 heatmap 时可省略。 */
      field?: string
      /** Arcade 表达式源码；与 field 互斥。 */
      valueExpression?: string
      valueExpressionTitle?: string
      /** 第二数值字段（颜色和大小 / 类型和大小模板）。 */
      secondaryField?: string
      /** 面板智能制图模板；显式指定时优先于旧版 method。 */
      template?: 'location' | 'color' | 'size' | 'unique' | 'heatmap' | 'dot-density' | 'color-size' | 'unique-size'
      /** 点密度模板参数：每个点代表值、点大小、点颜色。 */
      dotValue?: number
      dotSize?: number
      color?: string
      /** 双变量大小范围 [minPx, maxPx]。 */
      sizeRange?: [number, number]
  sizeMinValue?: number
  sizeMaxValue?: number
      /** 旧版生成方式（auto/unique/class-breaks）或面板 5 种分级方法。 */
      method?: 'auto' | 'unique' | 'class-breaks' | 'natural-breaks' | 'equal-interval' | 'quantile' | 'std-dev' | 'manual'
      /** 分级数，默认 5，范围 1..10（与面板一致）。 */
      classes?: number
      /** 颜色模板色带 id（如 blue/teal/green/yor/orange/purple/grays 或色带图库 id）。 */
      rampId?: string
      /** 唯一值色板 id（如 smart/classic/soft/earth，或连续色带 id）。 */
      paletteId?: string
      /** 唯一值配色方案类型：discrete（固定色块循环复用，默认）/ continuous（连续色带等距插值）。 */
      paletteMode?: 'continuous' | 'discrete'
      theme?: 'high-to-low' | 'low-to-high' | 'diverging' | 'above-below' | 'above' | 'below' | 'center' | 'extreme'
      /** 翻转色带颜色，与主题解耦。 */
      reverseRamp?: boolean
      /** 标准差方法倍数（0.5 / 1 / 2，默认 1）。 */
      stdDevMultiplier?: number
      /** 手动分级内部断点（method=manual 时使用，严格递增有限数值）。 */
      manualBreaks?: number[]
      /** 中间断点取整步长，0 表示不取整。 */
      roundClasses?: number
      /** 主题参考值（默认样本均值）。 */
      themeAnchor?: number
      /** center 主题半宽（默认 0.5 * stdDev）。 */
      themeBandWidth?: number
      /** 划分依据数值字段（值除以该字段值后分级）。 */
      normalizationField?: string
      /** 唯一值类别数上限（0/undefined = 全部，安全上限 500）。 */
      uniqueLimit?: number
    }
  | {
      kind: 'attribute-table'
      layerId: string
      /** 默认 true；false 表示关闭属性表。 */
      open?: boolean
      /** 打开时预填的搜索过滤关键词。 */
      keyword?: string
    }

/** 面板执行命令后的回执。 */
export interface CommandResultRequest {
  /** 对应 PendingItem.seq，用于把回执匹配回等待中的工具调用。 */
  seq: number
  ok: boolean
  /** 结构化结果：智能制图的 renderer/stats，或属性表打开状态。 */
  data?: unknown
  error?: GeoError
}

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
  /** Present for `command`. */
  command?: ClientCommand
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
  /** 用户自定义图层组列表（未传旧版本 host 时可能缺省）。 */
  groups?: LayerGroupMeta[]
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
  /** 用户自定义图层组元信息；缺省时 host 不改动已存分组。 */
  groups?: LayerGroupMeta[]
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
