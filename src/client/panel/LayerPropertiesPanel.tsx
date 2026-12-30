import { createElement, useEffect, useState, type ReactNode } from 'react'

export interface LayerScaleRange {
  /** 放大阈值分母：比例尺大于 1:N（更近距离）时不显示；0 表示不限制。对应 ArcGIS Layer.minScale。 */
  minScale: number
  /** 缩小阈值分母：比例尺小于 1:N（更宏观范围）时不显示；0 表示不限制。对应 ArcGIS Layer.maxScale。 */
  maxScale: number
}

export interface LayerPropertiesPanelProps {
  title: string
  sourceType: string
  typeLabel: string
  /** 0..1 透明度。 */
  opacity: number
  scaleRange: LayerScaleRange
  onOpacityChange: (opacity: number) => void
  onScaleRangeChange: (next: LayerScaleRange) => void
  onClose: () => void
}

const QUICK_SCALES = [500, 1000, 5000, 10000, 50000, 100000, 500000, 1000000]

function scaleInputText(value: number): string {
  return value > 0 ? String(Math.round(value)) : ''
}

function normalizeScaleInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, '')
  if (trimmed === '') return 0
  if (!/^\d+$/.test(trimmed)) return null
  const value = Math.round(Number(trimmed))
  return Number.isFinite(value) && value > 0 && value <= 1e9 ? value : null
}

function scaleSection(
  title: string,
  badge: string,
  open: boolean,
  onToggle: () => void,
  body: ReactNode,
) {
  return createElement(
    'div',
    { className: `dsh-geo-style-section${open ? '' : ' is-collapsed'}`, key: title },
    createElement(
      'button',
      {
        type: 'button',
        className: 'dsh-geo-style-section-head',
        'aria-expanded': open,
        onClick: onToggle,
      },
      createElement('span', { className: 'dsh-geo-style-chev' }, '▾'),
      createElement('span', null, title),
      createElement('span', { className: 'dsh-geo-style-sec-badge' }, badge),
    ),
    open ? createElement('div', { className: 'dsh-geo-style-section-body' }, body) : null,
  )
}

/**
 * 图层属性侧面板：与「图层样式」界面同一套结构与样式类，
 * 包含图层透明度与可自定义的缩放比例（可见比例尺范围）。
 */
