/**
 * Self-authored CIM symbol gallery support.
 *
 * All symbols are local JSON under `${assetsBase}/symbols/` — no network, no
 * Esri/GeoScene copyrighted assets. This module only loads/renders symbols; the
 * renderer application lives in renderers.ts to keep one renderer entry point.
 *
 * GeoScene Online logic: the symbol picker is scoped by the edited symbol's
 * geometry. Point / line / polygon each have their own category list and only
 * accept their own CIM symbol type (CIMPointSymbol / CIMLineSymbol /
 * CIMPolygonSymbol). Nothing is shared across geometries.
 */
import type { ArcgisModule } from '../arcgis'
import type { GeoCimStyleOverrides, GeoCimSymbolRef } from '@shared/types'

/* eslint-disable @typescript-eslint/no-explicit-any */

export type SymbolGeometry = 'point' | 'line' | 'polygon'

export const SYMBOL_GEOMETRIES: readonly SymbolGeometry[] = ['point', 'line', 'polygon']

export interface SymbolManifestEntry {
  id: string
  title: string
  group: string
  geometry: SymbolGeometry
  src: string
  /** Which editable color roles the CIM definition carries (fill / stroke). */
  roles?: { fill?: boolean; stroke?: boolean }
  /** Default RGB hex of the first fill layer, used to seed the color picker. */
  fillColor?: string
  /** Default RGB hex of the first stroke layer, used to seed the color picker. */
  strokeColor?: string
  /** Top-level stroke width (line width / polygon outline width). */
  outlineWidth?: number
  /** True when a top-level CIMSolidFill exists (Polygon Fill body). */
  fillLayer?: boolean
  /** Default size of the top-level CIMVectorMarker. */
  markerSize?: number
  /** Default rotation of the top-level CIMVectorMarker (degrees). */
  markerRotation?: number
  /** Default grid distribution of a pattern CIMVectorMarker. */
  markerPlacement?: 'fixed' | 'random'
}

export interface SymbolManifestGroup {
  id: string
  title: string
  family: string
  geometry: SymbolGeometry
}

export interface SymbolGeometryBucket {
  title: string
  groups: SymbolManifestGroup[]
}

export interface SymbolManifest {
  version: number
  color: string
  /** Geometry-partitioned categories, mirroring GeoScene Online's per-geometry sources. */
  geometries: Record<SymbolGeometry, SymbolGeometryBucket>
  /** Flat mirrors for convenience; every entry keeps its own geometry. */
  groups: SymbolManifestGroup[]
  symbols: SymbolManifestEntry[]
}

const GEOMETRY_TITLE: Record<SymbolGeometry, string> = {
  point: '点符号',
  line: '线符号',
  polygon: '面符号',
}

/** CIM symbol type required for each geometry — mirrors GeoScene Online filtering. */
const CIM_TYPE_OF_GEOMETRY: Record<SymbolGeometry, string> = {
  point: 'CIMPointSymbol',
  line: 'CIMLineSymbol',
  polygon: 'CIMPolygonSymbol',
}

const manifestCache = new Map<string, Promise<SymbolManifest | null>>()
const symbolJsonCache = new Map<string, Promise<any>>()
const symbolCache = new Map<string, Promise<any>>()

/** Root URL of the bundled symbol library, e.g. `/assets/symbols`. */
export function symbolRootOf(assetsBase: string): string {
  return `${assetsBase.replace(/\/+$/, '')}/symbols`
}

function isSymbolGeometry(value: unknown): value is SymbolGeometry {
  return value === 'point' || value === 'line' || value === 'polygon'
}

/**
 * Normalize manifest JSON into a geometry-partitioned structure.
 * Any symbol whose asset path or declared geometry disagrees with its category is
 * dropped, so a point layer can never see a line/polygon symbol.
 */
