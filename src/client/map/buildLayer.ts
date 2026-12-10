import type { ArcgisModule } from '../arcgis'
import type { GeoLayerDescriptor, GeoRef } from '@shared/types'
import { geoError, toGeoError } from '@shared/errors'
import type { HostBridge } from '../hostBridge'
import { applyRenderer } from './renderers'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface BuildLayerOptions {
  arcgis: ArcgisModule
  bridge: HostBridge
  signal?: AbortSignal
}

export function refUrl(ref: GeoRef): string {
  switch (ref.kind) {
    case 'url':
      return ref.url
    case 'hostAsset':
      return ref.url
    case 'dataUri':
      return ref.dataUri
    case 'workspacePath':
    case 'attachment':
      throw geoError('HOST_UNAVAILABLE', '该数据引用需要 Host 预处理', '请先调用 prepare')
  }
}

function appendQuery(url: string, params: Record<string, string>): string {
  const base = typeof window === 'undefined' ? 'http://localhost/' : window.location.href
  const parsed = new URL(url, base)
  for (const [key, value] of Object.entries(params)) parsed.searchParams.set(key, value)
  return parsed.toString()
}

async function fetchArcgisJson(url: string, signal?: AbortSignal, timeoutMs = 4000): Promise<any | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    const response = await fetch(appendQuery(url, { f: 'json' }), {
      signal: controller.signal,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function tmsLayer(arcgis: ArcgisModule, props: Record<string, unknown>): any {
  const Base: any = arcgis.WebTileLayer
  class TmsWebTileLayer extends Base {
    constructor(args: Record<string, unknown>) {
      super(args)
    }

    getTileUrl(level: number, row: number, col: number): string {
      // TMS origin is bottom-left; ArcGIS rows are top-left.
      const flipped = 2 ** level - 1 - row
      return Base.prototype.getTileUrl.call(this, level, flipped, col)
    }
  }
  return new TmsWebTileLayer(props)
}

interface SimpleField {
  name: string
  alias: string
  type: 'string' | 'double' | 'boolean'
}

/**
 * GeoJSONLayer only exposes properties in popups/hitTest when its fields are
 * declared up front, so sample the source to build a field list.
 */
async function inferGeoJsonFields(url: string): Promise<SimpleField[] | undefined> {
  try {
    const response = await fetch(url, { credentials: 'same-origin' })
    if (!response.ok) return undefined
    const data = await response.json()
    const features: any[] = Array.isArray(data?.features) ? data.features.slice(0, 50) : []
    const order: string[] = []
    const states = new Map<string, { numeric: boolean; boolean: boolean }>()
    for (const feature of features) {
      for (const [key, value] of Object.entries(feature?.properties ?? {})) {
        if (value === null || value === undefined) continue
        if (!states.has(key)) order.push(key)
        const state = states.get(key) ?? { numeric: true, boolean: true }
        if (typeof value === 'number' && Number.isFinite(value)) state.boolean = false
        else if (typeof value === 'boolean') state.numeric = false
        else {
          state.numeric = false
          state.boolean = false
        }
        states.set(key, state)
      }
    }
    return order.slice(0, 50).map(name => {
      const state = states.get(name)!
      return { name, alias: name, type: state.numeric ? 'double' : state.boolean ? 'boolean' : 'string' }
    })
  } catch {
    return undefined
  }
}

/** Enable click popups showing all fields for vector layers. */
function applyPopup(descriptor: GeoLayerDescriptor, layer: any, fields?: SimpleField[]): void {
  if (descriptor.popupEnabled === false) return
  layer.popupEnabled = true
  layer.popupTemplate = {
    title: descriptor.title ?? '属性',
    content: [
      {
        type: 'fields',
        ...(fields?.length ? { fieldInfos: fields.map(field => ({ fieldName: field.name, label: field.alias })) } : {}),
      },
    ],
  }
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = []
  let value = ''
  let quoted = false
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          value += '"'
          index++
        } else {
          quoted = false
        }
      } else {
        value += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === delimiter) {
      cells.push(value.trim())
      value = ''
    } else {
      value += char
    }
  }
  cells.push(value.trim())
  return cells
}

function pickDelimiter(line: string, declared?: string): string {
  if (declared && declared.length === 1) return declared
  let best = ','
  let bestCount = line.split(best).length
  for (const candidate of [';', '\t', '|']) {
    const count = line.split(candidate).length
    if (count > bestCount) {
      best = candidate
      bestCount = count
    }
  }
  return best
}

