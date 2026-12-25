import { createElement, useState } from 'react'
import type { GeoLayerDescriptor } from '@shared/types'
import { buildLegendModel, type LegendItem } from '../map/legendModel'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface LegendCardProps {
  descriptor?: GeoLayerDescriptor
  layers?: GeoLayerDescriptor[]
  onHideLayer?: (layerId: string) => void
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
      width: 14,
      height: 11,
      borderRadius: 2,
      background: item.color,
      border: `1px solid ${item.outlineColor ?? 'rgba(15,23,42,0.2)'}`,
      boxSizing: 'border-box',
    },
  })
}

/** 自绘中文图例悬浮卡片（放在 .dsh-geo-map-wrap 左下角，避让底部居中工具条）。 */
export function LegendCard(props: LegendCardProps) {
  const [collapsed, setCollapsed] = useState(false)
  const candidates = props.layers ?? (props.descriptor ? [props.descriptor] : [])
  const visible = candidates.filter(d => d.legendVisible === true || d.showInLegend === true)
  if (!visible.length) return null

  return createElement(
    'div',
    {
      className: 'dsh-geo-legend-card',
      'data-testid': 'geo-legend-card',
      style: {
        position: 'absolute',
        left: 10,
        bottom: 64,
        zIndex: 30,
        width: 236,
        maxWidth: 'calc(100% - 20px)',
        maxHeight: 'calc(100% - 96px)',
        overflowY: 'auto',
        borderRadius: 8,
        border: '1px solid var(--geo-border, rgba(148,163,184,0.45))',
        background: 'var(--geo-widget, rgba(255,255,255,0.95))',
        color: 'var(--geo-fg, #0f172a)',
        boxShadow: '0 6px 20px rgba(15,23,42,0.16)',
        fontSize: 12,
      },
    },
    createElement(
      'div',
      { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 10px', borderBottom: collapsed ? 0 : '1px solid var(--geo-border, #e2e8f0)', fontWeight: 600 } },
      createElement('span', null, '图例'),
      createElement('button', {
        type: 'button',
        className: 'dsh-geo-icon-btn',
        style: { border: 0, background: 'transparent', cursor: 'pointer', color: 'inherit' },
        'aria-label': collapsed ? '展开图例' : '折叠图例',
        onClick: () => setCollapsed(c => !c),
      }, collapsed ? '▸' : '▾'),
    ),
    !collapsed
      ? createElement(
          'div',
          { style: { padding: '4px 10px 9px' } },
          ...visible.map(d => {
            const model = buildLegendModel(d)
            return createElement(
              'div',
              { key: d.id, style: { marginTop: 6 } },
              createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 5 } },
                createElement('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: model.title }, model.title),
                props.onHideLayer
                  ? createElement('button', {
                      type: 'button',
                      'aria-label': `隐藏「${model.title}」图例`,
                      title: '在地图上隐藏此图例',
                      style: { border: 0, background: 'transparent', cursor: 'pointer', color: 'var(--geo-desc, #64748b)', fontSize: 13 },
                      onClick: () => props.onHideLayer!(d.id),
                    }, '×')
                  : null,
              ),
              model.gradient
                ? createElement(
                    'div',
                    null,
                    createElement('div', { style: { height: 10, borderRadius: 3, background: model.gradient, border: '1px solid rgba(15,23,42,0.12)' } }),
                    createElement('div', { style: { display: 'flex', justifyContent: 'space-between', marginTop: 3, fontSize: 10.5, color: 'var(--geo-desc, #475569)' } },
                      createElement('span', null, model.minLabel ?? '低'),
                      createElement('span', null, model.maxLabel ?? '高'),
                    ),
                  )
                : createElement(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
                    ...model.items.map(item =>
                      createElement(
                        'div',
                        { key: item.key, style: { display: 'flex', alignItems: 'center', gap: 7, lineHeight: 1.3, opacity: item.isDefault && !item.label ? 0.7 : 1 } },
                        createElement(Swatch, { item }),
                        createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: item.label }, item.label),
                      ),
                    ),
                    model.note
                      ? createElement('div', { style: { marginTop: 4, fontSize: 11, color: 'var(--geo-desc, #475569)' } }, model.note)
                      : null,
                  ),
            )
          }),
        )
      : null,
  )
}
