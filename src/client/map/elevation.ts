import type { GeoLayerDescriptor } from '@shared/types'
import type { ArcgisModule } from '../arcgis'
import type { HostBridge } from '../hostBridge'
import { getDemoRaster } from './demoRaster'

const ORIGIN = 20037508.342789244

interface BuildTerrainOptions {
  arcgis: ArcgisModule
  bridge: HostBridge
  signal?: AbortSignal
}

function tileInfo(arcgis: ArcgisModule): any {
  return new arcgis.TileInfo({
    dpi: 96,
    rows: 256,
    cols: 256,
    origin: { x: -ORIGIN, y: ORIGIN, spatialReference: { wkid: 3857 } },
    spatialReference: { wkid: 3857 },
    lods: Array.from({ length: 19 }, (_, level) => ({
      level,
      resolution: 156543.03392800014 / 2 ** level,
      scale: 591657527.591555 / 2 ** level,
    })),
  })
}

function fullExtent(arcgis: ArcgisModule, bbox?: [number, number, number, number]): any {
  if (!bbox) return undefined
  const project = (lon: number, lat: number): [number, number] => {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat))
    return [
      (lon / 180) * ORIGIN,
      (Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360)) / Math.PI) * ORIGIN,
    ]
  }
  const [xmin, ymin] = project(bbox[0], bbox[1])
  const [xmax, ymax] = project(bbox[2], bbox[3])
  return new arcgis.Extent({ xmin, ymin, xmax, ymax, spatialReference: { wkid: 3857 } })
}

function jobIdOf(descriptor: GeoLayerDescriptor): string | undefined {
  const metadataId = descriptor.metadata?.hostJobId ?? descriptor.metadata?.jobId
  if (typeof metadataId === 'string') return metadataId
  const template = descriptor.metadata?.tileTemplate
  const url =
    typeof template === 'string'
      ? template
      : descriptor.ref.kind === 'url' || descriptor.ref.kind === 'hostAsset'
        ? descriptor.ref.url
        : ''
  return /\/dsh-geo\/tiles\/([^/]+)\//.exec(url)?.[1]
}

function localElevationLayer(
  arcgis: ArcgisModule,
  descriptor: GeoLayerDescriptor,
  jobId: string,
): any {
  const LocalElevationLayer = arcgis.BaseElevationLayer.createSubclass({
    properties: {
      jobId: {},
    },
    fetchTile(level: number, row: number, col: number, options?: { signal?: AbortSignal }) {
      const url = `/dsh-geo/elevation/${this.jobId}/${level}/${row}/${col}.bin`
      return fetch(url, { signal: options?.signal, credentials: 'same-origin' }).then(async response => {
        if (!response.ok) throw new Error(`高程瓦片请求失败：HTTP ${response.status}`)
        const buffer = await response.arrayBuffer()
        if (buffer.byteLength < 16) throw new Error('高程瓦片格式不完整')
        const view = new DataView(buffer)
        const width = view.getUint32(0, true)
        const height = view.getUint32(4, true)
        const noDataValue = view.getFloat64(8, true)
        if (buffer.byteLength !== 16 + width * height * 4) throw new Error('高程瓦片长度不正确')
        const values = new Array<number>(width * height)
        for (let index = 0; index < values.length; index += 1) {
          values[index] = view.getFloat32(16 + index * 4, true)
        }
        return { values, width, height, noDataValue }
      })
    },
  })
  return new LocalElevationLayer({
    jobId,
    title: `${descriptor.title ?? 'DEM'}（地形）`,
    tileInfo: tileInfo(arcgis),
    fullExtent: fullExtent(arcgis, descriptor.bbox),
    spatialReference: { wkid: 3857 },
  })
}

/** Demo-mode terrain: elevation tiles are sampled in the browser from the decoded GeoTIFF. */
function demoElevationLayer(arcgis: ArcgisModule, descriptor: GeoLayerDescriptor, rasterId: string): any {
  const Base = arcgis.BaseElevationLayer
  if (!Base?.createSubclass) {
    throw new Error('当前 ArcGIS 离线包不支持自定义高程图层，请重新执行 npm run build:arcgis')
  }
  const DemoElevationLayer = Base.createSubclass({
    properties: { rasterId: {} },
    fetchTile(level: number, row: number, col: number) {
      const source = getDemoRaster(this.rasterId as string)
      if (!source) return Promise.reject(new Error('演示模式栅格数据已失效，请重新添加该 GeoTIFF'))
      return source.elevationTile(level, row, col, 256)
    },
  })
  return new DemoElevationLayer({
    rasterId,
    title: `${descriptor.title ?? 'DEM'}（地形）`,
    tileInfo: tileInfo(arcgis),
    fullExtent: fullExtent(arcgis, descriptor.bbox),
    spatialReference: { wkid: 3857 },
  })
}

/** 地形图层与普通业务图层分开构建，由 MapPanel 加入 map.ground.layers。 */
export async function buildTerrainLayer(
  descriptor: GeoLayerDescriptor,
  options: BuildTerrainOptions,
): Promise<any> {
  const { arcgis, bridge, signal } = options
  if (!descriptor.terrainEnabled || descriptor.rasterRole !== 'elevation') {
    throw new Error('请先将数据用途设为高程数据，再启用三维地形')
  }

  if (descriptor.sourceType === 'imageserver') {
    if (descriptor.ref.kind !== 'url' && descriptor.ref.kind !== 'hostAsset') {
      throw new Error('高程 ImageServer 需要服务 URL')
    }
    return new arcgis.ElevationLayer({ url: descriptor.ref.url, title: descriptor.title })
  }

  if (descriptor.sourceType !== 'geotiff') throw new Error('该数据源不支持作为地形高程')

  let prepared = descriptor
  let jobId = jobIdOf(prepared)
  if (!jobId && typeof prepared.metadata?.demoRasterId !== 'string') {
    const response = await bridge.prepare(descriptor)
    if (!response.ok || !response.descriptor) throw new Error(response.error?.message ?? 'DEM 预处理失败')
    prepared = response.descriptor
    jobId = jobIdOf(prepared)
  }
  const demoRasterId = typeof prepared.metadata?.demoRasterId === 'string' ? prepared.metadata.demoRasterId : undefined
  if (demoRasterId) return demoElevationLayer(arcgis, prepared, demoRasterId)
  if (!jobId) throw new Error('DEM 预处理未返回高程 jobId')
  return localElevationLayer(arcgis, prepared, jobId)
}
