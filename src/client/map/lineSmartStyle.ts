import type { GeoRendererSpec, GeoSymbolSpec } from '@shared/types'

/**
 * 线图层智能制图（参照 GeoScene MapViewer「样式 → 智能制图」）：
 * - 模板：位置(单一符号) / 计数和数量(颜色) / 计数和数量(大小) / 类型(唯一值符号)
 * - 样式选项：色带与色板、主题（高到低/低到高/冷暖发散）、划分方法与分级数、
 *   线宽大小范围（min/max 像素）、基础线宽与线型模式、透明度。
 *
 * 纯函数负责断点计算与 GeoRendererSpec 生成（不依赖 ArcGIS，便于单测与缓存复用）；
 * 采样值缓存由面板持有，切换色带/宽度/线型等参数时无需重复请求服务。
 */

export type LineSmartTemplate = 'location' | 'color' | 'size' | 'unique'
export type LineSmartMethod = 'natural-breaks' | 'equal-interval' | 'quantile'
export type LineSmartTheme = 'high-to-low' | 'low-to-high' | 'diverging'

export interface LineSmartParams {
  field?: string
  template: LineSmartTemplate
  /** 颜色模板的色带 id */
  rampId?: string
  /** 唯一值模板的色板 id */
  paletteId?: string
  /** 主题（颜色方向） */
  theme?: LineSmartTheme
  /** 分级数（2..7） */
  classes?: number
  /** 分级方法 */
  method?: LineSmartMethod
  /** 大小模板最小线宽（px） */
  minWidth?: number
  /** 大小模板最大线宽（px） */
  maxWidth?: number
  /** 基础线宽（px，单色/颜色/唯一值模板使用） */
  baseWidth?: number
  /** 线型模式 */
  lineStyle?: NonNullable<GeoSymbolSpec['line']>
  /** 基础颜色（单色/大小模板使用） */
  color?: string
  /** 不透明度 0..1（renderer.opacity，与 simple.opacity 语义一致） */
  opacity?: number
  /** 唯一值模板中单值自定义颜色（按字符串化 value 索引） */
  valueColors?: Record<string, string>
  /** 唯一值模板展示的类别数上限（0/undefined = 全部，安全上限 500） */
  uniqueLimit?: number
}

export interface ColorRampDef {
  id: string
  label: string
  /** 从浅到深（或低值端到高值端）排列的锚点色 */
  colors: string[]
}

export interface UniquePaletteDef {
  id: string
  label: string
  colors: string[]
}

/** MapViewer 风格连续色带（浅→深，主题反转由 theme 控制）。 */
export const LINE_COLOR_RAMPS: ColorRampDef[] = [
  { id: 'blue', label: '蓝色', colors: ['#eff6ff', '#93c5fd', '#3b82f6', '#1d4ed8', '#1e3a8a'] },
  { id: 'teal', label: '青绿', colors: ['#f0fdfa', '#99f6e4', '#2dd4bf', '#0d9488', '#134e4a'] },
  { id: 'green', label: '绿色', colors: ['#f0fdf4', '#bbf7d0', '#4ade80', '#16a34a', '#14532d'] },
  { id: 'yor', label: '黄橙红', colors: ['#fefce8', '#fde047', '#fb923c', '#ef4444', '#7f1d1d'] },
  { id: 'orange', label: '橙色', colors: ['#fff7ed', '#fdba74', '#fb923c', '#ea580c', '#7c2d12'] },
  { id: 'purple', label: '紫色', colors: ['#faf5ff', '#e9d5ff', '#c084fc', '#9333ea', '#4c1d95'] },
  { id: 'grays', label: '灰度', colors: ['#f8fafc', '#cbd5e1', '#94a3b8', '#475569', '#1e293b'] },
]

/** MapViewer 冷暖发散色带（低值蓝 → 中值浅色 → 高值红）。 */
export const DIVERGING_RAMP_COLORS = ['#2166ac', '#92c5de', '#f7f7f7', '#f4a582', '#b2182b']