function normalizeManifest(raw: any): SymbolManifest | null {
  if (!raw || typeof raw !== 'object') return null
  const geometries: Record<SymbolGeometry, SymbolGeometryBucket> = {
    point: { title: GEOMETRY_TITLE.point, groups: [] },
    line: { title: GEOMETRY_TITLE.line, groups: [] },
    polygon: { title: GEOMETRY_TITLE.polygon, groups: [] },
  }
  const groups: SymbolManifestGroup[] = []
  const symbols: SymbolManifestEntry[] = []

  const addCategory = (
    geometry: SymbolGeometry,
    id: unknown,
    title: unknown,
    family: unknown,
    list: unknown,
  ) => {
    if (typeof id !== 'string' || !id) return
    if (groups.some(entry => entry.id === id)) return
    const group: SymbolManifestGroup = {
      id,
      title: typeof title === 'string' && title ? title : id,
      family: typeof family === 'string' ? family : '',
      geometry,
    }
    groups.push(group)
    geometries[geometry].groups.push(group)
    if (!Array.isArray(list)) return
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const entry = item as any
      if (typeof entry.id !== 'string' || !entry.id) continue
      if (typeof entry.src !== 'string' || !entry.src) continue
      // Asset paths must stay inside the geometry's own folder.
      if (!entry.src.startsWith(`cim/${geometry}/`)) continue
      // src is unique per geometry folder; same id may exist in another geometry.
      if (symbols.some(existing => existing.src === entry.src)) continue
      symbols.push({
        id: entry.id,
        title: typeof entry.title === 'string' && entry.title ? entry.title : entry.id,
        group: id,
        geometry,
        src: entry.src,
        roles:
          entry.roles && typeof entry.roles === 'object'
            ? { fill: Boolean(entry.roles.fill), stroke: Boolean(entry.roles.stroke) }
            : undefined,
        fillColor: typeof entry.fillColor === 'string' ? entry.fillColor : undefined,
        strokeColor: typeof entry.strokeColor === 'string' ? entry.strokeColor : undefined,
        outlineWidth: typeof entry.outlineWidth === 'number' ? entry.outlineWidth : undefined,
        fillLayer: entry.fillLayer === true ? true : undefined,
        markerSize: typeof entry.markerSize === 'number' ? entry.markerSize : undefined,
        markerRotation: typeof entry.markerRotation === 'number' ? entry.markerRotation : undefined,
        markerPlacement:
          entry.markerPlacement === 'fixed' || entry.markerPlacement === 'random'
            ? entry.markerPlacement
            : undefined,
      })
    }
  }

  if (raw.geometries && typeof raw.geometries === 'object') {
    // v3: geometry -> { title, categories: [{ id, title, family, symbols }] }
    for (const geometry of SYMBOL_GEOMETRIES) {
      const bucket = (raw.geometries as any)[geometry]
      if (!bucket || typeof bucket !== 'object') continue
      if (typeof bucket.title === 'string' && bucket.title) geometries[geometry].title = bucket.title
      for (const category of Array.isArray(bucket.categories) ? bucket.categories : []) {
        if (!category) continue
        addCategory(geometry, category.id, category.title, category.family, category.symbols)
      }
    }
  } else if (Array.isArray(raw.groups) && Array.isArray(raw.symbols)) {
    // v2 compatibility: flat groups/symbols carrying a geometry field.
    for (const group of raw.groups) {
      if (!isSymbolGeometry(group?.geometry)) continue
      addCategory(group.geometry, group.id, group.title, group.family, [])
    }
    for (const item of raw.symbols) {
      if (!isSymbolGeometry(item?.geometry)) continue
      if (typeof item.id !== 'string' || !item.id) continue
      if (typeof item.src !== 'string' || !item.src.startsWith(`cim/${item.geometry}/`)) continue
      const group = groups.find(entry => entry.id === item.group && entry.geometry === item.geometry)
      if (!group) continue
      if (symbols.some(existing => existing.src === item.src)) continue
      symbols.push({
        id: item.id,
        title: typeof item.title === 'string' && item.title ? item.title : item.id,
        group: group.id,
        geometry: item.geometry,
        src: item.src,
      })
    }
  } else {
    return null
  }

  if (groups.length === 0) return null
  return {
    version: typeof raw.version === 'number' ? raw.version : 3,
    color: typeof raw.color === 'string' ? raw.color : '#0f766e',
    geometries,
    groups,
    symbols,
  }
}

/** Fetch the local symbol manifest (cached per asset root). */
export function loadSymbolManifest(assetsBase: string): Promise<SymbolManifest | null> {
  const url = `${symbolRootOf(assetsBase)}/manifest.json`
  const cached = manifestCache.get(url)
  if (cached) return cached
  const promise = fetch(url)
    .then(response => (response.ok ? (response.json() as Promise<any>) : null))
    .then(json => normalizeManifest(json))
    .catch(() => null)
  manifestCache.set(url, promise)
  return promise
}

