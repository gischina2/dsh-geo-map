import type { GeoRendererSpec } from '@shared/types'

/**
 * 点图层热力图（HeatmapRenderer）纯配置构造函数与预设色带。
 * 不依赖 ArcGIS 运行时，供面板「热点图」模板、geo_smart_style 工具与单测共用。
 */

export interface HeatmapRampDef {
  id: string
  label: string
  /** 从低密度端到高密度端排列的锚点色（hex） */
  colors: string[]
}

export const HEATMAP_COLOR_RAMPS: HeatmapRampDef[] = [
  { id: 'heat', label: '经典热力', colors: ['#ffffb2', '#fed976', '#feb24c', '#fd8d3c', '#f03b20', '#b10026'] },
  { id: 'orangered', label: '橙红', colors: ['#fff5eb', '#fee6ce', '#fdae6b', '#f16913', '#d94801', '#8c2d04'] },
  { id: 'viridis', label: '绿黄', colors: ['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#fde725'] },
  { id: 'plasma', label: '紫红橙', colors: ['#0d0887', '#6a00a8', '#b12a90', '#e16462', '#fca636', '#f0f921'] },
  { id: 'ylgnbu', label: '青蓝', colors: ['#ffffd9', '#c7e9b4', '#41b6c4', '#2c7fb8', '#253494'] },
]

export const DEFAULT_HEATMAP_RAMP_ID = 'heat'
/** SDK 5.2 默认 radius=18（pt）、blurRadius=10（px）、minDensity=0、maxDensity=0.04、referenceScale=0。 */
export const DEFAULT_HEATMAP_RADIUS = 18
export const DEFAULT_HEATMAP_BLUR_RADIUS = 10
export const DEFAULT_HEATMAP_MIN_DENSITY = 0
export const DEFAULT_HEATMAP_MAX_DENSITY = 0.04
export const DEFAULT_HEATMAP_REFERENCE_SCALE = 0

/** SDK HeatmapRenderer 的 blurRadius(px) 与 radius(pt) 运行时换算系数（blurRadius = radius / 1.8）。 */
export const HEATMAP_RADIUS_PER_BLUR = 1.8

export interface HeatmapLegendSpec {
  title?: string
  minLabel?: string
  maxLabel?: string
}

export interface HeatmapSpecParams {
  field?: string
  rampId?: string
  /** 显式传入色标时直接使用（构建器会保证首个零比色标透明），否则按 rampId 生成。 */
  colorStops?: Array<{ ratio: number; color: string }>
  radius?: number
  blurRadius?: number
  minDensity?: number
  maxDensity?: number
  referenceScale?: number
  /** 热力色带不透明度 0..1：写入生成色标的 alpha（区别于 descriptor.opacity 图层整体不透明度）。 */
  opacity?: number
  legendOptions?: HeatmapLegendSpec
}

export function clampHeatmapNumber(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, value))
}

/** 解析 hex/rgb/rgba 颜色为 [r,g,b,a]；解析失败时回退到给定默认色。 */
export function heatmapColorParts(color: string, fallback: [number, number, number, number] = [255, 140, 0, 1]): [number, number, number, number] {
  const hexMatch = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hexMatch) {
    let hex = hexMatch[1]!
    if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('')
    const n = Number.parseInt(hex, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const rgbaMatch = color.trim().match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i)
  if (rgbaMatch) {
    return [
      Number(rgbaMatch[1]),
      Number(rgbaMatch[2]),
      Number(rgbaMatch[3]),
      rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
    ]
  }
  return fallback
}

