import wellknown from 'wellknown'
import proj4 from 'proj4'
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import { geoError } from '@shared/errors'

/* eslint-disable @typescript-eslint/no-explicit-any */

import { loadGdal as loadGdalShared } from './gdal'

async function loadGdal(): Promise<any> {
  try {
    return await loadGdalShared()
  } catch (error) {
    throw geoError(
      'GDAL_UNAVAILABLE',
      `FileGDB 需要 gdal-async: ${error instanceof Error ? error.message : String(error)}`,
      '在 dsh profile 中安装 gdal-async（dsh plugin --profile <name> add gdal-async），或改用 GeoJSON / Shapefile',
    )
  }
}

function safeValue(value: any): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    try {
      return JSON.parse(JSON.stringify(value))
    } catch {
      return String(value)
    }
  }
  return value
}

function projectGeometry(geometry: Geometry, sourceWkt: string): Geometry {
  if (!sourceWkt || /GEOGCS\["WGS 84"/i.test(sourceWkt) || /\+proj=longlat/i.test(sourceWkt)) return geometry

  const project = (coordinate: number[]): number[] => {
    const [x, y] = coordinate
    if (typeof x !== 'number' || typeof y !== 'number') return coordinate
    try {
      const [lon, lat] = proj4(sourceWkt, 'EPSG:4326', [x, y])
      return [lon!, lat!]
    } catch {
      return coordinate
    }
  }

  const walk = (input: any): any => {
    if (!Array.isArray(input)) return input
    if (typeof input[0] === 'number') return project(input)
    return input.map(walk)
  }

  return { ...geometry, coordinates: walk((geometry as any).coordinates) } as Geometry
}

function featureToGeoJson(feature: any, sourceWkt: string): Feature | null {
  // gdal-async exposes Feature#getGeometry(); older/alternate builds use .geometry.
  // Some FileGDB builds throw an empty Error from getGeometry(), so guard both.
  let gdalGeometry: any = null
  try {
    gdalGeometry = feature?.getGeometry?.() ?? feature?.geometry
  } catch {
    try {
      gdalGeometry = feature?.geometry
    } catch {
      gdalGeometry = null
    }
  }
  const wkt = gdalGeometry?.toWKT?.()
  if (!wkt) return null

  let geometry: Geometry | null = null
  try {
    geometry = wellknown.parse(wkt) as Geometry | null
  } catch {
    geometry = null
  }
  if (!geometry) return null

  const properties: Record<string, unknown> = {}
  const names: string[] = feature.fields?.getNames?.() ?? []
  for (const name of names) properties[name] = safeValue(feature.fields.get(name))

  return { type: 'Feature', geometry: projectGeometry(geometry, sourceWkt), properties }
}

function collectFeatures(layer: any, maxFeatures: number): Feature[] {
  const features: Feature[] = []
  // proj4 对 ESRI 风格 WKT 的解析不稳定，优先使用 GDAL 导出的 proj4 字符串。
  let sourceWkt = ''
  try {
    sourceWkt = layer.srs?.toProj4?.() || layer.srs?.toWKT?.() || ''
  } catch {
    sourceWkt = ''
  }

  // gdal-async 的 FileGDB 驱动在部分构建中通过 features.get(index) 会抛空错误，
  // 而 features.forEach 可以稳定读取，因此优先使用 forEach。
  if (typeof layer.features?.forEach === 'function') {
    layer.features.forEach((feature: any) => {
      if (features.length >= maxFeatures) return
      const converted = featureToGeoJson(feature, sourceWkt)
      if (converted) features.push(converted)
    })
    return features
  }

  if (typeof layer.features?.get === 'function') {
    const count = Math.min(layer.features.count(), maxFeatures)
    for (let index = 0; index < count; index += 1) {
      const converted = featureToGeoJson(layer.features.get(index), sourceWkt)
      if (converted) features.push(converted)
    }
    return features
  }

  if (typeof layer.features?.next === 'function') {
    while (features.length < maxFeatures) {
      const feature = layer.features.next()
      if (!feature) break
      const converted = featureToGeoJson(feature, sourceWkt)
      if (converted) features.push(converted)
    }
  }

  return features
}

async function openGdbOrThrow(gdal: any, gdbPath: string): Promise<any> {
  try {
    return await gdal.openAsync(gdbPath)
  } catch {
    throw geoError(
      'CONVERT_FAILED',
      '无法打开 FileGDB 数据库（.gdb 文件可能已损坏或不是有效的 FileGDB 格式）',
      '请确认上传的是完整的 .gdb 目录（打包 zip 时不要只压缩了部分内部文件）',
    )
  }
}

export async function listFileGdbLayers(gdbPath: string): Promise<string[]> {
  const gdal = await loadGdal()
  const dataset = await openGdbOrThrow(gdal, gdbPath)
  try {
    const count = dataset.layers.count()
    const names: string[] = []
    for (let index = 0; index < count; index += 1) {
      try {
        const layer = dataset.layers.get(index)
        if (layer?.name) names.push(layer.name)
      } catch {
        // 跳过无法读取的图层
      }
    }
    return names
  } finally {
    dataset.close?.()
  }
}

export interface FileGdbLayerDetail {
  name: string
  /** Feature count of the layer; -1 means unknown (count() failed). */
  featureCount: number
}

/** Lists FileGDB layers together with their feature counts (used to flag/skip empty layers in UI). */
export async function listFileGdbLayerDetails(gdbPath: string): Promise<FileGdbLayerDetail[]> {
  const gdal = await loadGdal()
  const dataset = await openGdbOrThrow(gdal, gdbPath)
  try {
    const count = dataset.layers.count()
    const details: FileGdbLayerDetail[] = []
    for (let index = 0; index < count; index += 1) {
      try {
        const layer = dataset.layers.get(index)
        if (!layer?.name) continue
        let featureCount = -1
        try {
          featureCount = Number(layer.features?.count?.() ?? -1)
        } catch {
          featureCount = -1
        }
        details.push({ name: String(layer.name), featureCount })
      } catch {
        // Skip unreadable layers.
      }
    }
    return details
  } finally {
    dataset.close?.()
  }
}

export async function convertFileGdb(
  gdbPath: string,
  layerName: string | undefined,
  maxFeatures: number,
): Promise<FeatureCollection> {
  const gdal = await loadGdal()
  const dataset = await openGdbOrThrow(gdal, gdbPath)

  try {
    const layerCount = dataset.layers.count()
    if (layerCount === 0) throw geoError('CONVERT_FAILED', 'FileGDB 没有图层')

    let layer: any
    if (layerName) {
      try {
        layer = dataset.layers.get(layerName)
      } catch {
        layer = undefined
      }
      // 明确指定的图层不存在时必须报错，不能静默回退到第一个图层，
      // 否则用户会以为打开的是所选图层。
      if (!layer) {
        const names: string[] = []
        for (let index = 0; index < layerCount; index += 1) {
          try {
            const name = dataset.layers.get(index)?.name
            if (name) names.push(name)
          } catch {
            // 忽略无法读取的图层名。
          }
        }
        throw geoError(
          'INVALID_REF',
          `FileGDB 中不存在图层 ${layerName}`,
          names.length > 0 ? `可选图层：${names.join('、')}` : '请先调用 geo_gdb_layers 列出图层',
        )
      }
    }
    layer ??= dataset.layers.get(0)

    const features = collectFeatures(layer, maxFeatures)
    if (features.length === 0) {
      throw geoError('CONVERT_FAILED', 'FileGDB 图层没有要素', '该图层为空（要素数为 0），请改选库内其他非空图层')
    }
    return { type: 'FeatureCollection', features }
  } finally {
    dataset.close?.()
  }
}
