import { createElement, useEffect, useMemo, useRef, useState } from 'react'
import type { LayerAttributesResponse } from '@shared/protocol'
import type { GeoLayerDescriptor } from '@shared/types'
import type { HostBridge } from '../hostBridge'

export interface AttributeTableProps {
  descriptor: GeoLayerDescriptor
  title: string
  bridge: HostBridge
  onClose: () => void
  /** 选中行变化时上报原始行号（0 起，对应数据源要素顺序），用于地图高亮。 */
  onSelectionChange?: (indices: number[]) => void
  /** 初始搜索过滤词（对话入口 geo_attribute_table 可带关键词打开）。 */
  initialKeyword?: string
}

type SortState = { key: string; direction: 'asc' | 'desc' } | null

/**
 * 属性表列宽固定：由列名（稳定）计算，不依赖单元格内容。
 * 虚拟滚动下可见行不断变化，若列宽随内容计算会导致滚动时左右晃动。
 */
const ATTR_INDEX_W = 40
function attrColumnWidth(column: string): number {
  // 中文按双宽估算，夹在合理区间；长文本由 CSS ellipsis 截断。
  const units = [...column].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 2 : 1), 0)
  return Math.max(104, Math.min(260, units * 9 + 56))
}

const ICON_TABLE = [
  'M2.2 3.2h11.6v9.6H2.2Z',
  'M2.2 6.4h11.6',
  'M6.4 3.2v9.6',
  'M10.4 3.2v9.6',
]
const ICON_SEARCH = ['M7.1 2.4a4.7 4.7 0 1 0 0 9.4 4.7 4.7 0 0 0 0-9.4Z', 'M10.6 10.6 13.6 13.6']
const ICON_FIELDS = [
  'M2.4 4.2h11.2',
  'M2.4 8h11.2',
  'M2.4 11.8h11.2',
  'M5.4 2.6v10.8',
]
const ICON_REFRESH = ['M13 8a5 5 0 1 1-1.6-3.7', 'M13.2 2.6v3.2H10']
const ICON_DOWNLOAD = ['M8 2.4v7.4', 'M5.1 7.2 8 10.1l2.9-2.9', 'M2.8 12.8h10.4']
const ICON_CLOSE = ['M3.6 3.6l8.8 8.8', 'M12.4 3.6l-8.8 8.8']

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

function displayValue(value: unknown): string {
  if (value == null) return '—'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—'
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)))
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

function isBlank(value: unknown): boolean {
  return value == null || value === ''
}

function compareValues(a: unknown, b: unknown): number {
  if (isBlank(a) && isBlank(b)) return 0
  if (isBlank(a)) return 1
  if (isBlank(b)) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  return String(a).localeCompare(String(b), 'zh-CN', { numeric: true, sensitivity: 'base' })
}

