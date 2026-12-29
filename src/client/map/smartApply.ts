import type { GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import { DEFAULT_CLASSES } from '@shared/smartStyleLimits'
import {
  buildLineSmartRenderer,
  fieldKindOf,
  normalizeRatioSamples,
  queryLineFieldValues,
  ratioValue,
  smartSampleCacheKey,
  validateManualBreaks,
  type LineSmartMethod,
  type LineSmartParams,
  type LineSmartTheme,
} from './lineSmartStyle'
import {
  buildFeatureSmartRenderer,
  type FeatureSmartGeometry,
  type FeatureSmartParams,
} from './featureSmartStyle'
import { buildHeatmapSpec, type HeatmapLegendSpec } from './heatmapSpec'
import { sampleArcadeExpressionValues, type ArcadeApiLike } from './arcadeExpression'

export { smartSampleCacheKey, ratioValue, normalizeRatioSamples }

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 智能制图唯一共享入口（面板与 geo_smart_style 工具共用）。
 * normalizationField 约定：本模块的抽样入口与面板查询层先计算 v/norm 比值，
 * 再把比值数组作为 rawValues 交给 computeSmartSpecFromSample 纯内核。
 */

export type SmartStyleMethod = 'auto' | 'unique' | 'class-breaks'
export type SmartClassifyMethod = LineSmartMethod
export type SmartTemplate = 'location' | 'color' | 'size' | 'unique' | 'heatmap' | 'dot-density' | 'color-size' | 'unique-size'
export type SmartGeometry = FeatureSmartGeometry | 'line'

export interface SmartApplyOptions {
  field?: string
  /** Arcade 表达式源码（与 field 互斥）。 */
  valueExpression?: string
  valueExpressionTitle?: string
  /** 第二属性字段（颜色和大小 / 类型和大小）。 */
  secondaryField?: string
  sizeRange?: [number, number]
  sizeMinValue?: number
  sizeMaxValue?: number
  secondarySamples?: unknown[]
  dotValue?: number
  dotSize?: number
  template?: SmartTemplate
  /** 兼容旧 auto/unique/class-breaks，同时接受 5 种分级方法（含 std-dev / manual）。 */
  method?: SmartStyleMethod | SmartClassifyMethod
  /** 分级数 1..10，默认 5（由共享 builder 的 clampClasses 收敛）。 */
  classes?: number
  rampId?: string
  paletteId?: string
  theme?: LineSmartTheme
  reverseRamp?: boolean
  stdDevMultiplier?: number
  manualBreaks?: number[]
  roundClasses?: number
  themeAnchor?: number
  themeBandWidth?: number
  normalizationField?: string
  uniqueLimit?: number
  paletteColors?: string[]
  paletteMode?: 'continuous' | 'discrete'
  valueOrder?: Array<string | number>
  valueLabels?: Record<string, string>
  showDefault?: boolean
  defaultColor?: string
  defaultLabel?: string
  defaultOpacity?: number
  includeDefaultInLegend?: boolean
  hiddenValues?: Record<string, boolean>
  fieldKind?: 'numeric' | 'categorical'
  opacity?: number
  color?: string
  baseSize?: number
  minSize?: number
  maxSize?: number
  baseWidth?: number
  minWidth?: number
  maxWidth?: number
  marker?: FeatureSmartParams['marker']
  fill?: FeatureSmartParams['fill']
  outlineColor?: string
  outlineWidth?: number
  lineStyle?: LineSmartParams['lineStyle']
  valueColors?: Record<string, string>
  radius?: number
  blurRadius?: number
  minDensity?: number
  maxDensity?: number
  referenceScale?: number
  colorStops?: Array<{ ratio: number; color: string }>
  legendOptions?: HeatmapLegendSpec
}

export interface SmartStyleStats {
  field: string
  kind: 'numeric' | 'categorical'
  sampled: number
  valid: number
  method: 'unique-value' | 'class-breaks' | 'simple' | 'heatmap' | 'dot-density'
  template?: string
  valueExpression?: string
  breakCount?: number
  secondaryField?: string
  numeric?: { min: number; max: number; mean: number; classes: number }
  categorical?: { distinct: number; limit: number; top: Array<{ value: string; count: number }> }
}

export interface SmartStyleResult {
  renderer: GeoRendererSpec
  stats: SmartStyleStats
  /** 本次用于断点计算的样本值（启用划分依据时已是 v/norm 比值）。 */
  rawValues?: unknown[]
  resolvedTemplate?: SmartTemplate
}

export interface SmartSampleInput {
  geometryType?: string
  geometry?: SmartGeometry
  field?: string
  rawValues?: unknown[]
  params?: SmartApplyOptions
  existing?: GeoRendererSpec
  baseSymbol?: GeoSymbolSpec
  valueExpression?: string
}

const LEGACY_METHODS = new Set<string>(['auto', 'unique', 'class-breaks'])
const CLASSIFY_METHODS = new Set<string>(['natural-breaks', 'equal-interval', 'quantile', 'std-dev', 'manual'])
const TEMPLATES = new Set<string>(['location', 'color', 'size', 'unique', 'heatmap', 'dot-density', 'color-size', 'unique-size'])

export function isSmartClassifyMethod(value?: string): value is SmartClassifyMethod {
  return Boolean(value && CLASSIFY_METHODS.has(value))
}

export function isLegacySmartMethod(value?: string): value is SmartStyleMethod {
  return Boolean(value && LEGACY_METHODS.has(value))
}

export function normalizeSmartGeometry(geometryType?: string, explicit?: SmartGeometry): SmartGeometry {
  if (explicit) return explicit
  switch (geometryType) {
    case 'line':
    case 'polyline':
      return 'line'
    case 'polygon':
    case 'multipolygon':
      return 'polygon'
    default:
      return 'point'
  }
}

export function formatSmartNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  const abs = Math.abs(value)
  if (abs >= 1000) return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
  if (abs >= 1) return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return value.toPrecision(2)
}