/** Categories available for one geometry — point picker never lists line/polygon sources. */
export function groupsForGeometry(
  manifest: SymbolManifest | null | undefined,
  geometry: SymbolGeometry,
): SymbolManifestGroup[] {
  return manifest?.geometries[geometry]?.groups ?? []
}

/** Symbols of one category, strictly scoped to the geometry being edited. */
export function symbolsForGroup(
  manifest: SymbolManifest | null | undefined,
  geometry: SymbolGeometry,
  groupId: string,
): SymbolManifestEntry[] {
  if (!manifest || !groupId) return []
  return manifest.symbols.filter(entry => entry.geometry === geometry && entry.group === groupId)
}

export function geometryTitleOf(manifest: SymbolManifest | null | undefined, geometry: SymbolGeometry): string {
  return manifest?.geometries[geometry]?.title ?? GEOMETRY_TITLE[geometry]
}

/** Extract the bare CIM definition from either a reference wrapper or a bare symbol. */
function bareCimOf(json: any): any | null {
  if (!json || typeof json !== 'object') return null
  const bare = json.type === 'CIMSymbolReference' ? json.symbol : json
  return bare && typeof bare === 'object' ? bare : null
}

type RGB = [number, number, number]

function parseHexColor(value?: string): RGB | null {
  if (!value || typeof value !== 'string') return null
  const match = value.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!match) return null
  let hex = match[1] ?? ''
  if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('')
  const num = Number.parseInt(hex, 16)
  if (Number.isNaN(num)) return null
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255]
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6
  else if (max === gn) h = ((bn - rn) / d + 2) / 6
  else h = ((rn - gn) / d + 4) / 6
  return [h * 360, s, l]
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const hue = ((((h % 360) + 360) % 360) / 360)
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const channel = (t: number) => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  return [
    Math.round(channel(hue + 1 / 3) * 255),
    Math.round(channel(hue) * 255),
    Math.round(channel(hue - 1 / 3) * 255),
  ]
}

/** True when any color / transparency / geometry override is present. */
export function hasCimStyleOverrides(overrides?: GeoCimStyleOverrides | null): boolean {
  if (!overrides) return false
  return Boolean(
    overrides.color ||
      overrides.fill ||
      overrides.stroke ||
      typeof overrides.fillTransparency === 'number' ||
      typeof overrides.strokeTransparency === 'number' ||
      typeof overrides.markerTransparency === 'number' ||
      typeof overrides.strokeWidth === 'number' ||
      typeof overrides.markerSize === 'number' ||
      typeof overrides.markerRotation === 'number' ||
      overrides.markerPlacement ||
      overrides.anchorPoint ||
      overrides.flatColor ||
      typeof overrides.alphaScale === 'number',
  )
}

/**
 * 3×3 锚点 → CIMVectorMarker.anchorPoint（Relative 单位）。
 * 相对标记框中心：x 向右为正，y 向上为正（CIM 坐标系）。
 */
const ANCHOR_POINT: Record<string, { x: number; y: number }> = {
  'above-left': { x: -0.5, y: 0.5 },
  'above-center': { x: 0, y: 0.5 },
  'above-right': { x: 0.5, y: 0.5 },
  'center-left': { x: -0.5, y: 0 },
  'center-center': { x: 0, y: 0 },
  'center-right': { x: 0.5, y: 0 },
  'below-left': { x: -0.5, y: -0.5 },
  'below-center': { x: 0, y: -0.5 },
  'below-right': { x: 0.5, y: -0.5 },
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** UI 透明度（0 = 不透明）→ CIM alpha（255 = 不透明）。 */
function transparencyAlpha(transparency: number): number {
  return Math.round(255 * (1 - clampNumber(transparency, 0, 100) / 100))
}

interface CollectedColorLayer {
  layer: any
  kind: 'fill' | 'stroke'
  /** True when the layer sits inside a CIMVectorMarker's markerGraphics. */
  inMarker: boolean
}

function collectColorLayers(root: any): CollectedColorLayer[] {
  const found: CollectedColorLayer[] = []
  const seen = new Set<any>()
  const visit = (node: any, inMarker: boolean) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
      node.forEach(item => visit(item, inMarker))
      return
    }
    if (node.type === 'CIMSolidFill' && Array.isArray(node.color)) {
      found.push({ layer: node, kind: 'fill', inMarker })
    } else if (node.type === 'CIMSolidStroke' && Array.isArray(node.color)) {
      found.push({ layer: node, kind: 'stroke', inMarker })
    }
    const childInMarker = inMarker || node.type === 'CIMVectorMarker'
    for (const value of Object.values(node)) visit(value, childInMarker)
  }
  visit(root, false)
  return found
}

