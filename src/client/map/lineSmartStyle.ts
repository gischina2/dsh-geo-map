import type { GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import { DEFAULT_CLASSES, MAX_CLASSES, MIN_CLASSES } from '@shared/smartStyleLimits'
import { COLOR_RAMPS, interpolateColor, listColorRamps, sampleColorRamp as sampleAt, uniqueValuePaletteColors, type UniqueValueSchemeMode } from './colorRamps'
import { buildDotDensitySpec, mergeSmartVisualVariables } from './templateCatalog'

export { MIN_CLASSES, MAX_CLASSES, DEFAULT_CLASSES }
export type { ColorRampDef } from './colorRamps'
import type { ColorRampDef } from './colorRamps'

/**
 * 线 / 点 / 面共享的分级算法、色带与主题纯函数内核。
 * 默认 method / theme / 色带采样结果保持 P0 数值与颜色输出不变。
 */

export type LineSmartTemplate = 'location' | 'color' | 'size' | 'unique' | 'heatmap' | 'dot-density' | 'color-size' | 'unique-size'
export type LineSmartMethod = 'natural-breaks' | 'equal-interval' | 'quantile' | 'std-dev' | 'manual'
export type LineSmartTheme =
  | 'high-to-low'
  | 'low-to-high'
  | 'diverging'
  | 'above-below'
  | 'above'
  | 'below'
  | 'center'
  | 'extreme'

export interface ClassifyBreakOptions {
  /** 标准差方法倍数（0.5 / 1 / 2，默认 1）。 */
  stdDevMultiplier?: number
  /** 手动断点（严格递增有限数值，可在边界含 min/max）。 */
  manualBreaks?: number[]
  /** 中间断点取整步长，0 表示不取整。 */
  roundClasses?: number
}

export interface LineSmartParams extends ClassifyBreakOptions {
  field?: string
  /** Arcade 表达式源码（与 field 互斥，二选一非空）。 */
  valueExpression?: string
  valueExpressionTitle?: string
  /** 第二属性字段（颜色和大小 / 类型和大小模板映射大小）。 */
  secondaryField?: string
  /** 大小视觉变量像素范围 [minPx, maxPx]。 */
  sizeRange?: [number, number]
  sizeMinValue?: number
  sizeMaxValue?: number
  /** 第二字段数值样本（用于确定 SizeVariable 的 minDataValue/maxDataValue）。 */
  secondarySamples?: unknown[]
  dotValue?: number
  dotSize?: number
  template: LineSmartTemplate
  rampId?: string
  paletteId?: string
  theme?: LineSmartTheme
  classes?: number
  method?: LineSmartMethod
  minWidth?: number
  maxWidth?: number
  baseWidth?: number
  lineStyle?: NonNullable<GeoSymbolSpec['line']>
  color?: string
  opacity?: number
  valueColors?: Record<string, string>
  uniqueLimit?: number
  /** 主题参考值（above-below / above / below / center 使用），默认样本均值。 */
  themeAnchor?: number
  /** center 主题半宽，默认 0.5 * stdDev。 */
  themeBandWidth?: number
  /** 翻转色带颜色，与各主题解耦。 */
  reverseRamp?: boolean
  /** 划分依据数值字段（值 / 该字段值），仅数值分级使用。 */
  normalizationField?: string
  /** 自定义色板锚点（色带图库选择非内置色板时使用）。 */
  paletteColors?: string[]
  /** 唯一值配色方案类型：discrete（固定色块循环复用，默认）/ continuous（按类别数等距插值）。 */
  paletteMode?: UniqueValueSchemeMode
  /** 唯一值顺序缓存（字符串化 value 列表或原值列表）。 */
  valueOrder?: Array<string | number>
  /** 唯一值自定义标签缓存（key 为 String(value)）。 */
  valueLabels?: Record<string, string>
  showDefault?: boolean
  defaultColor?: string
  defaultLabel?: string
  defaultOpacity?: number
  includeDefaultInLegend?: boolean
  hiddenValues?: Record<string, boolean>
}

export interface UniquePaletteDef {
  id: string
  label: string
  colors: string[]
}

const LEGACY_RAMP_IDS = ['blue', 'teal', 'green', 'yor', 'orange', 'purple', 'grays'] as const

/** 既有 7 套顺序色带（id 与颜色数组值与 P0 完全一致）。 */
export const LINE_COLOR_RAMPS: ColorRampDef[] = LEGACY_RAMP_IDS.map(id => {
  const r = COLOR_RAMPS.find(item => item.id === id)!
  return { id: r.id, label: r.label, type: r.type, tags: r.tags, colors: r.colors }
})

/** 冷暖发散色带（保留旧导出结构）。 */
export const LINE_DIVERGING_RAMP: ColorRampDef = COLOR_RAMPS.find(r => r.id === 'diverging')!
export const DIVERGING_RAMP_COLORS = [...LINE_DIVERGING_RAMP.colors]

export const LINE_UNIQUE_PALETTES: UniquePaletteDef[] = [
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

export const SMART_CLASSIFY_METHOD_OPTIONS: Array<{ value: LineSmartMethod; label: string }> = [
  { value: 'natural-breaks', label: '自然间断点' },
  { value: 'equal-interval', label: '等间隔' },
  { value: 'quantile', label: '分位数' },
  { value: 'std-dev', label: '标准差' },
  { value: 'manual', label: '手动' },
]

export const NUMERIC_THEME_OPTIONS: Array<{ value: LineSmartTheme; label: string; hint: string }> = [
  { value: 'high-to-low', label: '高到低', hint: '沿顺序色带按值从低到高采样，高值深色' },
  { value: 'above-below', label: '高于和低于', hint: '以参考值为中心非对称映射到蓝白红发散色带中点' },
  { value: 'above', label: '上方', hint: '高于参考值的区间强调，低于参考值的区间浅灰弱化' },
  { value: 'below', label: '下方', hint: '低于参考值的区间强调，高于参考值的区间浅灰弱化' },
  { value: 'center', label: '居中', hint: '参考值 ± 半宽范围内高亮，两侧淡化' },
  { value: 'extreme', label: '极值', hint: '两端极值饱和强调，中间值浅色弱化' },
]

export const MUTED_THEME_COLOR = '#e2e8f0'

const NUMERIC_FIELD_TYPES = new Set(['integer', 'small-integer', 'long', 'long-integer', 'double', 'float', 'single'])
const DEFAULT_BASE_COLOR = '#0f766e'
const DEFAULT_OPACITY = 1
const SAMPLE_LIMIT = 10000
export const LINE_UNIQUE_LIMIT = 500

export function normalizeUniqueLimit(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return LINE_UNIQUE_LIMIT
  return Math.max(1, Math.min(LINE_UNIQUE_LIMIT, Math.round(value)))
}

export function clampClasses(value?: number): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_CLASSES
  return Math.max(MIN_CLASSES, Math.min(MAX_CLASSES, Math.round(value)))
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

export function isNumericFieldType(type?: string): boolean {
  return Boolean(type && NUMERIC_FIELD_TYPES.has(type))
}

export type MappingFieldKind = 'numeric' | 'categorical' | 'date'

export function fieldKindOf(layer: any, fieldName: string): 'numeric' | 'categorical' {
  return fieldMappingKindOf(layer, fieldName) === 'numeric' ? 'numeric' : 'categorical'
}

/** 字段制图分类：date 独立归类为 'date'，供日期默认唯一值/位置模板推荐。 */
export function fieldMappingKindOf(layer: any, fieldName: string): MappingFieldKind {
  const fields: any[] = Array.isArray(layer?.fields) ? layer.fields : []
  const f = fields.find(item => item?.name === fieldName)
  if (f && f.type === 'date') return 'date'
  return f && isNumericFieldType(f.type) ? 'numeric' : 'categorical'
}

export function listLineMappingFields(
  layer: any,
): Array<{ name: string; alias: string; numeric: boolean; kind: MappingFieldKind; type: string }> {
  const fields: any[] = Array.isArray(layer?.fields) ? layer.fields : []
  const list: Array<{ name: string; alias: string; numeric: boolean; kind: MappingFieldKind; type: string }> = []
  const seen = new Set<string>()
  for (const f of fields) {
    const name = f?.name
    if (typeof name !== 'string' || !name || seen.has(name)) continue
    if (f.type === 'geometry' || f.type === 'blob' || f.type === 'raster' || f.type === 'oid') continue
    if (f.type === 'guid' || f.type === 'global-id') continue
    if (name.startsWith('__')) continue
    seen.add(name)
    const numeric = isNumericFieldType(f.type)
    const kind: MappingFieldKind = f.type === 'date' ? 'date' : numeric ? 'numeric' : 'categorical'
    list.push({
      name,
      alias: typeof f.alias === 'string' && f.alias ? f.alias : name,
      numeric,
      kind,
      type: typeof f.type === "string" && f.type ? f.type : "",
    })
  }
  return list
}

/** 按 count 等距位置采样色带锚点（保留 P0 签名与精确输出）。 */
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
  params: { rampId?: string; theme?: LineSmartTheme; reverseRamp?: boolean },
  count: number,
): string[] {
  const theme = params.theme ?? 'high-to-low'
  const reverse = params.reverseRamp === true
  if (theme === 'diverging') {
    const colors = sampleColorRamp(DIVERGING_RAMP_COLORS, count)
    return reverse ? [...colors].reverse() : colors
  }
  const ramp = COLOR_RAMPS.find(r => r.id === params.rampId && r.type !== 'qualitative') ?? LINE_COLOR_RAMPS[0]!
  // 色带锚点本身由浅到深：高到低 = 低值浅、高值深（正序）；低到高反转。
  const ordered = theme === 'low-to-high' ? [...ramp.colors].reverse() : ramp.colors
  const colors = sampleColorRamp(ordered, count)
  return reverse ? [...colors].reverse() : colors
}

export interface ThemeDomain {
  min: number
  max: number
  mean: number
  stdDev: number
}

export function numericStatsOf(rawValues: unknown[]): ThemeDomain | null {
  const nums = rawValues.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (!nums.length) return null
  const min = Math.min(...nums)
  const max = Math.max(...nums)
  const mean = nums.reduce((s, v) => s + v, 0) / nums.length
  const variance = nums.reduce((s, v) => s + (v - mean) * (v - mean), 0) / nums.length
  return { min, max, mean, stdDev: Math.sqrt(variance) }
}

export function themeUsesAnchor(theme?: LineSmartTheme): boolean {
  return theme === 'above-below' || theme === 'above' || theme === 'below' || theme === 'center'
}

/**
 * 新主题的纯位置映射：输入样本比值 r∈[0,1]、参考值比值 anchorRatio 与半宽比值 bandRatio。
 * 返回色带位置 position∈[0,1]（0=浅端，1=深端）以及是否落入浅灰弱化区 muted。
 */
export function themeRampPosition(
  r: number,
  theme: LineSmartTheme,
  anchorRatio = 0.5,
  bandRatio = 0.25,
): { position: number; muted: boolean } {
  const t = clampNumber(r, 0, 1)
  const a = clampNumber(anchorRatio, 0, 1)
  switch (theme) {
    case 'above-below': {
      if (t < a) return { position: a > 0 ? 0.5 * (t / a) : 0.5, muted: false }
      return { position: a < 1 ? 0.5 + 0.5 * ((t - a) / (1 - a)) : 0.5, muted: false }
    }
    case 'above':
      if (t < a) return { position: 0, muted: true }
      return { position: a < 1 ? 0.5 + 0.5 * ((t - a) / (1 - a)) : 1, muted: false }
    case 'below':
      if (t > a) return { position: 1, muted: true }
      return { position: a > 0 ? 0.5 + 0.5 * (1 - t / a) : 0.5, muted: false }
    case 'center': {
      const half = Number.isFinite(bandRatio) && bandRatio > 0 ? Math.min(1, bandRatio) : 0.1
      const dist = Math.abs(t - a)
      if (dist > half) return { position: 0, muted: true }
      return { position: 0.5 + 0.5 * (1 - dist / half), muted: false }
    }
    case 'extreme':
      return { position: Math.min(1, Math.abs(t - 0.5) * 2), muted: false }
    default:
      return { position: t, muted: false }
  }
}

/** 基于分级区间与统计域计算各主题颜色（支持 6 新主题、旧 theme 与 reverseRamp）。 */
export function themeColorsForBreaks(
  breaks: Array<{ min: number; max: number }>,
  params: { rampId?: string; theme?: LineSmartTheme; reverseRamp?: boolean; themeAnchor?: number; themeBandWidth?: number },
  domain?: ThemeDomain | null,
): string[] {
  const count = breaks.length
  if (count === 0) return []
  const theme = params.theme ?? 'high-to-low'
  // 旧 3 个 theme 保持 P0 精确色带数组输出（theme=diverging 固定冷暖发散）。
  if (theme === 'high-to-low' || theme === 'low-to-high' || theme === 'diverging') {
    return rampColorsForParams(params, count)
  }
  const d = domain ?? {
    min: breaks[0]!.min,
    max: breaks[breaks.length - 1]!.max,
    mean: (breaks[0]!.min + breaks[breaks.length - 1]!.max) / 2,
    stdDev: Math.abs(breaks[breaks.length - 1]!.max - breaks[0]!.min) / 4,
  }
  const span = d.max - d.min
  const safeSpan = span > 0 ? span : 1
  const anchor = Number.isFinite(params.themeAnchor) ? params.themeAnchor! : d.mean
  const bandWidth = Number.isFinite(params.themeBandWidth) && params.themeBandWidth! >= 0
    ? params.themeBandWidth!
    : 0.5 * d.stdDev
  const anchorRatio = (anchor - d.min) / safeSpan
  const bandRatio = bandWidth / safeSpan

  const selected = COLOR_RAMPS.find(r => r.id === params.rampId)
  const rampColors =
    theme === 'above-below'
      ? (selected?.type === 'diverging' ? selected.colors : DIVERGING_RAMP_COLORS)
      : (selected && selected.type !== 'qualitative' ? selected.colors : LINE_COLOR_RAMPS[0]!.colors)

  return breaks.map((b, i) => {
    // 主题位置按区间中点取值；首尾区间仍代表其区间值域。
    const midRatio = span > 0 ? ((b.min + b.max) / 2 - d.min) / safeSpan : (count === 1 ? 0.5 : i / (count - 1))
    const mapped = themeRampPosition(midRatio, theme, anchorRatio, bandRatio)
    if (mapped.muted) return MUTED_THEME_COLOR
    const pos = params.reverseRamp ? 1 - mapped.position : mapped.position
    return sampleAt(rampColors, pos)
  })
}

export function formatBreakNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  const abs = Math.abs(value)
  if (abs >= 1000) return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
  if (abs >= 1) return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return Number(value.toPrecision(3)).toString()
}

