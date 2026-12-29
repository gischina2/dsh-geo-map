import type { GeoClassSymbolTarget, GeoCimStyleOverrides, GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import type { SymbolGeometry, SymbolManifestEntry } from './symbols'
import { updateClassSymbol } from './classSymbols'

/**
 * 符号库选择与单一符号（位置/不映射字段）模式下 CIM 符号与智能制图样式选项的同步纯函数。
 * 不依赖 React / ArcGIS，便于单测与 MapPanel 复用。
 */

/** 单一符号模式下样式选项可下发的局部参数补丁。 */
export interface CimLocationOptionPatch {
  color?: string
  opacity?: number
  /** 点符号大小（px） */
  baseSize?: number
  /** 线符号宽度（px） */
  baseWidth?: number
  outlineColor?: string
  outlineWidth?: number
  /** 内置点形状 / 面填充样式：显式修改时切回内置符号 */
  marker?: NonNullable<GeoSymbolSpec['marker']>
  fill?: NonNullable<GeoSymbolSpec['fill']>
}

function isNeutralHex(hex?: string): boolean {
  if (!hex) return false
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return false
  const n = Number.parseInt(m[1]!, 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const saturation = max === 0 ? 0 : (max - min) / max
  return saturation < 0.12 || min > 235
}

/** 选符号后给面板回显用的主色（不用于 CIM 平铺覆盖，仅作色块与颜色选择器回显）。 */
export function displayColorForEntry(
  entry: Pick<SymbolManifestEntry, 'fillColor' | 'strokeColor'>,
  fallback?: string,
): string {
  if (entry.fillColor && !isNeutralHex(entry.fillColor)) return entry.fillColor
  if (entry.strokeColor && !isNeutralHex(entry.strokeColor)) return entry.strokeColor
  return fallback ?? entry.fillColor ?? entry.strokeColor ?? '#0f766e'
}

/**
 * 从符号库选定符号后构造新的 GeoRendererSpec：
 * - 单一符号（simple / 空）：返回干净的 simple + cimRef，保留原 renderer 不透明度；
 *   不带旧的 cimColors / 轮廓 / 内置大小覆盖，让地图直接呈现所选 CIM 符号的原生外观，
 *   与「当前符号」缩略图预览（只按 cimColors 渲染）保持一致。
 *   symbol.size / symbol.width 仅写入符号自身默认尺寸用于样式选项回显，applyRenderer 不会用它们覆盖 CIM。
 * - 分类/分级（unique-value / class-breaks）：替换共用基础符号为干净的 CIM 引用（不带旧内置 size/outlineWidth 等残留），
 *   并清掉旧 cimColors，保留字段、类别配色与 unifiedColor 开关。
 * - 传入 target（从某一类的“修改样式 → 更换符号”进入）时，只给该类别写入专属的干净 CIM 引用作为符号覆盖，
 *   渲染器共用 symbol 与其他类别保持不变；类别颜色仍由自身 color 决定。
 */
export function buildRendererWithCimSelection(
  entry: Pick<SymbolManifestEntry, 'src' | 'id' | 'title' | 'geometry' | 'fillColor' | 'strokeColor' | 'markerSize' | 'outlineWidth'>,
  existing: GeoRendererSpec | undefined,
  geometry: SymbolGeometry,
  target?: GeoClassSymbolTarget,
): GeoRendererSpec {
  const cimRef = {
    src: entry.src,
    id: entry.id,
    title: entry.title,
    geometry: entry.geometry,
  }
  if (existing && (existing.type === 'unique-value' || existing.type === 'class-breaks')) {
    if (target) {
      // 单类别换符号必须命中目标类别；若类别已不存在（例如期间重算/改名）则保持原样，
      // 绝不回退去替换共用 symbol，否则又会“改一个类别变成改全部”。
      return updateClassSymbol(existing, target, () => ({ cimRef })) ?? existing
    }
    return {
      ...existing,
      symbol: { cimRef },
    }
  }

  const previousColor = existing && existing.type === 'simple' ? existing.color : undefined
  const previousOpacity = existing && existing.type === 'simple' ? existing.opacity : undefined
  const symbol: GeoSymbolSpec = {
    cimRef,
    ...(geometry === 'point' && typeof entry.markerSize === 'number' ? { size: entry.markerSize } : {}),
    ...(geometry === 'line' && typeof entry.outlineWidth === 'number' ? { width: entry.outlineWidth } : {}),
  }
  return {
    type: 'simple',
    color: displayColorForEntry(entry, previousColor),
    symbol,
    ...(previousOpacity === undefined ? {} : { opacity: previousOpacity }),
  }
}

/**
 * 单一符号（simple）模式下 CIM 符号的简单渲染覆盖参数：
 * 透传用户在 CIM 细调面板或样式选项中明确写入的 cimColors，并附带 renderer.opacity 对应的 alphaScale
 * （与各颜色层最终 alpha 相乘，不改 RGB、不写入 symbol.cimColors）。
 * 不套用内置符号的 size / outlineColor / outlineWidth，也不把 spec.color 作为 flatColor 平铺覆盖，
 * 否则多色/白描边图标会被压成纯色圆点。
 */
export function simpleCimOverridesOf(symbol?: GeoSymbolSpec, opacity?: number): GeoCimStyleOverrides {
  return {
    ...(symbol?.cimColors ?? {}),
    ...(typeof opacity === 'number' && opacity < 1 ? { alphaScale: opacity } : {}),
  }
}

/**
 * 单一符号模式下调整「样式选项」时同步到当前 CIM 符号：
 * - 只修改本次 patch 涉及的字段（如只调透明度不会顺带重设颜色/大小/轮廓）；
 * - 颜色写入 cimColors.color（主色重着色、保留明暗与白色细节），大小/线宽与轮廓同步到 cimColors 对应项，
 *   保证上方样式选项与下方 CIM 细调面板互相回显一致、互不覆盖；
 * - 用户显式修改内置「形状 / 填充样式 / 线型」时，切回对应的非 CIM 简单符号（返回非 CIM renderer）。
 */
export function patchCimLocationRenderer(
  renderer: GeoRendererSpec,
  patch: CimLocationOptionPatch,
  geometry: SymbolGeometry,
): GeoRendererSpec | undefined {
  if (renderer.type !== 'simple' || !renderer.symbol?.cimRef) return undefined
  const prevSymbol = renderer.symbol
  const cimRef = prevSymbol.cimRef
  const prevColor = prevSymbol.cimColors?.color ?? renderer.color ?? '#0f766e'
  const opacity = patch.opacity ?? renderer.opacity

  if (patch.marker !== undefined || patch.fill !== undefined) {
    // 显式选择内置形状/填充：脱离 CIM 引用，改用内置简单符号。
    return {
      type: 'simple',
      color: patch.color ?? prevColor,
      symbol: {
        ...(geometry === 'point'
          ? {
              marker: patch.marker ?? prevSymbol.marker ?? 'circle',
              size: patch.baseSize ?? prevSymbol.size ?? 10,
            }
          : geometry === 'polygon'
            ? { fill: patch.fill ?? prevSymbol.fill ?? 'solid' }
            : { line: prevSymbol.line ?? 'solid' }),
        ...(patch.outlineColor !== undefined || prevSymbol.outlineColor !== undefined
          ? { outlineColor: patch.outlineColor ?? prevSymbol.outlineColor }
          : {}),
        outlineWidth: patch.outlineWidth ?? prevSymbol.outlineWidth ?? 1,
      },
      ...(opacity === undefined ? {} : { opacity }),
    }
  }

  const cimColors: GeoCimStyleOverrides = { ...(prevSymbol.cimColors ?? {}) }
  const symbol: GeoSymbolSpec = { ...prevSymbol, cimRef }
  delete symbol.url
  let color = patch.color ?? renderer.color

  if (patch.color !== undefined) {
    cimColors.color = patch.color
  }
  if (patch.baseSize !== undefined && geometry === 'point') {
    symbol.size = patch.baseSize
    cimColors.markerSize = patch.baseSize
  }
  if (patch.baseWidth !== undefined && geometry === 'line') {
    symbol.width = patch.baseWidth
    cimColors.strokeWidth = patch.baseWidth
  }
  if (patch.outlineColor !== undefined) {
    symbol.outlineColor = patch.outlineColor
    cimColors.stroke = patch.outlineColor
  }
  if (patch.outlineWidth !== undefined) {
    symbol.outlineWidth = patch.outlineWidth
    cimColors.strokeWidth = patch.outlineWidth
  }
  if (Object.keys(cimColors).length > 0) symbol.cimColors = cimColors
  else delete symbol.cimColors
  if (!color && patch.color === undefined) color = renderer.color

  return {
    type: 'simple',
    ...(color === undefined ? {} : { color }),
    symbol,
    ...(opacity === undefined ? {} : { opacity }),
  }
}
