import type { GeoError, GeoErrorCode } from './types'

export function geoError(code: GeoErrorCode, message: string, hint?: string): GeoError {
  return hint === undefined ? { code, message } : { code, message, hint }
}

export function isGeoError(value: unknown): value is GeoError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as GeoError).code === 'string' &&
    typeof (value as GeoError).message === 'string'
  )
}

export function toGeoError(value: unknown, fallbackCode: GeoErrorCode = 'CONVERT_FAILED'): GeoError {
  if (isGeoError(value)) return value
  if (value instanceof Error) return geoError(fallbackCode, value.message)
  return geoError(fallbackCode, String(value))
}

/** User-facing Chinese copy; keeps the UI consistent across all failure paths. */
export function describeGeoError(error: GeoError): string {
  const hint = error.hint ? `（${error.hint}）` : ''
  return `${error.message}${hint}`
}

export const ERROR_HINTS: Record<GeoErrorCode, string> = {
  UNSUPPORTED_FORMAT: '请确认文件扩展名或服务 URL 属于插件支持的 13 种格式',
  INVALID_REF: '检查文件路径、附件 id 或 URL 是否有效',
  INVALID_GEOJSON: 'GeoJSON 必须包含 type=FeatureCollection/Feature/GeometryCollection',
  INVALID_CSV: 'CSV 需要经度/纬度列，或包含 WKT 列',
  MISSING_CRS: '请在 descriptor.crs 中提供坐标系，或补充 .prj / WKT CRS',
  CONVERT_FAILED: '查看 Host 日志中的转换错误详情',
  GDAL_UNAVAILABLE: '当前 Host 未安装 gdal-async，请安装原生依赖后重试',
  TILE_FAILED: '检查栅格范围、NoData 和磁盘空间',
  NETWORK_ERROR: '检查服务地址、网络与代理设置',
  CORS_ERROR: '服务端未开启 CORS，请配置代理或改用 Host 代理',
  AUTH_REQUIRED: '该服务需要 token，请在 descriptor.arcgis.token 中提供',
  OFFLINE_ASSET_MISSING: '运行 npm run copy:assets 重新拷贝 ArcGIS 静态资源',
  WEBGL_UNAVAILABLE: '当前浏览器/远程桌面不支持 WebGL2，已降级为 2D',
  HOST_UNAVAILABLE: 'DSH Host 路由不可达，检查插件是否正确加载',
  CONFIG_INVALID: '检查天地图 key 与配置项格式',
  LIMIT_EXCEEDED: '文件或要素数量超过插件限制',
  CANCELLED: '操作已取消',
}