export function formatBreakLabel(min: number, max: number): string {
  return `${formatBreakNumber(min)} – ${formatBreakNumber(max)}`
}

/** 归一化单个主字段值与划分依据值：任一非有限数或分母为 0 时返回 null。 */
export function ratioValue(value: unknown, norm: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (typeof norm !== 'number' || !Number.isFinite(norm) || norm === 0) return null
  const ratio = value / norm
  return Number.isFinite(ratio) ? ratio : null
}

export function normalizeRatioSamples(values: unknown[], norms: unknown[]): Array<number | null> {
  return values.map((v, i) => ratioValue(v, norms[i]))
}

/** 采样缓存 key：必须同时包含主字段与归一化字段，避免跨划分依据复用旧样本。 */
export function smartSampleCacheKey(
  layerId: string,
  field: string,
  normalizationField?: string,
  valueExpression?: string,
): string {
  const base = `${layerId}:${field}:${normalizationField || ''}`
  const expr = typeof valueExpression === 'string' ? valueExpression.trim() : ''
  return expr ? `${base}:expr:${expr}` : base
}

/** 表达式或字段二选一的目标属性（绝不同时写入 field 与 valueExpression）。 */
export function smartTargetFields(target: { field?: string; valueExpression?: string }): { field: string } | { valueExpression: string } {
  const field = typeof target.field === 'string' ? target.field.trim() : ''
  const expr = typeof target.valueExpression === 'string' ? target.valueExpression.trim() : ''
  if (field) return { field }
  if (expr) return { valueExpression: expr }
  return { field: '' }
}

