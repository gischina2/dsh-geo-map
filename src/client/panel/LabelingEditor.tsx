/**
 * 标注要素 / 标注样式编辑 UI（对应 GeoScene Online 的「标注要素」与「标注样式」面板）。
 *
 * 点、线、面图层复用同一套组件与配置模型：标注字段、表达式、过滤器、可见范围
 * 与样式编辑器都不区分几何类型，只由图层字段列表驱动。
 */
import { createElement, useEffect, useRef, useState } from 'react'
import type {
  GeoLabelClassSpec,
  GeoLabelClassStyle,
  GeoLabelingSpec,
  GeoLabelPlacement,
} from '@shared/types'
import {
  DEFAULT_LABEL_STYLE,
  createLabelClass,
  normalizeHex,
  normalizeLabeling,
} from '../map/labeling'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface LabelFieldOption {
  name: string
  alias: string
}

export interface LabelingSectionProps {
  fields: LabelFieldOption[]
  labeling?: GeoLabelingSpec
  disabled?: boolean
  onChange: (next: GeoLabelingSpec) => void
  onEditStyle: (classId: string) => void
}

export interface LabelStyleEditorProps {
  style: GeoLabelClassStyle
  onChange: (patch: Partial<GeoLabelClassStyle>) => void
}

const PLACEMENT_GRID: GeoLabelPlacement[] = [
  'above-left',
  'above-center',
  'above-right',
  'center-left',
  'center-center',
  'center-right',
  'below-left',
  'below-center',
  'below-right',
]

const PLACEMENT_LABEL: Record<GeoLabelPlacement, string> = {
  'above-left': '左上',
  'above-center': '上',
  'above-right': '右上',
  'center-left': '左',
  'center-center': '居中',
  'center-right': '右',
  'below-left': '左下',
  'below-center': '下',
  'below-right': '右下',
}

const COLOR_PRESETS = ['#ffffff', '#22c55e', '#3b82f6']

interface FontOption {
  family: string
  weight: 'normal' | 'bold'
  style: 'normal' | 'italic'
  /** 下拉框显示的名称（中文字体 + 字重/字形）。 */
  label: string
}

const FONT_OPTIONS: FontOption[] = [
  { family: 'Microsoft YaHei', weight: 'normal', style: 'normal', label: '微软雅黑 Regular' },
  { family: 'Microsoft YaHei', weight: 'bold', style: 'normal', label: '微软雅黑 Bold' },
  { family: 'SimSun', weight: 'normal', style: 'normal', label: '宋体 Regular' },
  { family: 'SimHei', weight: 'normal', style: 'normal', label: '黑体 Regular' },
  { family: 'KaiTi', weight: 'normal', style: 'normal', label: '楷体 Regular' },
  { family: 'FangSong', weight: 'normal', style: 'normal', label: '仿宋 Regular' },
  { family: 'DengXian', weight: 'normal', style: 'normal', label: '等线 Regular' },
  { family: 'Arial', weight: 'normal', style: 'normal', label: 'Arial Regular' },
  { family: 'Arial', weight: 'bold', style: 'normal', label: 'Arial Bold' },
  { family: 'Times New Roman', weight: 'normal', style: 'normal', label: 'Times New Roman Regular' },
  { family: 'Times New Roman', weight: 'bold', style: 'normal', label: 'Times New Roman Bold' },
  { family: 'Times New Roman', weight: 'normal', style: 'italic', label: 'Times New Roman Italic' },
  { family: 'Courier New', weight: 'normal', style: 'normal', label: 'Courier New Regular' },
]

function fontValueOf(style: Pick<GeoLabelClassStyle, 'fontFamily' | 'fontWeight' | 'fontStyle'>): string {
  return `${style.fontFamily}|${style.fontWeight}|${style.fontStyle}`
}

function fontLabelOf(value: string): string {
  const option = FONT_OPTIONS.find(item => `${item.family}|${item.weight}|${item.style}` === value)
  if (option) return option.label
  const [family = value, weight = 'normal', style = 'normal'] = value.split('|')
  const suffix = weight === 'bold' ? 'Bold' : style === 'italic' ? 'Italic' : 'Regular'
  return `${family} ${suffix}`
}

function formatNumber(value: number): string {
  return Number.isFinite(value) ? (Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)) : '0'
}

