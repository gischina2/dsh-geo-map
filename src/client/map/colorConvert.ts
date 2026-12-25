/**
 * 颜色纯函数工具：HEX (#rgb / #rrggbb) 解析与校验、RGB ↔ HSV 双向换算、已保存色列表管理。
 * 约定：RGB 分量 0..255 整数；HSV 中 h 为 0..360 度，s / v 为 0..100 百分比。
 * 统一输出 6 位小写 `#rrggbb`，保证 renderers.ts 的 colorWithOpacity / colorWithAlpha 链路兼容。
 */

export interface RGB {
  r: number
  g: number
  b: number
}

export interface HSV {
  h: number
  s: number
  v: number
}

export const SAVED_COLORS_KEY = 'dsh-geo-map:saved-colors'
export const MAX_SAVED_COLORS = 24

/** 解析 #rgb 或 #rrggbb（兼容省略 # 的 3/6 位 hex），非法返回 null。 */
export function parseHex(value: string | null | undefined): RGB | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/^#/, '')
  if (!/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) return null
  const hex = trimmed.length === 3
    ? trimmed.split('').map(ch => ch + ch).join('')
    : trimmed
  const n = Number.parseInt(hex, 16)
  if (!Number.isFinite(n)) return null
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

export function isValidHex(value: string | null | undefined): boolean {
  return parseHex(value) !== null
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(255, Math.round(n)))
}

/** 规范化为 #rrggbb；非法时返回 fallback（默认 #000000）。 */
export function toHex6(value: string | null | undefined, fallback = '#000000'): string {
  const rgb = parseHex(value)
  if (rgb) return rgbToHex(rgb.r, rgb.g, rgb.b)
  const fb = parseHex(fallback)
  return fb ? rgbToHex(fb.r, fb.g, fb.b) : '#000000'
}

export function rgbToHex(r: number | RGB, g?: number, b?: number): string {
  const ch = typeof r === 'object' && r !== null ? [r.r, r.g, r.b] : [r, g ?? 0, b ?? 0]
  return `#${ch.map(v => clampByte(v).toString(16).padStart(2, '0')).join('')}`
}

export function rgbToHsv(r: number | RGB, g?: number, b?: number): HSV {
  const channels = (typeof r === 'object' && r !== null ? [r.r, r.g, r.b] : [r, g ?? 0, b ?? 0]).map(v => clampByte(v) / 255)
  const [rn, gn, bn] = channels as [number, number, number]
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
    else if (max === gn) h = ((bn - rn) / d + 2) * 60
    else h = ((rn - gn) / d + 4) * 60
  }
  const s = max === 0 ? 0 : (d / max) * 100
  return { h: Math.round((((h % 360) + 360) % 360) * 100) / 100, s: Math.round(s * 100) / 100, v: Math.round(max * 10000) / 100 }
}

export function hsvToRgb(h: number | HSV, s?: number, v?: number): RGB {
  const src: HSV = typeof h === 'object' && h !== null ? h : { h, s: s ?? 0, v: v ?? 0 }
  const hh = ((src.h % 360) + 360) % 360
  const ss = Math.max(0, Math.min(100, src.s)) / 100
  const vv = Math.max(0, Math.min(100, src.v)) / 100
  const c = vv * ss
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = vv - c
  let rp = 0
  let gp = 0
  let bp = 0
  if (hh < 60) [rp, gp, bp] = [c, x, 0]
  else if (hh < 120) [rp, gp, bp] = [x, c, 0]
  else if (hh < 180) [rp, gp, bp] = [0, c, x]
  else if (hh < 240) [rp, gp, bp] = [0, x, c]
  else if (hh < 300) [rp, gp, bp] = [x, 0, c]
  else [rp, gp, bp] = [c, 0, x]
  return { r: clampByte((rp + m) * 255), g: clampByte((gp + m) * 255), b: clampByte((bp + m) * 255) }
}

export function hexToHsv(hex: string | null | undefined): HSV | null {
  const rgb = parseHex(hex)
  return rgb ? rgbToHsv(rgb) : null
}

export function hsvToHex(h: number | HSV, s?: number, v?: number): string {
  return rgbToHex(hsvToRgb(h, s, v))
}

/** 规范化已保存色数组：只保留合法 hex，统一小写 #rrggbb，去重，限制最大条数。 */
export function normalizeSavedColors(input: unknown, max = MAX_SAVED_COLORS): string[] {
  if (!Array.isArray(input)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of input) {
    if (typeof item !== 'string' || !isValidHex(item)) continue
    const hex = toHex6(item)
    if (seen.has(hex)) continue
    seen.add(hex)
    out.push(hex)
    if (out.length >= max) break
  }
  return out
}

/** 添加已保存色：最新色排最前、去重并限制上限。 */
export function addSavedColor(list: string[], color: string, max = MAX_SAVED_COLORS): string[] {
  const hex = toHex6(color)
  const rest = normalizeSavedColors(list, max).filter(item => item !== hex)
  return [hex, ...rest].slice(0, max)
}

export function removeSavedColor(list: string[], color: string): string[] {
  const target = isValidHex(color) ? toHex6(color) : color
  return normalizeSavedColors(list).filter(item => item !== target)
}

/** 从 localStorage 读取已保存色（任何异常均优雅降级为空数组）。 */
export function loadSavedColors(storage?: Pick<Storage, 'getItem'> | null): string[] {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    if (!store) return []
    const raw = store.getItem(SAVED_COLORS_KEY)
    if (!raw) return []
    return normalizeSavedColors(JSON.parse(raw))
  } catch {
    return []
  }
}

export function persistSavedColors(colors: string[], storage?: Pick<Storage, 'setItem'> | null): boolean {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    if (!store) return false
    store.setItem(SAVED_COLORS_KEY, JSON.stringify(normalizeSavedColors(colors)))
    return true
  } catch {
    return false
  }
}