/** CSVLayer needs explicit fieldInfos before loading, so read the header and sample values. */
async function inferCsvFields(url: string, declared?: string): Promise<SimpleField[] | undefined> {
  try {
    const response = await fetch(url, { credentials: 'same-origin' })
    if (!response.ok) return undefined
    const text = (await response.text()).replace(/^\uFEFF/, '')
    const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0).slice(0, 51)
    if (lines.length === 0) return undefined
    const delimiter = pickDelimiter(lines[0]!, declared)
    const header = parseCsvLine(lines[0]!, delimiter)
    if (header.length === 0) return undefined
    const states = header.map(() => ({ numeric: true, boolean: true }))
    for (const line of lines.slice(1)) {
      const cells = parseCsvLine(line, delimiter)
      for (let index = 0; index < header.length; index++) {
        const cell = cells[index]
        if (cell === undefined || cell === '') continue
        const state = states[index]!
        if (typeof cell === 'string' && cell.trim() !== '' && Number.isFinite(Number(cell))) state.boolean = false
        else if (/^(true|false)$/i.test(cell)) state.numeric = false
        else {
          state.numeric = false
          state.boolean = false
        }
      }
    }
    return header.slice(0, 60).map((name, index) => {
      const state = states[index]!
      return { name, alias: name, type: state.numeric ? 'double' : state.boolean ? 'boolean' : 'string' }
    })
  } catch {
    return undefined
  }
}

async function buildVector(arcgis: ArcgisModule, descriptor: GeoLayerDescriptor, url: string, kind: 'geojson' | 'csv' | 'feature'): Promise<any> {
  const title = descriptor.title
  const opacity = descriptor.opacity
  const visible = descriptor.visible

  if (kind === 'geojson') {
    const fields = await inferGeoJsonFields(url)
    const layer = new arcgis.GeoJSONLayer({
      url,
      title,
      opacity,
      visible,
      ...(fields?.length ? { fields } : {}),
      popupEnabled: descriptor.popupEnabled ?? true,
    })
    applyPopup(descriptor, layer, fields)
    await applyRenderer(arcgis, layer, descriptor.renderer)
    return layer
  }

  if (kind === 'feature') {
    const layer = new arcgis.FeatureLayer({
      url,
      title,
      opacity,
      visible,
      popupEnabled: descriptor.popupEnabled ?? true,
    })
    applyPopup(descriptor, layer)
    // FeatureLayer 的字段要等元数据加载后才可用；先声明 fieldInfos，点击时才能看到属性。
    void layer
      .when()
      .then(() => {
        if (descriptor.popupEnabled === false) return
        const fields = (layer.fields ?? []).filter(
          (field: any) => field && field.type !== 'geometry' && field.type !== 'blob' && !String(field.name).startsWith('__'),
        )
        if (fields.length === 0 || !layer.popupTemplate) return
        layer.popupTemplate = {
          ...layer.popupTemplate,
          content: [
            {
              type: 'fields',
              fieldInfos: fields.slice(0, 60).map((field: any) => ({ fieldName: field.name, label: field.alias || field.name })),
            },
          ],
        }
      })
      .catch(() => undefined)
    await applyRenderer(arcgis, layer, descriptor.renderer)
    return layer
  }

  const csv = descriptor.csv
  const csvFields = await inferCsvFields(url, csv?.delimiter)
  const layer = new arcgis.CSVLayer({
    url,
    title,
    opacity,
    visible,
    longitudeField: csv?.longitudeField,
    latitudeField: csv?.latitudeField,
    delimiter: csv?.delimiter,
    popupEnabled: descriptor.popupEnabled ?? true,
  })
  applyPopup(descriptor, layer, csvFields)
  await applyRenderer(arcgis, layer, descriptor.renderer)
  return layer
}

/**
 * Route one descriptor to the correct ArcGIS layer class.
 *
 * View constraints:
 *   - sceneserver / tiles3d are 3D-only; the caller must use SceneView.
 *   - everything else can live in either view, but is created for MapView by default.
 */
