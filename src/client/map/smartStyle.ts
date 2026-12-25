import type { GeoRendererSpec } from '@shared/types'
import {
  buildSmartStats,
  computeSmartSpecForLayer,
  computeSmartSpecFromSample,
  type SmartApplyOptions,
  type SmartStyleMethod,
  type SmartStyleResult,
  type SmartStyleStats,
} from './smartApply'

/**
 * 兼容薄封装：历史导入路径保留导出，算法已全部委托到 ./smartApply（与面板智能制图完全同源）。
 * 新代码请直接导入 `computeSmartSpecFromSample` / `computeSmartSpecForLayer`。
 */

export type { SmartStyleMethod, SmartStyleStats, SmartStyleResult } from './smartApply'
export { formatSmartNumber } from './smartApply'

/** 历史导出保留（classic 色板）；新分类配色统一使用 lineSmartStyle 的 LINE_UNIQUE_PALETTES。 */
export const SMART_PALETTE = [
  '#2dd4bf',
  '#38bdf8',
  '#818cf8',
  '#f472b6',
  '#fb923c',
  '#facc15',
  '#a3e635',
  '#f87171',
]

export interface SmartStyleOptions {
  method?: SmartStyleMethod
  classes?: number
}

/** 纯函数兼容入口：委托共享内核（geometryType 默认按点符号处理，仅影响点/线符号基础形状）。 */
export function buildSmartRenderer(
  field: string,
  rawValues: unknown[],
  options: SmartStyleOptions & { geometryType?: string } = {},
): SmartStyleResult {
  const params: SmartApplyOptions = { ...options, field }
  const renderer: GeoRendererSpec = computeSmartSpecFromSample({
    geometryType: options.geometryType ?? 'point',
    field,
    rawValues,
    params,
  })
  const stats: SmartStyleStats = buildSmartStats(field, rawValues, renderer)
  return { renderer, stats }
}

/** 图层抽样 + 智能制图兼容入口：委托共享内核（抽样上限 10000，与面板一致）。 */
export async function computeSmartStyle(
  layer: any,
  field: string,
  options: SmartStyleOptions = {},
): Promise<SmartStyleResult> {
  if (!field) throw new Error('缺少字段名')
  const result = await computeSmartSpecForLayer(layer, { ...options, field })
  return { renderer: result.renderer, stats: result.stats, rawValues: result.rawValues, resolvedTemplate: result.resolvedTemplate }
}