function nonEmptyValues(rawValues: unknown[]): unknown[] {
  return rawValues.filter(value => value !== null && value !== undefined && value !== '')
}

function inferKindFromValues(rawValues: unknown[]): 'numeric' | 'categorical' {
  const values = nonEmptyValues(rawValues)
  if (values.length === 0) return 'categorical'
  return values.every(value => typeof value === 'number' && Number.isFinite(value)) ? 'numeric' : 'categorical'
}

export function resolveSmartTemplate(
  options: SmartApplyOptions,
  fieldKind?: 'numeric' | 'categorical',
): SmartTemplate {
  const field = options.field
  const hasTarget = Boolean((field && field.trim()) || (options.valueExpression && options.valueExpression.trim()))
  if (options.template && TEMPLATES.has(options.template)) return options.template
  switch (options.method) {
    case 'unique':
      return hasTarget ? 'unique' : 'location'
    case 'class-breaks':
      return hasTarget ? 'color' : 'location'
    case 'auto':
    case undefined:
    default:
      if (!hasTarget) return 'location'
      return (options.fieldKind ?? fieldKind ?? 'categorical') === 'numeric' ? 'color' : 'unique'
  }
}

/** 数值分级模板才应用划分依据字段；返回规范化后的字段名或 undefined。 */
export function effectiveNormalizationField(
  template: SmartTemplate,
  normalizationField?: string,
): string | undefined {
  if (template !== 'color' && template !== 'size' && template !== 'color-size') return undefined
  const norm = normalizationField?.trim()
  return norm || undefined
}

