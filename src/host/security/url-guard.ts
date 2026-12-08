import { geoError } from '@shared/errors'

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
