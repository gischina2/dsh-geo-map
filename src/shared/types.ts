/**
 * Shared contract between the browser half and the DSH host half.
 *
 * The plugin supports exactly 13 source types. Slash variants are modelled as
 * sub-fields so the enum stays at 13 and cannot drift:
 *   - GeoTIFF / COG      -> geotiff + { isCog }
 *   - XYZ / TMS          -> xyz     + { tileScheme: 'xyz' | 'tms' }
 *   - CSV latlon / WKT   -> csv     + { geometryKind }
 */

export const SOURCE_TYPES = [
  'geojson',
  'shapefile',
  'filegdb',
  'csv',
  'geotiff',
  'xyz',
  'wms',
  'wmts',
  'tiles3d',
  'mapserver',
  'featureserver',
  'imageserver',
  'sceneserver',
] as const

export type SourceType = (typeof SOURCE_TYPES)[number]

export type ViewType = '2d' | '3d' | 'auto'

/** [minX, minY, maxX, maxY] in WGS84 unless `crs` says otherwise. */
export type BBox = [number, number, number, number]

/** A reference to the actual data. */
export type GeoRef =
  | { kind: 'url'; url: string; headers?: Record<string, string> }
  | { kind: 'workspacePath'; path: string }
  | { kind: 'attachment'; attachmentId: string; name?: string }
  | { kind: 'dataUri'; dataUri: string; name?: string; mimeType?: string }
  /** A file already materialised by the host and served over HTTP. */
  | { kind: 'hostAsset'; url: string; name?: string }

export interface CsvOptions {
  geometryKind: 'coordinates' | 'wkt'
  longitudeField?: string
  latitudeField?: string
  wktField?: string
  delimiter?: string
  encoding?: string
  hasHeader?: boolean
}

export interface XyzOptions {
  /** XYZ and TMS differ by the Y axis origin; never treat them as identical. */
  tileScheme: 'xyz' | 'tms'
  subDomains?: string[]
  tileSize?: number
  minZoom?: number
  maxZoom?: number
  attribution?: string
}

export interface WmsOptions {
  layers: string[]
  version?: '1.1.1' | '1.3.0'
  styles?: string[]
  format?: string
  transparent?: boolean
  crs?: string
}

export interface WmtsOptions {
  layer: string
  style?: string
  tileMatrixSet?: string
  format?: string
  serviceMode?: 'KVP' | 'RESTful'
}

export interface ArcgisOptions {
  layerId?: number
  token?: string
  sublayers?: number[]
  /** Extra query params appended to the service URL, e.g. `{ token }`. */
  query?: Record<string, string>
}

export interface Tiles3DOptions {
  /** tileset.json URL when the service root is not the tileset itself. */
  tilesetUrl?: string
}

export interface GeoTiffOptions {
  isCog?: boolean
  bands?: number[]
  nodata?: number
  /** Optional colour ramp for single-band DEM. */
  colorRamp?: string[]
}

export interface ShapefileOptions {
  encoding?: string
  layerName?: string
}

export interface FileGdbOptions {
  layerName?: string
}

export interface GeoJsonOptions {
  sourceCrs?: string
}

/** 可选的符号样式：按几何类型选择点形状、线型或面填充图案。 */
export type GeoSymbolSpec = {
  /** 点符号形状 */
  marker?: 'circle' | 'square' | 'triangle' | 'diamond' | 'cross'
  /** 线符号样式 */
  line?: 'solid' | 'dash' | 'dot' | 'dash-dot'
  /** 面符号填充图案 */
  fill?: 'solid' | 'diagonal' | 'cross' | 'horizontal'
  /** 点符号大小（px） */
  size?: number
  /** 线符号宽度（px） */
  width?: number
}

export type GeoRendererSpec =
  | {
      type: 'simple'
      color?: string
      size?: number
      outlineColor?: string
      opacity?: number
      symbol?: GeoSymbolSpec
    }
  | {
      type: 'unique-value'
      field: string
      values?: Array<{ value: string | number; color: string; label?: string }>
    }
  | {
      type: 'class-breaks'
      field: string
      colors?: string[]
      classBreakInfos?: Array<{ min: number; max: number; color: string; label?: string }>
    }
  | {
      type: 'heatmap'
      field?: string
      colorStops?: Array<{ ratio: number; color: string }>
    }

export interface GeoLayerDescriptor {
  /** Contract version, currently 1. */
  version?: 1
  id: string
  sourceType: SourceType
  ref: GeoRef
  title?: string
  /** Source CRS, e.g. `EPSG:4326`, `EPSG:4490`, `EPSG:3857`. */
  crs?: string
  bbox?: BBox
  renderer?: GeoRendererSpec
  viewType?: ViewType
  /** 栅格用途：普通影像或高程数据；不能仅凭单波段自动判定。 */
  rasterRole?: 'imagery' | 'elevation'
  /** 三维中是否将该高程数据加入 map.ground.layers。 */
  terrainEnabled?: boolean
  verticalUnit?: 'meter' | 'foot'
  verticalDatum?: string
  opacity?: number
  visible?: boolean
  popupEnabled?: boolean
  csv?: CsvOptions
  xyz?: XyzOptions
  wms?: WmsOptions
  wmts?: WmtsOptions
  arcgis?: ArcgisOptions
  tiles3d?: Tiles3DOptions
  geotiff?: GeoTiffOptions
  shapefile?: ShapefileOptions
  filegdb?: FileGdbOptions
  geojson?: GeoJsonOptions
  metadata?: Record<string, unknown>
}

export type GeoErrorCode =
  | 'UNSUPPORTED_FORMAT'
  | 'INVALID_REF'
  | 'INVALID_GEOJSON'
  | 'INVALID_CSV'
  | 'MISSING_CRS'
  | 'CONVERT_FAILED'
  | 'CONVERT_TIMEOUT'
  | 'GDAL_UNAVAILABLE'
  | 'TILE_FAILED'
  | 'NETWORK_ERROR'
  | 'CORS_ERROR'
  | 'AUTH_REQUIRED'
  | 'OFFLINE_ASSET_MISSING'
  | 'WEBGL_UNAVAILABLE'
  | 'HOST_UNAVAILABLE'
  | 'CONFIG_INVALID'
  | 'LIMIT_EXCEEDED'
  | 'CANCELLED'

export interface GeoError {
  code: GeoErrorCode
  message: string
  hint?: string
}

export interface GeoProbeInput {
  ref: GeoRef
  /** Optional hint from the caller (chat, tool call, manual panel). */
  hint?: Partial<Pick<GeoLayerDescriptor, 'sourceType' | 'crs' | 'title'>>
  fileName?: string
  /** Small files can be sniffed entirely in the browser. */
  bytes?: Uint8Array
  /** Allow a network probe (WMS/ArcGIS ?f=json etc.). Default false. */
  fetchUrl?: boolean
  timeoutMs?: number
}

export interface GeoProbeDetails {
  fileName?: string
  url?: string
  zipEntries?: string[]
  serviceKind?: string
  layerCount?: number
  crs?: string
  bbox?: BBox
  sizeBytes?: number
}

export interface GeoProbeResult {
  ok: boolean
  sourceType?: SourceType
  /** 0..1 */
  confidence: number
  descriptor?: GeoLayerDescriptor
  details?: GeoProbeDetails
  warnings: string[]
  /** Multi-layer services: candidate layers the user can pick from. */
  options?: { kind: 'wms' | 'wmts'; layers: string[] }
  error?: GeoError
}
