import type { ArcgisModule } from '../arcgis'
import type { GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import { buildVisualVariableSpecs } from './templateCatalog'
import { loadCimSymbol, type SymbolGeometry } from './symbols'
import { simpleCimOverridesOf } from './cimSymbolSelection'
import { defaultHeatmapColorStops, heatmapStopColor } from './heatmapSpec'
import { isUniqueValueHidden } from './legendModel'

/* eslint-disable @typescript-eslint/no-explicit-any */

/* 把面板的符号枚举映射到 ArcGIS 符号样式名称（取值需与 SDK 枚举一致） */
function lineStyleOf(value?: GeoSymbolSpec['line']): string {
  switch (value) {
    case 'dash':
      return 'dash'
    case 'dot':
      return 'dot'
    case 'dash-dot':
      return 'dash-dot'
    case 'long-dash':
      return 'long-dash'
    case 'long-dash-dot':
      return 'long-dash-dot'
    case 'short-dash':
      return 'short-dash'
    case 'short-dot':
      return 'short-dot'
    default:
      return 'solid'
  }
}

function fillStyleOf(value?: GeoSymbolSpec['fill']): string {
  switch (value) {
    case 'diagonal':
      return 'forward-diagonal'
    case 'cross':
      return 'cross'
    case 'horizontal':
      return 'horizontal'
    default:
      return 'solid'
  }
}

function markerStyleOf(value?: GeoSymbolSpec['marker']): string {
  switch (value) {
    case 'square':
    case 'triangle':
    case 'diamond':
    case 'cross':
      return value
    default:
      return 'circle'
  }
}

function symbolGeometryOf(geometryType: string): SymbolGeometry | undefined {
  switch (geometryType) {
    case 'point':
    case 'multipoint':
      return 'point'
    case 'polyline':
      return 'line'
    case 'polygon':
    case 'multipolygon':
      return 'polygon'
    default:
      return undefined
  }
}

function colorWithAlpha(color: string, alpha: number): string | number[] {
  if (typeof color !== 'string') return color
  const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return color
  let hex = m[1]!
  if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('')
  const n = Number.parseInt(hex, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha]
}

function colorWithOpacity(color: string, opacity: number): string | number[] {
  if (typeof opacity !== 'number' || opacity >= 1) return color
  if (typeof color !== 'string') return color
  const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return color
  let hex = m[1]!
  if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('')
  const n = Number.parseInt(hex, 16)
  const alpha = Math.max(0, Math.min(1, opacity))
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha]
}

const OUTLINE_STYLES = new Set(['solid', 'dash', 'dot', 'dash-dot', 'long-dash', 'long-dash-dot', 'short-dash', 'short-dot'])
function outlineStyleOf(value?: string): string {
  return value && OUTLINE_STYLES.has(value) ? value : 'solid'
}

function clampAngle(value?: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Number((((value % 360) + 360) % 360).toFixed(2))
}

/**
 * 在 simple / unique-value / class-breaks 渲染器创建后统一写入大小视觉变量 visualVariables。
 * field 与 valueExpression 严格二选一；面图层跳过 size 缩放，避免面积变化误导读图。
 */
export function applyVisualVariables(
  renderer: any,
  spec: Extract<GeoRendererSpec, { type: 'simple' | 'unique-value' | 'class-breaks' }>,
  geometryType?: string,
): void {
  if (!renderer || !spec) return
  try {
    const isPolygon = geometryType === 'polygon' || (!geometryType && renderer?.symbol?.type === 'simple-fill')
    const rawVv = isPolygon && spec.visualVariables?.size
      ? { ...spec.visualVariables, size: undefined }
      : spec.visualVariables
    const vv = buildVisualVariableSpecs(rawVv)
    // 双变量模板：spec.secondaryField + sizeRange 未显式写 visualVariables.size 时也合并 SizeVariable（面图层不缩放面形）。
    const sec = 'secondaryField' in spec && spec.secondaryField ? spec.secondaryField.trim() : ''
    if (sec && !isPolygon && !vv.some(v => v.type === 'size')) {
      const sizeRange = 'sizeRange' in spec ? spec.sizeRange : undefined
      const minSize = sizeRange?.[0] ?? 4
      const maxSize = Math.max(minSize, sizeRange?.[1] ?? 20)
      const sizeEntry: Record<string, unknown> = { type: 'size', field: sec, minSize, maxSize }
      const lo = 'sizeMinValue' in spec ? spec.sizeMinValue : undefined
      const hi = 'sizeMaxValue' in spec ? spec.sizeMaxValue : undefined
      if (typeof lo === 'number' && typeof hi === 'number' && hi > lo) {
        sizeEntry.minDataValue = lo
        sizeEntry.maxDataValue = hi
      }
      vv.push(sizeEntry)
    }
    const existing = Array.isArray(renderer.visualVariables) ? renderer.visualVariables : []
    if (vv.length > 0) renderer.visualVariables = vv
    else if (existing.length > 0) renderer.visualVariables = []
  } catch {
    // 部分符号/渲染器组合不支持视觉变量时静默跳过，不破坏主渲染器。
  }
}