export const LINE_UNIQUE_PALETTES: UniquePaletteDef[] = [
  // 首套对齐 MapViewer 默认分类色板观感（红/青/黄绿/紫/橙…）
  { id: 'smart', label: '标准', colors: ['#ef4444', '#06b6d4', '#a3c614', '#9333b8', '#f59e0b', '#ec4899', '#10b981', '#6366f1'] },
  { id: 'classic', label: '经典', colors: ['#2dd4bf', '#38bdf8', '#818cf8', '#f472b6', '#fb923c', '#facc15', '#a3e635', '#f87171'] },
  { id: 'soft', label: '柔和', colors: ['#7dd3fc', '#86efac', '#fde047', '#fdba74', '#f9a8d4', '#c4b5fd', '#5eead4', '#e2e8f0'] },
  { id: 'earth', label: '大地', colors: ['#7f5539', '#b08968', '#606c38', '#283618', '#dda15e', '#bc6c25', '#457b9d', '#8d99ae'] },
]

export const LINE_STYLE_OPTIONS: Array<{ value: NonNullable<GeoSymbolSpec['line']>; label: string }> = [
  { value: 'solid', label: '实线' },
  { value: 'dash', label: '虚线' },
  { value: 'dot', label: '点线' },
  { value: 'dash-dot', label: '点划线' },
  { value: 'long-dash', label: '长虚线' },
  { value: 'long-dash-dot', label: '长点划线' },
  { value: 'short-dash', label: '短虚线' },
  { value: 'short-dot', label: '密点线' },
]

const NUMERIC_FIELD_TYPES = new Set(['integer', 'small-integer', 'long', 'long-integer', 'double', 'float', 'single'])
const DEFAULT_BASE_COLOR = '#0f766e'
const DEFAULT_OPACITY = 1
const SAMPLE_LIMIT = 10000
/** 唯一值安全上限：默认尽量全部着色，避免高基数分类字段大片落入灰色默认符号。 */
export const LINE_UNIQUE_LIMIT = 500

/** 归一化唯一值数量上限：0/undefined 返回安全上限（即全部），正数夹在 [1, 500]。 */
export function normalizeUniqueLimit(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return LINE_UNIQUE_LIMIT
  return Math.max(1, Math.min(LINE_UNIQUE_LIMIT, Math.round(value)))
}
const MIN_CLASSES = 2
const MAX_CLASSES = 7