/**
 * 校验手动断点（纯函数，返回错误文案或 null 表示合法）。
 * 约定：数组元素必须有限且严格递增（不接受乱序输入，避免静默改序掩盖输入错误）；
 * 允许首尾元素等于全局 min / max（作为整区间外边界，在归一化时去除，不生成零宽区间），
 * 其余内部断点必须严格位于 (min, max) 内。manualBreaks 也可只传内部断点（自动补上 min/max 端点）。
 */
export function validateManualBreaks(manualBreaks: unknown, min: number, max: number): string | null {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return '手动断点样本范围无效（min 必须小于 max）'
  if (!Array.isArray(manualBreaks) || manualBreaks.length === 0) return '手动断点不能为空，请输入至少 1 个递增数值'
  let prev = Number.NEGATIVE_INFINITY
  for (let i = 0; i < manualBreaks.length; i++) {
    const v = manualBreaks[i]
    if (typeof v !== 'number' || !Number.isFinite(v)) return `第 ${i + 1} 个断点不是有效有限数值`
    if (v <= prev) return `手动断点必须严格递增（第 ${i + 1} 个断点 ${v} 未大于前一个值）`
    if (v < min || v > max) return `手动断点必须位于样本范围 [${formatBreakNumber(min)}, ${formatBreakNumber(max)}] 内`
    prev = v
  }
  return null
}

