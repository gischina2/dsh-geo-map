/**
 * 标注（Labeling）渲染：点 / 线 / 面复用同一套 LabelClass + TextSymbol 逻辑。
 *
 * 几何类型只影响标注位置语义（LabelClass.labelPlacement），不影响数据结构或
 * 符号构建方式；因此标注配置、字段/表达式、过滤器与样式对点、线、
 * 面图层完全一致，无需按几何类型复制实现。
 *
 * 全部离线：依赖的 LabelClass / TextSymbol / LabelSymbol3D 均打包在本地
 * ArcGIS vendor bundle 中，不触发任何外网请求。
 */
import type { ArcgisModule } from '../arcgis'
import type {
  GeoLabelClassSpec,
  GeoLabelClassStyle,
  GeoLabelingSpec,
  GeoLabelPlacement,
} from '@shared/types'

/* eslint-disable @typescript-eslint/no-explicit-any */

export const DEFAULT_LABEL_STYLE: GeoLabelClassStyle = {
  fontFamily: 'Microsoft YaHei',
  fontWeight: 'normal',
  fontStyle: 'normal',
  fontSize: 13,
  color: '#111827',
  transparency: 0,
  haloEnabled: true,
  haloColor: '#ffffff',
  haloTransparency: 0,
  haloSize: 1,
  backgroundEnabled: false,
  backgroundColor: '#ffffff',
  backgroundTransparency: 0,
  placement: 'center-center',
  offsetX: 0,
  offsetY: 0,
}

const LABEL_PLACEMENTS: readonly GeoLabelPlacement[] = [
  'above-left',
  'above-center',
  'above-right',
  'center-left',
  'center-center',
  'center-right',
  'below-left',
  'below-center',
  'below-right',
]

/**
 * 3×3 锚点到 ArcGIS 5.x 合法 labelPlacement 的换算。
 *
 * 5.x 按几何类型限制 labelPlacement：
 * - point / multipoint：9 个锚点（above/center/below × left/center/right）；
 * - polyline：above-along / center-along / below-along（只取垂直方向）；
 * - polygon / multipatch：always-horizontal。
 *
 * 几何类型未知（图层元数据尚未加载）时返回 undefined：LabelClass 不写
 * labelPlacement，ArcGIS 会按几何类型取默认值且不告警，待元数据就绪后再回填。
 */
export function resolveLabelPlacement(
  geometryType: string | undefined,
  anchor: GeoLabelPlacement,
): string | undefined {
  if (geometryType === 'point' || geometryType === 'multipoint') return anchor
  if (geometryType === 'polyline') {
    if (anchor.startsWith('above-')) return 'above-along'
    if (anchor.startsWith('below-')) return 'below-along'
    return 'center-along'
  }
  if (geometryType === 'polygon' || geometryType === 'multipatch') return 'always-horizontal'
  return undefined
}

/**
 * 本地 `public/fonts/woff2/` 已提供 woff2 字体的字族能力表（key 为小写字族名）。
 * - 2D 在强制复杂塑形（`esri-2d-force-complex-shaping`）下按 `<family>-<weight>-<style>.woff2`
 *   从本地加载并生成字形，不会请求 PBF；因此每个字族只开放已有对应 woff2 文件的字重/斜体组合，
 *   缺失的字重/斜体组合收敛为常规字形（如宋体/黑体/楷体/仿宋无原生粗体，中文字体无斜体），
 *   避免请求不存在的 woff2 引发 404 或空白标签。
 * - Arial / Times New Roman / Courier New 提供 regular/bold/italic/bold-italic 四种真实轮廓
 *   （已内嵌 GB2312 常用汉字回退轮廓）；微软雅黑/等线提供真实粗体；宋体仅常规（Windows 无原生
 *   宋体粗体，`simsunb.ttf` 是 SimSun-ExtB 扩展生僻字库，会缺少常用汉字）。
 * - 未列出的自定义字族（含原 3D 用的 Noto Serif / Ubuntu Mono / Cabin Sketch / Redressed 等
 *   未合并中文字形的小字体）在 2D 回退内置 Arial Unicode MS（本地已有 regular/bold woff2，
 *   覆盖全部中文），保证不裂字、不缺字；3D 则由浏览器直接使用系统字体渲染（缺失时回退本地
 *   woff2 或 sans-serif）。
 */
