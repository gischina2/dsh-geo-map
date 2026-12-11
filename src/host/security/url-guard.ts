import { geoError } from '@shared/errors'

/**
 * Optional host allowlist for model-triggered downloads. Set
 * `DSH_GEO_ALLOWED_HOSTS=a.example.com,b.example.com` to restrict geo_probe /
 * geo_render URL fetches; unset keeps the previous permissive behaviour.
 */
export const allowedHosts: string[] = (process.env.DSH_GEO_ALLOWED_HOSTS ?? '')
  .split(',')
  .map(item => item.trim())
  .filter(Boolean)

/**
 * SSRF guard for host-side downloads. Only http/https is allowed; callers that
 * expose this to a model should also configure a host allowlist.
 */
export function assertSafeHttpUrl(raw: string, allowHosts?: string[]): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw geoError('INVALID_REF', `非法 URL: ${raw}`)
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw geoError('INVALID_REF', `不允许的协议: ${url.protocol}`, '只允许 http/https')
  }

  if (allowHosts && allowHosts.length > 0) {
    const host = url.hostname.toLowerCase()
    const allowed = allowHosts.some(item => {
      const normalized = item.toLowerCase().replace(/^\*\./, '')
      return host === normalized || host.endsWith(`.${normalized}`)
    })
    if (!allowed) throw geoError('INVALID_REF', `域名不在白名单: ${url.hostname}`)
  }

  return url
}