function equalIntervalCuts(min: number, max: number, classes: number): number[] {
  return Array.from({ length: classes - 1 }, (_, i) => min + ((max - min) * (i + 1)) / classes)
}

function cleanInternalCuts(candidates: number[], min: number, max: number, roundStep = 0): number[] {
  const distinct: number[] = []
  for (const raw of candidates) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
    const b = roundStep > 0 && Number.isFinite(roundStep) ? Math.round(raw / roundStep) * roundStep : raw
    if (b > min && b < max && (!distinct.length || b > distinct[distinct.length - 1]!)) {
      distinct.push(b)
    }
  }
  return distinct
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

/**
 * 按分级方法把数值样本划分为 count（1..10，默认 5）级。
 * 保证首尾 min/max 精确、内部区间严格递增不重叠、labels 与区间同步，绝不产出 NaN 或倒序区间。
 */
export function computeLineBreaks(
  rawValues: unknown[],
  count: number,
  method: LineSmartMethod,
  optionsOrManual?: ClassifyBreakOptions | number[],
): LineBreak[] {
  const nums = rawValues.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b)
  const classes = clampClasses(count)
  if (nums.length === 0) return []
  const min = nums[0]!
  const max = nums[nums.length - 1]!
  if (min === max || classes === 1) {
    return [{ min, max, label: classes === 1 && min !== max ? formatBreakLabel(min, max) : formatBreakNumber(min) }]
  }
  const options: ClassifyBreakOptions = Array.isArray(optionsOrManual)
    ? { manualBreaks: optionsOrManual }
    : (optionsOrManual ?? {})

  let boundaries: number[] = []
  if (method === 'manual') {
    const manual = options.manualBreaks
    if (validateManualBreaks(manual, min, max) === null) {
      boundaries = (manual as number[]).filter(v => v > min && v < max)
    } else {
      // 非法手动断点安全回退等间距（不破坏纯函数契约）。
      boundaries = equalIntervalCuts(min, max, classes)
    }
  } else if (method === 'equal-interval') {
    boundaries = equalIntervalCuts(min, max, classes)
  } else if (method === 'quantile') {
    boundaries = Array.from({ length: classes - 1 }, (_, i) => {
      const idx = Math.min(nums.length - 1, Math.floor(((i + 1) * nums.length) / classes))
      return nums[idx]!
    })
  } else if (method === 'std-dev') {
    const mean = nums.reduce((s, v) => s + v, 0) / nums.length
    const variance = nums.reduce((s, v) => s + (v - mean) * (v - mean), 0) / nums.length
    const stdDev = Math.sqrt(variance)
    const rawMult = options.stdDevMultiplier ?? 1
    const mult = rawMult === 0.5 || rawMult === 2 ? rawMult : 1
    const candidates: number[] = []
    if (stdDev > 0 && Number.isFinite(stdDev)) {
      for (let k = 1; k <= classes - 1; k++) {
        candidates.push(mean - k * mult * stdDev, mean + k * mult * stdDev)
      }
      candidates.sort((a, b) => a - b)
    }
    boundaries = cleanInternalCuts(candidates, min, max)
    // 标准差候选全部落在样本范围外（如极偏态数据）时安全退回等间距。
    if (boundaries.length === 0 && classes > 1) boundaries = equalIntervalCuts(min, max, classes)
  } else {
    let sample = nums
    if (nums.length > 800) {
      const step = nums.length / 800
      sample = Array.from({ length: 800 }, (_, i) => nums[Math.floor(i * step)]!)
    }
    boundaries = jenksBreaks(sample, classes).slice(0, classes - 1)
  }

  const step = typeof options.roundClasses === 'number' && Number.isFinite(options.roundClasses) && options.roundClasses > 0
    ? options.roundClasses
    : 0
  const distinct = cleanInternalCuts(boundaries, min, max, step)
  const cuts = [min, ...distinct, max]
  const out: LineBreak[] = []
  for (let i = 0; i < cuts.length - 1; i++) {
    const lo = cuts[i]!
    const hi = cuts[i + 1]!
    out.push({ min: lo, max: hi, label: formatBreakLabel(lo, hi) })
  }
  return out
}