function Switch(props: {
  checked: boolean
  label: string
  disabled?: boolean
  onChange: (checked: boolean) => void
}): any {
  return createElement(
    'button',
    {
      type: 'button',
      role: 'switch',
      'aria-checked': props.checked,
      'aria-label': props.label,
      title: props.label,
      disabled: props.disabled,
      className: `dsh-geo-switch${props.checked ? ' is-on' : ''}`,
      onClick: () => props.onChange(!props.checked),
    },
    createElement('span', { className: 'dsh-geo-switch-thumb', 'aria-hidden': true }),
  )
}

/** 数值输入：允许直接键入（含负号 / 小数），合法值即时回写，失焦时恢复规范格式。 */
function LabelNumberField(props: {
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  title?: string
  compact?: boolean
  disabled?: boolean
  onChange: (value: number) => void
}): any {
  const [text, setText] = useState(formatNumber(props.value))
  useEffect(() => {
    setText(formatNumber(props.value))
  }, [props.value])
  return createElement(
    'span',
    { className: `dsh-geo-label-num${props.compact ? ' is-compact' : ''}` },
    createElement('input', {
      type: 'number',
      className: 'dsh-geo-label-num-input',
      value: text,
      min: props.min,
      max: props.max,
      step: props.step ?? 1,
      title: props.title,
      disabled: props.disabled,
      onChange: (event: { target: { value: string } }) => {
        const raw = event.target.value
        setText(raw)
        const parsed = Number.parseFloat(raw)
        if (!Number.isFinite(parsed)) return
        props.onChange(Math.max(props.min, Math.min(props.max, parsed)))
      },
      onBlur: () => setText(formatNumber(props.value)),
      onKeyDown: (event: { key: string; currentTarget: { blur: () => void } }) => {
        if (event.key === 'Enter') event.currentTarget.blur()
      },
    }),
    props.unit ? createElement('span', { className: 'dsh-geo-label-num-unit' }, props.unit) : null,
  )
}

function ColorControl(props: {
  value: string
  label: string
  onChange: (value: string) => void
}): any {
  const value = normalizeHex(props.value, '#111827')
  return createElement(
    'div',
    { className: 'dsh-geo-label-color-row' },
    createElement(
      'label',
      { className: 'dsh-geo-label-color-field', title: props.label },
      createElement('input', {
        type: 'color',
        className: 'dsh-geo-label-color-input',
        value,
        'aria-label': props.label,
        onChange: (event: { target: { value: string } }) => props.onChange(normalizeHex(event.target.value, value)),
      }),
      createElement('span', { className: 'dsh-geo-label-color-hex' }, value.toUpperCase()),
    ),
    createElement(
      'div',
      { className: 'dsh-geo-label-presets', role: 'group', 'aria-label': `${props.label}预设` },
      ...COLOR_PRESETS.map(preset =>
        createElement('button', {
          key: preset,
          type: 'button',
          className: `dsh-geo-label-preset${value.toLowerCase() === preset.toLowerCase() ? ' is-active' : ''}`,
          style: { backgroundColor: preset },
          title: `使用 ${preset.toUpperCase()}`,
          'aria-label': `使用 ${preset.toUpperCase()}`,
          onClick: () => props.onChange(preset),
        }),
      ),
    ),
  )
}

const LABEL_SCALE_STEPS = 19
/** 世界级比例尺（缩放级别 0）；滑块位置 0..19 对应对数比例尺。 */
const LABEL_WORLD_SCALE = 591657527.591555
const LABEL_EDGE_EPSILON = 0.05

function scaleToPos(scale: number | undefined, fallback: number): number {
  if (typeof scale !== 'number' || !(scale > 0)) return fallback
  const pos = Math.log2(LABEL_WORLD_SCALE / scale)
  if (!Number.isFinite(pos)) return fallback
  return Math.max(0, Math.min(LABEL_SCALE_STEPS, pos))
}

function posToScale(pos: number, edge: 'min' | 'max'): number {
  if (edge === 'min' && pos <= LABEL_EDGE_EPSILON) return 0
  if (edge === 'max' && pos >= LABEL_SCALE_STEPS - LABEL_EDGE_EPSILON) return 0
  return Math.round(LABEL_WORLD_SCALE / 2 ** pos)
}

function formatScale(scale: number): string {
  return scale > 0 ? `1:${Math.round(scale).toLocaleString('zh-CN')}` : '不限制'
}

