import type { GeoRendererSpec } from '@shared/types'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Field-driven smart mapping shared by the panel button and the geo_smart_style
 * chat tool. Both entries call `computeSmartStyle`, so the same field + options
 * always produce the same renderer and statistics (双入口一致性).
 */

/** 字段驱动智能制图的分类色板（与深色/浅色主题都可读）。 */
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

/** 类别字段唯一值默认最多展示的类别数（与面板一致）。 */
const DEFAULT_UNIQUE_LIMIT = 8
/** 等间距分级默认级数。 */
const DEFAULT_BREAKS = 5
const MIN_BREAKS = 2
const MAX_BREAKS = 9
/** 面板与工具共用的抽样上限：足够代表分布，又不会让大图层等待过久。 */
const SAMPLE_LIMIT = 2000

export type SmartStyleMethod = 'auto' | 'unique' | 'class-breaks'
export type SmartRendererMethod = 'unique-value' | 'class-breaks'

export interface SmartStyleOptions {
  method?: SmartStyleMethod
  /** 分级数（2..9），仅 class-breaks / 数值字段 auto 生效。 */
  classes?: number
}

export interface SmartStyleStats {
  field: string
  /** numeric：全部有效取值为有限数字；categorical：其余情况。 */
  kind: 'numeric' | 'categorical'
  /** 抽样查询返回的要素数。 */
  sampled: number
  /** 去空后的有效取值数。 */
  valid: number
  /** 实际采用的渲染方式。 */
  method: SmartRendererMethod
  numeric?: { min: number; max: number; mean: number; classes: number }
  categorical?: { distinct: number; limit: number; top: Array<{ value: string; count: number }> }
}

export interface SmartStyleResult {
  renderer: GeoRendererSpec
  stats: SmartStyleStats
}

export function formatSmartNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  const abs = Math.abs(value)
  if (abs >= 1000) return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
  if (abs >= 1) return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return value.toPrecision(2)
}

function clampBreaks(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_BREAKS
  return Math.max(MIN_BREAKS, Math.min(MAX_BREAKS, Math.round(value)))
}

function uniqueValueRenderer(
  field: string,
  entries: Array<{ value: string; count: number }>,
  distinct: number,
): { renderer: GeoRendererSpec; stats: SmartStyleStats } {
  const top = entries.slice(0, DEFAULT_UNIQUE_LIMIT)
  return {
    renderer: {
      type: 'unique-value',
      field,
      values: top.map((entry, index) => ({
        value: entry.value,
        color: SMART_PALETTE[index % SMART_PALETTE.length]!,
        label: entry.value,
      })),
    },
    stats: {
      field,
      kind: 'categorical',
      sampled: 0,
      valid: 0,
      method: 'unique-value',
      categorical: { distinct, limit: DEFAULT_UNIQUE_LIMIT, top: entries },
    },
  }
}

/**
 * Pure decision step: values → renderer + stats. Separated from the ArcGIS
 * query so it can be unit-tested and reused without a map.
 */
export function buildSmartRenderer(
  field: string,
  rawValues: unknown[],
  options: SmartStyleOptions = {},
): SmartStyleResult {
  const values = rawValues.filter(value => value !== null && value !== undefined && value !== '')
  const sampled = rawValues.length
  if (values.length === 0) {
    throw new Error(`字段「${field}」没有可用取值，无法生成样式`)
  }
  const numeric = values.every(value => typeof value === 'number' && Number.isFinite(value))
  const method: SmartRendererMethod =
    options.method === 'unique'
      ? 'unique-value'
      : options.method === 'class-breaks'
        ? 'class-breaks'
        : numeric
          ? 'class-breaks'
          : 'unique-value'

  if (method === 'class-breaks') {
    if (!numeric) throw new Error(`字段「${field}」不是数值字段，无法分级`)
    const nums = values as number[]
    const count = clampBreaks(options.classes)
    const min = Math.min(...nums)
    const max = Math.max(...nums)
    const mean = nums.reduce((sum, value) => sum + value, 0) / nums.length
    const span = max - min || 1
    const classBreakInfos = Array.from({ length: count }, (_, index) => {
      const lo = min + (span * index) / count
      const hi = index === count - 1 ? max : min + (span * (index + 1)) / count
      return {
        min: lo,
        max: hi,
        color: SMART_PALETTE[index % SMART_PALETTE.length]!,
        label: `${formatSmartNumber(lo)} - ${formatSmartNumber(hi)}`,
      }
    })
    return {
      renderer: { type: 'class-breaks', field, classBreakInfos },
      stats: {
        field,
        kind: 'numeric',
        sampled,
        valid: values.length,
        method: 'class-breaks',
        numeric: { min, max, mean, classes: count },
      },
    }
  }

  const counts = new Map<string, number>()
  for (const value of values) {
    const key = String(value)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const entries = [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
  const built = uniqueValueRenderer(field, entries, entries.length)
  built.stats.sampled = sampled
  built.stats.valid = values.length
  return built
}

/** Query the feature layer (sample) and derive the smart-mapping renderer. */
export async function computeSmartStyle(
  layer: any,
  field: string,
  options: SmartStyleOptions = {},
): Promise<SmartStyleResult> {
  if (!field) throw new Error('缺少字段名')
  if (typeof layer?.queryFeatures !== 'function') {
    throw new Error('当前图层不支持字段查询，无法生成样式')
  }
  try {
    await layer.load?.()
  } catch {
    // A service may still answer queries even when metadata loading reports an issue.
  }
  const fields: any[] = Array.isArray(layer?.fields) ? layer.fields : []
  if (fields.length > 0 && !fields.some(item => item?.name === field)) {
    throw new Error(`图层不存在字段「${field}」`)
  }
  // 抽样足够代表性即可；全量查询大图层会带来不必要的等待。
  const result = await layer.queryFeatures({
    where: '1=1',
    outFields: [field],
    returnGeometry: false,
    num: SAMPLE_LIMIT,
  })
  const features: any[] = result?.features ?? []
  const rawValues = features.map(feature => feature?.attributes?.[field])
  return buildSmartRenderer(field, rawValues, options)
}
