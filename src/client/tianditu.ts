import type { ArcgisModule } from './arcgis'
import type { TiandituConfig } from '@shared/protocol'

/**
 * Tianditu is an OGC WMTS service. We deliberately build WebTileLayer KVP URLs
 * instead of WMTSLayer so no GetCapabilities request is required, and the key
 * stays in the standard `tk` query parameter.
 *
 * Layers:
 *   vec_w + cva_w  vector + annotation
 *   img_w + cia_w  imagery + annotation
 *   ter_w + cta_w  terrain + annotation
 */
const LAYER_MAP = {
  vec: { base: 'vec', annotation: 'cva' },
  img: { base: 'img', annotation: 'cia' },
  ter: { base: 'ter', annotation: 'cta' },
} as const

function wmtsTemplate(protocol: string, layer: string, key: string): string {
  const params = new URLSearchParams({
    SERVICE: 'WMTS',
    REQUEST: 'GetTile',
    VERSION: '1.0.0',
    LAYER: layer,
    STYLE: 'default',
    TILEMATRIXSET: 'w',
    FORMAT: 'tiles',
    TILEMATRIX: '{level}',
    TILEROW: '{row}',
    TILECOL: '{col}',
    tk: key,
  })
  // URLSearchParams encodes {level} braces; restore the ArcGIS placeholders.
  const query = params.toString().replace(/%7B/g, '{').replace(/%7D/g, '}')
  // config.subdomains already contains t0..t7, so do not prepend another "t".
  return `${protocol}://{subDomain}.tianditu.gov.cn/${layer}_w/wmts?${query}`
}

export interface TiandituLayers {
  base: unknown | null
  annotation: unknown | null
}

export interface TiandituLayerOptions {
  /** e.g. `/dsh-geo/tianditu`; when set, the host injects the key. */
  tileBase?: string
  /** Overrides config.defaultLayer for runtime basemap switching. */
  layer?: 'vec' | 'img' | 'ter'
}

export function createTiandituLayers(
  arcgis: ArcgisModule,
  config: TiandituConfig,
  options: TiandituLayerOptions = {},
): TiandituLayers {
  const hasKey = (config.key ?? '').trim() !== '' || config.hasKey === true
  if (!config.enabled || !hasKey) return { base: null, annotation: null }

  const preset = LAYER_MAP[options.layer ?? config.defaultLayer] ?? LAYER_MAP.vec
  const subDomains = config.subdomains.length > 0 ? config.subdomains : ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7']
  const proxyBase = (options.tileBase ?? '').replace(/\/+$/, '')

  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const template = (layer: string): string => {
    if (config.proxy && proxyBase !== '') {
      // ArcGIS' tile loader requires an absolute URL template; a root-relative
      // template is silently ignored and no tiles are ever requested.
      return `${origin}${proxyBase}/${layer}/{level}/{col}/{row}.png`
    }
    if (!config.key) throw new Error('非代理模式下缺少天地图 key')
    return wmtsTemplate(config.protocol, layer, config.key)
  }

  const base = new arcgis.WebTileLayer({
    id: `tianditu-${preset.base}`,
    title: `天地图 ${preset.base}`,
    urlTemplate: template(preset.base),
    subDomains,
    copyright: '© 天地图',
  })

  const annotation = config.withAnnotation
    ? new arcgis.WebTileLayer({
        id: `tianditu-${preset.annotation}`,
        title: '天地图注记',
        urlTemplate: template(preset.annotation),
        subDomains,
        copyright: '© 天地图',
      })
    : null

  return { base, annotation }
}
