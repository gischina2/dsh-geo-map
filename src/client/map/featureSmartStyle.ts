import type { GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import {
  LINE_COLOR_RAMPS,
  LINE_UNIQUE_PALETTES,
  clampClasses,
  clampNumber,
  computeLineBreaks,
  fieldKindOf,
  listLineMappingFields,
  normalizeUniqueLimit,
  queryLineFieldValues,
  rampColorsForParams,
  sampleColorRamp,
  type LineSmartMethod,
  type LineSmartTheme,
} from './lineSmartStyle'

/**
 * 点 / 面图层智能制图（参照 GeoScene MapViewer「样式 → 智能制图」）：
 * - 点模板：位置(单一符号) / 计数和数量(颜色) / 计数和数量(大小) / 类型(唯一值符号)
 * - 面模板：位置(单一符号) / 计数和数量(颜色) / 类型(唯一值符号)（面按面积本身表达，不做大小模板）
 * 纯函数不依赖 ArcGIS，便于单测与缓存复用。
 */

export type FeatureSmartGeometry = 'point' | 'polygon'
export type FeatureSmartTemplate = 'location' | 'color' | 'size' | 'unique'

export interface FeatureSmartParams {
  field?: string
  template: FeatureSmartTemplate
  rampId?: string
  paletteId?: string
  theme?: LineSmartTheme
  classes?: number
  method?: LineSmartMethod
  /** 点基础大小（px，location / color / unique 模板使用） */
  baseSize?: number
  /** 点大小模板最小尺寸（px） */
  minSize?: number
  /** 点大小模板最大尺寸（px） */
  maxSize?: number
  /** 点内置形状 */
  marker?: NonNullable<GeoSymbolSpec['marker']>
  /** 面填充图案 */
  fill?: NonNullable<GeoSymbolSpec['fill']>
  /** 点 / 面轮廓颜色 */
  outlineColor?: string
  /** 点 / 面轮廓宽度（px） */
  outlineWidth?: number
  /** 基础颜色（location / 点 size 模板使用） */
  color?: string
  /** 不透明度 0..1 */
  opacity?: number
  /** 唯一值模板单值自定义颜色 */
  valueColors?: Record<string, string>
  /** 唯一值模板展示的类别数上限（0/undefined = 全部，安全上限 500） */
  uniqueLimit?: number
}

export { fieldKindOf, listLineMappingFields, queryLineFieldValues }

export const FEATURE_UNIQUE_LIMIT = 500
const MIN_CLASSES = 2
const MAX_CLASSES = 7
const DEFAULT_COLOR = '#0f766e'
const DEFAULT_OUTLINE = '#ffffff'

export function defaultOutlineFor(geometry: FeatureSmartGeometry): string {
  // 面轮廓用深灰蓝：浅色带起点（如 #eff6ff）在浅色底图上也能看清边界；点描边用深墨色。
  return geometry === 'polygon' ? '#64748b' : '#0f172a'
}

export function buildFeatureSmartRenderer(
  geometry: FeatureSmartGeometry,
  params: FeatureSmartParams,
  rawValues: unknown[],
  existing?: GeoRendererSpec,
  baseSymbol?: GeoSymbolSpec,
): GeoRendererSpec {
  const symbolBase: GeoSymbolSpec = {
    ...(baseSymbol ?? (existing && existing.type !== 'heatmap' ? existing.symbol : undefined) ?? {}),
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

  if (params.template === 'location' || !params.field || (geometry === 'polygon' && params.template === 'size')) {
    return { type: 'simple', color, symbol, opacity }
  }

  if (params.template === 'unique') {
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
      .slice(0, normalizeUniqueLimit(params.uniqueLimit))
    const palette = (LINE_UNIQUE_PALETTES.find(p => p.id === params.paletteId) ?? LINE_UNIQUE_PALETTES[0]!).colors
    const values = entries.map((entry, index) => ({
      value: rawByKey.get(entry.value) ?? entry.value,
      color: params.valueColors?.[entry.value] ?? palette[index % palette.length]!,
      label: entry.value,
    }))
    return {
      type: 'unique-value',
      field: params.field,
      values,
      symbol,
      opacity,
    }
  }

  const breaks = computeLineBreaks(rawValues, params.classes ?? 5, params.method ?? 'natural-breaks')
  if (breaks.length === 0) {
    return { type: 'simple', color, symbol, opacity }
  }

  if (params.template === 'size' && geometry === 'point') {
    const minSize = clampNumber(params.minSize ?? 6, 2, 50)
    const maxSize = clampNumber(params.maxSize ?? 28, minSize, 80)
    // high-to-low 在大小模板中表示「小到大」（低值小、高值大），low-to-high 反之。
    const smallToLarge = (params.theme ?? 'high-to-low') === 'high-to-low'
    const infos = breaks.map((b, i) => {
      const t = breaks.length === 1 ? 1 : i / (breaks.length - 1)
      const size = smallToLarge ? minSize + (maxSize - minSize) * t : maxSize - (maxSize - minSize) * t
      return {
        min: b.min,
        max: b.max,
        label: b.label,
        color,
        size: Number(size.toFixed(2)),
      }
    })
    return {
      type: 'class-breaks',
      field: params.field,
      classBreakInfos: infos,
      symbol: { ...symbol, size: minSize },
      opacity,
    }
  }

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
    symbol,
    opacity,
  }
}

/** 从已有 renderer 推断点/面智能制图参数（打开面板回显）。 */
export function inferFeatureSmartParams(geometry: FeatureSmartGeometry, renderer?: GeoRendererSpec): FeatureSmartParams {
  const base: FeatureSmartParams = {
    template: 'location',
    rampId: 'blue',
    paletteId: 'smart',
    theme: 'high-to-low',
    classes: 5,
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
      template: 'unique',
      field: renderer.field,
      baseSize: renderer.symbol?.size ?? 10,
      marker: renderer.symbol?.marker ?? 'circle',
      fill: renderer.symbol?.fill ?? 'solid',
      outlineColor: renderer.symbol?.outlineColor ?? base.outlineColor,
      outlineWidth: renderer.symbol?.outlineWidth ?? 1,
      opacity: renderer.opacity ?? 1,
    }
  }
  if (renderer.type === 'class-breaks') {
    const infos = renderer.classBreakInfos ?? []
    const sizes = infos.map(i => i.size).filter((s): s is number => typeof s === 'number')
    const isSize =
      geometry === 'point' && sizes.length > 0 && Math.max(...sizes) - Math.min(...sizes) > 0.5
    const colors = infos.map(i => i.color)
    let rampId: string | undefined = base.rampId
    if (!isSize && colors.length > 1) {
      for (const ramp of LINE_COLOR_RAMPS) {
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
    return {
      ...base,
      template: isSize ? 'size' : 'color',
      field: renderer.field,
      rampId,
      classes: Math.max(MIN_CLASSES, Math.min(MAX_CLASSES, infos.length || 5)),
      baseSize: renderer.symbol?.size ?? 10,
      marker: renderer.symbol?.marker ?? 'circle',
      fill: renderer.symbol?.fill ?? 'solid',
      outlineColor: renderer.symbol?.outlineColor ?? base.outlineColor,
      outlineWidth: renderer.symbol?.outlineWidth ?? 1,
      color: isSize ? (colors[0] ?? DEFAULT_COLOR) : base.color,
      minSize: isSize ? Math.min(...sizes) : 6,
      maxSize: isSize ? Math.max(...sizes) : 28,
      opacity: renderer.opacity ?? 1,
    }
  }
  return base
}