/** 双滑块可见范围（世界 ↔ 房间）。位置 0..19 对应比例尺对数刻度。 */
function LabelRangeSlider(props: {
  minScale?: number
  maxScale?: number
  onChange: (minScale: number, maxScale: number) => void
}): any {
  const rawMin = scaleToPos(props.minScale, 0)
  const rawMax = scaleToPos(props.maxScale, LABEL_SCALE_STEPS)
  const minPos = Math.min(rawMin, rawMax)
  const maxPos = Math.max(rawMin, rawMax)
  const currentMinScale = typeof props.minScale === 'number' ? props.minScale : 0
  const currentMaxScale = typeof props.maxScale === 'number' ? props.maxScale : 0
  const pct = (value: number) => `${(value / LABEL_SCALE_STEPS) * 100}%`
  return createElement(
    'div',
    { className: 'dsh-geo-label-range' },
    createElement('div', { className: 'dsh-geo-label-range-track', 'aria-hidden': true }),
    createElement('div', {
      className: 'dsh-geo-label-range-fill',
      'aria-hidden': true,
      style: { left: pct(minPos), right: `${100 - (maxPos / LABEL_SCALE_STEPS) * 100}%` },
    }),
    createElement('input', {
      type: 'range',
      className: 'dsh-geo-label-range-input',
      min: 0,
      max: LABEL_SCALE_STEPS,
      step: 0.1,
      value: minPos,
      'aria-label': '可见范围起点（世界端）',
      title: `世界端：${formatScale(currentMinScale)}`,
      onChange: (event: { target: { value: string } }) => {
        const next = Math.min(Number.parseFloat(event.target.value), maxPos)
        props.onChange(posToScale(next, 'min'), currentMaxScale)
      },
    }),
    createElement('input', {
      type: 'range',
      className: 'dsh-geo-label-range-input',
      min: 0,
      max: LABEL_SCALE_STEPS,
      step: 0.1,
      value: maxPos,
      'aria-label': '可见范围终点（房间端）',
      title: `房间端：${formatScale(currentMaxScale)}`,
      onChange: (event: { target: { value: string } }) => {
        const next = Math.max(Number.parseFloat(event.target.value), minPos)
        props.onChange(currentMinScale, posToScale(next, 'max'))
      },
    }),
  )
}