function symbolFor(
  arcgis: ArcgisModule,
  geometryType: string,
  color = '#2dd4bf',
  outline?: string,
  symbol?: GeoSymbolSpec,
  sizeOverride?: number,
  opacity = 1,
): any {
  if (geometryType === 'polyline') {
    return new arcgis.SimpleLineSymbol({
      color: colorWithOpacity(color, opacity),
      width: symbol?.width ?? 2,
      style: symbol?.outlineStyle ? outlineStyleOf(symbol.outlineStyle) : lineStyleOf(symbol?.line),
    })
  }
  if (geometryType === 'polygon') {
    return new arcgis.SimpleFillSymbol({
      style: fillStyleOf(symbol?.fill),
      color: colorWithAlpha(color, 0.85 * Math.max(0, Math.min(1, opacity))),
      outline: new arcgis.SimpleLineSymbol({
        color: colorWithOpacity(symbol?.outlineColor ?? outline ?? '#ffffff', opacity),
        width: symbol?.outlineWidth ?? 1,
        style: outlineStyleOf(symbol?.outlineStyle),
      }),
    })
  }
  const size = sizeOverride ?? symbol?.size ?? 6
  if (symbol?.url && typeof arcgis.PictureMarkerSymbol === 'function') {
    return new arcgis.PictureMarkerSymbol({
      url: symbol.url,
      width: size,
      height: size,
    })
  }
  const angle = clampAngle(symbol?.angle)
  return new arcgis.SimpleMarkerSymbol({
    style: markerStyleOf(symbol?.marker),
    color: colorWithOpacity(color, opacity),
    size,
    ...(angle !== undefined ? { angle } : {}),
    outline: new arcgis.SimpleLineSymbol({
      color: colorWithOpacity(symbol?.outlineColor ?? outline ?? '#0f172a', opacity),
      width: symbol?.outlineWidth ?? 1,
      style: outlineStyleOf(symbol?.outlineStyle),
    }),
  })
}

async function classSymbolFor(
  arcgis: ArcgisModule,
  geometryType: string,
  color: string,
  symbol?: GeoSymbolSpec,
  assetsBase?: string,
  widthOverride?: number,
  sizeOverride?: number,
  opacity = 1,
): Promise<any> {
  const geometry = symbolGeometryOf(geometryType)
  const cimRef = symbol?.cimRef
  if (cimRef && assetsBase && geometry) {
    // 分类/分级色（flatColor）决定各分类主色：剔除 cimColors 里的全局 color/fill（及线/点 stroke）以免把所有分类刷回同一颜色；
    // 保留 markerSize/strokeWidth/markerRotation 等几何覆盖；面符号可保留用户轮廓 stroke 色。
    const cimColors = { ...(symbol?.cimColors ?? {}) } as Record<string, unknown>
    delete cimColors.color
    delete cimColors.fill
    if (geometry !== 'polygon') delete cimColors.stroke
    const cim = await loadCimSymbol(arcgis, assetsBase, cimRef, geometry, {
      ...(typeof sizeOverride === 'number' ? { markerSize: sizeOverride } : {}),
      ...(typeof widthOverride === 'number' ? { strokeWidth: widthOverride } : {}),
      ...(cimColors as object),
      ...(typeof opacity === 'number' && opacity < 1 ? { alphaScale: opacity } : {}),
      flatColor: color,
    } as any)
    if (cim) return cim
  }
  const sym: GeoSymbolSpec = {
    ...(symbol ?? {}),
    ...(typeof widthOverride === 'number' ? { width: widthOverride, outlineWidth: geometry === 'polygon' ? widthOverride : symbol?.outlineWidth } : {}),
    ...(typeof sizeOverride === 'number' ? { size: sizeOverride } : {}),
  }
  return symbolFor(arcgis, geometryType, color, undefined, sym, sizeOverride, opacity)
}

function clampAlpha(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback
}

