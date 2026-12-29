import type { GeoClassSymbolTarget, GeoRendererSpec, GeoSymbolSpec } from '@shared/types'
import { uniqueValueKey } from './legendModel'

type ClassRendererSpec = Extract<GeoRendererSpec, { type: 'unique-value' | 'class-breaks' }>

/** 仅当渲染器是分类/分级时返回其类型，便于调用方收敛分支。 */
export function isClassRenderer(
  renderer: GeoRendererSpec | undefined,
): renderer is ClassRendererSpec {
  return renderer?.type === 'unique-value' || renderer?.type === 'class-breaks'
}

/**
 * 读取某个类别自己的符号覆盖。
 * 未单独设置时返回 undefined（表示沿用渲染器共用 symbol，而不是“无符号”）。
 */
export function classSymbolOverrideOf(
  renderer: GeoRendererSpec | undefined,
  target: GeoClassSymbolTarget,
): GeoSymbolSpec | undefined {
  if (!renderer) return undefined
  if (target.kind === 'unique' && renderer.type === 'unique-value') {
    const key = uniqueValueKey(target.value)
    return (renderer.values ?? []).find(v => uniqueValueKey(v.value) === key)?.symbol
  }
  if (target.kind === 'break' && renderer.type === 'class-breaks') {
    return renderer.classBreakInfos?.[target.index]?.symbol
  }
  return undefined
}

/**
 * 某个类别最终生效的符号：有专属覆盖时整份使用覆盖（不再与共用 symbol 混合，
 * 这样“更换符号”选出的干净 CIM 引用不会带上旧的内置样式残留）；否则回退共用 symbol。
 */
export function classSymbolOf(
  renderer: GeoRendererSpec | undefined,
  target: GeoClassSymbolTarget,
): GeoSymbolSpec | undefined {
  if (!isClassRenderer(renderer)) return undefined
  return classSymbolOverrideOf(renderer, target) ?? renderer.symbol
}

/**
 * 不可变更新某个类别的符号覆盖：
 * updater 返回 GeoSymbolSpec 表示写入/替换该类别覆盖，返回 undefined 表示清除覆盖、恢复共用样式。
 * 目标类别不存在或更新后无实际变化时返回 null。颜色仍由各类别自身的 color 决定。
 */
export function updateClassSymbol(
  renderer: ClassRendererSpec,
  target: GeoClassSymbolTarget,
  updater: (override: GeoSymbolSpec | undefined, shared: GeoSymbolSpec | undefined) => GeoSymbolSpec | undefined,
): GeoRendererSpec | null {
  if (target.kind === 'unique') {
    if (renderer.type !== 'unique-value') return null
    const values = renderer.values ?? []
    const key = uniqueValueKey(target.value)
    const index = values.findIndex(v => uniqueValueKey(v.value) === key)
    if (index < 0) return null
    const entry = values[index]!
    const nextOverride = updater(entry.symbol, renderer.symbol)
    const nextEntry = { ...entry }
    if (nextOverride === undefined) delete nextEntry.symbol
    else nextEntry.symbol = nextOverride
    const nextValues = values.slice()
    nextValues[index] = nextEntry
    return { ...renderer, values: nextValues }
  }
  if (renderer.type !== 'class-breaks') return null
  const infos = renderer.classBreakInfos
  if (!infos) return null
  const info = infos[target.index]
  if (!info) return null
  const nextOverride = updater(info.symbol, renderer.symbol)
  const nextInfo = { ...info }
  if (nextOverride === undefined) delete nextInfo.symbol
  else nextInfo.symbol = nextOverride
  const nextInfos = infos.slice()
  nextInfos[target.index] = nextInfo
  return { ...renderer, classBreakInfos: nextInfos }
}