function LabelIcon(): any {
  return createElement(
    'svg',
    { viewBox: '0 0 16 16', width: 14, height: 14, className: 'dsh-geo-label-icon', 'aria-hidden': true },
    createElement('path', {
      d: 'M10.6 2.3a1.7 1.7 0 0 1 2.4 2.4l-6.5 6.5-3.3.9.9-3.3 6.5-6.5Z',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }),
    createElement('path', { d: 'M9.4 3.5 11.8 5.9', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
  )
}

export function LabelingSection(props: LabelingSectionProps): any {
  const spec = normalizeLabeling(props.labeling)
  const disabled = props.disabled === true
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [exprOpen, setExprOpen] = useState<Record<string, boolean>>({})
  const [filterOpen, setFilterOpen] = useState<Record<string, boolean>>({})
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menuFor) return
    const onDown = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return
      setMenuFor(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuFor(null)
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuFor])

  const emit = (next: GeoLabelingSpec) => props.onChange(normalizeLabeling(next))

  const updateClass = (classId: string, patch: Partial<GeoLabelClassSpec>) => {
    emit({
      enabled: spec.enabled,
      classes: spec.classes.map(cls => (cls.id === classId ? { ...cls, ...patch } : cls)),
    })
  }

  const firstField = props.fields[0]?.name ?? ''
  const addClass = () => {
    const created = createLabelClass(spec.classes.length, firstField)
    emit({ enabled: true, classes: [...spec.classes, created] })
  }

  const toggleEnabled = (checked: boolean) => {
    if (checked && spec.classes.length === 0) {
      emit({ enabled: true, classes: [createLabelClass(0, firstField)] })
      return
    }
    emit({ ...spec, enabled: checked })
  }

  const changeField = (cls: GeoLabelClassSpec, field: string) => {
    const patch: Partial<GeoLabelClassSpec> = { field }
    // 标注类名称仍跟随旧字段（或为空 / 默认序号名）时，自动跟随新字段。
    const oldField = cls.field ?? ''
    if (!cls.name || cls.name === oldField || /^标注类 \d+$/.test(cls.name)) {
      if (field) patch.name = field
    }
    updateClass(cls.id, patch)
  }

  const commitRename = () => {
    if (!renaming) return
    const value = renaming.value.trim()
    if (value) updateClass(renaming.id, { name: value })
    setRenaming(null)
  }

  const removeClass = (classId: string) => {
    setMenuFor(null)
    emit({ enabled: spec.enabled, classes: spec.classes.filter(cls => cls.id !== classId) })
  }

  const hasRenderable = spec.classes.some(cls => Boolean((cls.expression ?? '').trim() || (cls.field ?? '').trim()))

  return createElement(
    'div',
    { className: 'dsh-geo-label-editor' },
    // 启用标注
    createElement(
      'div',
      { className: 'dsh-geo-label-toggle-row' },
      createElement('span', { className: 'dsh-geo-label-toggle-text' }, '启用标注'),
      createElement(Switch, {
        checked: spec.enabled,
        label: '启用标注',
        disabled,
        onChange: toggleEnabled,
      }),
    ),
    spec.enabled && spec.classes.length > 0 && !hasRenderable
      ? createElement('p', { className: 'dsh-geo-label-hint' }, '请为标注类选择标注字段或填写表达式，标注才会显示在地图上。')
      : null,
    // 标注类卡片列表
    createElement(
      'div',
      { className: 'dsh-geo-label-cards' },
      spec.classes.length === 0
        ? createElement('p', { className: 'dsh-geo-label-hint' }, '尚未添加标注类。点击下方按钮创建，点、线、面图层共用同一套标注配置。')
        : spec.classes.map(cls => {
            const isCollapsed = collapsed[cls.id] === true
            const isExprOpen = exprOpen[cls.id] === true
            const isFilterOpen = filterOpen[cls.id] === true
            const title = cls.name || cls.field || '标注类'
            return createElement(
              'div',
              { key: cls.id, className: `dsh-geo-label-card${isCollapsed ? ' is-collapsed' : ''}` },
              // 卡片头：图标 + 名称 + 折叠 + 更多菜单
              createElement(
                'div',
                { className: 'dsh-geo-label-card-head' },
                renaming && renaming.id === cls.id
                  ? createElement('input', {
                      className: 'dsh-geo-label-rename',
                      value: renaming.value,
                      autoFocus: true,
                      'aria-label': '标注类名称',
                      onChange: (event: { target: { value: string } }) =>
                        setRenaming({ id: cls.id, value: event.target.value }),
                      onBlur: commitRename,
                      onKeyDown: (event: { key: string }) => {
                        if (event.key === 'Enter') commitRename()
                        if (event.key === 'Escape') setRenaming(null)
                      },
                    })
                  : createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-geo-label-collapse',
                        'aria-expanded': !isCollapsed,
                        title: isCollapsed ? '展开标注类' : '收起标注类',
                        onClick: () => setCollapsed(prev => ({ ...prev, [cls.id]: !isCollapsed })),
                      },
                      createElement(LabelIcon, null),
                      createElement('span', { className: 'dsh-geo-label-card-name' }, title),
                    ),
                createElement(
                  'button',
                  {
                    type: 'button',
                    className: `dsh-geo-label-more${menuFor === cls.id ? ' is-open' : ''}`,
                    title: '标注类操作',
                    'aria-label': `${title} 更多操作`,
                    'aria-expanded': menuFor === cls.id,
                    onClick: () => setMenuFor(menuFor === cls.id ? null : cls.id),
                  },
                  '···',
                ),
                createElement('span', { className: 'dsh-geo-label-card-chev', 'aria-hidden': true }, '▾'),
              ),
              menuFor === cls.id
                ? createElement(
                    'div',
                    { className: 'dsh-geo-label-menu', ref: menuRef },
                    createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-geo-label-menu-item',
                        onClick: () => {
                          setMenuFor(null)
                          setRenaming({ id: cls.id, value: cls.name || cls.field || '' })
                        },
                      },
                      '重命名',
                    ),
                    createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-geo-label-menu-item is-danger',
                        onClick: () => removeClass(cls.id),
                      },
                      '删除标注类',
                    ),
                  )
                : null,
              isCollapsed
                ? null
                : createElement(
                    'div',
                    { className: 'dsh-geo-label-card-body' },
                    // 标注字段 + 表达式按钮
                    createElement(
                      'div',
                      { className: 'dsh-geo-label-field' },
                      createElement('span', { className: 'dsh-geo-label-caption' }, '标注字段'),
                      createElement(
                        'div',
                        { className: 'dsh-geo-label-field-ctl' },
                        createElement(
                          'select',
                          {
                            className: 'dsh-geo-input dsh-geo-label-select',
                            value: cls.field ?? '',
                            disabled,
                            'aria-label': '标注字段',
                            onChange: (event: { target: { value: string } }) => changeField(cls, event.target.value),
                          },
                          props.fields.length === 0
                            ? createElement('option', { value: cls.field ?? '' }, cls.field || '暂无字段')
                            : [
                                (cls.field ?? '') === ''
                                  ? createElement('option', { key: '__empty', value: '' }, '选择字段…')
                                  : null,
                                ...props.fields.map(field =>
                                  createElement(
                                    'option',
                                    { key: field.name, value: field.name },
                                    field.alias && field.alias !== field.name ? `${field.alias}（${field.name}）` : field.name,
                                  ),
                                ),
                              ],
                        ),
                        createElement(
                          'button',
                          {
                            type: 'button',
                            className: `dsh-geo-label-code-btn${isExprOpen ? ' is-active' : ''}`,
                            title: '编辑标注表达式（Arcade）',
                            'aria-label': '编辑标注表达式',
                            'aria-expanded': isExprOpen,
                            disabled,
                            onClick: () => setExprOpen(prev => ({ ...prev, [cls.id]: !isExprOpen })),
                          },
                          '</>',
                        ),
                      ),
                    ),
                    isExprOpen
                      ? createElement(
                          'div',
                          { className: 'dsh-geo-label-field' },
                          createElement('textarea', {
                            className: 'dsh-geo-label-expr',
                            value: cls.expression ?? '',
                            rows: 2,
                            disabled,
                            spellCheck: false,
                            placeholder: cls.field ? `$feature.${cls.field}` : '$feature.name',
                            'aria-label': '标注表达式',
                            onChange: (event: { target: { value: string } }) =>
                              updateClass(cls.id, { expression: event.target.value }),
                          }),
                          createElement(
                            'span',
                            { className: 'dsh-geo-label-hint' },
                            '留空时按所选字段自动生成表达式；填写 Arcade 表达式（如 $feature.name）后优先生效。',
                          ),
                        )
                      : null,
                    // Filter 过滤器
                    createElement(
                      'div',
                      { className: 'dsh-geo-label-field' },
                      createElement('span', { className: 'dsh-geo-label-caption' }, 'Filter'),
                      createElement(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-geo-label-picker',
                          title: cls.where?.trim() ? `过滤条件：${cls.where.trim()}` : '编辑标注过滤器',
                          'aria-expanded': isFilterOpen,
                          disabled,
                          onClick: () => setFilterOpen(prev => ({ ...prev, [cls.id]: !isFilterOpen })),
                        },
                        createElement(
                          'span',
                          { className: 'dsh-geo-label-picker-text' },
                          cls.where?.trim() ? cls.where.trim() : '编辑标注过滤器',
                        ),
                        createElement('span', { className: 'dsh-geo-label-picker-chev', 'aria-hidden': true }, '▾'),
                      ),
                      isFilterOpen
                        ? createElement(
                            'div',
                            { className: 'dsh-geo-label-filter-row' },
                            createElement('input', {
                              type: 'text',
                              className: 'dsh-geo-input dsh-geo-label-filter-input',
                              value: cls.where ?? '',
                              disabled,
                              spellCheck: false,
                              placeholder: "SQL 过滤，例如 status = 'open'",
                              'aria-label': '标注过滤器',
                              onChange: (event: { target: { value: string } }) =>
                                updateClass(cls.id, { where: event.target.value }),
                            }),
                            createElement(
                              'button',
                              {
                                type: 'button',
                                className: 'dsh-geo-mini',
                                title: '清除过滤器',
                                disabled,
                                onClick: () => updateClass(cls.id, { where: '' }),
                              },
                              '清除',
                            ),
                          )
                        : null,
                    ),
                    // 标注样式
                    createElement(
                      'div',
                      { className: 'dsh-geo-label-field' },
                      createElement('span', { className: 'dsh-geo-label-caption' }, '标注样式'),
                      createElement(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-geo-label-picker',
                          title: '编辑标注样式（字体 / 颜色 / 晕圈 / 背景 / 偏移）',
                          disabled,
                          onClick: () => props.onEditStyle(cls.id),
                        },
                        createElement('span', { className: 'dsh-geo-label-picker-text' }, '编辑标注样式'),
                        createElement('span', { className: 'dsh-geo-label-picker-chev', 'aria-hidden': true }, '▾'),
                      ),
                    ),
                    // 可见范围
                    createElement(
                      'div',
                      { className: 'dsh-geo-label-field' },
                      createElement('span', { className: 'dsh-geo-label-caption' }, '可见范围'),
                      createElement(LabelRangeSlider, {
                        minScale: cls.minScale,
                        maxScale: cls.maxScale,
                        onChange: (minScale: number, maxScale: number) =>
                          updateClass(cls.id, { minScale, maxScale }),
                      }),
                      createElement(
                        'div',
                        { className: 'dsh-geo-label-range-ends', 'aria-hidden': true },
                        createElement('span', null, '世界 ', createElement('i', null, '▾')),
                        createElement('span', null, '房间 ', createElement('i', null, '▾')),
                      ),
                    ),
                  ),
            )
          }),
    ),
    // 添加标注类
    createElement(
      'button',
      {
        type: 'button',
        className: 'dsh-geo-label-add',
        title: '添加标注类',
        disabled,
        onClick: addClass,
      },
      createElement('span', { className: 'dsh-geo-label-add-plus', 'aria-hidden': true }, '+'),
      '添加标注类',
    ),
  )
}

