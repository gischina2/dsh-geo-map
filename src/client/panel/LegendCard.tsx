import { createElement, useState } from 'react'
import type { GeoLayerDescriptor } from '@shared/types'
import { buildLegendModel, type LegendItem } from '../map/legendModel'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface LegendCardProps {
  descriptor?: GeoLayerDescriptor
  layers?: GeoLayerDescriptor[]
  onHideLayer?: (layerId: string) => void
}

/* 图例标题图标：两行「色块 + 文字」轮廓，与工具条 16px 线性图标同一套画法 */
const ICON_LEGEND = [
  'M2.8 3.6h2.6v2.6H2.8Z',
  'M7.4 4.9h5.8',
  'M2.8 9.8h2.6v2.6H2.8Z',
  'M7.4 11.1h5.8',
]
const ICON_CHEVRON = ['M4.2 6.3 8 10.1l3.8-3.8']

function glyph(paths: string[]) {
  return createElement(
    'svg',
    {
      viewBox: '0 0 16 16',
      width: 15,
      height: 15,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.3,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
    paths.map((d, index) => createElement('path', { d, key: index })),
  )
}

function Swatch({ item }: { item: LegendItem }) {
  if (item.shape === 'line') {
    const strokeW = Math.max(1, Math.min(6, item.width ?? 2))
    return createElement(
      'svg',
      { width: 20, height: 16, 'aria-hidden': true, style: { flex: 'none' } },
      createElement('line', { x1: 2, y1: 8, x2: 18, y2: 8, stroke: item.color, strokeWidth: strokeW, strokeLinecap: 'round' }),
    )
  }
  if (item.shape === 'circle') {
    const r = Math.max(3, Math.min(7, (item.size ?? 10) / 2.8))
    return createElement(
      'svg',
      { width: 20, height: 16, 'aria-hidden': true, style: { flex: 'none' } },
      createElement('circle', { cx: 10, cy: 8, r, fill: item.color, stroke: item.outlineColor ?? 'rgba(15,23,42,0.3)', strokeWidth: 1 }),
    )
  }
  return createElement('span', {
    'aria-hidden': true,
    style: {
      display: 'inline-block',
      flex: 'none',
      width: 16,
      height: 12,
      borderRadius: 3,
      background: item.color,
      border: `1px solid ${item.outlineColor ?? 'rgba(15,23,42,0.2)'}`,
      boxSizing: 'border-box',
    },
  })
}

/** 自绘中文图例悬浮卡片（放在 .dsh-geo-map-wrap 左下角，底边与底部工具条同距 12px）。 */
export function LegendCard(props: LegendCardProps) {
  const [collapsed, setCollapsed] = useState(false)
  const candidates = props.layers ?? (props.descriptor ? [props.descriptor] : [])
  const visible = candidates.filter(d => d.legendVisible === true || d.showInLegend === true)
  if (!visible.length) return null

  return createElement(
    'div',
    {
      className: `dsh-geo-legend-card${collapsed ? ' is-collapsed' : ''}`,
      'data-testid': 'geo-legend-card',
      style: {
        position: 'absolute',
        left: 10,
        bottom: 12,
        zIndex: 30,
      },
    },
    createElement(
      'div',
      { className: 'dsh-geo-legend-head' },
      createElement(
        'span',
        { className: 'dsh-geo-legend-title' },
        createElement('span', { className: 'dsh-geo-legend-title-icon' }, glyph(ICON_LEGEND)),
        '图例',
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'dsh-geo-legend-toggle',
          'aria-label': collapsed ? '展开图例' : '折叠图例',
          'aria-expanded': !collapsed,
          title: collapsed ? '展开图例' : '折叠图例',
          onClick: () => setCollapsed(c => !c),
        },
        createElement('span', { className: 'dsh-geo-legend-chevron' }, glyph(ICON_CHEVRON)),
      ),
    ),
    !collapsed
      ? createElement(
          'div',
          { className: 'dsh-geo-legend-body' },
          ...visible.map(d => {
            const model = buildLegendModel(d)
            return createElement(
              'div',
              { key: d.id, className: 'dsh-geo-legend-layer' },
              createElement(
                'div',
                { className: 'dsh-geo-legend-layer-head' },
                createElement('span', { className: 'dsh-geo-legend-layer-title', title: model.title }, model.title),
                props.onHideLayer
                  ? createElement('button', {
                      type: 'button',
                      className: 'dsh-geo-legend-hide',
                      'aria-label': `隐藏「${model.title}」图例`,
                      title: '在地图上隐藏此图例',
                      onClick: () => props.onHideLayer!(d.id),
                    }, '×')
                  : null,
              ),
              model.gradient
                ? createElement(
                    'div',
                    { className: 'dsh-geo-legend-ramp-wrap' },
                    createElement('div', { className: 'dsh-geo-legend-ramp', style: { background: model.gradient } }),
                    createElement(
                      'div',
                      { className: 'dsh-geo-legend-ramp-scale' },
                      createElement('span', null, model.minLabel ?? '低'),
                      createElement('span', null, model.maxLabel ?? '高'),
                    ),
                  )
                : createElement(
                    'div',
                    { className: 'dsh-geo-legend-items' },
                    ...model.items.map(item =>
                      createElement(
                        'div',
                        {
                          key: item.key,
                          className: `dsh-geo-legend-item${item.isDefault && !item.label ? ' is-muted' : ''}`,
                        },
                        createElement(Swatch, { item }),
                        createElement('span', { className: 'dsh-geo-legend-item-label', title: item.label }, item.label),
                      ),
                    ),
                    model.note
                      ? createElement('div', { className: 'dsh-geo-legend-note' }, model.note)
                      : null,
                  ),
            )
          }),
        )
      : null,
  )
}