export function LayerPropertiesPanel(props: LayerPropertiesPanelProps) {
  const { opacity, scaleRange } = props
  const [opacityOpen, setOpacityOpen] = useState(true)
  const [scaleOpen, setScaleOpen] = useState(true)
  const [minDraft, setMinDraft] = useState(() => scaleInputText(scaleRange.minScale))
  const [maxDraft, setMaxDraft] = useState(() => scaleInputText(scaleRange.maxScale))

  useEffect(() => {
    setMinDraft(scaleInputText(scaleRange.minScale))
    setMaxDraft(scaleInputText(scaleRange.maxScale))
  }, [scaleRange.minScale, scaleRange.maxScale])

  const opacityPercent = Math.round(Math.min(1, Math.max(0, opacity)) * 100)
  const minNum = normalizeScaleInput(minDraft)
  const maxNum = normalizeScaleInput(maxDraft)
  const scaleInvalid =
    minNum !== null && maxNum !== null && minNum > 0 && maxNum > 0 && minNum >= maxNum

  const applyRange = (nextMin: number, nextMax: number) => {
    if (nextMin > 0 && nextMax > 0 && nextMin >= nextMax) return
    props.onScaleRangeChange({ minScale: nextMin, maxScale: nextMax })
  }

  const scaleField = (
    key: string,
    label: string,
    hint: string,
    draft: string,
    setDraft: (value: string) => void,
    valueOf: number,
    isMin: boolean,
  ) =>
    createElement(
      'div',
      { className: 'dsh-geo-prop-field', key },
      createElement('label', { className: 'dsh-geo-prop-label' }, label),
      createElement(
        'div',
        { className: 'dsh-geo-prop-scale-row' },
        createElement('span', { className: 'dsh-geo-prop-ratio-prefix' }, '1 :'),
        createElement('input', {
          type: 'text',
          inputMode: 'numeric',
          className: `dsh-geo-input${scaleInvalid ? ' is-invalid' : ''}`,
          placeholder: '不限（输入比例尺分母）',
          value: draft,
          'aria-label': label,
          onChange: (event: { target: { value: string } }) => {
            const nextText = event.target.value
            setDraft(nextText)
            const parsed = normalizeScaleInput(nextText)
            if (parsed !== null) {
              applyRange(isMin ? parsed : scaleRange.minScale, isMin ? scaleRange.maxScale : parsed)
            }
          },
          onBlur: () => {
            setDraft(scaleInputText(isMin ? scaleRange.minScale : valueOf))
          },
        }),
        createElement(
          'select',
          {
            className: 'dsh-geo-input dsh-geo-prop-scale-preset',
            'aria-label': `${label} 常用比例`,
            value: '',
            onChange: (event: { target: { value: string } }) => {
              const value = Number(event.target.value)
              if (value > 0) applyRange(isMin ? value : scaleRange.minScale, isMin ? scaleRange.maxScale : value)
            },
          },
          createElement('option', { value: '' }, '常用…'),
          ...QUICK_SCALES.map(value =>
            createElement('option', { key: value, value: String(value) }, `1:${value.toLocaleString()}`),
          ),
        ),
      ),
      createElement('p', { className: 'dsh-geo-prop-hint' }, hint),
    )

  return createElement(
    'div',
    { className: 'dsh-geo-style-panel dsh-geo-properties-panel', 'data-properties-panel': 'true' },
    createElement(
      'div',
      { className: 'dsh-geo-side-head dsh-geo-style-head' },
      createElement('span', null, '属性 Properties'),
      createElement('span', { className: 'dsh-geo-geom-badge' }, props.typeLabel),
      createElement(
        'button',
        {
          type: 'button',
          className: 'dsh-geo-side-close',
          title: '关闭图层属性面板',
          'aria-label': '关闭图层属性面板',
          onClick: props.onClose,
        },
        '×',
      ),
    ),
    createElement('div', { className: 'dsh-geo-style-sub' }, `${props.title} · ${props.sourceType}`),
    createElement(
      'div',
      { className: 'dsh-geo-side-body' },
      scaleSection(
        '图层透明度',
        `${opacityPercent}%`,
        opacityOpen,
        () => setOpacityOpen(open => !open),
        createElement(
          'div',
          { className: 'dsh-geo-prop-opacity' },
          createElement('input', {
            type: 'range',
            className: 'dsh-geo-opacity-slider',
            min: 0,
            max: 100,
            step: 1,
            value: String(opacityPercent),
            'aria-label': '图层透明度滑条',
            onChange: (event: { target: { value: string } }) =>
              props.onOpacityChange(Number(event.target.value) / 100),
          }),
          createElement('input', {
            type: 'number',
            min: 0,
            max: 100,
            step: 5,
            className: 'dsh-geo-input dsh-geo-prop-opacity-input',
            value: String(opacityPercent),
            'aria-label': '图层透明度百分比',
            onChange: (event: { target: { value: string } }) => {
              const parsed = Number(event.target.value)
              if (Number.isFinite(parsed)) {
                props.onOpacityChange(Math.min(100, Math.max(0, parsed)) / 100)
              }
            },
          }),
          createElement('span', { className: 'dsh-geo-prop-unit' }, '%'),
        ),
      ),
      scaleSection(
        '缩放比例',
        scaleRange.minScale > 0 || scaleRange.maxScale > 0 ? '自定义' : '不限',
        scaleOpen,
        () => setScaleOpen(open => !open),
        [
          createElement(
            'p',
            { className: 'dsh-geo-prop-desc', key: 'desc' },
            '自定义图层可见的比例尺范围（分母可任意输入）。例如填 1000 表示放大超过 1:1000 后隐藏，填 100000 表示缩小超过 1:100000 后隐藏；留空表示不限制。',
          ),
          scaleField(
            'min-scale',
            '放大超过（比例尺）不显示',
            '数值越小表示放得越大（如 1:1,000），留空表示不限制放大。',
            minDraft,
            setMinDraft,
            scaleRange.minScale,
            true,
          ),
          scaleField(
            'max-scale',
            '缩小超过（比例尺）不显示',
            '数值越大表示缩得越小（如 1:100,000），留空表示不限制缩小。',
            maxDraft,
            setMaxDraft,
            scaleRange.maxScale,
            false,
          ),
          scaleInvalid
            ? createElement(
                'p',
                { className: 'dsh-geo-prop-error', key: 'scale-invalid', role: 'alert' },
                '放大阈值需小于缩小阈值（例如放大填 1,000，缩小填 100,000）。当前输入已保留，调整后生效。',
              )
            : null,
          createElement(
            'div',
            { className: 'dsh-geo-prop-actions', key: 'reset' },
            createElement(
              'button',
              {
                type: 'button',
                className: 'dsh-geo-btn',
                disabled: scaleRange.minScale === 0 && scaleRange.maxScale === 0,
                onClick: () => applyRange(0, 0),
              },
              '重置为不限缩放',
            ),
          ),
        ],
      ),
    ),
    createElement('div', { className: 'dsh-geo-style-footer' }, '修改即时生效 · 无需应用'),
  )
}
