import { createElement, useState, type ReactNode } from 'react'
import type { CustomBasemap, CustomBasemapType } from '@shared/protocol'
import { validateCustomBasemap } from '../tianditu'

export interface BasemapDialogProps {
  keyMasked?: string
  hasKey?: boolean
  basemaps: CustomBasemap[]
  saving?: boolean
  error?: string | null
  /** 天地图底图当前是否不可用（无网络 / 不可达 / 配置禁用），用于固定项置灰提示。 */
  tiandituDisabled?: boolean
  tiandituDisabledReason?: string
  onSave: (input: { key?: string; basemaps: CustomBasemap[] }) => void
  onClose: () => void
}

/** 与 host sanitizeBasemaps 的 30 条上限保持一致，避免“加了却被静默截断”。 */
const MAX_BASEMAPS = 30

function newId(): string {
  const suffix = Math.random().toString(36).slice(2, 8)
  return `bm-${Date.now().toString(36)}-${suffix}`
}

export function BasemapDialog(props: BasemapDialogProps) {
  const [key, setKey] = useState('')
  const [basemaps, setBasemaps] = useState<CustomBasemap[]>(props.basemaps)
  const [name, setName] = useState('')
  const [type, setType] = useState<CustomBasemapType>('mapserver')
  const [scheme, setScheme] = useState<'xyz' | 'tms'>('xyz')
  const [url, setUrl] = useState('')
  const [layer, setLayer] = useState('')
  const [style, setStyle] = useState('')
  const [matrixSet, setMatrixSet] = useState('')
  const [format, setFormat] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [validating, setValidating] = useState(false)

  async function addBasemap() {
    const trimmedName = name.trim()
    const trimmedUrl = url.trim()
    if (trimmedName === '') return setLocalError('请填写底图名称')
    if (basemaps.length >= MAX_BASEMAPS) {
      return setLocalError(`最多支持 ${MAX_BASEMAPS} 个自定义底图，请先移除不需要的底图`)
    }
    if (!/^https?:\/\//i.test(trimmedUrl)) return setLocalError('底图地址必须以 http:// 或 https:// 开头')
    if (type === 'wmts' && layer.trim() === '' && !/\{(level|col|row|z|x|y)\}/i.test(trimmedUrl)) {
      return setLocalError('WMTS 底图需要填写 Layer，或直接填写含 {level}/{col}/{row} 的模板地址')
    }
    const resolvedType: CustomBasemapType = type === 'xyz' && scheme === 'tms' ? 'tms' : type
    const item: CustomBasemap = {
      id: newId(),
      name: trimmedName,
      type: resolvedType,
      url: trimmedUrl,
      ...(resolvedType === 'wmts'
        ? {
            layer: layer.trim() || undefined,
            style: style.trim() || undefined,
            tileMatrixSet: matrixSet.trim() || undefined,
            format: format.trim() || undefined,
          }
        : resolvedType === 'tms' || resolvedType === 'xyz'
          ? { format: format.trim() || 'png' }
          : {}),
    }
    setValidating(true)
    setLocalError(null)
    try {
      await validateCustomBasemap(item)
      setBasemaps(previous => [...previous, item])
      setName('')
      setUrl('')
      setLayer('')
      setStyle('')
      setMatrixSet('')
      setFormat('')
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setValidating(false)
    }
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
      className: 'dsh-geo-mask is-blur',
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
            {
              className: `dsh-geo-bm-item is-fixed${props.tiandituDisabled ? ' is-disabled' : ''}`,
              title: props.tiandituDisabled ? props.tiandituDisabledReason ?? '当前不可用' : undefined,
            },
            createElement(
              'span',
              { className: 'dsh-geo-bm-name', title: '天地图矢量' },
              props.tiandituDisabled ? '天地图矢量（不可用）' : '天地图矢量',
            ),
            createElement(
              'span',
              { className: 'dsh-geo-bm-url', title: 'https://t0.tianditu.gov.cn/vec_w/wmts' },
              'https://t0.tianditu.gov.cn/vec_w/wmts',
            ),
            createElement('span', { className: 'dsh-geo-bm-op', title: '默认底图，不可移除' }, '—'),
          ),
          createElement(
            'div',
            {
              className: `dsh-geo-bm-item is-fixed${props.tiandituDisabled ? ' is-disabled' : ''}`,
              title: props.tiandituDisabled ? props.tiandituDisabledReason ?? '当前不可用' : undefined,
            },
            createElement(
              'span',
              { className: 'dsh-geo-bm-name', title: '天地图影像' },
              props.tiandituDisabled ? '天地图影像（不可用）' : '天地图影像',
            ),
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
          props.keyMasked ? `当前 ${props.keyMasked}，留空不修改` : '未配置 tk：请输入自己申请的天地图密钥',
          setKey,
          true,
        ),
      ),
      createElement(
        'div',
        { className: 'dsh-geo-bm-section' },
        createElement('h4', null, '添加自定义底图（仅支持 Web Mercator / EPSG:3857）'),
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
              createElement('option', { value: 'mapserver' }, 'GeoScene MapServer'),
              createElement('option', { value: 'imageserver' }, 'GeoScene ImageServer'),
              createElement('option', { value: 'wmts' }, 'OGC WMTS'),
              createElement('option', { value: 'xyz' }, 'XYZ/TMS'),
            ),
          ),
        ),
        field(
          '服务地址',
          input(
            url,
            type === 'mapserver'
              ? 'https://server/arcgis/rest/services/x/MapServer'
              : type === 'imageserver'
                ? 'https://server/arcgis/rest/services/x/ImageServer'
                : type === 'wmts'
                  ? 'https://server/wmts 或含 {z}/{x}/{y} 的完整 GetTile 模板'
                  : scheme === 'tms'
                    ? 'https://server/tiles（不含 /{level}/...）'
                    : 'https://server/tiles 或含 {z}/{x}/{y} 的模板',
            setUrl,
          ),
        ),
        type === 'wmts'
          ? createElement(
              'div',
              null,
              createElement(
                'p',
                { className: 'dsh-geo-hint' },
                '服务地址需配合 Layer 等参数；若直接填完整 GetTile 模板，模板内的图层、样式、矩阵集和格式以 URL 为准。',
              ),
              createElement(
                'div',
                { className: 'dsh-geo-bm-grid' },
                field('Layer', input(layer, '如：img_w', setLayer)),
                field('Style', input(style, '默认 default', setStyle)),
                field('TileMatrixSet', input(matrixSet, '默认 GoogleMapsCompatible', setMatrixSet)),
                field('Format', input(format, '默认 image/png', setFormat)),
              ),
            )
          : type === 'xyz'
            ? createElement(
                'div',
                { className: 'dsh-geo-bm-grid' },
                field(
                  '瓦片方案',
                  createElement(
                    'select',
                    {
                      className: 'dsh-geo-input dsh-geo-select',
                      value: scheme,
                      onChange: (event: { target: { value: 'xyz' | 'tms' } }) => setScheme(event.target.value),
                    },
                    createElement('option', { value: 'xyz' }, 'XYZ（左上原点）'),
                    createElement('option', { value: 'tms' }, 'TMS（左下原点）'),
                  ),
                ),
                field('瓦片扩展名', input(format, 'png 或 jpg', setFormat)),
              )
            : null,
        createElement(
          'div',
          { className: 'dsh-geo-row is-start' },
          createElement(
            'button',
            { className: 'dsh-geo-btn', disabled: validating || basemaps.length >= MAX_BASEMAPS, onClick: () => void addBasemap() },
            validating ? '校验中…' : '添加到底图列表',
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