function collectVectorMarkers(root: any): any[] {
  const found: any[] = []
  const seen = new Set<any>()
  const visit = (node: any) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (node.type === 'CIMVectorMarker') found.push(node)
    for (const value of Object.values(node)) visit(value)
  }
  visit(root)
  return found
}

/**
 * Apply user style overrides onto a bare CIM definition.
 * - `color` hue/saturation-shifts every layer from its dominant anchor
 *   (white / black stay neutral, grayscale art gets tinted) — 矢量标记颜色
 * - `fill` / `stroke` replace those layers flatly while preserving alpha
 * - `*Transparency` (0 = opaque) rewrite alpha on the matching layers
 * - `strokeWidth` sets CIMSolidStroke.width; `markerSize` / `markerRotation`
 *   set CIMVectorMarker.size / rotation; `markerPlacement` switches the
 *   inside-polygon grid between Fixed and Random.
 */
function recolorCim(bare: any, overrides: GeoCimStyleOverrides): any {
  if (!hasCimStyleOverrides(overrides)) return bare
  const main = parseHexColor(overrides.color)
  const fill = parseHexColor(overrides.fill)
  const stroke = parseHexColor(overrides.stroke)
  const cim = JSON.parse(JSON.stringify(bare))
  const layers = collectColorLayers(cim)

  if (main) {
    const [targetH, targetS] = rgbToHsl(main[0], main[1], main[2])
    let anchorH = 0
    let anchorS = 1
    let bestS = 0
    for (const { layer } of layers) {
      const [h, s] = rgbToHsl(layer.color[0] ?? 0, layer.color[1] ?? 0, layer.color[2] ?? 0)
      if (s > bestS) {
        bestS = s
        anchorH = h
        anchorS = s
      }
    }
    // 黑白线稿没有色相锚点：以目标色相为基准整体着色（纯白/纯黑在 HSL 中保持不变）。
    if (bestS <= 0.004) {
      anchorH = 0
      anchorS = 1
    }
    const shift = targetH - anchorH
    const scale = targetS / Math.max(anchorS, 0.004)
    for (const { layer } of layers) {
      const [r, g, b] = layer.color
      const [h, s, l] = rgbToHsl(r, g, b)
      const alpha = typeof layer.color[3] === 'number' ? layer.color[3] : 255
      if (s <= 0.004) {
        if (l <= 0.004 || l >= 0.996) continue // 纯黑 / 纯白保持中性
        const [nr, ng, nb] = hslToRgb(targetH, targetS, l)
        layer.color = [nr, ng, nb, alpha]
        continue
      }
      const nextS = clampNumber(s * scale, 0, 1)
      const [nr, ng, nb] = hslToRgb(h + shift, nextS, l)
      layer.color = [nr, ng, nb, alpha]
    }
  }

  for (const { layer, kind } of layers) {
    const target = kind === 'fill' ? fill : stroke
    if (!target) continue
    const alpha = typeof layer.color[3] === 'number' ? layer.color[3] : 255
    layer.color = [target[0], target[1], target[2], alpha]
  }

  // 分类/分级渲染：把符号主色整体替换为类颜色，纯白/纯黑留白保持中性。
  const flat = parseHexColor(overrides.flatColor)
  if (flat) {
    for (const { layer } of layers) {
      const [r, g, b] = layer.color
      const [, s, l] = rgbToHsl(r, g, b)
      if (s <= 0.004 && (l <= 0.02 || l >= 0.98)) continue
      const alpha = typeof layer.color[3] === 'number' ? layer.color[3] : 255
      layer.color = [flat[0], flat[1], flat[2], alpha]
    }
  }

  const fillT = typeof overrides.fillTransparency === 'number' ? overrides.fillTransparency : undefined
  const strokeT = typeof overrides.strokeTransparency === 'number' ? overrides.strokeTransparency : undefined
  const markerT = typeof overrides.markerTransparency === 'number' ? overrides.markerTransparency : undefined
  if (fillT !== undefined || strokeT !== undefined || markerT !== undefined) {
    for (const { layer, kind, inMarker } of layers) {
      const rgba = layer.color
      let alpha = typeof rgba[3] === 'number' ? rgba[3] : 255
      if (inMarker && markerT !== undefined) alpha = transparencyAlpha(markerT)
      if (kind === 'fill' && fillT !== undefined) alpha = transparencyAlpha(fillT)
      if (kind === 'stroke' && strokeT !== undefined) alpha = transparencyAlpha(strokeT)
      layer.color = [rgba[0], rgba[1], rgba[2], alpha]
    }
  }

  // 整体不透明度倍率（GeoRendererSpec.opacity）：在 cimColors 各透明度覆盖之后对最终 alpha 相乘，
  // 不改 RGB、不覆盖 cimColors 里保存的透明度参数，恢复 1 时自动还原原有 cimColors 透明度。
  if (typeof overrides.alphaScale === 'number') {
    const scale = clampNumber(overrides.alphaScale, 0, 1)
    for (const { layer } of layers) {
      const rgba = layer.color
      const baseAlpha = typeof rgba[3] === 'number' ? rgba[3] : 255
      layer.color = [rgba[0], rgba[1], rgba[2], Math.round(clampNumber(baseAlpha * scale, 0, 255))]
    }
  }

  if (typeof overrides.strokeWidth === 'number') {
    const width = clampNumber(overrides.strokeWidth, 0.1, 20)
    for (const { layer, kind } of layers) {
      if (kind === 'stroke') layer.width = width
    }
  }

  const markers = collectVectorMarkers(cim)
  // 点符号锚点：只作用于 CIMPointSymbol 的标记层；面填充图案的标记不使用锚点。
  const anchor = overrides.anchorPoint ? ANCHOR_POINT[overrides.anchorPoint] : undefined
  if (anchor && cim.type === 'CIMPointSymbol') {
    for (const marker of markers) {
      marker.anchorPoint = { x: anchor.x, y: anchor.y, unit: 'Points' }
      marker.anchorPointUnits = 'Relative'
    }
  }
  for (const marker of markers) {
    if (typeof overrides.markerSize === 'number') {
      marker.size = clampNumber(overrides.markerSize, 1, 256)
    }
    if (typeof overrides.markerRotation === 'number') {
      marker.rotation = ((overrides.markerRotation % 360) + 360) % 360
    }
    if (overrides.markerPlacement) {
      const placement = marker.markerPlacement
      if (placement && placement.type === 'CIMMarkerPlacementInsidePolygon') {
        const random = overrides.markerPlacement === 'random'
        placement.gridType = random ? 'Random' : 'Fixed'
        placement.randomness = random ? 100 : 0
        if (random) {
          if (typeof placement.seed !== 'number') placement.seed = 7
        } else {
          delete placement.seed
        }
      }
    }
  }
  return cim
}

