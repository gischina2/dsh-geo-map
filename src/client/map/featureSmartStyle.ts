import type { GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import { DEFAULT_CLASSES } from '@shared/smartStyleLimits'
import { buildHeatmapSpec, DEFAULT_HEATMAP_RAMP_ID } from './heatmapSpec'
import { COLOR_RAMPS, type UniqueValueSchemeMode } from './colorRamps'
import {
  clampClasses,
  clampNumber,
  computeLineBreaks,
  fallbackFieldsFor,
  fieldKindOf,
  listLineMappingFields,
  numericStatsOf,
  queryLineFieldValues,
  sampleColorRamp,
  themeColorsForBreaks,
  uniqueValuesForParams,
  type ClassifyBreakOptions,
  type LineSmartMethod,
  type LineSmartTheme,
  type LineSmartParams,
  smartTargetFields,
  sizeVariableFieldsFor,
  sizeVisualVariableOption,
} from './lineSmartStyle'
import { buildDotDensitySpec, mergeSmartVisualVariables } from './templateCatalog'

/**
 * 点 / 面图层智能制图纯函数构建器（与线共用分级算法、主题色带、归一化与兜底字段）。
 */

export type FeatureSmartGeometry = 'point' | 'polygon'
export type FeatureSmartTemplate = 'location' | 'color' | 'size' | 'unique' | 'heatmap' | 'dot-density' | 'color-size' | 'unique-size'

export interface FeatureSmartParams extends ClassifyBreakOptions {
  field?: string
  valueExpression?: string
  valueExpressionTitle?: string
  secondaryField?: string
  sizeRange?: [number, number]
  sizeMinValue?: number
  sizeMaxValue?: number
  secondarySamples?: unknown[]
  dotValue?: number
  dotSize?: number
  template: FeatureSmartTemplate
  rampId?: string
  paletteId?: string
  theme?: LineSmartTheme
  classes?: number
  method?: LineSmartMethod
  baseSize?: number
  minSize?: number
  maxSize?: number
  marker?: NonNullable<GeoSymbolSpec['marker']>
  fill?: NonNullable<GeoSymbolSpec['fill']>
  outlineColor?: string
  outlineWidth?: number
  color?: string
  opacity?: number
  valueColors?: Record<string, string>
  uniqueLimit?: number
  themeAnchor?: number
  themeBandWidth?: number
  reverseRamp?: boolean
  normalizationField?: string
  paletteColors?: string[]
  paletteMode?: UniqueValueSchemeMode
  valueOrder?: Array<string | number>
  valueLabels?: Record<string, string>
  showDefault?: boolean
  defaultColor?: string
  defaultLabel?: string
  defaultOpacity?: number
  includeDefaultInLegend?: boolean
  hiddenValues?: Record<string, boolean>
}

export { fieldKindOf, listLineMappingFields, queryLineFieldValues }

export const FEATURE_UNIQUE_LIMIT = 500
const DEFAULT_COLOR = '#0f766e'

export function defaultOutlineFor(geometry: FeatureSmartGeometry): string {
  return geometry === 'polygon' ? '#64748b' : '#0f172a'
}

export function buildFeatureSmartRenderer(
  geometry: FeatureSmartGeometry,
  params: FeatureSmartParams,
  rawValues: unknown[],
  existing?: GeoRendererSpec,
  baseSymbol?: GeoSymbolSpec,
): GeoRendererSpec {
  if (geometry === 'point' && params.template === 'heatmap') {
    const previous = existing?.type === 'heatmap' ? existing : undefined
    return buildHeatmapSpec({
      field: params.field,
      rampId: params.rampId ?? previous?.rampId,
      radius: previous?.radius,
      blurRadius: previous?.blurRadius,
      minDensity: previous?.minDensity,
      maxDensity: previous?.maxDensity,
      referenceScale: previous?.referenceScale,
      legendOptions: previous?.legendOptions,
      opacity: params.opacity ?? previous?.opacity,
    })
  }
  if (params.template === 'dot-density' && typeof params.field === 'string' && params.field.trim()) {
    return buildDotDensitySpec({ field: params.field.trim(), color: params.color, dotValue: params.dotValue, dotSize: params.dotSize })
  }
  const symbolBase: GeoSymbolSpec = {
    ...(baseSymbol ?? (existing && existing.type !== 'heatmap' && 'symbol' in existing ? existing.symbol : undefined) ?? {}),
  }
  const outlineColor = params.outlineColor ?? symbolBase.outlineColor ?? defaultOutlineFor(geometry)
  const outlineWidth = clampNumber(params.outlineWidth ?? symbolBase.outlineWidth ?? 1, 0, 10)
  const baseSize = clampNumber(params.baseSize ?? symbolBase.size ?? 10, 2, 60)
  const symbol: GeoSymbolSpec =
    geometry === 'point'
      ? {
          ...symbolBase,
          marker: params.marker ?? symbolBase.marker ?? 'circle',
          size: baseSize,
          outlineColor,
          outlineWidth,
        }
      : {
          ...symbolBase,
          fill: params.fill ?? symbolBase.fill ?? 'solid',
          outlineColor,
          outlineWidth,
        }

  const opacity = clampNumber(params.opacity ?? 1, 0.05, 1)
  const color = params.color ?? (existing?.type === 'simple' ? existing.color : undefined) ?? DEFAULT_COLOR
  const existingClassified = existing && (existing.type === 'unique-value' || existing.type === 'class-breaks') ? existing : undefined
  const target = smartTargetFields(params)
  const hasTarget = ('field' in target && Boolean(target.field)) || ('valueExpression' in target && Boolean(target.valueExpression))

  // dot-density 无有效 field 时走 simple 兜底，绝不落入分级分支产出 field:'' 脏 spec。
  if (
    params.template === 'location' ||
    params.template === 'heatmap' ||
    params.template === 'dot-density' ||
    !hasTarget ||
    (geometry === 'polygon' && params.template === 'size')
  ) {
    const simpleVv = mergeSmartVisualVariables(existing)
    return { type: 'simple', color, symbol, opacity, ...(simpleVv ? { visualVariables: simpleVv } : {}) }
  }

  if (params.template === 'unique' || params.template === 'unique-size') {
    const values = uniqueValuesForParams(params.field ?? params.valueExpression ?? 'valueExpression', rawValues, params, existing)
    // 面图层不写入 visualVariables.size（避免面积缩放误导），但保留 secondaryField 元数据以便参数回推一致。
    const sizeMeta = params.template === 'unique-size'
      ? sizeVariableFieldsFor(params, 6, 28)
      : undefined
    const sizeVv = sizeMeta && geometry !== 'polygon' ? sizeVisualVariableOption(sizeMeta) : undefined
    const mergedVv = mergeSmartVisualVariables(existing, sizeVv)
    return {
      type: 'unique-value',
      ...target,
      values,
      symbol,
      opacity,
      ...(sizeMeta ? sizeMeta : {}),
      ...(mergedVv ? { visualVariables: mergedVv } : {}),
      ...fallbackFieldsFor(existingClassified, params as unknown as Partial<LineSmartParams>, true),
    }
  }

  const breaks = computeLineBreaks(rawValues, params.classes ?? DEFAULT_CLASSES, params.method ?? 'natural-breaks', {
    stdDevMultiplier: params.stdDevMultiplier,
    manualBreaks: params.manualBreaks,
    roundClasses: params.roundClasses,
  })
  if (breaks.length === 0) {
    const emptyVv = mergeSmartVisualVariables(existing)
    return { type: 'simple', color, symbol, opacity, ...(emptyVv ? { visualVariables: emptyVv } : {}) }
  }

  if (params.template === 'size' && geometry === 'point') {
    const minSize = clampNumber(params.minSize ?? 6, 2, 50)
    const maxSize = clampNumber(params.maxSize ?? 28, minSize, 80)
    const smallToLarge = (params.theme ?? 'high-to-low') === 'high-to-low' && !params.reverseRamp
    const infos = breaks.map((b, i) => {
      const t = breaks.length === 1 ? 1 : i / (breaks.length - 1)
      const size = smallToLarge ? minSize + (maxSize - minSize) * t : maxSize - (maxSize - minSize) * t
      return { min: b.min, max: b.max, label: b.label, color, size: Number(size.toFixed(2)) }
    })
    const sizeOnlyVv = mergeSmartVisualVariables(existing)
    return {
      type: 'class-breaks',
      ...target,
      classBreakInfos: infos,
      symbol: { ...symbol, size: minSize },
      opacity,
      ...(sizeOnlyVv ? { visualVariables: sizeOnlyVv } : {}),
      ...fallbackFieldsFor(existingClassified, params as unknown as Partial<LineSmartParams>, false),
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
    ? sizeVariableFieldsFor(params, 6, 28)
    : undefined
  const sizeVv = sizeMeta && geometry !== 'polygon' ? sizeVisualVariableOption(sizeMeta) : undefined
  const mergedVv = mergeSmartVisualVariables(existing, sizeVv)
  return {
    type: 'class-breaks',
    ...target,
    classBreakInfos: infos,
    symbol: sizeMeta && geometry === 'point' ? { ...symbol, size: sizeMeta.sizeRange[0] } : symbol,
    opacity,
    ...(sizeMeta ? sizeMeta : {}),
    ...(mergedVv ? { visualVariables: mergedVv } : {}),
    ...fallbackFieldsFor(existingClassified, params as unknown as Partial<LineSmartParams>, false),
  }
}

export function inferFeatureSmartParams(geometry: FeatureSmartGeometry, renderer?: GeoRendererSpec): FeatureSmartParams {
  const base: FeatureSmartParams = {
    template: 'location',
    rampId: 'blue',
    paletteId: 'smart',
    theme: 'high-to-low',
    classes: DEFAULT_CLASSES,
    method: 'natural-breaks',
    baseSize: 10,
    minSize: 6,
    maxSize: 28,
    marker: 'circle',
    fill: 'solid',
    outlineColor: defaultOutlineFor(geometry),
    outlineWidth: 1,
    color: DEFAULT_COLOR,
    opacity: 1,
  }
  if (!renderer) return base
  if (renderer.type === 'dot-density') {
    return {
      ...base,
      template: 'dot-density',
      field: renderer.field,
      color: renderer.color ?? DEFAULT_COLOR,
      dotValue: renderer.dotValue ?? 1,
      dotSize: renderer.dotSize ?? 2,
    }
  }
  if (renderer.type === 'heatmap') {
    return {
      ...base,
      template: 'heatmap',
      field: renderer.field,
      rampId: renderer.rampId ?? DEFAULT_HEATMAP_RAMP_ID,
      opacity: renderer.opacity ?? 1,
    }
  }
  if (renderer.type === 'simple') {
    const cimColors = renderer.symbol?.cimRef ? renderer.symbol.cimColors : undefined
    return {
      ...base,
      template: 'location',
      color: cimColors?.color ?? renderer.color ?? DEFAULT_COLOR,
      baseSize: cimColors?.markerSize ?? renderer.symbol?.size ?? 10,
      marker: renderer.symbol?.marker ?? 'circle',
      fill: renderer.symbol?.fill ?? 'solid',
      outlineColor: cimColors?.stroke ?? renderer.symbol?.outlineColor ?? base.outlineColor,
      outlineWidth: cimColors?.strokeWidth ?? renderer.symbol?.outlineWidth ?? 1,
      opacity: renderer.opacity ?? 1,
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
      baseSize: renderer.symbol?.size ?? 10,
      marker: renderer.symbol?.marker ?? 'circle',
      fill: renderer.symbol?.fill ?? 'solid',
      outlineColor: renderer.symbol?.outlineColor ?? base.outlineColor,
      outlineWidth: renderer.symbol?.outlineWidth ?? 1,
      opacity: renderer.opacity ?? 1,
      valueOrder: renderer.values?.map(v => v.value),
      valueLabels: Object.fromEntries((renderer.values ?? []).map(v => [String(v.value), v.label ?? String(v.value)])),
      ...(renderer.hiddenValues ? { hiddenValues: renderer.hiddenValues } : {}),
      ...(renderer.showDefault !== undefined ? { showDefault: renderer.showDefault } : {}),
      ...(renderer.defaultColor ? { defaultColor: renderer.defaultColor } : {}),
      ...(renderer.defaultLabel ? { defaultLabel: renderer.defaultLabel } : {}),
    }
  }
  if (renderer.type === 'class-breaks') {
    const infos = renderer.classBreakInfos ?? []
    const sizes = infos.map(i => i.size).filter((s): s is number => typeof s === 'number')
    const isSize =
      !renderer.secondaryField && geometry === 'point' && sizes.length > 0 && Math.max(...sizes) - Math.min(...sizes) > 0.5
    const colors = infos.map(i => i.color)
    let rampId: string | undefined = base.rampId
    if (!isSize && colors.length > 1) {
      for (const ramp of COLOR_RAMPS.filter(r => r.type !== 'qualitative')) {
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
      rampId,
      classes: clampClasses(infos.length || DEFAULT_CLASSES),
      baseSize: renderer.symbol?.size ?? 10,
      marker: renderer.symbol?.marker ?? 'circle',
      fill: renderer.symbol?.fill ?? 'solid',
      outlineColor: renderer.symbol?.outlineColor ?? base.outlineColor,
      outlineWidth: renderer.symbol?.outlineWidth ?? 1,
      color: isSize ? (colors[0] ?? DEFAULT_COLOR) : base.color,
      minSize: isSize ? Math.min(...sizes) : 6,
      maxSize: isSize ? Math.max(...sizes) : 28,
      opacity: renderer.opacity ?? 1,
      ...(renderer.normalizationField ? { normalizationField: renderer.normalizationField } : {}),
      ...(interiorCuts.length && interiorCuts.length < 20 ? { manualBreaks: interiorCuts } : {}),
      ...(renderer.showDefault !== undefined ? { showDefault: renderer.showDefault } : {}),
      ...(renderer.defaultColor ? { defaultColor: renderer.defaultColor } : {}),
      ...(renderer.defaultLabel ? { defaultLabel: renderer.defaultLabel } : {}),
    }
  }
  return base
}
