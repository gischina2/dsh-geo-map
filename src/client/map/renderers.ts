import type { ArcgisModule } from '../arcgis'
import type { GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import { loadCimSymbol, type SymbolGeometry } from './symbols'
import { simpleCimOverridesOf } from './cimSymbolSelection'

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

/** ArcGIS layer geometryType -> symbol geometry bucket (point / line / polygon). */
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

/** 把 #rrggbb / #rgb 转为带透明度的 RGBA 数组；非 hex 颜色原样交给 ArcGIS 解析。 */
function colorWithAlpha(color: string, alpha: number): string | number[] {
  if (typeof color !== 'string') return color
  const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return color
  let hex = m[1]!
  if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('')
  const n = Number.parseInt(hex, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha]
}

/** 把 #hex 颜色按 opacity（0..1）转为带 0..1 归一化 alpha 的 RGBA 数组（ArcGIS 4.32 Color 数组入参量纲）；opacity >= 1 时原样返回。 */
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
      style: lineStyleOf(symbol?.line),
    })
  }
  if (geometryType === 'polygon') {
    return new arcgis.SimpleFillSymbol({
      style: fillStyleOf(symbol?.fill),
      color: colorWithAlpha(color, 0.85 * Math.max(0, Math.min(1, opacity))),
      outline: new arcgis.SimpleLineSymbol({
        color: colorWithOpacity(symbol?.outlineColor ?? outline ?? '#ffffff', opacity),
        width: symbol?.outlineWidth ?? 1,
      }),
    })
  }
  return new arcgis.SimpleMarkerSymbol({
    style: markerStyleOf(symbol?.marker),
    color: colorWithOpacity(color, opacity),
    size: sizeOverride ?? symbol?.size ?? 6,
    outline: new arcgis.SimpleLineSymbol({
      color: colorWithOpacity(symbol?.outlineColor ?? outline ?? '#0f172a', opacity),
      width: symbol?.outlineWidth ?? 1,
    }),
  })
}

/**
 * 分类/分级渲染的单个符号：基础符号配置（CIM 引用 / 内置形状 / 大小等）沿用图层设置，
 * 颜色由该类/级的颜色决定（CIM 符号按类颜色重着色并保留中性留白）。
 */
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
    const cim = await loadCimSymbol(arcgis, assetsBase, cimRef, geometry, {
      ...(typeof symbol?.size === 'number' ? { markerSize: symbol.size } : {}),
      ...(typeof symbol?.outlineColor === 'string' ? { stroke: symbol.outlineColor } : {}),
      ...(typeof symbol?.outlineWidth === 'number' ? { strokeWidth: symbol.outlineWidth } : {}),
      ...(symbol?.cimColors ?? {}),
      ...(typeof widthOverride === 'number' ? { strokeWidth: widthOverride } : {}),
      ...(typeof sizeOverride === 'number' ? { markerSize: sizeOverride } : {}),
      ...(typeof opacity === 'number' && opacity < 1 ? { alphaScale: opacity } : {}),
      flatColor: color,
    })
    if (cim) return cim
    // CIM 加载失败或几何不匹配时回退内置符号。
  }
  const sym: GeoSymbolSpec = {
    ...(symbol ?? {}),
    ...(typeof widthOverride === 'number' ? { width: widthOverride, outlineWidth: geometry === 'polygon' ? widthOverride : symbol?.outlineWidth } : {}),
    ...(typeof sizeOverride === 'number' ? { size: sizeOverride } : {}),
  }
  return symbolFor(arcgis, geometryType, color, undefined, sym, sizeOverride, opacity)
}