export const OFFLINE_WOFF2_FONTS: Record<string, { family: string; bold: boolean; italic: boolean }> = {
  'microsoft yahei': { family: 'Microsoft YaHei', bold: true, italic: false },
  simsun: { family: 'SimSun', bold: false, italic: false },
  simhei: { family: 'SimHei', bold: false, italic: false },
  kaiti: { family: 'KaiTi', bold: false, italic: false },
  fangsong: { family: 'FangSong', bold: false, italic: false },
  dengxian: { family: 'DengXian', bold: true, italic: false },
  arial: { family: 'Arial', bold: true, italic: true },
  'times new roman': { family: 'Times New Roman', bold: true, italic: true },
  'courier new': { family: 'Courier New', bold: true, italic: true },
  'arial unicode ms': { family: 'Arial Unicode MS', bold: true, italic: false },
}

/** 解析二维离线 woff2 渲染实际使用的字族/字重/字形（保证对应本地 woff2 一定存在）。 */
export function resolve2DLabelFont(
  style: Pick<GeoLabelClassStyle, 'fontFamily' | 'fontWeight' | 'fontStyle'>,
): { family: string; weight: 'normal' | 'bold'; style: 'normal' | 'italic' } {
  const key = String(style?.fontFamily ?? '').trim().toLowerCase()
  const entry = OFFLINE_WOFF2_FONTS[key]
  const weight = style?.fontWeight === 'bold' ? 'bold' : 'normal'
  const fontStyle = style?.fontStyle === 'italic' ? 'italic' : 'normal'
  if (!entry) {
    // 未知字族：回退本地全量中文字库 Arial Unicode MS（仅 regular/bold woff2，斜体不请求）。
    return { family: 'Arial Unicode MS', weight, style: 'normal' }
  }
  return {
    family: entry.family,
    weight: entry.bold || weight === 'normal' ? weight : 'normal',
    style: entry.italic ? fontStyle : 'normal',
  }
}

export function createLabelStyle(): GeoLabelClassStyle {
  return { ...DEFAULT_LABEL_STYLE }
}

/** 新建一个标注类：默认以字段命名，样式沿用面板默认值。 */
export function createLabelClass(index: number, field?: string): GeoLabelClassSpec {
  const trimmed = typeof field === 'string' ? field.trim() : ''
  return {
    id: `lc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed || `标注类 ${index + 1}`,
    field: trimmed,
    expression: '',
    where: '',
    style: createLabelStyle(),
    minScale: 0,
    maxScale: 0,
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeStyle(input: Partial<GeoLabelClassStyle> | undefined): GeoLabelClassStyle {
  const style = input ?? {}
  const base = DEFAULT_LABEL_STYLE
  const placement = LABEL_PLACEMENTS.includes(style.placement as GeoLabelPlacement)
    ? (style.placement as GeoLabelPlacement)
    : base.placement
  return {
    fontFamily: typeof style.fontFamily === 'string' && style.fontFamily.trim() ? style.fontFamily : base.fontFamily,
    fontWeight: style.fontWeight === 'bold' ? 'bold' : 'normal',
    fontStyle: style.fontStyle === 'italic' ? 'italic' : 'normal',
    fontSize: clamp(finiteNumber(style.fontSize, base.fontSize), 1, 200),
    color: normalizeHex(style.color, base.color),
    transparency: clamp(finiteNumber(style.transparency, base.transparency), 0, 100),
    haloEnabled: style.haloEnabled === true,
    haloColor: normalizeHex(style.haloColor, base.haloColor),
    haloTransparency: clamp(finiteNumber(style.haloTransparency, base.haloTransparency), 0, 100),
    haloSize: clamp(finiteNumber(style.haloSize, base.haloSize), 0, 20),
    backgroundEnabled: style.backgroundEnabled === true,
    backgroundColor: normalizeHex(style.backgroundColor, base.backgroundColor),
    backgroundTransparency: clamp(finiteNumber(style.backgroundTransparency, base.backgroundTransparency), 0, 100),
    placement,
    offsetX: clamp(finiteNumber(style.offsetX, base.offsetX), -200, 200),
    offsetY: clamp(finiteNumber(style.offsetY, base.offsetY), -200, 200),
  }
}

/** 兼容旧数据 / 缺省字段：补全默认值并过滤非法标注类。 */
export function normalizeLabeling(input?: GeoLabelingSpec | null): GeoLabelingSpec {
  const raw = input && typeof input === 'object' ? input : undefined
  const seen = new Set<string>()
  const classes: GeoLabelClassSpec[] = []
  for (const item of Array.isArray(raw?.classes) ? raw!.classes : []) {
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' && item.id ? item.id : `lc-${classes.length + 1}`
    if (seen.has(id)) continue
    seen.add(id)
    classes.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.field || `标注类 ${classes.length + 1}`,
      field: typeof item.field === 'string' ? item.field : '',
      expression: typeof item.expression === 'string' ? item.expression : '',
      where: typeof item.where === 'string' ? item.where : '',
      style: normalizeStyle(item.style),
      minScale: typeof item.minScale === 'number' && item.minScale > 0 ? item.minScale : 0,
      maxScale: typeof item.maxScale === 'number' && item.maxScale > 0 ? item.maxScale : 0,
    })
  }
  return { enabled: raw?.enabled === true, classes }
}

/** 当前标注类实际生效的 Arcade 表达式：显式表达式优先，否则由字段自动生成。 */
export function labelExpressionOf(spec: Pick<GeoLabelClassSpec, 'field' | 'expression'>): string {
  const explicit = typeof spec.expression === 'string' ? spec.expression.trim() : ''
  if (explicit) return explicit
  const field = typeof spec.field === 'string' ? spec.field.trim() : ''
  if (!field) return ''
  // 普通标识符用点号访问，含空格 / 中文等字符用下标访问。
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(field)
    ? `$feature.${field}`
    : `$feature[${JSON.stringify(field)}]`
}

export function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    const raw = value.trim()
    const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(raw)
    if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase()
    const full = /^#?([0-9a-f]{6})$/i.exec(raw)
    if (full) return `#${full[1]!.toLowerCase()}`
  }
  return fallback
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeHex(hex, '#111827')
  const num = Number.parseInt(normalized.slice(1), 16)
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255]
}

