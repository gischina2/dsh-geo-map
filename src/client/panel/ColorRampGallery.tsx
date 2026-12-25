import { createElement, useMemo, useState } from 'react'
import { listColorRamps, type ColorRampDef, type ColorRampFilter } from '../map/colorRamps'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface ColorRampGalleryProps {
  /** color：颜色分级只默认展示顺序/发散色带；palette：分类色板可选择定性色板（也可选其它色带循环取色）。 */
  mode: 'color' | 'palette'
  selectedId?: string
  reverseRamp?: boolean
  onSelect: (ramp: ColorRampDef) => void
  /** 内联模式无需关闭弹框；保留可选回调仅为兼容外部显式传入。 */
  onClose?: () => void
  onFlipRamp?: () => void
}

type Category = NonNullable<ColorRampFilter['category']>

function rampGradient(colors: string[], type: ColorRampDef['type'], reverse: boolean): string {
  const ordered = reverse ? [...colors].reverse() : colors
  if (type !== 'qualitative') return `linear-gradient(90deg, ${ordered.join(', ')})`
  const step = 100 / ordered.length
  const stops = ordered.map((c, i) => `${c} ${(i * step).toFixed(2)}% ${((i + 1) * step).toFixed(2)}%`).join(', ')
  return `linear-gradient(90deg, ${stops})`
}

/** 内联色带/色板平铺滚动选择器：无弹框遮罩，直接在样式选项内平铺展示并点击生效。 */
export function ColorRampGallery(props: ColorRampGalleryProps) {
  const [category, setCategory] = useState<Category>(props.mode === 'palette' ? 'qualitative' : 'all')
  const [localHighlight, setLocalHighlight] = useState<string | undefined>(props.selectedId)
  const activeId = props.selectedId ?? localHighlight
  const ramps = useMemoRamps(props.mode, category)

  return createElement(
    'div',
    {
      className: 'dsh-geo-ramp-inline',
      'data-ramp-mode': props.mode,
      role: 'group',
      'aria-label': props.mode === 'color' ? '色带平铺选择' : '色板平铺选择',
    },
    createElement(
      'div',
      { className: 'dsh-geo-ramp-toolbar' },
      createElement(
        'select',
        {
          className: 'dsh-geo-input dsh-geo-ramp-cat-select',
          value: category,
          'aria-label': '色带类别',
          onChange: (e: any) => setCategory(e.target.value as Category),
        },
        createElement('option', { value: 'all' }, props.mode === 'color' ? '所有色带' : '所有定性色板'),
        createElement('option', { value: 'sequential' }, '顺序色带'),
        createElement('option', { value: 'diverging' }, '发散色带'),
        props.mode !== 'color' ? createElement('option', { value: 'qualitative' }, '定性色板') : null,
        createElement('option', { value: 'colorblind' }, '色盲友好'),
        createElement('option', { value: 'dark-bg' }, '深色背景适用'),
      ),
      props.mode === 'color'
        ? createElement(
            'button',
            {
              type: 'button',
              className: 'dsh-geo-mini dsh-geo-ramp-flip',
              onClick: () => props.onFlipRamp?.(),
              disabled: !props.onFlipRamp,
              title: props.onFlipRamp ? '翻转当前分级色带（写入 reverseRamp）' : '未提供翻转回调',
            },
            '⇅ 翻转色带颜色',
          )
        : null,
      createElement('span', { className: 'dsh-geo-ramp-count' }, `${ramps.length} 套`),
    ),
    createElement(
      'div',
      { className: 'dsh-geo-ramp-scroll' },
      ...ramps.map(ramp => {
        const active = activeId === ramp.id
        const bg = rampGradient(ramp.colors, ramp.type, props.reverseRamp === true)
        return createElement(
          'button',
          {
            key: ramp.id,
            type: 'button',
            className: `dsh-geo-ramp-tile${active ? ' is-active' : ''}`,
            'aria-pressed': active,
            'data-ramp-id': ramp.id,
            title: `${ramp.label}（${ramp.colors.join(' → ')}）`,
            onClick: () => {
              setLocalHighlight(ramp.id)
              props.onSelect(ramp)
            },
          },
          createElement('span', { className: 'dsh-geo-ramp-bar', style: { background: bg } }),
          createElement('span', { className: 'dsh-geo-ramp-label' }, ramp.label),
        )
      }),
    ),
  )
}

function useMemoRamps(mode: 'color' | 'palette', category: Category): ColorRampDef[] {
  return useMemo(() => {
    if (mode === 'color') {
      if (category === 'all') return listColorRamps({ types: ['sequential', 'diverging'] })
      if (category === 'sequential' || category === 'diverging') return listColorRamps({ category })
      return listColorRamps({ category }).filter(r => r.type !== 'qualitative')
    }
    if (category === 'all' || category === 'qualitative') return listColorRamps({ category: 'qualitative' })
    if (category === 'sequential' || category === 'diverging') return listColorRamps({ category })
    return listColorRamps({ category }).filter(r => r.type === 'qualitative')
  }, [category, mode])
}