/** 纯函数唯一内核：与面板 builder 直接调用同参数产出深度相等。 */
export function computeSmartSpecFromSample(input: SmartSampleInput): GeoRendererSpec {
  const { geometryType, geometry, existing, baseSymbol } = input
  const params = input.params ?? {}
  const field = (input.field ?? params.field)?.trim() || undefined
  const valueExpression = (input.valueExpression ?? params.valueExpression)?.trim() || undefined
  const targetField = valueExpression ? undefined : field
  const rawValues = input.rawValues ?? []
  const g = normalizeSmartGeometry(geometryType, geometry)
  const fieldKind = params.fieldKind ?? (targetField || rawValues.length ? inferKindFromValues(rawValues) : undefined)
  const template = resolveSmartTemplate({ ...params, field: targetField, valueExpression }, fieldKind)
  const classifyMethod = isSmartClassifyMethod(params.method) ? params.method : undefined
  const normalizationField = valueExpression ? undefined : effectiveNormalizationField(template, params.normalizationField)

  if (template === 'heatmap') {
    if (g !== 'point') {
      if (g === 'line') {
        return buildLineSmartRenderer({ template: 'location', field, method: classifyMethod }, rawValues, existing, baseSymbol)
      }
      return buildFeatureSmartRenderer(g, { template: 'location', field, method: classifyMethod }, rawValues, existing, baseSymbol)
    }
    return buildHeatmapSpec({
      field,
      rampId: params.rampId,
      colorStops: params.colorStops,
      radius: params.radius,
      blurRadius: params.blurRadius,
      minDensity: params.minDensity,
      maxDensity: params.maxDensity,
      referenceScale: params.referenceScale,
      opacity: params.opacity,
      legendOptions: params.legendOptions,
    })
  }

  const sharedClassify = {
    field: targetField,
    valueExpression,
    secondaryField: params.secondaryField,
    sizeRange: params.sizeRange,
    sizeMinValue: params.sizeMinValue,
    sizeMaxValue: params.sizeMaxValue,
    secondarySamples: params.secondarySamples,
    dotValue: params.dotValue,
    dotSize: params.dotSize,
    method: classifyMethod,
    classes: params.classes,
    rampId: params.rampId,
    paletteId: params.paletteId,
    theme: params.theme,
    reverseRamp: params.reverseRamp,
    stdDevMultiplier: params.stdDevMultiplier,
    manualBreaks: params.manualBreaks,
    roundClasses: params.roundClasses,
    themeAnchor: params.themeAnchor,
    themeBandWidth: params.themeBandWidth,
    normalizationField,
    uniqueLimit: params.uniqueLimit,
    paletteColors: params.paletteColors,
    paletteMode: params.paletteMode,
    valueOrder: params.valueOrder,
    valueLabels: params.valueLabels,
    showDefault: params.showDefault,
    defaultColor: params.defaultColor,
    defaultLabel: params.defaultLabel,
    defaultOpacity: params.defaultOpacity,
    includeDefaultInLegend: params.includeDefaultInLegend,
    hiddenValues: params.hiddenValues,
    opacity: params.opacity,
    color: params.color,
    valueColors: params.valueColors,
  }

  if (g === 'line') {
    const lineParams: LineSmartParams = {
      ...sharedClassify,
      template: template as LineSmartParams['template'],
      baseWidth: params.baseWidth,
      minWidth: params.minWidth,
      maxWidth: params.maxWidth,
      lineStyle: params.lineStyle,
    }
    return buildLineSmartRenderer(lineParams, rawValues, existing, baseSymbol)
  }

  const featureParams: FeatureSmartParams = {
    ...sharedClassify,
    template: template as FeatureSmartParams['template'],
    baseSize: params.baseSize,
    minSize: params.minSize,
    maxSize: params.maxSize,
    marker: params.marker,
    fill: params.fill,
    outlineColor: params.outlineColor,
    outlineWidth: params.outlineWidth,
  }
  return buildFeatureSmartRenderer(g, featureParams, rawValues, existing, baseSymbol)
}

