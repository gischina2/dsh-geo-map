import type { GeoLayerDescriptor } from '@shared/types'
import type { LayerAttributesResponse } from '@shared/protocol'
import { geoError, toGeoError } from '@shared/errors'
import { allowedHosts, assertSafeHttpUrl } from '../security/url-guard'

/** 单次属性读取超时（含元数据、计数与各分页请求分别计时）。 */
const REQUEST_TIMEOUT_MS = 25000
/** 服务端关键字过滤的最大长度，避免拼出超长 SQL where。 */
const MAX_KEYWORD_LENGTH = 200

type FieldInfo = { name: string; type?: string }

function isAuthCode(code: unknown): boolean {
  return Number(code) === 498 || Number(code) === 499
}

function escapeSqlValue(value: string): string {
  return value.replace(/'/g, "''")
}

function fieldExpr(name: string): string {
  // 标准标识符直接写，避免部分 GeoScene/SDE 后端对双引号标识符解析不一致。
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`
}

/**
 * FeatureServer 图层地址：与客户端 buildLayer 的规则保持一致。
 * ref.url 已是 `.../FeatureServer/0`（或带 query）时直接用，否则按 arcgis.layerId 补子图层路径。
 */
function featureLayerUrl(descriptor: GeoLayerDescriptor): URL {
  if (descriptor.ref.kind !== 'url' || !descriptor.ref.url) {
    throw geoError('INVALID_REF', 'FeatureServer 属性查询需要 url 类型的数据源地址')
  }
  const raw = assertSafeHttpUrl(descriptor.ref.url, allowedHosts)
  const u = new URL(raw.toString())
  for (const [key, value] of Object.entries(descriptor.arcgis?.query ?? {})) {
    u.searchParams.set(key, String(value))
  }
  if (descriptor.arcgis?.token) u.searchParams.set('token', descriptor.arcgis.token)

  u.pathname = u.pathname.replace(/\/+$/, '')
  if (/\/\d+$/.test(u.pathname)) {
    // 已指定具体子图层，原样使用
  } else {
    u.pathname = `${u.pathname}/${descriptor.arcgis?.layerId ?? 0}`
  }
  return u
}

async function postQueryJson(layerUrl: URL, params: Record<string, string>, headers?: Record<string, string>): Promise<any> {
  const url = new URL(layerUrl.toString())
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/query`
  url.searchParams.set('f', 'json')
  // 显式参数放进表单，避免地址栏 query 里的同名参数产生歧义
  const body = new URLSearchParams()
  for (const [key, value] of url.searchParams.entries()) {
    if (key !== 'f' && !(key in params)) body.append(key, value)
  }
  for (const [key, value] of Object.entries(params)) body.set(key, value)
  url.search = `?f=json`

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Accept: 'application/json',
        ...(headers ?? {}),
      },
      body: body.toString(),
      redirect: 'follow',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    const msg = error instanceof Error && error.name === 'TimeoutError'
      ? `FeatureServer 查询超时（${Math.round(REQUEST_TIMEOUT_MS / 1000)}s）`
      : `FeatureServer 查询网络失败: ${error instanceof Error ? error.message : String(error)}`
    throw geoError('NETWORK_ERROR', msg)
  }

  if (response.status === 401 || response.status === 403) {
    throw geoError('AUTH_REQUIRED', `FeatureServer 服务拒绝访问（HTTP ${response.status}）`, '如服务需要令牌，请在图层 URL 配置中填写 token')
  }
  const json: any = await response.json().catch(() => null)
  if (!response.ok) {
    const msg = json?.error?.message || `HTTP ${response.status}`
    throw geoError(isAuthCode(json?.error?.code) ? 'AUTH_REQUIRED' : 'NETWORK_ERROR', `FeatureServer 查询失败：${msg}`)
  }
  if (json?.error) {
    throw geoError(
      isAuthCode(json.error.code) ? 'AUTH_REQUIRED' : 'NETWORK_ERROR',
      `FeatureServer 查询失败：${json.error.message || `错误码 ${json.error.code}`}`,
    )
  }
  if (!json || typeof json !== 'object') {
    throw geoError('NETWORK_ERROR', 'FeatureServer 查询返回了非 JSON 响应')
  }
  return json
}

/**
 * 读取在线 FeatureServer 子图层的属性（服务端分页 + 关键字 LIKE 过滤 + 计数）。
 * 默认全量加载（按 count 分页拉取全部记录），仅在显式传入正数 limit 时截断。
 */
