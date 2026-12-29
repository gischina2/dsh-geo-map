import { createElement, useMemo, useState } from 'react'
import { getColorRamp, listColorRamps, type ColorRampDef, type ColorRampFilter } from '../map/colorRamps'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 唯一值配色方案类型：连续（等距插值生成颜色）/ 离散（固定色块循环复用）。 */
export type UniqueValueScheme = 'continuous' | 'discrete'

export interface ColorRampGalleryProps {
  /** color：数值分级只默认展示顺序/发散色带；palette：唯一值颜色选择，下拉框仅「连续配色方案」「离散配色方案」。 */
  mode: 'color' | 'palette'
  selectedId?: string
  reverseRamp?: boolean
  onSelect: (ramp: ColorRampDef) => void
  /** 内联模式无需关闭弹框；保留可选回调仅为兼容外部显式传入。 */
  onClose?: () => void
  onFlipRamp?: () => void
  /** 唯一值配色方案类型切换（仅 palette 模式）。 */
  onSchemeChange?: (scheme: UniqueValueScheme) => void
}

type LegacyCategory = NonNullable<ColorRampFilter['category']>
type Category = LegacyCategory | UniqueValueScheme

function rampGradient(colors: string[], type: ColorRampDef['type'], reverse: boolean): string {
  const ordered = reverse ? [...colors].reverse() : colors
  if (type !== 'qualitative') return `linear-gradient(90deg, ${ordered.join(', ')})`
  const step = 100 / ordered.length
  const stops = ordered.map((c, i) => `${c} ${(i * step).toFixed(2)}% ${((i + 1) * step).toFixed(2)}%`).join(', ')
  return `linear-gradient(90deg, ${stops})`
}

/** 按当前选中色带推导唯一值配色方案默认类别（无选中时默认离散）。 */
function defaultCategory(props: ColorRampGalleryProps): Category {
  if (props.mode === 'color') return 'all'
  const ramp = props.selectedId ? getColorRamp(props.selectedId) : undefined
  return ramp && ramp.type !== 'qualitative' ? 'continuous' : 'discrete'
}

/** 内联色带/色板平铺滚动选择器：无弹框遮罩，直接在样式选项内平铺展示并点击生效。 */
export function ColorRampGallery(props: ColorRampGalleryProps) {
  const [catState, setCatState] = useState<{ forId?: string; category: Category }>({
    forId: props.selectedId,
    category: defaultCategory(props),
  })
  // 选中色带变更时自动同步分类；用户手动切换分类仅在同一个 selectedId 下生效。
  const category: Category = catState.forId === props.selectedId ? catState.category : defaultCategory(props)
  const [localHighlight, setLocalHighlight] = useState<string | undefined>(props.selectedId)
  const activeId = props.selectedId ?? localHighlight
  const ramps = useMemoRamps(props.mode, category)

  return createElement(
    'div',
    {
      className: 'dsh-geo-ramp-inline',
      'data-ramp-mode': props.mode,
      role: 'group',
      'aria-label': props.mode === 'color' ? '色带平铺选择' : '唯一值配色方案选择',
    },
    createElement(
      'div',
      { className: 'dsh-geo-ramp-toolbar' },
      createElement(
        'select',
        {
          className: 'dsh-geo-input dsh-geo-ramp-cat-select',
          value: category,
          'aria-label': props.mode === 'color' ? '色带类别' : '唯一值配色方案',
          onChange: (e: any) => {
            const next = e.target.value as Category
            setCatState({ forId: props.selectedId, category: next })
            if (props.mode === 'palette' && (next === 'continuous' || next === 'discrete')) {
              props.onSchemeChange?.(next)
            }
          },
        },
        props.mode === 'palette'
          ? [
              createElement('option', { key: 'discrete', value: 'discrete' }, '离散配色方案'),
              createElement('option', { key: 'continuous', value: 'continuous' }, '连续配色方案'),
            ]
          : [
              createElement('option', { key: 'all', value: 'all' }, '所有色带'),
              createElement('option', { key: 'sequential', value: 'sequential' }, '顺序色带'),
              createElement('option', { key: 'diverging', value: 'diverging' }, '发散色带'),
              createElement('option', { key: 'colorblind', value: 'colorblind' }, '色盲友好'),
              createElement('option', { key: 'dark-bg', value: 'dark-bg' }, '深色背景适用'),
            ],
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
        const schemeHint = props.mode === 'palette'
          ? (ramp.type === 'qualitative' ? '离散色块，超出数量从头循环复用' : '连续色带，按类别数等距插值')
          : ''
        return createElement(
          'button',
          {
            key: ramp.id,
            type: 'button',
            className: `dsh-geo-ramp-tile${active ? ' is-active' : ''}`,
            'aria-pressed': active,
            'data-ramp-id': ramp.id,
            title: schemeHint ? `${ramp.label}（${schemeHint}；${ramp.colors.join(' → ')}）` : `${ramp.label}（${ramp.colors.join(' → ')}）`,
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
      if (category === 'colorblind' || category === 'dark-bg') {
        return listColorRamps({ category }).filter(r => r.type !== 'qualitative')
      }
      return listColorRamps({ types: ['sequential', 'diverging'] })
    }
    // 唯一值：离散配色方案 = 定性色板（固定色块）；连续配色方案 = 顺序/发散色带（平滑过渡）。
    if (category === 'continuous') return listColorRamps({ types: ['sequential', 'diverging'] })
    if (category === 'discrete' || category === 'all' || category === 'qualitative') {
      return listColorRamps({ category: 'qualitative' })
    }
    if (category === 'sequential' || category === 'diverging') return listColorRamps({ category })
    if (category === 'colorblind' || category === 'dark-bg') {
      return listColorRamps({ category }).filter(r => r.type === 'qualitative')
    }
    return listColorRamps({ category: 'qualitative' })
  }, [category, mode])
}