export function heatmapRgbaString(r: number, g: number, b: number, alpha: number): string {
  const a = Number(Math.max(0, Math.min(1, alpha)).toFixed(4))
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`
}

/** 按不透明度把 hex 色标转为带 alpha 的 rgba 字符串；ratio=0 的首个色标保持完全透明以露出底图。 */
export function heatmapStopColor(color: string, ratio: number, opacity: number): string {
  const [r, g, b, baseAlpha] = heatmapColorParts(color)
  const alpha = ratio <= 0 ? 0 : baseAlpha * Math.max(0, Math.min(1, opacity))
  return heatmapRgbaString(r, g, b, alpha)
}

export function defaultHeatmapColorStops(
  rampId?: string,
  opacity = 1,
): Array<{ ratio: number; color: string }> {
  const ramp = HEATMAP_COLOR_RAMPS.find(r => r.id === rampId) ?? HEATMAP_COLOR_RAMPS[0]!
  const n = ramp.colors.length
  return ramp.colors.map((color, index) => {
    const ratio = n === 1 ? 0 : Number((index / (n - 1)).toFixed(4))
    return { ratio, color: heatmapStopColor(color, ratio, opacity) }
  })
}

/**
 * 构造完整的 heatmap GeoRendererSpec（所有可选参数显式给默认值，旧描述符仅写 type/field 也可被渲染层兜底）。
 * 当只给 blurRadius 时按 SDK 比例换算 radius；同时给出时保留给定值（渲染层应用 blurRadius 后始终以显式 radius 为准恢复半径）。
 */
export function buildHeatmapSpec(params: HeatmapSpecParams = {}): Extract<GeoRendererSpec, { type: 'heatmap' }> {
  const hasRadius = typeof params.radius === 'number' && Number.isFinite(params.radius)
  const hasBlur = typeof params.blurRadius === 'number' && Number.isFinite(params.blurRadius)
  const blurRadius = clampHeatmapNumber(
    params.blurRadius,
    DEFAULT_HEATMAP_BLUR_RADIUS,
    1,
    80,
  )
  const derivedRadius = hasRadius
    ? params.radius!
    : hasBlur
      ? Number((blurRadius * HEATMAP_RADIUS_PER_BLUR).toFixed(2))
      : DEFAULT_HEATMAP_RADIUS
  const radius = clampHeatmapNumber(derivedRadius, DEFAULT_HEATMAP_RADIUS, 1, 112)
  const resolvedBlur = hasRadius && !hasBlur
    ? Number((radius / HEATMAP_RADIUS_PER_BLUR).toFixed(2))
    : blurRadius
  const opacity = clampHeatmapNumber(params.opacity, 1, 0, 1)
  const minDensity = clampHeatmapNumber(params.minDensity, DEFAULT_HEATMAP_MIN_DENSITY, 0, Number.MAX_SAFE_INTEGER)
  const maxDensity = Math.max(
    minDensity + 1e-6,
    clampHeatmapNumber(params.maxDensity, DEFAULT_HEATMAP_MAX_DENSITY, 0, Number.MAX_SAFE_INTEGER),
  )
  const referenceScale = clampHeatmapNumber(params.referenceScale, DEFAULT_HEATMAP_REFERENCE_SCALE, 0, Number.MAX_SAFE_INTEGER)
  const ramp = HEATMAP_COLOR_RAMPS.find(r => r.id === params.rampId) ?? HEATMAP_COLOR_RAMPS[0]!
  const colorStops = params.colorStops?.length
    ? params.colorStops.map(stop => ({ ratio: stop.ratio, color: stop.color }))
    : defaultHeatmapColorStops(ramp.id, opacity)

  const legendInput = params.legendOptions
  const legendOptions: HeatmapLegendSpec | undefined = legendInput
    ? {
        ...(legendInput.title ? { title: legendInput.title } : {}),
        ...(legendInput.minLabel ? { minLabel: legendInput.minLabel } : {}),
        ...(legendInput.maxLabel ? { maxLabel: legendInput.maxLabel } : {}),
      }
    : undefined

  return {
    type: 'heatmap',
    ...(params.field ? { field: params.field } : {}),
    rampId: ramp.id,
    colorStops,
    radius,
    blurRadius: resolvedBlur,
    minDensity,
    maxDensity: Number(maxDensity.toFixed(6)),
    referenceScale,
    ...(legendOptions && Object.keys(legendOptions).length > 0 ? { legendOptions } : {}),
    opacity,
  }
}