export function buildSmartStats(
  field: string,
  rawValues: unknown[],
  renderer: GeoRendererSpec,
  fieldKindHint?: 'numeric' | 'categorical',
  resolvedTemplate?: SmartTemplate,
): SmartStyleStats {
  const values = nonEmptyValues(rawValues)
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const kind = fieldKindHint ?? (nums.length === values.length && nums.length > 0 ? 'numeric' : 'categorical')
  const base = {
    field,
    sampled: rawValues.length,
    valid: values.length,
  }
  if (renderer.type === 'class-breaks' && nums.length > 0) {
    const min = Math.min(...nums)
    const max = Math.max(...nums)
    const mean = nums.reduce((sum, v) => sum + v, 0) / nums.length
    return {
      ...base,
      kind: 'numeric',
      method: 'class-breaks',
      numeric: { min, max, mean, classes: renderer.classBreakInfos?.length ?? 0 },
    }
  }
  if (renderer.type === 'unique-value') {
    const counts = new Map<string, number>()
    for (const v of values) {
      const key = String(v)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const top = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    return {
      ...base,
      kind: 'categorical',
      method: 'unique-value',
      categorical: {
        distinct: top.length,
        limit: renderer.values?.length ?? 0,
        top,
      },
    }
  }
  return {
    ...base,
    kind,
    method:
      renderer.type === 'heatmap'
        ? 'heatmap'
        : renderer.type === 'dot-density'
          ? 'dot-density'
          : resolvedTemplate === 'unique' && values.length === 0
            ? 'unique-value'
            : 'simple',
  }
}

/** 单次合并查询同时取主字段（含归一化）与第二字段样本，保证每条 SQL 查询 outFields 均包含主字段。 */
async function queryPrimaryAndSecondary(
  layer: any,
  field: string,
  normalizationField: string | undefined,
  secondaryField: string | undefined,
): Promise<{ primary: unknown[]; secondary: unknown[] }> {
  if (!secondaryField) {
    return { primary: await queryLineFieldValues(layer, field, normalizationField), secondary: [] }
  }
  const outFields = [...new Set([field, ...(normalizationField ? [normalizationField] : []), secondaryField])]
  const result = await layer.queryFeatures({ where: '1=1', outFields, returnGeometry: false, num: 10000 })
  const features: any[] = Array.isArray(result?.features) ? result.features.slice(0, 10000) : []
  const primary = features.map(f => {
    const v = f?.attributes?.[field]
    if (!normalizationField) return v
    return ratioValue(v, normalizationField === field ? v : f?.attributes?.[normalizationField])
  })
  const secondary = features.map(f => f?.attributes?.[secondaryField])
  return { primary, secondary }
}

export interface SmartComputeDeps {
  arcade?: ArcadeApiLike
}

export async function computeSmartSpecForLayer(
  layer: any,
  options: SmartApplyOptions = {},
  existing?: GeoRendererSpec,
  deps?: SmartComputeDeps,
): Promise<SmartStyleResult> {
  if (!layer || typeof layer.queryFeatures !== 'function') {
    throw new Error('当前图层不支持字段查询，无法生成智能样式')
  }
  const field = typeof options.field === 'string' ? options.field.trim() : ''
  const valueExpression = typeof options.valueExpression === 'string' ? options.valueExpression.trim() : ''
  if (field && valueExpression) {
    throw new Error('field 与 valueExpression 互斥，请只传其中一个')
  }
  const preliminaryTemplate = resolveSmartTemplate({ ...options, field: field || undefined, valueExpression: valueExpression || undefined })
  if (!field && !valueExpression && preliminaryTemplate !== 'location' && preliminaryTemplate !== 'heatmap') {
    throw new Error(preliminaryTemplate === 'dot-density' ? '点密度模板（dot-density）需要指定 field 字段' : '缺少字段名')
  }
  if ((field || valueExpression) && typeof layer.load === 'function') {
    try {
      await layer.load()
    } catch {
      // 与面板一致：部分服务 load 报错仍可查询字段。
    }
  }
  const layerFields: any[] = Array.isArray(layer?.fields) ? layer.fields : []
  const fieldMeta = field ? layerFields.find(item => item?.name === field) : undefined
  if (field && layerFields.length > 0 && !fieldMeta) {
    throw new Error(`图层不存在字段「${field}」`)
  }
  if (valueExpression && !fieldMeta) {
    // 表达式模式无需 fieldMeta
  }
  const template = resolveSmartTemplate(
    { ...options, field: field || undefined, valueExpression: valueExpression || undefined },
    field ? (fieldMeta ? fieldKindOf(layer, field) : undefined) : undefined,
  )
  const normalizationField = valueExpression ? undefined : effectiveNormalizationField(template, options.normalizationField)
  if (normalizationField && layerFields.length > 0) {
    const normMeta = layerFields.find(item => item?.name === normalizationField)
    if (!normMeta) throw new Error(`图层不存在划分依据字段「${normalizationField}」`)
    if (normMeta.type && !['integer', 'small-integer', 'long', 'long-integer', 'double', 'float', 'single'].includes(String(normMeta.type))) {
      throw new Error(`划分依据字段「${normalizationField}」不是数值字段`)
    }
  }

  if (template === 'dot-density' && !field) {
    throw new Error('点密度模板（dot-density）需要指定 field 字段（不支持空字段或仅凭 valueExpression）')
  }

  const isDualTemplate = template === 'color-size' || template === 'unique-size'
  let secondaryField = options.secondaryField?.trim() || undefined
  if (isDualTemplate && !secondaryField) {
    const numericTypes = ['integer', 'small-integer', 'long', 'long-integer', 'double', 'float', 'single']
    const candidate = layerFields.find(
      item => item && typeof item.name === 'string' && item.name !== field && numericTypes.includes(String(item.type)),
    )
    if (candidate) secondaryField = candidate.name
    else throw new Error(`模板 ${template} 需要第二数值大小字段 secondaryField，但图层中没有可用的非主数值字段`)
  }
  const needSecondary = Boolean(secondaryField) && isDualTemplate
  if (needSecondary && secondaryField && layerFields.length > 0 && !layerFields.some(f => f?.name === secondaryField)) {
    throw new Error(`图层不存在第二属性字段「${secondaryField}」`)
  }

  const needValues = Boolean(field || valueExpression) && template !== 'location' && template !== 'heatmap'
  let rawValues: unknown[] = []
  let secondarySamples: unknown[] | undefined = options.secondarySamples
  if (needValues) {
    if (valueExpression) {
      const sampled = await sampleArcadeExpressionValues(layer, valueExpression, deps?.arcade)
      rawValues = sampled.values
      if (needSecondary && secondaryField) {
        secondarySamples = await queryLineFieldValues(layer, secondaryField)
      }
    } else if (field) {
      const combined = await queryPrimaryAndSecondary(layer, field, normalizationField, needSecondary ? secondaryField : undefined)
      rawValues = combined.primary
      if (needSecondary) secondarySamples = combined.secondary
    }
  }
  if (needValues && nonEmptyValues(rawValues).length === 0) {
    throw new Error(field ? `字段「${field}」没有可用取值，无法生成样式` : '表达式没有可用取值，无法生成样式')
  }
  const fieldKind: 'numeric' | 'categorical' | undefined = field
    ? fieldMeta
      ? fieldKindOf(layer, field)
      : inferKindFromValues(rawValues)
    : valueExpression ? inferKindFromValues(rawValues) : undefined

  if (options.method === 'manual' && options.manualBreaks !== undefined && (template === 'color' || template === 'size' || template === 'color-size')) {
    const nums = rawValues.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    if (nums.length > 0) {
      const sampleMin = Math.min(...nums)
      const sampleMax = Math.max(...nums)
      if (sampleMin !== sampleMax) {
        const manualError = validateManualBreaks(options.manualBreaks, sampleMin, sampleMax)
        if (manualError) throw new Error(`手动断点非法（样本范围 ${sampleMin}..${sampleMax}）：${manualError}`)
      }
    }
  }

  const mergedOptions: SmartApplyOptions = {
    ...options,
    field: field || undefined,
    valueExpression: valueExpression || undefined,
    fieldKind,
    normalizationField,
    secondaryField: needSecondary ? secondaryField : undefined,
    secondarySamples,
  }
  const renderer = computeSmartSpecFromSample({
    geometryType: layer?.geometryType,
    field: field || undefined,
    valueExpression: valueExpression || undefined,
    rawValues,
    params: mergedOptions,
    existing,
  })
  const normalizedGeometry = normalizeSmartGeometry(layer?.geometryType)
  if (isDualTemplate && normalizedGeometry !== 'polygon') {
    const hasSizeVv = 'visualVariables' in renderer && Boolean(renderer.visualVariables?.size?.enabled !== false && renderer.visualVariables?.size)
    if (!hasSizeVv) {
      throw new Error(`模板 ${template} 未能生成大小视觉变量（SizeVariable），已中止以避免返回无大小变量的假成功样式`)
    }
  }
  const stats: SmartStyleStats = {
    ...buildSmartStats(field || valueExpression, rawValues, renderer, fieldKind, template),
    template,
    ...(valueExpression ? { valueExpression } : {}),
    ...(renderer.type === 'class-breaks' ? { breakCount: renderer.classBreakInfos?.length ?? 0 } : {}),
    ...(renderer.type === 'dot-density' ? { breakCount: 0 } : {}),
    ...(needSecondary && secondaryField ? { secondaryField } : {}),
  }
  return { renderer, stats, rawValues, resolvedTemplate: template }
}

export { DEFAULT_CLASSES }