/** 面板透明度（0 = 不透明，100 = 全透明）→ ArcGIS RGBA 数组。 */
export function colorWithAlpha(hex: string, transparency = 0): [number, number, number, number] {
  const [r, g, b] = hexToRgb(hex)
  const t = clamp(finiteNumber(transparency, 0), 0, 100)
  return [r, g, b, Math.round(255 * (1 - t / 100))]
}

export function buildLabelSymbol(arcgis: ArcgisModule, style: GeoLabelClassStyle, scene: boolean): any {
  const color = colorWithAlpha(style.color, style.transparency)
  const haloColor = colorWithAlpha(style.haloColor, style.haloTransparency)
  const backgroundColor = colorWithAlpha(style.backgroundColor, style.backgroundTransparency)

  if (scene && typeof arcgis.LabelSymbol3D === 'function' && typeof arcgis.TextSymbol3DLayer === 'function') {
    const layerProps: Record<string, any> = {
      material: { color },
      size: style.fontSize,
      font: {
        // 3D 文字由 Canvas FontFace 渲染：优先使用用户系统字体（本地 Windows 中文字体可直接使用），
        // 系统缺失时 SDK 自动从本地 `${fontsUrl}/woff2/` 加载对应 woff2（已随包提供），再退 sans-serif。
        family: style.fontFamily || DEFAULT_LABEL_STYLE.fontFamily,
        weight: style.fontWeight,
        style: style.fontStyle,
      },
    }
    if (style.haloEnabled) layerProps.halo = { color: haloColor, size: style.haloSize }
    if (style.backgroundEnabled) layerProps.background = { color: backgroundColor }
    return new arcgis.LabelSymbol3D({ symbolLayers: [new arcgis.TextSymbol3DLayer(layerProps)] })
  }

  // 二维标注开启复杂塑形后按本地 woff2 字体轮廓渲染（不走 PBF fontstack），
  // 所选字族、粗体、斜体均按真实字体字形绘制；未知字族回退 Arial Unicode MS。
  return new arcgis.TextSymbol({
    color,
    font: {
      ...resolve2DLabelFont(style),
      size: style.fontSize,
    },
    haloColor: style.haloEnabled ? haloColor : null,
    haloSize: style.haloEnabled ? style.haloSize : 0,
    backgroundColor: style.backgroundEnabled ? backgroundColor : null,
    xoffset: style.offsetX,
    yoffset: style.offsetY,
  })
}

export interface ApplyLabelingOptions {
  /** 三维视图使用 LabelSymbol3D；二维视图使用 TextSymbol。 */
  scene?: boolean
}

// 密集点图层的标注降采样不在这里做：它需要跟随视图范围动态采样，
// 由 view.ts 持有的 densePointLabels 模块在图层加入 / 标注更新 / 视野变化时维护。