/**
 * Load one CIM symbol and turn it into an ArcGIS CIMSymbol instance.
 *
 * `ref.src` is stored relative to the symbols root (e.g. `cim/polygon/diagonal.json`),
 * so the URL must carry the `/symbols/` segment — resolving it against
 * `assetsBase` alone yields `/assets/cim/...` and silently 404s (dev servers
 * answer unknown paths with HTML, which also breaks `response.json()`).
 *
 * The JSON is a bare CIM definition; `fromJSON` expects a CIMSymbolReference
 * wrapper, otherwise the renderer receives an empty symbol.
 *
 * When `geometry` is given, the CIM type is validated against the layer geometry
 * (point → CIMPointSymbol, line → CIMLineSymbol, polygon → CIMPolygonSymbol)
 * and a mismatch resolves to null instead of drawing nothing.
 *
 * `overrides` restyles the symbol (colors / transparency / stroke width /
 * marker size, rotation, placement) after the style panel returns from the
 * gallery; the original JSON is cached untouched.
 */
export function loadCimSymbol(
  arcgis: ArcgisModule,
  assetsBase: string,
  ref: GeoCimSymbolRef,
  geometry?: SymbolGeometry,
  overrides?: GeoCimStyleOverrides,
): Promise<any | null> {
  const url = `${symbolRootOf(assetsBase)}/${ref.src.replace(/^\/+/, '')}`
  let jsonPromise = symbolJsonCache.get(url)
  if (!jsonPromise) {
    jsonPromise = fetch(url)
      .then(response => (response.ok ? response.json() : null))
      .catch(() => null)
    symbolJsonCache.set(url, jsonPromise)
  }
  const hasOverrides = hasCimStyleOverrides(overrides)
  const matchesGeometry = (json: any): boolean => {
    const bare = bareCimOf(json)
    if (!bare) return false
    if (geometry && bare.type !== CIM_TYPE_OF_GEOMETRY[geometry]) return false
    return true
  }
  const build = (json: any): any => {
    const bare = bareCimOf(json)
    if (!bare) return null
    const styled = hasOverrides ? recolorCim(bare, overrides ?? {}) : bare
    return arcgis.CIMSymbol.fromJSON({ type: 'CIMSymbolReference', symbol: styled })
  }

  if (hasOverrides) {
    return jsonPromise.then(json => (matchesGeometry(json) ? build(json) : null)).catch(() => null)
  }

  let symbolPromise = symbolCache.get(url)
  if (!symbolPromise) {
    symbolPromise = jsonPromise
      .then(json => {
        const bare = bareCimOf(json)
        if (!bare) return null
        return arcgis.CIMSymbol.fromJSON({ type: 'CIMSymbolReference', symbol: bare })
      })
      .catch(() => null)
    symbolCache.set(url, symbolPromise)
  }
  return Promise.all([jsonPromise, symbolPromise]).then(([json, symbol]) => {
    if (!symbol || !matchesGeometry(json)) return null
    return symbol
  })
}