function csvCell(value: unknown): string {
  const text = displayValue(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function downloadCsv(filename: string, columns: string[], rows: Array<Record<string, unknown>>) {
  const lines = [columns.map(csvCell).join(','), ...rows.map(row => columns.map(column => csvCell(row[column])).join(','))]
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename.toLowerCase().endsWith('.csv') ? filename : `${filename}.csv`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function AttributeTable(props: AttributeTableProps) {
  const { descriptor, title, bridge, onClose, onSelectionChange, initialKeyword } = props
  const [data, setData] = useState<LayerAttributesResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState(initialKeyword ?? '')
  const [sort, setSort] = useState<SortState>(null)
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(() => new Set())
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const [fieldsOpen, setFieldsOpen] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const [dockHeight, setDockHeight] = useState<number | null>(null)
  const isRemoteService = descriptor.sourceType === 'featureserver'
  const [remoteKeyword, setRemoteKeyword] = useState(() => (initialKeyword ?? '').trim())
  const loadedLayerRef = useRef<string | null>(null)
  const hasDataRef = useRef(false)
  const fieldsRef = useRef<HTMLDivElement | null>(null)
  const dockRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const selectionChangeRef = useRef(onSelectionChange)
  selectionChangeRef.current = onSelectionChange

  // 虚拟滚动：属性表可能有上万行 × 几十列，一次性渲染全部行会创建十几万个
  // DOM 单元格并冻结主线程。这里只渲染视口附近的行，用占位行撑开滚动高度。
  // 行高与表头高度必须与 styles.ts 中的固定值保持一致（ROW_H / HEADER_H）。
  const ROW_H = 27
  const HEADER_H = 29
  const OVERSCAN = 8
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportH, setViewportH] = useState(480)

  // 选中行变化时通知地图高亮对应要素（含加载/切换图层时的清空）。
  useEffect(() => {
    selectionChangeRef.current?.([...selected])
  }, [selected])

  // 在线 FeatureServer：关键字变化后防抖走服务端查询，返回匹配的全部记录。
  useEffect(() => {
    if (!isRemoteService) return
    const timer = setTimeout(() => setRemoteKeyword(query.trim()), 350)
    return () => clearTimeout(timer)
  }, [isRemoteService, query])

  useEffect(() => {
    let cancelled = false
    const firstLoad = loadedLayerRef.current !== descriptor.id || !hasDataRef.current
    if (firstLoad) setLoading(true)
    setError(null)
    setSelected(new Set())
    setAnchor(null)
    bridge
      .attributes(descriptor, undefined, isRemoteService ? remoteKeyword : undefined)
      .then(response => {
        if (cancelled) return
        if (!response.ok) {
          if (firstLoad) {
            hasDataRef.current = false
            setData(null)
          }
          setError(response.error?.hint ? `${response.error.message}（${response.error.hint}）` : response.error?.message ?? '读取属性失败')
        } else {
          loadedLayerRef.current = descriptor.id
          hasDataRef.current = true
          setData(response)
        }
      })
      .catch(err => {
        if (cancelled) return
        if (firstLoad) {
          hasDataRef.current = false
          setData(null)
        }
        setError(err instanceof Error ? err.message : '读取属性失败')
      })
      .finally(() => {
        if (!cancelled && firstLoad) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // 仅图层 id、关键字（服务端模式）或手动刷新时重新读取；样式/透明度等描述符更新不重复请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, descriptor.id, reloadToken, isRemoteService, remoteKeyword])

  // 切换图层（或对话入口更换关键词）时重置视图状态
  useEffect(() => {
    setQuery(initialKeyword ?? '')
    setRemoteKeyword((initialKeyword ?? '').trim())
    setSort(null)
    setHiddenColumns(new Set())
    setFieldsOpen(false)
  }, [descriptor.id, initialKeyword])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (fieldsOpen) setFieldsOpen(false)
        else onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [fieldsOpen, onClose])

  useEffect(() => {
    if (!fieldsOpen) return
    const onMouseDown = (event: MouseEvent) => {
      if (fieldsRef.current && !fieldsRef.current.contains(event.target as Node)) setFieldsOpen(false)
    }
    window.addEventListener('mousedown', onMouseDown)
    return () => window.removeEventListener('mousedown', onMouseDown)
  }, [fieldsOpen])

  // 顶部边缘拖拽调整停靠高度
  const startResize = (event: { clientY: number; preventDefault: () => void }) => {
    event.preventDefault()
    const dock = dockRef.current
    if (!dock) return
    const startY = event.clientY
    const startHeight = dock.getBoundingClientRect().height
    const onMove = (moveEvent: MouseEvent) => {
      const next = startHeight + (startY - moveEvent.clientY)
      const max = Math.max(220, (dock.parentElement?.clientHeight ?? window.innerHeight) - 140)
      setDockHeight(Math.round(Math.max(150, Math.min(max, next))))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const columns = data?.columns ?? []
  const rows = data?.rows ?? []
  const total = data?.total ?? rows.length
  const visibleColumns = useMemo(() => columns.filter(column => !hiddenColumns.has(column)), [columns, hiddenColumns])
  // 固定总宽 = 序号列 + 各数据列；table-layout:fixed 下由 colgroup 精确分配。
  const tableWidth = ATTR_INDEX_W + visibleColumns.reduce((sum, column) => sum + attrColumnWidth(column), 0)

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const indexed = rows.map((row, index) => ({ row, index }))
    if (isRemoteService || !needle) return indexed
    return indexed.filter(({ row }) =>
      columns.some(column => {
        const value = row[column]
        if (value == null) return false
        return displayValue(value).toLowerCase().includes(needle)
      }),
    )
  }, [rows, columns, query])

  const sorted = useMemo(() => {
    if (!sort) return filtered
    const next = [...filtered]
    next.sort((a, b) => {
      const diff = compareValues(a.row[sort.key], b.row[sort.key])
      return sort.direction === 'asc' ? diff : -diff
    })
    return next
  }, [filtered, sort])

  // 虚拟滚动窗口：根据滚动位置与视口高度算出可见行区间（含少量 overscan）。
  const totalRows = sorted.length
  const startIndex = Math.max(0, Math.floor(Math.max(0, scrollTop - HEADER_H) / ROW_H) - OVERSCAN)
  const endIndex = Math.min(totalRows, Math.ceil((scrollTop + viewportH - HEADER_H) / ROW_H) + OVERSCAN)
  const visibleRows = sorted.slice(startIndex, endIndex)
  const topPad = startIndex * ROW_H
  const bottomPad = Math.max(0, (totalRows - endIndex) * ROW_H)

  // 数据 / 筛选 / 排序变化后，滚动位置可能超出新内容范围，重置回顶部。
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = 0
    setScrollTop(0)
  }, [descriptor.id, query, sort, reloadToken])

  // 绑定滚动容器：读取滚动偏移并跟踪视口高度（ResizeObserver）。
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => setScrollTop(el.scrollTop)
    el.addEventListener('scroll', onScroll, { passive: true })
    setViewportH(el.clientHeight || 480)
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => setViewportH(el.clientHeight || 480))
    observer?.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      observer?.disconnect()
    }
  }, [loading, error])

  const toggleSort = (key: string) => {
    setSort(current => {
      if (!current || current.key !== key) return { key, direction: 'asc' }
      if (current.direction === 'asc') return { key, direction: 'desc' }
      return null
    })
  }

  const selectRow = (rowIndex: number, event: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => {
    const additive = Boolean(event.ctrlKey || event.metaKey)
    if (event.shiftKey && anchor != null) {
      const visibleOrder = sorted.map(item => item.index)
      const from = visibleOrder.indexOf(anchor)
      const to = visibleOrder.indexOf(rowIndex)
      if (from >= 0 && to >= 0) {
        const [start, end] = from <= to ? [from, to] : [to, from]
        const range = visibleOrder.slice(start, end + 1)
        setSelected(current => {
          const next = additive ? new Set(current) : new Set<number>()
          for (const index of range) next.add(index)
          return next
        })
        return
      }
    }
    if (additive) {
      setSelected(current => {
        const next = new Set(current)
        if (next.has(rowIndex)) next.delete(rowIndex)
        else next.add(rowIndex)
        return next
      })
      setAnchor(rowIndex)
      return
    }
    setSelected(current => (current.size === 1 && current.has(rowIndex) ? new Set() : new Set([rowIndex])))
    setAnchor(rowIndex)
  }

  const toggleColumn = (column: string) => {
    setHiddenColumns(current => {
      const next = new Set(current)
      if (next.has(column)) next.delete(column)
      else next.add(column)
      return next
    })
  }

  const handleExport = () => {
    const exportColumns = visibleColumns.length > 0 ? visibleColumns : columns
    const exportRows = sorted.map(item => item.row)
    if (exportRows.length === 0) return
    downloadCsv(title || 'attributes', exportColumns, exportRows)
  }

  const sortIndicator = (column: string) => {
    if (!sort || sort.key !== column) return null
    return createElement('span', { className: 'dsh-geo-attr-sort' }, sort.direction === 'asc' ? '▲' : '▼')
  }

  return (
    <section
      ref={dockRef}
      className="dsh-geo-attr-dock"
      aria-label="属性表"
      style={dockHeight ? { flex: '0 0 auto', height: `${dockHeight}px` } : undefined}
    >
      <div
        className="dsh-geo-attr-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label="拖动调整属性表高度"
        title="拖动调整属性表高度"
        onMouseDown={startResize}
      />
      <div className="dsh-geo-attr-head">
        <div className="dsh-geo-attr-title" title={`属性表 - ${title}`}>
          <span className="dsh-geo-attr-title-icon">{svgIcon(ICON_TABLE, 14)}</span>
          <span className="dsh-geo-attr-title-text">属性表 - {title}</span>
        </div>
        <div className="dsh-geo-attr-actions">
          <div className="dsh-geo-attr-fields" ref={fieldsRef}>
            <button
              type="button"
              className={`dsh-geo-attr-btn${fieldsOpen ? ' is-active' : ''}`}
              title="显示或隐藏字段"
              disabled={columns.length === 0}
              onClick={() => setFieldsOpen(open => !open)}
            >
              {svgIcon(ICON_FIELDS, 13)}
              <span>字段</span>
              {hiddenColumns.size > 0 ? <span className="dsh-geo-attr-count">{hiddenColumns.size}</span> : null}
            </button>
            {fieldsOpen ? (
              <div className="dsh-geo-attr-fields-menu" role="menu">
                <div className="dsh-geo-attr-fields-head">
                  <span>显示字段</span>
                  {hiddenColumns.size > 0 ? (
                    <button type="button" onClick={() => setHiddenColumns(new Set())}>
                      全部显示
                    </button>
                  ) : null}
                </div>
                {columns.map(column => (
                  <label key={column} className="dsh-geo-attr-field-item" title={column}>
                    <input type="checkbox" checked={!hiddenColumns.has(column)} onChange={() => toggleColumn(column)} />
                    <span>{column}</span>
                  </label>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="dsh-geo-attr-btn is-primary"
            title="导出当前筛选结果为 CSV"
            disabled={loading || Boolean(error) || sorted.length === 0}
            onClick={handleExport}
          >
            {svgIcon(ICON_DOWNLOAD, 13)}
            <span>导出</span>
          </button>
          <button
            type="button"
            className="dsh-geo-attr-iconbtn"
            title="重新读取属性"
            aria-label="刷新"
            disabled={loading}
            onClick={() => setReloadToken(value => value + 1)}
          >
            {svgIcon(ICON_REFRESH, 14)}
          </button>
        </div>
        <div className="dsh-geo-attr-tools">
          <div className="dsh-geo-attr-search">
            <span className="dsh-geo-attr-search-icon">{svgIcon(ICON_SEARCH, 13)}</span>
            <input
              type="search"
              value={query}
              placeholder={isRemoteService ? '搜索属性（在线查询）...' : '搜索属性...'}
              aria-label="搜索属性"
              disabled={Boolean(error) || (loading && !data)}
              onChange={event => setQuery(event.target.value)}
            />
            {query ? (
              <button type="button" className="dsh-geo-attr-search-clear" title="清空搜索" onClick={() => setQuery('')}>
                ×
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="dsh-geo-attr-iconbtn dsh-geo-attr-close"
            title="关闭属性表"
            aria-label="关闭属性表"
            onClick={onClose}
          >
            {svgIcon(ICON_CLOSE, 14)}
          </button>
        </div>
      </div>

      <div className="dsh-geo-attr-body">
        {loading ? (
          <div className="dsh-geo-attr-state">
            <span className="dsh-geo-attr-spinner" aria-hidden="true" />
            <span>正在读取属性…</span>
          </div>
        ) : error ? (
          <div className="dsh-geo-attr-state is-error">
            <span>{error}</span>
            <button type="button" className="dsh-geo-attr-retry" onClick={() => setReloadToken(value => value + 1)}>
              重试
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className="dsh-geo-attr-state">该图层没有要素记录。</div>
        ) : sorted.length === 0 ? (
          <div className="dsh-geo-attr-state">没有匹配「{query.trim()}」的记录。</div>
        ) : (
          <div className="dsh-geo-attr-scroll" ref={scrollRef}>
            <table className="dsh-geo-attr-table" style={{ width: tableWidth }}>
              <colgroup>
                <col style={{ width: ATTR_INDEX_W }} />
                {visibleColumns.map(column => (
                  <col key={column} style={{ width: attrColumnWidth(column) }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th className="dsh-geo-attr-index" title="要素序号">
                    #
                  </th>
                  {visibleColumns.map(column => (
                    <th
                      key={column}
                      className={`dsh-geo-attr-th${sort?.key === column ? ' is-sorted' : ''}`}
                      title={`${column} · 点击排序`}
                      onClick={() => toggleSort(column)}
                    >
                      <span className="dsh-geo-attr-th-label">{column}</span>
                      {sortIndicator(column)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {topPad > 0 ? (
                  <tr className="dsh-geo-attr-spacer" aria-hidden="true">
                    <td colSpan={visibleColumns.length + 1} style={{ height: `${topPad}px` }} />
                  </tr>
                ) : null}
                {visibleRows.map(({ row, index }) => (
                  <tr
                    key={index}
                    className={`dsh-geo-attr-tr${selected.has(index) ? ' is-selected' : ''}`}
                    onClick={event => selectRow(index, event)}
                  >
                    <td className="dsh-geo-attr-index">{index + 1}</td>
                    {visibleColumns.map(column => {
                      const text = displayValue(row[column])
                      return (
                        <td key={column} className={isBlank(row[column]) ? 'is-null' : undefined} title={text}>
                          {text}
                        </td>
                      )
                    })}
                  </tr>
                ))}
                {bottomPad > 0 ? (
                  <tr className="dsh-geo-attr-spacer" aria-hidden="true">
                    <td colSpan={visibleColumns.length + 1} style={{ height: `${bottomPad}px` }} />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="dsh-geo-attr-foot">
        <span>{total} 个要素</span>
        {isRemoteService && loading ? <span>查询中…</span> : null}
        {filtered.length !== total ? <span>已显示 {filtered.length} 个</span> : null}
        <span>已选 {selected.size} 个</span>
        {data?.truncated ? <span className="dsh-geo-attr-trunc">仅加载前 {rows.length} 条</span> : null}
      </div>
    </section>
  )
}