export async function buildArcGisLayer(descriptor: GeoLayerDescriptor, options: BuildLayerOptions): Promise<any> {
  const { arcgis, bridge, signal } = options
  let d = descriptor

  const needsHost =
    d.ref.kind === 'workspacePath' ||
    d.ref.kind === 'attachment' ||
    d.sourceType === 'shapefile' ||
    d.sourceType === 'filegdb' ||
    d.sourceType === 'geotiff' ||
    (d.sourceType === 'csv' && d.csv?.geometryKind === 'wkt')

  if (needsHost) {
    signal?.throwIfAborted()
    const prepared = await bridge.prepare(d)
    if (!prepared.ok || !prepared.descriptor) {
      throw prepared.error ?? geoError('CONVERT_FAILED', 'Host 预处理失败')
    }
    d = prepared.descriptor
  }

  const url = refUrl(d.ref)
  const title = d.title

  try {
    switch (d.sourceType) {
      case 'geojson':
        return await buildVector(arcgis, d, url, 'geojson')

      case 'csv':
        if (d.csv?.geometryKind === 'wkt') {
          throw geoError('CONVERT_FAILED', 'WKT CSV 必须由 Host 转换为 GeoJSON')
        }
        return await buildVector(arcgis, d, url, 'csv')

      case 'shapefile':
      case 'filegdb':
        throw geoError('CONVERT_FAILED', 'Shapefile / FileGDB 必须由 Host 转换为 GeoJSON')

      case 'geotiff': {
        const rawTemplate = (d.metadata?.tileTemplate as string | undefined) ?? url
        // ArcGIS WebTileLayer urlTemplate 要求完整 URL，相对路径基于当前页面 origin 解析。
        const template = rawTemplate.startsWith('http')
          ? rawTemplate
          : `${typeof window !== 'undefined' ? window.location.origin : ''}${rawTemplate.startsWith('/') ? '' : '/'}${rawTemplate}`
        const extentWgs84 = d.bbox
          ? new arcgis.Extent({
              xmin: d.bbox[0],
              ymin: d.bbox[1],
              xmax: d.bbox[2],
              ymax: d.bbox[3],
              spatialReference: { wkid: 4326 },
            })
          : undefined
        const layer = new arcgis.WebTileLayer({
          urlTemplate: template,
          title,
          opacity: d.opacity,
          visible: d.visible,
          copyright: d.metadata?.attribution as string | undefined,
          fullExtent: extentWgs84,
        })
        return layer
      }

      case 'xyz': {
        const props = {
          urlTemplate: url,
          subDomains: d.xyz?.subDomains,
          title,
          opacity: d.opacity,
          visible: d.visible,
          copyright: d.xyz?.attribution,
        }
        return d.xyz?.tileScheme === 'tms' ? tmsLayer(arcgis, props) : new arcgis.WebTileLayer(props)
      }

      case 'wms': {
        const wms = d.wms
        if (!wms || wms.layers.length === 0) {
          throw geoError('INVALID_REF', 'WMS 缺少 layers')
        }
        return new arcgis.WMSLayer({
          url,
          title,
          opacity: d.opacity,
          visible: d.visible,
          version: wms.version,
          imageFormat: wms.format ?? 'image/png',
          transparent: wms.transparent ?? true,
          sublayers: wms.layers.map(name => ({ name })),
        })
      }

      case 'wmts': {
        const wmts = d.wmts
        if (!wmts?.layer) throw geoError('INVALID_REF', 'WMTS 缺少 layer')
        return new arcgis.WMTSLayer({
          url,
          title,
          opacity: d.opacity,
          visible: d.visible,
          serviceMode: wmts.serviceMode,
          activeLayer: { id: wmts.layer },
        })
      }

      case 'tiles3d': {
        const tileset =
          d.tiles3d?.tilesetUrl ??
          (/\.json(\?|$)/i.test(url) ? url : `${url.replace(/\/+$/, '')}/tileset.json`)
        return new arcgis.IntegratedMesh3DTilesLayer({
          url: tileset,
          title,
          visible: d.visible,
        })
      }

      case 'mapserver': {
        const meta = await fetchArcgisJson(url, signal)
        if (meta?.singleFusedMapCache === true) {
          return new arcgis.TileLayer({ url, title, opacity: d.opacity, visible: d.visible })
        }
        return new arcgis.MapImageLayer({
          url,
          title,
          opacity: d.opacity,
          visible: d.visible,
          sublayers: d.arcgis?.sublayers?.map(id => ({ id })),
        })
      }

      case 'featureserver': {
        const layerId = d.arcgis?.layerId ?? 0
        const base = url.replace(/\/+$/, '')
        const featureUrl = /\/\d+$/.test(base) ? base : `${base}/${layerId}`
        return await buildVector(arcgis, d, featureUrl, 'feature')
      }

      case 'imageserver': {
        const meta = await fetchArcgisJson(url, signal)
        if (meta?.singleFusedMapCache === true) {
          return new arcgis.ImageryTileLayer({ url, title, opacity: d.opacity, visible: d.visible })
        }
        return new arcgis.ImageryLayer({ url, title, opacity: d.opacity, visible: d.visible })
      }

      case 'sceneserver':
        return new arcgis.SceneLayer({ url, title, opacity: d.opacity, visible: d.visible })

      default: {
        const never: never = d.sourceType
        throw geoError('UNSUPPORTED_FORMAT', `不支持的 sourceType: ${String(never)}`)
      }
    }
  } catch (error) {
    throw toGeoError(error)
  }
}