/**
 * Render a symbol thumbnail into an HTMLElement for the gallery grid/list.
 * Falls back to null if the SDK preview is unavailable.
 *
 * 注意 ArcGIS renderPreviewHTML 的坑：对 CIM 符号传入大尺寸正方形 size（或 maxSize /
 * allowScalingUp）会按画布尺寸放大线宽与 envelope，dashTemplate 随线宽成比例放大后
 * 虚线会被拉成一团实心圆/粗块（甚至空白裁切），点/面符号也会变成局部放大图。
 * 因此：
 * - 线符号使用「宽扁」预览框（默认 36pt×12pt，约 48×16px 位图），让虚线按原始笔划宽度横向铺开，
 *   位图宽度接近显示宽度，CSS 无需大幅压缩，线宽与虚线间隔保持清晰可辨；
 * - 点 / 面符号不传 size 参数，按符号自然预览尺寸出图，交给 CSS 原尺寸显示，避免放大模糊。
 */
const THUMB_LINE_WIDTH_PT = 48
const THUMB_LINE_HEIGHT_PT = 18

function isLineSymbolForThumb(symbol: any): boolean {
  if (!symbol) return false
  if (symbol.type === 'simple-line') return true
  if (symbol.type === 'cim') {
    const cimType = symbol.data?.symbol?.type ?? symbol.data?.type
    return cimType === 'CIMLineSymbol'
  }
  return false
}

export async function renderSymbolThumb(
  arcgis: ArcgisModule,
  symbol: any,
  size = 28,
): Promise<HTMLElement | null> {
  try {
    const lineLike = isLineSymbolForThumb(symbol)
    const options = lineLike
      ? { size: { width: THUMB_LINE_WIDTH_PT, height: THUMB_LINE_HEIGHT_PT } }
      : undefined
    const el =
      options === undefined
        ? await arcgis.symbolUtils.renderPreviewHTML(symbol)
        : await arcgis.symbolUtils.renderPreviewHTML(symbol, options as any)
    if (!el) return null
    // renderPreviewHTML 返回 <img width=.. height=..>；清掉属性让 CSS 控制显示尺寸。
    el.querySelectorAll?.('img').forEach((img: HTMLImageElement) => {
      img.removeAttribute('width')
      img.removeAttribute('height')
    })
    if (el.tagName === 'IMG') {
      ;(el as HTMLImageElement).removeAttribute('width')
      ;(el as HTMLImageElement).removeAttribute('height')
    }
    return el
  } catch {
    return null
  }
}

/** Serialize a rendered thumbnail element to HTML so React can re-mount it. */
export async function renderSymbolThumbHTML(
  arcgis: ArcgisModule,
  symbol: any,
  size = 28,
): Promise<string> {
  const el = await renderSymbolThumb(arcgis, symbol, size)
  return el ? el.outerHTML : ''
}
