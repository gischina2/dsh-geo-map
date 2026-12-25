import type { GeoRendererSpec, GeoVisualVariableOptions } from '@shared/types'

/**
 * 智能制图模板推荐目录与多变量纯函数构建辅助。
 * 规则：几何类型 × 已选属性顺序与类型（numeric / categorical / date / expr）→ 有序模板卡片（第一张为默认）。
 * 本模块不依赖 React / ArcGIS，供面板卡片、geo_smart_style 内核与 Node 单测共用。
 */

export type AttributeKind = 'numeric' | 'categorical' | 'date' | 'expr'
export type TemplateGeometry = 'point' | 'line' | 'polygon' | string

export type SmartTemplateId =
  | 'location'
  | 'color'
  | 'size'
  | 'unique'
  | 'heatmap'
  | 'dot-density'
  | 'color-size'
  | 'unique-size'

export interface TemplateCardInfo {
  id: SmartTemplateId
  title: string
}

export const SMART_TEMPLATE_TITLES: Record<SmartTemplateId, string> = {
  location: '位置(单一符号)',
  color: '计数和数量(颜色)',
  size: '计数和数量(大小)',
  unique: '类型(唯一值符号)',
  heatmap: '热点图',
  'dot-density': '点密度',
  'color-size': '颜色和大小',
  'unique-size': '类型和大小',
}

export const ALL_SMART_TEMPLATES: readonly SmartTemplateId[] = [
  'location', 'color', 'size', 'unique', 'heatmap', 'dot-density', 'color-size', 'unique-size',
]

export function isSmartTemplateId(value?: string): value is SmartTemplateId {
  return Boolean(value && (ALL_SMART_TEMPLATES as readonly string[]).includes(value))
}

export function normalizeTemplateGeometry(geometry?: string): 'point' | 'line' | 'polygon' {
  if (geometry === 'polyline' || geometry === 'line') return 'line'
  if (geometry === 'polygon' || geometry === 'multipolygon') return 'polygon'
  return 'point'
}

function kindOfAttr(attr: AttributeKind | { kind: AttributeKind }): AttributeKind {
  return typeof attr === 'string' ? attr : attr.kind
}

function card(id: SmartTemplateId): TemplateCardInfo {
  return { id, title: SMART_TEMPLATE_TITLES[id] }
}

/**
 * 推荐有序模板卡片列表（首项为默认模板）：
 * - 0 属性：点 location + heatmap；线/面仅 location。
 * - 1 数值（含表达式 expr）：点/线 color、size、location、unique；面 color、location、unique（数值型不再推荐点密度；面不缩放面形避免面积误读）。
 * - 1 类别：unique、location。
 * - 1 日期：unique、location（时间轴模板属 P3，不在本期实现）。
 * - 2 属性：两数值 → color-size 优先；第 1 类别/日期 + 第 2 数值 → unique-size 优先；其余回退 unique + location。
 * - 3 属性：沿用前 2 个属性的模板推荐。
 */
export function recommendTemplates(
  geometry: TemplateGeometry,
  attributes: Array<AttributeKind | { kind: AttributeKind }>,
): TemplateCardInfo[] {
  const g = normalizeTemplateGeometry(geometry)
  const attrs = (attributes ?? []).map(kindOfAttr)
  const list: SmartTemplateId[] = []
  const push = (id: SmartTemplateId) => {
    if (!list.includes(id)) list.push(id)
  }

  if (attrs.length === 0) {
    push('location')
    if (g === 'point') push('heatmap')
    return list.map(card)
  }

  const first = attrs[0]!
  const second = attrs[1]
  const isNum = (k: AttributeKind) => k === 'numeric' || k === 'expr'

  if (attrs.length === 1) {
    if (isNum(first)) {
      push('color')
      if (g === 'point' || g === 'line') {
        push('size')
      }
      push('location')
      push('unique')
    } else {
      push('unique')
      push('location')
    }
    return list.map(card)
  }

  if (second && isNum(first) && isNum(second)) {
    push('color-size')
    push('color')
    if (g === 'point' || g === 'line') {
      push('size')
    }
    push('location')
    return list.map(card)
  }

  if (second && isNum(second) && (first === 'categorical' || first === 'date')) {
    push('unique-size')
    push('unique')
    push('location')
    return list.map(card)
  }

  push('unique')
  push('location')
  return list.map(card)
}

/** 根据第 1、2 属性类型推导有序属性对应的默认模板（用于切换字段顺序后自动选择合适模板）。 */
export function defaultTemplateForAttributes(
  geometry: TemplateGeometry,
  attributes: Array<AttributeKind | { kind: AttributeKind }>,
): SmartTemplateId {
  return recommendTemplates(geometry, attributes)[0]?.id ?? 'location'
}

/**
 * 重建渲染器 spec 时合并视觉变量选项：
 * - size 仅来自本次新计算的 sizeVv（切离 color-size/unique-size 到普通 color 时旧 size 变量被清除）；
 * - 不继承历史遗留的其他视觉变量配置；
 * - 返回浅拷贝的新对象，不共享可变引用以免后续 mutate 污染缓存或原 descriptor。
 */
