import type { GeoLayerDescriptor, GeoRendererSpec } from '@shared/types'

/** 唯一值隐藏表 key 的稳定编码：JSON.stringify(value)（区分字符串 '1' 与数值 1）。 */
export function uniqueValueKey(value: string | number): string {
  return JSON.stringify(value)
}

/** 判断是否被取消勾选；仅按 uniqueValueKey(value)（JSON.stringify）精确匹配，避免数值 1 与字符串 '1' 键碰撞。 */
export function isUniqueValueHidden(
  hiddenValues: Record<string, boolean> | undefined,
  value: string | number,
): boolean {
  if (!hiddenValues) return false
  return hiddenValues[uniqueValueKey(value)] === true
}

export interface LegendItem {
  key: string
  label: string
  color: string
  outlineColor?: string
  shape: 'rect' | 'circle' | 'line'
  /** 点大小或示意尺寸（px）。 */
  size?: number
  /** 线宽（px）。 */
  width?: number
  isDefault?: boolean
}

export interface LegendModel {
  title: string
  items: LegendItem[]
  gradient?: string
  minLabel?: string
  maxLabel?: string
  /** dot-density 的「每个点代表 X」说明或自定义补充说明。 */
  note?: string
}

export function legendTitleFor(descriptor: { legendTitle?: string; title?: string }): string {
  return descriptor.legendTitle?.trim() || descriptor.title || '图例'
}

/** 把 GeoRendererSpec 映射为自绘图例行（纯函数，供组件与 Node 单测共用）。 */
export function legendItemsForRenderer(
  renderer: GeoRendererSpec | undefined,
  layerTitle?: string,
): LegendItem[] {
  if (!renderer) {
    return [{ key: 'simple-default', label: layerTitle || '符号', color: '#2dd4bf', shape: 'circle' }]
  }
  if (renderer.type === 'simple') {
    return [
      {
        key: 'simple',
        label: layerTitle || '符号',
        color: renderer.color ?? '#2dd4bf',
        outlineColor: renderer.outlineColor ?? renderer.symbol?.outlineColor,
        shape: renderer.symbol?.width !== undefined ? 'line' : renderer.symbol?.marker ? 'circle' : 'rect',
        width: renderer.symbol?.width,
      },
    ]
  }
  if (renderer.type === 'unique-value') {
    const baseShape = renderer.symbol?.width !== undefined ? 'line' : renderer.symbol?.marker ? 'circle' : 'rect'
    const items: LegendItem[] = (renderer.values ?? [])
      .filter(v => !isUniqueValueHidden(renderer.hiddenValues, v.value))
      .map((v, i) => ({
        key: `uv-${i}-${String(v.value)}`,
        label: v.label ?? String(v.value),
        color: v.color,
        outlineColor: renderer.symbol?.outlineColor,
        shape: baseShape,
        size: renderer.symbol?.size,
        width: renderer.symbol?.width,
      }))
    if (renderer.includeDefaultInLegend !== false) {
      items.push({
        key: 'uv-default',
        label: renderer.defaultLabel ?? '其他',
        color: renderer.defaultColor ?? '#94a3b8',
        outlineColor: renderer.symbol?.outlineColor,
        shape: baseShape,
        isDefault: true,
      })
    }
    return items
  }
  if (renderer.type === 'dot-density') {
    const dotValue = typeof renderer.dotValue === 'number' && renderer.dotValue > 0 ? renderer.dotValue : 1
    if (renderer.fields?.length) {
      return renderer.fields.map((entry, i) => ({
        key: `dd-${i}-${entry.field}`,
        label: `${entry.field}（每个点代表 ${dotValue}）`,
        color: entry.color,
        shape: 'circle',
        size: 8,
      }))
    }
    return [{
      key: 'dd-single',
      label: renderer.field ?? renderer.legendOptions?.title ?? '点密度',
      color: renderer.color ?? '#2563eb',
      shape: 'circle',
      size: 8,
    }]
  }
  if (renderer.type === 'class-breaks') {
    const infos = renderer.classBreakInfos ?? []
    const items: LegendItem[] = infos.map((info, i) => ({
      key: `cb-${i}-${info.min}-${info.max}`,
      label: info.label ?? `${info.min} – ${info.max}`,
      color: info.color,
      outlineColor: renderer.symbol?.outlineColor,
      shape: typeof info.width === 'number' ? 'line' : typeof info.size === 'number' ? 'circle' : 'rect',
      size: info.size,
      width: info.width,
    }))
    if (renderer.includeDefaultInLegend !== false) {
      items.push({
        key: 'cb-default',
        label: renderer.defaultLabel ?? '其他',
        color: renderer.defaultColor ?? '#94a3b8',
        outlineColor: renderer.symbol?.outlineColor,
        shape: items[0]?.shape ?? 'rect',
        isDefault: true,
      })
    }
    return items
  }
  return []
}

export function buildLegendModel(descriptor: Pick<GeoLayerDescriptor, 'legendTitle' | 'title' | 'renderer'>): LegendModel {
  const title = legendTitleFor(descriptor)
  const renderer = descriptor.renderer
  if (renderer?.type === 'heatmap') {
    const stops = renderer.colorStops?.length
      ? [...renderer.colorStops].sort((a, b) => a.ratio - b.ratio)
      : [
          { ratio: 0, color: '#e0f3db' },
          { ratio: 0.5, color: '#41b6c4' },
          { ratio: 1, color: '#253494' },
        ]
    const gradient = `linear-gradient(90deg, ${stops.map(s => `${s.color} ${(Math.max(0, Math.min(1, s.ratio)) * 100).toFixed(1)}%`).join(', ')})`
    return {
      title,
      items: [],
      gradient,
      minLabel: renderer.legendOptions?.minLabel || '低',
      maxLabel: renderer.legendOptions?.maxLabel || '高',
    }
  }
  const model: LegendModel = { title, items: legendItemsForRenderer(renderer, descriptor.title) }
  if (renderer?.type === 'dot-density') {
    const dotValue = typeof renderer.dotValue === 'number' && renderer.dotValue > 0 ? renderer.dotValue : 1
    const unit = renderer.legendOptions?.unit ? ` ${renderer.legendOptions.unit}` : ''
    model.note = `每个点代表 ${dotValue}${unit}`
  }
  return model
}