export async function readFeatureServerAttributes(
  descriptor: GeoLayerDescriptor,
  limit?: number,
  keyword?: string,
): Promise<LayerAttributesResponse> {
  try {
    const layerUrl = featureLayerUrl(descriptor)
    const headers = descriptor.ref.kind === 'url' ? descriptor.ref.headers : undefined

    const metaUrl = new URL(layerUrl.toString())
    metaUrl.searchParams.set('f', 'json')
    const metaRes = await fetch(metaUrl, {
      headers: { Accept: 'application/json', ...(headers ?? {}) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).catch(() => {
      throw geoError('NETWORK_ERROR', '无法连接 FeatureServer 图层元数据接口')
    })
    const meta: any = await metaRes.json().catch(() => null)
    if (meta?.error) {
      throw geoError(
        isAuthCode(meta.error.code) ? 'AUTH_REQUIRED' : 'NETWORK_ERROR',
        `读取 FeatureServer 图层信息失败：${meta.error.message || meta.error.code}`,
      )
    }

    const fields: FieldInfo[] = Array.isArray(meta?.fields) ? meta.fields : []
    const attrFields = fields.filter(f => f?.name && f.type !== 'esriFieldTypeBlob' && f.type !== 'esriFieldTypeGeometry')
    let columns = attrFields.map(f => f.name)
    const stringColumns = attrFields.filter(f => f.type === 'esriFieldTypeString').map(f => f.name)
    const maxRecordCount = Number(meta?.maxRecordCount) > 0 ? Number(meta.maxRecordCount) : 2000

    const trimmedKeyword = typeof keyword === 'string' ? keyword.trim().slice(0, MAX_KEYWORD_LENGTH) : ''
    const baseWhere =
      typeof descriptor.arcgis?.query?.where === 'string' && descriptor.arcgis.query.where.trim()
        ? descriptor.arcgis.query.where.trim()
        : '1=1'
    let where = baseWhere
    if (trimmedKeyword && stringColumns.length > 0) {
      const pattern = `'%${escapeSqlValue(trimmedKeyword)}%'`
      const clause = stringColumns.map(name => `${fieldExpr(name)} LIKE ${pattern}`).join(' OR ')
      where = `(${baseWhere}) AND (${clause})`
    }

    const countJson = await postQueryJson(layerUrl, { where, returnCountOnly: 'true' }, headers)
    const total = Number(countJson.count)
    const safeTotal = Number.isFinite(total) && total >= 0 ? total : 0
    const explicitLimit = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0
    // 上限同时受 count 约束：既保证全量拉完，也避免服务端忽略 resultOffset 时死循环。
    const maxRows = explicitLimit > 0 ? Math.min(explicitLimit, safeTotal) : safeTotal
    const pageSizeBase = Math.max(1, Math.floor(maxRecordCount))

    const fetchRange = async (offset: number, count: number): Promise<{ features: any[]; done: boolean }> => {
      const pageSize = Math.max(1, count)
      const page = await postQueryJson(
        layerUrl,
        {
          where,
          outFields: '*',
          returnGeometry: 'false',
          resultOffset: String(offset),
          resultRecordCount: String(pageSize),
        },
        headers,
      )
      const features: any[] = Array.isArray(page.features) ? page.features : []
      return { features, done: features.length < pageSize && page.exceededTransferLimit !== true }
    }

    // 先拉首页确定服务端实际单页步长（服务端可能限制单页小于 maxRecordCount），再并发拉剩余页。
    const allFeatures: any[] = []
    if (maxRows > 0) {
      const first = await fetchRange(0, Math.min(pageSizeBase, maxRows))
      allFeatures.push(...first.features)
      const stride = first.features.length
      if (!first.done && stride > 0 && stride < maxRows) {
        const totalPages = Math.ceil((maxRows - stride) / stride)
        const CONCURRENCY = 4
        let stopPaging = false
        for (let start = 0; start < totalPages && !stopPaging; start += CONCURRENCY) {
          const end = Math.min(totalPages, start + CONCURRENCY)
          const pages = await Promise.all(
            Array.from({ length: end - start }, (_, i) => {
              const offset = stride + (start + i) * stride
              return fetchRange(offset, Math.min(stride, maxRows - offset))
            }),
          )
          for (const result of pages) {
            allFeatures.push(...result.features)
            if (result.features.length === 0 || result.done) stopPaging = true
          }
        }
      }
    }

    if (columns.length === 0) {
      const seen = new Set<string>()
      for (const feature of allFeatures) {
        for (const key of Object.keys(feature?.attributes ?? {})) {
          if (!seen.has(key)) {
            seen.add(key)
            columns.push(key)
          }
        }
      }
    }
    const rows: Array<Record<string, unknown>> = allFeatures.map(feature => {
      const attrs = (feature?.attributes ?? {}) as Record<string, unknown>
      const row: Record<string, unknown> = {}
      for (const column of columns) row[column] = attrs[column] ?? null
      return row
    })

    return { ok: true, columns, rows, total: safeTotal, truncated: rows.length < safeTotal }
  } catch (error) {
    return { ok: false, error: toGeoError(error, 'NETWORK_ERROR') }
  }
}
