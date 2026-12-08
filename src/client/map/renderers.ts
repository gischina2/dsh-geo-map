import type { ArcgisModule } from '../arcgis'
import type { GeoRendererSpec } from '@shared/types'

/* eslint-disable @typescript-eslint/no-explicit-any */

function symbolFor(arcgis: ArcgisModule, geometryType: string, color = '#2dd4bf', outline = '#0f172a'): any {
  if (geometryType === 'polyline') {
    return new arcgis.SimpleLineSymbol({ color, width: 2 })
  }
  if (geometryType === 'polygon') {
    return new arcgis.SimpleFillSymbol({
      color: [45, 212, 191, 0.25],
      outline: new arcgis.SimpleLineSymbol({ color, width: 1.5 }),
    })
  }
  return new arcgis.SimpleMarkerSymbol({
    style: 'circle',
    color,
    size: 6,
    outline: new arcgis.SimpleLineSymbol({ color: outline, width: 1 }),
  })
}

/**
 * Renderer inference. We wait for the layer to load so geometryType is known;
 * otherwise a point symbol silently fails to draw polygons.
 */
export async function applyRenderer(arcgis: ArcgisModule, layer: any, spec?: GeoRendererSpec): Promise<void> {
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
    layer.renderer = new arcgis.SimpleRenderer({
      symbol: symbolFor(arcgis, geometryType, spec.color ?? '#2dd4bf', spec.outlineColor ?? '#0f172a'),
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
