import shp from 'shpjs'
import type { FeatureCollection } from 'geojson'
import { geoError } from '@shared/errors'

/**
 * shpjs reads a zipped shapefile (.shp/.shx/.dbf/.prj) and reprojects to WGS84
 * when a .prj is present. DBF code pages are handled by shpjs' text decoding;
 * GBK DBFs should be converted to UTF-8 by the caller if labels look garbled.
 */
export async function convertShapefileZip(buffer: Uint8Array, maxFeatures: number): Promise<FeatureCollection> {
  let parsed: unknown
  try {
    parsed = await (shp as unknown as (input: Buffer | ArrayBuffer) => Promise<unknown>)(Buffer.from(buffer))
  } catch (error) {
    throw geoError('CONVERT_FAILED', `Shapefile 解析失败: ${error instanceof Error ? error.message : String(error)}`)
  }

  const collections = (Array.isArray(parsed) ? parsed : [parsed]) as FeatureCollection[]
  const features = collections.flatMap(collection => collection.features ?? []).slice(0, maxFeatures)

  if (features.length === 0) throw geoError('CONVERT_FAILED', 'Shapefile 没有要素')
  return { type: 'FeatureCollection', features }
}
