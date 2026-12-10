import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { GeoError, GeoLayerDescriptor, GeoRef, GeoSymbolSpec } from '@shared/types'
import type { CustomBasemap, HostConfig, RenderStatusRequest, WorkspaceEntry } from '@shared/protocol'
import { toGeoError } from '@shared/errors'
import { loadArcgis, configureArcgis, ensureArcgisCss, removeArcgisCss, type ArcgisModule } from '../arcgis'
import { createHostBridge, type HostBridge } from '../hostBridge'
import { buildArcGisLayer } from '../map/buildLayer'
import {
  createMapSession,
  pickViewType,
  supportsWebGL2,
  type BasemapItem,
  type MapSession,
} from '../map/view'
import { createBasemapLayers } from '../tianditu'
import { geoProbe } from '../probe/geoProbe'
import { BasemapDialog } from './BasemapDialog'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface MapPanelProps {
  bridge?: HostBridge
  vendorBase?: string
  assetsBase?: string
  fontsBase?: string
  /** Empty string disables the host tile proxy (demo mode). */
  tiandituBase?: string
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** HTML5 拖拽事件的最小子集，避免在 createElement 场景里引入完整 React 事件类型。 */
type DragEventLike = {
  currentTarget: EventTarget & HTMLElement
  clientY: number
  dataTransfer: DataTransfer
  preventDefault(): void
  stopPropagation(): void
}

/* 工具条图标（16×16 轮廓图标，简洁线条） */
const ICON_FILE = [
  'M8.6 2.5H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V6.1L8.6 2.5Z',
  'M8.6 2.5v3.6H12',
  'M8 8.3v3',
  'M6.5 9.8h3',
]

const ICON_URL = [
  'M6.5 9.5a2.5 2.5 0 0 0 3.5 0l2-2a2.5 2.5 0 0 0-3.5-3.5l-1 1',
  'M9.5 6.5a2.5 2.5 0 0 0-3.5 0l-2 2a2.5 2.5 0 0 0 3.5 3.5l1-1',
]

const ICON_JSON = [
  'M6.1 3.2c-1.3 0-1.9.8-1.9 1.9v1.3c0 .9-.5 1.4-1.4 1.6.9.2 1.4.7 1.4 1.6V11c0 1 .6 1.8 1.9 1.8',
  'M9.9 3.2c1.3 0 1.9.8 1.9 1.9v1.3c0 .9.5 1.4 1.4 1.6-.9.2-1.4.7-1.4 1.6V11c0 1-.6 1.8-1.9 1.8',
]

const ICON_BASEMAP = [
  'M2.2 4.6 5.8 3.2l4.4 1.4 3.6-1.4v8.2l-3.6 1.4-4.4-1.4-3.6 1.4V4.6Z',
  'M5.8 3.2v8.2',
  'M10.2 4.6v8.2',
]

const ICON_UPLOAD = [
  'M8 3.6v6.9',
  'M5.3 6.3 8 3.6l2.7 2.7',
  'M3.5 11.3v.7a1.4 1.4 0 0 0 1.4 1.4h6.2a1.4 1.4 0 0 0 1.4-1.4v-.7',
]

const ICON_FOLDER = [
  'M2.4 4.3a1 1 0 0 1 1-1h3.1l1.5 1.7h4.6a1 1 0 0 1 1 1v5.7a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V4.3Z',
]

/* 拖拽手柄（三条竖线），仅绘制顺序视图可拖拽时显示 */
const ICON_GRIP = ['M5 3v10', 'M8 3v10', 'M11 3v10']

type LayerGeometry = 'point' | 'line' | 'polygon' | 'raster'

const GLYPH_POINT = ['M8 4.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z']
const GLYPH_LINE = ['M2.5 12.5 6 7.5l3 3 4.5-7']
const GLYPH_POLYGON = ['M3 5.5 8 3l5 2.5v5L8 13 3 10.5Z']
const GLYPH_RASTER = ['M2.5 3.5h11v9h-11Z', 'M2.5 6.5h11', 'M6.3 3.5v9', 'M9.7 3.5v9']
const GLYPH_TABLE = ['M2.5 3.5h11v9h-11Z', 'M2.5 6.5h11', 'M6.3 3.5v9']
const GLYPH_SERVICE = [
  'M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2Z',
  'M2.4 8h11.2',
  'M8 2.2c2.2 1.8 2.2 9.8 0 11.6',
  'M8 2.2c-2.2 1.8-2.2 9.8 0 11.6',
]
const GLYPH_VECTOR = ['M8 2.4 13.6 5.4 8 8.4 2.4 5.4Z', 'M2.4 8.6 8 11.6l5.6-3']

const GEOMETRY_GLYPHS: Record<LayerGeometry, string[]> = {
  point: GLYPH_POINT,
  line: GLYPH_LINE,
  polygon: GLYPH_POLYGON,
  raster: GLYPH_RASTER,
}

function layerGlyph(descriptor: GeoLayerDescriptor, geometry?: LayerGeometry): string[] {
  if (geometry) return GEOMETRY_GLYPHS[geometry]
  switch (descriptor.sourceType) {
    case 'geotiff':
    case 'imageserver':
      return GLYPH_RASTER
    case 'csv':
      return GLYPH_TABLE
    case 'xyz':
    case 'wms':
    case 'wmts':
    case 'mapserver':
    case 'featureserver':
    case 'tiles3d':
    case 'sceneserver':
      return GLYPH_SERVICE
    default:
      return GLYPH_VECTOR
  }
}

/** 来源图标只区分本地资源与在线资源，不再标记具体添加入口。 */
function sourceGlyph(descriptor: GeoLayerDescriptor): string[] {
  switch (descriptor.ref.kind) {
    case 'url':
    case 'hostAsset':
      return GLYPH_SERVICE
    default:
      return ICON_FOLDER
  }
}

function layerGeometryOf(layer: any): LayerGeometry | undefined {
  const geometry = layer?.geometryType
  if (geometry === 'point' || geometry === 'multipoint') return 'point'
  if (geometry === 'polyline') return 'line'
  if (geometry === 'polygon' || geometry === 'multipolygon') return 'polygon'
  if (layer?.type === 'tile' || layer?.type === 'web-tile' || layer?.type === 'imagery') return 'raster'
  return undefined
}

/** 数据源视图直接展示来源路径或地址，不暴露内部数据承载方式。 */
function describeRef(descriptor: GeoLayerDescriptor): string {
  const ref = descriptor.ref
  switch (ref.kind) {
    case 'workspacePath':
      return ref.path
    case 'attachment':
      return ref.name ?? ref.attachmentId
    case 'url':
    case 'hostAsset':
      return ref.url
    case 'dataUri':
      return ref.name ?? descriptor.title ?? descriptor.sourceType
    default:
      return ''
  }
}

/** 单行图层的悬停提示：名称、格式与具体来源。 */
function layerTooltipOf(descriptor: GeoLayerDescriptor): string {
  const name = descriptor.title ?? sourceNameOf(descriptor)
  return [`${name}（${descriptor.sourceType}）`, describeRef(descriptor)].filter(Boolean).join('\n')
}

function sourceNameOf(descriptor: GeoLayerDescriptor): string {
  const known = descriptor.metadata?.sourceName
  if (typeof known === 'string' && known) return known
  const ref = descriptor.ref
  if (ref.kind === 'url' || ref.kind === 'hostAsset') {
    try {
      const path = new URL(ref.url, typeof window === 'undefined' ? 'http://localhost/' : window.location.href).pathname
      return decodeURIComponent(path.split('/').filter(Boolean).pop() ?? descriptor.title ?? descriptor.sourceType)
    } catch {
      return descriptor.title ?? descriptor.sourceType
    }
  }
  if (ref.kind === 'workspacePath') {
    return ref.path.split(/[\\/]/).pop() || descriptor.title || descriptor.sourceType
  }
  if (ref.kind === 'attachment') {
    return descriptor.title ?? `附件 ${ref.attachmentId.slice(0, 6)}`
  }
  return descriptor.title ?? descriptor.sourceType
}

function fingerprintOf(descriptor: GeoLayerDescriptor): string {
  const known = descriptor.metadata?.sourceFingerprint
  if (typeof known === 'string' && known) return known
  const ref = descriptor.ref
  // FileGDB: 多个图层来自同一个 .gdb 路径但 layerName 不同，必须区分，否则 appendDescriptors 去重会吞掉后续图层。
  if (descriptor.sourceType === 'filegdb' && descriptor.filegdb?.layerName) {
    const base = ref.kind === 'workspacePath' ? `path:${ref.path}` : ref.kind === 'attachment' ? `att:${ref.attachmentId}` : ''
    return `${base}|layer:${descriptor.filegdb.layerName}`
  }
  // Shapefile: 同上，未来若 shpjs 支持多图层也需要保留扩展点。
  if (descriptor.sourceType === 'shapefile' && descriptor.shapefile?.layerName) {
    const base = ref.kind === 'workspacePath' ? `path:${ref.path}` : ref.kind === 'attachment' ? `att:${ref.attachmentId}` : ''
    return `${base}|layer:${descriptor.shapefile.layerName}`
  }
  if (ref.kind === 'url' || ref.kind === 'hostAsset') return `${ref.kind}:${ref.url}`
  if (ref.kind === 'workspacePath') return `path:${ref.path}`
  if (ref.kind === 'attachment') return `att:${ref.attachmentId}`
  // 必须比较完整内容，避免不同文件仅因前缀相同而被误判为同一数据源。
  if (ref.kind === 'dataUri') return `uri:${ref.dataUri}`
  return descriptor.id
}

/** 取路径的父目录（纯 JS，兼容 Win/Mac 斜杠）。 */
function parentDir(fullPath: string): string {
  const normalized = fullPath.replace(/[\\/]/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  return lastSlash <= 0 ? '' : normalized.slice(0, lastSlash)
}

/**
 * 父目录的"显示友好名"：
 *   - 非根目录 → 最后一个 segment（如 `C:/data/river.geojson` → `data`）
 *   - 根目录（Windows `C:` 或 空字符串） → 显示 "工作区根目录"
 */
function displayNameOfDir(dirKey: string): string {
  if (!dirKey) return '工作区根目录'
  const normalized = dirKey.replace(/[\\/]/g, '/')
  // 根目录形态：空串、"/"、"C:" 或 Windows "C:/\\"
  if (/^[A-Za-z]:$/i.test(normalized)) return '工作区根目录'
  if (/^[A-Za-z]:[\\/]*$/i.test(normalized)) return '工作区根目录'
  if (normalized === '/') return '工作区根目录'
  const lastSlash = normalized.lastIndexOf('/')
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized
}

/**
 * 数据源分组 key。
 *
 * 规则：
 *   1. FileGDB 特例：同一个 .gdb 目录（内部可能多个图层）→ 一组。
 *      优先判定，不参与"父目录归组"。
 *   2. workspacePath（工作区文件）：取父目录 → 一组。
 *      不管里面是什么类型（geojson / csv / shp / tif 全混）。
 *   3. 其它（url / attachment / hostAsset / dataUri）：一源一组，fallback 到 fingerprintOf。
 *      attachment（上传）天然是一个上传单元就是一组，不做额外归并。
 */
function groupKeyOf(descriptor: GeoLayerDescriptor): string {
  const ref = descriptor.ref

  // 规则 1：FileGDB 特例，优先判定。
  if (descriptor.sourceType === 'filegdb') {
    const base =
      ref.kind === 'workspacePath'
        ? `path:${ref.path}`
        : ref.kind === 'attachment'
          ? `att:${ref.attachmentId}`
          : ref.kind === 'hostAsset'
            ? `asset:${ref.url}`
            : ''
    return `filegdb:${base}`
  }

  // 规则 2：workspacePath → 父目录归组（大小写/斜杠归一化）。
  if (ref.kind === 'workspacePath') {
    const dir = parentDir(ref.path).toLowerCase()
    return `dir:${dir}`
  }

  // 规则 3：其它类型 → 一源一组。
  return fingerprintOf(descriptor)
}

function withSource(descriptor: GeoLayerDescriptor): GeoLayerDescriptor {
  const metadata = {
    sourceName: sourceNameOf(descriptor),
    sourceFingerprint: fingerprintOf(descriptor),
    ...(descriptor.metadata ?? {}),
  }
  return { ...descriptor, metadata }
}

/** Vector types the host can turn into a GeoJSON download. */
const EXPORTABLE = new Set(['geojson', 'csv', 'shapefile', 'filegdb'])

/** Types whose color is driven by a simple renderer. */
const STYLEABLE_COLOR = new Set(['geojson', 'csv', 'shapefile', 'filegdb', 'featureserver'])

/* 常用符号备选：点选形状、线选线型、面选填充图案 */
const SYMBOL_OPTIONS: Record<
  'point' | 'line' | 'polygon',
  { key: 'marker' | 'line' | 'fill'; options: Array<{ value: string; label: string }>; fallback: string }
> = {
  point: {
    key: 'marker',
    fallback: 'circle',
    options: [
      { value: 'circle', label: '圆点' },
      { value: 'square', label: '方点' },
      { value: 'triangle', label: '三角' },
      { value: 'diamond', label: '菱形' },
      { value: 'cross', label: '十字' },
    ],
  },
  line: {
    key: 'line',
    fallback: 'solid',
    options: [
      { value: 'solid', label: '实线' },
      { value: 'dash', label: '虚线' },
      { value: 'dot', label: '点线' },
      { value: 'dash-dot', label: '点划线' },
    ],
  },
  polygon: {
    key: 'fill',
    fallback: 'solid',
    options: [
      { value: 'solid', label: '实心' },
      { value: 'diagonal', label: '斜线' },
      { value: 'cross', label: '网格' },
      { value: 'horizontal', label: '横线' },
    ],
  },
}

/** 符号预览：下拉框内只显示形状本身，不显示文字。 */
function symbolSwatch(geometry: 'point' | 'line' | 'polygon', value: string, color: string): any {
  const svg = (...children: any[]) =>
    createElement('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true }, ...children)
  if (geometry === 'point') {
    switch (value) {
      case 'square':
        return svg(createElement('rect', { x: 3.5, y: 3.5, width: 9, height: 9, fill: color }))
      case 'triangle':
        return svg(createElement('path', { d: 'M8 3 13 12.5H3Z', fill: color }))
      case 'diamond':
        return svg(createElement('path', { d: 'M8 2.5 13.5 8 8 13.5 2.5 8Z', fill: color }))
      case 'cross':
        return svg(createElement('path', { d: 'M6.5 3h3v3.5H13v3H9.5V13h-3V9.5H3v-3h3.5Z', fill: color }))
      default:
        return svg(createElement('circle', { cx: 8, cy: 8, r: 4.5, fill: color }))
    }
  }
  if (geometry === 'line') {
    const dasharray =
      value === 'dash' ? '4 2.5' : value === 'dot' ? '1 2.5' : value === 'dash-dot' ? '4 2 1 2' : undefined
    return svg(
      createElement('path', {
        d: 'M2 8h12',
        fill: 'none',
        stroke: color,
        strokeWidth: 2,
        strokeLinecap: 'round',
        ...(dasharray ? { strokeDasharray: dasharray } : {}),
      }),
    )
  }
  const outline = createElement('rect', {
    x: 2.5,
    y: 2.5,
    width: 11,
    height: 11,
    fill: 'none',
    stroke: color,
    strokeWidth: 1,
  })
  if (value === 'diagonal') {
    return svg(outline, createElement('path', { d: 'M3 11 11 3M3 14 14 3M6 14 14 6', stroke: color, strokeWidth: 1 }))
  }
  if (value === 'cross') {
    return svg(outline, createElement('path', { d: 'M8 2.5v11M2.5 8h11', stroke: color, strokeWidth: 1 }))
  }
  if (value === 'horizontal') {
    return svg(outline, createElement('path', { d: 'M2.5 6h11M2.5 10h11', stroke: color, strokeWidth: 1 }))
  }
  return svg(
    createElement('rect', {
      x: 2.5,
      y: 2.5,
      width: 11,
      height: 11,
      fill: color,
      fillOpacity: 0.45,
      stroke: color,
      strokeWidth: 1,
    }),
  )
}

type TimeoutResult<T> = { timedOut: true } | { timedOut: false; value?: T; error?: unknown }

function raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<TimeoutResult<T>> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timedOut: true }), ms)
    promise.then(
      value => {
        clearTimeout(timer)
        resolve({ timedOut: false, value })
      },
      error => {
        clearTimeout(timer)
        resolve({ timedOut: false, error })
      },
    )
  })
}

