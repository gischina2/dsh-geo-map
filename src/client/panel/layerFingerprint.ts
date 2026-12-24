import type { GeoLayerDescriptor } from '@shared/types'

const ARCGIS_SOURCE_TYPES = new Set([
  'mapserver',
  'featureserver',
  'imageserver',
  'sceneserver',
  'vectortileserver',
])

/** 数据源显示名：优先 metadata.sourceName，其次 URL/路径/附件名，最后标题或类型。 */
export function sourceNameOf(descriptor: GeoLayerDescriptor): string {
  const known = descriptor.metadata?.sourceName
  if (typeof known === 'string' && known) return known
  const ref = descriptor.ref
  if (ref.kind === 'url' || ref.kind === 'hostAsset') {
    try {
      const path = new URL(ref.url, typeof window === 'undefined' ? 'http://localhost/' : window.location.href).pathname
      return decodeURIComponent(path.split('/').filter(Boolean).pop() ?? descriptor.title ?? descriptor.sourceType)
    } catch {
      return descriptor.title ?? descriptor.sourceType
    }
  }
  if (ref.kind === 'workspacePath') {
    return ref.path.split(/[\\/]/).pop() || descriptor.title || descriptor.sourceType
  }
  if (ref.kind === 'attachment') {
    return descriptor.title ?? `附件 ${ref.attachmentId.slice(0, 6)}`
  }
  return descriptor.title ?? descriptor.sourceType
}

/** 由 ref 计算稳定的基础前缀，不读取 metadata.sourceFingerprint，保证幂等。 */
function baseOf(descriptor: GeoLayerDescriptor): string {
  const ref = descriptor.ref
  if (ref.kind === 'url' || ref.kind === 'hostAsset') return `${ref.kind}:${ref.url}`
  if (ref.kind === 'workspacePath') return `path:${ref.path}`
  if (ref.kind === 'attachment') return `att:${ref.attachmentId}`
  if (ref.kind === 'dataUri') return `uri:${ref.dataUri}`
  return descriptor.id
}

/**
 * 子图层维度后缀（不含前导 `|`）。
 * 只根据结构化字段（layerName / arcgis.layerId / sublayers / wms / wmts 等）计算，
 * 不拼接已知 sourceFingerprint，因此重复调用不会叠加后缀。
 */
function sublayerSuffixOf(descriptor: GeoLayerDescriptor): string {
  const parts: string[] = []
  // FileGDB / Shapefile：同一文件内多个子图层必须区分，避免 appendDescriptors 去重吞掉后续图层。
  if (descriptor.sourceType === 'filegdb' && descriptor.filegdb?.layerName) {
    parts.push(`layer:${descriptor.filegdb.layerName}`)
  }
  if (descriptor.sourceType === 'shapefile' && descriptor.shapefile?.layerName) {
    parts.push(`layer:${descriptor.shapefile.layerName}`)
  }
  if (descriptor.sourceType === 'wms') {
    parts.push(`wms:${(descriptor.wms?.layers ?? []).join(',')}`)
  }
  if (descriptor.sourceType === 'wmts') {
    parts.push(`wmts:${descriptor.wmts?.layer ?? ''}:${descriptor.wmts?.tileMatrixSet ?? ''}`)
  }
  if (ARCGIS_SOURCE_TYPES.has(descriptor.sourceType)) {
    parts.push(`arcgis:${descriptor.arcgis?.layerId ?? 0}:${(descriptor.arcgis?.sublayers ?? []).join(',')}`)
  }
  if (descriptor.sourceType === 'xyz') {
    parts.push(`xyz:${descriptor.xyz?.tileScheme ?? 'xyz'}`)
  }
  if (descriptor.sourceType === 'geotiff' && descriptor.geotiff?.bands?.length) {
    parts.push(`bands:${descriptor.geotiff.bands.join(',')}`)
  }
  return parts.length > 0 ? `|${parts.join('|')}` : ''
}

/**
 * 图层去重指纹：确定性、幂等纯函数。
 * 1. 存在子图层细分信息（filegdb/shapefile layerName、ArcGIS layerId/sublayers、wms/wmts 等）时，
 *    始终返回 `<refBase>|<sublayerSuffix>`，忽略可能过期的 metadata.sourceFingerprint。
 * 2. 无子图层细分信息时，优先尊重自定义 metadata.sourceFingerprint（例如用户/宿主指定的同源标识），
 *    否则回退到 ref 基础前缀（dataUri 为完整内容前缀，未知 ref 为 descriptor.id）。
 */
export function fingerprintOf(descriptor: GeoLayerDescriptor): string {
  const suffix = sublayerSuffixOf(descriptor)
  if (suffix) return `${baseOf(descriptor)}${suffix}`
  const known = descriptor.metadata?.sourceFingerprint
  if (typeof known === 'string' && known) return known
  return baseOf(descriptor)
}

/** 写入规范化 sourceName 与重算后的 sourceFingerprint（后写 fingerprint，避免被旧 metadata 覆盖）。 */
export function withSource(descriptor: GeoLayerDescriptor): GeoLayerDescriptor {
  const metadata = {
    ...(descriptor.metadata ?? {}),
    sourceName: sourceNameOf(descriptor),
    sourceFingerprint: fingerprintOf(descriptor),
  }
  return { ...descriptor, metadata }
}
