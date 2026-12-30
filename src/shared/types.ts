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
  'vectortileserver',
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
  /**
   * SceneServer layer subtype. When omitted, buildLayer resolves it from the
   * service metadata (`type` / `layerType`). Explicit value wins and is used
   * as a fallback when metadata is unreachable (e.g. CORS).
   */
  sceneSubtype?: 'scene' | 'building' | 'pointcloud' | 'integratedmesh' | 'voxel'
}

export interface Tiles3DOptions {
  /** tileset.json URL when the service root is not the tileset itself. */
  tilesetUrl?: string
  /** 显式子类型兜底；留空时由 buildLayer 读取 tileset.json 自动解析。 */
  subtype?: 'integratedmesh' | 'gaussiansplat'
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

/** Reference to a locally bundled, self-authored CIM symbol. */
export interface GeoCimSymbolRef {
  /** Path relative to the symbols asset root, e.g. `cim/point/circle.json`. */
  src: string
  /** Stable symbol id from the manifest. */
  id: string
  /** Human-readable label. */
  title?: string
  /** Geometry bucket the symbol belongs to; point/line/polygon never cross-load. */
  geometry?: 'point' | 'line' | 'polygon'
}

/**
 * 已选 CIM 符号的详细样式覆盖（在线符号样式面板）：
 * - 颜色：主色整体重着色 / 填充颜色 / 笔划颜色
 * - 透明度：填充、笔划、矢量标记（0 = 不透明，100 = 完全透明）
 * - 几何：笔划宽度、矢量标记大小与旋转、标记分布方式
 */
export interface GeoCimStyleOverrides {
  /** 主色：按色相/饱和度整体重着色（矢量标记颜色），保留明暗层次。 */
  color?: string
  /** 实心填充颜色。 */
  fill?: string
  /** 实线笔划 / 轮廓颜色。 */
  stroke?: string
  /** 填充透明度 0-100。 */
  fillTransparency?: number
  /** 笔划透明度 0-100。 */
  strokeTransparency?: number
  /** 矢量标记透明度 0-100（作用于标记图形内部的填充与描边）。 */
  markerTransparency?: number
  /** 笔划 / 轮廓宽度（px）。 */
  strokeWidth?: number
  /** 矢量标记大小（px）。 */
  markerSize?: number
  /** 矢量标记旋转角度（度，0-360）。 */
  markerRotation?: number
  /** 矢量标记分布：固定网格 / 随机分布。 */
  markerPlacement?: 'fixed' | 'random'
  /** 点符号锚点（3×3 网格）：决定符号相对地理点的对齐位置。 */
  anchorPoint?: GeoLabelPlacement
  /** 分类/分级渲染按类颜色统一着色（保留中性留白，仅由渲染器内部传入）。 */
  flatColor?: string
  /** 整体不透明度倍率 0-1：与各颜色层最终 alpha 相乘（不改 RGB），仅由渲染器按 GeoRendererSpec.opacity 内部传入。 */
  alphaScale?: number
}

/** @deprecated 旧名称，保留兼容；等价于 GeoCimStyleOverrides。 */
export type GeoCimColorOverrides = GeoCimStyleOverrides

/** 标注类锚点（3×3 位置网格），点/线/面三种几何复用同一套 LabelClass 语义。 */
export type GeoLabelPlacement =
  | 'above-left'
  | 'above-center'
  | 'above-right'
  | 'center-left'
  | 'center-center'
  | 'center-right'
  | 'below-left'
  | 'below-center'
  | 'below-right'

/** 标注样式（对应在线「标注样式」面板：字体 / 大小 / 颜色 / 透明度 / 晕圈 / 背景 / 偏移）。 */
export interface GeoLabelClassStyle {
  /** 字体族，例如 `Microsoft YaHei`。 */
  fontFamily: string
  fontWeight: 'normal' | 'bold'
  fontStyle: 'normal' | 'italic'
  /** 字号（points）。 */
  fontSize: number
  /** 文字颜色 #rrggbb。 */
  color: string
  /** 文字透明度 0-100（0 = 不透明）。 */
  transparency: number
  /** 文字晕圈（描边）。 */
  haloEnabled: boolean
  haloColor: string
  haloTransparency: number
  /** 晕圈大小（points）。 */
  haloSize: number
  /** 文字背景框。 */
  backgroundEnabled: boolean
  backgroundColor: string
  backgroundTransparency: number
  /** 3×3 位置网格选择的锚点。 */
  placement: GeoLabelPlacement
  /** 偏移（points），正值向右 / 向下。 */
  offsetX: number
  offsetY: number
}

/** 单个标注类：字段/表达式 + 过滤器 + 样式 + 可见比例范围。 */
export interface GeoLabelClassSpec {
  id: string
  /** 标注类显示名（默认跟随字段名，可重命名）。 */
  name: string
  /** 标注字段；`expression` 为空时自动生成 `$feature.<field>`。 */
  field?: string
  /** Arcade 表达式；非空时优先于 `field`。 */
  expression?: string
  /** SQL 过滤器（对应 LabelClass.where）。 */
  where?: string
  style: GeoLabelClassStyle
  /** 可见范围：minScale 为世界端（放大超过该比例隐藏），0 表示不限制。 */
  minScale?: number
  /** 可见范围：maxScale 为房间端（缩小超过该比例隐藏），0 表示不限制。 */
  maxScale?: number
}

/** 图层标注配置：点 / 线 / 面共享同一结构与渲染逻辑。 */
export interface GeoLabelingSpec {
  enabled: boolean
  classes: GeoLabelClassSpec[]
}

/** 可选的符号样式：按几何类型选择点形状、线型或面填充图案。 */
export type GeoSymbolSpec = {
  /** 点符号形状（旧版内置形状，向后兼容） */
  marker?: 'circle' | 'square' | 'triangle' | 'diamond' | 'cross'
  /** 线符号样式（旧版内置线型 + 扩展线型，均为 ArcGIS SimpleLineSymbolStyle 合法值） */
  line?: 'solid' | 'dash' | 'dot' | 'dash-dot' | 'long-dash' | 'long-dash-dot' | 'short-dash' | 'short-dot'
  /** 面符号填充图案（旧版内置图案，向后兼容） */
  fill?: 'solid' | 'diagonal' | 'cross' | 'horizontal'
  /** 点符号大小（px） */
  size?: number
  /** 点/面符号轮廓颜色（智能制图点面模板使用） */
  outlineColor?: string
  /** 点/面符号轮廓宽度（px） */
  outlineWidth?: number
  /** 线符号宽度（px） */
  width?: number
  /** 自建 CIM 符号引用；存在时优先于上面的内置形状。 */
  cimRef?: GeoCimSymbolRef
  /** 自建 CIM 符号的详细样式覆盖（颜色 / 透明度 / 宽度 / 标记参数）。 */
  cimColors?: GeoCimStyleOverrides
  /** 非 CIM 内置点符号固定旋转角（度，0..360）。 */
  angle?: number
  /** 面/线轮廓线型（SimpleLineSymbol.style 合法值，如 solid/dash/dot/dash-dot 等）。 */
  outlineStyle?: string
  /** 自定义图片符号 URL 或 dataURL（PictureMarkerSymbol，仅点几何；选回内置/CIM 时清除）。 */
  url?: string
}

/** 大小视觉变量配置。 */
export interface GeoVisualVariableOptions {
  size?: {
    enabled?: boolean
    field?: string
    valueExpression?: string
    minSize?: number
    maxSize?: number
    minValue?: number
    maxValue?: number
  }
}

/** 定位分类渲染器中的单个类别（唯一值按原始取值，分级按数组下标）。 */
export type GeoClassSymbolTarget =
  | { kind: 'unique'; value: string | number }
  | { kind: 'break'; index: number }

export type GeoRendererSpec =
  | {
      type: 'simple'
      color?: string
      size?: number
      outlineColor?: string
      opacity?: number
      symbol?: GeoSymbolSpec
      visualVariables?: GeoVisualVariableOptions
      legendTitle?: string
    }
  | {
      type: 'unique-value'
      /** 与 valueExpression 互斥，二选一非空。 */
      field?: string
      valueExpression?: string
      valueExpressionTitle?: string
      /** 第二属性字段（类型和大小等双变量模板）。 */
      secondaryField?: string
      sizeRange?: [number, number]
      sizeMinValue?: number
      sizeMaxValue?: number
      visualVariables?: GeoVisualVariableOptions
      legendTitle?: string
      values?: Array<{
        value: string | number
        color: string
        label?: string
        hiddenInLegend?: boolean
        /** 该类别专属的符号覆盖（填充样式/轮廓/CIM 等）；设置后整份替代共用 symbol，只影响本类别。 */
        symbol?: GeoSymbolSpec
      }>
      /** 分类共用的基础符号（形状/大小等）；各类颜色仍由 color 决定。 */
      symbol?: GeoSymbolSpec
      /** 统一颜色：存在时所有分类改用此颜色，关闭后恢复各类 color。 */
      unifiedColor?: string
      /** 不透明度 0..1（省略时按 1 处理）。 */
      opacity?: number
      /** 未匹配值/被隐藏值兜底符号开关；未设置时保持默认灰色兜底行为。 */
      showDefault?: boolean
      defaultColor?: string
      defaultLabel?: string
      defaultOpacity?: number
      includeDefaultInLegend?: boolean
      /** 隐藏值映射，key 为 uniqueValueKey(value)（JSON.stringify(value)），值为 true 表示隐藏。 */
      hiddenValues?: Record<string, boolean>
    }
  | {
      type: 'class-breaks'
      /** 与 valueExpression 互斥，二选一非空。 */
      field?: string
      valueExpression?: string
      valueExpressionTitle?: string
      /** 第二属性字段（颜色和大小等双变量模板）。 */
      secondaryField?: string
      sizeRange?: [number, number]
      sizeMinValue?: number
      sizeMaxValue?: number
      visualVariables?: GeoVisualVariableOptions
      legendTitle?: string
      colors?: string[]
      /** width 可选：指定该级线宽（px），用于线大小分级（MapViewer 大小模板）。 */
      /** size 可选：指定该级点符号大小（px），用于点大小分级。 */
      classBreakInfos?: Array<{
        min: number
        max: number
        color: string
        label?: string
        width?: number
        size?: number
        /** 该分级专属的符号覆盖；设置后整份替代共用 symbol，只影响本分级。 */
        symbol?: GeoSymbolSpec
      }>
      /** 分级共用的基础符号（形状/大小等）；各级颜色仍由 color 决定。 */
      symbol?: GeoSymbolSpec
      /** 统一颜色：存在时所有分级改用此颜色，关闭后恢复各级 color。 */
      unifiedColor?: string
      /** 不透明度 0..1（省略时按 1 处理）。 */
      opacity?: number
      /** 划分依据字段（值除以该字段数值后再分级），仅用于数值分级。 */
      normalizationField?: string
      /** 未匹配值/null/NaN/超出分级范围要素的兜底符号配置。 */
      showDefault?: boolean
      defaultColor?: string
      defaultLabel?: string
      defaultOpacity?: number
      includeDefaultInLegend?: boolean
    }
  | {
      type: 'heatmap'
      field?: string
      colorStops?: Array<{ ratio: number; color: string }>
      /** 热力色带预设 id（样式选项回显用） */
      rampId?: string
      /** 影响区域半径（pt），SDK 默认 18 */
      radius?: number
      /** 高斯模糊半径（px），SDK 运行时属性，默认约 10 */
      blurRadius?: number
      minDensity?: number
      maxDensity?: number
      referenceScale?: number
      legendOptions?: { title?: string; minLabel?: string; maxLabel?: string }
      /** 热力色带不透明度 0..1：写入 colorStops 颜色 alpha（区别于 descriptor.opacity 图层整体不透明度）。 */
      opacity?: number
    }
  | {
      type: 'dot-density'
      /** 单字段模式：与 fields 二选一。 */
      field?: string
      color?: string
      /** 多字段模式：与 field 二选一。 */
      fields?: Array<{ field: string; color: string }>
      /** 每个点代表的数值（>0）。 */
      dotValue?: number
      /** 点大小（px，1..10）。 */
      dotSize?: number
      referenceScale?: number
      backgroundColor?: string
      opacity?: number
      legendTitle?: string
      legendOptions?: { title?: string; unit?: string }
    }

/**
 * Popup template config. `title` overrides the layer title; `fields` lists the
 * fields to show and their display labels. When `fields` is omitted, all fields
 * are shown with their source alias.
 */
export interface GeoPopupSpec {
  /** Popup title. Empty/undefined falls back to the layer title. */
  title?: string
  /** Ordered field list; only listed fields are shown. */
  fields?: Array<{ name: string; label?: string }>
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
  /** 自绘图例标题（空值回退图层 title / 「图例」）。 */
  legendTitle?: string
  /** 是否在地图上悬浮显示该图层自绘图例，默认 false。 */
  legendVisible?: boolean
  /** showInLegend 为 legendVisible 的兼容别名。 */
  showInLegend?: boolean
  /** 标注要素配置（标注类 / 标注样式）；点、线、面向量图层复用同一实现。 */
  labeling?: GeoLabelingSpec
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
  /** Popup title + field display config. */
  popup?: GeoPopupSpec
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
  /** 所属用户图层组 id；为空表示未分组（顶层独立图层）。 */
  groupId?: string
  metadata?: Record<string, unknown>
}

/** 用户自定义图层组元信息；组内图层通过 GeoLayerDescriptor.groupId 关联，叠放顺序仍由 descriptors 顺序决定。 */
export interface LayerGroupMeta {
  id: string
  title: string
  /** 图层列表中是否展开显示组内图层（仅控制面板折叠，不影响地图显隐）。 */
  expanded: boolean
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
  | 'COMMAND_FAILED'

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
  options?: { kind: 'wms' | 'wmts' | 'featureserver'; layers: string[] }
  error?: GeoError
}