/** 把用户直方图区间 [rangeMin, rangeMax] 应用到分级 spec：裁剪重叠区间并同步 label，保持单调递增。 */
export function applyClassBreaksRange(
  spec: GeoRendererSpec,
  rangeMin: number,
  rangeMax: number,
): GeoRendererSpec {
  if (spec.type !== 'class-breaks' || !Number.isFinite(rangeMin) || !Number.isFinite(rangeMax) || rangeMin >= rangeMax) {
    return spec
  }
  const infos = spec.classBreakInfos ?? []
  const nextInfos = infos
    .map(info => ({ ...info, min: Math.max(info.min, rangeMin), max: Math.min(info.max, rangeMax) }))
    .filter(info => Number.isFinite(info.min) && Number.isFinite(info.max) && info.max > info.min)
    .map(info => ({ ...info, label: formatBreakLabel(info.min, info.max) }))
  if (!nextInfos.length) return spec
  for (let i = 1; i < nextInfos.length; i++) {
    if (nextInfos[i]!.min < nextInfos[i - 1]!.max) nextInfos[i] = { ...nextInfos[i]!, min: nextInfos[i - 1]!.max }
    if (nextInfos[i]!.max <= nextInfos[i]!.min) return spec
  }
  return { ...spec, classBreakInfos: nextInfos }
}

function paletteColorsForParams(params: {
  paletteId?: string
  paletteColors?: string[]
  paletteMode?: UniqueValueSchemeMode
}): string[] {
  if (Array.isArray(params.paletteColors) && params.paletteColors.length > 0) return params.paletteColors
  if (params.paletteMode === 'continuous') {
    const ramp = COLOR_RAMPS.find(r => r.id === params.paletteId && r.type !== 'qualitative')
    return (ramp ?? LINE_COLOR_RAMPS[0]!).colors
  }
  return (LINE_UNIQUE_PALETTES.find(p => p.id === params.paletteId) ?? LINE_UNIQUE_PALETTES[0]!).colors
}

/** 分类/分级 spec 公共持久化字段（自定义顺序、兜底、归一化）透传，未设置时不写入 undefined 键。 */
export function fallbackFieldsFor(
  existing: Extract<GeoRendererSpec, { type: 'unique-value' | 'class-breaks' }> | undefined,
  params: Partial<LineSmartParams>,
  isUnique: boolean,
): Record<string, unknown> {
  const sameField = Boolean(
    existing &&
      (params.valueExpression
        ? existing.valueExpression === params.valueExpression
        : existing.field === params.field && !existing.valueExpression),
  )
  const pick = (key: string): unknown => {
    const value = (params as Record<string, unknown>)[key]
    return value !== undefined ? value : (sameField && existing ? (existing as unknown as Record<string, unknown>)[key] : undefined)
  }
  const out: Record<string, unknown> = {}
  const showDefault = pick('showDefault')
  if (showDefault !== undefined) out.showDefault = showDefault
  const defaultColor = pick('defaultColor')
  if (defaultColor !== undefined) out.defaultColor = defaultColor
  const defaultLabel = pick('defaultLabel')
  if (defaultLabel !== undefined) out.defaultLabel = defaultLabel
  const defaultOpacity = pick('defaultOpacity')
  if (typeof defaultOpacity === 'number' && Number.isFinite(defaultOpacity)) out.defaultOpacity = clampNumber(defaultOpacity, 0, 1)
  const includeDefaultInLegend = pick('includeDefaultInLegend')
  if (includeDefaultInLegend !== undefined) out.includeDefaultInLegend = includeDefaultInLegend
  if (isUnique) {
    const hiddenValues = pick('hiddenValues')
    if (hiddenValues && typeof hiddenValues === 'object') out.hiddenValues = hiddenValues
  } else {
    const norm = 'normalizationField' in params
      ? (typeof params.normalizationField === 'string' ? params.normalizationField.trim() : '')
      : (sameField && existing && 'normalizationField' in existing ? existing.normalizationField ?? '' : '')
    if (norm && !params.valueExpression?.trim()) out.normalizationField = norm
  }
  return out
}

