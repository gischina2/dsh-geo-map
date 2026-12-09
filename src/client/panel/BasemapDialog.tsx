import { createElement, useState, type ReactNode } from 'react'
import type { CustomBasemap, CustomBasemapType } from '@shared/protocol'

export interface BasemapDialogProps {
  keyMasked?: string
  hasKey?: boolean
  basemaps: CustomBasemap[]
  saving?: boolean
  error?: string | null
  onSave: (input: { key?: string; basemaps: CustomBasemap[] }) => void
  onClose: () => void
}

function newId(): string {
  const suffix = Math.random().toString(36).slice(2, 8)
  return `bm-${Date.now().toString(36)}-${suffix}`
}

export function BasemapDialog(props: BasemapDialogProps) {
  const [key, setKey] = useState('')
  const [basemaps, setBasemaps] = useState<CustomBasemap[]>(props.basemaps)
  const [name, setName] = useState('')
  const [type, setType] = useState<CustomBasemapType>('wmts')
  const [url, setUrl] = useState('')
  const [layer, setLayer] = useState('')
  const [style, setStyle] = useState('')
  const [matrixSet, setMatrixSet] = useState('')
  const [format, setFormat] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)

  function addBasemap() {
    const trimmedName = name.trim()
    const trimmedUrl = url.trim()
    if (trimmedName === '') return setLocalError('请填写底图名称')
    if (!/^https?:\/\//i.test(trimmedUrl)) return setLocalError('底图地址必须以 http:// 或 https:// 开头')
    if (type === 'wmts' && layer.trim() === '' && !/\{(level|col|row|z|x|y)\}/i.test(trimmedUrl)) {
      return setLocalError('WMTS 底图需要填写 Layer，或直接填写含 {level}/{col}/{row} 的模板地址')
    }
    const item: CustomBasemap = {
      id: newId(),
      name: trimmedName,
      type,
      url: trimmedUrl,
      ...(type === 'wmts'
        ? {
            layer: layer.trim() || undefined,
            style: style.trim() || undefined,
            tileMatrixSet: matrixSet.trim() || undefined,
            format: format.trim() || undefined,
          }
        : type === 'tms' || type === 'xyz'
          ? { format: format.trim() || 'png' }
          : {}),
    }
    setBasemaps(previous => [...previous, item])
    setName('')
    setUrl('')
    setLayer('')
    setStyle('')
    setMatrixSet('')
    setFormat('')
    setLocalError(null)
  }

  const field = (label: string, node: ReactNode) =>
    createElement(
      'label',
      { className: 'dsh-geo-bm-field' },
      createElement('span', { className: 'dsh-geo-bm-field-label' }, label),
      node,
    )

  const input = (value: string, placeholder: string, onChange: (value: string) => void, password = false) =>
    createElement('input', {
      className: 'dsh-geo-input',
      type: password ? 'password' : 'text',
      placeholder,
      value,
      onChange: (event: { target: { value: string } }) => onChange(event.target.value),
    })

  const errorNode = localError || props.error
    ? createElement('p', { className: 'dsh-geo-dialog-error' }, localError ?? props.error)
    : null

  return createElement(
    'div',
    {
      className: 'dsh-geo-mask',
      onMouseDown: (event: { target: unknown; currentTarget: unknown }) => {
        if (event.target === event.currentTarget) props.onClose()
      },
    },
    createElement(
      'div',
      { className: 'dsh-geo-dialog dsh-geo-basemap-dialog' },
      createElement(
        'div',
        { className: 'dsh-geo-dialog-head' },
        createElement('h3', null, '底图配置'),
        createElement(
          'button',
          { className: 'dsh-geo-dialog-close', 'aria-label': '关闭', onClick: props.onClose },
          '×',
        ),
      ),
      createElement(
        'div',
        { className: 'dsh-geo-dialog-body' },
        createElement(
          'div',
          { className: 'dsh-geo-bm-box' },
        createElement(
          'div',
          { className: 'dsh-geo-bm-head' },
          createElement('span', null, '底图名称'),
          createElement('span', null, '服务地址'),
          createElement('span', { className: 'dsh-geo-bm-op-head' }, '操作'),
        ),
        createElement(
          'div',
          { className: 'dsh-geo-bm-list' },
          createElement(
            'div',
            { className: 'dsh-geo-bm-item is-fixed' },
            createElement('span', { className: 'dsh-geo-bm-name', title: '天地图 矢量底图' }, '天地图 矢量底图'),
            createElement(
              'span',
              { className: 'dsh-geo-bm-url', title: 'https://t0.tianditu.gov.cn/vec_w/wmts' },
              'https://t0.tianditu.gov.cn/vec_w/wmts',
            ),
            createElement('span', { className: 'dsh-geo-bm-op', title: '默认底图，不可移除' }, '—'),
          ),
          createElement(
            'div',
            { className: 'dsh-geo-bm-item is-fixed' },
            createElement('span', { className: 'dsh-geo-bm-name', title: '天地图 影像底图' }, '天地图 影像底图'),
            createElement(
              'span',
              { className: 'dsh-geo-bm-url', title: 'https://t0.tianditu.gov.cn/img_w/wmts' },
              'https://t0.tianditu.gov.cn/img_w/wmts',
            ),
            createElement('span', { className: 'dsh-geo-bm-op', title: '默认底图，不可移除' }, '—'),
          ),
          ...basemaps.map(item =>
            createElement(
              'div',
              { className: 'dsh-geo-bm-item', key: item.id },
              createElement('span', { className: 'dsh-geo-bm-name', title: item.name }, item.name),
              createElement('span', { className: 'dsh-geo-bm-url', title: item.url }, item.url),
              createElement(
                'span',
                { className: 'dsh-geo-bm-op' },
                createElement(
                  'button',
                  {
                    className: 'dsh-geo-bm-remove',
                    title: '移除该底图',
                    'aria-label': `移除 ${item.name}`,
                    onClick: () => setBasemaps(previous => previous.filter(candidate => candidate.id !== item.id)),
                  },
                  '×',
                ),
              ),
            ),
          ),
        ),
      ),
      createElement(
        'div',
        { className: 'dsh-geo-bm-keyrow' },
        createElement('span', { className: 'dsh-geo-bm-keylabel' }, '天地图 tk'),
        input(
          key,
          props.keyMasked ? `当前 ${props.keyMasked}，留空不修改` : '输入天地图 tk',
          setKey,
          true,
        ),
      ),
      createElement(
        'div',
        { className: 'dsh-geo-bm-section' },
        createElement('h4', null, '添加自定义底图'),
        createElement(
          'div',
          { className: 'dsh-geo-bm-grid' },
          field('名称', input(name, '如：内网影像', setName)),
          field(
            '类型',
            createElement(
              'select',
              {
                className: 'dsh-geo-input dsh-geo-select',
                value: type,
                onChange: (event: { target: { value: CustomBasemapType } }) => setType(event.target.value),
              },
              createElement('option', { value: 'wmts' }, 'WMTS'),
              createElement('option', { value: 'xyz' }, 'XYZ'),
              createElement('option', { value: 'tms' }, 'TMS'),
              createElement('option', { value: 'mapserver' }, 'ArcGIS MapServer'),
            ),
          ),
        ),
        field(
          '服务地址',
          input(
            url,
            type === 'mapserver'
              ? 'https://server/arcgis/rest/services/x/MapServer'
              : type === 'tms'
                ? 'https://server/tiles（不含 /{level}/...）'
                : type === 'xyz'
                  ? 'https://server/tiles 或含 {z}/{x}/{y} 的模板'
                  : 'https://server/wmts 或含 {level}/{col}/{row} 的模板',
            setUrl,
          ),
        ),
        type === 'wmts'
          ? createElement(
              'div',
              { className: 'dsh-geo-bm-grid' },
              field('Layer', input(layer, '如：img_w', setLayer)),
              field('Style', input(style, '默认 default', setStyle)),
              field('TileMatrixSet', input(matrixSet, '默认 GoogleMapsCompatible', setMatrixSet)),
              field('Format', input(format, '默认 image/png', setFormat)),
            )
          : type === 'tms' || type === 'xyz'
            ? field('瓦片扩展名', input(format, 'png 或 jpg', setFormat))
            : null,
        createElement(
          'div',
          { className: 'dsh-geo-row is-start' },
          createElement(
            'button',
            { className: 'dsh-geo-btn', onClick: addBasemap },
            '添加到底图列表',
          ),
        ),
      ),
      ),
      errorNode,
      createElement(
        'div',
        { className: 'dsh-geo-row' },
        createElement('button', { className: 'dsh-geo-btn', onClick: props.onClose }, '取消'),
        createElement(
          'button',
          {
            className: 'dsh-geo-btn dsh-geo-btn-primary',
            disabled: props.saving,
            onClick: () => props.onSave({ key: key.trim() || undefined, basemaps }),
          },
          props.saving ? '保存中…' : '保存',
        ),
      ),
    ),
  )
}