interface LayerReport {
  state: 'loaded' | 'failed'
  featureCount?: number
  extent?: [number, number, number, number]
  wkid?: number
  error?: GeoError
  note?: string
}

/** Wait for the ArcGIS layer to load, then read its extent and feature count. */
async function collectLayerReport(layer: any): Promise<LayerReport> {
  if (typeof layer?.when === 'function') {
    const load = await raceWithTimeout(Promise.resolve(layer.when()), 12000)
    if (load.timedOut) {
      return { state: 'loaded', note: '图层已加入，但 12 秒内未确认加载完成（服务可能较慢）' }
    }
    if (load.error) return { state: 'failed', error: toGeoError(load.error) }
  }

  const source = layer?.fullExtent ?? layer?.extent
  const values = source ? [source.xmin, source.ymin, source.xmax, source.ymax] : []
  const extent =
    values.length === 4 && values.every(value => typeof value === 'number' && Number.isFinite(value))
      ? ([source.xmin, source.ymin, source.xmax, source.ymax] as [number, number, number, number])
      : undefined
  const wkid: number | undefined = source?.spatialReference?.latestWkid ?? source?.spatialReference?.wkid

  let featureCount: number | undefined
  if (typeof layer?.queryFeatureCount === 'function') {
    const count = await raceWithTimeout(Promise.resolve(layer.queryFeatureCount()).catch(() => undefined), 6000)
    if (!count.timedOut && typeof count.value === 'number') featureCount = count.value
  }
  return { state: 'loaded', featureCount, extent, wkid }
}