export type SmartValueColorParams = Pick<
  LineSmartParams,
  'valueColors' | 'uniqueLimit' | 'paletteId' | 'paletteColors' | 'paletteMode' | 'reverseRamp' | 'valueOrder' | 'valueLabels'
>

/** 唯一值条目生成（线/点/面共用）：支持自定义顺序、自定义标签、色板与 valueColors 覆盖。 */
export function uniqueValuesForParams(
  field: string,
  rawValues: unknown[],
  params: SmartValueColorParams,
  existing?: GeoRendererSpec,
): Array<{ value: string | number; color: string; label: string }> {
  const counts = new Map<string, number>()
  const rawByKey = new Map<string, string | number>()
  for (const v of rawValues) {
    if (v === null || v === undefined || v === '') continue
    const key = String(v)
    counts.set(key, (counts.get(key) ?? 0) + 1)
    if (!rawByKey.has(key)) rawByKey.set(key, typeof v === 'number' ? v : String(v))
  }
  const entries = [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))

  const matchExisting = existing?.type === 'unique-value' && (existing.field === field || (existing.valueExpression !== undefined && existing.valueExpression === field))
  const priorOrder = params.valueOrder?.map(String)
    ?? (matchExisting ? existing.values?.map(v => String(v.value)) : undefined)
  if (priorOrder?.length) {
    const rank = new Map(priorOrder.map((key, idx) => [key, idx]))
    entries.sort((a, b) => {
      const ra = rank.has(a.value) ? rank.get(a.value)! : Number.MAX_SAFE_INTEGER
      const rb = rank.has(b.value) ? rank.get(b.value)! : Number.MAX_SAFE_INTEGER
      return ra - rb || b.count - a.count || a.value.localeCompare(b.value)
    })
  }
  const limited = entries.slice(0, normalizeUniqueLimit(params.uniqueLimit))
  const palette = uniqueValuePaletteColors(
    paletteColorsForParams(params),
    limited.length,
    params.paletteMode ?? 'discrete',
    params.reverseRamp === true,
  )
  const existingLabels = new Map(
    matchExisting ? (existing.values ?? []).map(v => [String(v.value), v.label] as const) : [],
  )
  return limited.map((entry, index) => ({
    value: rawByKey.get(entry.value) ?? entry.value,
    color: params.valueColors?.[entry.value] ?? palette[index]!,
    label: params.valueLabels?.[entry.value] ?? existingLabels.get(entry.value) ?? entry.value,
  }))
}

export interface SizeVisualMeta {
  secondaryField?: string
  sizeRange: [number, number]
  sizeMinValue?: number
  sizeMaxValue?: number
}

