/**
 * 色带与分类色板注册表（纯函数、零 DOM / ArcGIS 依赖）。
 * 保留 lineSmartStyle 旧 7 套顺序色带、冷暖发散色带与 4 套分类色板的 id 与颜色数组值不变。
 */

export type ColorRampType = 'sequential' | 'diverging' | 'qualitative'
export type ColorRampTag = 'dark-bg' | 'colorblind' | 'print'

export interface ColorRampDef {
  id: string
  label: string
  type: ColorRampType
  tags: ColorRampTag[]
  colors: string[]
}

export interface ColorRampFilter {
  types?: ColorRampType[]
  tags?: ColorRampTag[]
  category?: 'all' | 'sequential' | 'diverging' | 'qualitative' | 'colorblind' | 'dark-bg'
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function parseHex(value?: string): [number, number, number] | null {
  if (!value || typeof value !== 'string') return null
  const m = value.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return null
  let hex = m[1]!
  if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('')
  const n = Number.parseInt(hex, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function toHex(r: number, g: number, b: number): string {
  const channel = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')
  return `#${channel(r)}${channel(g)}${channel(b)}`
}

/** 线性 RGB 颜色插值（与旧 sampleColorRamp 完全同一算法与舍入）。 */
export function interpolateColor(a: string, b: string, t: number): string {
  const ca = parseHex(a) ?? [15, 118, 110]
  const cb = parseHex(b) ?? [15, 118, 110]
  const k = clampUnit(t)
  return toHex(ca[0] + (cb[0] - ca[0]) * k, ca[1] + (cb[1] - ca[1]) * k, ca[2] + (cb[2] - ca[2]) * k)
}

/** 将两个颜色按比例混合（ratio=0 返回 a，1 返回 b）。 */
export function mixColor(a: string, b: string, ratio: number): string {
  return interpolateColor(a, b, ratio)
}

/** 在色带单个位置 t∈[0,1] 采样颜色（多锚点线性 RGB 插值）。 */
export function sampleColorRamp(colors: string[], t: number): string {
  if (!colors.length) return '#0f766e'
  if (colors.length === 1) return colors[0]!
  const pos = clampUnit(t) * (colors.length - 1)
  const lo = Math.min(Math.floor(pos), colors.length - 2)
  return interpolateColor(colors[lo]!, colors[lo + 1]!, pos - lo)
}

/** 按指定位置数组采样色带；reverse=true 等价于翻转色带后再采样。 */
export function sampleRampAtPositions(colors: string[], positions: number[], reverse = false): string[] {
  const anchors = reverse ? [...colors].reverse() : colors
  return positions.map(pos => sampleColorRamp(anchors, pos))
}

/** 唯一值配色方案类型：连续（等距插值生成新色）/ 离散（固定色块列表循环复用）。 */
export type UniqueValueSchemeMode = 'continuous' | 'discrete'

/**
 * 唯一值取色（对齐 ArcGIS Pro 的连续 / 离散配色方案语义）：
 * - discrete：按有序色块依次分配，色块用完后从头循环复用，不同类别可能同色；
 * - continuous：按符号类数量在色带上等距插值，生成 count 个不同颜色。
 */
export function uniqueValuePaletteColors(
  colors: string[],
  count: number,
  mode: UniqueValueSchemeMode = 'discrete',
  reverse = false,
): string[] {
  const n = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0))
  if (n === 0) return []
  const anchors = reverse ? [...colors].reverse() : colors
  if (anchors.length === 0) return Array.from({ length: n }, () => '#0f766e')
  if (mode === 'continuous' && anchors.length > 1) {
    return Array.from({ length: n }, (_, i) => sampleColorRamp(anchors, n === 1 ? 0.5 : i / (n - 1)))
  }
  return Array.from({ length: n }, (_, i) => anchors[i % anchors.length]!)
}

const S = (id: string, label: string, colors: string[], tags: ColorRampTag[] = []): ColorRampDef => ({
  id,
  label,
  type: 'sequential',
  tags,
  colors,
})
const D = (id: string, label: string, colors: string[], tags: ColorRampTag[] = []): ColorRampDef => ({
  id,
  label,
  type: 'diverging',
  tags,
  colors,
})
const Q = (id: string, label: string, colors: string[], tags: ColorRampTag[] = []): ColorRampDef => ({
  id,
  label,
  type: 'qualitative',
  tags,
  colors,
})

export const COLOR_RAMPS: ColorRampDef[] = [
  // —— 既有 7 套顺序色带（颜色值严格保持不变） ——
  S('blue', '蓝色', ['#eff6ff', '#93c5fd', '#3b82f6', '#1d4ed8', '#1e3a8a'], ['print']),
  S('teal', '青绿', ['#f0fdfa', '#99f6e4', '#2dd4bf', '#0d9488', '#134e4a'], ['colorblind']),
  S('green', '绿色', ['#f0fdf4', '#bbf7d0', '#4ade80', '#16a34a', '#14532d'], ['print']),
  S('yor', '黄橙红', ['#fefce8', '#fde047', '#fb923c', '#ef4444', '#7f1d1d'], ['colorblind', 'print']),
  S('orange', '橙色', ['#fff7ed', '#fdba74', '#fb923c', '#ea580c', '#7c2d12'], ['print']),
  S('purple', '紫色', ['#faf5ff', '#e9d5ff', '#c084fc', '#9333ea', '#4c1d95']),
  S('grays', '灰度', ['#f8fafc', '#cbd5e1', '#94a3b8', '#475569', '#1e293b'], ['print']),
  // —— 既有冷暖发散色带（id 与颜色数组固定） ——
  D('diverging', '冷暖', ['#2166ac', '#92c5de', '#f7f7f7', '#f4a582', '#b2182b'], ['colorblind', 'print']),
  // —— 既有 4 套定性色板（颜色值严格保持不变） ——
  Q('smart', '标准', ['#ef4444', '#06b6d4', '#a3c614', '#9333b8', '#f59e0b', '#ec4899', '#10b981', '#6366f1']),
  Q('classic', '经典', ['#2dd4bf', '#38bdf8', '#818cf8', '#f472b6', '#fb923c', '#facc15', '#a3e635', '#f87171'], ['dark-bg']),
  Q('soft', '柔和', ['#7dd3fc', '#86efac', '#fde047', '#fdba74', '#f9a8d4', '#c4b5fd', '#5eead4', '#e2e8f0'], ['print']),
  Q('earth', '大地', ['#7f5539', '#b08968', '#606c38', '#283618', '#dda15e', '#bc6c25', '#457b9d', '#8d99ae'], ['print']),
  // —— 扩展顺序色带 ——
  S('ylgnbu', '黄绿蓝', ['#ffffd9', '#edf8b1', '#c7e9b4', '#7fcdbb', '#41b6c4', '#2c7fb8', '#253494'], ['colorblind', 'print']),
  S('ylgn', '黄绿', ['#ffffe5', '#f7fcb9', '#d9f0a3', '#addd8e', '#78c679', '#31a354', '#006837'], ['print']),
  S('ylorbr', '黄橙棕', ['#ffffe5', '#fff7bc', '#fee391', '#fec44f', '#fe9929', '#cc4c02', '#8c2d04'], ['colorblind']),
  S('gnbu', '绿蓝', ['#f7fcf0', '#e0f3db', '#ccebc5', '#a8ddb5', '#7bccc4', '#43a2ca', '#0868ac'], ['colorblind']),
  S('bupu', '蓝紫', ['#f7fcfd', '#e0ecf4', '#bfd3e6', '#9ebcda', '#8c96c6', '#8c6bb1', '#6e016b']),
  S('pubu', '紫蓝', ['#fff7fb', '#ece2f0', '#d0d1e6', '#a6bddb', '#74a9cf', '#3690c0', '#0570b0'], ['colorblind']),
  S('rdpu', '红紫', ['#fff7f3', '#fde0dd', '#fcc5c0', '#fa9fb5', '#f768a1', '#c51b8a', '#7a0177']),
  S('pink-purple', '粉紫', ['#fff1f7', '#fcc5da', '#f78fb3', '#dd5c98', '#b12a78', '#720f57']),
  S('magma-like', '岩浆近似', ['#000004', '#1d1147', '#51127c', '#822681', '#b73779', '#e75263', '#fc8961', '#fec488', '#fcfdbf'], ['dark-bg']),
  S('viridis-like', 'Viridis 近似', ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'], ['dark-bg', 'colorblind']),
  S('plasma-like', 'Plasma 近似', ['#0d0887', '#41049d', '#6a00a8', '#8f0da4', '#b12a90', '#cc4778', '#e16462', '#f2844b', '#fca636', '#fcce25'], ['dark-bg']),
  S('inferno-like', 'Inferno 近似', ['#000004', '#1f0c48', '#550f6d', '#88226a', '#a8327d', '#d03a6f', '#ed5c46', '#f98c0a', '#f9c527', '#fcffa4'], ['dark-bg']),
  S('cyan-deep', '深底青蓝', ['#083344', '#0e7490', '#06b6d4', '#22d3ee', '#67e8f9', '#cffafe'], ['dark-bg']),
  S('neon-lime', '深底亮绿', ['#142610', '#365314', '#4d7c0f', '#84cc16', '#bef264', '#ecfccb'], ['dark-bg']),
  S('amber-dark', '深底琥珀', ['#451a03', '#78350f', '#b45309', '#d97706', '#fbbf24', '#fef3c7'], ['dark-bg']),
  S('mint-dark', '深底薄荷', ['#022c22', '#065f46', '#059669', '#34d399', '#6ee7b7', '#d1fae5'], ['dark-bg']),
  S('mono-ink', '墨黑单色', ['#ffffff', '#e5e5e5', '#a3a3a3', '#525252', '#0a0a0a'], ['print']),
  // —— 扩展发散色带 ——
  D('rdbu', '红蓝发散', ['#b2182b', '#ef8a62', '#fddbc7', '#f7f7f7', '#d1e5f0', '#67a9cf', '#2166ac'], ['colorblind', 'print']),
  D('rdylgn', '红黄绿', ['#a50026', '#d73027', '#f46d43', '#fdae61', '#fee08b', '#ffffbf', '#d9ef8b', '#a6d96a', '#66bd63', '#1a9850', '#006837'], ['colorblind']),
  D('spectral', '光谱', ['#9e0142', '#d53e4f', '#f46d43', '#fdae61', '#fee08b', '#ffffbf', '#e6f598', '#abdda4', '#66c2a5', '#3288bd', '#5e4fa2'], ['colorblind']),
  D('brbg', '棕绿发散', ['#8c510a', '#bf812d', '#dfc27d', '#f6e8c3', '#f5f5f5', '#c7eae5', '#80cdc1', '#35978f', '#003c30'], ['colorblind', 'print']),
  D('puor', '紫橙发散', ['#7f3b08', '#b35806', '#e08214', '#fdb863', '#fee0b6', '#f7f7f7', '#d8daeb', '#b2abd2', '#8073ac', '#542788'], ['colorblind']),
  D('piyg', '粉黄绿发散', ['#8e0152', '#c51b7d', '#de77ae', '#f1b6da', '#fde0ef', '#f7f7f7', '#e6f5d0', '#b8e186', '#7fbc41', '#4d9221', '#276419']),
  D('cmyk-div', '蓝黄青发散', ['#08519c', '#3182bd', '#6baed6', '#c6dbef', '#ffffff', '#fff2ae', '#ffd43b', '#f08c00', '#d9480f'], ['print']),
  // —— 扩展定性色板 ——
  Q('cb-safe', '色盲友好蓝橙', ['#0072b2', '#e69f00', '#56b4e9', '#009e73', '#f0e442', '#cc79a7', '#d55e00', '#000000'], ['colorblind']),
  Q('pastel-map', '清新地图', ['#8dd3c7', '#ffffb3', '#bebada', '#fb8072', '#80b1d3', '#fdb462', '#b3de69', '#fccde5'], ['print']),
  Q('vivid', '鲜明分类', ['#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#46f0f7', '#f032e6'], []),
  Q('dark-neon', '深底荧光', ['#00f5d4', '#fee440', '#f15bb5', '#00bbf9', '#9b5de5', '#f15bb5', '#80ed99', '#ffd166'], ['dark-bg']),
  Q('muted-cool', '低饱和冷色', ['#4c78a8', '#72b7b2', '#54a24b', '#e45756', '#b279a2', '#ff9da6', '#9d755d', '#bab0ac'], ['print']),
]

const RAMP_BY_ID = new Map(COLOR_RAMPS.map(r => [r.id, r]))

export function getColorRamp(id?: string): ColorRampDef | undefined {
  return id ? RAMP_BY_ID.get(id) : undefined
}

export function listColorRamps(filter?: ColorRampFilter | string): ColorRampDef[] {
  if (!filter || filter === 'all') return [...COLOR_RAMPS]
  const f: ColorRampFilter = typeof filter === 'string' ? { category: filter as ColorRampFilter['category'] } : filter
  let out = COLOR_RAMPS.filter(r => !f.types || f.types.includes(r.type))
  if (f.tags?.length) out = out.filter(r => f.tags!.every(tag => r.tags.includes(tag)))
  switch (f.category) {
    case 'sequential':
      out = out.filter(r => r.type === 'sequential')
      break
    case 'diverging':
      out = out.filter(r => r.type === 'diverging')
      break
    case 'qualitative':
      out = out.filter(r => r.type === 'qualitative')
      break
    case 'colorblind':
      out = out.filter(r => r.tags.includes('colorblind'))
      break
    case 'dark-bg':
      out = out.filter(r => r.tags.includes('dark-bg'))
      break
    default:
      break
  }
  return out
}