export function MapPanel(props: MapPanelProps) {
  const vendorBase = props.vendorBase ?? '/dsh-geo/vendor'
  const assetsBase = props.assetsBase ?? '/dsh-geo/assets'
  const fontsBase = props.fontsBase ?? '/dsh-geo/fonts'
  const tiandituBase = props.tiandituBase ?? '/dsh-geo/tianditu'
  const bridge = useMemo(() => props.bridge ?? createHostBridge(), [props.bridge])

  const [ready, setReady] = useState(false)
  const [config, setConfig] = useState<HostConfig | null>(null)
  const [keyMasked, setKeyMasked] = useState<string | undefined>(undefined)
  const [descriptors, setDescriptors] = useState<GeoLayerDescriptor[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<'none' | 'file' | 'url' | 'json' | 'basemap' | 'workspace'>('none')
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [workspace, setWorkspace] = useState<{
    path: string
    root?: string
    entries: WorkspaceEntry[]
    truncated?: boolean
  } | null>(null)
  const [workspaceBusy, setWorkspaceBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [savingKey, setSavingKey] = useState(false)
  const [addValue, setAddValue] = useState('')
  const [layerPick, setLayerPick] = useState<{
    descriptor: GeoLayerDescriptor
    kind: 'wms' | 'wmts' | 'filegdb'
    layers: string[]
  } | null>(null)
  const [pickedLayers, setPickedLayers] = useState<string[]>([])
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set())
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const [exportingId, setExportingId] = useState<string | null>(null)
  const [exportMenuId, setExportMenuId] = useState<string | null>(null)
  const [stylingId, setStylingId] = useState<string | null>(null)
  const [layerView, setLayerView] = useState<'drawing' | 'source'>('drawing')
  const [layerMenu, setLayerMenu] = useState<{ id: string; left: number; top: number } | null>(null)
  // 符号下拉框：记录展开的图层与浮层位置（浮层为 portal，避免被面板滚动容器裁剪）。
  const [symbolMenu, setSymbolMenu] = useState<{ id: string; left: number; top: number } | null>(null)
  const symbolMenuRef = useRef<HTMLDivElement | null>(null)
  // 数据源分组整组移除的二次确认：记录待移除的图层 id 与分组信息。
  const [confirmRemove, setConfirmRemove] = useState<{ ids: string[]; label: string; count: number } | null>(null)
  // 绘制顺序视图的拖拽排序：draggedId 为正在拖拽的图层，dragOverPos 为插入点（0..length，表示插到第 i 项之前）。
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dragOverPos, setDragOverPos] = useState<number | null>(null)
  const layerMenuRef = useRef<HTMLDivElement | null>(null)
  const [reloadTokens, setReloadTokens] = useState<Record<string, number>>({})
  const [layerStates, setLayerStates] = useState<
    Record<string, { state: 'loading' | 'loaded' | 'failed'; message?: string; geometry?: LayerGeometry }>
  >({})
  const layerPanelRef = useRef<HTMLDivElement | null>(null)
  if (!layerPanelRef.current && typeof document !== 'undefined') {
    layerPanelRef.current = document.createElement('div')
    layerPanelRef.current.className = 'dsh-geo-layer-panel'
  }
  const hiddenRef = useRef<Set<string>>(new Set())
  const [sessionReady, setSessionReady] = useState(false)
  const [layersReady, setLayersReady] = useState(false)
  // Monotonic counter: guarantees the layer/basemap effects re-run after every
  // session recreation. A boolean can be batched (false->true in one commit)
  // and leave the new session without its layers.
  const [sessionVersion, setSessionVersion] = useState(0)
  const [basemapId, setBasemapId] = useState('vec')
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
  )

  const containerRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const sessionRef = useRef<MapSession | null>(null)
  const arcgisRef = useRef<ArcgisModule | null>(null)
  const layersRef = useRef<Map<string, { layer: any; sig: string }>>(new Map())
  const lastPendingRef = useRef(0)
  const descriptorsRef = useRef<GeoLayerDescriptor[]>([])
  // 单调递增的添加序号：写入 descriptor.metadata.addedAt，供数据源视图按添加顺序排列，
  // 与绘制顺序（descriptors 数组顺序）解耦——拖拽/置顶只改绘制顺序，不改添加顺序。
  const addedOrderRef = useRef(0)
  // 本次会话新加的图层：首次加载失败时从列表移除，避免无效数据残留在图层管理里。
  const freshIdsRef = useRef<Set<string>>(new Set())
  const configRef = useRef<HostConfig | null>(null)
  const basemapIdRef = useRef('vec')
  const basemapItemsRef = useRef<BasemapItem[]>([])
  const basemapInitRef = useRef(false)

  const viewType = useMemo(() => pickViewType(descriptors), [descriptors])

  // 两个天地图默认底图始终存在；自定义底图随配置增删。
  const basemapItems = useMemo<BasemapItem[]>(
    () => [
      { id: 'vec', label: '矢量底图' },
      { id: 'img', label: '影像底图' },
      ...(config?.basemaps ?? []).map(item => ({
        id: `custom:${item.id}`,
        label: item.name || item.type,
      })),
    ],
    [config],
  )
  basemapItemsRef.current = basemapItems

  // 数据源分组：按 groupKeyOf 规则归组。
  //   - FileGDB 特例：同一个 .gdb 内部多图层 → 一组（优先判定）
  //   - workspacePath：按父目录归组（不管里面是什么类型，全混为一组）
  //   - 其它：一源一组
  const layerGroups = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; source: string; items: GeoLayerDescriptor[] }
    >()
    for (const descriptor of descriptors) {
      const key = groupKeyOf(descriptor)
      if (!map.has(key)) {
        // 首次创建分组，根据 key 前缀决定 label / source 的来源
        let label: string
        let source: string
        if (key.startsWith('dir:')) {
          // 父目录分组：label 显示目录名（根目录友好提示），source 存完整路径
          const dir = key.slice(4)
          label = displayNameOfDir(dir)
          source = dir || '(工作区根目录)'
        } else if (key.startsWith('filegdb:')) {
          // FileGDB：label 用 gdb 目录名
          label = sourceNameOf(descriptor)
          source = describeRef(descriptor) || sourceNameOf(descriptor)
        } else {
          // 单一源分组（url / attachment / hostAsset 等）
          label = sourceNameOf(descriptor)
          source = describeRef(descriptor) || sourceNameOf(descriptor)
        }
        map.set(key, { key, label, source, items: [] })
      }
      const group = map.get(key)!
      group.items.push(descriptor)
    }
    // 数据源视图按添加顺序排列：先添加的在前（底层在前），与绘制顺序视图（上层在前）相反。
    // addedAt 缺失的旧数据排在末尾，保持相对稳定。
    const orderOf = (descriptor: GeoLayerDescriptor) =>
      typeof descriptor.metadata?.addedAt === 'number' ? (descriptor.metadata.addedAt as number) : Number.MAX_SAFE_INTEGER
    const groups = [...map.values()]
    for (const group of groups) {
      group.items.sort((a, b) => orderOf(a) - orderOf(b))
    }
    // 组间同样按添加顺序（取组内最早添加图层的序号），使数据源视图整体与绘制顺序解耦：
    // 拖拽/置顶只改绘制顺序，数据源视图始终保持稳定的添加顺序。
    groups.sort((a, b) => Math.min(...a.items.map(orderOf)) - Math.min(...b.items.map(orderOf)))
    return groups
  }, [descriptors])

  useEffect(() => {
    hiddenRef.current = hiddenIds
  }, [hiddenIds])

  useEffect(() => {
    descriptorsRef.current = descriptors
  }, [descriptors])

  useEffect(() => {
    if (!layerMenu) return
    const onDown = (event: MouseEvent) => {
      if (!layerMenuRef.current?.contains(event.target as Node)) setLayerMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLayerMenu(null)
    }
    const onScrollOrResize = () => setLayerMenu(null)
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    document.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [layerMenu])

  // 符号下拉框：点击外部、Esc、滚动或窗口缩放时关闭。
  useEffect(() => {
    if (!symbolMenu) return
    const onDown = (event: MouseEvent) => {
      if (!symbolMenuRef.current?.contains(event.target as Node)) setSymbolMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSymbolMenu(null)
    }
    const onScrollOrResize = () => setSymbolMenu(null)
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    document.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [symbolMenu])

  // 右侧边栏按会话渲染，祖先节点上带有当前会话 id；工作区与图层都按它隔离。
  function currentSessionId(): string | undefined {
    const owner = containerRef.current?.closest('[data-sidebar-right-session]')
    return owner?.getAttribute('data-sidebar-right-session') ?? undefined
  }

  const reportRender = useCallback(
    (status: RenderStatusRequest) => {
      void bridge.renderStatus(status).catch(() => undefined)
    },
    [bridge],
  )

  useEffect(() => {
    configRef.current = config
    if (config && !basemapInitRef.current) {
      basemapInitRef.current = true
      const id = config.tianditu.defaultLayer === 'img' ? 'img' : 'vec'
      basemapIdRef.current = id
      setBasemapId(id)
    }
  }, [config])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const h = document.documentElement
    const obs = new MutationObserver(() => setTheme(h.dataset.theme === 'dark' ? 'dark' : 'light'))
    obs.observe(h, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    return () => {
      sessionRef.current?.destroy()
      sessionRef.current = null
      removeArcgisCss()
    }
  }, [])

  // Bootstrap: load the local ArcGIS vendor bundle, configure offline assets, read config.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const arcgis = await loadArcgis(vendorBase)
        if (cancelled) return
        configureArcgis(arcgis, { assetsBase, fontsBase, vendorBase })
        ensureArcgisCss(assetsBase)
        arcgisRef.current = arcgis

        const response = await bridge.getConfig()
        if (cancelled) return
        if (response.ok && response.config) {
          setConfig(response.config)
          setKeyMasked(response.keyMasked)
          const hasKey = Boolean(response.config.tianditu.hasKey || response.config.tianditu.key)
          if (!hasKey) setDialog('basemap')
        } else {
          setError(response.error?.message ?? '无法读取 Host 配置')
        }
        setReady(true)
      } catch (cause) {
        if (!cancelled) setError(`ArcGIS 离线资源加载失败：${errorText(cause)}`)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [assetsBase, bridge, fontsBase, vendorBase])

  const applyBasemap = useCallback((session: MapSession, basemap: string = basemapIdRef.current) => {
    const arcgis = arcgisRef.current
    const cfg = configRef.current
    if (!arcgis || !cfg) {
      session.setBasemap(null, null)
      return
    }
    try {
      const { base, annotation } = createBasemapLayers(arcgis, cfg, basemap, { tileBase: tiandituBase })
      session.setBasemap(base, annotation)
    } catch (cause) {
      setError(`底图加载失败：${errorText(cause)}`)
      session.setBasemap(null, null)
    }
  }, [tiandituBase])

  // View lifecycle: a 3D layer promotes the whole panel to SceneView.
  useEffect(() => {
    if (!ready) return
    const arcgis = arcgisRef.current
    const container = containerRef.current
    if (!arcgis || !container) return

    let cancelled = false

    setSessionReady(false)
    layersRef.current.clear()
    sessionRef.current?.destroy()
    sessionRef.current = null

    // ArcGIS JS 4.34 的 MapView / SceneView 都强制要求 WebGL2，
    // 不支持时直接给出明确提示，避免抛出底层 webgl:required 错误。
    if (!supportsWebGL2()) {
      setError('当前浏览器不支持 WebGL2，ArcGIS 地图无法渲染')
      return
    }
    const effective = viewType

    void (async () => {
      try {
        const cfg = configRef.current
        let initialBasemap: { base: unknown | null; annotation: unknown | null } | undefined
        try {
          initialBasemap = cfg
            ? createBasemapLayers(arcgis, cfg, basemapIdRef.current, { tileBase: tiandituBase })
            : undefined
        } catch {
          initialBasemap = undefined
        }
        const session = await createMapSession({
          arcgis,
          container,
          viewType: effective,
          initialBasemap,
          basemapItems: basemapItemsRef.current,
          basemapKind: basemapIdRef.current,
          onBasemapSelect: id => selectBasemap(id),
          layerPanelElement: layerPanelRef.current ?? undefined,
        })
        if (cancelled) {
          session.destroy()
          return
        }
        sessionRef.current = session
        setSessionReady(true)
        setSessionVersion(v => v + 1)
      } catch (cause) {
        if (!cancelled) setError(`地图初始化失败：${errorText(cause)}`)
      }
    })()

    return () => {
      cancelled = true
      sessionRef.current?.destroy()
      sessionRef.current = null
      layersRef.current.clear()
      setSessionReady(false)
    }
  }, [ready, tiandituBase, viewType])

  // Basemap menu follows config changes without recreating the view.
  useEffect(() => {
    if (!config) return
    const items = basemapItems
    const valid = items.some(item => item.id === basemapIdRef.current) ? basemapIdRef.current : 'vec'
    if (valid !== basemapIdRef.current) {
      basemapIdRef.current = valid
      setBasemapId(valid)
    }
    const session = sessionRef.current
    if (session && sessionVersion > 0) {
      session.updateBasemapMenu(items, valid)
      applyBasemap(session, valid)
    }
  }, [applyBasemap, basemapItems, config, sessionVersion])

  // Operational layers follow the descriptor list.
  useEffect(() => {
    if (sessionVersion === 0) return
    const session = sessionRef.current
    const arcgis = arcgisRef.current
    if (!session || !arcgis) return

    let cancelled = false
    void (async () => {
      // 注意：不在此无条件清 error，buildLayer catch 里设的错误提示需要保留给用户看，
      // 错误只在用户主动操作时（openDialog / selectBasemap / reloadLayer / exportLayer）才会清。

      // 增量更新：只删除已移除的图层、只重建发生变化的图层，
      // 避免每次新增都销毁全部图层造成闪烁。
      const alive = new Set(descriptors.map(item => item.id))
      for (const [id, entry] of [...layersRef.current]) {
        if (!alive.has(id)) {
          session.removeLayer(entry.layer)
          entry.layer.destroy?.()
          layersRef.current.delete(id)
        }
      }

      let pendingZoom: { bbox?: GeoLayerDescriptor['bbox']; layer: any } | null = null
      for (const descriptor of descriptors) {
        if (cancelled) return
        const sig = JSON.stringify({
          sourceType: descriptor.sourceType,
          ref: descriptor.ref,
          crs: descriptor.crs,
          renderer: descriptor.renderer,
          visible: descriptor.visible,
          csv: descriptor.csv,
          xyz: descriptor.xyz,
          wms: descriptor.wms,
          wmts: descriptor.wmts,
          arcgis: descriptor.arcgis,
          tiles3d: descriptor.tiles3d,
          geotiff: descriptor.geotiff,
          shapefile: descriptor.shapefile,
          filegdb: descriptor.filegdb,
          // 手动刷新计数：改变签名以强制重建同一数据源。
          reload: reloadTokens[descriptor.id] ?? 0,
          // 注意：bbox 不进 sig——bbox 是元数据（渲染后可能从 layer.fullExtent 回填），
          // 不应该因为 bbox 变化就重建 ArcGIS layer。
        })
        const existing = layersRef.current.get(descriptor.id)
        if (existing?.sig === sig) continue
        if (existing) {
          session.removeLayer(existing.layer)
          existing.layer.destroy?.()
          layersRef.current.delete(descriptor.id)
        }
        setLayerStates(previous => ({ ...previous, [descriptor.id]: { state: 'loading' } }))
        try {
          const layer = await buildArcGisLayer(descriptor, { arcgis, bridge })
          if (cancelled) {
            layer?.destroy?.()
            return
          }
          const geometry = layerGeometryOf(layer)
          if (geometry) {
            setLayerStates(previous => ({
              ...previous,
              [descriptor.id]: { ...(previous[descriptor.id] ?? { state: 'loading' }), geometry },
            }))
          }
          session.addLayer(layer)
          layer.visible = !hiddenRef.current.has(descriptor.id)
          layersRef.current.set(descriptor.id, { layer, sig })
          // 重建后图层会被追加到末尾，按 descriptor 顺序重新排列绘制顺序。
          session.reorderLayers(
            descriptors
              .map(item => layersRef.current.get(item.id)?.layer)
              .filter((value): value is any => Boolean(value)),
          )
          // 批量新增/恢复时只缩放到最后一个新图层，避免连续跳转拖慢加载。
          if (!existing) pendingZoom = { bbox: descriptor.bbox, layer }
          // 渲染回执：告知 Host 图层是否真的加载成功，geo_render 会等待该结果。
          void collectLayerReport(layer).then(report => {
            if (cancelled) return
            setLayerStates(previous => {
              const current = previous[descriptor.id] ?? { state: 'loading' as const }
              return {
                ...previous,
                [descriptor.id]:
                  report.state === 'failed'
                    ? { ...current, state: 'failed' as const, message: report.error?.message ?? '图层加载失败' }
                    : { ...current, state: 'loaded' as const },
              }
            })
            reportRender({
              id: descriptor.id,
              state: report.state,
              featureCount: report.featureCount,
              extent: report.extent,
              wkid: report.wkid,
              error: report.error,
              note: report.note,
            })
            if (report.state === 'failed') {
              setError(`${descriptor.title ?? sourceNameOf(descriptor)}: ${report.error?.message ?? '图层加载失败'}`)
              if (freshIdsRef.current.delete(descriptor.id)) removeDescriptorIds([descriptor.id])
            } else {
              freshIdsRef.current.delete(descriptor.id)
              // 加载成功：从 ArcGIS layer 回填 bbox + GeoTIFF jobId。
              // sig 不包含这些字段，所以这次 setDescriptors 不会触发不必要的重建。
              const patches: Partial<GeoLayerDescriptor> = {}
              if (report.extent) {
                let bbox = report.extent
                const isMercator = [3857, 102100, 102113, 900913].includes(report.wkid ?? 0)
                if (isMercator) {
                  const ORIGIN = 20037508.342789244
                  const m2 = (x: number) => (x / ORIGIN) * 180
                  const m3 = (y: number) => ((2 * Math.atan(Math.exp((y / ORIGIN) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
                  bbox = [m2(bbox[0]!), m3(bbox[1]!), m2(bbox[2]!), m3(bbox[3]!)]
                }
                const current = descriptor.bbox
                const differs =
                  !current || current.length !== 4 || current.some((value, index) => Math.abs((report.extent![index] ?? 0) - value) > 0.0001)
                if (differs) patches.bbox = bbox as [number, number, number, number]
              }
              // GeoTIFF：从 ArcGIS WebTileLayer.urlTemplate 提取 jobId，存到 metadata 里供后续移除时清理。
              if (descriptor.sourceType === 'geotiff' && typeof layer?.urlTemplate === 'string') {
                const match = layer.urlTemplate.match(/\/dsh-geo\/tiles\/([a-f0-9-]+)\//i)
                if (match) {
                  const existing = descriptor.metadata?.hostJobId
                  if (existing !== match[1]) {
                    patches.metadata = { ...(descriptor.metadata ?? {}), hostJobId: match[1] }
                  }
                }
              }
              if (Object.keys(patches).length > 0) {
                setDescriptors(previous =>
                  previous.map(item => (item.id === descriptor.id ? { ...item, ...patches, metadata: patches.metadata ?? item.metadata } : item)),
                )
              }
            }
          })
        } catch (cause) {
          setLayerStates(previous => ({
            ...previous,
            [descriptor.id]: { state: 'failed', message: errorText(cause) },
          }))
          setError(`${descriptor.title ?? descriptor.id}: ${errorText(cause)}`)
          reportRender({ id: descriptor.id, state: 'failed', error: toGeoError(cause) })
          if (freshIdsRef.current.delete(descriptor.id)) removeDescriptorIds([descriptor.id])
        }
      }
      if (!cancelled && pendingZoom) {
        const target = pendingZoom
        if (target.bbox) await session.zoomToBBox(target.bbox)
        else await session.zoomToLayer(target.layer).catch(() => undefined)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [bridge, descriptors, sessionVersion, reportRender, reloadTokens])

  // 透明度直接作用到已加载图层，避免拖动滑块时反复重建图层。
  useEffect(() => {
    if (sessionVersion === 0) return
    for (const descriptor of descriptors) {
      const entry = layersRef.current.get(descriptor.id)
      if (entry) entry.layer.opacity = descriptor.opacity ?? 1
    }
  }, [descriptors, sessionVersion])

  // 绘制顺序跟随图层列表：列表靠后的图层绘制在上层。
  useEffect(() => {
    if (sessionVersion === 0) return
    const ordered = descriptors
      .map(descriptor => layersRef.current.get(descriptor.id)?.layer)
      .filter((layer): layer is any => Boolean(layer))
    sessionRef.current?.reorderLayers(ordered)
  }, [descriptors, sessionVersion])

  // Chat/tool integration: the host queues descriptors produced by the geo_render tool.
  useEffect(() => {
    if (!ready) return
    const timer = setInterval(() => {
      void (async () => {
        try {
          const response = await bridge.pending(lastPendingRef.current, currentSessionId())
          if (response.items.length === 0) return
          lastPendingRef.current = response.items[response.items.length - 1]!.ts
          const known = new Set(descriptorsRef.current.map(fingerprintOf))
          const accepted: GeoLayerDescriptor[] = []
          for (const item of response.items) {
            const descriptor = withSource(item.descriptor)
            const fingerprint = fingerprintOf(descriptor)
            if (known.has(fingerprint)) {
              reportRender({
                id: item.descriptor.id,
                state: 'skipped',
                note: '相同数据源已在图层列表中，未重复添加',
              })
              continue
            }
            known.add(fingerprint)
            accepted.push(descriptor)
          }
          if (accepted.length > 0) appendDescriptors(accepted)
        } catch {
          // Host may be unavailable in demo mode.
        }
      })()
    }, 2000)
    return () => clearInterval(timer)
  }, [bridge, ready, reportRender])

  // 恢复上次的图层列表：刷新页面或重启 dsh 后地图不再空白。
  useEffect(() => {
    if (!ready) return
    let cancelled = false
    void (async () => {
      try {
        const response = await bridge.getLayers(currentSessionId())
        if (!cancelled && response.ok && response.layers && response.layers.length > 0) {
          appendDescriptors(response.layers)
        }
      } catch {
        // Host 不可用时从空地图开始。
      } finally {
        if (!cancelled) setLayersReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [bridge, ready])

  // 图层变化后防抖落盘，恢复时按原顺序重建。
  useEffect(() => {
    if (!layersReady) return
    const timer = setTimeout(() => {
      void bridge.saveLayers(descriptors, currentSessionId()).catch(() => undefined)
    }, 600)
    return () => clearTimeout(timer)
  }, [bridge, descriptors, layersReady])

  function selectBasemap(id: string) {
    if (!basemapItemsRef.current.some(item => item.id === id)) return
    basemapIdRef.current = id
    setBasemapId(id)
    setError(null)
    if (sessionRef.current) applyBasemap(sessionRef.current, id)
  }

  function openDialog(kind: 'file' | 'url' | 'json' | 'basemap' | 'workspace') {
    setDialogError(null)
    setAddValue('')
    setDragOver(false)
    setLayerPick(null)
    setPickedLayers([])
    setDialog(kind)
    if (kind === 'workspace') {
      setWorkspace(null)
      void loadWorkspace('')
    }
  }

  function closeDialog() {
    if (busy || savingKey) return
    setDialog('none')
    setDialogError(null)
    setAddValue('')
    setDragOver(false)
    setLayerPick(null)
    setPickedLayers([])
    setWorkspace(null)
  }

  /** 追加图层并去重：同一数据源（相同指纹）只保留一份；新图层写入添加序号 addedAt。 */
  function appendDescriptors(incoming: GeoLayerDescriptor[]) {
    setDescriptors(previous => {
      const seen = new Set(previous.map(fingerprintOf))
      const next = [...previous]
      let seq = addedOrderRef.current
      // 恢复历史图层后继续递增，避免新图层与已有 addedAt 重号。
      for (const item of previous) {
        const value = item.metadata?.addedAt
        if (typeof value === 'number') seq = Math.max(seq, value)
      }
      for (const raw of incoming) {
        const descriptor = withSource(raw)
        const fingerprint = fingerprintOf(descriptor)
        if (seen.has(fingerprint)) continue
        seen.add(fingerprint)
        // 已持久化的 addedAt 直接保留（刷新恢复时保持原添加顺序），否则分配新序号。
        const existingSeq = descriptor.metadata?.addedAt
        const addedAt = typeof existingSeq === 'number' ? existingSeq : ++seq
        seq = Math.max(seq, addedAt)
        if (typeof existingSeq !== 'number') freshIdsRef.current.add(descriptor.id)
        next.push({ ...descriptor, metadata: { ...(descriptor.metadata ?? {}), addedAt } })
      }
      addedOrderRef.current = seq
      return next
    })
  }

  function removeDescriptorIds(ids: string[]) {
    if (ids.length === 0) return
    setDescriptors(previous => {
      // 收集被移除图层里 GeoTIFF 的 jobId，通知 Host 释放内存。
      const jobIds: string[] = []
      for (const item of previous) {
        const jobId = item.metadata?.hostJobId
        if (ids.includes(item.id) && item.sourceType === 'geotiff' && typeof jobId === 'string') {
          jobIds.push(jobId)
        }
      }
      if (jobIds.length > 0) {
        void bridge.cleanJobs(jobIds).catch(() => undefined)
      }
      return previous.filter(descriptor => !ids.includes(descriptor.id))
    })
    setHiddenIds(previous => {
      const next = new Set(previous)
      for (const id of ids) next.delete(id)
      return next
    })
  }

  function toggleVisible(id: string) {
    const next = new Set(hiddenIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setHiddenIds(next)
    const entry = layersRef.current.get(id)
    if (entry) entry.layer.visible = !next.has(id)
  }

  function zoomLayer(id: string) {
    const entry = layersRef.current.get(id)
    if (!entry) return
    const descriptor = descriptors.find(item => item.id === id)
    if (descriptor?.bbox) void sessionRef.current?.zoomToBBox(descriptor.bbox)
    else void sessionRef.current?.zoomToLayer(entry.layer).catch(() => undefined)
  }

  function commitRename() {
    if (!renaming) return
    const title = renaming.value.trim()
    if (title) {
      setDescriptors(previous =>
        previous.map(descriptor => (descriptor.id === renaming.id ? { ...descriptor, title } : descriptor)),
      )
    }
    setRenaming(null)
  }

  async function exportLayer(descriptor: GeoLayerDescriptor, format: 'geojson' | 'shapefile') {
    if (!EXPORTABLE.has(descriptor.sourceType)) return
    setExportingId(descriptor.id)
    setError(null)
    try {
      const response = await bridge.exportLayer(descriptor, format)
      if (!response.ok || !response.url) throw new Error(response.error?.message ?? '导出失败')
      const download = await fetch(response.url, { credentials: 'same-origin' })
      if (!download.ok) throw new Error(`下载导出文件失败：HTTP ${download.status}`)
      const blob = await download.blob()
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = response.name ?? `${sourceNameOf(descriptor)}.geojson`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 2000)
      setExportMenuId(null)
    } catch (cause) {
      setError(`导出失败：${errorText(cause)}`)
    } finally {
      setExportingId(null)
    }
  }

  /**
   * 重建同一数据源（重新探测/转换并替换图层），保留当前视图范围。
   * 重要：reload 触发时把 id 加入 freshIdsRef，让重建失败也能触发自动清理。
   */
  function reloadLayer(id: string) {
    setError(null)
    freshIdsRef.current.add(id)
    setReloadTokens(previous => ({ ...previous, [id]: (previous[id] ?? 0) + 1 }))
  }

  function updateLayerStyle(id: string, patch: { color?: string; opacity?: number; symbol?: GeoSymbolSpec }) {
    setDescriptors(previous =>
      previous.map(descriptor => {
        if (descriptor.id !== id) return descriptor
        const next: GeoLayerDescriptor = { ...descriptor }
        if (patch.opacity !== undefined) next.opacity = patch.opacity
        if (patch.color !== undefined || patch.symbol !== undefined) {
          const simple = descriptor.renderer?.type === 'simple' ? descriptor.renderer : null
          next.renderer = {
            ...(simple ?? { type: 'simple' as const }),
            ...(patch.color === undefined ? {} : { color: patch.color }),
            ...(patch.symbol === undefined ? {} : { symbol: patch.symbol }),
          }
        }
        return next
      }),
    )
  }

  // —— 绘制顺序视图拖拽排序 ——
  function handleDragStart(event: DragEventLike, id: string) {
    setDraggedId(id)
    setDragOverPos(null)
    event.dataTransfer.effectAllowed = 'move'
    try {
      event.dataTransfer.setData('text/plain', id)
    } catch {
      // 部分浏览器在跨域/严格场景下 setData 会抛错，draggedId 已记录来源，可忽略。
    }
  }

  function handleDragOver(event: DragEventLike, index: number) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    // 鼠标位于行上半 → 插入到该行之前；下半 → 插入到该行之后（即下一行之前）。
    setDragOverPos(event.clientY < rect.top + rect.height / 2 ? index : index + 1)
  }

  function handleDrop(event: DragEventLike) {
    event.preventDefault()
    const id = draggedId
    const pos = dragOverPos
    setDraggedId(null)
    setDragOverPos(null)
    if (!id || pos === null) return
    // descriptors 顺序为底层在前；绘制顺序视图展示的是其 reverse（上层在前）。
    const order = [...descriptorsRef.current].reverse()
    const from = order.findIndex(item => item.id === id)
    if (from < 0) return
    const moved = order[from]!
    let to = pos
    order.splice(from, 1)
    // 先移除来源项，若原位置在目标之前，插入点需前移一位。
    if (from < to) to -= 1
    to = Math.max(0, Math.min(to, order.length))
    order.splice(to, 0, moved)
    // order 为上层在前，reverse 回底层在前的 descriptors 顺序，触发 reorderLayers 应用到地图。
    setDescriptors([...order].reverse())
  }

  function handleDragEnd() {
    setDraggedId(null)
    setDragOverPos(null)
  }

  async function saveBasemapConfig(input: { key?: string; basemaps: CustomBasemap[] }) {
    setSavingKey(true)
    setDialogError(null)
    try {
      const response = await bridge.saveConfig({
        ...(input.key ? { tianditu: { key: input.key, enabled: true } } : {}),
        basemaps: input.basemaps,
      })
      if (!response.ok) throw new Error(response.error?.message ?? '保存失败')
      setConfig(response.config ?? null)
      setKeyMasked(response.keyMasked)
      setDialog('none')
    } catch (cause) {
      setDialogError(errorText(cause))
    } finally {
      setSavingKey(false)
    }
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    setBusy(true)
    setDialogError(null)
    try {
      for (const file of Array.from(files)) {
        const buffer = new Uint8Array(await file.arrayBuffer())
        let ref: GeoRef

        const upload = await bridge.upload(file.name, bytesToBase64(buffer), currentSessionId())
        if (upload.ok && upload.ref) {
          ref = upload.ref
        } else if (
          upload.error?.code === 'HOST_UNAVAILABLE' &&
          buffer.byteLength <= 2 * 1024 * 1024 &&
          /\.(geojson|json|csv|txt)$/i.test(file.name)
        ) {
          // 仅演示模式没有 Host 时直接在浏览器读取小型文本文件；真实上传失败必须提示。
          ref = {
            kind: 'dataUri',
            dataUri: `data:${file.type || 'text/plain'};base64,${bytesToBase64(buffer)}`,
            name: file.name,
          }
        } else {
          throw new Error(upload.error?.message ?? '上传失败：Host 不可用')
        }

        const probe = await geoProbe({ ref, fileName: file.name, bytes: buffer })
        if (!probe.ok || !probe.descriptor) throw new Error(probe.error?.message ?? '无法识别格式')

        const descriptor: GeoLayerDescriptor = {
          ...probe.descriptor,
          metadata: {
            ...(probe.descriptor.metadata ?? {}),
            sourceName: file.name,
          },
        }

        // FileGDB 可能包含多个要素图层，先让用户选择。
        if (descriptor.sourceType === 'filegdb') {
          const listing = await bridge.gdbLayers(ref).catch(() => null)
          if (listing?.ok && (listing.layers?.length ?? 0) > 1) {
            setLayerPick({ descriptor, kind: 'filegdb', layers: listing.layers! })
            setPickedLayers([...listing.layers!])
            setDialogError(null)
            return
          }
        }

        appendDescriptors([descriptor])
        if (probe.warnings.length > 0) setError(probe.warnings.join('；'))
      }
      setDialog('none')
    } catch (cause) {
      setDialogError(errorText(cause))
    } finally {
      setBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  function confirmLayerPick() {
    const pick = layerPick
    if (!pick || pickedLayers.length === 0) return
    const descriptors: GeoLayerDescriptor[] = []
    for (const layerName of pickedLayers) {
      const descriptor: GeoLayerDescriptor = { ...pick.descriptor, title: layerName }
      if (pick.kind === 'wms') {
        descriptor.wms = { ...(descriptor.wms ?? { layers: [] }), layers: [layerName] }
      } else if (pick.kind === 'wmts') {
        descriptor.wmts = { ...(descriptor.wmts ?? { layer: '' }), layer: layerName }
      } else {
        descriptor.filegdb = { ...(descriptor.filegdb ?? {}), layerName }
      }
      descriptors.push(descriptor)
    }
    appendDescriptors(descriptors)
    // 清空 layerPick 状态，但不关闭弹框——用户可能还想继续浏览工作区加载更多数据
    setLayerPick(null)
    setPickedLayers([])
  }

  async function addUrl() {
    const url = addValue.trim()
    if (url === '') return
    setBusy(true)
    setDialogError(null)
    try {
      const probe = await geoProbe({ ref: { kind: 'url', url }, fetchUrl: true })
      if (!probe.ok || !probe.descriptor) throw new Error(probe.error?.message ?? '无法识别 URL')
      let sourceName = url
      try {
        const parsed = new URL(url)
        sourceName = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || parsed.host)
      } catch {
        // keep raw url
      }
      const descriptor: GeoLayerDescriptor = {
        ...probe.descriptor,
        metadata: {
          ...(probe.descriptor.metadata ?? {}),
          sourceName,
          sourceFingerprint: `url:${url}`,
        },
      }
      if (probe.options && probe.options.layers.length > 1) {
        setLayerPick({ descriptor, kind: probe.options.kind, layers: probe.options.layers })
        setPickedLayers([probe.options.layers[0]!])
        return
      }
      appendDescriptors([descriptor])
      setDialog('none')
      setAddValue('')
      if (probe.warnings.length > 0) setError(probe.warnings.join('；'))
    } catch (cause) {
      setDialogError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  async function addJson() {
    setDialogError(null)
    try {
      const parsed = JSON.parse(addValue) as GeoLayerDescriptor
      if (!parsed.id || !parsed.sourceType || !parsed.ref) throw new Error('descriptor 需要 id / sourceType / ref')
      appendDescriptors([parsed])
      setDialog('none')
      setAddValue('')
    } catch (cause) {
      setDialogError(errorText(cause))
    }
  }

  async function loadWorkspace(relative: string) {
    setWorkspaceBusy(true)
    setDialogError(null)
    try {
      const response = await bridge.workspace(relative, currentSessionId())
      if (!response.ok) throw new Error(response.error?.message ?? '无法读取工作区目录')
      setWorkspace({
        path: response.path ?? relative,
        root: response.root,
        entries: response.entries ?? [],
        truncated: response.truncated,
      })
    } catch (cause) {
      setDialogError(errorText(cause))
    } finally {
      setWorkspaceBusy(false)
    }
  }

  /** 普通目录进入下一级；.gdb 目录与空间数据文件直接加载。 */
  async function pickWorkspaceEntry(entry: WorkspaceEntry) {
    if (entry.kind === 'directory' && !entry.spatial) {
      const base = workspace?.path ?? ''
      void loadWorkspace(base ? `${base}/${entry.name}` : entry.name)
      return
    }
    setBusy(true)
    setDialogError(null)
    try {
      const probe = await bridge.probePath(entry.absolutePath)
      if (!probe.ok || !probe.descriptor) throw new Error(probe.error?.message ?? '无法识别格式')
      const descriptor: GeoLayerDescriptor = {
        ...probe.descriptor,
        metadata: {
          ...(probe.descriptor.metadata ?? {}),
          sourceName: entry.name,
          sourceFingerprint: `path:${entry.absolutePath}`,
        },
      }
      // FileGDB 可能包含多个要素图层，先让用户选择。
      if (descriptor.sourceType === 'filegdb') {
        const listing = await bridge.gdbLayers(descriptor.ref).catch(() => null)
        if (listing?.ok && (listing.layers?.length ?? 0) > 1) {
          setLayerPick({ descriptor, kind: 'filegdb', layers: listing.layers! })
          setPickedLayers([...listing.layers!])
          return
        }
      }
      appendDescriptors([descriptor])
      // 加载成功后不关闭弹框——用户可能还想继续浏览工作区加载更多数据
      if ((probe.warnings?.length ?? 0) > 0) setError(probe.warnings!.join('；'))
    } catch (cause) {
      setDialogError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  const button = (label: string, onClick: () => void) =>
    createElement('button', { className: 'dsh-geo-btn', onClick, disabled: busy }, label)

  const icon = (paths: string | string[], size = 16) =>
    createElement(
      'svg',
      {
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      (Array.isArray(paths) ? paths : [paths]).map((d, index) =>
        createElement('path', { d, key: index }),
      ),
    )

  const toolButton = (opts: {
    title: string
    label: string
    paths: string | string[]
    onClick: () => void
    accent?: boolean
  }) =>
    createElement(
      'button',
      {
        className: `dsh-geo-tool${opts.accent ? ' is-accent' : ''}`,
        title: opts.title,
        'aria-label': opts.title,
        disabled: busy,
        onClick: opts.onClick,
      },
      icon(opts.paths, 15),
      createElement('span', { className: 'dsh-geo-tool-label' }, opts.label),
    )

  const dialogHead = (title: string) =>
    createElement(
      'div',
      { className: 'dsh-geo-dialog-head' },
      createElement('h3', null, title),
      createElement(
        'button',
        { className: 'dsh-geo-dialog-close', 'aria-label': '关闭', onClick: closeDialog },
        '×',
      ),
    )

  const dialogErrorNode = dialogError
    ? createElement('p', { className: 'dsh-geo-dialog-error' }, dialogError)
    : null

  const submitRow = (label: string, onSubmit: () => void, disabled: boolean) =>
    createElement(
      'div',
      { className: 'dsh-geo-row' },
      createElement('button', { className: 'dsh-geo-btn', onClick: closeDialog }, '取消'),
      createElement(
        'button',
        { className: 'dsh-geo-btn dsh-geo-btn-primary', disabled, onClick: onSubmit },
        busy ? '处理中…' : label,
      ),
    )

  const mask = (...children: any[]) =>
    createElement(
      'div',
      {
        className: 'dsh-geo-mask',
        onMouseDown: (event: { target: unknown; currentTarget: unknown }) => {
          if (event.target === event.currentTarget) closeDialog()
        },
      },
      createElement('div', { className: 'dsh-geo-dialog' }, ...children),
    )

  const renderStyleEditor = (item: GeoLayerDescriptor) => {
    const renderer = item.renderer
    const simpleColor = !renderer || renderer.type === 'simple'
    const color = renderer?.type === 'simple' && renderer.color ? renderer.color : '#0f766e'
    const opacity = Math.round((item.opacity ?? 1) * 100)
    // 符号选择：按已加载图层的几何类型给出点/线/面常用符号。
    const geometry = layerStates[item.id]?.geometry
    const symbolConfig = geometry === 'raster' || !geometry ? null : SYMBOL_OPTIONS[geometry]
    const symbolEnabled = Boolean(symbolConfig) && STYLEABLE_COLOR.has(item.sourceType) && simpleColor
    const currentSymbol =
      (renderer?.type === 'simple' ? renderer.symbol?.[symbolConfig?.key ?? 'marker'] : undefined) ??
      symbolConfig?.fallback
    const openSymbolMenu = (event: { currentTarget: HTMLElement }) => {
      if (!symbolConfig) return
      if (symbolMenu?.id === item.id) {
        setSymbolMenu(null)
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      const width = symbolConfig.options.length * 28 + 10
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
      setSymbolMenu({ id: item.id, left, top: rect.bottom + 4 })
    }
    const symbolPicker =
      symbolConfig && STYLEABLE_COLOR.has(item.sourceType)
        ? [
            createElement('span', { className: 'dsh-geo-style-label', key: 'label' }, '符号'),
            createElement(
              'button',
              {
                key: 'btn',
                className: 'dsh-geo-symbol-btn',
                disabled: !symbolEnabled,
                title: !symbolEnabled
                  ? '当前使用分类/分级渲染'
                  : `当前符号：${symbolConfig.options.find(option => option.value === currentSymbol)?.label ?? ''}，点击更换`,
                onClick: openSymbolMenu,
              },
              symbolSwatch(geometry as 'point' | 'line' | 'polygon', String(currentSymbol), color),
              createElement('span', { className: 'dsh-geo-symbol-caret', 'aria-hidden': true }, '▾'),
            ),
          ]
        : []
    return createElement(
      'div',
      { className: 'dsh-geo-style' },
      ...symbolPicker,
      createElement('span', { className: 'dsh-geo-style-label' }, '颜色'),
      createElement('input', {
        type: 'color',
        className: 'dsh-geo-color',
        value: color,
        disabled: !STYLEABLE_COLOR.has(item.sourceType) || !simpleColor,
        title: !STYLEABLE_COLOR.has(item.sourceType)
          ? '该数据源不支持改颜色'
          : !simpleColor
            ? '当前使用分类/分级渲染'
            : '图层颜色',
        onChange: (event: { target: { value: string } }) =>
          updateLayerStyle(item.id, { color: event.target.value }),
      }),
      createElement('span', { className: 'dsh-geo-style-label' }, '透明度'),
      createElement('input', {
        type: 'range',
        className: 'dsh-geo-range',
        min: 0,
        max: 100,
        step: 5,
        value: String(opacity),
        title: '图层透明度',
        onChange: (event: { target: { value: string } }) =>
          updateLayerStyle(item.id, { opacity: Number(event.target.value) / 100 }),
      }),
      createElement('span', { className: 'dsh-geo-style-value' }, `${opacity}%`),
    )
  }

  const openLayerMenu = (id: string, event: { currentTarget: HTMLElement }) => {
    if (layerMenu?.id === id) {
      setLayerMenu(null)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const width = 128
    const height = 150
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    const top =
      rect.bottom + height + 8 > window.innerHeight ? Math.max(8, rect.top - height - 4) : rect.bottom + 4
    setLayerMenu({ id, left, top })
  }

  const renderLayerRow = (
    item: GeoLayerDescriptor,
    options?: { draggable?: boolean; index?: number },
  ) => {
    const state = layerStates[item.id]
    const hidden = hiddenIds.has(item.id)
    const title = item.title ?? sourceNameOf(item)
    const rowClasses = [
      'dsh-geo-layer-item',
      hidden ? 'is-hidden' : '',
      options?.draggable && draggedId === item.id ? 'is-dragging' : '',
      options?.draggable && dragOverPos === options.index ? 'is-drop-before' : '',
      options?.draggable && dragOverPos === (options.index ?? -1) + 1 ? 'is-drop-after' : '',
    ]
      .filter(Boolean)
      .join(' ')
    const dragProps = options?.draggable
      ? {
          draggable: true,
          onDragStart: (event: DragEventLike) => handleDragStart(event, item.id),
          onDragOver: (event: DragEventLike) => handleDragOver(event, options.index ?? 0),
          onDrop: (event: DragEventLike) => handleDrop(event),
          onDragEnd: handleDragEnd,
        }
      : {}
    return createElement(
      'div',
      { ...dragProps, className: rowClasses, key: item.id, title: layerTooltipOf(item) },
      createElement(
        'div',
        { className: 'dsh-geo-layer-row' },
        options?.draggable
          ? createElement(
              'span',
              { className: 'dsh-geo-grip', title: '拖拽调整绘制顺序', 'aria-hidden': true },
              icon(ICON_GRIP, 12),
            )
          : null,
        state && state.state !== 'loaded'
          ? createElement('span', {
              className: `dsh-geo-state is-${state.state}`,
              title: state.state === 'failed' ? state.message ?? '图层加载失败' : '图层加载中',
            })
          : createElement('span', { className: 'dsh-geo-state is-idle', 'aria-hidden': true }),
        createElement(
          'span',
          { className: 'dsh-geo-layer-icon', title: item.sourceType },
          icon(layerGlyph(item, state?.geometry), 12),
        ),
        renaming?.id === item.id
          ? createElement('input', {
              className: 'dsh-geo-rename',
              autoFocus: true,
              value: renaming.value,
              onChange: (event: { target: { value: string } }) =>
                setRenaming({ id: item.id, value: event.target.value }),
              onBlur: commitRename,
              onKeyDown: (event: { key: string }) => {
                if (event.key === 'Enter') commitRename()
                if (event.key === 'Escape') setRenaming(null)
              },
            })
          : createElement(
              'span',
              {
                className: 'dsh-geo-layer-title',
                title: `${title}（${item.sourceType}）· 双击重命名`,
                onDoubleClick: () => setRenaming({ id: item.id, value: title }),
              },
              title,
            ),
        createElement(
          'div',
          { className: 'dsh-geo-layer-actions' },
          createElement(
            'button',
            {
              className: `dsh-geo-icon-btn dsh-geo-eye${hidden ? ' is-off' : ''}`,
              title: hidden ? '显示图层' : '隐藏图层',
              'aria-label': hidden ? '显示图层' : '隐藏图层',
              onClick: () => toggleVisible(item.id),
            },
            icon(
              hidden
                ? ['M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8Z', 'M2.5 2.5l11 11']
                : [
                    'M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8Z',
                    'M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Z',
                  ],
              14,
            ),
          ),
          createElement(
            'button',
            {
              className: 'dsh-geo-icon-btn dsh-geo-more',
              title: '更多操作',
              'aria-label': '更多操作',
              onClick: (event: { currentTarget: HTMLElement }) => openLayerMenu(item.id, event),
            },
            '···',
          ),
        ),
      ),
      exportMenuId === item.id
        ? createElement(
            'div',
            { className: 'dsh-geo-export' },
            createElement('span', { className: 'dsh-geo-style-label' }, '导出为'),
            createElement(
              'button',
              {
                className: 'dsh-geo-mini',
                disabled: exportingId === item.id,
                onClick: () => void exportLayer(item, 'geojson'),
              },
              'GeoJSON',
            ),
            createElement(
              'button',
              {
                className: 'dsh-geo-mini',
                disabled: exportingId === item.id,
                onClick: () => void exportLayer(item, 'shapefile'),
              },
              'Shapefile (.zip)',
            ),
            exportingId === item.id
              ? createElement('span', { className: 'dsh-geo-style-value' }, '导出中…')
              : null,
          )
        : null,
      stylingId === item.id ? renderStyleEditor(item) : null,
    )
  }

  const renderLayerMenu = () => {
    if (!layerMenu) return null
    const item = descriptors.find(descriptor => descriptor.id === layerMenu.id)
    if (!item) return null
    const entry = (
      label: string,
      paths: string[],
      action: () => void,
      options?: { danger?: boolean; disabled?: boolean; title?: string; active?: boolean },
    ) =>
      createElement(
        'button',
        {
          className: `dsh-geo-layer-menu-item${options?.danger ? ' is-danger' : ''}${options?.active ? ' is-active' : ''}`,
          disabled: options?.disabled,
          title: options?.title,
          'aria-pressed': options?.active,
          onClick: () => {
            setLayerMenu(null)
            action()
          },
        },
        icon(paths, 13),
        createElement('span', null, label),
      )
    return createPortal(
      createElement(
        'div',
        {
          className: 'dsh-geo-layer-menu',
          ref: layerMenuRef,
          style: { left: layerMenu.left, top: layerMenu.top },
        },
        entry(
          '刷新',
          ['M13 8a5 5 0 1 1-1.6-3.7', 'M13.2 2.6v3.2H10'],
          () => reloadLayer(item.id),
          { title: '重新加载数据源（重新探测/转换）' },
        ),
        entry(
          '定位',
          [
            'M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2',
            'M8 4.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z',
          ],
          () => zoomLayer(item.id),
          { title: '定位到图层' },
        ),
        entry(
          '样式',
          ['M8 2s4 4.1 4 6.6A4 4 0 0 1 4 8.6C4 6.1 8 2 8 2Z'],
          () => {
            setExportMenuId(null)
            setStylingId(stylingId === item.id ? null : item.id)
          },
          { title: '颜色、透明度与符号', active: stylingId === item.id },
        ),
        entry(
          exportingId === item.id ? '导出中…' : '导出',
          ['M8 2v7.2', 'M5 5l3-3 3 3', 'M3 10.2V13h10v-2.8'],
          () => {
            setStylingId(null)
            setExportMenuId(exportMenuId === item.id ? null : item.id)
          },
          {
            disabled: !EXPORTABLE.has(item.sourceType) || exportingId === item.id,
            active: exportMenuId === item.id,
            title: EXPORTABLE.has(item.sourceType)
              ? '导出 GeoJSON 或 Shapefile'
              : `${item.sourceType} 暂不支持导出`,
          },
        ),
        entry(
          '移除',
          ['M2.8 4.3h10.4', 'M6 4.3V2.6h4v1.7', 'M4.4 4.3l.6 9.1h6l.6-9.1'],
          () => removeDescriptorIds([item.id]),
          { danger: true, title: '移除图层' },
        ),
      ),
      containerRef.current ?? document.body,
    )
  }

  const renderSymbolMenu = () => {
    if (!symbolMenu) return null
    const item = descriptors.find(descriptor => descriptor.id === symbolMenu.id)
    if (!item) return null
    const geometry = layerStates[item.id]?.geometry
    const config = geometry === 'raster' || !geometry ? null : SYMBOL_OPTIONS[geometry]
    if (!config) return null
    const renderer = item.renderer
    const simpleColor = !renderer || renderer.type === 'simple'
    const color = renderer?.type === 'simple' && renderer.color ? renderer.color : '#0f766e'
    const current = (renderer?.type === 'simple' ? renderer.symbol?.[config.key] : undefined) ?? config.fallback
    return createPortal(
      createElement(
        'div',
        {
          className: 'dsh-geo-symbol-menu',
          ref: symbolMenuRef,
          style: { left: symbolMenu.left, top: symbolMenu.top },
        },
        ...config.options.map(option =>
          createElement(
            'button',
            {
              key: option.value,
              className: `dsh-geo-symbol-option${current === option.value ? ' is-active' : ''}`,
              title: option.label,
              disabled: !simpleColor,
              onClick: () => {
                // 保留已有符号字段（如 size/width），只替换当前几何类型对应的键。
                updateLayerStyle(item.id, {
                  symbol: {
                    ...(renderer?.type === 'simple' ? renderer.symbol : undefined),
                    [config.key]: option.value,
                  } as GeoSymbolSpec,
                })
                setSymbolMenu(null)
              },
            },
            symbolSwatch(geometry as 'point' | 'line' | 'polygon', option.value, color),
          ),
        ),
      ),
      containerRef.current ?? document.body,
    )
  }

  const renderLayerPanel = () => {
    const drawingOrder = [...descriptors].reverse()
    return createElement(
      'div',
      { className: 'dsh-geo-layer-wrap' },
      createElement(
        'div',
        { className: 'dsh-geo-layer-view' },
        createElement(
          'button',
          {
            className: `dsh-geo-view-btn${layerView === 'drawing' ? ' is-active' : ''}`,
            title: '按绘制顺序列出',
            'aria-pressed': layerView === 'drawing',
            onClick: () => setLayerView('drawing'),
          },
          icon(
            [
              'M8 2.2 13.8 5 8 7.8 2.2 5Z',
              'M2.2 8 8 10.8 13.8 8',
              'M2.2 11 8 13.8 13.8 11',
            ],
            12,
          ),
          '绘制顺序',
        ),
        createElement(
          'button',
          {
            className: `dsh-geo-view-btn${layerView === 'source' ? ' is-active' : ''}`,
            title: '按数据源列出',
            'aria-pressed': layerView === 'source',
            onClick: () => setLayerView('source'),
          },
          icon(
            [
              'M8 2c3 0 5 .9 5 2s-2 2-5 2-5-.9-5-2 2-2 5-2Z',
              'M3 4v8c0 1.1 2 2 5 2s5-.9 5-2V4',
              'M3 8c0 1.1 2 2 5 2s5-.9 5-2',
            ],
            12,
          ),
          '数据源',
        ),
        createElement('span', { className: 'dsh-geo-layer-count' }, `${descriptors.length} 个图层`),
      ),
      createElement(
        'div',
        { className: 'dsh-geo-layer-scroll' },
        descriptors.length === 0
          ? createElement('p', { className: 'dsh-geo-layer-empty' }, '暂无图层，可通过对话或工具条添加空间数据。')
          : layerView === 'drawing'
            ? createElement(
                'div',
                { className: 'dsh-geo-layer-list' },
                [
                  createElement(
                    'p',
                    { className: 'dsh-geo-layer-hint', key: 'hint' },
                    '拖拽左侧手柄调整绘制顺序：上方图层覆盖下方。',
                  ),
                  ...drawingOrder.map((item, index) => renderLayerRow(item, { draggable: true, index })),
                ],
              )
            : createElement(
                'div',
                { className: 'dsh-geo-groups' },
                [
                  createElement(
                    'p',
                    { className: 'dsh-geo-layer-hint', key: 'hint' },
                    '同一数据源归为一组，标题直接显示数据源路径；悬停可查看完整内容。',
                  ),
                  ...layerGroups.map(group =>
                    createElement(
                      'div',
                      { className: 'dsh-geo-group', key: group.key },
                      createElement(
                        'div',
                        {
                          className: 'dsh-geo-group-head',
                          title: group.source,
                        },
                        createElement(
                          'span',
                          { className: 'dsh-geo-group-icon' },
                          icon(sourceGlyph(group.items[0]!), 12),
                        ),
                        createElement('span', { className: 'dsh-geo-group-name', title: group.source }, group.source),
                        createElement('span', { className: 'dsh-geo-group-count' }, String(group.items.length)),
                        createElement(
                          'button',
                          {
                            className: 'dsh-geo-group-remove',
                            title: '移除该数据源的全部图层',
                            onClick: () =>
                              setConfirmRemove({
                                ids: group.items.map(item => item.id),
                                label: group.label,
                                count: group.items.length,
                              }),
                          },
                          '×',
                        ),
                      ),
                      createElement(
                        'div',
                        { className: 'dsh-geo-group-items' },
                        group.items.map(item => renderLayerRow(item)),
                      ),
                    ),
                  ),
                ],
              ),
      ),
    )
  }

  const renderDialog = () => {
    // 数据源分组整组移除的二次确认：优先于其它对话框展示。
    if (confirmRemove) {
      return mask(
        dialogHead('移除数据源'),
        createElement(
          'p',
          { className: 'dsh-geo-hint' },
          `确定移除数据源「${confirmRemove.label}」及其 ${confirmRemove.count} 个图层吗？此操作不可撤销。`,
        ),
        createElement(
          'div',
          { className: 'dsh-geo-row' },
          createElement(
            'button',
            { className: 'dsh-geo-btn', onClick: () => setConfirmRemove(null) },
            '取消',
          ),
          createElement(
            'button',
            {
              className: 'dsh-geo-btn dsh-geo-btn-danger',
              onClick: () => {
                removeDescriptorIds(confirmRemove.ids)
                setConfirmRemove(null)
              },
            },
            '移除',
          ),
        ),
      )
    }

    if (dialog === 'none') return null

    if (layerPick) {
      const allPicked = pickedLayers.length === layerPick.layers.length
      const toggleLayer = (name: string) => {
        setPickedLayers(previous =>
          previous.includes(name) ? previous.filter(item => item !== name) : [...previous, name],
        )
      }
      const toggleAll = () => {
        setPickedLayers(allPicked ? [] : [...layerPick.layers])
      }
      return mask(
        dialogHead('选择图层'),
        createElement(
          'p',
          { className: 'dsh-geo-hint' },
          `该数据源包含 ${layerPick.layers.length} 个图层，可多选批量添加：`,
        ),
        createElement(
          'div',
          { className: 'dsh-geo-row', style: { marginBottom: 8 } },
          createElement('button', { className: 'dsh-geo-btn', onClick: toggleAll }, allPicked ? '全部取消' : '全部选中'),
          createElement('span', { className: 'dsh-geo-style-value' }, `已选 ${pickedLayers.length} / ${layerPick.layers.length}`),
        ),
        createElement(
          'div',
          {
            className: 'dsh-geo-layer-pick-list',
            style: { maxHeight: 240, overflowY: 'auto', border: '1px solid var(--dsh-border, #ddd)', borderRadius: 4, padding: '4px 8px' },
          },
          layerPick.layers.map(name =>
            createElement(
              'label',
              {
                key: name,
                style: { display: 'flex', alignItems: 'center', gap: 6, padding: '3px 0', cursor: 'pointer' },
              },
              createElement('input', {
                type: 'checkbox',
                checked: pickedLayers.includes(name),
                onChange: () => toggleLayer(name),
              }),
              createElement('span', null, name),
            ),
          ),
        ),
        dialogErrorNode,
        createElement(
          'div',
          { className: 'dsh-geo-row' },
          createElement('button', {
            className: 'dsh-geo-btn',
            onClick: () => {
              // 返回工作区浏览，不关闭整个弹框
              setLayerPick(null)
              setPickedLayers([])
            },
          }, '返回工作区'),
          createElement(
            'button',
            {
              className: 'dsh-geo-btn dsh-geo-btn-primary',
              disabled: busy || pickedLayers.length === 0,
              onClick: confirmLayerPick,
            },
            busy ? '处理中…' : '添加',
          ),
        ),
      )
    }

    if (dialog === 'basemap') {
      return createElement(BasemapDialog, {
        keyMasked,
        hasKey,
        saving: savingKey,
        error: dialogError,
        basemaps: config?.basemaps ?? [],
        onSave: input => void saveBasemapConfig(input),
        onClose: closeDialog,
      })
    }

    if (dialog === 'workspace') {
      const segments = workspace?.path ? workspace.path.split('/') : []
      const list = workspace?.entries ?? []
      return mask(
        dialogHead('从工作区选择'),
        createElement(
          'p',
          { className: 'dsh-geo-hint', title: workspace?.root },
          workspace?.root ? `根目录：${workspace.root}` : '正在读取工作区…',
        ),
        createElement(
          'div',
          { className: 'dsh-geo-crumbs' },
          createElement('button', { className: 'dsh-geo-crumb', onClick: () => void loadWorkspace('') }, '工作区'),
          segments.map((segment, index) =>
            createElement(
              'span',
              { className: 'dsh-geo-crumb-item', key: `crumb-${index}` },
              createElement('span', { className: 'dsh-geo-crumb-sep' }, '/'),
              createElement(
                'button',
                {
                  className: 'dsh-geo-crumb',
                  onClick: () => void loadWorkspace(segments.slice(0, index + 1).join('/')),
                },
                segment,
              ),
            ),
          ),
        ),
        workspaceBusy
          ? createElement('p', { className: 'dsh-geo-hint' }, '正在读取目录…')
          : list.length === 0
            ? createElement('p', { className: 'dsh-geo-hint' }, '该目录下没有可显示的文件')
            : createElement(
                'div',
                { className: 'dsh-geo-ws-list' },
                list.map(entry =>
                  createElement(
                    'button',
                    {
                      className: `dsh-geo-ws-row${entry.spatial ? ' is-spatial' : ''}`,
                      key: entry.absolutePath,
                      title: entry.absolutePath,
                      disabled: busy || (entry.kind === 'file' && !entry.spatial),
                      onClick: () => void pickWorkspaceEntry(entry),
                    },
                    createElement('span', { className: 'dsh-geo-ws-name' }, entry.name),
                    createElement(
                      'span',
                      { className: `dsh-geo-ws-tag${entry.spatial ? ' is-ok' : ''}` },
                      entry.kind === 'directory' ? (entry.spatial ? 'FileGDB' : '目录') : entry.spatial ? '可加载' : '不支持',
                    ),
                  ),
                ),
              ),
        workspace?.truncated ? createElement('p', { className: 'dsh-geo-hint' }, '条目过多，仅显示前 1000 项') : null,
        dialogErrorNode,
      )
    }

    if (dialog === 'file') {
      return mask(
        dialogHead('添加数据文件'),
        createElement(
          'div',
          {
            className: `dsh-geo-dropzone${dragOver ? ' is-over' : ''}`,
            onClick: () => fileInputRef.current?.click(),
            onDragOver: (event: { preventDefault(): void }) => {
              event.preventDefault()
              setDragOver(true)
            },
            onDragLeave: () => setDragOver(false),
            onDrop: (event: { preventDefault(): void; dataTransfer: { files: FileList } }) => {
              event.preventDefault()
              setDragOver(false)
              void handleFiles(event.dataTransfer.files)
            },
          },
          icon(ICON_UPLOAD, 26),
          createElement('strong', null, '点击选择文件，或拖拽到此处'),
          createElement(
            'span',
            { className: 'dsh-geo-hint' },
            '支持 GeoJSON / Shapefile(zip) / CSV / GeoTIFF / FileGDB(zip)，可多选',
          ),
        ),
        busy ? createElement('p', { className: 'dsh-geo-hint' }, '正在解析文件…') : null,
        dialogErrorNode,
      )
    }

    if (dialog === 'url') {
      return mask(
        dialogHead('从 URL 加载'),
        createElement(
          'p',
          { className: 'dsh-geo-hint' },
          '支持 WMS / WMTS / XYZ / ArcGIS REST / 3D Tiles 等在线服务地址。',
        ),
        createElement('input', {
          className: 'dsh-geo-input',
          placeholder: 'https://example.com/...',
          value: addValue,
          autoFocus: true,
          onChange: (event: { target: { value: string } }) => setAddValue(event.target.value),
          onKeyDown: (event: { key: string }) => {
            if (event.key === 'Enter') void addUrl()
          },
        }),
        dialogErrorNode,
        submitRow('加载', () => void addUrl(), busy || addValue.trim() === ''),
      )
    }

    return mask(
      dialogHead('粘贴 JSON'),
      createElement(
        'p',
        { className: 'dsh-geo-hint' },
        '用途：直接加载一段图层描述。可粘贴对话中 geo_probe 返回的 GeoLayerDescriptor，或按示例手写；id、sourceType、ref 为必填。',
      ),
      createElement('textarea', {
        className: 'dsh-geo-textarea',
        placeholder: [
          '{',
          '  "id": "demo-geojson",',
          '  "sourceType": "geojson",',
          '  "title": "示例图层",',
          '  "ref": { "kind": "url", "url": "https://example.com/points.geojson" }',
          '}',
        ].join('\n'),
        value: addValue,
        autoFocus: true,
        onChange: (event: { target: { value: string } }) => setAddValue(event.target.value),
      }),
      dialogErrorNode,
      submitRow('加载', () => void addJson(), busy || addValue.trim() === ''),
    )
  }

  const hasKey = Boolean(config?.tianditu.hasKey || config?.tianditu.key)

  return createElement(
    'div',
    { className: `dsh-geo-panel${theme === 'dark' ? ' calcite-mode-dark' : ''}`, 'data-basemap': basemapId },
    createElement(
      'div',
      { className: 'dsh-geo-toolbar' },
      toolButton({
        title: '添加数据文件（GeoJSON / Shapefile / CSV / GeoTIFF / FileGDB）',
        label: '添加文件',
        paths: ICON_FILE,
        onClick: () => openDialog('file'),
      }),
      toolButton({
        title: '从工作区选择空间数据文件',
        label: '工作区',
        paths: ICON_FOLDER,
        onClick: () => openDialog('workspace'),
      }),
      toolButton({
        title: '从 URL 加载在线服务',
        label: '添加 URL',
        paths: ICON_URL,
        onClick: () => openDialog('url'),
      }),
      toolButton({
        title: '粘贴 GeoLayerDescriptor JSON',
        label: '粘贴 JSON',
        paths: ICON_JSON,
        onClick: () => openDialog('json'),
      }),
      createElement('div', { className: 'dsh-geo-divider' }),
      toolButton({
        title: '底图配置：天地图 tk 与自定义底图',
        label: '底图',
        paths: ICON_BASEMAP,
        accent: !hasKey,
        onClick: () => openDialog('basemap'),
      }),
    ),
    error
      ? createElement(
          'div',
          { className: 'dsh-geo-error' },
          createElement('span', null, error),
          createElement('button', {
            type: 'button',
            className: 'dsh-geo-error-close',
            title: '关闭此提示',
            onClick: () => setError(null),
          }, '×'),
        )
      : null,
    createElement(
      'div',
      { className: 'dsh-geo-map-wrap' },
      createElement('div', { ref: containerRef, className: 'dsh-geo-map' }),
    ),
    createElement('input', {
      ref: fileInputRef,
      type: 'file',
      multiple: true,
      style: { display: 'none' },
      accept: '.geojson,.zip,.csv,.tif,.tiff,.cog',
      onChange: (event: { target: HTMLInputElement }) => void handleFiles(event.target.files),
    }),
    renderDialog(),
    renderLayerMenu(),
    renderSymbolMenu(),
    layerPanelRef.current ? createPortal(renderLayerPanel(), layerPanelRef.current) : null,
  )
}