export function clampClasses(value?: number): number {
  if (value === undefined || !Number.isFinite(value)) return 5
  return Math.max(MIN_CLASSES, Math.min(MAX_CLASSES, Math.round(value)))
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

export function isNumericFieldType(type?: string): boolean {
  return Boolean(type && NUMERIC_FIELD_TYPES.has(type))
}

export function fieldKindOf(layer: any, fieldName: string): 'numeric' | 'categorical' {
  const fields: any[] = Array.isArray(layer?.fields) ? layer.fields : []
  const f = fields.find(item => item?.name === fieldName)
  return f && isNumericFieldType(f.type) ? 'numeric' : 'categorical'
}

export function listLineMappingFields(layer: any): Array<{ name: string; alias: string; numeric: boolean }> {
  const fields: any[] = Array.isArray(layer?.fields) ? layer.fields : []
  const list: Array<{ name: string; alias: string; numeric: boolean }> = []
  const seen = new Set<string>()
  for (const f of fields) {
    const name = f?.name
    if (typeof name !== 'string' || !name || seen.has(name)) continue
    if (f.type === 'geometry' || f.type === 'blob' || f.type === 'raster' || f.type === 'oid') continue
    if (f.type === 'date' || f.type === 'guid' || f.type === 'global-id') continue
    if (name.startsWith('__')) continue
    seen.add(name)
    list.push({
      name,
      alias: typeof f.alias === 'string' && f.alias ? f.alias : name,
      numeric: isNumericFieldType(f.type),
    })
  }
  return list
}

function parseHex(value?: string): [number, number, number] | null {
  if (!value || typeof value !== 'string') return null
  const m = value.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return null
  let hex = m[1]!
  if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('')
  const n = Number.parseInt(hex, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function toHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.round(clampNumber(v, 0, 255)).toString(16).padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

function interpolateColor(a: string, b: string, t: number): string {
  const ca = parseHex(a) ?? [15, 118, 110]
  const cb = parseHex(b) ?? [15, 118, 110]
  return toHex(ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, ca[2] + (cb[2] - ca[2]) * t)
}

/** 沿色带按位置均匀采样 count 个颜色（count=1 取色带末端主色）。 */
export function sampleColorRamp(anchors: string[], count: number): string[] {
  if (anchors.length === 0) return Array.from({ length: count }, () => DEFAULT_BASE_COLOR)
  if (count <= 1) return [anchors[anchors.length - 1]!]
  if (anchors.length === 1) return Array.from({ length: count }, () => anchors[0]!)
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    const pos = (i / (count - 1)) * (anchors.length - 1)
    const lo = Math.min(Math.floor(pos), anchors.length - 2)
    out.push(interpolateColor(anchors[lo]!, anchors[lo + 1]!, pos - lo))
  }
  return out
}

export function rampColorsForParams(
  params: { rampId?: string; theme?: LineSmartTheme },
  count: number,
): string[] {
  const theme = params.theme ?? 'high-to-low'
  if (theme === 'diverging') return sampleColorRamp(DIVERGING_RAMP_COLORS, count)
  const ramp = LINE_COLOR_RAMPS.find(r => r.id === params.rampId) ?? LINE_COLOR_RAMPS[0]!
  // 色带锚点本身由浅到深：高到低（MapViewer 默认）= 低值浅、高值深（正序）；低到高则反转。
  const ordered = theme === 'low-to-high' ? [...ramp.colors].reverse() : ramp.colors
  return sampleColorRamp(ordered, count)
}

function paletteColorsForParams(params: LineSmartParams): string[] {
  return (LINE_UNIQUE_PALETTES.find(p => p.id === params.paletteId) ?? LINE_UNIQUE_PALETTES[0]!).colors
}

function formatBreakNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  const abs = Math.abs(value)
  if (abs >= 1000) return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
  if (abs >= 1) return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return Number(value.toPrecision(3)).toString()
}

/** 一维 Jenks 自然间断点（输入已排序数组，O(k·n²)，n 建议 ≤800）。 */
function jenksBreaks(sorted: number[], k: number): number[] {
  const n = sorted.length
  if (n === 0 || k <= 1 || n <= k) return sorted.length ? [...sorted] : []
  const mat1 = Array.from({ length: n + 1 }, () => new Float64Array(k + 1))
  const mat2 = Array.from({ length: n + 1 }, () => new Float64Array(k + 1).fill(Number.POSITIVE_INFINITY))
  for (let i = 1; i <= k; i++) {
    mat1[1]![i] = 1
    mat2[1]![i] = 0
  }
  for (let l = 2; l <= n; l++) {
    let s1 = 0
    let s2 = 0
    let w = 0
    let v = 0
    for (let m = 1; m <= l; m++) {
      const i3 = l - m + 1
      const val = sorted[i3 - 1]!
      s2 += val * val
      s1 += val
      w += 1
      v = s2 - (s1 * s1) / w
      const i4 = i3 - 1
      if (i4 !== 0) {
        for (let j = 2; j <= k; j++) {
          if (mat2[l]![j]! >= v + mat2[i4]![j - 1]!) {
            mat1[l]![j] = i3
            mat2[l]![j] = v + mat2[i4]![j - 1]!
          }
        }
      }
    }
    mat1[l]![1] = 1
    mat2[l]![1] = v
  }
  const bounds: number[] = []
  let kClass = k
  let countNum = n
  while (kClass > 1) {
    const id = Math.round(mat1[countNum]![kClass]!) - 2
    bounds.unshift(sorted[Math.max(0, id)]!)
    countNum = Math.round(mat1[countNum]![kClass]!) - 1
    kClass -= 1
  }
  return bounds
}

export interface LineBreak {
  min: number
  max: number
  label: string
}

/** 按分级方法把数值样本划分为 count 级，保证边界严格递增、覆盖 [min, max]。 */
export function computeLineBreaks(rawValues: unknown[], count: number, method: LineSmartMethod): LineBreak[] {
  const nums = rawValues.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b)
  const classes = clampClasses(count)
  if (nums.length === 0) return []
  const min = nums[0]!
  const max = nums[nums.length - 1]!
  if (min === max) {
    return [{ min, max, label: formatBreakNumber(min) }]
  }
  let boundaries: number[] = []
  if (method === 'equal-interval') {
    boundaries = Array.from({ length: classes - 1 }, (_, i) => min + ((max - min) * (i + 1)) / classes)
  } else if (method === 'quantile') {
    boundaries = Array.from({ length: classes - 1 }, (_, i) => {
      const idx = Math.min(nums.length - 1, Math.floor(((i + 1) * nums.length) / classes))
      return nums[idx]!
    })
  } else {
    // Jenks 前对超多样本做排序后等距抽稀到 ≤800 个点，避免大样本下 O(k·n²) 卡顿。
    let sample = nums
    if (nums.length > 800) {
      const step = nums.length / 800
      sample = Array.from({ length: 800 }, (_, i) => nums[Math.floor(i * step)]!)
    }
    boundaries = jenksBreaks(sample, classes).slice(0, classes - 1)
  }
  // 去掉相邻相等的边界，避免出现零宽区间。
  const distinct: number[] = []
  for (const b of boundaries) {
    if (b > min && b < max && (!distinct.length || b > distinct[distinct.length - 1]!)) distinct.push(b)
  }
  const cuts = [min, ...distinct, max]
  const out: LineBreak[] = []
  for (let i = 0; i < cuts.length - 1; i++) {
    out.push({
      min: cuts[i]!,
      max: cuts[i + 1]!,
      label: `${formatBreakNumber(cuts[i]!)} – ${formatBreakNumber(cuts[i + 1]!)}`,
    })
  }
  return out
}

