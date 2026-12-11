import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { GeoRef } from '@shared/types'
import { geoError } from '@shared/errors'
import { TEMP_ROOT, ensureJobDir, newJobId, safeJoin, sanitizeFileName } from './temp'
import { assertSafeHttpUrl } from './security/url-guard'

export interface Materialized {
  path: string
  fileName: string
  cleanup?: () => Promise<void>
}

async function download(
  url: URL,
  maxBytes: number,
  nameHint?: string,
  headers?: Record<string, string>,
): Promise<Materialized> {
  const response = await fetch(url, { redirect: 'follow', headers })
  if (!response.ok) {
    throw geoError('NETWORK_ERROR', `下载失败 ${response.status}: ${url.toString()}`)
  }
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > maxBytes) {
    throw geoError('LIMIT_EXCEEDED', `文件超过限制: ${declared} > ${maxBytes}`)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > maxBytes) {
    throw geoError('LIMIT_EXCEEDED', `文件超过限制: ${bytes.byteLength} > ${maxBytes}`)
  }
  const job = newJobId()
  const dir = await ensureJobDir(job)
  const fileName = sanitizeFileName(nameHint ?? path.basename(url.pathname) ?? 'download')
  const target = path.join(dir, fileName)
  await fs.writeFile(target, bytes)
  return {
    path: target,
    fileName,
    cleanup: async () => {
      await fs.rm(dir, { recursive: true, force: true })
    },
  }
}

export async function materializeRef(ref: GeoRef, maxBytes: number): Promise<Materialized> {
  if (ref.kind === 'workspacePath') {
    const stat = await fs.stat(ref.path).catch(() => null)
    if (!stat?.isFile()) throw geoError('INVALID_REF', `工作区文件不存在: ${ref.path}`)
    if (stat.size > maxBytes) throw geoError('LIMIT_EXCEEDED', `文件超过限制: ${stat.size} > ${maxBytes}`)
    return { path: ref.path, fileName: path.basename(ref.path) }
  }

  if (ref.kind === 'attachment') {
    if (!path.isAbsolute(ref.attachmentId)) {
      throw geoError('INVALID_REF', 'attachment 需要可解析的绝对路径', '请在 DSH 中将附件落到工作区后使用 workspacePath')
    }
    const stat = await fs.stat(ref.attachmentId).catch(() => null)
    if (!stat?.isFile()) throw geoError('INVALID_REF', `附件不存在: ${ref.attachmentId}`)
    return { path: ref.attachmentId, fileName: ref.name ?? path.basename(ref.attachmentId) }
  }

  if (ref.kind === 'hostAsset') {
    const parsed = new URL(ref.url, 'http://localhost')
    if (parsed.pathname.startsWith('/dsh-geo/files/')) {
      const relative = decodeURIComponent(parsed.pathname.slice('/dsh-geo/files/'.length))
      const target = safeJoin(TEMP_ROOT, relative)
      const stat = await fs.stat(target).catch(() => null)
      if (!stat?.isFile()) throw geoError('INVALID_REF', `Host 文件不存在: ${relative}`)
      return { path: target, fileName: ref.name ?? path.basename(target) }
    }
    return download(assertSafeHttpUrl(ref.url), maxBytes, ref.name)
  }

  if (ref.kind === 'dataUri') {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(ref.dataUri)
    if (!match) throw geoError('INVALID_REF', '非法 data URI')
    const isBase64 = Boolean(match[2])
    const payload = match[3] ?? ''
    const bytes = isBase64 ? Buffer.from(payload, 'base64') : Buffer.from(decodeURIComponent(payload), 'utf8')
    if (bytes.byteLength > maxBytes) throw geoError('LIMIT_EXCEEDED', 'data URI 超过限制')
    const job = newJobId()
    const dir = await ensureJobDir(job)
    const fileName = sanitizeFileName(ref.name ?? 'inline-data')
    const target = path.join(dir, fileName)
    await fs.writeFile(target, bytes)
    return {
      path: target,
      fileName,
      cleanup: async () => {
        await fs.rm(dir, { recursive: true, force: true })
      },
    }
  }

  if (ref.kind === 'url') {
    return download(assertSafeHttpUrl(ref.url), maxBytes, undefined, ref.headers)
  }

  throw geoError('INVALID_REF', '未知的数据引用类型')
}
