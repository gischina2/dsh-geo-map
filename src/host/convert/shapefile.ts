import type { FeatureCollection } from 'geojson'
import { geoError } from '@shared/errors'
import { parseShapefileZipFeatures } from '@shared/shapefileZip'

/**
 * 解压并解析 Shapefile zip（自动探测 DBF 字符集，处理 GBK 无 .cpg 的中文编码），
 * 有 .prj 时通过 shpjs 重投影到 WGS84。供宿主转换与属性查询共用。
 */
export async function convertShapefileZip(buffer: Uint8Array, maxFeatures: number): Promise<FeatureCollection> {
  let collection: FeatureCollection
  try {
    collection = await parseShapefileZipFeatures(buffer, maxFeatures)
  } catch (error) {
    throw geoError('CONVERT_FAILED', `Shapefile 解析失败: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (collection.features.length === 0) throw geoError('CONVERT_FAILED', 'Shapefile 没有要素')
  return collection
}
