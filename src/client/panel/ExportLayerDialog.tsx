import { createElement, useState } from 'react'

export type ExportDialogFormat = 'geojson' | 'shapefile'

export interface ExportLayerDialogProps {
  /** 图层显示名称（用于说明与默认文件名）。 */
  title: string
  /** 数据源类型标识（如 geojson / shapefile）。 */
  sourceType: string
  /** 数据源类型中文标签。 */
  typeLabel?: string
  canExport: boolean
  disabledReason?: string
  exporting?: boolean
  error?: string | null
  downloadedName?: string | null
  onClose: () => void
  /** 点击「导出」时回调所选格式与用户确认的文件基础名（不含扩展名）。 */
  onExport: (format: ExportDialogFormat, baseName: string) => void
}

const ICONS: Record<string, string[]> = {
  file: ['M4 1.8h5.2L12 4.6v9.6H4Z', 'M9 1.8v3h3'],
  archive: ['M2.4 3h11.2v3H2.4Z', 'M3.4 6v7h9.2V6', 'M6.4 8.4h3.2'],
  download: ['M8 2.4v7.2', 'M5 6.8l3 3 3-3', 'M2.6 10.6v2.8h10.8v-2.8'],
}

function svgIcon(paths: string[], size = 18) {
  return createElement(
    'svg',
    {
      viewBox: '0 0 16 16',
      width: size,
      height: size,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
    paths.map((d, index) => createElement('path', { d, key: index })),
  )
}

export const EXPORT_FORMAT_META: Array<{
  id: ExportDialogFormat
  label: string
  ext: string
  badge: string
  desc: string
  icon: string[]
}> = [
  {
    id: 'geojson',
    label: 'GeoJSON',
    ext: '.geojson',
    badge: '通用交换',
    desc: '开放的标准矢量格式，保留全部几何与属性字段，适合 Web 地图与 GIS 平台交换。',
    icon: ICONS.file!,
  },
  {
    id: 'shapefile',
    label: 'Shapefile',
    ext: '.zip',
    badge: '桌面制图',
    desc: '将 .shp / .shx / .dbf / .prj 打包为 .zip，兼容 ArcGIS Pro、QGIS 等桌面软件。',
    icon: ICONS.archive!,
  },
]

/**
 * 导出图层弹窗（纯受控组件，便于单测与静态演示复用）。
 * 真实导出通过 onExport 回调触发下载；组件只负责界面与交互状态展示。
 */
export function ExportLayerDialog(props: ExportLayerDialogProps) {
  const {
    title,
    sourceType,
    typeLabel,
    canExport,
    disabledReason,
    exporting = false,
    error,
    downloadedName,
  } = props
  const [format, setFormat] = useState<ExportDialogFormat>('geojson')
  const [baseName, setBaseName] = useState(() => title.replace(/\.(geojson|json|zip|shp|csv)$/i, '') || 'layer')

  const meta = EXPORT_FORMAT_META.find(item => item.id === format) ?? EXPORT_FORMAT_META[0]!
  const canSubmit = canExport && !exporting && baseName.trim().length > 0
  const closeSafely = () => {
    if (!exporting) props.onClose()
  }

  return createElement(
    'div',
    {
      className: 'dsh-geo-mask dsh-geo-export-mask',
      'data-export-mask': 'true',
      onMouseDown: (event: { target: unknown; currentTarget: unknown }) => {
        if (event.target === event.currentTarget) closeSafely()
      },
    },
    createElement(
      'div',
      {
        className: 'dsh-geo-dialog dsh-geo-export-dialog',
        role: 'dialog',
        'aria-modal': true,
        'aria-label': '导出图层',
        'data-export-dialog': 'true',
      },
      createElement(
        'div',
        { className: 'dsh-geo-dialog-head' },
        createElement('h3', null, '导出图层'),
        createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-geo-dialog-close',
            'aria-label': '关闭导出弹窗',
            disabled: exporting,
            onClick: closeSafely,
          },
          '×',
        ),
      ),
      createElement(
        'p',
        { className: 'dsh-geo-export-sub' },
        `${title} · ${typeLabel ?? sourceType}（${sourceType}）`,
      ),
      createElement(
        'div',
        { className: 'dsh-geo-export-body' },
        createElement('div', { className: 'dsh-geo-export-sec-title' }, '导出格式'),
        createElement(
          'div',
          { className: 'dsh-geo-export-formats', role: 'radiogroup', 'aria-label': '导出格式' },
          ...EXPORT_FORMAT_META.map(item =>
            createElement(
              'button',
              {
                type: 'button',
                key: item.id,
                role: 'radio',
                'aria-checked': format === item.id,
                className: `dsh-geo-export-option${format === item.id ? ' is-selected' : ''}`,
                disabled: !canExport || exporting,
                'data-format': item.id,
                onClick: () => setFormat(item.id),
              },
              createElement('span', { className: 'dsh-geo-export-opt-icon' }, svgIcon(item.icon, 20)),
              createElement(
                'span',
                { className: 'dsh-geo-export-opt-main' },
                createElement(
                  'span',
                  { className: 'dsh-geo-export-opt-head' },
                  createElement('strong', null, item.label),
                  createElement('code', null, item.ext),
                  createElement('em', { className: 'dsh-geo-export-badge' }, item.badge),
                ),
                createElement('span', { className: 'dsh-geo-export-opt-desc' }, item.desc),
              ),
              createElement('span', { className: 'dsh-geo-export-radio', 'aria-hidden': true }),
            ),
          ),
        ),
        createElement('div', { className: 'dsh-geo-export-sec-title' }, '文件名称'),
        createElement(
          'div',
          { className: 'dsh-geo-export-name-row' },
          createElement('input', {
            type: 'text',
            className: 'dsh-geo-input dsh-geo-export-name-input',
            value: baseName,
            disabled: exporting,
            placeholder: '输入导出文件名',
            'aria-label': '导出文件名',
            onChange: (event: { target: { value: string } }) => setBaseName(event.target.value),
          }),
          createElement('span', { className: 'dsh-geo-export-ext' }, meta.ext),
        ),
        createElement(
          'p',
          { className: 'dsh-geo-export-note' },
          canExport
            ? `导出时服务端会将矢量数据转换并打包为 ${meta.label}，完成后自动下载到本地浏览器默认下载目录。`
            : (disabledReason ?? '该图层类型不支持导出。'),
        ),
        exporting
          ? createElement(
              'div',
              { className: 'dsh-geo-export-status is-busy', 'data-export-status': 'busy' },
              createElement('span', { className: 'dsh-geo-export-spinner', 'aria-hidden': true }),
              '正在转换并打包数据，数据量较大时可能需要数十秒…',
            )
          : null,
        !exporting && error
          ? createElement('div', { className: 'dsh-geo-dialog-error', 'data-export-status': 'error' }, error)
          : null,
        !exporting && downloadedName
          ? createElement(
              'div',
              { className: 'dsh-geo-export-status is-done', 'data-export-status': 'done' },
              `✓ 已生成并开始下载：${downloadedName}。若浏览器拦截下载，可点击「再次导出」。`,
            )
          : null,
      ),
      createElement(
        'div',
        { className: 'dsh-geo-dialog-foot dsh-geo-export-foot' },
        createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-geo-btn',
            disabled: exporting,
            onClick: closeSafely,
          },
          downloadedName && !error ? '完成' : '取消',
        ),
        createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-geo-btn dsh-geo-btn-primary',
            disabled: !canSubmit,
            'data-export-submit': 'true',
            onClick: () => props.onExport(format, baseName.trim()),
          },
          svgIcon(ICONS.download!, 14),
          exporting ? '导出中…' : downloadedName ? '再次导出' : '导出',
        ),
      ),
    ),
  )
}
