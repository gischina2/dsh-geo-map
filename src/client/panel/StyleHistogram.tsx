import { createElement, useMemo } from 'react'
import { getColorRamp, sampleColorRamp as sampleAt } from '../map/colorRamps'
import { formatBreakNumber, numericStatsOf } from '../map/lineSmartStyle'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface StyleHistogramProps {
  /** 当前字段（或划分依据比值）的缓存样本值。 */
  values: number[]
  /** 当前选中的范围下限（已应用到分级 spec 的首段 min）。 */
  min: number
  /** 当前选中的范围上限（已应用到分级 spec 的末段 max）。 */
  max: number
  anchor?: number
  /** 当前主题是否使用参考值标记。 */
  showAnchor?: boolean
  rampColors?: string[]
  rampId?: string
  reverseRamp?: boolean
  onChangeRange: (min: number, max: number) => void
  /** 重置范围：由父组件恢复完整样本分级，确保被裁掉的区间也能找回。 */
  onResetRange?: () => void
  onChangeAnchor?: (value: number) => void
  onFlipRamp: () => void
}

const BINS = 28

/** 纯 SVG 28 桶交互直方图（零第三方依赖）。 */
export function StyleHistogram(props: StyleHistogramProps) {
  const finiteValues = useMemo(
    () => props.values.filter(v => typeof v === 'number' && Number.isFinite(v)),
    [props.values],
  )
  const stats = useMemo(() => numericStatsOf(finiteValues), [finiteValues])
  const propSpan = Number.isFinite(props.max - props.min) && props.max > props.min ? props.max - props.min : 1
  const dataMin = stats ? stats.min : props.min
  const dataMax = stats ? stats.max : props.min + propSpan
  const displayMin = dataMax > dataMin ? dataMin : dataMin - 0.5
  const displayMax = dataMax > dataMin ? dataMax : dataMax + 0.5
  const span = displayMax - displayMin

  const bins = useMemo(() => {
    const counts = new Array<number>(BINS).fill(0)
    for (const v of finiteValues) {
      const idx = Math.min(BINS - 1, Math.max(0, Math.floor(((v - displayMin) / span) * BINS)))
      counts[idx] = (counts[idx] ?? 0) + 1
    }
    return counts
  }, [finiteValues, displayMin, span])
  const maxCount = Math.max(1, ...bins)

  const rampColors = props.rampColors?.length
    ? props.rampColors
    : (getColorRamp(props.rampId)?.colors ?? ['#eff6ff', '#3b82f6', '#1e3a8a'])

  const W = 320
  const H = 136
  const padL = 12
  const padR = 12
  const plotW = W - padL - padR
  const plotTop = 12
  const plotH = 72
  const xOf = (v: number) => padL + Math.max(0, Math.min(1, (v - displayMin) / span)) * plotW
  const gap = Math.max(span / 10000, 1e-9)
  const clampLo = (v: number, hi = props.max) => Math.max(displayMin, Math.min(v, Math.min(dataMax, hi - gap)))
  const clampHi = (v: number, lo = props.min) => Math.min(displayMax, Math.max(v, Math.max(displayMin, lo + gap)))

  const rangeRow = (label: string, value: number, minV: number, maxV: number, onChange: (v: number) => void) =>
    createElement(
      'div',
      { key: label, style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 5, fontSize: 12 } },
      createElement('span', { style: { width: 32, color: 'var(--geo-desc, #64748b)' } }, label),
      createElement('input', {
        type: 'range',
        min: minV,
        max: maxV,
        step: span / 200,
        value: value,
        style: { flex: 1, minWidth: 0, accentColor: 'var(--glb-accent, #0f766e)' },
        title: `${label}（样本范围 ${formatBreakNumber(displayMin)} ~ ${formatBreakNumber(displayMax)}）`,
        'aria-label': `直方图${label}`,
        onChange: (e: any) => onChange(Number(e.target.value)),
      }),
      createElement('input', {
        type: 'number',
        className: 'dsh-geo-input',
        value: Number(value.toFixed(4)),
        step: span / 100,
        style: { width: 88, height: 28, fontSize: 12 },
        'aria-label': `直方图${label}数值`,
        onChange: (e: any) => {
          const next = Number(e.target.value)
          if (e.target.value !== '' && Number.isFinite(next)) onChange(next)
        },
      }),
    )

  const ticks = [
    { tag: '最小值', value: displayMin },
    { tag: '-σ', value: stats ? stats.mean - stats.stdDev : displayMin + span * 0.25 },
    { tag: 'x̄', value: stats ? stats.mean : displayMin + span * 0.5 },
    { tag: '+σ', value: stats ? stats.mean + stats.stdDev : displayMin + span * 0.75 },
    { tag: '最大值', value: displayMax },
  ]

  const anchorValue = props.anchor ?? (stats ? stats.mean : (displayMin + displayMax) / 2)
  const showAnchor = Boolean(props.showAnchor && props.onChangeAnchor)

  return createElement(
    'div',
    {
      className: 'dsh-geo-style-histogram',
      'data-testid': 'smart-style-histogram',
      style: {
        width: '100%',
        padding: '10px 10px 8px',
        border: '1px solid var(--geo-border, #e2e8f0)',
        borderRadius: 8,
        background: 'var(--geo-widget, #ffffff)',
        boxSizing: 'border-box',
      },
    },
    createElement(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, marginBottom: 3 } },
      createElement('span', { style: { fontWeight: 600, color: 'var(--geo-fg, #0f172a)' } }, '样本分布（直方图）'),
      createElement('span', { style: { color: 'var(--geo-desc, #64748b)', fontSize: 11.5 } }, `${finiteValues.length} 个样本`),
    ),
    createElement(
      'svg',
      { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H, role: 'img', 'aria-label': '分级样本直方图' },
      // 选中范围外遮罩底色提示
      createElement('rect', {
        x: padL,
        y: plotTop,
        width: Math.max(0, xOf(Math.max(props.min, displayMin)) - padL),
        height: plotH,
        fill: '#94a3b8',
        opacity: 0.08,
      }),
      createElement('rect', {
        x: xOf(Math.min(props.max, displayMax)),
        y: plotTop,
        width: Math.max(0, padL + plotW - xOf(Math.min(props.max, displayMax))),
        height: plotH,
        fill: '#94a3b8',
        opacity: 0.08,
      }),
      ...bins.map((count, i) => {
        const binStart = displayMin + (i / BINS) * span
        const binMid = binStart + span / (2 * BINS)
        const barPos = (i + 0.5) / BINS
        const color = sampleAt(rampColors, props.reverseRamp ? 1 - barPos : barPos)
        const selected = binMid >= props.min - 1e-9 && binMid <= props.max + 1e-9
        const bh = (count / maxCount) * (plotH - 4)
        return createElement('rect', {
          key: `bin-${i}`,
          x: padL + (i * plotW) / BINS + 0.5,
          y: plotTop + plotH - bh,
          width: Math.max(1, plotW / BINS - 1.2),
          height: Math.max(count > 0 ? 1 : 0, bh),
          fill: color,
          opacity: selected ? 0.95 : 0.28,
          'data-bin': i,
        })
      }),
      // 选中范围边界竖线
      createElement('line', { x1: xOf(props.min), x2: xOf(props.min), y1: plotTop - 3, y2: plotTop + plotH, stroke: '#0f766e', strokeWidth: 1.8 }),
      createElement('line', { x1: xOf(props.max), x2: xOf(props.max), y1: plotTop - 3, y2: plotTop + plotH, stroke: '#0f766e', strokeWidth: 1.8 }),
      // 5 条统计参考线（浅色竖线）
      ...ticks.map((t, i) =>
        createElement('line', {
          key: `ref-${i}`,
          x1: xOf(t.value),
          x2: xOf(t.value),
          y1: plotTop,
          y2: plotTop + plotH,
          stroke: i === 2 ? '#64748b' : '#cbd5e1',
          strokeWidth: 1,
          strokeDasharray: i === 0 || i === 4 ? undefined : '2 2',
        }),
      ),
      // 参考值三角标记
      showAnchor
        ? createElement('path', {
            d: `M ${xOf(anchorValue)} ${plotTop + plotH + 2} L ${xOf(anchorValue) - 5} ${plotTop + plotH + 10} L ${xOf(anchorValue) + 5} ${plotTop + plotH + 10} Z`,
            fill: 'var(--glb-accent, #0f766e)',
          })
        : null,
      ...ticks.map((t, i) => {
        const tx = padL + (0.08 + i * 0.21) * plotW
        return createElement(
          'text',
          {
            key: `lbl-${i}`,
            x: tx,
            y: plotTop + plotH + 19,
            textAnchor: 'middle',
            fontSize: 11,
            fill: 'var(--geo-desc, #475569)',
          },
          createElement('tspan', { x: tx, fontWeight: i === 2 ? 700 : 400 }, t.tag),
          createElement('tspan', { x: tx, dy: 12 }, formatBreakNumber(t.value)),
        )
      }),
    ),
    rangeRow('下限', props.min, displayMin, Math.min(dataMax, props.max - gap), v =>
      props.onChangeRange(clampLo(v), clampHi(Math.max(props.max, clampLo(v) + gap), clampLo(v))),
    ),
    rangeRow('上限', props.max, Math.max(displayMin, props.min + gap), displayMax, v =>
      props.onChangeRange(clampLo(props.min, clampHi(v)), clampHi(v)),
    ),
    showAnchor
      ? createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12 } },
          createElement('span', { style: { color: 'var(--geo-desc, #64748b)' } }, '参考值'),
          createElement('input', {
            type: 'number',
            className: 'dsh-geo-input',
            value: Number(anchorValue.toFixed(4)),
            step: span / 100,
            style: { width: 112, height: 28, fontSize: 12 },
            'aria-label': '直方图参考值',
            onChange: (e: any) => {
              const v = Number(e.target.value)
              if (e.target.value !== '' && Number.isFinite(v)) props.onChangeAnchor!(Math.max(displayMin, Math.min(displayMax, v)))
            },
          }),
        )
      : null,
    createElement(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 6 } },
      createElement(
        'button',
        {
          type: 'button',
          className: 'dsh-geo-mini',
          style: { fontSize: 12, padding: '5px 10px' },
          title: '恢复样本完整范围并重新计算分级',
          onClick: () => (props.onResetRange ? props.onResetRange() : props.onChangeRange(displayMin, displayMax)),
        },
        '重置范围',
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'dsh-geo-mini',
          style: { fontSize: 12, padding: '5px 10px', color: 'var(--glb-accent, #0f766e)' },
          onClick: props.onFlipRamp,
          title: '翻转当前色带方向（与样式选项翻转按钮同步）',
        },
        '⇅ 翻转色带颜色',
      ),
    ),
  )
}