export function mergeSmartVisualVariables(
  existing: GeoRendererSpec | undefined,
  sizeVv?: GeoVisualVariableOptions['size'],
): GeoVisualVariableOptions | undefined {
  void existing
  if (!sizeVv) return undefined
  return { size: { ...sizeVv } }
}

export interface DotDensityInput {
  field?: string
  color?: string
  fields?: Array<{ field: string; color: string }>
  dotValue?: number
  dotSize?: number
  referenceScale?: number
  backgroundColor?: string
  opacity?: number
  legendTitle?: string
  legendOptions?: { title?: string; unit?: string }
}

const DEFAULT_DOT_COLOR = '#2563eb'
export const DEFAULT_DOT_VALUE = 1
export const DEFAULT_DOT_SIZE = 2

/** 校验点密度参数：field 与 fields 二选一、dotValue > 0、dotSize 1..10、referenceScale >= 0。返回错误文案或 null。 */
export function validateDotDensityParams(input: DotDensityInput): string | null {
  const single = typeof input.field === 'string' && input.field.trim().length > 0
  const multi = Array.isArray(input.fields) && input.fields.length > 0
  if (single && multi) return '点密度参数 field 与 fields 不能同时指定（二选一）'
  if (!single && !multi) return '点密度需要指定 field 或 fields 数组'
  if (multi) {
    for (const entry of input.fields!) {
      if (!entry || typeof entry.field !== 'string' || !entry.field.trim()) return '点密度 fields 中每项必须包含非空 field'
    }
  }
  if (input.dotValue !== undefined && (!Number.isFinite(input.dotValue) || input.dotValue <= 0)) {
    return '点密度 dotValue 必须是大于 0 的有限数值'
  }
  if (input.dotSize !== undefined && (!Number.isFinite(input.dotSize) || input.dotSize < 1 || input.dotSize > 10)) {
    return '点密度 dotSize 必须是 1..10 之间的数值'
  }
  if (input.referenceScale !== undefined && (!Number.isFinite(input.referenceScale) || input.referenceScale < 0)) {
    return '点密度 referenceScale 必须是非负有限数值（0 表示不随比例尺缩放）'
  }
  return null
}

/** 构建干净的 dot-density GeoRendererSpec（不写入 undefined 键，满足 deepStrictEqual 契约）。 */
export function buildDotDensitySpec(input: DotDensityInput): Extract<GeoRendererSpec, { type: 'dot-density' }> {
  const error = validateDotDensityParams(input)
  if (error) throw new Error(error)
  const single = typeof input.field === 'string' && input.field.trim().length > 0
  const dotValue = input.dotValue ?? DEFAULT_DOT_VALUE
  const dotSize = input.dotSize ?? DEFAULT_DOT_SIZE
  const spec: Extract<GeoRendererSpec, { type: 'dot-density' }> = {
    type: 'dot-density',
    ...(single
      ? { field: input.field!.trim(), color: input.color || DEFAULT_DOT_COLOR }
      : { fields: input.fields!.map((f, i) => ({ field: f.field.trim(), color: f.color || DOT_PALETTE[i % DOT_PALETTE.length]! })) }),
    dotValue,
    dotSize,
  }
  if (input.referenceScale !== undefined) spec.referenceScale = input.referenceScale
  if (input.backgroundColor !== undefined) spec.backgroundColor = input.backgroundColor
  if (input.opacity !== undefined) spec.opacity = Math.max(0, Math.min(1, input.opacity))
  if (input.legendTitle) spec.legendTitle = input.legendTitle
  if (input.legendOptions) spec.legendOptions = input.legendOptions
  return spec
}

export const DOT_PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#db2777']

export interface NumericDomain {
  min: number
  max: number
}

/**
 * 把 GeoVisualVariableOptions 转换为 SDK visualVariables 普通对象数组（仅大小变量，交给 Accessor autocast，避免 read-only type 警告）。
 * - field 与 valueExpression 只传非空的一个，field 非空时优先 field；
 * - 历史遗留的其他视觉变量键会被忽略，不产出对应 SDK 变量；
 * - 数据上下界未显式给定时取 fallbackDomain，合法（hi > lo）时才写入 minDataValue/maxDataValue。
 */
export function buildVisualVariableSpecs(
  vv: GeoVisualVariableOptions | undefined,
  fallbackDomain?: NumericDomain,
): Array<Record<string, unknown>> {
  if (!vv || typeof vv !== 'object') return []
  const out: Array<Record<string, unknown>> = []

  const sz = vv.size
  if (sz && sz.enabled !== false) {
    const field = sz.field?.trim()
    const expr = sz.valueExpression?.trim()
    if (field || expr) {
      const minSize = Number.isFinite(sz.minSize) ? sz.minSize! : 6
      const maxSize = Number.isFinite(sz.maxSize) && sz.maxSize! >= minSize ? sz.maxSize : minSize + 14
      const entry: Record<string, unknown> = {
        type: 'size',
        ...(field ? { field } : { valueExpression: expr }),
        minSize,
        maxSize,
      }
      const lo = sz.minValue ?? fallbackDomain?.min
      const hi = sz.maxValue ?? fallbackDomain?.max
      if (typeof lo === 'number' && typeof hi === 'number' && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
        entry.minDataValue = lo
        entry.maxDataValue = hi
      }
      out.push(entry)
    }
  }
  return out
}
