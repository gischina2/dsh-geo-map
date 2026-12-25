/**
 * 带字符集自适应的 Shapefile zip 解析（演示端与宿主共用）。
 *
 * 国内 ArcGIS / 国产 GIS 导出的 Shapefile zip 中，.dbf 常为 GBK/GB2312 编码，
 * 且经常不带 .cpg（或 .cpg 写成 ANSI 代码页数字如 936）。shpjs 默认按 UTF-8
 * 解码 DBF，会把中文破坏为 U+FFFD（地图上显示为黑菱形问号），并且其 zip
 * 路径把 Uint8Array 类型的 cpg 直接传给 encoding.trim() 会抛异常。
 *
 * 这里自行解压 zip、按图层探测 DBF 字符集（.cpg 优先 → UTF-8 → GB18030 →
 * Big5，以解析结果中的 U+FFFD 数量择优），再通过 shpjs 的对象入口组合
 * 几何与属性，保留 .prj 投影转换能力。
 */
import { unzipSync } from 'fflate'
import shp, { parseDbf } from 'shpjs'
import type { Feature, FeatureCollection } from 'geojson'

/** 把 .cpg 文本或数字代码页规范化为 TextDecoder 支持的编码标签。 */
export function normalizeCpgEncoding(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) return undefined
  const upper = text.toUpperCase()
  if (upper === 'UTF-8' || upper === 'UTF8' || text === '65001') return 'utf-8'
  if (upper === 'GBK' || upper === 'GB2312' || upper === 'GB18030' || text === '936' || upper === 'WINDOWS-936') {
    return 'gb18030'
  }
  if (upper === 'BIG5' || text === '950') return 'big5'
  if (upper === 'ANSI' || text === '1252') return 'windows-1252'
  const candidates = /^\d+$/.test(text) ? [`windows-${text}`, text] : [text]
  for (const candidate of candidates) {
    try {
      new TextDecoder(candidate)
      return candidate
    } catch {
      // 尝试下一个候选标签
    }
  }
  return undefined
}

function countReplacementChars(rows: Array<Record<string, unknown>>, sampleLimit = 200): number {
  let count = 0
  const limit = Math.min(rows.length, sampleLimit)
  for (let i = 0; i < limit; i++) {
    const row = rows[i] ?? {}
    for (const key of Object.keys(row)) {
      for (let k = 0; k < key.length; k++) {
        if (key.charCodeAt(k) === 0xfffd) count++
      }
      const value = row[key]
      if (typeof value !== 'string') continue
      for (let k = 0; k < value.length; k++) {
        if (value.charCodeAt(k) === 0xfffd) count++
      }
    }
  }
  return count
}

function tryParseDbf(dbfBytes: Uint8Array, encoding?: string): Array<Record<string, unknown>> | null {
  try {
    const view = new DataView(dbfBytes.buffer, dbfBytes.byteOffset, dbfBytes.byteLength)
    return parseDbf(view, encoding) as Array<Record<string, unknown>>
  } catch {
    return null
  }
}

/**
 * 探测 DBF 字符集：返回 TextDecoder 编码标签（传给 shpjs 的 cpg 参数）。
 * 先验证候选编码能正常解析 DBF；再以 U+FFFD 替换符数量择优，避免把 GBK 当 UTF-8。
 */
export function detectDbfEncoding(dbfBytes: Uint8Array, cpgText?: string): string | undefined {
  const cpgEncoding = normalizeCpgEncoding(cpgText)
  const candidates = [cpgEncoding, 'utf-8', 'gb18030', 'big5'].filter(
    (item, index, arr): item is string => Boolean(item) && arr.indexOf(item) === index,
  )

  let bestEncoding: string | undefined
  let bestScore = Number.POSITIVE_INFINITY
  for (const encoding of candidates) {
    const rows = tryParseDbf(dbfBytes, encoding)
    if (!rows) continue
    const score = countReplacementChars(rows)
    if (score === 0) return encoding
    if (score < bestScore) {
      bestScore = score
      bestEncoding = encoding
    }
  }
  return bestEncoding ?? 'utf-8'
}

function decodeUtf8(bytes?: Uint8Array): string | undefined {
  if (!bytes || bytes.length === 0) return undefined
  return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '').trim() || undefined
}

/**
 * 解析 Shapefile zip，返回单个合并后的 FeatureCollection（多图层时合并 features）。
 * 失败抛出普通 Error（由调用方包装为统一的 geoError）。
 */
export async function parseShapefileZipFeatures(bytes: Uint8Array, maxFeatures: number): Promise<FeatureCollection> {
  const raw = unzipSync(bytes)
  const byLowerName = new Map<string, Uint8Array>()
  for (const [key, value] of Object.entries(raw)) {
    const normalized = key.replace(/\\/g, '/')
    if (normalized.includes('__MACOSX')) continue
    const lastSegment = normalized.split('/').pop() ?? ''
    if (!lastSegment || lastSegment.startsWith('._')) continue
    byLowerName.set(normalized.toLowerCase(), value)
  }

  const bases: string[] = []
  for (const lowerKey of byLowerName.keys()) {
    if (lowerKey.endsWith('.shp')) bases.push(lowerKey.slice(0, -4))
  }
  bases.sort()
  if (bases.length === 0) throw new Error('zip 内未找到 .shp 文件')

  const features: Feature[] = []
  for (const base of bases) {
    if (features.length >= maxFeatures) break
    const shpBytes = byLowerName.get(`${base}.shp`)
    if (!shpBytes) continue
    const dbfBytes = byLowerName.get(`${base}.dbf`)
    const prjText = decodeUtf8(byLowerName.get(`${base}.prj`))
    const cpgText = decodeUtf8(byLowerName.get(`${base}.cpg`))
    const encoding = dbfBytes ? detectDbfEncoding(dbfBytes, cpgText) : undefined

    const collection = (await shp({
      shp: shpBytes,
      ...(dbfBytes ? { dbf: dbfBytes } : {}),
      ...(encoding ? { cpg: encoding } : {}),
      ...(prjText ? { prj: prjText } : {}),
    })) as FeatureCollection | null

    for (const feature of collection?.features ?? []) {
      if (features.length >= maxFeatures) break
      features.push(feature)
    }
  }

  return { type: 'FeatureCollection', features }
}