/**
 * 把标注配置应用到任意支持 labelingInfo 的矢量图层（FeatureLayer /
 * GeoJSONLayer / CSVLayer）。点、线、面共用这一入口：LabelClass 的字段、
 * 表达式、过滤、比例范围与符号完全一致，几何差异由 ArcGIS 依据图层
 * geometryType 解释 labelPlacement。
 */
export function applyLabeling(
  arcgis: ArcgisModule,
  layer: any,
  labeling?: GeoLabelingSpec | null,
  options: ApplyLabelingOptions = {},
): void {
  if (!arcgis || !layer || !('labelingInfo' in layer)) return
  const spec = normalizeLabeling(labeling)
  const scene = options.scene === true
  if (!scene) arcgis.has?.add?.('esri-2d-force-complex-shaping', true, false, true)
  const geometryType = typeof layer.geometryType === 'string' && layer.geometryType ? layer.geometryType : undefined
  const classes: any[] = []
  const anchors: GeoLabelPlacement[] = []
  for (const cls of spec.classes) {
    const expression = labelExpressionOf(cls)
    if (!expression) continue
    const properties: Record<string, any> = {
      name: cls.name || cls.field || '标注类',
      labelExpressionInfo: { expression },
      symbol: buildLabelSymbol(arcgis, cls.style, scene),
      minScale: typeof cls.minScale === 'number' && cls.minScale > 0 ? cls.minScale : 0,
      maxScale: typeof cls.maxScale === 'number' && cls.maxScale > 0 ? cls.maxScale : 0,
    }
    // 5.x 的 labelPlacement 合法值随几何类型变化；几何未知时先不写，
    // 由 ArcGIS 按类型取默认值（不告警），元数据就绪后再回填用户锚点。
    const placement = resolveLabelPlacement(geometryType, cls.style.placement)
    if (placement) properties.labelPlacement = placement
    if (geometryType === 'polygon' || geometryType === 'multipolygon') {
      // 面标注不做碰撞避让：否则相邻面或底图标注冲突时，部分面会漏掉标注。
      properties.deconflictionStrategy = 'none'
    }
    const where = typeof cls.where === 'string' ? cls.where.trim() : ''
    if (where) properties.where = where
    classes.push(new arcgis.LabelClass(properties))
    anchors.push(cls.style.placement)
  }
  // 记录用户配置的标注启用意图与原始 3×3 锚点（不随临时挂起 labelsVisible / 视野抽样改写），
  // 供密集视野抽样与面伴随层区分「用户关闭标注」与「交互/采样临时隐藏」。
  layer.__dshLabelSpecEnabled = Boolean(spec.enabled && classes.length > 0)
  layer.__dshLabelAnchors = anchors
  layer.labelingInfo = classes
  layer.labelsVisible = Boolean(spec.enabled && classes.length > 0)
  // 标注配置更新后以新的可见性为准，清除交互隐藏的恢复标记，
  // 避免交互结束时把用户刚刚关闭的标注又恢复出来。
  if ('__dshResumeLabels' in layer) layer.__dshResumeLabels = false

  // 首次构建时图层通常尚未加载（geometryType 未知）。等元数据就绪后
  // 按几何类型回填 labelPlacement；期间样式再次更新时旧回调自动失效。
  if (!geometryType && typeof layer.when === 'function') {
    const token = {}
    layer.__dshLabelPlacementToken = token
    Promise.resolve(layer.when())
      .then(() => {
        if (layer.destroyed || layer.__dshLabelPlacementToken !== token) return
        const resolvedType = typeof layer.geometryType === 'string' && layer.geometryType ? layer.geometryType : undefined
        if (!resolvedType) return
        const current: any[] = Array.isArray(layer.labelingInfo) ? layer.labelingInfo : []
        if (current.length === 0) return
        let changed = false
        const polygonType = resolvedType === 'polygon' || resolvedType === 'multipolygon'
        const next = current.map((lc, index) => {
          const anchor = anchors[index]
          if (!anchor) return lc
          const placement = resolveLabelPlacement(resolvedType, anchor)
          const needsDeconflict = polygonType && lc.deconflictionStrategy !== 'none'
          if ((!placement || lc.labelPlacement === placement) && !needsDeconflict) return lc
          const clone = typeof lc.clone === 'function' ? lc.clone() : lc
          if (placement) clone.labelPlacement = placement
          if (polygonType) clone.deconflictionStrategy = 'none'
          changed = true
          return clone
        })
        if (changed) layer.labelingInfo = next
      })
      .catch(() => undefined)
  }
}