/**
 * Renderer inference. We wait for the layer to load so geometryType is known;
 * otherwise a point symbol silently fails to draw polygons.
 */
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
    // A self-authored CIM symbol takes precedence over built-in shapes.
    // GeoScene Online scopes symbols by geometry: a CIM symbol is only applied
    // when its CIM type matches the layer geometry; mismatches fall through.
    const cimRef = spec.symbol?.cimRef
    const geometry = symbolGeometryOf(geometryType)
    if (cimRef && assetsBase && geometry) {
      // 单一 CIM 符号只应用 cimColors 细调覆盖与透明度 alphaScale，保留符号原生配色/尺寸/笔划；
      // 内置符号的 size/outlineColor/outlineWidth 与 spec.color 不作用于 CIM，
      // 避免把多色/白描边图标平铺成单色圆点（与面板缩略图预览保持一致）。
      // 注：SimpleRenderer.opacity 在 ArcGIS 4.x 不参与渲染，透明度直接写入符号颜色 alpha。
      const cim = await loadCimSymbol(arcgis, assetsBase, cimRef, geometry, simpleCimOverridesOf(spec.symbol, spec.opacity))
      if (cim) {
        layer.renderer = new arcgis.SimpleRenderer({ symbol: cim })
        return
      }
      // CIM failed to load or belongs to another geometry — fall through to the built-in symbol below.
    }
    layer.renderer = new arcgis.SimpleRenderer({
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
    return
  }

  if (spec.type === 'unique-value') {
    const opacity = spec.opacity ?? 1
    if (!spec.values || spec.values.length === 0) {
      layer.renderer = new arcgis.SimpleRenderer({ symbol: symbolFor(arcgis, geometryType, undefined, undefined, undefined, undefined, opacity) })
      return
    }
    const baseSymbol = spec.symbol
    // 统一颜色开关：开启后全部分类共用一个颜色，不再按字段取值着色。
    const colorOf = (value: string) => spec.unifiedColor ?? value
    const [symbols, defaultSymbol] = await Promise.all([
      Promise.all(
        spec.values.map(v => classSymbolFor(arcgis, geometryType, colorOf(v.color), baseSymbol, assetsBase, undefined, undefined, opacity)),
      ),
      classSymbolFor(arcgis, geometryType, colorOf('#94a3b8'), baseSymbol, assetsBase, undefined, undefined, opacity),
    ])
    layer.renderer = new arcgis.UniqueValueRenderer({
      field: spec.field,
      uniqueValueInfos: spec.values.map((v, index) => ({
        value: v.value,
        label: v.label ?? String(v.value),
        symbol: symbols[index],
      })),
      // 未在列表中的取值用中性灰兜底，避免要素直接不可见。
      defaultSymbol,
    })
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
    const symbols = await Promise.all(
      infos.map(info =>
        classSymbolFor(
          arcgis,
          geometryType,
          colorOf(info.color),
          spec.symbol,
          assetsBase,
          'width' in info ? info.width : undefined,
          'size' in info ? info.size : undefined,
          opacity,
        ),
      ),
    )
    layer.renderer = new arcgis.ClassBreaksRenderer({
      field: spec.field,
      // ArcGIS SDK ClassBreakInfoProperties 字段名为 minValue / maxValue（不是 min / max），
      // 传错字段名会让 ArcGIS 把所有 classMaxValue 解析为 0，导致分级要素不绘制。
      // 注意：ClassBreaksRenderer.minValue 为派生只读属性，构造参数不可传入，
      // 最小值由 classBreakInfos 各项的 minValue 自动归一化得出。
      classBreakInfos: infos.map((info, index) => ({
        minValue: info.min,
        maxValue: info.max,
        label: info.label,
        symbol: symbols[index],
      })),
    })
    return
  }

  if (spec.type === 'heatmap' && geometryType === 'point') {
    layer.renderer = {
      type: 'heatmap',
      field: spec.field,
      colorStops: spec.colorStops ?? [
        { ratio: 0, color: 'rgba(0, 0, 0, 0)' },
        { ratio: 0.5, color: 'rgba(45, 212, 191, 0.6)' },
        { ratio: 1, color: 'rgba(251, 191, 36, 0.9)' },
      ],
    }
    return
  }

  layer.renderer = new arcgis.SimpleRenderer({ symbol: symbolFor(arcgis, geometryType) })
}