/** 双变量模板的大小视觉变量参数（写入 spec.visualVariables.size 与顶层 secondaryField/sizeRange）。 */
export function sizeVariableFieldsFor(params: {
  secondaryField?: string
  sizeRange?: [number, number]
  sizeMinValue?: number
  sizeMaxValue?: number
  secondarySamples?: unknown[]
  minWidth?: number
  maxWidth?: number
  minSize?: number
  maxSize?: number
}, defaultMin: number, defaultMax: number): SizeVisualMeta {
  const sec = params.secondaryField?.trim()
  const range: [number, number] = [
    Number.isFinite(params.sizeRange?.[0]) ? params.sizeRange![0] : defaultMin,
    Number.isFinite(params.sizeRange?.[1]) ? params.sizeRange![1] : defaultMax,
  ]
  if (range[1] < range[0]) range[1] = range[0]
  const meta: SizeVisualMeta = { sizeRange: range }
  if (sec) meta.secondaryField = sec
  const secNums = (params.secondarySamples ?? []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const minV = params.sizeMinValue ?? (secNums.length ? Math.min(...secNums) : undefined)
  const maxV = params.sizeMaxValue ?? (secNums.length ? Math.max(...secNums) : undefined)
  if (typeof minV === 'number') meta.sizeMinValue = minV
  if (typeof maxV === 'number') meta.sizeMaxValue = maxV
  return meta
}

export function sizeVisualVariableOption(meta: SizeVisualMeta) {
  if (!meta.secondaryField) return undefined
  return {
    enabled: true,
    field: meta.secondaryField,
    minSize: meta.sizeRange[0],
    maxSize: meta.sizeRange[1],
    ...(typeof meta.sizeMinValue === 'number' ? { minValue: meta.sizeMinValue } : {}),
    ...(typeof meta.sizeMaxValue === 'number' ? { maxValue: meta.sizeMaxValue } : {}),
  }
}

export function buildLineSmartRenderer(
  params: LineSmartParams,
  rawValues: unknown[],
  existing?: GeoRendererSpec,
  baseSymbol?: GeoSymbolSpec,
): GeoRendererSpec {
  const symbolBase: GeoSymbolSpec = {
    ...(baseSymbol ?? (existing && existing.type !== 'heatmap' && 'symbol' in existing ? existing.symbol : undefined) ?? {}),
  }
  const symbol: GeoSymbolSpec = {
    ...symbolBase,
    line: params.lineStyle ?? symbolBase.line ?? 'solid',
  }
  const opacity = clampNumber(params.opacity ?? DEFAULT_OPACITY, 0.05, 1)
  const baseWidth = clampNumber(params.baseWidth ?? symbolBase.width ?? 2, 0.2, 30)
  const color = params.color ?? (existing?.type === 'simple' ? existing.color : undefined) ?? DEFAULT_BASE_COLOR
  const existingClassified = existing && (existing.type === 'unique-value' || existing.type === 'class-breaks') ? existing : undefined
  const target = smartTargetFields(params)
  const hasTarget = ('field' in target && Boolean(target.field)) || ('valueExpression' in target && Boolean(target.valueExpression))

  if (params.template === 'dot-density' && typeof params.field === 'string' && params.field.trim()) {
    return buildDotDensitySpec({ field: params.field.trim(), color, dotValue: params.dotValue, dotSize: params.dotSize })
  }

  // dot-density 无有效 field 时归入 simple 兜底（绝不落入下方分级分支产出 field:'' 脏 spec）。
  if (params.template === 'location' || params.template === 'heatmap' || params.template === 'dot-density' || !hasTarget) {
    const simpleVv = mergeSmartVisualVariables(existing)
    return {
      type: 'simple',
      color,
      symbol: { ...symbol, width: baseWidth },
      opacity,
      ...(simpleVv ? { visualVariables: simpleVv } : {}),
    }
  }

  if (params.template === 'unique' || params.template === 'unique-size') {
    const values = uniqueValuesForParams(params.field ?? params.valueExpression ?? 'valueExpression', rawValues, params, existing)
    const sizeMeta = params.template === 'unique-size'
      ? sizeVariableFieldsFor(params, 1, 10)
      : undefined
    const sizeVv = sizeMeta ? sizeVisualVariableOption(sizeMeta) : undefined
    const mergedVv = mergeSmartVisualVariables(existing, sizeVv)
    return {
      type: 'unique-value',
      ...target,
      values,
      symbol: { ...symbol, width: baseWidth },
      opacity,
      ...(sizeMeta ? sizeMeta : {}),
      ...(mergedVv ? { visualVariables: mergedVv } : {}),
      ...fallbackFieldsFor(existingClassified, params, true),
    }
  }

  const method: LineSmartMethod = params.method ?? 'natural-breaks'
  const breaks = computeLineBreaks(rawValues, params.classes ?? DEFAULT_CLASSES, method, {
    stdDevMultiplier: params.stdDevMultiplier,
    manualBreaks: params.manualBreaks,
    roundClasses: params.roundClasses,
  })
  if (breaks.length === 0) {
    const emptyVv = mergeSmartVisualVariables(existing)
    return { type: 'simple', color, symbol: { ...symbol, width: baseWidth }, opacity, ...(emptyVv ? { visualVariables: emptyVv } : {}) }
  }

  if (params.template === 'size') {
    const minW = clampNumber(params.minWidth ?? 1, 0.2, 20)
    const maxW = clampNumber(params.maxWidth ?? 10, minW, 40)
    const thinToThick = (params.theme ?? 'high-to-low') === 'high-to-low' && !params.reverseRamp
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
    const sizeOnlyVv = mergeSmartVisualVariables(existing)
    return {
      type: 'class-breaks',
      ...target,
      classBreakInfos: infos,
      symbol: { ...symbol, width: minW },
      opacity,
      ...(sizeOnlyVv ? { visualVariables: sizeOnlyVv } : {}),
      ...fallbackFieldsFor(existingClassified, params, false),
    }
  }

  const colors = themeColorsForBreaks(breaks, params, numericStatsOf(rawValues))
  const infos = breaks.map((b, i) => ({
    min: b.min,
    max: b.max,
    label: b.label,
    color: colors[i % colors.length]!,
  }))
  const sizeMeta = params.template === 'color-size'
    ? sizeVariableFieldsFor(params, 1, 10)
    : undefined
  const sizeVv = sizeMeta ? sizeVisualVariableOption(sizeMeta) : undefined
  const mergedVv = mergeSmartVisualVariables(existing, sizeVv)
  return {
    type: 'class-breaks',
    ...target,
    classBreakInfos: infos,
    symbol: { ...symbol, width: sizeMeta ? sizeMeta.sizeRange[0] : baseWidth },
    opacity,
    ...(sizeMeta ? sizeMeta : {}),
    ...(mergedVv ? { visualVariables: mergedVv } : {}),
    ...fallbackFieldsFor(existingClassified, params, false),
  }
}

export function inferLineSmartParams(renderer?: GeoRendererSpec): LineSmartParams {
  const base: LineSmartParams = {
    template: 'location',
    rampId: 'blue',
    paletteId: 'smart',
    theme: 'high-to-low',
    classes: DEFAULT_CLASSES,
    method: 'natural-breaks',
    minWidth: 1,
    maxWidth: 10,
    baseWidth: 2,
    lineStyle: 'solid',
    color: DEFAULT_BASE_COLOR,
    opacity: DEFAULT_OPACITY,
  }
  if (!renderer) return base
  if (renderer.type === 'dot-density') {
    return {
      ...base,
      template: 'dot-density',
      field: renderer.field,
      color: renderer.color ?? DEFAULT_BASE_COLOR,
      dotValue: renderer.dotValue ?? 1,
      dotSize: renderer.dotSize ?? 2,
    }
  }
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
      template: renderer.secondaryField ? 'unique-size' : 'unique',
      field: renderer.field,
      ...(renderer.valueExpression ? { valueExpression: renderer.valueExpression } : {}),
      ...(renderer.secondaryField ? { secondaryField: renderer.secondaryField } : {}),
      ...(renderer.sizeRange ? { sizeRange: renderer.sizeRange } : {}),
      baseWidth: renderer.symbol?.width ?? 2,
      lineStyle: renderer.symbol?.line ?? 'solid',
      opacity: renderer.opacity ?? DEFAULT_OPACITY,
      valueOrder: renderer.values?.map(v => v.value),
      valueLabels: Object.fromEntries((renderer.values ?? []).map(v => [String(v.value), v.label ?? String(v.value)])),
      ...(renderer.hiddenValues ? { hiddenValues: renderer.hiddenValues } : {}),
      ...(renderer.showDefault !== undefined ? { showDefault: renderer.showDefault } : {}),
      ...(renderer.defaultColor ? { defaultColor: renderer.defaultColor } : {}),
      ...(renderer.defaultLabel ? { defaultLabel: renderer.defaultLabel } : {}),
    }
  }
  if (renderer.type === 'class-breaks') {
    const widths = (renderer.classBreakInfos ?? []).map(i => i.width).filter((w): w is number => typeof w === 'number')
    const isSize = !renderer.secondaryField && widths.length > 0 && Math.max(...widths) - Math.min(...widths) > 0.2
    const infos = renderer.classBreakInfos ?? []
    const colors = infos.map(i => i.color)
    let rampId: string | undefined = base.rampId
    if (colors.length > 1) {
      for (const ramp of listColorRamps({ types: ['sequential', 'diverging'] })) {
        const candidate = sampleColorRamp(ramp.colors, colors.length)
        if (
          candidate[0]?.toLowerCase() === colors[0]?.toLowerCase() &&
          candidate[candidate.length - 1]?.toLowerCase() === colors[colors.length - 1]?.toLowerCase()
        ) {
          rampId = ramp.id
          break
        }
      }
    }
    const interiorCuts = infos.slice(0, -1).map(i => i.max)
    return {
      ...base,
      template: renderer.secondaryField ? 'color-size' : isSize ? 'size' : 'color',
      field: renderer.field,
      ...(renderer.valueExpression ? { valueExpression: renderer.valueExpression } : {}),
      ...(renderer.secondaryField ? { secondaryField: renderer.secondaryField } : {}),
      ...(renderer.sizeRange ? { sizeRange: renderer.sizeRange } : {}),
      classes: clampClasses(infos.length || DEFAULT_CLASSES),
      baseWidth: renderer.symbol?.width ?? 2,
      lineStyle: renderer.symbol?.line ?? 'solid',
      color: isSize ? (colors[0] ?? DEFAULT_BASE_COLOR) : base.color,
      minWidth: isSize ? Math.min(...widths) : 1,
      maxWidth: isSize ? Math.max(...widths) : 10,
      opacity: renderer.opacity ?? DEFAULT_OPACITY,
      ...(renderer.normalizationField ? { normalizationField: renderer.normalizationField } : {}),
      ...(renderer.sizeMinValue !== undefined ? { sizeMinValue: renderer.sizeMinValue } : {}),
      ...(renderer.sizeMaxValue !== undefined ? { sizeMaxValue: renderer.sizeMaxValue } : {}),
      ...(interiorCuts.length && interiorCuts.length < 20 ? { manualBreaks: interiorCuts } : {}),
      ...(renderer.showDefault !== undefined ? { showDefault: renderer.showDefault } : {}),
      ...(renderer.defaultColor ? { defaultColor: renderer.defaultColor } : {}),
      ...(renderer.defaultLabel ? { defaultLabel: renderer.defaultLabel } : {}),
    }
  }
  return base
}

/** 查询字段样本；传入 normalizationField 时同时查询两字段并返回 v/norm 比值数组（无效比值位置为 null）。 */
export async function queryLineFieldValues(
  layer: any,
  field: string,
  normalizationField?: string,
): Promise<unknown[]> {
  if (!layer || typeof layer.queryFeatures !== 'function') throw new Error('当前图层不支持字段查询')
  await layer.load?.()
  const normField = normalizationField?.trim() || undefined
  const outFields = normField && normField !== field ? [field, normField] : [field]
  const result = await layer.queryFeatures({
    where: '1=1',
    outFields,
    returnGeometry: false,
    num: SAMPLE_LIMIT,
  })
  const features: any[] = Array.isArray(result?.features) ? result.features.slice(0, SAMPLE_LIMIT) : []
  if (!normField) return features.map(f => f?.attributes?.[field])
  if (normField === field) return features.map(f => ratioValue(f?.attributes?.[field], f?.attributes?.[field]))
  return normalizeRatioSamples(
    features.map(f => f?.attributes?.[field]),
    features.map(f => f?.attributes?.[normField]),
  )
}