export function LabelStyleEditor(props: LabelStyleEditorProps): any {
  const style = props.style
  const patch = props.onChange
  const fontValue = fontValueOf(style)
  const fontOptions = FONT_OPTIONS.some(option => `${option.family}|${option.weight}|${option.style}` === fontValue)
    ? FONT_OPTIONS
    : [{ family: style.fontFamily, weight: style.fontWeight, style: style.fontStyle, label: fontLabelOf(fontValue) }, ...FONT_OPTIONS]

  const row = (key: string, label: string, control: any) =>
    createElement(
      'div',
      { className: 'dsh-geo-label-field-row', key },
      createElement('span', { className: 'dsh-geo-label-caption' }, label),
      control,
    )

  const transparencyRow = (value: number, title: string, onChange: (value: number) => void) =>
    createElement(
      'div',
      { className: 'dsh-geo-label-slider-row' },
      createElement('input', {
        type: 'range',
        className: 'dsh-geo-label-slider',
        min: 0,
        max: 100,
        step: 1,
        value,
        'aria-label': title,
        title,
        onChange: (event: { target: { value: string } }) => onChange(Number(event.target.value)),
      }),
      createElement(LabelNumberField, {
        value,
        min: 0,
        max: 100,
        step: 1,
        unit: '%',
        title,
        compact: true,
        onChange,
      }),
    )

  const toggleBlockHead = (key: string, label: string, checked: boolean, onChange: (checked: boolean) => void) =>
    createElement(
      'div',
      { className: 'dsh-geo-label-toggle-row', key },
      createElement('span', { className: 'dsh-geo-label-toggle-text' }, label),
      createElement(Switch, { checked, label, onChange }),
    )

  return createElement(
    'div',
    { className: 'dsh-geo-label-style-editor' },
    // 字体
    row(
      'font',
      '字体',
      createElement(
        'select',
        {
          className: 'dsh-geo-input dsh-geo-label-select',
          value: fontValue,
          'aria-label': '字体',
          title: '字体与字重',
          onChange: (event: { target: { value: string } }) => {
            const [family = style.fontFamily, weight = 'normal', fontStyle = 'normal'] = event.target.value.split('|')
            patch({
              fontFamily: family,
              fontWeight: weight === 'bold' ? 'bold' : 'normal',
              fontStyle: fontStyle === 'italic' ? 'italic' : 'normal',
            })
          },
        },
        ...fontOptions.map(option =>
          createElement(
            'option',
            { key: `${option.family}|${option.weight}|${option.style}`, value: `${option.family}|${option.weight}|${option.style}` },
            option.label,
          ),
        ),
      ),
    ),
    createElement(
      'p',
      { className: 'dsh-geo-label-font-hint' },
      '离线中文字形统一使用 Arial Unicode MS，字重与字号按所选生效。',
    ),
    // 大小
    row(
      'size',
      '大小',
      createElement(LabelNumberField, {
        value: style.fontSize,
        min: 1,
        max: 200,
        step: 1,
        title: '字号（points）',
        onChange: (value: number) => patch({ fontSize: value }),
      }),
    ),
    // 颜色
    row(
      'color',
      '颜色',
      createElement(ColorControl, {
        value: style.color,
        label: '文字颜色',
        onChange: (value: string) => patch({ color: value }),
      }),
    ),
    // 透明度
    row(
      'transparency',
      '透明度',
      transparencyRow(style.transparency, '文字透明度', (value: number) => patch({ transparency: value })),
    ),
    createElement('div', { className: 'dsh-geo-label-style-sep', key: 'sep-halo' }),
    // 晕圈
    toggleBlockHead('halo-head', '晕圈', style.haloEnabled, (checked: boolean) => patch({ haloEnabled: checked })),
    style.haloEnabled
      ? row(
          'halo-color',
          '颜色',
          createElement(ColorControl, {
            value: style.haloColor,
            label: '晕圈颜色',
            onChange: (value: string) => patch({ haloColor: value }),
          }),
        )
      : null,
    style.haloEnabled
      ? row(
          'halo-transparency',
          '透明度',
          transparencyRow(style.haloTransparency, '晕圈透明度', (value: number) => patch({ haloTransparency: value })),
        )
      : null,
    style.haloEnabled
      ? row(
          'halo-size',
          '大小',
          createElement(LabelNumberField, {
            value: style.haloSize,
            min: 0,
            max: 20,
            step: 0.5,
            title: '晕圈大小（points）',
            onChange: (value: number) => patch({ haloSize: value }),
          }),
        )
      : null,
    createElement('div', { className: 'dsh-geo-label-style-sep', key: 'sep-bg' }),
    // 背景
    toggleBlockHead('background-head', '背景', style.backgroundEnabled, (checked: boolean) =>
      patch({ backgroundEnabled: checked }),
    ),
    style.backgroundEnabled
      ? row(
          'background-color',
          '颜色',
          createElement(ColorControl, {
            value: style.backgroundColor,
            label: '背景颜色',
            onChange: (value: string) => patch({ backgroundColor: value }),
          }),
        )
      : null,
    style.backgroundEnabled
      ? row(
          'background-transparency',
          '透明度',
          transparencyRow(style.backgroundTransparency, '背景透明度', (value: number) =>
            patch({ backgroundTransparency: value }),
          ),
        )
      : null,
    createElement('div', { className: 'dsh-geo-label-style-sep', key: 'sep-offset' }),
    // 偏移
    createElement(
      'div',
      { className: 'dsh-geo-label-field-row', key: 'offset' },
      createElement('span', { className: 'dsh-geo-label-caption' }, '偏移'),
      createElement(
        'div',
        { className: 'dsh-geo-label-offset' },
        createElement(
          'div',
          { className: 'dsh-geo-label-offset-grid', role: 'group', 'aria-label': '标注位置' },
          ...PLACEMENT_GRID.map(anchor =>
            createElement('button', {
              key: anchor,
              type: 'button',
              className: `dsh-geo-label-anchor${style.placement === anchor ? ' is-active' : ''}`,
              title: PLACEMENT_LABEL[anchor],
              'aria-label': PLACEMENT_LABEL[anchor],
              'aria-pressed': style.placement === anchor,
              onClick: () => patch({ placement: anchor }),
            }),
          ),
        ),
        createElement(
          'div',
          { className: 'dsh-geo-label-offset-fields' },
          createElement(
            'div',
            { className: 'dsh-geo-label-offset-field' },
            createElement('span', { className: 'dsh-geo-label-offset-label' }, '偏移 X'),
            createElement(LabelNumberField, {
              value: style.offsetX,
              min: -200,
              max: 200,
              step: 1,
              title: '水平偏移（points）',
              onChange: (value: number) => patch({ offsetX: value }),
            }),
          ),
          createElement(
            'div',
            { className: 'dsh-geo-label-offset-field' },
            createElement('span', { className: 'dsh-geo-label-offset-label' }, '偏移 Y'),
            createElement(LabelNumberField, {
              value: style.offsetY,
              min: -200,
              max: 200,
              step: 1,
              title: '垂直偏移（points）',
              onChange: (value: number) => patch({ offsetY: value }),
            }),
          ),
        ),
      ),
    ),
  )
}

/** 供上层判断标注类是否有可渲染内容 / 默认样式引用。 */
export { DEFAULT_LABEL_STYLE }