/** 依据字段采样值与面板参数生成 GeoRendererSpec（纯函数）。 */
export function buildLineSmartRenderer(
  params: LineSmartParams,
  rawValues: unknown[],
  existing?: GeoRendererSpec,
  baseSymbol?: GeoSymbolSpec,
): GeoRendererSpec {
  const symbolBase: GeoSymbolSpec = {
    ...(baseSymbol ?? (existing && existing.type !== 'heatmap' ? existing.symbol : undefined) ?? {}),
  }
  // 基础符号若带 CIM 引用，单色/分级时保留；否则使用内置 SimpleLineSymbol。
  const symbol: GeoSymbolSpec = {
    ...symbolBase,
    line: params.lineStyle ?? symbolBase.line ?? 'solid',
  }
  const opacity = clampNumber(params.opacity ?? DEFAULT_OPACITY, 0.05, 1)
  const baseWidth = clampNumber(params.baseWidth ?? symbolBase.width ?? 2, 0.2, 30)
  const color = params.color ?? (existing?.type === 'simple' ? existing.color : undefined) ?? DEFAULT_BASE_COLOR

  if (params.template === 'location' || !params.field) {
    return {
      type: 'simple',
      color,
      symbol: { ...symbol, width: baseWidth },
      opacity,
    }
  }

  if (params.template === 'unique') {
    const counts = new Map<string, number>()
    const rawByKey = new Map<string, string | number>()
    for (const v of rawValues) {
      if (v === null || v === undefined || v === '') continue
      const key = String(v)
      counts.set(key, (counts.get(key) ?? 0) + 1)
      // 保留原始 value 类型：数值编码字段必须用 number 匹配 UniqueValueRenderer，否则全落默认灰。
      if (!rawByKey.has(key)) rawByKey.set(key, typeof v === 'number' ? v : String(v))
    }
    const entries = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
      .slice(0, normalizeUniqueLimit(params.uniqueLimit))
    const palette = paletteColorsForParams(params)
    // 同字段重选色板时保留已有 label 字段；颜色按色板循环分配。
    const values = entries.map((entry, index) => ({
      value: rawByKey.get(entry.value) ?? entry.value,
      color: params.valueColors?.[entry.value] ?? palette[index % palette.length]!,
      label: entry.value,
    }))
    return {
      type: 'unique-value',
      field: params.field,
      values,
      symbol: { ...symbol, width: baseWidth },
      opacity,
    }
  }

  // 数值模板（颜色 / 大小）：非数值或空样本时回退单色线。
  const breaks = computeLineBreaks(rawValues, params.classes ?? 5, params.method ?? 'natural-breaks')
  if (breaks.length === 0) {
    return { type: 'simple', color, symbol: { ...symbol, width: baseWidth }, opacity }
  }

  if (params.template === 'size') {
    const minW = clampNumber(params.minWidth ?? 1, 0.2, 20)
    const maxW = clampNumber(params.maxWidth ?? 10, minW, 40)
    // theme 'high-to-low' 用于大小模板时表示细到粗（低值细、高值粗），'low-to-high' 为粗到细。
    const thinToThick = (params.theme ?? 'high-to-low') === 'high-to-low'
    const infos = breaks.map((b, i) => {
      const t = breaks.length === 1 ? 1 : i / (breaks.length - 1)
      const w = thinToThick ? minW + (maxW - minW) * t : maxW - (maxW - minW) * t
      return {
        min: b.min,
        max: b.max,
        label: b.label,
        color,
        width: Number(w.toFixed(2)),
      }
    })
    return {
      type: 'class-breaks',
      field: params.field,
      classBreakInfos: infos,
      symbol: { ...symbol, width: minW },
      opacity,
    }
  }

  // 计数和数量（颜色）
  const colors = rampColorsForParams(params, breaks.length)
  const infos = breaks.map((b, i) => ({
    min: b.min,
    max: b.max,
    label: b.label,
    color: colors[i % colors.length]!,
  }))
  return {
    type: 'class-breaks',
    field: params.field,
    classBreakInfos: infos,
    symbol: { ...symbol, width: baseWidth },
    opacity,
  }
}