/** 兜底符号：showDefault === false 时全透明（填充与轮廓 alpha=0）；否则按 defaultColor / defaultOpacity 构建。 */
async function defaultSymbolFor(
  arcgis: ArcgisModule,
  geometryType: string,
  spec: Extract<GeoRendererSpec, { type: 'unique-value' | 'class-breaks' }>,
  opacity: number,
  assetsBase?: string,
): Promise<any> {
  if (spec.showDefault === false) {
    // 传纯 hex 保证 colorWithOpacity / colorWithAlpha 转成 RGBA alpha=0，轮廓同样透明。
    return classSymbolFor(arcgis, geometryType, '#000000', spec.symbol, assetsBase, undefined, undefined, 0)
  }
  return classSymbolFor(
    arcgis,
    geometryType,
    spec.defaultColor ?? '#94a3b8',
    spec.symbol,
    assetsBase,
    undefined,
    undefined,
    clampAlpha(spec.defaultOpacity, opacity),
  )
}

export async function applyRenderer(
  arcgis: ArcgisModule,
  layer: any,
  spec?: GeoRendererSpec,
  assetsBase?: string,
): Promise<void> {
  try {
    await layer.load?.()
  } catch {
    // A service may still render even if metadata cannot be loaded.
  }

  const geometryType: string = layer.geometryType ?? 'point'

  if (!spec) {
    layer.renderer = new arcgis.SimpleRenderer({ symbol: symbolFor(arcgis, geometryType) })
    return
  }

  if (spec.type === 'simple') {
    const cimRef = spec.symbol?.cimRef
    const geometry = symbolGeometryOf(geometryType)
    if (cimRef && assetsBase && geometry) {
      const cim = await loadCimSymbol(arcgis, assetsBase, cimRef, geometry, simpleCimOverridesOf(spec.symbol, spec.opacity))
      if (cim) {
        const r = new arcgis.SimpleRenderer({ symbol: cim })
        applyVisualVariables(r, spec, geometryType)
        layer.renderer = r
        return
      }
    }
    const r = new arcgis.SimpleRenderer({
      symbol: symbolFor(
        arcgis,
        geometryType,
        spec.color ?? '#2dd4bf',
        spec.outlineColor,
        spec.symbol,
        undefined,
        spec.opacity ?? 1,
      ),
    })
    applyVisualVariables(r, spec, geometryType)
    layer.renderer = r
    return
  }

  if (spec.type === 'unique-value') {
    const opacity = spec.opacity ?? 1
    if (!spec.values) {
      const fallbackRenderer = new arcgis.SimpleRenderer({ symbol: symbolFor(arcgis, geometryType, undefined, undefined, undefined, undefined, opacity) })
      applyVisualVariables(fallbackRenderer, spec, geometryType)
      layer.renderer = fallbackRenderer
      return
    }
    const baseSymbol = spec.symbol
    const colorOf = (value: string) => spec.unifiedColor ?? value
    const visibleValues = spec.values.filter(v => !isUniqueValueHidden(spec.hiddenValues, v.value))
    const [symbols, defaultSymbol] = await Promise.all([
      Promise.all(
        // 每个类别优先使用自己的符号覆盖（仅影响该类别）；未设置时沿用渲染器共用基础符号。
        visibleValues.map(v =>
          classSymbolFor(arcgis, geometryType, colorOf(v.color), v.symbol ?? baseSymbol, assetsBase, undefined, undefined, opacity),
        ),
      ),
      defaultSymbolFor(arcgis, geometryType, spec, opacity, assetsBase),
    ])
    const renderer = new arcgis.UniqueValueRenderer({
      ...(spec.valueExpression ? { valueExpression: spec.valueExpression } : { field: spec.field ?? '' }),
      uniqueValueInfos: visibleValues.map((v, index) => ({
        value: v.value,
        label: v.label ?? String(v.value),
        symbol: symbols[index],
      })),
      defaultSymbol,
      defaultLabel: spec.defaultLabel ?? '其他',
    })
    applyVisualVariables(renderer, spec, geometryType)
    layer.renderer = renderer
    return
  }

  if (spec.type === 'class-breaks') {
    const infos =
      spec.classBreakInfos ??
      (spec.colors ?? []).map((color, index, all) => ({
        min: index,
        max: index + 1,
        color,
        label: `${index} - ${index + 1}${index === all.length - 1 ? '+' : ''}`,
      }))
    const colorOf = (value: string) => spec.unifiedColor ?? value
    const opacity = spec.opacity ?? 1
    const [symbols, defaultSymbol] = await Promise.all([
      Promise.all(
        infos.map(info => {
          // 单个分级可带专属符号覆盖（仅影响本分级）；未设置时沿用共用基础符号。
          const classSymbol = ('symbol' in info ? info.symbol : undefined) ?? spec.symbol
          return classSymbolFor(
            arcgis,
            geometryType,
            colorOf(info.color),
            classSymbol,
            assetsBase,
            'width' in info ? info.width : undefined,
            'size' in info ? info.size : undefined,
            opacity,
          )
        }),
      ),
      defaultSymbolFor(arcgis, geometryType, spec, opacity, assetsBase),
    ])
    const renderer = new arcgis.ClassBreaksRenderer({
      ...(spec.valueExpression ? { valueExpression: spec.valueExpression } : { field: spec.field ?? '' }),
      ...(spec.field && !spec.valueExpression && spec.normalizationField ? { normalizationField: spec.normalizationField } : {}),
      classBreakInfos: infos.map((info, index) => ({
        minValue: info.min,
        maxValue: info.max,
        label: info.label,
        symbol: symbols[index],
      })),
      defaultSymbol,
      defaultLabel: spec.defaultLabel ?? '其他',
    })
    applyVisualVariables(renderer, spec, geometryType)
    layer.renderer = renderer
    return
  }

  if (spec.type === 'dot-density') {
    if (typeof arcgis.DotDensityRenderer !== 'function') {
      layer.renderer = new arcgis.SimpleRenderer({ symbol: symbolFor(arcgis, geometryType) })
      return
    }
    const attributes = spec.fields?.length
      ? spec.fields.slice(0, 8).map(item => ({ field: item.field, color: item.color }))
      : [{ field: spec.field ?? '', color: spec.color ?? '#2563eb' }]
    const renderer = new arcgis.DotDensityRenderer({
      attributes,
      dotValue: typeof spec.dotValue === 'number' && spec.dotValue > 0 ? spec.dotValue : 1,
      dotSize: typeof spec.dotSize === 'number' ? Math.max(1, Math.min(10, spec.dotSize)) : 2,
      ...(typeof spec.referenceScale === 'number' && spec.referenceScale >= 0 ? { referenceScale: spec.referenceScale } : {}),
      ...(spec.backgroundColor ? { backgroundColor: spec.backgroundColor } : {}),
      ...(spec.legendOptions ? { legendOptions: spec.legendOptions } : {}),
      ...(geometryType === 'polygon' ? { outline: { color: [148, 163, 184, 0.4], width: 0.5 } } : {}),
    })
    layer.renderer = renderer
    return
  }

  if (spec.type === 'heatmap' && geometryType === 'point') {
    const opacity = typeof spec.opacity === 'number' && Number.isFinite(spec.opacity)
      ? Math.max(0, Math.min(1, spec.opacity))
      : 1
    const sourceStops = spec.colorStops?.length ? spec.colorStops : defaultHeatmapColorStops(spec.rampId, opacity)
    const colorStops = sourceStops.map(stop => ({
      ratio: stop.ratio,
      color: stop.color.trim().startsWith('#') ? heatmapStopColor(stop.color, stop.ratio, opacity) : stop.color,
    }))
    const legendOptions = {
      ...(spec.legendOptions?.title ? { title: spec.legendOptions.title } : {}),
      ...(spec.legendOptions?.minLabel ? { minLabel: spec.legendOptions.minLabel } : {}),
      ...(spec.legendOptions?.maxLabel ? { maxLabel: spec.legendOptions.maxLabel } : {}),
    }
    const renderer = new arcgis.HeatmapRenderer({
      ...(spec.field ? { field: spec.field } : {}),
      colorStops,
      radius: spec.radius ?? 18,
      minDensity: spec.minDensity ?? 0,
      maxDensity: spec.maxDensity ?? 0.04,
      referenceScale: spec.referenceScale ?? 0,
      ...(Object.keys(legendOptions).length > 0 ? { legendOptions } : {}),
    })
    if (typeof spec.blurRadius === 'number' && Number.isFinite(spec.blurRadius)) {
      const currentBlur = typeof renderer.blurRadius === 'number' ? renderer.blurRadius : undefined
      if (currentBlur === undefined || Math.abs(currentBlur - spec.blurRadius) > 0.01) {
        try {
          renderer.blurRadius = spec.blurRadius
        } catch {
          // 个别视图不支持 blurRadius setter 时保留 radius 对应的模糊度。
        }
      }
    }
    if (typeof spec.radius === 'number' && Number.isFinite(spec.radius) && renderer.radius !== spec.radius) {
      try {
        renderer.radius = spec.radius
      } catch {
        // 只读异常时保留当前有效半径。
      }
    }
    layer.renderer = renderer
    return
  }

  layer.renderer = new arcgis.SimpleRenderer({ symbol: symbolFor(arcgis, geometryType) })
}
