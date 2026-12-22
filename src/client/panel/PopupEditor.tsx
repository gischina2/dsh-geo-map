import { createElement, useEffect, useState } from 'react'
import type { GeoLayerDescriptor, GeoPopupSpec } from '@shared/types'

export interface PopupEditorProps {
  descriptor: GeoLayerDescriptor
  title: string
  /** 图层字段列表（name + alias），来自 MapPanel 的 layerFields。 */
  fields: Array<{ name: string; alias: string }>
  onSave: (popup: GeoPopupSpec) => void
  onClose: () => void
}

type FieldRow = { name: string; alias: string; enabled: boolean; label: string }

function svgIcon(paths: string[], size = 14) {
  return createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
    ...paths.map((d, index) => createElement('path', { d, key: index })),
  )
}

const ICON_SAVE = ['M2.5 2.5h8.4l2.6 2.6v8.4H2.5Z', 'M5 2.5v4h5.2v-4', 'M5 13.5V9.2h6']

/**
 * 由 descriptor.popup + 图层字段初始化编辑行。
 * - 若配置了 popup.fields，按配置顺序；未列出的字段追加在后（默认关闭）。
 * - 若未配置，全部字段默认开启，显示名用 source alias。
 */
function initRows(descriptor: GeoLayerDescriptor, fields: Array<{ name: string; alias: string }>): FieldRow[] {
  const configured = descriptor.popup?.fields
  const byName = new Map(fields.map(f => [f.name, f.alias]))
  if (configured?.length) {
    const rows: FieldRow[] = configured.map(f => ({
      name: f.name,
      alias: byName.get(f.name) ?? f.name,
      enabled: true,
      label: f.label ?? f.name,
    }))
    const seen = new Set(configured.map(f => f.name))
    for (const f of fields) {
      if (!seen.has(f.name)) rows.push({ name: f.name, alias: f.alias, enabled: false, label: f.alias })
    }
    return rows
  }
  return fields.map(f => ({ name: f.name, alias: f.alias, enabled: true, label: f.alias }))
}

export function PopupEditor(props: PopupEditorProps) {
  const [popupTitle, setPopupTitle] = useState(() => props.descriptor.popup?.title ?? props.title)
  const [rows, setRows] = useState<FieldRow[]>(() => initRows(props.descriptor, props.fields))

  // 图层切换时重新初始化（组件以 descriptor.id 为 key，一般无需；这里防御字段晚到）。
  useEffect(() => {
    setPopupTitle(props.descriptor.popup?.title ?? props.title)
    setRows(initRows(props.descriptor, props.fields))
  }, [props.descriptor.id, props.fields.length])

  function toggleRow(name: string) {
    setRows(previous => previous.map(row => (row.name === name ? { ...row, enabled: !row.enabled } : row)))
  }

  function changeLabel(name: string, label: string) {
    setRows(previous => previous.map(row => (row.name === name ? { ...row, label } : row)))
  }

  function save() {
    const fields = rows
      .filter(row => row.enabled)
      .map(row => ({ name: row.name, label: row.label.trim() || row.alias || row.name }))
    props.onSave({ title: popupTitle, fields })
  }

  const enabledCount = rows.filter(row => row.enabled).length

  const fieldList =
    rows.length === 0
      ? createElement('p', { className: 'dsh-geo-dialog-error' }, '该图层暂无可配置字段')
      : createElement(
          'div',
          { className: 'dsh-geo-popup-list' },
          ...rows.map(row =>
            createElement(
              'div',
              { className: `dsh-geo-popup-row${row.enabled ? '' : ' is-off'}`, key: row.name },
              createElement('input', {
                type: 'checkbox',
                checked: row.enabled,
                title: `显示字段 ${row.name}`,
                onChange: () => toggleRow(row.name),
              }),
              createElement('span', { className: 'dsh-geo-popup-name', title: row.name }, row.name),
              createElement('input', {
                type: 'text',
                className: 'dsh-geo-popup-alias',
                value: row.label,
                disabled: !row.enabled,
                placeholder: row.alias || row.name,
                title: '显示名称',
                onChange: (event: { target: { value: string } }) => changeLabel(row.name, event.target.value),
              }),
            ),
          ),
        )

  const body = createElement(
    'div',
    { className: 'dsh-geo-dialog-body' },
    createElement(
      'label',
      { className: 'dsh-geo-popup-field' },
      createElement('span', { className: 'dsh-geo-popup-label' }, '弹窗标题'),
      createElement('input', {
        type: 'text',
        className: 'dsh-geo-popup-input',
        value: popupTitle,
        placeholder: '留空则使用图层名称',
        onChange: (event: { target: { value: string } }) => setPopupTitle(event.target.value),
      }),
    ),
    createElement(
      'div',
      { className: 'dsh-geo-popup-section-head' },
      createElement('span', null, `显示字段（已选 ${enabledCount} / ${rows.length}）`),
    ),
    fieldList,
  )

  const foot = createElement(
    'div',
    { className: 'dsh-geo-dialog-foot' },
    createElement('button', { type: 'button', className: 'dsh-geo-btn', onClick: props.onClose }, '取消'),
    createElement(
      'button',
      { type: 'button', className: 'dsh-geo-btn dsh-geo-btn-primary', onClick: save },
      svgIcon(ICON_SAVE, 13),
      '保存',
    ),
  )

  const dialog = createElement(
    'div',
    { className: 'dsh-geo-dialog dsh-geo-popup-dialog' },
    createElement(
      'div',
      { className: 'dsh-geo-dialog-head' },
      createElement('h3', null, '弹窗配置'),
      createElement(
        'button',
        { className: 'dsh-geo-dialog-close', 'aria-label': '关闭', onClick: props.onClose },
        '×',
      ),
    ),
    body,
    foot,
  )

  return createElement(
    'div',
    {
      className: 'dsh-geo-mask is-blur',
      onMouseDown: (event: { target: unknown; currentTarget: unknown }) => {
        if (event.target === event.currentTarget) props.onClose()
      },
    },
    dialog,
  )
}