/** 从已有 renderer 推断模板与基础参数（用于打开面板时回显）。 */
export function inferLineSmartParams(renderer?: GeoRendererSpec): LineSmartParams {
  const base: LineSmartParams = {
    template: 'location',
    rampId: 'blue',
    paletteId: 'smart',
    theme: 'high-to-low',
    classes: 5,
    method: 'natural-breaks',
    minWidth: 1,
    maxWidth: 10,
    baseWidth: 2,
    lineStyle: 'solid',
    color: DEFAULT_BASE_COLOR,
    opacity: DEFAULT_OPACITY,
  }
  if (!renderer) return base
  if (renderer.type === 'simple') {
    const cimColors = renderer.symbol?.cimRef ? renderer.symbol.cimColors : undefined
    return {
      ...base,
      template: 'location',
      color: cimColors?.color ?? renderer.color ?? DEFAULT_BASE_COLOR,
      baseWidth: cimColors?.strokeWidth ?? renderer.symbol?.width ?? 2,
      lineStyle: renderer.symbol?.line ?? 'solid',
      opacity: renderer.opacity ?? DEFAULT_OPACITY,
    }
  }
  if (renderer.type === 'unique-value') {
    return {
      ...base,
      template: 'unique',
      field: renderer.field,
      baseWidth: renderer.symbol?.width ?? 2,
      lineStyle: renderer.symbol?.line ?? 'solid',
      opacity: renderer.opacity ?? DEFAULT_OPACITY,
    }
  }
  if (renderer.type === 'class-breaks') {
    const widths = (renderer.classBreakInfos ?? []).map(i => i.width).filter((w): w is number => typeof w === 'number')
    const isSize = widths.length > 0 && Math.max(...widths) - Math.min(...widths) > 0.2
    const infos = renderer.classBreakInfos ?? []
    const colors = infos.map(i => i.color)
    // 尝试匹配预设色带以回显色带选择
    let rampId: string | undefined = base.rampId
    if (colors.length > 1) {
      for (const ramp of LINE_COLOR_RAMPS) {
        const candidate = sampleColorRamp(ramp.colors, colors.length)
        if (candidate[0]?.toLowerCase() === colors[0]?.toLowerCase() && candidate[candidate.length - 1]?.toLowerCase() === colors[colors.length - 1]?.toLowerCase()) {
          rampId = ramp.id
          break
        }
      }
    }
    return {
      ...base,
      template: isSize ? 'size' : 'color',
      field: renderer.field,
      rampId,
      classes: Math.max(MIN_CLASSES, Math.min(MAX_CLASSES, infos.length || 5)),
      baseWidth: renderer.symbol?.width ?? 2,
      lineStyle: renderer.symbol?.line ?? 'solid',
      color: isSize ? (colors[0] ?? DEFAULT_BASE_COLOR) : base.color,
      minWidth: isSize ? Math.min(...widths) : 1,
      maxWidth: isSize ? Math.max(...widths) : 10,
      opacity: renderer.opacity ?? DEFAULT_OPACITY,
    }
  }
  return base
}

export async function queryLineFieldValues(layer: any, field: string): Promise<unknown[]> {
  if (!layer || typeof layer.queryFeatures !== 'function') throw new Error('当前图层不支持字段查询')
  await layer.load?.()
  const result = await layer.queryFeatures({
    where: '1=1',
    outFields: [field],
    returnGeometry: false,
    num: SAMPLE_LIMIT,
  })
  const features: any[] = Array.isArray(result?.features) ? result.features.slice(0, SAMPLE_LIMIT) : []
  return features.map(f => f?.attributes?.[field])
}
