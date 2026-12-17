import type { ArcgisModule } from '../arcgis'
import type { GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import { loadCimSymbol, type SymbolGeometry } from './symbols'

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

function symbolFor(
  arcgis: ArcgisModule,
  geometryType: string,
  color = '#2dd4bf',
  outline = '#0f172a',
  symbol?: GeoSymbolSpec,
): any {
  if (geometryType === 'polyline') {
    return new arcgis.SimpleLineSymbol({
      color,
      width: symbol?.width ?? 2,
      style: lineStyleOf(symbol?.line),
    })
  }
  if (geometryType === 'polygon') {
    return new arcgis.SimpleFillSymbol({
      style: fillStyleOf(symbol?.fill),
      color: [45, 212, 191, 0.25],
      outline: new arcgis.SimpleLineSymbol({ color, width: 1.5 }),
    })
  }
  return new arcgis.SimpleMarkerSymbol({
    style: markerStyleOf(symbol?.marker),
    color,
    size: symbol?.size ?? 6,
    outline: new arcgis.SimpleLineSymbol({ color: outline, width: 1 }),
  })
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
      const cim = await loadCimSymbol(arcgis, assetsBase, cimRef, geometry, spec.symbol?.cimColors)
      if (cim) {
        layer.renderer = new arcgis.SimpleRenderer({
          symbol: cim,
          ...(spec.opacity === undefined ? {} : { opacity: spec.opacity }),
        })
        return
      }
      // CIM failed to load or belongs to another geometry — fall through to the built-in symbol below.
    }
    layer.renderer = new arcgis.SimpleRenderer({
      symbol: symbolFor(
        arcgis,
        geometryType,
        spec.color ?? '#2dd4bf',
        spec.outlineColor ?? '#0f172a',
        spec.symbol,
      ),
      ...(spec.opacity === undefined ? {} : { opacity: spec.opacity }),
    })
    return
  }

  if (spec.type === 'unique-value') {
    if (!spec.values || spec.values.length === 0) {
      layer.renderer = new arcgis.SimpleRenderer({ symbol: symbolFor(arcgis, geometryType) })
      return
    }
    layer.renderer = new arcgis.UniqueValueRenderer({
      field: spec.field,
      uniqueValueInfos: spec.values.map(v => ({
        value: v.value,
        label: v.label ?? String(v.value),
        symbol: symbolFor(arcgis, geometryType, v.color),
      })),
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
    layer.renderer = new arcgis.ClassBreaksRenderer({
      field: spec.field,
      classBreakInfos: infos.map(info => ({
        min: info.min,
        max: info.max,
        label: info.label,
        symbol: symbolFor(arcgis, geometryType, info.color),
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
