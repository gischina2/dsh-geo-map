import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { zipSync } from 'fflate'
import {
  SOURCE_TYPES,
  type GeoClassSymbolTarget,
  type GeoCimStyleOverrides,
  type GeoCimSymbolRef,
  type GeoError,
  type GeoLabelClassStyle,
  type GeoLabelPlacement,
  type GeoLabelingSpec,
  type GeoLayerDescriptor,
  type GeoPopupSpec,
  type GeoRef,
  type GeoRendererSpec,
  type GeoSymbolSpec,
  type LayerGroupMeta,
  type SourceType,
} from '@shared/types'
import type { ClientCommand, CustomBasemap, HostConfig, RenderStatusRequest, WorkspaceEntry } from '@shared/protocol'
import { toGeoError } from '@shared/errors'
import { fingerprintOf, sourceNameOf, withSource } from './layerFingerprint'
import { loadArcgis, configureArcgis, ensureArcgisCss, removeArcgisCss, type ArcgisModule } from '../arcgis'
import { createHostBridge, type HostBridge } from '../hostBridge'
import { applyPopup, buildArcGisLayer } from '../map/buildLayer'
import { buildTerrainLayer } from '../map/elevation'
import { applyRenderer } from '../map/renderers'
import { ExportLayerDialog, type ExportDialogFormat } from './ExportLayerDialog'
import { LayerPropertiesPanel, type LayerScaleRange } from './LayerPropertiesPanel'
import {
  applyGroupDrop,
  applyLayerDrop,
  buildLayerGroupBlocks,
  dissolveGroupOrder,
  groupIdOf,
  groupVisibilityState,
  moveLayerToGroupOrder,
  prepareServiceGroupBatch,
  sameDropTarget,
  type LayerDropTarget,
} from './layerGroups'
import { buildRendererWithCimSelection, patchCimLocationRenderer } from '../map/cimSymbolSelection'
import { applyLabeling, normalizeLabeling } from '../map/labeling'
import {
  loadSymbolManifest,
  loadCimSymbol,
  hasCimStyleOverrides,
  renderSymbolThumbHTML,
  groupsForGeometry,
  symbolsForGroup,
  geometryTitleOf,
  ALL_SYMBOLS_GROUP_ID,
  CUSTOM_SYMBOLS_GROUP_ID,
  filterSymbolsForGallery,
  loadCustomSymbols,
  saveCustomSymbols,
  rasterizeSymbolFileToDataUrl,
  type CustomSymbolRecord,
  type SymbolManifest,
  type SymbolManifestEntry,
  type SymbolGeometry,
} from '../map/symbols'
import {
  createMapSession,
  pickViewType,
  supportsWebGL2,
  type BasemapItem,
  type MapSession,
  type ViewState,
} from '../map/view'
import { createBasemapLayers, validateCustomBasemap } from '../tianditu'
import { computeSmartSpecForLayer, computeSmartSpecFromSample, effectiveNormalizationField } from '../map/smartApply'
import {
  buildHeatmapSpec,
  HEATMAP_COLOR_RAMPS,
  HEATMAP_RADIUS_PER_BLUR,
  type HeatmapSpecParams,
} from '../map/heatmapSpec'
import {
  DEFAULT_CLASSES,
  DIVERGING_RAMP_COLORS,
  MAX_CLASSES,
  MIN_CLASSES,
  NUMERIC_THEME_OPTIONS,
  SMART_CLASSIFY_METHOD_OPTIONS,
  applyClassBreaksRange,
  clampClasses,
  computeLineBreaks,
  fieldKindOf,
  fieldMappingKindOf,
  formatBreakNumber,
  inferLineSmartParams,
  listLineMappingFields,
  numericStatsOf,
  queryLineFieldValues,
  sampleColorRamp,
  smartSampleCacheKey,
  themeColorsForBreaks,
  themeUsesAnchor,
  validateManualBreaks,
  type LineSmartMethod,
  type LineSmartParams,
  type LineSmartTemplate,
  type LineSmartTheme,
} from '../map/lineSmartStyle'
import { ROUND_CLASS_STEPS } from '@shared/smartStyleLimits'
import { getColorRamp } from '../map/colorRamps'
import { isUniqueValueHidden, uniqueValueKey } from '../map/legendModel'
import { classSymbolOf, classSymbolOverrideOf, isClassRenderer, updateClassSymbol } from '../map/classSymbols'
import {
  defaultOutlineFor,
  inferFeatureSmartParams,
  type FeatureSmartGeometry,
  type FeatureSmartParams,
  type FeatureSmartTemplate,
} from '../map/featureSmartStyle'
import { StyleHistogram } from './StyleHistogram'
import { ColorRampGallery } from './ColorRampGallery'
import { CurrentSymbolCard } from './CurrentSymbolCard'
import { LegendCard } from './LegendCard'
import { geoProbe } from '../probe/geoProbe'
import { BasemapDialog } from './BasemapDialog'
import { AttributeTable } from './AttributeTable'
import { LabelingSection, LabelStyleEditor } from './LabelingEditor'
import { PopupEditor } from './PopupEditor'
import { ColorPickerField } from './ColorPickerField'
import { recommendTemplates, SMART_TEMPLATE_TITLES, type AttributeKind } from '../map/templateCatalog'
import { sampleArcadeExpressionValues } from '../map/arcadeExpression'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 读取渲染器中当前使用的 CIM 符号引用。
 * 简单 / 唯一值 / 分级渲染器都支持共用基础符号；热力图等没有 symbol 字段。
 */
function cimRefOfRenderer(renderer: GeoRendererSpec | undefined): GeoCimSymbolRef | undefined {
  if (!renderer || renderer.type === 'heatmap' || renderer.type === 'dot-density') return undefined
  return renderer.symbol?.cimRef
}

/** 点图层（point / multipoint）判定：用于点符号相关控件的显示与配色开关。 */
function isPointGeometry(geometryType?: string): boolean {
  return geometryType === 'point' || geometryType === 'multipoint'
}

/**
 * 等待图层重绘完成后再结束「样式生效中」动画。
 * renderer 赋值后 ArcGIS 内部重绘较慢（大图层可达十几秒），轮询 layerView.updating
 * 直到稳定；带最小显示时长（避免快速操作闪烁）与超时兜底（异常图层不卡住动画）。
 */
async function waitForLayerDraw(view: any, layer: any, minMs = 450, timeoutMs = 30000): Promise<void> {
  if (!view || !layer) return
  const started = Date.now()
  let layerView: any = null
  try {
    layerView = await view.whenLayerView(layer)
  } catch {
    return
  }
  await new Promise<void>(resolve => {
    let settled = 0
    const tick = () => {
      const elapsed = Date.now() - started
      if (view.destroyed || elapsed >= timeoutMs) {
        resolve()
        return
      }
      const updating = layerView?.updating === true
      if (!updating && elapsed >= minMs) {
        settled += 1
        if (settled >= 3) {
          resolve()
          return
        }
      } else {
        settled = 0
      }
      setTimeout(tick, 120)
    }
    setTimeout(tick, 120)
  })
}

function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>
}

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
  return toGeoError(error).message
}

function formatInfoAltitude(meters: number): string {
  if (!Number.isFinite(meters)) return '—'
  if (meters >= 1000) return `${Math.round(meters / 1000).toLocaleString('en-US')} km`
  return `${Math.round(meters)} m`
}

/**
 * 天地图健康状态：把“网络问题”和“密钥问题”分开，避免用户分不清到底是断网还是 tk 失效。
 * unknown = 尚未探测（此时不置灰，避免一进页面就误判）。
 */
type TiandituHealth =
  | 'unknown'
  | 'ok'
  | 'offline' // 浏览器无网络
  | 'no-key' // 未配置 tk
  | 'unreachable' // 宿主连不上天地图：无互联网 / 网络受限
  | 'invalid-key' // tk 无效或已过期
  | 'rate-limited' // tk 配额用尽或被限流
  | 'error' // 其他服务异常

interface TiandituAvailability {
  disabled: boolean
  reason: string
}

/** 天地图底图是否在底图切换器中置灰不可选，并给出“网络 / 密钥”明确区分的原因。 */
function tiandituAvailability(
  cfg: HostConfig | null,
  online: boolean,
  health: TiandituHealth,
): TiandituAvailability {
  if (!cfg) return { disabled: false, reason: '' }
  if (cfg.offline.allowOnlineBasemap === false) {
    return { disabled: true, reason: '已在配置中禁用在线底图（offline.allowOnlineBasemap=false）' }
  }
  if (cfg.tianditu.enabled === false) {
    return { disabled: true, reason: '天地图底图已在配置中停用（tianditu.enabled=false）' }
  }
  // 未配置 tk 是首要阻塞项：与网络无关，必须先让用户知道要去填密钥。
  if (cfg.tianditu.hasKey === false && !(cfg.tianditu.key ?? '').trim()) {
    return {
      disabled: true,
      reason: '【未配置 tk】插件不再内置默认天地图密钥，请在「底图配置」中填写自己申请的天地图 tk；内网使用可直接添加自定义底图',
    }
  }
  if (!online) {
    return {
      disabled: true,
      reason: '【网络问题】当前无网络连接，无法访问天地图在线底图（与 tk 是否有效无关）。可在「底图配置」中添加内网自定义底图',
    }
  }
  switch (health) {
    case 'no-key':
      return {
        disabled: true,
        reason: '【未配置 tk】插件不再内置默认天地图密钥，请在「底图配置」中填写自己申请的天地图 tk',
      }
    case 'unreachable':
      return {
        disabled: true,
        reason: '【网络问题】无法连接天地图服务器：无互联网或网络受限（不是 tk 无效）。可在「底图配置」中添加内网自定义底图',
      }
    case 'invalid-key':
      return {
        disabled: true,
        reason: '【tk 问题】天地图拒绝了请求（401/403/418 等 4xx，或返回错误说明而非瓦片）：tk 无效、过期或未授权，网络本身正常。请在「底图配置」中更换有效的 tk',
      }
    case 'rate-limited':
      return {
        disabled: true,
        reason: '【tk 问题】天地图返回限流：tk 配额用尽或请求过于频繁。请稍后重试，或在「底图配置」中更换 tk',
      }
    case 'error':
      return { disabled: true, reason: '天地图服务返回异常，暂时不可用；可在「底图配置」中添加内网自定义底图' }
    default:
      return { disabled: false, reason: '' }
  }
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

/* 布局与配色工具条图标 */

const ICON_LAYERS = [
  'M8 2.2 13.8 5 8 7.8 2.2 5Z',
  'M2.2 8 8 10.8 13.8 8',
  'M2.2 11 8 13.8 13.8 11',
]
const ICON_STYLE = [
  'M8 2s4 4.1 4 6.6A4 4 0 0 1 4 8.6C4 6.1 8 2 8 2Z',
  'M6.2 10.6c.4 1 1.1 1.6 2 1.8',
]
const ICON_TRASH = ['M2.8 4.3h10.4', 'M6 4.3V2.6h4v1.7', 'M4.4 4.3l.6 9.1h6l.6-9.1']
const ICON_EYE = [
  'M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8Z',
  'M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Z',
]
const ICON_EYE_OFF = [
  'M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8Z',
  'M2.5 2.5l11 11',
]
/* 底部操作条：地图控件图标 */
const ICON_BASEMAP_SWITCH = [
  'M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2Z',
  'M2.4 8h11.2',
  'M8 2.2c2.2 1.8 2.2 9.8 0 11.6',
  'M8 2.2c-2.2 1.8-2.2 9.8 0 11.6',
]
const ICON_ZOOM_IN = [
  'M6.8 2.6a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4Z',
  'M10 10l3.4 3.4',
  'M6.8 4.9v3.8',
  'M4.9 6.8h3.8',
]
const ICON_COMPASS = [
  'M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2Z',
  'M10.4 5.6 9.1 9.1 5.6 10.4 6.9 6.9Z',
]

/* 主题切换图标：按钮用日月混合，菜单项用自动/浅色/深色 */
function currentHostTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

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

/** 图层卡片右侧的短类型标签（参照 GeoLibre 的 layerTypeLabel）。 */
const LAYER_TYPE_LABEL: Record<SourceType, string> = {
  geojson: 'GeoJSON',
  shapefile: 'SHP',
  filegdb: 'GDB',
  csv: 'CSV',
  geotiff: 'TIFF',
  xyz: 'XYZ',
  wms: 'WMS',
  wmts: 'WMTS',
  tiles3d: '3D Tiles',
  mapserver: 'ArcGIS',
  featureserver: 'ArcGIS',
  imageserver: 'ArcGIS',
  sceneserver: 'ArcGIS',
  vectortileserver: 'ArcGIS',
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
    case 'vectortileserver':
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
  if (layer?.type === 'tile' || layer?.type === 'web-tile' || layer?.type === 'base-tile' || layer?.type === 'imagery') return 'raster'
  return undefined
}

/** 标注字段下拉可用的字段（点 / 线 / 面统一从图层 fields 提取）。 */
function labelFieldsOf(layer: any): { name: string; alias: string; type?: string }[] {
  const raw: any[] = Array.isArray(layer?.fields) ? layer.fields : []
  const list: { name: string; alias: string; type?: string }[] = []
  const seen = new Set<string>()
  for (const field of raw) {
    const name = field?.name
    if (typeof name !== 'string' || !name || seen.has(name)) continue
    if (field.type === 'geometry' || field.type === 'blob' || field.type === 'raster') continue
    if (name.startsWith('__')) continue
    seen.add(name)
    list.push({ name, alias: typeof field.alias === 'string' && field.alias ? field.alias : name, type: typeof field.type === 'string' ? field.type : '' })
  }
  return list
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

/** ArcGIS REST 服务类型段，用于从服务地址中识别服务名并归并到同一默认图组。 */
const ARCGIS_SERVICE_SEGMENTS = new Set([
  'featureserver',
  'mapserver',
  'imageserver',
  'sceneserver',
  'vectortileserver',
])

/** 取 URL 服务根地址：ArcGIS 服务去掉末尾 layerId（/FeatureServer/0 → /FeatureServer），保留 query/token。 */
function serviceRootUrl(descriptor: GeoLayerDescriptor): string {
  const ref = descriptor.ref
  if (ref.kind !== 'url' && ref.kind !== 'hostAsset') return ''
  try {
    const u = new URL(ref.url, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)
    if (ARCGIS_SERVICE_SEGMENTS.has(descriptor.sourceType.toLowerCase())) {
      u.pathname = u.pathname.replace(/\/+\d+\/?$/, '/')
    }
    return u.toString()
  } catch {
    return ref.url ?? ''
  }
}

/** 默认图组的显示名：ArcGIS 服务取服务名（如 .../NatualDisasters.../FeatureServer → NatualDisasters...）。 */
function serviceGroupName(descriptor: GeoLayerDescriptor): string {
  const ref = descriptor.ref
  if (ref.kind === 'url' || ref.kind === 'hostAsset') {
    try {
      const segments = new URL(ref.url, typeof window === 'undefined' ? 'http://localhost/' : window.location.href)
        .pathname.split('/')
        .filter(Boolean)
        .map(segment => {
          try {
            return decodeURIComponent(segment)
          } catch {
            return segment
          }
        })
      const idx = segments.findIndex(segment => ARCGIS_SERVICE_SEGMENTS.has(segment.toLowerCase()))
      if (idx > 0) return segments[idx - 1] ?? sourceNameOf(descriptor)
    } catch {
      // 回退到 sourceNameOf
    }
  }
  return sourceNameOf(descriptor)
}

/**
 * 数据源分组 key。
 *
 * 规则：
 *   1. FileGDB 特例：同一个 .gdb 目录（内部可能多个图层）→ 一组。
 *      优先判定，不参与"父目录归组"。
 *   2. workspacePath（工作区文件）：取父目录 → 一组。
 *      不管里面是什么类型（geojson / csv / shp / tif 全混）。
 *   3. url / hostAsset：按服务根地址归到同一个默认图组，
 *      同一服务的多个子图层（FeatureServer 多选 / MapServer 子图层等）不再分散成多组。
 *   4. 其它（attachment / dataUri）：一源一组，fallback 到 fingerprintOf。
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

  // 规则 3：URL 服务按服务根地址归组，避免多图层服务被拆散。
  const rootUrl = serviceRootUrl(descriptor)
  if (rootUrl) return `service:${descriptor.sourceType}:${rootUrl}`

  // 规则 4：其它类型 → 一源一组。
  return fingerprintOf(descriptor)
}


type LayerGroup = {
  key: string
  label: string
  source: string
  detail?: string
  items: GeoLayerDescriptor[]
}

/** 从 descriptor.metadata.scaleRange 读取自定义可见比例尺范围（0 = 不限制）。 */
function scaleRangeOf(descriptor: GeoLayerDescriptor): LayerScaleRange {
  const raw = descriptor.metadata?.scaleRange as { minScale?: unknown; maxScale?: unknown } | undefined
  const clean = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
  return { minScale: clean(raw?.minScale), maxScale: clean(raw?.maxScale) }
}

function addedAtOf(descriptor: GeoLayerDescriptor): number {
  return typeof descriptor.metadata?.addedAt === 'number'
    ? (descriptor.metadata.addedAt as number)
    : Number.MAX_SAFE_INTEGER
}

/**
 * 按 groupKeyOf 把已排序的图层列表归组，保持传入顺序：
 *   - 数据源视图传入添加顺序（底层在前）
 *   - 图层管理（绘制顺序）视图传入绘制顺序（上层在前）
 * 两个视图共用同一套分组结构，与 GeoScene Online 的「服务组 → 子图层」一致。
 */
function buildLayerGroups(ordered: GeoLayerDescriptor[]): LayerGroup[] {
  const map = new Map<string, LayerGroup>()
  for (const descriptor of ordered) {
    const key = groupKeyOf(descriptor)
    if (!map.has(key)) {
      let label: string
      let source: string
      let detail: string | undefined
      if (key.startsWith('dir:')) {
        const dir = key.slice(4)
        label = displayNameOfDir(dir)
        source = dir || '(工作区根目录)'
      } else if (key.startsWith('service:')) {
        // 默认图组：用服务名作为组标题，悬停显示完整服务地址
        label = serviceGroupName(descriptor)
        source = label
        detail = describeRef(descriptor) || label
      } else {
        label = sourceNameOf(descriptor)
        source = describeRef(descriptor) || sourceNameOf(descriptor)
      }
      map.set(key, { key, label, source, detail, items: [] })
    }
    map.get(key)!.items.push(descriptor)
  }
  return [...map.values()]
}

/** FeatureServer 子图层标题：与原始图层名保持一致，仅完全同名时附加 id 区分。 */
function featureLayerTitleOf(name: string, id: number, layers: { id: number; name: string }[]): string {
  const duplicated = layers.filter(layer => layer.name === name).length > 1
  return duplicated ? `${name} (${id})` : name
}

/** 把 FeatureServer 根地址下的全部子图层展开为独立 descriptor。 */
function expandFeatureServerDescriptors(
  base: GeoLayerDescriptor,
  layers: { id: number; name: string }[],
): GeoLayerDescriptor[] {
  const metadata = { ...(base.metadata ?? {}) }
  delete metadata.arcgisLayers
  return layers.map(layer => ({
    ...base,
    id:
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `url-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: featureLayerTitleOf(layer.name, layer.id, layers),
    arcgis: { ...(base.arcgis ?? {}), layerId: layer.id },
    metadata,
  }))
}

/** Vector types the host can turn into a GeoJSON download. */
const EXPORTABLE = new Set(['geojson', 'csv', 'shapefile', 'filegdb'])
/** Types whose attribute table can be queried (local vectors + online FeatureServer). */
const ATTRIBUTABLE = new Set(['geojson', 'csv', 'shapefile', 'filegdb', 'featureserver'])

/** Types whose color is driven by a simple renderer. */
const STYLEABLE_COLOR = new Set(['geojson', 'csv', 'shapefile', 'filegdb', 'featureserver'])

/** URL 对话框：可选类型，auto 表示沿用探测结果。 */
const URL_TYPE_OPTIONS: Array<{ value: SourceType | 'auto'; label: string }> = [
  { value: 'auto', label: '自动识别' },
  { value: 'mapserver', label: 'GeoScene MapServer' },
  { value: 'featureserver', label: 'GeoScene FeatureServer' },
  { value: 'imageserver', label: 'GeoScene ImageServer' },
  { value: 'sceneserver', label: 'GeoScene SceneServer' },
  { value: 'vectortileserver', label: 'GeoScene VectorTileServer' },
  { value: 'tiles3d', label: '3D Tiles' },
  { value: 'wms', label: 'OGC WMS' },
  { value: 'wmts', label: 'OGC WMTS' },
  { value: 'xyz', label: '切片图层（XYZ / TMS）' },
  { value: 'geojson', label: 'GeoJSON' },
  { value: 'csv', label: 'CSV' },
]

interface UrlFormState {
  crs: string
  headers: string
  xyzScheme: 'xyz' | 'tms'
  minZoom: string
  maxZoom: string
  tileSize: string
  subDomains: string
  wmsLayers: string
  wmsStyles: string
  wmsVersion: '1.1.1' | '1.3.0'
  wmsFormat: string
  wmsTransparent: boolean
  wmtsLayer: string
  wmtsStyle: string
  wmtsMatrixSet: string
  wmtsFormat: string
  wmtsServiceMode: 'KVP' | 'RESTful'
  csvGeometryKind: 'coordinates' | 'wkt'
  csvLongitudeField: string
  csvLatitudeField: string
  csvWktField: string
  csvDelimiter: string
  csvEncoding: string
  csvHasHeader: boolean
  arcgisLayerId: string
  arcgisSublayers: string
  arcgisToken: string
  arcgisQuery: string
  bands: string
  nodata: string
  colorRamp: string
  tilesetUrl: string
  rasterRole: 'imagery' | 'elevation'
  terrainEnabled: boolean
  verticalUnit: 'meter' | 'foot'
}

const DEFAULT_URL_FORM: UrlFormState = {
  crs: '',
  headers: '',
  xyzScheme: 'xyz',
  minZoom: '',
  maxZoom: '',
  tileSize: '',
  subDomains: '',
  wmsLayers: '',
  wmsStyles: '',
  wmsVersion: '1.3.0',
  wmsFormat: 'image/png',
  wmsTransparent: true,
  wmtsLayer: '',
  wmtsStyle: '',
  wmtsMatrixSet: '',
  wmtsFormat: '',
  wmtsServiceMode: 'KVP',
  csvGeometryKind: 'coordinates',
  csvLongitudeField: '',
  csvLatitudeField: '',
  csvWktField: '',
  csvDelimiter: '',
  csvEncoding: '',
  csvHasHeader: true,
  arcgisLayerId: '',
  arcgisSublayers: '',
  arcgisToken: '',
  arcgisQuery: '',
  bands: '',
  nodata: '',
  colorRamp: '',
  tilesetUrl: '',
  rasterRole: 'imagery',
  terrainEnabled: false,
  verticalUnit: 'meter',
}

/** 可选数字输入：留空表示未设置，非法值必须明确提示。 */
function toNumber(value: string, label: string): number | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) throw new Error(`${label} 必须是有效数字`)
  return parsed
}

/** 把逗号/分号/空白分隔的输入拆成去重数组。 */
function splitList(value: string): string[] {
  return [...new Set(value.split(/[,;，；\s]+/).map(item => item.trim()).filter(Boolean))]
}

/** 解析 `Key: Value` 每行一条，或直接粘贴 JSON 对象。 */
function parseHeadersText(value: string): Record<string, string> | undefined {
  const text = value.trim()
  if (!text) return undefined
  if (text.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('请求头 JSON 格式不正确')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求头 JSON 必须是对象')
    const result: Record<string, string> = {}
    for (const [key, item] of Object.entries(parsed)) {
      if (!key.trim() || typeof item !== 'string') throw new Error('请求头 JSON 的键和值都必须是字符串')
      result[key.trim()] = item
    }
    return Object.keys(result).length > 0 ? result : undefined
  }
  const result: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const index = line.indexOf(':')
    if (index <= 0) throw new Error(`请求头行“${line}”格式不正确，应为 Key: Value`)
    const key = line.slice(0, index).trim()
    const item = line.slice(index + 1).trim()
    if (!key || !item) throw new Error(`请求头行“${line}”缺少名称或值`)
    result[key] = item
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function parseArcgisQuery(value: string): Record<string, string> | undefined {
  const text = value.trim()
  if (!text) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('ArcGIS 附加查询参数必须是有效 JSON 对象')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ArcGIS 附加查询参数必须是 JSON 对象')
  }
  const result: Record<string, string> = {}
  for (const [key, item] of Object.entries(parsed)) {
    if (!key.trim() || !['string', 'number', 'boolean'].includes(typeof item)) {
      throw new Error('ArcGIS 查询参数的值只能是字符串、数字或布尔值')
    }
    result[key.trim()] = String(item)
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** 点符号 3×3 锚点预设（与标注锚点语义一致：定位符号相对地理点的对齐位置）。 */
const CIM_ANCHOR_POINTS: readonly GeoLabelPlacement[] = [
  'above-left', 'above-center', 'above-right',
  'center-left', 'center-center', 'center-right',
  'below-left', 'below-center', 'below-right',
] as const
const CIM_ANCHOR_LABEL: Record<GeoLabelPlacement, string> = {
  'above-left': '左上', 'above-center': '正上', 'above-right': '右上',
  'center-left': '正左', 'center-center': '居中', 'center-right': '正右',
  'below-left': '左下', 'below-center': '正下', 'below-right': '右下',
}

/** 按图层几何类型选择符号库：点/线/面各自独立，互不串用。 */
const SYMBOL_GEOMETRY_LABEL: Record<SymbolGeometry, string> = {
  point: '点符号',
  line: '线符号',
  polygon: '面符号',
}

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

const formatCimNumber = (value: number): string =>
  Number.isFinite(value) ? (Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)) : '0'

/** 样式面板数值输入：滑杆与数字框联动，输入非法值时回退到当前生效值。 */
function CimNumberField(props: {
  value: number
  min: number
  max: number
  step: number
  unit?: string
  title?: string
  disabled?: boolean
  onChange: (value: number) => void
}): any {
  const [text, setText] = useState(formatCimNumber(props.value))
  useEffect(() => {
    setText(formatCimNumber(props.value))
  }, [props.value])
  return createElement(
    'span',
    { className: 'dsh-geo-cim-num' },
    createElement('input', {
      type: 'number',
      className: 'dsh-geo-cim-num-input',
      value: text,
      min: props.min,
      max: props.max,
      step: props.step,
      disabled: props.disabled,
      title: props.title,
      onChange: (event: { target: { value: string } }) => {
        const raw = event.target.value
        setText(raw)
        const parsed = Number.parseFloat(raw)
        if (!Number.isFinite(parsed)) return
        props.onChange(Math.min(props.max, Math.max(props.min, parsed)))
      },
      onBlur: () => setText(formatCimNumber(props.value)),
      onKeyDown: (event: { key: string; currentTarget: { blur: () => void } }) => {
        if (event.key === 'Enter') event.currentTarget.blur()
      },
    }),
    props.unit ? createElement('span', { className: 'dsh-geo-cim-unit' }, props.unit) : null,
  )
}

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
  // 非阻断提示（探测警告、被跳过项等）与错误分开，避免全部显示成红色错误。
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // 图层样式「生效中」：由渲染队列驱动，在地图框上显示动画直到图层重绘完成。
  const [styleApplying, setStyleApplying] = useState(false)
  const styleApplyingCountRef = useRef(0)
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
  const [urlType, setUrlType] = useState<SourceType | 'auto'>('auto')
  const [urlForm, setUrlForm] = useState<UrlFormState>(DEFAULT_URL_FORM)
  const updateUrlForm = useCallback((patch: Partial<UrlFormState>) => {
    setUrlForm(previous => ({ ...previous, ...patch }))
  }, [])
  const [layerPick, setLayerPick] = useState<{
    descriptor: GeoLayerDescriptor
    kind: 'wms' | 'wmts' | 'filegdb' | 'featureserver'
    layers: string[]
    /** FileGDB 图层名 -> 要素数（0 表示空图层，不默认勾选且禁止勾选）。 */
    layerCounts?: Record<string, number>
  } | null>(null)
  const [pickedLayers, setPickedLayers] = useState<string[]>([])
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set())
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const [exportingId, setExportingId] = useState<string | null>(null)
  const [exportDialogId, setExportDialogId] = useState<string | null>(null)
  const [exportDialogError, setExportDialogError] = useState<string | null>(null)
  const [exportDoneName, setExportDoneName] = useState<string | null>(null)
  const [stylingId, setStylingId] = useState<string | null>(null)
  const [propsLayerId, setPropsLayerId] = useState<string | null>(null)
  const [propsOpen, setPropsOpen] = useState(false)
  const [attrTableId, setAttrTableId] = useState<string | null>(null)
  // 对话入口打开属性表时可带过滤关键词；为空表示不过滤。
  const [attrKeyword, setAttrKeyword] = useState('')
  const [popupEditId, setPopupEditId] = useState<string | null>(null)
  const [jsonTab, setJsonTab] = useState<'edit' | 'help'>('edit')
  const [layerMenu, setLayerMenu] = useState<{ id: string; left: number; top: number } | null>(null)
  // 符号库画廊浮层：记录展开的图层、浮层位置与几何类型（portal 避免被滚动容器裁剪）。
  const [symbolMenu, setSymbolMenu] = useState<{
    id: string
    left: number
    top?: number
    bottom?: number
    maxHeight: number
    geometry: 'point' | 'line' | 'polygon'
    /** 从分类“修改样式 → 更换符号”打开时，仅替换该类别自己的符号覆盖。 */
    target?: GeoClassSymbolTarget
    targetLabel?: string
  } | null>(null)
  const symbolMenuRef = useRef<HTMLDivElement | null>(null)
  // 符号库：manifest、当前分组、网格/列表视图、缩略图 HTML 缓存。
  const [symbolManifest, setSymbolManifest] = useState<SymbolManifest | null>(null)
  const [symbolGroup, setSymbolGroup] = useState<string>('')
  const [symbolGridView, setSymbolGridView] = useState(true)
  const [symbolThumbs, setSymbolThumbs] = useState<Record<string, string>>({})
  // 画廊打开后定位到当前符号：记录当前高亮格子与已完成定位的分组，避免用户滚动时被拉回。
  const activeSymbolTileRef = useRef<HTMLButtonElement | null>(null)
  const symbolLocatedRef = useRef<string>('')
  // 已选 CIM 符号改色后的实时缩略图预览（key = src + 颜色覆盖）。
  const [cimPreview, setCimPreview] = useState<{ key: string; html: string } | null>(null)
  // 绘制顺序列表的拖拽与图层组：draggedId 为拖拽图层，draggedGroupId 为整组拖拽时的组 id，dropTarget 为当前落点。
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [draggedGroupId, setDraggedGroupId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<LayerDropTarget | null>(null)
  const [layerGroups, setLayerGroups] = useState<LayerGroupMeta[]>([])
  const layerGroupsRef = useRef<LayerGroupMeta[]>([])
  const [groupMenu, setGroupMenu] = useState<{ id: string; left: number; top: number } | null>(null)
  const [renamingGroup, setRenamingGroup] = useState<{ id: string; value: string } | null>(null)
  const layerMenuRef = useRef<HTMLDivElement | null>(null)
  const groupMenuRef = useRef<HTMLDivElement | null>(null)
  const [reloadTokens, setReloadTokens] = useState<Record<string, number>>({})
  const [layerStates, setLayerStates] = useState<
    Record<string, { state: 'loading' | 'loaded' | 'failed'; message?: string; geometry?: LayerGeometry }>
  >({})
  const hiddenRef = useRef<Set<string>>(new Set())
  const [sessionReady, setSessionReady] = useState(false)
  const [layersReady, setLayersReady] = useState(false)
  // Monotonic counter: guarantees the layer/basemap effects re-run after every
  // session recreation. A boolean can be batched (false->true in one commit)
  // and leave the new session without its layers.
  const [sessionVersion, setSessionVersion] = useState(0)
  const [basemapId, setBasemapId] = useState('vec')
  // 浏览器连通性：无网络时天地图底图在切换器中置灰不可选。
  const [online, setOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true))
  // 天地图健康状态：区分“网络不可达”与“tk 无效 / 限流 / 未配置”。probeNonce 用于失败后的定时重试。
  const [tiandituHealth, setTiandituHealth] = useState<TiandituHealth>('unknown')
  const [probeNonce, setProbeNonce] = useState(0)
  // 新布局：宽面板三栏常驻，窄面板左右抽屉；按钮与对应面板互斥显示。
  const [layersOpen, setLayersOpen] = useState(false)
  const [styleOpen, setStyleOpen] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(currentHostTheme)
  const [basemapMenu, setBasemapMenu] = useState<{ left: number; top: number } | null>(null)
  const basemapMenuRef = useRef<HTMLDivElement | null>(null)
  const [viewModeMenu, setViewModeMenu] = useState<{ left: number; top: number } | null>(null)
  const viewModeMenuRef = useRef<HTMLDivElement | null>(null)
  const [viewState, setViewState] = useState<ViewState | null>(null)
  const [styleSectionOpen, setStyleSectionOpen] = useState(true)
  const [cimBlocksOpen, setCimBlocksOpen] = useState<Record<'stroke' | 'marker' | 'fill', boolean>>({
    stroke: true,
    marker: true,
    fill: true,
  })
  // 标注要素：图层字段列表（供标注字段下拉）、分区展开状态、正在编辑样式的标注类。
  const [layerFields, setLayerFields] = useState<Record<string, { name: string; alias: string; type?: string }[]>>({})
  const [labelSectionOpen, setLabelSectionOpen] = useState(true)
  const [labelStyleTarget, setLabelStyleTarget] = useState<{ layerId: string; classId: string } | null>(null)
  // 线图层智能制图：面板参数缓存（按图层 id）与字段采样值缓存（改色带/宽度等参数即时重算，不重复查询）。
  const [lineSmartState, setLineSmartState] = useState<Record<string, LineSmartParams>>({})
  const [featureSmartState, setFeatureSmartState] = useState<Record<string, FeatureSmartParams>>({})
  const [lineSmartLoading, setLineSmartLoading] = useState<Record<string, boolean>>({})
  const [lineSmartOptsOpen, setLineSmartOptsOpen] = useState(true)
  const lineSmartSamplesRef = useRef(new Map<string, unknown[]>())
  const [manualBreakDrafts, setManualBreakDrafts] = useState<Record<string, string>>({})
  const [manualBreakErrors, setManualBreakErrors] = useState<Record<string, string>>({})
  const [symbolStyleParamsOpen, setSymbolStyleParamsOpen] = useState<Record<string, boolean>>({})
  const [activeSwatchEditor, setActiveSwatchEditor] = useState<string | null>(null)
  const styleParamsRefs = useRef<Map<string, HTMLDivElement | null>>(new Map())
  const lineSmartSeqRef = useRef<Record<string, number>>({})
  const [symbolSearch, setSymbolSearch] = useState('')
  const [customSymbols, setCustomSymbols] = useState<CustomSymbolRecord[]>(() => loadCustomSymbols())
  const [symbolUploadError, setSymbolUploadError] = useState('')
  const symbolFileInputRef = useRef<HTMLInputElement | null>(null)


  const containerRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const sessionRef = useRef<MapSession | null>(null)
  const viewCenterRef = useRef<[number, number] | undefined>(undefined)
  const viewZoomRef = useRef<number | undefined>(undefined)
  const arcgisRef = useRef<ArcgisModule | null>(null)
  const layersRef = useRef<
    Map<string, { layer: any; sig: string; renderSig: string; rendererSig: string; labelingSig: string; popupSig: string }>
  >(new Map())
  // 每个图层的渲染器更新串行队列：样式面板连续改色时保证「最后一次」生效，且只在原图层上换 renderer。
  const renderQueueRef = useRef<Map<string, Promise<void>>>(new Map())
  // 合并连续变更：大图层重绘很慢，排队期间只渲染最新一次，避免「改了符号却迟迟看不到」。
  const renderSeqRef = useRef(0)
  const renderPendingRef = useRef<
    Map<
      string,
      {
        seq: number
        renderer?: GeoRendererSpec
        labeling?: GeoLabelingSpec
        popup?: GeoPopupSpec
        touchRenderer?: boolean
        touchLabeling?: boolean
        touchPopup?: boolean
      }
    >
  >(new Map())
  const renderedLayerIdsRef = useRef<Set<string>>(new Set())
  const terrainRef = useRef<{ id: string; sig: string; layer: any } | null>(null)
  // 二维视图下地形不加载：只回执一次 skipped，避免轮询期间重复发送。
  const terrainSkipRef = useRef<string | null>(null)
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
  const onlineRef = useRef(online)

  const [viewMode, setViewMode] = useState<'auto' | '2d' | '3d'>(() => {
    if (typeof localStorage === 'undefined') return 'auto'
    const stored = localStorage.getItem('dsh-geo-map:view-mode')
    return stored === '2d' || stored === '3d' || stored === 'auto' ? stored : 'auto'
  })
  useEffect(() => {
    try {
      localStorage.setItem('dsh-geo-map:view-mode', viewMode)
    } catch {
      // 隐私模式下不可写，忽略。
    }
  }, [viewMode])
  const viewType = useMemo(() => pickViewType(descriptors, viewMode), [descriptors, viewMode])
  // 自动模式下，三维图层/地形会把整个面板提升为 SceneView；给用户一条说明。
  const viewNoticeRef = useRef<string | null>(null)
  useEffect(() => {
    if (viewMode !== 'auto') {
      viewNoticeRef.current = null
      return
    }
    const has3d = descriptors.some(
      descriptor =>
        descriptor.sourceType === 'sceneserver' ||
        descriptor.sourceType === 'tiles3d' ||
        descriptor.viewType === '3d' ||
        descriptor.terrainEnabled === true,
    )
    if (viewType === '3d' && has3d) {
      if (viewNoticeRef.current !== '3d') {
        viewNoticeRef.current = '3d'
        setNotice('检测到三维图层或地形，已自动切换到三维视图；可在底部操作条切回二维。')
      }
    } else if (viewNoticeRef.current === '3d') {
      viewNoticeRef.current = '2d'
      setNotice('三维图层或地形已移除，已自动切回二维视图。')
    }
  }, [descriptors, viewMode, viewType])

  // 两个天地图默认底图始终展示；无网络 / 不可达 / 配置禁用时置灰不可选（而非隐藏），
  // 便于用户理解地图为何空白，并引导去「底图配置」添加内网自定义底图。
  const tdAvail = useMemo(
    () => tiandituAvailability(config, online, tiandituHealth),
    [config, online, tiandituHealth],
  )
  const basemapItems = useMemo<BasemapItem[]>(() => {
    if (!config) return []
    return [
      { id: 'vec', label: '天地图矢量', disabled: tdAvail.disabled, disabledReason: tdAvail.reason },
      { id: 'img', label: '天地图影像', disabled: tdAvail.disabled, disabledReason: tdAvail.reason },
      ...config.basemaps.map(item => ({
        id: `custom:${item.id}`,
        label: item.name || item.type,
      })),
    ]
  }, [config, tdAvail])
  basemapItemsRef.current = basemapItems
  onlineRef.current = online

  // 监听浏览器连通性变化：断网/恢复时同步状态，驱动天地图底图置灰与回退。
  useEffect(() => {
    if (typeof window === 'undefined') return
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  // 探测天地图是否可用：代理由宿主访问 tianditu.gov.cn，并把失败原因分类返回，
  // 从而区分“无互联网/网络受限”与“tk 无效 / 限流”。断网时直接判定；网络恢复、换 tk、定时重试都会重探。
  useEffect(() => {
    if (!config) return
    if (config.tianditu.hasKey === false && !(config.tianditu.key ?? '').trim()) {
      setTiandituHealth('no-key')
      return
    }
    if (!config.tianditu.proxy) {
      // 直连/演示模式由浏览器直接请求天地图，跨域拿不到可信的错误分类，只按连通性推断。
      setTiandituHealth(online ? 'unknown' : 'offline')
      return
    }
    if (!online) {
      setTiandituHealth('offline')
      return
    }
    let cancelled = false
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 6000)
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    fetch(`${origin}/dsh-geo/tianditu/vec/0/0/0.png`, {
      signal: controller.signal,
      credentials: 'same-origin',
      cache: 'no-store',
    })
      .then(async res => {
        if (cancelled) return
        if (res.ok) {
          setTiandituHealth('ok')
          return
        }
        // 宿主代理用 JSON 返回分类错误码；拿不到 JSON 时退化为通用异常。
        let code = ''
        try {
          const body = (await res.json()) as { code?: string }
          code = body?.code ?? ''
        } catch {
          code = ''
        }
        if (cancelled) return
        if (res.status === 404) setTiandituHealth('no-key')
        else if (code === 'TIANDITU_KEY_INVALID') setTiandituHealth('invalid-key')
        else if (code === 'TIANDITU_RATE_LIMITED' || res.status === 429) setTiandituHealth('rate-limited')
        else if (code === 'TIANDITU_UNREACHABLE') setTiandituHealth('unreachable')
        else setTiandituHealth('error')
      })
      .catch(() => {
        // 请求本身失败（宿主都连不上）：归类为网络问题，而不是 tk 问题。
        if (!cancelled) setTiandituHealth('unreachable')
      })
      .finally(() => clearTimeout(timer))
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [config, online, probeNonce])

  // 失败状态每 60s 自动重试：临时限流 / 网络抖动不应把底图永久置灰。
  // tk 无效不重试（换 tk 会改变 config，自然触发重探）；成功后不再安排重试。
  useEffect(() => {
    if (!config || !online) return
    if (tiandituHealth !== 'unreachable' && tiandituHealth !== 'rate-limited' && tiandituHealth !== 'error') return
    const timer = setTimeout(() => setProbeNonce(n => n + 1), 60000)
    return () => clearTimeout(timer)
  }, [config, online, tiandituHealth, probeNonce])

  // 图层列表统一按绘制顺序（上层在前）平铺展示，不再提供数据源视图与数据源分组。
  useEffect(() => {
    hiddenRef.current = hiddenIds
  }, [hiddenIds])

  // descriptor.visible 是持久化的显隐来源：恢复/新增后同步到隐藏集合，
  // 避免刷新页面后所有图层又变回显示。
  useEffect(() => {
    setHiddenIds(previous => {
      const next = new Set(previous)
      let changed = false
      for (const descriptor of descriptors) {
        if (descriptor.visible === false && !next.has(descriptor.id)) {
          next.add(descriptor.id)
          changed = true
        } else if (descriptor.visible === true && next.has(descriptor.id)) {
          next.delete(descriptor.id)
          changed = true
        }
      }
      for (const id of [...next]) {
        if (!descriptors.some(descriptor => descriptor.id === id)) {
          next.delete(id)
          changed = true
        }
      }
      return changed ? next : previous
    })
  }, [descriptors])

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

  useEffect(() => {
    layerGroupsRef.current = layerGroups
  }, [layerGroups])

  // 图层组下拉菜单：点击外部、Esc、滚动或窗口缩放时关闭。
  useEffect(() => {
    if (!groupMenu) return
    const onDown = (event: MouseEvent) => {
      if (!groupMenuRef.current?.contains(event.target as Node)) setGroupMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setGroupMenu(null)
    }
    const onScrollOrResize = () => setGroupMenu(null)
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
  }, [groupMenu])

  // 符号下拉框：点击外部、Esc、滚动或窗口缩放时关闭。
  useEffect(() => {
    if (!symbolMenu) return
    const onDown = (event: MouseEvent) => {
      if (!symbolMenuRef.current?.contains(event.target as Node)) setSymbolMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSymbolMenu(null)
    }
    const onScrollOrResize = (event: Event) => {
      // 画廊内部滚动不应关闭浮层。
      if (event.target instanceof Node && symbolMenuRef.current?.contains(event.target)) return
      setSymbolMenu(null)
    }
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

  // 打开画廊时加载 manifest，并选定分组：严格限定当前图层的几何类型，
  // 优先当前符号所在分组，其次取该几何类型的第一个分组（与 GeoScene Online 一致）。
  useEffect(() => {
    if (!symbolMenu) return
    const geometry = symbolMenu.geometry
    let cancelled = false
    void loadSymbolManifest(assetsBase).then(manifest => {
      if (cancelled || !manifest) return
      setSymbolManifest(manifest)
      const item = descriptors.find(descriptor => descriptor.id === symbolMenu.id)
      const renderer = item?.renderer
      const targetSym = symbolMenu.target && isClassRenderer(renderer)
        ? classSymbolOf(renderer, symbolMenu.target)
        : undefined
      const currentCim = targetSym ? targetSym.cimRef : cimRefOfRenderer(renderer)
      const geometryGroups = groupsForGeometry(manifest, geometry)
      const currentEntry =
        currentCim && (currentCim.geometry === undefined || currentCim.geometry === geometry)
          ? manifest.symbols.find(
              entry =>
                entry.geometry === geometry && (entry.src === currentCim.src || entry.id === currentCim.id),
            )
          : undefined
      const group = geometryGroups.find(g => g.id === currentEntry?.group) ?? geometryGroups[0]
      setSymbolGroup(group?.id ?? '')
    })
    return () => {
      cancelled = true
    }
  }, [symbolMenu, assetsBase, descriptors])

  useEffect(() => {
    setSymbolSearch('')
    setSymbolUploadError('')
  }, [symbolMenu?.id])

  // 当前分组的符号异步渲染缩略图：只取当前几何类型 + 当前类别，整组并发后一次性写入缓存。
  // 缩略图保留各符号原始配色，用户按原色辨认；选符号后由 chooseSymbol 把图标色同步到图层。
  useEffect(() => {
    if (!symbolMenu || !symbolManifest || !symbolGroup) return
    const arcgis = arcgisRef.current
    if (!arcgis) return
    let cancelled = false
    const entries = filterSymbolsForGallery(symbolManifest, symbolMenu.geometry, symbolGroup, symbolSearch).slice(0, 150)
    if (entries.length === 0) return
    void Promise.all(
      entries.map(async entry => {
        const symbol = await loadCimSymbol(
          arcgis,
          assetsBase,
          { src: entry.src, id: entry.id, title: entry.title },
          entry.geometry,
        )
        if (!symbol) return null
        const html = await renderSymbolThumbHTML(arcgis, symbol, 36)
        return html ? ([entry.src, html] as const) : null
      }),
    ).then(pairs => {
      if (cancelled) return
      const loaded = pairs.filter((pair): pair is readonly [string, string] => pair !== null)
      if (loaded.length === 0) return
      setSymbolThumbs(current => {
        const merged = { ...current }
        for (const [src, html] of loaded) merged[src] = html
        return merged
      })
    })
    return () => {
      cancelled = true
    }
  }, [symbolMenu, symbolManifest, symbolGroup, symbolSearch, assetsBase])

  // 打开画廊后把当前高亮符号滚动到可视区中央（每个分组只定位一次，不干扰用户后续滚动）。
  useEffect(() => {
    if (!symbolMenu || !symbolGroup) return
    const key = `${symbolMenu.id}|${symbolGroup}`
    if (symbolLocatedRef.current === key) return
    const tile = activeSymbolTileRef.current
    const scroller = tile?.closest('.dsh-geo-sg-body')
    if (!tile || !scroller) return
    symbolLocatedRef.current = key
    const tileRect = tile.getBoundingClientRect()
    const scrollerRect = scroller.getBoundingClientRect()
    scroller.scrollTop += tileRect.top - scrollerRect.top - (scrollerRect.height - tileRect.height) / 2
  }, [symbolMenu, symbolGroup, symbolThumbs])

  // 换图层或关闭画廊时重置定位标记，保证再次打开仍能定位。
  useEffect(() => {
    if (!symbolMenu) symbolLocatedRef.current = ''
  }, [symbolMenu])

  // 样式面板显示已选 CIM 符号的颜色属性，需要清单中的颜色角色/默认色，因此预先加载。
  useEffect(() => {
    let cancelled = false
    void loadSymbolManifest(assetsBase).then(manifest => {
      if (!cancelled && manifest) setSymbolManifest(manifest)
    })
    return () => {
      cancelled = true
    }
  }, [assetsBase])

  const styleDescriptorForPreview = descriptors.find(descriptor => descriptor.id === stylingId)
  const styleRendererForPreview = styleDescriptorForPreview?.renderer
  const styleCimRefForPreview = cimRefOfRenderer(styleRendererForPreview)
  const styleCimColorsForPreview =
    styleRendererForPreview && 'symbol' in styleRendererForPreview ? styleRendererForPreview.symbol?.cimColors : undefined
  const styleCimPreviewKey = styleCimRefForPreview
    ? `${styleCimRefForPreview.src}|${JSON.stringify(styleCimColorsForPreview ?? {})}`
    : ''

  // 样式面板打开时始终渲染当前 CIM 符号缩略图（无改色覆盖时也要显示当前符号预览），修改颜色后实时刷新。
  useEffect(() => {
    const arcgis = arcgisRef.current
    if (!styleOpen || !styleCimRefForPreview) {
      setCimPreview(null)
      return
    }
    if (!arcgis) return
    let cancelled = false
    const ref = styleCimRefForPreview
    const overrides = styleCimColorsForPreview
    const key = styleCimPreviewKey
    void (async () => {
      const symbol = await loadCimSymbol(arcgis, assetsBase, ref, ref.geometry, overrides)
      if (!symbol) return
      const html = await renderSymbolThumbHTML(arcgis, symbol, 36)
      if (!cancelled && html) setCimPreview({ key, html })
    })()
    return () => {
      cancelled = true
    }
  }, [styleOpen, styleCimPreviewKey, assetsBase])

  // 主题按钮移除后，面板主题直接跟随宿主 data-theme。
  useEffect(() => {
    if (typeof document === 'undefined') return
    const h = document.documentElement
    const obs = new MutationObserver(() => setTheme(currentHostTheme()))
    obs.observe(h, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])

  // 底图切换下拉：点击外部、Esc、滚动或窗口缩放时关闭。
  useEffect(() => {
    if (!basemapMenu) return
    const onDown = (event: MouseEvent) => {
      if (!basemapMenuRef.current?.contains(event.target as Node)) setBasemapMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setBasemapMenu(null)
    }
    const onScrollOrResize = () => setBasemapMenu(null)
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
  }, [basemapMenu])

  // 二三维切换下拉：点击外部、Esc、滚动或窗口缩放时关闭。
  useEffect(() => {
    if (!viewModeMenu) return
    const onDown = (event: MouseEvent) => {
      if (!viewModeMenuRef.current?.contains(event.target as Node)) setViewModeMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setViewModeMenu(null)
    }
    const onScrollOrResize = () => setViewModeMenu(null)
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
  }, [viewModeMenu])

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

  /**
   * 执行对话工具下发的面板命令（geo_smart_style / geo_attribute_table）。
   * 智能制图与面板按钮调用同一个 computeSmartSpec 内核（同一抽样上限、分级算法与构建器），
   * 产出的 renderer 直接写入 descriptors，与 UI 样式编辑一样持久化并供 geo_layers 读取。
   */
  const runClientCommand = useCallback(
    async (command: ClientCommand): Promise<{ ok: boolean; data?: unknown; error?: GeoError }> => {
      if (command.kind === 'smart-style') {
        const descriptor = descriptorsRef.current.find(item => item.id === command.layerId)
        if (!descriptor) {
          return { ok: false, error: { code: 'INVALID_REF', message: `图层不存在: ${command.layerId}` } }
        }
        const entry = layersRef.current.get(command.layerId)
        if (!entry) {
          return { ok: false, error: { code: 'INVALID_REF', message: '图层尚未加载完成，无法读取字段分布' } }
        }
        try {
          const result = await computeSmartSpecForLayer(
            entry.layer,
            {
              field: command.field,
              template: command.template,
              method: command.method,
              classes: command.classes,
              rampId: command.rampId,
              paletteId: command.paletteId,
              theme: command.theme,
              reverseRamp: command.reverseRamp,
              stdDevMultiplier: command.stdDevMultiplier,
              manualBreaks: command.manualBreaks,
              roundClasses: command.roundClasses,
              themeAnchor: command.themeAnchor,
              themeBandWidth: command.themeBandWidth,
              normalizationField: command.normalizationField,
              uniqueLimit: command.uniqueLimit,
              valueExpression: command.valueExpression,
              valueExpressionTitle: command.valueExpressionTitle,
              secondaryField: command.secondaryField,
              sizeRange: command.sizeRange,
              sizeMinValue: command.sizeMinValue,
              sizeMaxValue: command.sizeMaxValue,
              dotValue: command.dotValue,
              dotSize: command.dotSize,
              color: command.color,
            },
            descriptor.renderer,
            { arcade: arcgisRef.current?.arcade ?? undefined },
          )
          const resolvedTpl = result.resolvedTemplate ?? command.template ?? 'color'
          const effNorm = effectiveNormalizationField(resolvedTpl, command.normalizationField)
          // 写入面板样本缓存：key 含主字段与划分依据字段，工具改样式后用户在面板继续调参可复用同一抽样。
          if ((command.field || command.valueExpression) && result.rawValues) {
            lineSmartSamplesRef.current.set(
              smartSampleCacheKey(command.layerId, command.field ?? '', command.valueExpression ? undefined : effNorm, command.valueExpression),
              result.rawValues,
            )
          }
          const classifyMethod = command.method && !['auto', 'unique', 'class-breaks'].includes(command.method)
            ? command.method as LineSmartMethod
            : undefined
          const paramPatch = definedOnly({
            field: command.field,
            template: resolvedTpl,
            method: classifyMethod,
            classes: command.classes,
            rampId: command.rampId,
            paletteId: command.paletteId,
            theme: command.theme,
            reverseRamp: command.reverseRamp,
            stdDevMultiplier: command.stdDevMultiplier,
            manualBreaks: command.manualBreaks,
            roundClasses: command.roundClasses,
            themeAnchor: command.themeAnchor,
            themeBandWidth: command.themeBandWidth,
            normalizationField: effNorm,
            uniqueLimit: command.uniqueLimit,
            valueExpression: command.valueExpression,
            valueExpressionTitle: command.valueExpressionTitle,
            secondaryField: command.secondaryField,
            sizeRange: command.sizeRange,
            sizeMinValue: command.sizeMinValue,
            sizeMaxValue: command.sizeMaxValue,
            dotValue: command.dotValue,
            dotSize: command.dotSize,
            color: command.color,
          }) as Record<string, unknown>
          const geomType = String(entry.layer?.geometryType ?? '')
          if (geomType === 'polyline' || geomType === 'line') {
            if (resolvedTpl !== 'heatmap') {
              setLineSmartState(previous => ({
                ...previous,
                [command.layerId]: { ...inferLineSmartParams(result.renderer), ...paramPatch } as LineSmartParams,
              }))
            }
          } else if (geomType === 'polygon' || geomType === 'multipolygon' || geomType === 'point' || geomType === 'multipoint') {
            const geoKind: FeatureSmartGeometry = geomType === 'polygon' || geomType === 'multipolygon' ? 'polygon' : 'point'
            if (resolvedTpl !== 'heatmap') {
              setFeatureSmartState(previous => ({
                ...previous,
                [command.layerId]: { ...inferFeatureSmartParams(geoKind, result.renderer), ...paramPatch } as FeatureSmartParams,
              }))
            }
          }
          const renderer = result.renderer
          setDescriptors(previous =>
            previous.map(item =>
              item.id === command.layerId ? { ...item, renderer } : item,
            ),
          )
          return {
            ok: true,
            data: {
              id: command.layerId,
              ...(command.field ? { field: command.field } : {}),
              renderer,
              stats: result.stats,
            },
          }
        } catch (cause) {
          return {
            ok: false,
            error: { code: 'COMMAND_FAILED', message: cause instanceof Error ? cause.message : String(cause) },
          }
        }
      }
      if (command.kind === 'attribute-table') {
        if (command.open === false) {
          sessionRef.current?.clearHighlight()
          setAttrKeyword('')
          setAttrTableId(null)
          return { ok: true, data: { id: command.layerId, open: false } }
        }
        const descriptor = descriptorsRef.current.find(item => item.id === command.layerId)
        if (!descriptor) {
          return { ok: false, error: { code: 'INVALID_REF', message: `图层不存在: ${command.layerId}` } }
        }
        if (!ATTRIBUTABLE.has(descriptor.sourceType)) {
          return {
            ok: false,
            error: { code: 'UNSUPPORTED_FORMAT', message: `${descriptor.sourceType} 暂不支持属性表` },
          }
        }
        const keyword = typeof command.keyword === 'string' ? command.keyword : ''
        setAttrKeyword(keyword)
        setAttrTableId(command.layerId)
        return {
          ok: true,
          data: {
            id: command.layerId,
            open: true,
            keyword,
            title: descriptor.title ?? command.layerId,
          },
        }
      }
      return { ok: false, error: { code: 'INVALID_REF', message: '未知的面板命令' } }
    },
    [],
  )

  useEffect(() => {
    configRef.current = config
    if (config && !basemapInitRef.current) {
      basemapInitRef.current = true
      // 天地图不可用时（配置禁用 / 未配置 tk / 无网络 / 已探测不可达），初始优先落到自定义底图。
      const tdDisabled = tiandituAvailability(config, online, tiandituHealth).disabled
      const defaultTd = config.tianditu.defaultLayer === 'img' ? 'img' : 'vec'
      const firstCustom = config.basemaps[0] ? `custom:${config.basemaps[0].id}` : null
      const fallback = tdDisabled ? firstCustom ?? defaultTd : defaultTd
      let stored: string | null = null
      try {
        stored = localStorage.getItem('dsh-geo-map:basemap')
      } catch {
        stored = null
      }
      const storedValid =
        stored === 'vec' || stored === 'img'
          ? !tdDisabled
          : stored?.startsWith('custom:') === true &&
            config.basemaps.some(item => `custom:${item.id}` === stored)
      const id = storedValid ? stored! : fallback
      basemapIdRef.current = id
      setBasemapId(id)
    }
  }, [config, online, tiandituHealth])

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
    const rememberViewPosition = () => {
      const view = sessionRef.current?.view
      const longitude = view?.center?.longitude
      const latitude = view?.center?.latitude
      if (Number.isFinite(longitude) && Number.isFinite(latitude)) {
        viewCenterRef.current = [longitude, latitude]
      }
      if (Number.isFinite(view?.zoom)) viewZoomRef.current = view.zoom
    }

    rememberViewPosition()
    setSessionReady(false)
    setViewState(null)
    layersRef.current.clear()
    terrainRef.current = null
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
          center: viewCenterRef.current,
          zoom: viewZoomRef.current,
          initialBasemap,
          onViewStateChange: value => setViewState(value),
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
      rememberViewPosition()
      sessionRef.current?.destroy()
      sessionRef.current = null
      layersRef.current.clear()
      setSessionReady(false)
    }
  }, [ready, tiandituBase, viewType])

  // Basemap menu follows config / 连通性变化 without recreating the view.
  // 当天地图变为不可用且正被选中时，自动回退到第一个可用自定义底图；无可用底图则清空底图。
  useEffect(() => {
    if (!config) return
    const items = basemapItems
    const currentValid = items.some(item => item.id === basemapIdRef.current) ? basemapIdRef.current : ''
    const activeItem = currentValid ? items.find(item => item.id === currentValid) : undefined
    let valid = currentValid
    if (activeItem?.disabled) {
      const firstEnabled = items.find(item => !item.disabled)
      if (firstEnabled) valid = firstEnabled.id
    }
    if (valid === '') valid = items.find(item => !item.disabled)?.id ?? items[0]?.id ?? ''
    if (valid !== basemapIdRef.current) {
      basemapIdRef.current = valid
      setBasemapId(valid)
      try {
        localStorage.setItem('dsh-geo-map:basemap', valid)
      } catch {
        // 忽略隐私模式写入失败。
      }
      const switchedTo = items.find(item => item.id === valid)
      if (activeItem?.disabled && switchedTo && !switchedTo.disabled) {
        setNotice(`天地图底图不可用，已自动切换到「${switchedTo.label}」。`)
      }
    }
    const session = sessionRef.current
    if (session && sessionVersion > 0) {
      const activeNow = items.find(item => item.id === valid)
      if (activeNow?.disabled) {
        // 选中的是不可用底图（离线 / 无 tk / tk 失效且无自定义底图）：清空底图，避免空白瓦片持续报错。
        session.setBasemap(null, null)
        setNotice(`天地图底图不可用且暂无自定义底图，地图暂时空白。${activeNow.disabledReason ?? ''}`)
      } else {
        applyBasemap(session, valid)
      }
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
          renderedLayerIdsRef.current.delete(id)
          renderQueueRef.current.delete(id)
          renderPendingRef.current.delete(id)
          setLayerFields(previous => {
            if (!(id in previous)) return previous
            const next = { ...previous }
            delete next[id]
            return next
          })
        }
      }

      let pendingZoom: { bbox?: GeoLayerDescriptor['bbox']; layer: any } | null = null
      for (const descriptor of descriptors) {
        if (cancelled) return
        const sig = JSON.stringify({
          sourceType: descriptor.sourceType,
          ref: descriptor.ref,
          crs: descriptor.crs,
          rasterRole: descriptor.rasterRole,
          verticalUnit: descriptor.verticalUnit,
          csv: descriptor.csv,
          geojson: descriptor.geojson,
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
        // 样式（颜色 / 符号 / 分类）与标注（标注类 / 标注样式）单独作为渲染签名：
        // 变化时只原地替换 renderer / labelingInfo，不销毁重建图层，避免闪烁。
        const rendererSig = JSON.stringify(descriptor.renderer ?? null)
        const labelingSig = JSON.stringify(descriptor.labeling ?? null)
        const popupSig = JSON.stringify(descriptor.popup ?? null)
        const renderSig = JSON.stringify({
          renderer: descriptor.renderer ?? null,
          labeling: descriptor.labeling ?? null,
          popup: descriptor.popup ?? null,
        })
        const existing = layersRef.current.get(descriptor.id)
          if (existing && existing.sig === sig) {
            if (existing.renderSig !== renderSig) {
              const touchRenderer = existing.rendererSig !== rendererSig
              const touchLabeling = existing.labelingSig !== labelingSig
              const touchPopup = existing.popupSig !== popupSig
              existing.renderSig = renderSig
              existing.rendererSig = rendererSig
              existing.labelingSig = labelingSig
              existing.popupSig = popupSig
              const seq = ++renderSeqRef.current
              // 只登记最新一次变更；排队/执行期间的新变更会覆盖它，最终只重绘一次。
              // 同时记录各项是否变化：只改标注时不重写 renderer/popup，避免整层重绘。
              const prevPending = renderPendingRef.current.get(descriptor.id)
              renderPendingRef.current.set(descriptor.id, {
                seq,
                renderer: descriptor.renderer,
                labeling: descriptor.labeling,
                popup: descriptor.popup,
                touchRenderer: Boolean(prevPending?.touchRenderer || touchRenderer),
                touchLabeling: Boolean(prevPending?.touchLabeling || touchLabeling),
                touchPopup: Boolean(prevPending?.touchPopup || touchPopup),
              })
              if (!renderQueueRef.current.has(descriptor.id)) {
                const targetLayer = existing.layer
                // 样式开始生效：显示地图框动画（连续变更复用同一队列，不重复计数）。
                styleApplyingCountRef.current += 1
                setStyleApplying(true)
                const tracked = Promise.resolve().then(async () => {
                  try {
                    while (true) {
                      const pending = renderPendingRef.current.get(descriptor.id)
                      // 排队期间图层可能已被重建/移除，只更新仍然存活的那个实例。
                      // 关键：发现无 pending 后到 renderQueueRef 删除标记之间不得有任何 await，
                      // 确保不存在「消费者已退出但 queue 标记仍在」的窗口而丢更新。
                      if (!pending || layersRef.current.get(descriptor.id)?.layer !== targetLayer) {
                        renderPendingRef.current.delete(descriptor.id)
                        break
                      }
                      renderPendingRef.current.delete(descriptor.id)
                      try {
                        const touchR = pending.touchRenderer !== false
                        if (touchR) await applyRenderer(arcgis, targetLayer, pending.renderer, assetsBase)
                        if (pending.touchLabeling !== false) {
                          applyLabeling(arcgis, targetLayer, pending.labeling, { scene: viewType === '3d' })
                          session.syncPolygonLabelOverlay(targetLayer)
                        }
                        if (pending.touchPopup) {
                          applyPopup({ ...descriptor, popup: pending.popup }, targetLayer, targetLayer.fields)
                        }
                        // 只有 renderer 变化才需等整层重绘稳定；纯标注更新跳过 450ms~30s 重绘轮询，
                        // 连续拖动字号/透明度滑块时立即消费最新一次变更，不积压旧任务。
                        if (touchR) await waitForLayerDraw(session.view, targetLayer)
                      } catch {
                        // 单次渲染失败不应中断后续样式变更，继续消费队列中的最新变更。
                      }
                    }
                  } catch {
                    // 兜底异常保护，保证 finally 一定清理队列标记。
                  } finally {
                    // 仅做同步清理（无 await）：与上方 break 的 pending 检查处于同一同步临界区。
                    styleApplyingCountRef.current = Math.max(0, styleApplyingCountRef.current - 1)
                    if (styleApplyingCountRef.current === 0) setStyleApplying(false)
                    renderQueueRef.current.delete(descriptor.id)
                  }
                })
                renderQueueRef.current.set(descriptor.id, tracked)
              }
            }
            continue
          }
        const hasRendered = renderedLayerIdsRef.current.has(descriptor.id)
        const attempt =
          typeof descriptor.metadata?.pendingAttempt === 'number'
            ? descriptor.metadata.pendingAttempt
            : undefined
        if (existing) {
          session.removeLayer(existing.layer)
          existing.layer.destroy?.()
          layersRef.current.delete(descriptor.id)
        }
        setLayerStates(previous => ({ ...previous, [descriptor.id]: { state: 'loading' } }))
        try {
          const layer = await buildArcGisLayer(descriptor, { arcgis, bridge, viewType, assetsBase, onRasterError: (message) => setError(message) })
          if (cancelled) {
            layer?.destroy?.()
            return
          }
          // 服务型图层（FeatureServer 等）未指定 renderer 时构造即返回，元数据尚未就绪；
          // 先等元数据加载完成再读取 geometryType / fields，避免几何类型与字段列表永久缺失。
          await layer.load?.().catch(() => undefined)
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
          // 标注字段列表：点 / 线 / 面同样从图层 fields 读取。
          if (geometry && geometry !== 'raster') {
            const fields = labelFieldsOf(layer)
            setLayerFields(previous => ({ ...previous, [descriptor.id]: fields }))
          }
          session.addLayer(layer)
          layer.visible = !hiddenRef.current.has(descriptor.id)
          layersRef.current.set(descriptor.id, { layer, sig, renderSig, rendererSig, labelingSig, popupSig })
          renderedLayerIdsRef.current.add(descriptor.id)
          // 重建后图层会被追加到末尾，按 descriptor 顺序重新排列绘制顺序。
          session.reorderLayers(
            descriptors
              .map(item => layersRef.current.get(item.id)?.layer)
              .filter((value): value is any => Boolean(value)),
          )
          // 批量新增/恢复时只缩放到最后一个新图层，避免连续跳转拖慢加载。
          // 智能体/对话入队的图层不自动缩放，避免打断用户当前视野。
          if (!existing && !hasRendered && descriptor.metadata?.pendingAttempt === undefined) {
            pendingZoom = { bbox: descriptor.bbox, layer }
          }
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
              role: 'layer',
              attempt,
              state: report.state,
              featureCount: report.featureCount,
              extent: report.extent,
              wkid: report.wkid,
              error: report.error,
              note: report.note,
            })
            if (report.state === 'failed') {
              const viewIncompatible =
                viewType === '2d' && (descriptor.sourceType === 'sceneserver' || descriptor.sourceType === 'tiles3d')
              const message = `${descriptor.title ?? sourceNameOf(descriptor)}: ${report.error?.message ?? '图层加载失败'}`
              if (viewIncompatible) setNotice(`${message}；图层已保留，切回自动或三维模式后可重新加载。`)
              else setError(message)
              if (!viewIncompatible && freshIdsRef.current.delete(descriptor.id)) removeDescriptorIds([descriptor.id])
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
          const viewIncompatible =
            viewType === '2d' && (descriptor.sourceType === 'sceneserver' || descriptor.sourceType === 'tiles3d')
          const message = `${descriptor.title ?? descriptor.id}: ${errorText(cause)}`
          if (viewIncompatible) setNotice(`${message}；图层已保留，切回自动或三维模式后可重新加载。`)
          else setError(message)
          reportRender({ id: descriptor.id, role: 'layer', attempt, state: 'failed', error: toGeoError(cause) })
          if (!viewIncompatible && freshIdsRef.current.delete(descriptor.id)) removeDescriptorIds([descriptor.id])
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

  // 显隐直接作用到已加载图层：恢复历史图层或从 descriptor.visible 同步后也能生效。
  useEffect(() => {
    for (const [id, entry] of layersRef.current) {
      entry.layer.visible = !hiddenIds.has(id)
    }
  }, [hiddenIds])

  // 透明度直接作用到已加载图层，避免拖动滑块时反复重建图层。
  useEffect(() => {
    if (sessionVersion === 0) return
    for (const descriptor of descriptors) {
      const entry = layersRef.current.get(descriptor.id)
      if (!entry) continue
      // GaussianSplatLayer 的 opacity 是只读属性（SDK 内部会记录 Accessor 错误），跳过赋值。
      if (entry.layer.type === 'gaussian-splat') continue
      const target = descriptor.opacity ?? 1
      if (entry.layer.opacity === target) continue
      try {
        entry.layer.opacity = target
      } catch {
        /* 只读 opacity：保持图层默认透明度 */
      }
    }
  }, [descriptors, sessionVersion])

  // 自定义缩放比例范围（minScale / maxScale）同步到已加载图层；留空写入 0 表示不限制。
  useEffect(() => {
    if (sessionVersion === 0) return
    for (const descriptor of descriptors) {
      const entry = layersRef.current.get(descriptor.id)
      if (!entry || !entry.layer || typeof entry.layer !== 'object') continue
      const { minScale, maxScale } = scaleRangeOf(descriptor)
      try {
        if (typeof entry.layer.minScale === 'number' && entry.layer.minScale !== minScale) {
          entry.layer.minScale = minScale
        }
        if (typeof entry.layer.maxScale === 'number' && entry.layer.maxScale !== maxScale) {
          entry.layer.maxScale = maxScale
        }
      } catch {
        /* 部分图层类型不支持比例尺可见范围，忽略 */
      }
    }
  }, [descriptors, sessionVersion, layerStates])

  // 地形独立于业务图层：加入 map.ground.layers，不参与普通图层顺序。
  useEffect(() => {
    if (sessionVersion === 0) return
    const session = sessionRef.current
    const arcgis = arcgisRef.current
    if (!session || !arcgis) return
    let cancelled = false

    void (async () => {
      const candidate = descriptors.find(
        item =>
          item.terrainEnabled &&
          item.rasterRole === 'elevation' &&
          (item.sourceType === 'geotiff' || item.sourceType === 'imageserver'),
      )
      // 图层被隐藏时，地形也必须一起移除，否则只剩地面起伏没有影像。
      const hiddenCandidate = candidate ? hiddenIds.has(candidate.id) : false
      const active = viewType === '3d' && candidate && !hiddenCandidate ? candidate : undefined
      if (active) terrainSkipRef.current = null
      const attempt =
        active && typeof active.metadata?.pendingAttempt === 'number'
          ? active.metadata.pendingAttempt
          : undefined
      const sig = active
        ? JSON.stringify({
            id: active.id,
            ref: active.ref,
            jobId: active.metadata?.hostJobId ?? active.metadata?.jobId,
            verticalUnit: active.verticalUnit ?? 'meter',
            reload: reloadTokens[active.id] ?? 0,
          })
        : ''
      const current = terrainRef.current
      if (current && active && current.id === active.id && current.sig === sig) return
      if (current) {
        session.map.ground?.layers?.remove(current.layer)
        current.layer.destroy?.()
        terrainRef.current = null
      }
      if (!active) {
        // 地形数据存在但当前是二维或图层被隐藏：给工具一条明确的 skipped 回执，避免它等满超时。
        if (candidate) {
          const mark = `${candidate.id}:${hiddenCandidate ? 'hidden' : viewType}`
          if (terrainSkipRef.current !== mark) {
            terrainSkipRef.current = mark
            reportRender({
              id: candidate.id,
              role: 'terrain',
              attempt:
                typeof candidate.metadata?.pendingAttempt === 'number'
                  ? candidate.metadata.pendingAttempt
                  : undefined,
              state: 'skipped',
              note: hiddenCandidate ? '图层已隐藏，未加载三维地形' : '当前为二维视图，未加载三维地形',
            })
          }
        }
        return
      }

      try {
        const layer = await buildTerrainLayer(active, { arcgis, bridge })
        await layer.when()
        if (cancelled) {
          layer.destroy?.()
          return
        }
        session.map.ground.layers.add(layer)
        terrainRef.current = { id: active.id, sig, layer }
        reportRender({ id: active.id, role: 'terrain', attempt, state: 'loaded', note: '三维地形高程加载成功' })
      } catch (cause) {
        if (!cancelled) {
          setError(`${active.title ?? active.id} 地形加载失败：${errorText(cause)}`)
          reportRender({ id: active.id, role: 'terrain', attempt, state: 'failed', error: toGeoError(cause) })
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [bridge, descriptors, hiddenIds, reloadTokens, reportRender, sessionVersion, viewType])

  // 绘制顺序跟随图层列表：列表靠后的图层绘制在上层。
  useEffect(() => {
    if (sessionVersion === 0) return
    const ordered = descriptors
      .map(descriptor => layersRef.current.get(descriptor.id)?.layer)
      .filter((layer): layer is any => Boolean(layer))
    sessionRef.current?.reorderLayers(ordered)
  }, [descriptors, sessionVersion])

  // Chat/tool integration: the host queues descriptors produced by the geo_render tool.
  // 面板是唯一消费者：处理完必须 ack，刷新页面时才不会重放历史任务。
  useEffect(() => {
    if (!ready) return
    let inFlight = false
    const timer = setInterval(() => {
      if (inFlight) return
      inFlight = true
      void (async () => {
        try {
          const sessionId = currentSessionId()
          // 无法确定会话归属时不拉取，避免把别的会话的图层消费到当前地图。
          if (!sessionId) return
          // 面板不可见（页签在后台 / 侧栏折叠）时不要抢先消费：
          // 让队列保持非空，自动开页签的 watcher 才能发现新任务并切到前台。
          const container = containerRef.current
          const visible =
            typeof document === 'undefined' ||
            (document.visibilityState !== 'hidden' && (container ? container.getClientRects().length > 0 : true))
          if (!visible) return
          const response = await bridge.pending(lastPendingRef.current, sessionId)
          if (response.items.length === 0) return
          const lastSeq = response.items[response.items.length - 1]!.seq
          const known = new Set(descriptorsRef.current.map(fingerprintOf))
          const accepted: GeoLayerDescriptor[] = []
          for (const item of response.items) {
            const targetId = item.descriptor?.id ?? item.id
            // 对话工具命令：由面板执行（智能制图 / 打开属性表），结果回执给等待中的工具。
            if (item.action === 'command') {
              const outcome = item.command
                ? await runClientCommand(item.command)
                : { ok: false, error: { code: 'INVALID_REF' as const, message: '命令内容为空' } }
              await bridge.commandResult({ seq: item.seq, ...outcome }).catch(() => undefined)
              continue
            }
            // geo_remove：移除本地图层，并回执 loaded/skipped。
            if (item.action === 'remove') {
              if (!targetId) continue
              const exists = descriptorsRef.current.some(descriptor => descriptor.id === targetId)
              if (exists) removeDescriptorIds([targetId])
              reportRender({
                id: targetId,
                role: 'layer',
                attempt: item.seq,
                state: exists ? 'loaded' : 'skipped',
                note: exists ? '图层已移除' : '图层不存在',
              })
              continue
            }
            // geo_update：按 id 合并 patch；元数据也浅合并，保留已有来源信息。
            if (item.action === 'update') {
              if (!targetId || !item.patch) continue
              const exists = descriptorsRef.current.some(descriptor => descriptor.id === targetId)
              if (exists) {
                const patch: Partial<GeoLayerDescriptor> = { ...item.patch }
                const inPlaceKeys = new Set(['renderer', 'labeling', 'popup', 'popupEnabled', 'opacity', 'visible', 'title', 'legendTitle', 'legendVisible', 'showInLegend', 'metadata'])
                const needRebuild = Object.keys(patch).some(key => !inPlaceKeys.has(key))
                if (needRebuild) {
                  setReloadTokens(previous => ({ ...previous, [targetId]: (previous[targetId] ?? 0) + 1 }))
                }
                if (patch.visible !== undefined) {
                  setHiddenIds(previous => {
                    const next = new Set(previous)
                    if (patch.visible === false) next.add(targetId)
                    else next.delete(targetId)
                    return next
                  })
                }
                setDescriptors(previous =>
                  previous.map(descriptor =>
                    descriptor.id === targetId
                      ? {
                          ...descriptor,
                          ...patch,
                          metadata: {
                            ...(descriptor.metadata ?? {}),
                            ...(patch.metadata ?? {}),
                            ...(needRebuild ? { pendingAttempt: item.seq } : {}),
                          },
                        }
                      : descriptor,
                  ),
                )
                if (!needRebuild) {
                  reportRender({
                    id: targetId,
                    role: 'layer',
                    attempt: item.seq,
                    state: 'loaded',
                    note: '样式参数已原地生效（未重建图层）',
                  })
                }
              }
              if (!exists) {
                reportRender({
                  id: targetId,
                  role: 'layer',
                  attempt: item.seq,
                  state: 'skipped',
                  note: '图层不存在',
                })
              }
              continue
            }
            if (!item.descriptor) continue
            const descriptor = withSource(item.descriptor)
            const fingerprint = fingerprintOf(descriptor)
            if (known.has(fingerprint)) {
              reportRender({
                id: item.descriptor.id,
                role: 'layer',
                attempt: item.seq,
                state: 'skipped',
                note: '相同数据源已在图层列表中，未重复添加',
              })
              // 重复的地形数据也要回执，否则重试会等满 12 秒。
              const wantsTerrain =
                item.descriptor.terrainEnabled === true &&
                (item.descriptor.sourceType === 'geotiff' || item.descriptor.sourceType === 'imageserver') &&
                (item.descriptor.rasterRole === undefined || item.descriptor.rasterRole === 'elevation')
              if (wantsTerrain) {
                if (viewType !== '3d') {
                  reportRender({
                    id: item.descriptor.id,
                    role: 'terrain',
                    attempt: item.seq,
                    state: 'skipped',
                    note: '当前为二维视图，未加载三维地形',
                  })
                } else if (terrainRef.current?.id === item.descriptor.id) {
                  reportRender({
                    id: item.descriptor.id,
                    role: 'terrain',
                    attempt: item.seq,
                    state: 'loaded',
                    note: '地形已加载',
                  })
                } else {
                  reportRender({
                    id: item.descriptor.id,
                    role: 'terrain',
                    attempt: item.seq,
                    state: 'skipped',
                    note: '已有其他活动地形，本图层未作为地形加载',
                  })
                }
              }
              continue
            }
            known.add(fingerprint)
            // 带上本次尝试号，图层/地形 effect 回执时原样带回，避免串到上一次结果。
            accepted.push({
              ...descriptor,
              metadata: { ...(descriptor.metadata ?? {}), pendingAttempt: item.seq },
            })
          }
          if (accepted.length > 0) appendDescriptors(accepted)
          // 全部处理完（含 skipped）再确认，避免刷新后复活已删除的图层。
          await bridge.pendingAck(lastSeq, sessionId)
          lastPendingRef.current = lastSeq
        } catch {
          // Host may be unavailable in demo mode; 游标不前进，下个 tick 重试。
        } finally {
          inFlight = false
        }
      })()
    }, 2000)
    return () => clearInterval(timer)
  }, [bridge, ready, reportRender, runClientCommand, viewType])

  // 恢复上次的图层列表：刷新页面或重启 dsh 后地图不再空白。
  useEffect(() => {
    if (!ready) return
    let cancelled = false
    void (async () => {
      try {
        const response = await bridge.getLayers(currentSessionId())
        if (!cancelled && response.ok && Array.isArray(response.groups)) {
          const groups = response.groups
            .filter(group => group && typeof group.id === 'string' && typeof group.title === 'string')
            .map(group => ({ id: group.id, title: group.title, expanded: group.expanded !== false }))
          setLayerGroups(groups)
        }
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
      void bridge
        .saveLayers(descriptors, currentSessionId(), layerGroups)
        .then(response => {
          if (response && response.ok === false) throw new Error(response.error?.message ?? '保存失败')
        })
        .catch(cause => setError(`图层列表保存失败：${errorText(cause)}，刷新后可能丢失当前图层`))
    }, 600)
    return () => clearTimeout(timer)
  }, [bridge, descriptors, layerGroups, layersReady])

  function selectBasemap(id: string) {
    const item = basemapItemsRef.current.find(candidate => candidate.id === id)
    if (!item) return
    // 置灰底图不可选（view 层已不绑定点击，这里再兜底并给出原因提示）。
    if (item.disabled) {
      setNotice(item.disabledReason ?? '该底图当前不可用')
      return
    }
    basemapIdRef.current = id
    setBasemapId(id)
    try {
      localStorage.setItem('dsh-geo-map:basemap', id)
    } catch {
      // 忽略隐私模式写入失败。
    }
    setError(null)
    if (sessionRef.current) applyBasemap(sessionRef.current, id)
  }

  function openDialog(kind: 'file' | 'url' | 'json' | 'basemap' | 'workspace') {
    setDialogError(null)
    setNotice(null)
    setAddValue('')
    setDragOver(false)
    setLayerPick(null)
    setPickedLayers([])
    if (kind === 'url') {
      setUrlType('auto')
      setUrlForm(DEFAULT_URL_FORM)
    }
    if (kind === 'json') setJsonTab('edit')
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
    // 图层硬上限：超出时明确提示，而不是静默丢弃。
    const room = Math.max(0, 200 - descriptorsRef.current.length)
    if (incoming.length > room) {
      setError(`图层数量上限为 200，本次仅添加前 ${room} 个图层`)
    }
    const limited = room > 0 ? incoming.slice(0, room) : []
    if (limited.length === 0) return
    setDescriptors(previous => {
      const seen = new Set(previous.map(fingerprintOf))
      const usedIds = new Set(previous.map(item => item.id))
      const next = [...previous]
      let seq = addedOrderRef.current
      // 恢复历史图层后继续递增，避免新图层与已有 addedAt 重号。
      for (const item of previous) {
        const value = item.metadata?.addedAt
        if (typeof value === 'number') seq = Math.max(seq, value)
      }
      for (const raw of limited) {
        let descriptor = withSource(
          raw.terrainEnabled && !raw.rasterRole ? { ...raw, rasterRole: 'elevation' } : raw,
        )
        const fingerprint = fingerprintOf(descriptor)
        if (seen.has(fingerprint)) continue
        // 相同 id 但不同数据：换一个新 id，避免 layersRef / React key 互相覆盖。
        if (usedIds.has(descriptor.id)) {
          const newId =
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID()
              : `geo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          descriptor = { ...descriptor, id: newId }
        }
        seen.add(fingerprint)
        usedIds.add(descriptor.id)
        // 已持久化的 addedAt 直接保留（刷新恢复时保持原添加顺序），否则分配新序号。
        const existingSeq = descriptor.metadata?.addedAt
        const addedAt = typeof existingSeq === 'number' ? existingSeq : ++seq
        seq = Math.max(seq, addedAt)
        if (typeof existingSeq !== 'number') freshIdsRef.current.add(descriptor.id)
        next.push({ ...descriptor, metadata: { ...(descriptor.metadata ?? {}), addedAt } })
      }
      addedOrderRef.current = seq
      // 硬约束：第一版只允许一个活动地形源。后加入的地形关闭先前地形；
      // 模型直接入队的 descriptor 也走同一规则，避免第二个地形被静默忽略。
      let terrainId: string | undefined
      for (const item of next) {
        if (item.terrainEnabled && item.rasterRole === 'elevation') terrainId = item.id
      }
      const result = next.map(item => {
        if (!item.terrainEnabled) return item
        if (item.rasterRole !== 'elevation' || item.id !== terrainId) {
          return { ...item, terrainEnabled: false }
        }
        return item
      })
      descriptorsRef.current = result
      return result
    })
    // 同步推进 ref 镜像（updater 可能延迟到 render 阶段执行），避免同一 tick 连续追加时读到旧 ref；
    // 后续 useEffect 仍会以最终提交的 state 校准 ref。
    const mirrored = [...descriptorsRef.current]
    const mirrorKeys = new Set(mirrored.map(fingerprintOf))
    for (const item of limited) {
      const key = fingerprintOf(item)
      if (mirrorKeys.has(key)) continue
      mirrorKeys.add(key)
      mirrored.push(item)
    }
    descriptorsRef.current = mirrored
  }

  /** 多图层服务批次追加：去重后实际新增 ≥ 2 个时自动建服务图层组并归入组内，不进入重命名态。 */
  function appendServiceGroupBatch(incoming: GeoLayerDescriptor[], baseTitle: string) {
    const current = descriptorsRef.current
    const room = Math.max(0, 200 - current.length)
    const seen = new Set(current.map(fingerprintOf))
    let freshCount = 0
    for (const item of incoming) {
      const key = fingerprintOf(item)
      if (seen.has(key)) continue
      seen.add(key)
      freshCount += 1
    }
    const batch = prepareServiceGroupBatch(incoming, {
      existing: current,
      existingGroups: layerGroupsRef.current,
      baseTitle,
      createGroupId: newGroupId,
      fingerprintOf,
    })
    // prepareServiceGroupBatch 已在外层按容量截断 items，容量超限提示需在此显式触发（仅因去重减少时不提示）。
    if (freshCount > room) {
      setError(`图层数量上限为 200，本次仅添加前 ${batch.items.length} 个图层`)
    }
    appendDescriptors(batch.items)
    const group = batch.group
    if (group) {
      const nextGroups = [group, ...layerGroupsRef.current]
      layerGroupsRef.current = nextGroups
      setLayerGroups(nextGroups)
    }
  }

  function removeDescriptorIds(ids: string[]) {
    if (ids.length === 0) return
    setDescriptors(previous => {
      // 收集被移除图层里 GeoTIFF 的 jobId，通知 Host 释放内存。
      // 同一 jobId 可能被另一个图层或地形共享（影像 + 地形），仍有引用时不能清理。
      const remaining = previous.filter(descriptor => !ids.includes(descriptor.id))
      const retainedJobs = new Set(
        remaining
          .map(descriptor => descriptor.metadata?.hostJobId)
          .filter((value): value is string => typeof value === 'string'),
      )
      const jobIds: string[] = []
      for (const item of previous) {
        const jobId = item.metadata?.hostJobId
        if (
          ids.includes(item.id) &&
          item.sourceType === 'geotiff' &&
          typeof jobId === 'string' &&
          !retainedJobs.has(jobId)
        ) {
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
    // 显隐写入 descriptor.visible，随图层列表一起持久化，刷新后保持一致。
    setDescriptors(previous =>
      previous.map(item => (item.id === id ? { ...item, visible: !next.has(id) } : item)),
    )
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

  function openExportDialog(id: string) {
    setLayerMenu(null)
    setExportDialogError(null)
    setExportDoneName(null)
    setExportDialogId(id)
  }

  function closeExportDialog() {
    if (exportingId) return
    setExportDialogId(null)
    setExportDialogError(null)
    setExportDoneName(null)
  }

  async function exportLayer(descriptor: GeoLayerDescriptor, format: ExportDialogFormat, baseName?: string) {
    if (!EXPORTABLE.has(descriptor.sourceType)) return
    setExportingId(descriptor.id)
    setExportDialogError(null)
    setExportDoneName(null)
    setError(null)
    try {
      const response = await bridge.exportLayer(descriptor, format)
      if (!response.ok || !response.url) throw new Error(response.error?.message ?? '导出失败')
      const download = await fetch(response.url, { credentials: 'same-origin' })
      if (!download.ok) throw new Error(`下载导出文件失败：HTTP ${download.status}`)
      const blob = await download.blob()
      const objectUrl = URL.createObjectURL(blob)
      const cleanBase = baseName?.trim().replace(/\.(geojson|zip)$/i, '')
      const fileName =
        cleanBase
          ? `${cleanBase}.${format === 'geojson' ? 'geojson' : 'zip'}`
          : response.name ?? `${sourceNameOf(descriptor)}.${format === 'geojson' ? 'geojson' : 'zip'}`
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = fileName
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 2000)
      setExportDoneName(fileName)
    } catch (cause) {
      setExportDialogError(`导出失败：${errorText(cause)}`)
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

  function updateLayerStyle(
    id: string,
    patch: { color?: string; opacity?: number; symbol?: GeoSymbolSpec; unifiedColor?: string | null },
  ) {
    setDescriptors(previous =>
      previous.map(descriptor => {
        if (descriptor.id !== id) return descriptor
        const next: GeoLayerDescriptor = { ...descriptor }
        if (patch.opacity !== undefined) next.opacity = patch.opacity
        if (patch.color !== undefined || patch.symbol !== undefined || patch.unifiedColor !== undefined) {
          const current = descriptor.renderer
          if (current && (current.type === 'unique-value' || current.type === 'class-breaks')) {
            // 分类/分级渲染：保留字段与每类配色，仅替换共用的基础符号与统一颜色开关。
            const unifiedPatch =
              patch.unifiedColor === undefined
                ? {}
                : patch.unifiedColor === null
                  ? { unifiedColor: undefined }
                  : { unifiedColor: patch.unifiedColor }
            next.renderer = {
              ...current,
              ...(patch.symbol === undefined ? {} : { symbol: patch.symbol }),
              ...unifiedPatch,
            }
          } else {
            const simple = current?.type === 'simple' ? current : null
            next.renderer = {
              ...(simple ?? { type: 'simple' as const }),
              ...(patch.color === undefined ? {} : { color: patch.color }),
              ...(patch.symbol === undefined ? {} : { symbol: patch.symbol }),
            }
          }
        }
        return next
      }),
    )
  }

  /** 分类/分级渲染的统一颜色开关：开启写入指定颜色，关闭清除以恢复按类着色。 */
  function setUnifiedColor(id: string, value: string | null) {
    updateLayerStyle(id, { unifiedColor: value })
  }

  /** 自定义可见缩放比例（比例尺分母，0 表示不限），持久化到 descriptor.metadata.scaleRange。 */
  function updateScaleRange(id: string, next: LayerScaleRange) {
    if (next.minScale > 0 && next.maxScale > 0 && next.minScale >= next.maxScale) return
    setDescriptors(previous =>
      previous.map(descriptor => {
        if (descriptor.id !== id) return descriptor
        const metadata = { ...(descriptor.metadata ?? {}) }
        if (next.minScale > 0 || next.maxScale > 0) {
          metadata.scaleRange = {
            ...(next.minScale > 0 ? { minScale: next.minScale } : {}),
            ...(next.maxScale > 0 ? { maxScale: next.maxScale } : {}),
          }
        } else {
          delete metadata.scaleRange
        }
        return { ...descriptor, metadata }
      }),
    )
  }

  /**
   * 修改分类/分级中“单个类别”的专属符号覆盖（不影响渲染器共用 symbol 与其他类别）。
   * updater 返回 undefined 表示清除覆盖、恢复共用样式。使用函数式更新，保证连续拖动滑块时基于最新状态计算。
   */
  function editClassSymbol(
    id: string,
    target: GeoClassSymbolTarget,
    updater: (override: GeoSymbolSpec | undefined, shared: GeoSymbolSpec | undefined) => GeoSymbolSpec | undefined,
  ) {
    setDescriptors(previous =>
      previous.map(descriptor => {
        if (descriptor.id !== id || !isClassRenderer(descriptor.renderer)) return descriptor
        const nextRenderer = updateClassSymbol(descriptor.renderer, target, updater)
        return nextRenderer ? { ...descriptor, renderer: nextRenderer } : descriptor
      }),
    )
  }

  /** 标注要素配置（点 / 线 / 面共用）：整份写回 descriptor.labeling，渲染签名原地刷新图层。 */
  function updateLayerLabeling(id: string, labeling: GeoLabelingSpec) {
    const normalized = normalizeLabeling(labeling)
    setDescriptors(previous =>
      previous.map(descriptor => (descriptor.id === id ? { ...descriptor, labeling: normalized } : descriptor)),
    )
  }

  /** 弹窗配置：整份写回 descriptor.popup，renderSig 变化触发原地刷新 popupTemplate。 */
  function updateLayerPopup(id: string, popup: GeoPopupSpec) {
    setDescriptors(previous =>
      previous.map(descriptor =>
        descriptor.id === id ? { ...descriptor, popup, popupEnabled: true } : descriptor,
      ),
    )
  }

  /** 标注样式：局部更新某个标注类的 style，保持同一对象引用链之外的字段不变。 */
  function updateLabelClassStyle(layerId: string, classId: string, patch: Partial<GeoLabelClassStyle>) {
    setDescriptors(previous =>
      previous.map(descriptor => {
        if (descriptor.id !== layerId) return descriptor
        const labeling = normalizeLabeling(descriptor.labeling)
        return {
          ...descriptor,
          labeling: {
            ...labeling,
            classes: labeling.classes.map(cls => (cls.id === classId ? { ...cls, style: { ...cls.style, ...patch } } : cls)),
          },
        }
      }),
    )
  }

  // —— 绘制顺序视图拖拽排序与图层组 ——
  function newGroupId(): string {
    return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `grp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  }

  function uniqueGroupTitle(base: string): string {
    const used = new Set(layerGroupsRef.current.map(group => group.title))
    if (!used.has(base)) return base
    let index = 2
    while (used.has(`${base} ${index}`)) index += 1
    return `${base} ${index}`
  }

  function createLayerGroup(): LayerGroupMeta {
    const meta: LayerGroupMeta = { id: newGroupId(), title: uniqueGroupTitle('新建图层组'), expanded: true }
    setLayerGroups(previous => [meta, ...previous])
    setRenamingGroup({ id: meta.id, value: meta.title })
    setLayerMenu(null)
    setGroupMenu(null)
    return meta
  }

  function createGroupAndMoveLayer(layerId: string) {
    const meta: LayerGroupMeta = { id: newGroupId(), title: uniqueGroupTitle('新建图层组'), expanded: true }
    const nextGroups = [meta, ...layerGroupsRef.current]
    setLayerGroups(nextGroups)
    setDescriptors(moveLayerToGroupOrder(descriptorsRef.current, nextGroups, layerId, meta.id))
    setLayerMenu(null)
    setGroupMenu(null)
  }

  function toggleGroupExpanded(groupId: string) {
    setLayerGroups(previous =>
      previous.map(group => (group.id === groupId ? { ...group, expanded: !group.expanded } : group)),
    )
  }

  function commitGroupRename() {
    if (!renamingGroup) return
    const title = renamingGroup.value.trim()
    if (title) {
      setLayerGroups(previous =>
        previous.map(group => (group.id === renamingGroup.id ? { ...group, title } : group)),
      )
    }
    setRenamingGroup(null)
  }

  function groupMemberIds(groupId: string): string[] {
    const groups = layerGroupsRef.current
    return descriptorsRef.current
      .filter(item => groupIdOf(item, groups) === groupId)
      .map(item => item.id)
  }

  /** 批量设置组内图层显隐（同步 hiddenIds、descriptor.visible 与已加载 ArcGIS Layer.visible）。 */
  function setGroupMembersVisible(groupId: string, visible: boolean) {
    const ids = new Set(groupMemberIds(groupId))
    if (ids.size === 0) return
    setHiddenIds(previous => {
      const next = new Set(previous)
      for (const id of ids) {
        if (visible) next.delete(id)
        else next.add(id)
      }
      return next
    })
    setDescriptors(previous => previous.map(item => (ids.has(item.id) ? { ...item, visible } : item)))
    for (const id of ids) {
      const entry = layersRef.current.get(id)
      if (entry) entry.layer.visible = visible
    }
  }

  function moveLayerToGroup(layerId: string, groupId: string | undefined) {
    setLayerMenu(null)
    setDescriptors(previous => moveLayerToGroupOrder(previous, layerGroupsRef.current, layerId, groupId))
  }

  /** 解散分组：成员保留并移回顶层未分组，同时删除组定义。 */
  function dissolveLayerGroup(groupId: string) {
    setGroupMenu(null)
    setDescriptors(previous => dissolveGroupOrder(previous, groupId))
    setLayerGroups(previous => previous.filter(group => group.id !== groupId))
    if (renamingGroup?.id === groupId) setRenamingGroup(null)
  }

  /** 删除分组及组内全部图层。 */
  function removeGroupWithLayers(groupId: string) {
    setGroupMenu(null)
    const ids = groupMemberIds(groupId)
    setLayerGroups(previous => previous.filter(group => group.id !== groupId))
    if (ids.length > 0) removeDescriptorIds(ids)
    if (renamingGroup?.id === groupId) setRenamingGroup(null)
  }

  function handleDragStart(event: DragEventLike, id: string) {
    setDraggedId(id)
    setDraggedGroupId(null)
    setDropTarget(null)
    event.dataTransfer.effectAllowed = 'move'
    const card = event.currentTarget.closest('.dsh-geo-layer-item')
    if (card) {
      try {
        event.dataTransfer.setDragImage(card, 16, 16)
      } catch {
        // 某些环境不支持自定义拖拽图，忽略即可。
      }
    }
    try {
      event.dataTransfer.setData('text/plain', id)
    } catch {
      // 部分浏览器在跨域/严格场景下 setData 会抛错，draggedId 已记录来源，可忽略。
    }
  }

  function handleGroupDragStart(event: DragEventLike, groupId: string) {
    setDraggedGroupId(groupId)
    setDraggedId(null)
    setDropTarget(null)
    event.dataTransfer.effectAllowed = 'move'
    const block = event.currentTarget.closest('.dsh-geo-group-block')
    if (block) {
      try {
        event.dataTransfer.setDragImage(block, 16, 16)
      } catch {
        // 忽略自定义拖拽图异常。
      }
    }
    try {
      event.dataTransfer.setData('text/plain', groupId)
    } catch {
      // 忽略跨域 setData 异常。
    }
  }

  function handleLayerRowDragOver(event: DragEventLike, item: GeoLayerDescriptor) {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5
    const gid = groupIdOf(item, layerGroupsRef.current)
    let next: LayerDropTarget
    if (gid) {
      // 组内图层：上/下 25% 插入相邻位置（继承所在组），中间 50% 直接落入分组末尾。
      if (ratio < 0.25) next = { kind: 'row', id: item.id, place: 'before' }
      else if (ratio > 0.75) next = { kind: 'row', id: item.id, place: 'after' }
      else next = { kind: 'group', id: gid }
    } else {
      next = ratio < 0.5 ? { kind: 'row', id: item.id, place: 'before' } : { kind: 'row', id: item.id, place: 'after' }
    }
    setDropTarget(previous => (sameDropTarget(previous, next) ? previous : next))
  }

  function handleGroupHeaderDragOver(event: DragEventLike, groupId: string) {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5
    const next: LayerDropTarget =
      ratio < 0.25
        ? { kind: 'edge', id: groupId, place: 'before' }
        : ratio > 0.75
          ? { kind: 'edge', id: groupId, place: 'after' }
          : { kind: 'group', id: groupId }
    setDropTarget(previous => (sameDropTarget(previous, next) ? previous : next))
  }

  function handleDrop(event: DragEventLike) {
    event.preventDefault()
    event.stopPropagation()
    const layerId = draggedId
    const groupId = draggedGroupId
    const target = dropTarget
    setDraggedId(null)
    setDraggedGroupId(null)
    setDropTarget(null)
    if (!target) return
    const current = descriptorsRef.current
    const next = groupId
      ? applyGroupDrop(current, layerGroupsRef.current, groupId, target)
      : layerId
        ? applyLayerDrop(current, layerGroupsRef.current, layerId, target)
        : current
    if (next !== current) setDescriptors(next)
  }

  function handleDragEnd() {
    setDraggedId(null)
    setDraggedGroupId(null)
    setDropTarget(null)
  }

  async function saveBasemapConfig(input: { key?: string; basemaps: CustomBasemap[] }) {
    setSavingKey(true)
    setDialogError(null)
    try {
      // 只校验本次新增/修改的底图：一个历史离线底图不应阻塞保存天地图 key。
      const previousById = new Map((config?.basemaps ?? []).map(item => [item.id, item]))
      for (const basemap of input.basemaps) {
        const previous = previousById.get(basemap.id)
        const unchanged =
          previous &&
          previous.url === basemap.url &&
          previous.type === basemap.type &&
          previous.layer === basemap.layer &&
          previous.tileMatrixSet === basemap.tileMatrixSet
        if (!unchanged) await validateCustomBasemap(basemap)
      }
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

  async function handleFiles(files: FileList | File[] | null) {
    if (!files || files.length === 0) return
    setBusy(true)
    setDialogError(null)
    const fileList = Array.from(files)
    try {
      for (const file of fileList) {
        const buffer = new Uint8Array(await file.arrayBuffer())
        let ref: GeoRef

        const upload = await bridge.upload(file.name, bytesToBase64(buffer), currentSessionId())
        if (!upload.ok || !upload.ref) {
          throw new Error(upload.error?.message ?? '上传失败：Host 不可用')
        }
        ref = upload.ref

        const probe = await geoProbe({ ref, fileName: file.name, bytes: buffer })
        if (!probe.ok || !probe.descriptor) throw new Error(probe.error?.message ?? '无法识别格式')

        const descriptor: GeoLayerDescriptor = {
          ...probe.descriptor,
          metadata: {
            ...(probe.descriptor.metadata ?? {}),
            sourceName: file.name,
          },
        }

        // FileGDB 可能包含多个要素图层。单文件时让用户勾选；
        // 批量导入时直接加入全部图层，避免提前 return 丢掉同批后续文件。
        if (descriptor.sourceType === 'filegdb') {
          const listing = await bridge.gdbLayers(ref).catch(() => null)
          if (!listing || !listing.ok) {
            throw new Error(listing?.error?.message || '读取 FileGDB 图层列表失败')
          }
          const allLayers = listing.layers ?? []
          const layerCounts = listing.layerDetails
            ? Object.fromEntries(listing.layerDetails.map(item => [item.name, item.featureCount]))
            : undefined
          const nonEmptyLayers = allLayers.filter(name => (layerCounts?.[name] ?? -1) !== 0)
          const emptyLayers = allLayers.filter(name => (layerCounts?.[name] ?? -1) === 0)
          if (allLayers.length > 0 && nonEmptyLayers.length === 0) {
            throw new Error(`FileGDB 内的图层均为空（不含要素）：${emptyLayers.join('、')}`)
          }
          if (allLayers.length > 1) {
            if (fileList.length === 1) {
              setLayerPick({
                descriptor,
                kind: 'filegdb',
                layers: allLayers,
                ...(layerCounts ? { layerCounts } : {}),
              })
              setPickedLayers(nonEmptyLayers)
              setDialogError(null)
              return
            }
            appendDescriptors(
              nonEmptyLayers.map(layerName => ({
                ...descriptor,
                title: layerName,
                filegdb: { ...(descriptor.filegdb ?? {}), layerName },
              })),
            )
            continue
          }
        }

        appendDescriptors([descriptor])
        if (probe.warnings.length > 0) setNotice(probe.warnings.join('；'))
      }
      setDialog('none')
    } catch (cause) {
      setDialogError(errorText(cause))
    } finally {
      setBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  /** 把带相对路径的文件中属于 .gdb 目录的部分分别打包成 <目录名>.zip。 */
  async function buildGdbZipsFromPaths(
    items: Array<{ file: File; path: string }>,
  ): Promise<{ zips: File[]; outsideFiles: File[] }> {
    const grouped = new Map<string, Array<{ zipPath: string; file: File }>>()
    const outsideFiles: File[] = []
    for (const item of items) {
      const segments = item.path.replace(/\\/g, '/').split('/').filter(Boolean)
      const gdbIndex = segments.findIndex(segment => /\.gdb$/i.test(segment))
      if (gdbIndex < 0) {
        outsideFiles.push(item.file)
        continue
      }
      const gdbDirName = segments[gdbIndex]!
      const list = grouped.get(gdbDirName) ?? []
      list.push({ zipPath: segments.slice(gdbIndex).join('/'), file: item.file })
      grouped.set(gdbDirName, list)
    }
    const zips: File[] = []
    for (const [gdbDirName, files] of grouped) {
      const entries: Record<string, Uint8Array> = {}
      for (const entry of files) {
        entries[entry.zipPath] = new Uint8Array(await entry.file.arrayBuffer())
      }
      const zipped = zipSync(entries)
      const zipBuffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer
      zips.push(new File([zipBuffer], `${gdbDirName}.zip`, { type: 'application/zip' }))
    }
    return { zips, outsideFiles }
  }

  /** 统一上传框拖拽：支持直接拖入 .gdb 文件夹（自动递归打包）与普通空间文件。 */
  async function handleDropzoneDrop(dataTransfer: DataTransfer) {
    type DropEntry = {
      name?: string
      isFile?: boolean
      isDirectory?: boolean
      file?: (success: (file: File) => void, error?: (err: unknown) => void) => void
      createReader?: () => {
        readEntries: (success: (entries: DropEntry[]) => void, error?: (err: unknown) => void) => void
      }
    }

    const readFileFromEntry = (entry: DropEntry) =>
      new Promise<File | null>(resolve => {
        if (!entry.file) return resolve(null)
        entry.file(file => resolve(file), () => resolve(null))
      })

    const walkEntry = async (entry: DropEntry, prefix: string, out: Array<{ file: File; path: string }>) => {
      const currentPath = prefix ? `${prefix}/${entry.name ?? ''}` : (entry.name ?? '')
      if (entry.isFile) {
        const file = await readFileFromEntry(entry)
        if (file) out.push({ file, path: currentPath })
        return
      }
      if (!entry.isDirectory || !entry.createReader) return
      const reader = entry.createReader()
      for (;;) {
        const batch = await new Promise<DropEntry[]>(resolve => reader!.readEntries(resolve, () => resolve([])))
        if (batch.length === 0) break
        for (const child of batch) await walkEntry(child, currentPath, out)
      }
    }

    setBusy(true)
    setDialogError(null)
    try {
      const items = dataTransfer.items ? Array.from(dataTransfer.items) : []
      const roots: DropEntry[] = []
      for (const item of items) {
        const getter = (item as unknown as { webkitGetAsEntry?: () => DropEntry | null }).webkitGetAsEntry
        const entry = typeof getter === 'function' ? getter.call(item) : null
        if (entry) roots.push(entry)
      }

      const looseFiles: File[] = []
      const walked: Array<{ file: File; path: string }> = []
      if (roots.length > 0) {
        for (const root of roots) {
          if (root.isDirectory) await walkEntry(root, root.name ?? '', walked)
          else if (root.isFile) {
            const file = await readFileFromEntry(root)
            if (file) looseFiles.push(file)
          }
        }
      } else {
        looseFiles.push(...Array.from(dataTransfer.files ?? []))
      }

      const { zips, outsideFiles } = await buildGdbZipsFromPaths(walked)
      const spatialOutside = outsideFiles.filter(file => /\.(zip|tif|tiff|cog|geojson|json|csv)$/i.test(file.name))
      const combined = [...looseFiles, ...zips, ...spatialOutside]
      if (combined.length === 0) {
        setDialogError('未识别到可加载的数据：请拖入 .gdb 文件夹、.gdb.zip 或空间数据文件')
        setBusy(false)
        return
      }
      await handleFiles(combined)
    } catch (cause) {
      setDialogError(errorText(cause))
      setBusy(false)
    }
  }

  function confirmLayerPick() {
    const pick = layerPick
    if (!pick || pickedLayers.length === 0) return
    const descriptors: GeoLayerDescriptor[] = []
    for (const layerName of pickedLayers) {
      // 每个子图层独立浅拷贝 metadata，并清除预写的外层文件级指纹，避免子图层间指纹串扰。
      const metadata = { ...(pick.descriptor.metadata ?? {}) }
      delete metadata.sourceFingerprint
      const descriptor: GeoLayerDescriptor = { ...pick.descriptor, title: layerName, metadata }
      if (pick.kind === 'wms') {
        descriptor.wms = { ...(descriptor.wms ?? { layers: [] }), layers: [layerName] }
      } else if (pick.kind === 'wmts') {
        descriptor.wmts = { ...(descriptor.wmts ?? { layer: '' }), layer: layerName }
      } else if (pick.kind === 'featureserver') {
        const entries = (pick.descriptor.metadata?.arcgisLayers ?? []) as { id: number; name: string }[]
        const found = entries.find(item => item.name === layerName)
        descriptor.arcgis = {
          ...(descriptor.arcgis ?? {}),
          layerId: found?.id ?? 0,
        }
        // 与原始图层名保持一致，仅完全同名时附加 id 区分。
        descriptor.title = found ? featureLayerTitleOf(layerName, found.id, entries) : layerName
        delete metadata.arcgisLayers
      } else {
        descriptor.filegdb = { ...(descriptor.filegdb ?? {}), layerName }
      }
      descriptors.push(descriptor)
    }
    const baseTitle =
      (pick.kind === 'filegdb' ? sourceNameOf(pick.descriptor) : serviceGroupName(pick.descriptor)).trim() ||
      sourceNameOf(pick.descriptor).trim() ||
      pick.descriptor.title ||
      '服务图层组'
    appendServiceGroupBatch(descriptors, baseTitle)
    setLayerPick(null)
    setPickedLayers([])
    // 从“从文件添加”进入的子图层选择：点击添加即完成本次导入，直接关闭弹窗；
    // 从“工作区”进入时保留弹框，方便继续浏览并添加更多数据。
    if (dialog === 'file') setDialog('none')
  }

  async function addUrl() {
    const url = addValue.trim()
    if (url === '') return
    setBusy(true)
    setDialogError(null)
    try {
      const form = urlForm
      const headers = parseHeadersText(form.headers)
      // 探测与最终加载使用同一组请求头，避免鉴权服务“探测不到”或探测到错误类型。
      const probed = await geoProbe({ ref: { kind: 'url', url, ...(headers ? { headers } : {}) }, fetchUrl: true }).catch(() => null)
      const probedDescriptor = probed?.descriptor
      if (urlType === 'auto' && (!probed || !probed.ok || !probedDescriptor)) {
        throw new Error(probed?.error?.message ?? '无法识别 URL')
      }
      let sourceName = url
      try {
        const parsed = new URL(url)
        sourceName = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || parsed.host)
      } catch {
        // keep raw url
      }
      const effectiveType: SourceType = urlType === 'auto' ? probedDescriptor!.sourceType : urlType
      // 需要本地打包或栅格转换的格式不再支持 URL 通道，引导到“从文件添加”。
      if (effectiveType === 'shapefile' || effectiveType === 'filegdb' || effectiveType === 'geotiff') {
        const label =
          effectiveType === 'geotiff' ? 'GeoTIFF / COG' : effectiveType === 'filegdb' ? 'FileGDB' : 'Shapefile'
        throw new Error(`${label} 不支持从 URL 加载，请使用“从文件添加”`)
      }
      const base: GeoLayerDescriptor = probedDescriptor?.sourceType === effectiveType ? probedDescriptor : {
        version: 1,
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `url-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        sourceType: effectiveType,
        ref: { kind: 'url', url },
      }
      const descriptor: GeoLayerDescriptor = { ...base, sourceType: effectiveType }
      // 手工添加的 URL 也要按“类型 + 图层选择”去重，不能退回只按 url 去重。
      const metadata = { ...(base.metadata ?? {}) }
      delete metadata.sourceFingerprint
      metadata.sourceName = sourceName
      descriptor.metadata = metadata
      if (form.crs.trim()) descriptor.crs = form.crs.trim()
      if (headers && descriptor.ref.kind === 'url') {
        descriptor.ref = { ...descriptor.ref, headers }
      }

      // 自动识别时完全沿用探测结果；只有手动选类型才用表单参数覆盖。
      const explicit = urlType !== 'auto'

      if (explicit && effectiveType === 'xyz') {
        const minZoom = toNumber(form.minZoom, '最小层级')
        const maxZoom = toNumber(form.maxZoom, '最大层级')
        const tileSize = toNumber(form.tileSize, '瓦片大小')
        if (minZoom !== undefined && (!Number.isInteger(minZoom) || minZoom < 0 || minZoom > 30)) {
          throw new Error('最小层级必须是 0..30 的整数')
        }
        if (maxZoom !== undefined && (!Number.isInteger(maxZoom) || maxZoom < 0 || maxZoom > 30)) {
          throw new Error('最大层级必须是 0..30 的整数')
        }
        if (minZoom !== undefined && maxZoom !== undefined && minZoom > maxZoom) {
          throw new Error('最小层级不能大于最大层级')
        }
        if (tileSize !== undefined && (!Number.isInteger(tileSize) || tileSize <= 0 || tileSize > 4096)) {
          throw new Error('瓦片大小必须是 1..4096 的整数')
        }
        const subDomains = splitList(form.subDomains)
        descriptor.xyz = {
          ...(base.xyz ?? {}),
          tileScheme: form.xyzScheme,
          ...(minZoom !== undefined ? { minZoom } : {}),
          ...(maxZoom !== undefined ? { maxZoom } : {}),
          ...(tileSize !== undefined ? { tileSize } : {}),
          ...(subDomains.length > 0 ? { subDomains } : {}),
        }
      }

      if (explicit && effectiveType === 'wms') {
        const fallback = probed?.options?.kind === 'wms' ? probed.options.layers : (base.wms?.layers ?? [])
        const layers = splitList(form.wmsLayers)
        const chosen = layers.length > 0 ? layers : fallback
        if (chosen.length === 0) throw new Error('WMS 需要填写图层名称（逗号分隔）')
        const styles = form.wmsStyles.trim() ? form.wmsStyles.split(',').map(item => item.trim()) : []
        if (styles.length > 0 && styles.length !== chosen.length) {
          throw new Error('WMS 样式数量必须与图层数量一致；默认样式可留空并用逗号占位')
        }
        descriptor.wms = {
          layers: chosen,
          version: form.wmsVersion,
          format: form.wmsFormat.trim() || 'image/png',
          transparent: form.wmsTransparent,
          ...(styles.length > 0 ? { styles } : {}),
        }
      }

      if (explicit && effectiveType === 'wmts') {
        const layer =
          form.wmtsLayer.trim() ||
          (probed?.options?.kind === 'wmts' ? probed.options.layers[0] : base.wmts?.layer) ||
          ''
        if (!layer) throw new Error('WMTS 需要填写 Layer')
        descriptor.wmts = {
          layer,
          ...(form.wmtsStyle.trim() ? { style: form.wmtsStyle.trim() } : {}),
          ...(form.wmtsMatrixSet.trim() ? { tileMatrixSet: form.wmtsMatrixSet.trim() } : {}),
          ...(form.wmtsFormat.trim() ? { format: form.wmtsFormat.trim() } : {}),
          serviceMode: form.wmtsServiceMode,
        }
      }

      if (explicit && effectiveType === 'csv') {
        const geometryKind = form.csvGeometryKind
        const longitudeField = form.csvLongitudeField.trim() || base.csv?.longitudeField || ''
        const latitudeField = form.csvLatitudeField.trim() || base.csv?.latitudeField || ''
        const wktField = form.csvWktField.trim() || base.csv?.wktField || ''
        if (geometryKind === 'coordinates' && (!longitudeField || !latitudeField)) {
          throw new Error('经纬度 CSV 必须填写经度字段和纬度字段')
        }
        if (geometryKind === 'wkt' && !wktField) throw new Error('WKT CSV 必须填写 WKT 字段')
        const delimiter = form.csvDelimiter === '\\t' ? '\t' : form.csvDelimiter
        if (delimiter && delimiter.length !== 1) throw new Error('CSV 分隔符必须是单个字符，制表符可填写 \\t')
        descriptor.csv = {
          geometryKind,
          ...(geometryKind === 'coordinates' ? { longitudeField, latitudeField } : { wktField }),
          ...(delimiter ? { delimiter } : {}),
          ...(form.csvEncoding.trim() ? { encoding: form.csvEncoding.trim() } : {}),
          hasHeader: form.csvHasHeader,
        }
      }

      if (
        explicit &&
        (effectiveType === 'mapserver' ||
          effectiveType === 'featureserver' ||
          effectiveType === 'imageserver' ||
          effectiveType === 'sceneserver' ||
          effectiveType === 'vectortileserver')
      ) {
        const layerId = toNumber(form.arcgisLayerId, 'Layer ID')
        if (layerId !== undefined && (!Number.isInteger(layerId) || layerId < 0)) {
          throw new Error('Layer ID 必须是非负整数')
        }
        const sublayers = effectiveType === 'mapserver' ? splitList(form.arcgisSublayers).map(Number) : []
        if (sublayers.some(id => !Number.isInteger(id) || id < 0)) {
          throw new Error('MapServer 子图层 ID 必须是非负整数，多个值用逗号分隔')
        }
        const query = parseArcgisQuery(form.arcgisQuery)
        descriptor.arcgis = {
          ...(base.arcgis ?? {}),
          ...(effectiveType === 'featureserver' && layerId !== undefined ? { layerId } : {}),
          ...(effectiveType === 'mapserver' && sublayers.length > 0 ? { sublayers } : {}),
          ...(form.arcgisToken.trim() ? { token: form.arcgisToken.trim() } : {}),
          ...(query ? { query } : {}),
        }
        if (effectiveType !== 'featureserver') delete descriptor.arcgis.layerId
        if (effectiveType !== 'mapserver') delete descriptor.arcgis.sublayers
      }

      if (explicit && effectiveType === 'imageserver') {
        descriptor.rasterRole = form.rasterRole
        if (form.terrainEnabled && form.rasterRole === 'elevation') descriptor.terrainEnabled = true
        else delete descriptor.terrainEnabled
      }

      if (explicit && effectiveType === 'tiles3d' && form.tilesetUrl.trim()) {
        const tilesetUrl = form.tilesetUrl.trim()
        if (!/^https?:\/\//i.test(tilesetUrl)) throw new Error('tileset.json 地址必须是完整的 http(s) 地址')
        descriptor.tiles3d = {
          ...(base.tiles3d ?? {}),
          tilesetUrl,
        }
      }

      // FeatureServer 根地址含多个子图层时自动全部加载，不弹出多余的图层选择。
      if (probed?.options?.kind === 'featureserver' && descriptor.arcgis?.layerId === undefined) {
        const layers = (descriptor.metadata?.arcgisLayers ?? []) as { id: number; name: string }[]
        if (layers.length > 0) {
          const baseTitle =
            serviceGroupName(descriptor).trim() || sourceNameOf(descriptor).trim() || '服务图层组'
          appendServiceGroupBatch(expandFeatureServerDescriptors(descriptor, layers), baseTitle)
          setDialog('none')
          setAddValue('')
          if ((probed.warnings.length ?? 0) > 0) setNotice(probed.warnings.join('；'))
          return
        }
      }
      const userChoseLayers =
        (effectiveType === 'wms' && splitList(form.wmsLayers).length > 0) ||
        (effectiveType === 'wmts' && form.wmtsLayer.trim() !== '')
      if (probed?.options && probed.options.layers.length > 1 && !userChoseLayers) {
        setLayerPick({ descriptor, kind: probed.options.kind, layers: probed.options.layers })
        setPickedLayers([probed.options.layers[0]!])
        return
      }
      appendDescriptors([descriptor])
      setDialog('none')
      setAddValue('')
      if ((probed?.warnings.length ?? 0) > 0) setNotice(probed!.warnings.join('；'))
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
      if (!(SOURCE_TYPES as readonly string[]).includes(parsed.sourceType)) {
        throw new Error(`不支持的 sourceType：${parsed.sourceType}；可用值：${SOURCE_TYPES.join(' / ')}`)
      }
      const ref = parsed.ref as GeoRef
      const refOk =
        ref.kind === 'url'
          ? /^https?:\/\//i.test(ref.url ?? '')
          : ref.kind === 'hostAsset'
            ? /^https?:\/\//i.test(ref.url ?? '') || /^\/dsh-geo\//.test(ref.url ?? '')
            : ref.kind === 'workspacePath'
              ? Boolean(ref.path?.trim())
              : ref.kind === 'attachment'
                ? Boolean(ref.attachmentId?.trim())
                : ref.kind === 'dataUri'
                  ? Boolean(ref.dataUri?.startsWith('data:'))
                  : false
      if (!refOk) {
        throw new Error('ref 无效：url 需 http(s)；hostAsset 需 http(s) 或 /dsh-geo/ 内部路径；其他 kind 需对应有效内容')
      }
      if (parsed.sourceType === 'wms') {
        const layers = parsed.wms?.layers
        if (!Array.isArray(layers) || layers.length === 0 || layers.some(name => typeof name !== 'string' || !name.trim())) {
          throw new Error('WMS descriptor 需要包含有效图层名称的 wms.layers 数组')
        }
        if (parsed.wms?.styles && (!Array.isArray(parsed.wms.styles) || parsed.wms.styles.length !== layers.length)) {
          throw new Error('WMS styles 数量必须与 layers 一致，默认样式可用空字符串占位')
        }
      }
      if (parsed.sourceType === 'wmts' && !parsed.wmts?.layer?.trim()) {
        throw new Error('WMTS descriptor 需要 wmts.layer')
      }
      if (parsed.xyz) {
        const { minZoom, maxZoom, tileSize } = parsed.xyz
        for (const [label, value] of [['minZoom', minZoom], ['maxZoom', maxZoom]] as const) {
          if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 30)) {
            throw new Error(`XYZ 的 ${label} 必须是 0..30 的整数`)
          }
        }
        if (minZoom !== undefined && maxZoom !== undefined && minZoom > maxZoom) {
          throw new Error('XYZ 的 minZoom 不能大于 maxZoom')
        }
        if (tileSize !== undefined && (!Number.isInteger(tileSize) || tileSize <= 0 || tileSize > 4096)) {
          throw new Error('XYZ 的 tileSize 必须是 1..4096 的整数')
        }
      }
      if (parsed.csv) {
        if (!['coordinates', 'wkt'].includes(parsed.csv.geometryKind)) {
          throw new Error('csv.geometryKind 必须是 coordinates 或 wkt')
        }
        if (parsed.csv.delimiter !== undefined && parsed.csv.delimiter.length !== 1) {
          throw new Error('csv.delimiter 必须是单个字符')
        }
      }
      if (parsed.arcgis?.layerId !== undefined && (!Number.isInteger(parsed.arcgis.layerId) || parsed.arcgis.layerId < 0)) {
        throw new Error('arcgis.layerId 必须是非负整数')
      }
      if (parsed.arcgis?.sublayers?.some(id => !Number.isInteger(id) || id < 0)) {
        throw new Error('arcgis.sublayers 必须是非负整数数组')
      }
      if (parsed.tiles3d?.tilesetUrl && !/^https?:\/\//i.test(parsed.tiles3d.tilesetUrl)) {
        throw new Error('tiles3d.tilesetUrl 必须是完整的 http(s) 地址')
      }
      parsed.version = parsed.version ?? 1
      appendDescriptors([withSource(parsed)])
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
      const probe = await bridge.probePath(entry.absolutePath, currentSessionId())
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
          const layerCounts = listing.layerDetails
            ? Object.fromEntries(listing.layerDetails.map(item => [item.name, item.featureCount]))
            : undefined
          const nonEmptyLayers = listing.layers!.filter(name => (layerCounts?.[name] ?? -1) !== 0)
          setLayerPick({
            descriptor,
            kind: 'filegdb',
            layers: listing.layers!,
            ...(layerCounts ? { layerCounts } : {}),
          })
          setPickedLayers(nonEmptyLayers)
          return
        }
      }
      appendDescriptors([descriptor])
      // 加载成功后不关闭弹框——用户可能还想继续浏览工作区加载更多数据
      if ((probe.warnings?.length ?? 0) > 0) setNotice(probe.warnings!.join('；'))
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
    onClick: (event: { currentTarget: HTMLElement }) => void
    accent?: boolean
    active?: boolean
    disabled?: boolean
    panelKey?: 'layers' | 'style'
    extraClass?: string
  }) =>
    createElement(
      'button',
      {
        className: `dsh-geo-tool${opts.accent ? ' is-accent' : ''}${opts.active ? ' is-active' : ''}${opts.panelKey ? ` dsh-geo-tool-${opts.panelKey}` : ''}${opts.extraClass ? ` ${opts.extraClass}` : ''}`,
        title: opts.title,
        'aria-label': opts.title,
        disabled: busy || Boolean(opts.disabled),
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

  function updateRasterOptions(
    id: string,
    patch: Partial<Pick<GeoLayerDescriptor, 'rasterRole' | 'terrainEnabled' | 'verticalUnit'>>,
  ) {
    setDescriptors(previous =>
      previous.map(descriptor => {
        if (descriptor.id === id) {
          const next = { ...descriptor, ...patch }
          if (next.rasterRole !== 'elevation') next.terrainEnabled = false
          return next
        }
        // 第一版只允许一个活动地形源，新启用的地形替换旧地形。
        return patch.terrainEnabled ? { ...descriptor, terrainEnabled: false } : descriptor
      }),
    )
  }

  /** 写入整份 renderer，由 renderSig 驱动原地重绘（不重建图层）。 */
  const applyLineRendererSpec = (id: string, renderer: GeoRendererSpec) => {
    setDescriptors(previous => previous.map(d => (d.id === id ? { ...d, renderer } : d)))
  }

  /** 面板缓存参数与当前 renderer 一致性校验：外部工具改过样式时回退到按 renderer 推断的参数。 */
  const lineParamsFor = (item: GeoLayerDescriptor): LineSmartParams => {
    const cached = lineSmartState[item.id]
    const inferred = inferLineSmartParams(item.renderer)
    if (!cached) return inferred
    const rt = item.renderer?.type
    // location（单一符号）参数直接以当前 simple renderer 为准，避免选完 CIM 符号后仍回显旧缓存颜色/大小。
    if (cached.template === 'location' && (rt === 'simple' || rt === undefined)) return inferred
    if (cached.template === 'unique' && rt !== 'unique-value') return inferred
    if ((cached.template === 'color' || cached.template === 'size') && rt !== 'class-breaks') return inferred
    if (cached.template === 'color-size' && rt !== 'class-breaks') return inferred
    if (cached.template === 'unique-size' && rt !== 'unique-value') return inferred
    if (cached.template === 'dot-density' && rt !== 'dot-density') return inferred
    if (cached.valueExpression) {
      if (!item.renderer || (item.renderer.type !== 'unique-value' && item.renderer.type !== 'class-breaks') || item.renderer.valueExpression !== cached.valueExpression) {
        return inferred
      }
    }
    if (
      cached.field &&
      !cached.valueExpression &&
      (item.renderer?.type === 'unique-value' || item.renderer?.type === 'class-breaks' || item.renderer?.type === 'dot-density') &&
      item.renderer.field !== cached.field
    ) {
      return inferred
    }
    return cached
  }

  const updateDescriptorFields = (id: string, patch: Partial<GeoLayerDescriptor>) => {
    setDescriptors(previous => previous.map(d => (d.id === id ? { ...d, ...patch } : d)))
  }

  const updateRendererFields = (id: string, patch: Record<string, unknown>) => {
    setDescriptors(previous =>
      previous.map(d => (d.id === id && d.renderer ? { ...d, renderer: { ...d.renderer, ...patch } as GeoRendererSpec } : d)),
    )
  }

  const patchSmartParamsFor = (item: GeoLayerDescriptor, patch: Record<string, unknown>, isLine: boolean, geometry: FeatureSmartGeometry | 'line') => {
    if (isLine) setLineSmartState(previous => ({ ...previous, [item.id]: { ...lineParamsFor(item), ...patch } }))
    else setFeatureSmartState(previous => ({ ...previous, [item.id]: { ...featureParamsFor(item, geometry as FeatureSmartGeometry), ...patch } }))
  }

  /** 应用线智能制图参数：采样值已缓存时同步纯函数重算，否则查询一次字段或 Arcade 表达式样本（含手动断点校验）。 */
  const runLineSmart = (item: GeoLayerDescriptor, next: LineSmartParams) => {
    // field 与 valueExpression 严格互斥：表达式存在时不携带 field，反之清除表达式字段。
    const cleanParams: LineSmartParams = next.valueExpression?.trim()
      ? { ...next, valueExpression: next.valueExpression.trim(), field: undefined, normalizationField: undefined }
      : { ...next, field: next.field || undefined, valueExpression: undefined, valueExpressionTitle: undefined }
    const effNorm = cleanParams.valueExpression ? undefined : effectiveNormalizationField(cleanParams.template, cleanParams.normalizationField)
    const effectiveParams: LineSmartParams = { ...cleanParams, normalizationField: effNorm }
    setLineSmartState(previous => ({ ...previous, [item.id]: effectiveParams }))
    const clearManualError = () =>
      setManualBreakErrors(previous => {
        if (!(item.id in previous)) return previous
        const nextMap = { ...previous }
        delete nextMap[item.id]
        return nextMap
      })
    if (next.template === 'dot-density' && !effectiveParams.field?.trim()) {
      clearManualError()
      setNotice('点密度模板需要指定数值字段（field），当前未提供可用字段，已保持当前样式不变')
      return
    }
    const hasTarget = Boolean(effectiveParams.field || effectiveParams.valueExpression)
    if (
      next.template === 'location' ||
      next.template === 'heatmap' ||
      !hasTarget
    ) {
      clearManualError()
      applyLineRendererSpec(
        item.id,
        computeSmartSpecFromSample({
          geometry: 'line',
          field: effectiveParams.valueExpression ? undefined : effectiveParams.field,
          valueExpression: effectiveParams.valueExpression,
          rawValues: [],
          params: effectiveParams,
          existing: item.renderer,
        }),
      )
      return
    }
    const layer = layersRef.current.get(item.id)?.layer
    const sampleKey = smartSampleCacheKey(item.id, effectiveParams.field ?? '', effNorm, effectiveParams.valueExpression)
    const needsSecondary = Boolean(next.secondaryField) && (next.template === 'color-size' || next.template === 'unique-size')
    let secondarySamplesForBuild: unknown[] | undefined = next.secondarySamples
    const applyWithValues = (values: unknown[]): boolean => {
      let paramsForBuild = secondarySamplesForBuild !== undefined ? { ...effectiveParams, secondarySamples: secondarySamplesForBuild } : effectiveParams
      if (effectiveParams.method === 'manual' && effectiveParams.manualBreaks === undefined) {
        const derived = computeLineBreaks(values, effectiveParams.classes ?? DEFAULT_CLASSES, 'equal-interval')
          .slice(0, -1)
          .map(b => b.max)
        paramsForBuild = { ...paramsForBuild, manualBreaks: derived }
        setLineSmartState(previous => ({ ...previous, [item.id]: paramsForBuild }))
      }
      if (paramsForBuild.method === 'manual') {
        const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        if (!nums.length) {
          setManualBreakErrors(previous => ({ ...previous, [item.id]: '手动分级样本为空，当前样式未修改' }))
          return false
        }
        const minV = Math.min(...nums)
        const maxV = Math.max(...nums)
        if (minV !== maxV) {
          const msg = validateManualBreaks(paramsForBuild.manualBreaks, minV, maxV)
          if (msg) {
            setManualBreakErrors(previous => ({ ...previous, [item.id]: msg }))
            return false
          }
        }
      }
      clearManualError()
      applyLineRendererSpec(
        item.id,
        computeSmartSpecFromSample({
          geometry: 'line',
          field: effectiveParams.valueExpression ? undefined : effectiveParams.field,
          valueExpression: effectiveParams.valueExpression,
          rawValues: values,
          params: paramsForBuild,
          existing: item.renderer,
        }),
      )
      return true
    }

    const cachedValues = lineSmartSamplesRef.current.get(sampleKey)
    if (cachedValues && (!needsSecondary || secondarySamplesForBuild !== undefined)) {
      applyWithValues(cachedValues)
      return
    }
    if (!layer) {
      setError('图层尚未加载完成，暂时无法生成智能制图样式')
      return
    }
    const seq = (lineSmartSeqRef.current[item.id] ?? 0) + 1
    lineSmartSeqRef.current[item.id] = seq
    setLineSmartLoading(previous => ({ ...previous, [item.id]: true }))
    const primaryPromise: Promise<unknown[]> = effectiveParams.valueExpression
      ? sampleArcadeExpressionValues(layer, effectiveParams.valueExpression, arcgisRef.current?.arcade).then(r => r.values)
      : queryLineFieldValues(layer, effectiveParams.field ?? '', effNorm)
    const secondaryPromise: Promise<unknown[] | undefined> = needsSecondary && next.secondaryField
      ? (secondarySamplesForBuild ? Promise.resolve(secondarySamplesForBuild) : queryLineFieldValues(layer, next.secondaryField))
      : Promise.resolve(undefined)
    Promise.all([primaryPromise, secondaryPromise])
      .then(([values, secValues]) => {
        lineSmartSamplesRef.current.set(sampleKey, values)
        secondarySamplesForBuild = secValues ?? secondarySamplesForBuild
        if (lineSmartSeqRef.current[item.id] !== seq) return
        applyWithValues(values)
      })
      .catch(err => {
        if (lineSmartSeqRef.current[item.id] !== seq) return
        const label = effectiveParams.valueExpression ? `表达式「${effectiveParams.valueExpression}」` : `字段「${effectiveParams.field}」`
        setError(`智能制图读取${label}失败：${err instanceof Error ? err.message : String(err)}`)
      })
      .finally(() => {
        if (lineSmartSeqRef.current[item.id] !== seq) return
        setLineSmartLoading(previous => ({ ...previous, [item.id]: false }))
      })
  }

  const hexInputColor = (value: string | undefined, fallback: string): string => {
    if (value && /^#[0-9a-f]{6}$/i.test(value)) return value
    if (value && /^#[0-9a-f]{3}$/i.test(value)) {
      return '#' + value.slice(1).split('').map(ch => ch + ch).join('')
    }
    return fallback
  }

  /** 点/面智能制图参数与当前 renderer 一致性校验。 */
  const featureParamsFor = (item: GeoLayerDescriptor, geometry: FeatureSmartGeometry): FeatureSmartParams => {
    const cached = featureSmartState[item.id]
    const inferred = inferFeatureSmartParams(geometry, item.renderer)
    const rt = item.renderer?.type
    if (rt === 'heatmap' || cached?.template === 'heatmap') return inferred
    if (!cached) return inferred
    if (cached.template === 'location' && (rt === 'simple' || rt === undefined)) return inferred
    if (cached.template === 'unique' && rt !== 'unique-value') return inferred
    if ((cached.template === 'color' || cached.template === 'size') && rt !== 'class-breaks') return inferred
    if (cached.template === 'color-size' && rt !== 'class-breaks') return inferred
    if (cached.template === 'unique-size' && rt !== 'unique-value') return inferred
    if (cached.template === 'dot-density' && rt !== 'dot-density') return inferred
    if (geometry === 'polygon' && (cached.template === 'size')) return inferred
    if (cached.valueExpression) {
      if (!item.renderer || (item.renderer.type !== 'unique-value' && item.renderer.type !== 'class-breaks') || item.renderer.valueExpression !== cached.valueExpression) {
        return inferred
      }
    }
    if (
      cached.field &&
      !cached.valueExpression &&
      (item.renderer?.type === 'unique-value' || item.renderer?.type === 'class-breaks' || item.renderer?.type === 'dot-density') &&
      item.renderer.field !== cached.field
    ) {
      return inferred
    }
    return cached
  }

  /** 应用点/面智能制图参数：与 runLineSmart 同一采样键、表达式互斥、归一化与手动断点校验语义。 */
  const runFeatureSmart = (item: GeoLayerDescriptor, geometry: FeatureSmartGeometry, next: FeatureSmartParams) => {
    const cleanParams: FeatureSmartParams = next.valueExpression?.trim()
      ? { ...next, valueExpression: next.valueExpression.trim(), field: undefined, normalizationField: undefined }
      : { ...next, field: next.field || undefined, valueExpression: undefined, valueExpressionTitle: undefined }
    const effNorm = cleanParams.valueExpression ? undefined : effectiveNormalizationField(cleanParams.template, cleanParams.normalizationField)
    const effectiveParams: FeatureSmartParams = { ...cleanParams, normalizationField: effNorm }
    setFeatureSmartState(previous => ({ ...previous, [item.id]: effectiveParams }))
    const clearManualError = () =>
      setManualBreakErrors(previous => {
        if (!(item.id in previous)) return previous
        const nextMap = { ...previous }
        delete nextMap[item.id]
        return nextMap
      })
    if (next.template === 'heatmap') {
      clearManualError()
      applyLineRendererSpec(
        item.id,
        computeSmartSpecFromSample({
          geometry,
          field: effectiveParams.field,
          valueExpression: undefined,
          rawValues: [],
          params: geometry === 'point' ? effectiveParams : { ...effectiveParams, template: 'location' },
          existing: item.renderer,
        }),
      )
      return
    }
    if (next.template === 'dot-density' && !effectiveParams.field?.trim()) {
      clearManualError()
      setNotice('点密度模板需要指定数值字段（field），当前未提供可用字段，已保持当前样式不变')
      return
    }
    const hasTarget = Boolean(effectiveParams.field || effectiveParams.valueExpression)
    if (
      next.template === 'location' ||
      !hasTarget ||
      (geometry === 'polygon' && next.template === 'size')
    ) {
      clearManualError()
      applyLineRendererSpec(
        item.id,
        computeSmartSpecFromSample({
          geometry,
          field: effectiveParams.valueExpression ? undefined : effectiveParams.field,
          valueExpression: effectiveParams.valueExpression,
          rawValues: [],
          params: effectiveParams,
          existing: item.renderer,
        }),
      )
      return
    }
    const layer = layersRef.current.get(item.id)?.layer
    const sampleKey = smartSampleCacheKey(item.id, effectiveParams.field ?? '', effNorm, effectiveParams.valueExpression)
    const needsSecondary = Boolean(next.secondaryField) && (next.template === 'color-size' || next.template === 'unique-size')
    let secondarySamplesForBuild: unknown[] | undefined = next.secondarySamples
    const applyWithValues = (values: unknown[]): boolean => {
      let paramsForBuild = secondarySamplesForBuild !== undefined ? { ...effectiveParams, secondarySamples: secondarySamplesForBuild } : effectiveParams
      if (effectiveParams.method === 'manual' && effectiveParams.manualBreaks === undefined) {
        const derived = computeLineBreaks(values, effectiveParams.classes ?? DEFAULT_CLASSES, 'equal-interval')
          .slice(0, -1)
          .map(b => b.max)
        paramsForBuild = { ...paramsForBuild, manualBreaks: derived }
        setFeatureSmartState(previous => ({ ...previous, [item.id]: paramsForBuild }))
      }
      if (paramsForBuild.method === 'manual') {
        const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        if (!nums.length) {
          setManualBreakErrors(previous => ({ ...previous, [item.id]: '手动分级样本为空，当前样式未修改' }))
          return false
        }
        const minV = Math.min(...nums)
        const maxV = Math.max(...nums)
        if (minV !== maxV) {
          const msg = validateManualBreaks(paramsForBuild.manualBreaks, minV, maxV)
          if (msg) {
            setManualBreakErrors(previous => ({ ...previous, [item.id]: msg }))
            return false
          }
        }
      }
      clearManualError()
      applyLineRendererSpec(
        item.id,
        computeSmartSpecFromSample({
          geometry,
          field: effectiveParams.valueExpression ? undefined : effectiveParams.field,
          valueExpression: effectiveParams.valueExpression,
          rawValues: values,
          params: paramsForBuild,
          existing: item.renderer,
        }),
      )
      return true
    }

    const cachedValues = lineSmartSamplesRef.current.get(sampleKey)
    if (cachedValues && (!needsSecondary || secondarySamplesForBuild !== undefined)) {
      applyWithValues(cachedValues)
      return
    }
    if (!layer) {
      setError('图层尚未加载完成，暂时无法生成智能制图样式')
      return
    }
    const seq = (lineSmartSeqRef.current[item.id] ?? 0) + 1
    lineSmartSeqRef.current[item.id] = seq
    setLineSmartLoading(previous => ({ ...previous, [item.id]: true }))
    const primaryPromise: Promise<unknown[]> = effectiveParams.valueExpression
      ? sampleArcadeExpressionValues(layer, effectiveParams.valueExpression, arcgisRef.current?.arcade).then(r => r.values)
      : queryLineFieldValues(layer, effectiveParams.field ?? '', effNorm)
    const secondaryPromise: Promise<unknown[] | undefined> = needsSecondary && next.secondaryField
      ? (secondarySamplesForBuild ? Promise.resolve(secondarySamplesForBuild) : queryLineFieldValues(layer, next.secondaryField))
      : Promise.resolve(undefined)
    Promise.all([primaryPromise, secondaryPromise])
      .then(([values, secValues]) => {
        lineSmartSamplesRef.current.set(sampleKey, values)
        secondarySamplesForBuild = secValues ?? secondarySamplesForBuild
        if (lineSmartSeqRef.current[item.id] !== seq) return
        applyWithValues(values)
      })
      .catch(err => {
        if (lineSmartSeqRef.current[item.id] !== seq) return
        const label = effectiveParams.valueExpression ? `表达式「${effectiveParams.valueExpression}」` : `字段「${effectiveParams.field}」`
        setError(`智能制图读取${label}失败：${err instanceof Error ? err.message : String(err)}`)
      })
      .finally(() => {
        if (lineSmartSeqRef.current[item.id] !== seq) return
        setLineSmartLoading(previous => ({ ...previous, [item.id]: false }))
      })
  }

  const previewBreaks = [0, 1, 2, 3].map(i => ({ min: i * 25, max: (i + 1) * 25 }))
  const previewDomain = { min: 0, max: 100, mean: 50, stdDev: 20 }

  /** 主题下拉（6 个 GeoScene 中文主题名；旧 low-to-high / diverging 当前生效时保留兼容选项）。 */
  const smartThemeSelectRow = (
    item: GeoLayerDescriptor,
    params: LineSmartParams | FeatureSmartParams,
    onPatch: (patch: any) => void,
    disabled: boolean,
    key: string,
  ) => {
    const current = params.theme ?? 'high-to-low'
    const legacy = current === 'low-to-high' || current === 'diverging' ? current : null
    const currentOpt = NUMERIC_THEME_OPTIONS.find(o => o.value === current)
    return createElement(
      'div',
      { className: 'dsh-geo-cim-field', key, style: { flexDirection: 'column', alignItems: 'stretch', gap: 4 } },
      createElement(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        createElement('span', { className: 'dsh-geo-cim-field-label' }, '主题'),
        createElement(
          'div',
          { className: 'dsh-geo-cim-field-ctl' },
          createElement(
            'select',
            {
              className: 'dsh-geo-input dsh-geo-cim-select',
              value: current,
              disabled,
              title: currentOpt?.hint ?? (legacy === 'diverging' ? '兼容旧冷暖发散主题' : legacy === 'low-to-high' ? '兼容旧低到高主题' : '选择数值主题'),
              'aria-label': '数值主题',
              onChange: (e: { target: { value: string } }) => {
                const v = e.target.value as LineSmartTheme
                onPatch({ theme: v, themeAnchor: v === 'high-to-low' ? undefined : params.themeAnchor })
              },
            },
            ...NUMERIC_THEME_OPTIONS.map(o => createElement('option', { key: o.value, value: o.value, title: o.hint }, o.label)),
            legacy === 'low-to-high' ? createElement('option', { key: 'low-to-high', value: 'low-to-high', title: '兼容旧主题：低到高' }, '低到高（旧主题兼容）') : null,
            legacy === 'diverging' ? createElement('option', { key: 'diverging', value: 'diverging', title: '兼容旧主题：冷暖发散' }, '冷暖发散（旧主题兼容）') : null,
          ),
        ),
      ),
      currentOpt ? createElement('p', { className: 'dsh-geo-ls-hint', style: { paddingLeft: 2 } }, currentOpt.hint) : null,
    )
  }

  const smartNumRow = (
    key: string,
    label: string,
    value: number,
    opts: { min: number; max: number; step: number; unit?: string; title?: string },
    onChange: (v: number) => void,
    disabled: boolean,
  ) =>
    createElement(
      'div',
      { className: 'dsh-geo-cim-field', key },
      createElement('span', { className: 'dsh-geo-cim-field-label' }, label),
      createElement(
        'div',
        { className: 'dsh-geo-cim-field-ctl' },
        createElement('input', {
          type: 'range',
          className: 'dsh-geo-cim-range',
          value: String(value),
          min: opts.min,
          max: opts.max,
          step: opts.step,
          disabled,
          title: opts.title ?? label,
          onChange: (e: { target: { value: string } }) => onChange(Number(e.target.value)),
        }),
        createElement(CimNumberField, {
          value,
          min: opts.min,
          max: opts.max,
          step: opts.step,
          unit: opts.unit,
          title: opts.title ?? label,
          disabled,
          onChange,
        }),
      ),
    )

  const smartNumRowBound = (
    sliderDisabled: boolean,
    _numberDisabled: boolean,
  ) => (
    key: string,
    label: string,
    value: number,
    opts: { min: number; max: number; step: number; unit?: string; title?: string },
    onChange: (v: number) => void,
  ) => smartNumRow(key, label, value, opts, onChange, sliderDisabled)

  const smartSelectRow = (
    key: string,
    label: string,
    value: string,
    options: Array<{ value: string; label: string }>,
    onChange: (v: string) => void,
    disabled: boolean,
  ) =>
    createElement(
      'div',
      { className: 'dsh-geo-cim-field', key },
      createElement('span', { className: 'dsh-geo-cim-field-label' }, label),
      createElement(
        'div',
        { className: 'dsh-geo-cim-field-ctl' },
        createElement(
          'select',
          {
            className: 'dsh-geo-input dsh-geo-cim-select',
            value,
            disabled,
            title: label,
            onChange: (e: { target: { value: string } }) => onChange(e.target.value),
          },
          ...options.map(opt => createElement('option', { key: opt.value, value: opt.value }, opt.label)),
        ),
      ),
    )

  const smartColorRow = (key: string, label: string, value: string, onPick: (v: string) => void, disabled: boolean) =>
    createElement(
      'div',
      { className: 'dsh-geo-cim-field', key },
      createElement('span', { className: 'dsh-geo-cim-field-label' }, label),
      createElement(
        'div',
        { className: 'dsh-geo-cim-field-ctl dsh-geo-ls-color-ctl' },
        createElement('span', { className: 'dsh-geo-cim-hex' }, value.toUpperCase()),
        createElement(ColorPickerField, { color: hexInputColor(value, '#0f766e'), disabled, title: label, onChange: onPick }),
      ),
    )

  /** 当前色带预览 + 图库入口 + 翻转按钮（翻转与直方图双向同步 reverseRamp）。 */
  const rampToolbarRow = (
    item: GeoLayerDescriptor,
    params: LineSmartParams | FeatureSmartParams,
    onPatch: (patch: any) => void,
    disabled: boolean,
    key: string,
  ) => {
    const colors = themeColorsForBreaks(previewBreaks, params, previewDomain)
    return createElement(
      'div',
      { key, style: { display: 'flex', alignItems: 'center', gap: 6 } },
      createElement('div', {
        style: { flex: 1, height: 16, borderRadius: 3, border: '1px solid var(--geo-border)', background: `linear-gradient(90deg, ${colors.join(',')})` },
        title: `当前色带预览${params.reverseRamp ? '（已翻转）' : ''}`,
      }),
      createElement('button', {
        type: 'button',
        className: `dsh-geo-mini${params.reverseRamp ? ' is-active' : ''}`,
        style: {
          fontSize: 11,
          padding: '2px 6px',
          borderColor: params.reverseRamp ? 'var(--glb-accent, #0f766e)' : undefined,
          color: params.reverseRamp ? 'var(--glb-accent, #0f766e)' : undefined,
        },
        disabled,
        'aria-pressed': Boolean(params.reverseRamp),
        title: '翻转色带颜色（作用到分级颜色与直方图）',
        onClick: () => onPatch({ reverseRamp: !params.reverseRamp }),
      }, '⇅ 翻转'),
    )
  }

  /** 内联平铺滚动色带/色板选择（替代原弹框图库）。 */
  const inlineColorRampGallery = (
    params: LineSmartParams | FeatureSmartParams,
    mode: 'color' | 'palette',
    patchParams: (patch: any) => void,
    key: string,
  ) =>
    createElement(ColorRampGallery, {
      key,
      mode,
      selectedId: mode === 'color' ? params.rampId : params.paletteId,
      reverseRamp: Boolean(params.reverseRamp),
      onSchemeChange: mode === 'palette'
        ? (scheme: 'continuous' | 'discrete') => {
            const current = params.paletteId ? getColorRamp(params.paletteId) : undefined
            const matches = Boolean(current && (scheme === 'discrete' ? current.type === 'qualitative' : current.type !== 'qualitative'))
            const next = matches ? current : getColorRamp(scheme === 'discrete' ? 'smart' : 'blue')
            patchParams({
              paletteMode: scheme,
              ...(next && !matches ? { paletteId: next.id, paletteColors: next.colors, valueColors: undefined } : {}),
            })
          }
        : undefined,
      onSelect: ramp => {
        if (mode === 'color') {
          const nextTheme = params.theme === 'diverging'
            ? (ramp.type === 'diverging' ? 'above-below' : 'high-to-low')
            : params.theme
          patchParams({ rampId: ramp.id, theme: nextTheme })
        } else {
          const scheme = ramp.type === 'qualitative' ? 'discrete' : 'continuous'
          patchParams({ paletteId: ramp.id, paletteColors: ramp.colors, paletteMode: scheme, valueColors: undefined })
        }
      },
      onFlipRamp: mode === 'color' ? () => patchParams({ reverseRamp: !params.reverseRamp }) : undefined,
    })

  /** 展开当前图层的内联符号样式参数并平滑滚动到参数编辑区。 */
  const openAndScrollSymbolStyleParams = (layerId: string) => {
    setSymbolStyleParamsOpen(previous => ({ ...previous, [layerId]: true }))
    setCimBlocksOpen({ stroke: true, marker: true, fill: true })
    setLineSmartOptsOpen(true)
    const runScroll = () => {
      const el = styleParamsRefs.current.get(layerId)
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
    if (typeof setTimeout === 'function') setTimeout(runScroll, 40)
  }

  const themeAnchorControls = (
    params: LineSmartParams | FeatureSmartParams,
    sampleNumbers: number[],
    onPatch: (patch: any) => void,
    disabled: boolean,
  ): any[] => {
    if (!themeUsesAnchor(params.theme)) return []
    const stats = numericStatsOf(sampleNumbers)
    const minV = stats ? stats.min : 0
    const maxV = stats ? stats.max : 100
    const span = Math.max(1e-6, maxV - minV)
    const anchor = params.themeAnchor ?? stats?.mean ?? (minV + maxV) / 2
    const out = [
      smartNumRow('theme-anchor', '参考值', Number(anchor.toFixed(4)), { min: minV, max: maxV, step: span / 100, title: '主题参考值（默认样本均值）' }, v => onPatch({ themeAnchor: v }), disabled),
    ]
    if (params.theme === 'center') {
      const bw = params.themeBandWidth ?? 0.5 * (stats?.stdDev ?? span / 8)
      out.push(smartNumRow('theme-band', '半宽范围', Number(bw.toFixed(4)), { min: 0, max: span * 2, step: span / 200, title: 'center 主题高亮半宽（默认 0.5×标准差）' }, v => onPatch({ themeBandWidth: Math.max(0, v) }), disabled))
    }
    return out
  }

  const initialManualCuts = (item: GeoLayerDescriptor, values: unknown[], classes: number): number[] => {
    if (item.renderer?.type === 'class-breaks' && item.renderer.field) {
      const infos = item.renderer.classBreakInfos ?? []
      if (infos.length > 1) return infos.slice(0, -1).map(i => i.max)
    }
    return computeLineBreaks(values, classes, 'equal-interval').slice(0, -1).map(b => b.max)
  }

  /** 分级方法、标准差倍数与手动断点输入（按需求去掉分级数、分类值取整与划分依据控件）。 */
  const classificationCoreControls = (
    item: GeoLayerDescriptor,
    params: LineSmartParams | FeatureSmartParams,
    onPatch: (patch: any) => void,
    disabled: boolean,
    rawSampleValues: unknown[],
    labelPrefix: string,
  ): any[] => {
    const method = params.method ?? 'natural-breaks'
    const numericSample = rawSampleValues.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    const cls = clampClasses(params.classes)
    const out: any[] = [
      smartSelectRow(
        `${labelPrefix}-method`,
        '分级方法',
        method,
        SMART_CLASSIFY_METHOD_OPTIONS.map(o => ({ value: o.value, label: o.label })),
        v => {
          const nextMethod = v as LineSmartMethod
          if (nextMethod === 'manual') {
            const cuts = initialManualCuts(item, rawSampleValues, cls)
            setManualBreakDrafts(prev => {
              const nextDrafts = { ...prev }
              delete nextDrafts[item.id]
              return nextDrafts
            })
            onPatch({ method: 'manual', manualBreaks: cuts })
          } else {
            onPatch({ method: nextMethod })
          }
        },
        disabled,
      ),
    ]
    if (method === 'std-dev') {
      out.push(smartSelectRow(
        `${labelPrefix}-std-mult`,
        '标准差倍数',
        String(params.stdDevMultiplier ?? 1),
        [{ value: '0.5', label: '0.5 × σ' }, { value: '1', label: '1 × σ（默认）' }, { value: '2', label: '2 × σ' }],
        v => onPatch({ stdDevMultiplier: Number(v) }),
        disabled,
      ))
    }
    if (method === 'manual') {
      const draft = manualBreakDrafts[item.id] ?? (params.manualBreaks ?? []).join(', ')
      const errorText = manualBreakErrors[item.id]
      out.push(createElement(
        'div',
        { key: `${labelPrefix}-manual-box`, style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 0' } },
        createElement('span', { className: 'dsh-geo-cim-field-label', style: { width: 'auto' } }, '手动断点（逗号或空格分隔，严格递增）'),
        createElement('textarea', {
          className: 'dsh-geo-input',
          value: draft,
          rows: 2,
          disabled,
          placeholder: '例如：10, 50, 100（可含首尾 min/max）',
          'aria-label': '手动分级断点',
          style: { width: '100%', fontSize: 11, resize: 'vertical', boxSizing: 'border-box' },
          onChange: (e: { target: { value: string } }) => {
            const text = e.target.value
            setManualBreakDrafts(prev => ({ ...prev, [item.id]: text }))
            const tokens = text.split(/[\s,，;；]+/).map(s => s.trim()).filter(Boolean)
            const parsed = tokens.map(t => Number(t))
            const minV = numericSample.length ? Math.min(...numericSample) : Number.NaN
            const maxV = numericSample.length ? Math.max(...numericSample) : Number.NaN
            const err = !numericSample.length
              ? '样本尚未加载完成，当前样式未修改'
              : minV === maxV
                ? '样本最大值与最小值相等，无需手动断点'
                : validateManualBreaks(parsed, minV, maxV)
            if (err) {
              setManualBreakErrors(prev => ({ ...prev, [item.id]: err }))
            } else {
              setManualBreakErrors(prev => {
                const nextErr = { ...prev }
                delete nextErr[item.id]
                return nextErr
              })
              onPatch({ method: 'manual', manualBreaks: parsed })
            }
          },
        }),
        errorText
          ? createElement('span', { role: 'alert', style: { fontSize: 11, color: '#dc2626', lineHeight: 1.4 } }, errorText)
          : createElement('span', { className: 'dsh-geo-ls-hint' }, '修改实时生效；输入非法（乱序、NaN、超界）时保留当前生效样式。'),
      ))
    }
    return out
  }

  /** 分级色块列表：点击色块在该行下方展开内联修改样式面板（颜色 + 共用符号样式参数）。 */
  const breakSwatchListControls = (item: GeoLayerDescriptor, keyPrefix: string): any[] => {
    const r = item.renderer?.type === 'class-breaks' ? item.renderer : null
    const infos = r?.classBreakInfos ?? []
    if (!r || infos.length === 0) return []
    const fmt = (n: number) => (Number.isFinite(n) ? Number(n.toFixed(3)) : n)
    const applyBreakColor = (index: number, color: string) => {
      const cur = item.renderer?.type === 'class-breaks' ? item.renderer : null
      if (!cur?.classBreakInfos) return
      const next = cur.classBreakInfos.map((b, i) => (i === index ? { ...b, color } : b))
      applyLineRendererSpec(item.id, { ...cur, unifiedColor: undefined, classBreakInfos: next })
    }
    return [
      createElement(
        'div',
        { className: 'dsh-geo-cb-swatch-list', key: `${keyPrefix}-cb-swatches` },
        createElement('span', { className: 'dsh-geo-cim-field-label', style: { width: 'auto' } }, '分级色块（点击色块在下方修改颜色与符号参数）'),
        ...infos.map((info, index) => {
          const swKey = `${item.id}:cb:${index}`
          const active = activeSwatchEditor === swKey
          const label = info.label ?? `${fmt(info.min)} - ${fmt(info.max)}`
          return createElement(
            'div',
            { className: 'dsh-geo-uv-item', key: `${swKey}-${index}` },
            createElement(
              'div',
              { className: 'dsh-geo-cb-swatch-row' },
              createElement('button', {
                type: 'button',
                className: `dsh-geo-inline-swatch-btn${active ? ' is-active' : ''}`,
                style: { background: info.color },
                title: `点击修改分级「${label}」的颜色与样式`,
                'aria-label': `分级色块 ${label}`,
                'aria-expanded': active,
                onClick: () => setActiveSwatchEditor(prev => (prev === swKey ? null : swKey)),
              }),
              createElement('span', { className: 'dsh-geo-cb-swatch-label', title: label }, label),
              createElement('span', { className: 'dsh-geo-cb-swatch-hex' }, info.color.toUpperCase()),
            ),
            active
              ? renderStyleEditor(item, {
                  color: info.color,
                  onPickColor: c => applyBreakColor(index, c),
                  title: label,
                  onClose: () => setActiveSwatchEditor(null),
                  classTarget: { kind: 'break', index },
                })
              : null,
          )
        }),
      ),
    ]
  }

  const histogramControl = (
    item: GeoLayerDescriptor,
    params: LineSmartParams | FeatureSmartParams,
    isLine: boolean,
    geometry: FeatureSmartGeometry | undefined,
    rawSampleValues: unknown[],
    onPatch: (patch: any) => void,
    key: string,
  ) => {
    const infos = item.renderer?.type === 'class-breaks' && item.renderer.field === params.field ? item.renderer.classBreakInfos ?? [] : []
    const numbers = rawSampleValues.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    const fallbackMin = numbers.length ? Math.min(...numbers) : infos[0]?.min ?? 0
    const fallbackMax = numbers.length ? Math.max(...numbers) : infos[infos.length - 1]?.max ?? 1
    const lo = infos[0] ? Math.min(infos[0].min, infos[0].max) : fallbackMin
    const hi = infos.length ? infos[infos.length - 1]!.max : fallbackMax
    const selectedThemeRamp =
      params.theme === 'above-below'
        ? (getColorRamp(params.rampId)?.type === 'diverging' ? getColorRamp(params.rampId)!.colors : DIVERGING_RAMP_COLORS)
        : (getColorRamp(params.rampId)?.type !== 'qualitative' ? getColorRamp(params.rampId)?.colors : undefined)
    const baseRampColors = params.theme === 'diverging' ? DIVERGING_RAMP_COLORS : selectedThemeRamp
    const stats = numericStatsOf(numbers)
    return createElement(StyleHistogram, {
      key,
      values: numbers,
      min: lo > fallbackMin || hi < fallbackMax ? lo : fallbackMin,
      max: lo > fallbackMin || hi < fallbackMax ? hi : fallbackMax,
      anchor: params.themeAnchor ?? stats?.mean ?? (fallbackMin + fallbackMax) / 2,
      showAnchor: themeUsesAnchor(params.theme),
      rampColors: baseRampColors,
      rampId: params.rampId,
      reverseRamp: Boolean(params.reverseRamp),
      onChangeRange: (nextMin: number, nextMax: number) => {
        if (item.renderer?.type !== 'class-breaks') return
        // 始终从未裁剪的完整分级出发裁剪，避免对已裁剪结果二次叠加形成单边棘轮。
        // __histogramBaseSpec 为非枚举属性，不影响 JSON.stringify/renderSig/deepEqual；其它参数重算会生成新 renderer 对象自然失效。
        const current = item.renderer as GeoRendererSpec & { __histogramBaseSpec?: GeoRendererSpec }
        const fullSpec =
          current.__histogramBaseSpec && current.__histogramBaseSpec.type === 'class-breaks'
            ? current.__histogramBaseSpec
            : item.renderer
        const cropped = applyClassBreaksRange(fullSpec, nextMin, nextMax)
        if (cropped !== fullSpec) {
          Object.defineProperty(cropped, '__histogramBaseSpec', { value: fullSpec, enumerable: false, configurable: true })
        }
        applyLineRendererSpec(item.id, cropped)
      },
      onResetRange: () => {
        const validNums = rawSampleValues.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        if (validNums.length > 0) {
          const nextSpec = computeSmartSpecFromSample({
            geometry: isLine ? 'line' : geometry ?? 'point',
            field: params.field,
            rawValues: rawSampleValues,
            params: { ...params, template: 'color' },
            existing: item.renderer,
          })
          if (nextSpec.type === 'class-breaks') applyLineRendererSpec(item.id, nextSpec)
          return
        }
        // 刷新/重开面板后内存样本缓存为空：绝不用空样本把分级覆盖成 simple；走既有抽样入口重查恢复完整分级。
        if (typeof runLineSmart !== 'undefined' && typeof runFeatureSmart !== 'undefined' && params.field) {
          if (isLine) runLineSmart(item, { ...params, template: 'color' } as LineSmartParams)
          else runFeatureSmart(item, geometry ?? 'point', { ...params, template: 'color' } as FeatureSmartParams)
        }
      },
      onChangeAnchor: (v: number) => onPatch({ themeAnchor: v }),
      onFlipRamp: () => onPatch({ reverseRamp: !params.reverseRamp }),
    })
  }

  const legendControlsFor = (item: GeoLayerDescriptor): any[] => [
    createElement(
      'div',
      { className: 'dsh-geo-cim-field', key: 'legend-title-row' },
      createElement('span', { className: 'dsh-geo-cim-field-label' }, '图例标题'),
      createElement(
        'div',
        { className: 'dsh-geo-cim-field-ctl' },
        createElement('input', {
          type: 'text',
          className: 'dsh-geo-input dsh-geo-cim-select',
          value: item.legendTitle ?? '',
          placeholder: `${item.title ?? '图层'}（默认标题）`,
          title: '图例标题（留空回退图层名称或「图例」）',
          'aria-label': '图例标题',
          onChange: (e: { target: { value: string } }) => updateDescriptorFields(item.id, { legendTitle: e.target.value || undefined }),
        }),
      ),
    ),
    createElement(
      'label',
      { key: 'legend-visible-row', style: { display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, padding: '4px 0', cursor: 'pointer', color: 'var(--geo-fg)' } },
      createElement('input', {
        type: 'checkbox',
        checked: item.legendVisible === true,
        'aria-label': '在地图上显示图例',
        onChange: (e: { target: { checked: boolean } }) => updateDescriptorFields(item.id, { legendVisible: e.target.checked }),
      }),
      '在地图上显示图例',
      createElement('span', { style: { fontSize: 10, color: 'var(--geo-desc)' } }, item.legendVisible ? '' : '（默认关闭）'),
    ),
  ]

  const fallbackControlsFor = (item: GeoLayerDescriptor, isClassBreaks: boolean, disabled: boolean) => {
    const r = item.renderer
    if (r?.type !== 'unique-value' && r?.type !== 'class-breaks') return null
    return createElement(
      'details',
      { key: 'default-fallback-block', className: 'dsh-geo-cim-block', style: { marginTop: 4, padding: '4px 6px' } },
      createElement('summary', { style: { cursor: 'pointer', fontSize: 11.5, fontWeight: 600 } }, isClassBreaks ? '显示不含值或超出范围的要素' : '显示不含值的要素'),
      createElement(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 8 } },
        createElement(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, cursor: 'pointer' } },
          createElement('input', {
            type: 'checkbox',
            checked: r.showDefault !== false,
            disabled,
            onChange: (e: { target: { checked: boolean } }) => updateRendererFields(item.id, { showDefault: e.target.checked }),
          }),
          isClassBreaks ? '显示不含值或超出范围的要素' : '显示不含值的要素',
        ),
        smartColorRow('default-color', '兜底颜色', r.defaultColor ?? '#94a3b8', v => updateRendererFields(item.id, { defaultColor: v }), disabled),
        createElement(
          'div',
          { className: 'dsh-geo-cim-field' },
          createElement('span', { className: 'dsh-geo-cim-field-label' }, '标注'),
          createElement('div', { className: 'dsh-geo-cim-field-ctl' },
            createElement('input', {
              type: 'text',
              className: 'dsh-geo-input dsh-geo-cim-select',
              value: r.defaultLabel ?? '其他',
              disabled,
              'aria-label': '不含值标注',
              onChange: (e: { target: { value: string } }) => updateRendererFields(item.id, { defaultLabel: e.target.value }),
            }),
          ),
        ),
        createElement(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, cursor: 'pointer' } },
          createElement('input', {
            type: 'checkbox',
            checked: r.includeDefaultInLegend !== false,
            onChange: (e: { target: { checked: boolean } }) => updateRendererFields(item.id, { includeDefaultInLegend: e.target.checked }),
          }),
          '包含在图例中',
        ),
      ),
    )
  }

  const uniqueListAndFallback = (
    item: GeoLayerDescriptor,
    params: LineSmartParams | FeatureSmartParams,
    isLine: boolean,
    geometry: FeatureSmartGeometry | 'line',
    sampleVals: unknown[],
    patchParams: (patch: any) => void,
    keyPrefix: string,
  ): any[] => {
    const r = item.renderer?.type === 'unique-value' && item.renderer.field === params.field ? item.renderer : null
    const currentValues = r?.values ?? []
    const countOf = (value: string | number): number => {
      const target = String(value)
      return sampleVals.reduce<number>((sum, v) => (v !== null && v !== undefined && String(v) === target ? sum + 1 : sum), 0)
    }
    const totalDistinct = new Set(sampleVals.filter(v => v !== null && v !== undefined && v !== '').map(v => String(v))).size

    const writeValues = (nextValues: Array<{ value: string | number; color: string; label?: string }>, cachePatch: Record<string, unknown>, clearUnified = false) => {
      if (!r) return
      const fresh = item.renderer?.type === 'unique-value' ? item.renderer : r
      applyLineRendererSpec(item.id, { ...fresh, ...(clearUnified ? { unifiedColor: undefined } : {}), values: nextValues })
      patchSmartParamsFor(item, cachePatch, isLine, geometry)
    }

    const rows = currentValues.map((v, index) => {
      const hidden = isUniqueValueHidden(r?.hiddenValues, v.value)
      const move = (delta: -1 | 1) => {
        const target = index + delta
        if (target < 0 || target >= currentValues.length) return
        const next = [...currentValues]
        const tmp = next[index]!
        next[index] = next[target]!
        next[target] = tmp
        writeValues(next, {
          valueOrder: next.map(entry => entry.value),
          valueColors: Object.fromEntries(next.map(entry => [String(entry.value), entry.color])),
          valueLabels: { ...(params.valueLabels ?? {}), ...Object.fromEntries(next.map(entry => [String(entry.value), entry.label ?? String(entry.value)])) },
        })
      }
      const swKey = `${item.id}:uv:${uniqueValueKey(v.value)}`
      const swActive = activeSwatchEditor === swKey
      const applyColor = (color: string) => {
        const next = currentValues.map((entry, i) => (i === index ? { ...entry, color } : entry))
        writeValues(next, { valueColors: { ...(params.valueColors ?? {}), [String(v.value)]: color } }, true)
      }
      return createElement(
        'div',
        { className: 'dsh-geo-uv-item', key: `${uniqueValueKey(v.value)}-${index}` },
        createElement(
        'div',
        { className: 'dsh-geo-ls-uv-row', style: { flexWrap: 'wrap', gap: 4, opacity: hidden ? 0.6 : 1 } },
        createElement('input', {
          type: 'checkbox',
          checked: !hidden,
          disabled: !r,
          title: '取消勾选后该值不写入渲染器分类，归入「其他」兜底符号',
          'aria-label': `显示分类 ${String(v.value)}`,
          onChange: (e: { target: { checked: boolean } }) => {
            if (!r) return
            const nextHidden: Record<string, boolean> = { ...(r.hiddenValues ?? {}) }
            if (e.target.checked) delete nextHidden[uniqueValueKey(v.value)]
            else nextHidden[uniqueValueKey(v.value)] = true
            updateRendererFields(item.id, { hiddenValues: nextHidden })
            patchSmartParamsFor(item, { hiddenValues: nextHidden }, isLine, geometry)
          },
        }),
        createElement('button', {
          type: 'button',
          className: `dsh-geo-inline-swatch-btn dsh-geo-ls-uv-color-picker${swActive ? ' is-active' : ''}`,
          style: { background: v.color },
          title: `点击在下方修改「${v.label ?? v.value}」颜色与样式`,
          'aria-label': `修改色块 ${String(v.value)}`,
          'aria-expanded': swActive,
          onClick: () => setActiveSwatchEditor(prev => (prev === swKey ? null : swKey)),
        }),
        createElement('input', {
          type: 'text',
          className: 'dsh-geo-input dsh-geo-ls-uv-label',
          value: v.label ?? String(v.value),
          title: `类别原值：${String(v.value)}（可直接编辑图例标签）`,
          'aria-label': `分类标签 ${String(v.value)}`,
          style: { height: 22, fontSize: 11, padding: '1px 5px', minWidth: 60 },
          onChange: (e: { target: { value: string } }) => {
            const label = e.target.value
            const next = currentValues.map((entry, i) => (i === index ? { ...entry, label } : entry))
            writeValues(next, { valueLabels: { ...(params.valueLabels ?? {}), [String(v.value)]: label } })
          },
        }),
        createElement('span', { className: 'dsh-geo-ls-uv-count', title: `原值 ${String(v.value)} · 样本频次` }, `${String(v.value)}${countOf(v.value) > 0 ? ` (${countOf(v.value)})` : ''}`),
        createElement('button', {
          type: 'button',
          className: 'dsh-geo-icon-btn',
          disabled: index === 0,
          title: '上移该分类',
          'aria-label': `上移 ${String(v.value)}`,
          style: { padding: '0 3px', fontSize: 11 },
          onClick: () => move(-1),
        }, '↑'),
        createElement('button', {
          type: 'button',
          className: 'dsh-geo-icon-btn',
          disabled: index === currentValues.length - 1,
          title: '下移该分类',
          'aria-label': `下移 ${String(v.value)}`,
          style: { padding: '0 3px', fontSize: 11 },
          onClick: () => move(1),
        }, '↓'),
        ),
        swActive
          ? renderStyleEditor(item, {
              color: hexInputColor(v.color, '#0f766e'),
              onPickColor: applyColor,
              title: String(v.label ?? v.value),
              onClose: () => setActiveSwatchEditor(null),
              classTarget: { kind: 'unique', value: v.value },
            })
          : null,
      )
    })

    return [
      createElement(
        'div',
        { className: 'dsh-geo-cim-field', key: `${keyPrefix}-uv-list-wrap`, style: { alignItems: 'flex-start', flexDirection: 'column', gap: 4 } },
        createElement(
          'span',
          { className: 'dsh-geo-cim-field-label', style: { width: 'auto' } },
          `值列表（勾选显示 · 色块改色 · 标签可编辑 · 排序${totalDistinct > currentValues.length ? ` · 共 ${totalDistinct} 类，显示 ${currentValues.length} 类` : ''}）`,
        ),
        createElement(
          'div',
          { className: 'dsh-geo-ls-uv-list' },
          ...(rows.length ? rows : [createElement('span', { className: 'dsh-geo-style-empty', key: 'empty', style: { padding: 4 } }, '暂无分类值')]),
        ),
        createElement('p', { className: 'dsh-geo-ls-hint' }, '取消勾选后该值落入「其他」兜底符号（写入 UniqueValueRenderer.defaultSymbol）。'),
        createElement(
          'div',
          { className: 'dsh-geo-ls-uv-row', style: { width: '100%', borderTop: '1px dashed var(--geo-border)', paddingTop: 5, marginTop: 2 } },
          createElement(ColorPickerField, {
            color: hexInputColor(r?.defaultColor, '#94a3b8'),
            className: 'dsh-geo-ls-uv-color-picker',
            disabled: r?.showDefault === false,
            title: '其他（未匹配值）颜色',
            onChange: (value: string) => updateRendererFields(item.id, { defaultColor: value }),
          }),
          createElement('input', {
            type: 'text',
            className: 'dsh-geo-input dsh-geo-ls-uv-label',
            value: r?.defaultLabel ?? '其他',
            disabled: r?.showDefault === false,
            title: r?.showDefault === false ? '当前已关闭显示不含值的要素' : '其他（未匹配值）标注',
            'aria-label': '其他兜底标注',
            style: { height: 22, fontSize: 11, padding: '1px 5px' },
            onChange: (e: { target: { value: string } }) => updateRendererFields(item.id, { defaultLabel: e.target.value }),
          }),
          createElement('span', { className: 'dsh-geo-ls-uv-count' }, r?.showDefault === false ? '（已隐藏）' : '其他（未匹配值）'),
        ),
      ),
      fallbackControlsFor(item, false, false),
    ]
  }

  /** 线图层智能制图面板。 */
  /** 计算字段/表达式的属性类型（date 单独成类，表达式记为 expr 与数值模板同组推荐）。 */
  const attributeKindOfField = (layer: any, fieldName: string): AttributeKind => {
    if (layer) {
      const k = fieldMappingKindOf(layer, fieldName)
      if (k === 'numeric') return 'numeric'
      if (k === 'date') return 'date'
      return 'categorical'
    }
    return 'categorical'
  }

  /** 有序属性对应的属性类型数组（最多前 3 个，供模板推荐矩阵使用）。 */
  const attributeKindsForParams = (
    layer: any,
    params: { field?: string; valueExpression?: string; secondaryField?: string },
  ): AttributeKind[] => {
    const kinds: AttributeKind[] = []
    if (params.valueExpression?.trim()) kinds.push('expr')
    else if (params.field?.trim()) kinds.push(attributeKindOfField(layer, params.field))
    if (params.secondaryField?.trim() && kinds.length < 3) kinds.push(attributeKindOfField(layer, params.secondaryField))
    return kinds
  }
  /** 「智能制图」标题行：标题后带说明图标，中文介绍在悬停/聚焦时以浮动气泡显示（不再内联展开）。 */
  const renderSmartMappingHeader = (geometryLabel: string, loading: boolean, showHeatmapTip: boolean) =>
    createElement(
      'div',
      { className: 'dsh-geo-ls-head' },
      createElement(
        'span',
        { className: 'dsh-geo-ls-head-title' },
        createElement('span', null, '智能制图'),
        createElement(
          'span',
          {
            className: 'dsh-geo-ls-info-tip',
            tabIndex: 0,
            role: 'button',
            'aria-label': '智能制图说明',
          },
          createElement(
            'svg',
            { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': true },
            createElement('circle', { cx: 8, cy: 8, r: 6.3 }),
            createElement('line', { x1: 8, y1: 7.2, x2: 8, y2: 11.4, strokeLinecap: 'round' }),
            createElement('circle', { cx: 8, cy: 4.6, r: 0.9, fill: 'currentColor', stroke: 'none' }),
          ),
          createElement(
            'span',
            { className: 'dsh-geo-ls-info-bubble', role: 'tooltip' },
            `选择要映射的字段以获取更多${geometryLabel}样式；不选字段时使用单一符号。${showHeatmapTip ? '点图层也可在选字段后使用「热点图」按点密度渲染。' : ''}选择字段后下方显示推荐样式卡片与样式选项。`,
          ),
        ),
      ),
      loading ? createElement('span', { className: 'dsh-geo-ls-loading' }, '正在计算样式…') : null,
    )

  /** 双变量模板（颜色和大小 / 类型和大小）的第二属性与大小范围控件。 */
  const secondarySizeControls = (
    geometryKey: 'point' | 'line' | 'polygon',
    params: LineSmartParams | FeatureSmartParams,
    fieldOptions: Array<{ name: string; alias: string; numeric: boolean; kind?: string }>,
    patchParams: (patch: any) => void,
    disabled: boolean,
    prefix: string,
  ): any[] => {
    const numRow = smartNumRowBound(disabled, !disabled)
    const defaultRange: [number, number] = geometryKey === 'point' ? [6, 28] : [1, 10]
    const range: [number, number] = params.sizeRange ?? defaultRange
    const numericFields = fieldOptions.filter(f => f.numeric)
    const out: any[] = [
      smartSelectRow(
        `${prefix}-sec-field`,
        '大小字段',
        params.secondaryField ?? '',
        [
          { value: '', label: numericFields.length ? '选择第 2 属性（数值字段）' : '暂无其他数值字段' },
          ...numericFields.map(f => ({ value: f.name, label: `${f.alias}${f.alias !== f.name ? ` (${f.name})` : ''}` })),
        ],
        v => patchParams({ secondaryField: v || undefined, sizeMinValue: undefined, sizeMaxValue: undefined, secondarySamples: undefined }),
        disabled,
      ),
    ]
    if (geometryKey === 'polygon') {
      out.push(createElement('p', { key: `${prefix}-poly-note`, className: 'dsh-geo-ls-hint' }, '面图层按面积缩放大小易引起误读，仅映射颜色/分类；如需面要素密度可视化建议选用「点密度」模板。'))
      return out
    }
    out.push(
      numRow(
        `${prefix}-size-min`,
        '最小符号大小',
        range[0],
        { min: 0.5, max: 50, step: 0.5, unit: '像素', title: '大小视觉变量像素下限（minSize）' },
        v => patchParams({ sizeRange: [v, Math.max(v, range[1])] }),
      ),
      numRow(
        `${prefix}-size-max`,
        '最大符号大小',
        range[1],
        { min: 1, max: 80, step: 1, unit: '像素', title: '大小视觉变量像素上限（maxSize）' },
        v => patchParams({ sizeRange: [Math.min(v, range[0]), v] }),
      ),
    )
    return out
  }

  /** 点密度选项控件组。 */
  const dotDensityOptionControls = (
    fieldOptions: Array<{ name: string; alias: string; numeric: boolean; kind?: string }>,
    params: { field?: string; color?: string; dotValue?: number; dotSize?: number },
    patchParams: (patch: any) => void,
    colorRow: (key: string, label: string, value: string, onPick: (v: string) => void) => any,
    numRow: (key: string, label: string, value: number, opts: { min: number; max: number; step: number; unit?: string; title?: string }, onChange: (v: number) => void) => any,
    selectRow: (key: string, label: string, value: string, options: Array<{ value: string; label: string }>, onChange: (v: string) => void) => any,
    prefix: string,
  ): any[] => {
    const numericFields = fieldOptions.filter(f => f.numeric)
    return [
      selectRow(`${prefix}-dot-field`, '点密度字段', params.field ?? '', [
        { value: '', label: '选择数值字段（必填）' },
        ...numericFields.map(f => ({ value: f.name, label: `${f.alias}${f.alias !== f.name ? ` (${f.name})` : ''}` })),
      ], v => patchParams({ field: v || undefined, valueExpression: undefined })),
      colorRow(`${prefix}-dot-color`, '点颜色', params.color ?? '#2563eb', v => patchParams({ color: v })),
      numRow(`${prefix}-dot-value`, '每个点代表', params.dotValue ?? 1, { min: 0.1, max: 10000000, step: 1, title: '每个点代表的数值（dotValue 必须大于 0）' }, v => {
        if (Number.isFinite(v) && v > 0) patchParams({ dotValue: v })
      }),
      numRow(`${prefix}-dot-size`, '点大小', params.dotSize ?? 2, { min: 1, max: 10, step: 0.5, unit: '像素', title: '点大小 dotSize（1–10 像素）' }, v => patchParams({ dotSize: Math.max(1, Math.min(10, v)) })),
      createElement('p', { key: `${prefix}-dot-hint`, className: 'dsh-geo-ls-hint' }, '点密度图例将显示「每个点代表 X」；面与点图层均可用，数值越大点越稀疏。'),
    ]
  }

  const renderLineSmartMapping = (item: GeoLayerDescriptor) => {
    const styleable = STYLEABLE_COLOR.has(item.sourceType)
    const layer = layersRef.current.get(item.id)?.layer
    const params = lineParamsFor(item)
    const fieldOptions = layer
      ? listLineMappingFields(layer)
      : (layerFields[item.id] ?? []).map(f => ({ name: f.name, alias: f.alias, numeric: false, kind: undefined as string | undefined, type: f.type ?? '' }))
    const fieldSelected = Boolean(params.field || params.valueExpression)
    const attrKinds = attributeKindsForParams(layer, params)

    const templates: Array<{ id: LineSmartTemplate; title: string }> = recommendTemplates('line', attrKinds)
      .map(t => ({ id: t.id as LineSmartTemplate, title: t.title }))
    if (!templates.some(t => t.id === params.template)) {
      templates.push({ id: params.template, title: SMART_TEMPLATE_TITLES[params.template] })
    }
    const activeTemplate: LineSmartTemplate = templates.some(t => t.id === params.template) ? params.template : 'location'
    const activeTitle = templates.find(t => t.id === activeTemplate)?.title ?? '位置(单一符号)'

    const handleFieldChange = (fieldName: string) => {
      if (!fieldName) {
        runLineSmart(item, { ...params, field: undefined, valueExpression: undefined, valueExpressionTitle: undefined, secondaryField: undefined, normalizationField: undefined, template: 'location' })
        return
      }
      const opt = fieldOptions.find(f => f.name === fieldName)
      const numeric = opt ? opt.numeric : layer ? fieldKindOf(layer, fieldName) === 'numeric' : false
      const nextTemplate: LineSmartTemplate = params.field === fieldName && !params.valueExpression && params.template !== 'location'
        ? params.template
        : numeric ? 'color' : 'unique'
      runLineSmart(item, {
        ...params,
        field: fieldName,
        valueExpression: undefined,
        valueExpressionTitle: undefined,
        template: nextTemplate,
        valueColors: undefined,
        valueOrder: undefined,
        valueLabels: undefined,
        normalizationField: undefined,
      })
    }

    const patchParams = (patch: Partial<LineSmartParams>) => {
      if (activeTemplate === 'location' && item.renderer?.type === 'simple' && item.renderer.symbol?.cimRef) {
        const nextRenderer = patchCimLocationRenderer(item.renderer, patch, 'line')
        if (nextRenderer) {
          applyLineRendererSpec(item.id, nextRenderer)
          return
        }
      }
      runLineSmart(item, { ...params, ...patch })
    }

    const numRow = smartNumRowBound(!styleable || Boolean(lineSmartLoading[item.id]), styleable)
    const selectRow = (key: string, label: string, value: string, options: Array<{ value: string; label: string }>, onChange: (v: string) => void) =>
      smartSelectRow(key, label, value, options, onChange, !styleable)
    const colorRow = (key: string, label: string, value: string, onPick: (v: string) => void) =>
      smartColorRow(key, label, value, onPick, !styleable)

    const transparencyRow = numRow(
      'ls-transparency',
      '透明度',
      Math.round((1 - (params.opacity ?? 1)) * 100),
      { min: 0, max: 100, step: 1, unit: '%', title: '线条透明度（0% 为不透明，100% 为完全透明）' },
      v => patchParams({ opacity: Number(Math.max(0.05, 1 - v / 100).toFixed(2)) }),
    )
    const baseWidthRow = numRow(
      'ls-base-width',
      '线宽',
      params.baseWidth ?? 2,
      { min: 0.5, max: 20, step: 0.5, unit: '像素', title: '线条宽度（像素）' },
      v => patchParams({ baseWidth: v }),
    )

    const effNorm = effectiveNormalizationField(params.template, params.normalizationField)
    const sampleKey = params.field || params.valueExpression
      ? smartSampleCacheKey(item.id, params.field ?? '', params.valueExpression ? undefined : effNorm, params.valueExpression)
      : ''
    const rawSampleVals = sampleKey ? lineSmartSamplesRef.current.get(sampleKey) ?? [] : []
    const sampleNumbers = rawSampleVals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))

    let optionControls: any[] = []
    if (activeTemplate === 'location') {
      optionControls = [colorRow('ls-color', '颜色', params.color ?? '#0f766e', v => patchParams({ color: v })), baseWidthRow, transparencyRow]
    } else if (activeTemplate === 'color' || activeTemplate === 'color-size') {
      optionControls = [
        inlineColorRampGallery(params, 'color', patchParams, 'ls-color-ramp-gallery'),
        rampToolbarRow(item, params, patchParams, !styleable, 'ls-ramp-toolbar'),
        smartThemeSelectRow(item, params, patchParams, !styleable, 'ls-theme'),
        ...themeAnchorControls(params, sampleNumbers, patchParams, !styleable),
        ...classificationCoreControls(item, params, patchParams, !styleable || Boolean(lineSmartLoading[item.id]), rawSampleVals, '颜色'),
        ...breakSwatchListControls(item, 'ls-color'),
        histogramControl(item, params, true, undefined, rawSampleVals, patchParams, 'ls-histogram'),
        ...(activeTemplate === 'color-size' ? secondarySizeControls('line', params, fieldOptions, patchParams, !styleable, 'ls-cs') : []),
        baseWidthRow,
        transparencyRow,
        fallbackControlsFor(item, true, !styleable),
      ]
    } else if (activeTemplate === 'size') {
      optionControls = [
        numRow('ls-min-width', '最小线宽', params.minWidth ?? 1, { min: 0.5, max: 15, step: 0.5, unit: '像素', title: '大小范围下限（最小线宽）' }, v => patchParams({ minWidth: v, maxWidth: Math.max(v, params.maxWidth ?? 10) })),
        numRow('ls-max-width', '最大线宽', params.maxWidth ?? 10, { min: 1, max: 40, step: 0.5, unit: '像素', title: '大小范围上限（最大线宽）' }, v => patchParams({ maxWidth: Math.max(params.minWidth ?? 1, v) })),
        selectRow('ls-size-theme', '主题', params.theme === 'low-to-high' ? 'low-to-high' : 'high-to-low', [
          { value: 'high-to-low', label: '细到粗（低值细 → 高值粗）' },
          { value: 'low-to-high', label: '粗到细（低值粗 → 高值细）' },
        ], v => patchParams({ theme: v as LineSmartParams['theme'] })),
        ...classificationCoreControls(item, params, patchParams, !styleable || Boolean(lineSmartLoading[item.id]), rawSampleVals, '线宽'),
        ...breakSwatchListControls(item, 'ls-size-color'),
        transparencyRow,
        fallbackControlsFor(item, true, !styleable),
      ]
    } else if (activeTemplate === 'dot-density') {
      optionControls = dotDensityOptionControls(fieldOptions, params, patchParams, colorRow, numRow, selectRow, 'ls')
    } else {
      optionControls = [
        inlineColorRampGallery(params, 'palette', patchParams, 'ls-palette-gallery'),
        selectRow('ls-unique-limit', '分类数量', String(params.uniqueLimit ?? 0), [
          { value: '0', label: '全部（最多 500 类）' },
          { value: '8', label: '前 8 类' },
          { value: '16', label: '前 16 类' },
          { value: '30', label: '前 30 类' },
          { value: '50', label: '前 50 类' },
          { value: '100', label: '前 100 类' },
        ], v => patchParams({ uniqueLimit: Number(v) })),
        ...(activeTemplate === 'unique-size' ? secondarySizeControls('line', params, fieldOptions, patchParams, !styleable, 'ls-us') : []),
        baseWidthRow,
        transparencyRow,
        ...uniqueListAndFallback(item, params, true, 'line', rawSampleVals, patchParams, 'ls'),
      ]
    }

    return createElement(
      'div',
      { className: 'dsh-geo-ls-wrap', key: 'line-smart-mapping' },
      renderSmartMappingHeader('线', Boolean(lineSmartLoading[item.id]), false),
      createElement(
        'div',
        { className: 'dsh-geo-ls-step' },
        createElement('div', { className: 'dsh-geo-ls-step-title' }, createElement('span', { className: 'dsh-geo-ls-step-num' }, '1'), createElement('span', null, '选择属性')),
        createElement(
            'select',
            { className: 'dsh-geo-input dsh-geo-ls-field-select',
              value: params.field ?? '',
              disabled: !styleable || Boolean(lineSmartLoading[item.id]),
              'aria-label': '选择智能制图字段',
              onChange: (e: { target: { value: string } }) => handleFieldChange(e.target.value) },
            createElement('option', { value: '', hidden: true, disabled: true }, '请选择字段'),
            ...fieldOptions.map(f => createElement('option', { key: f.name, value: f.name }, `${f.alias}${f.alias !== f.name ? ` (${f.name})` : ''} · ${f.type || (f.kind === 'date' ? 'date' : f.numeric ? 'double' : 'string')}`))
          )
      ),
      fieldSelected ? createElement(
        'div',
        { className: 'dsh-geo-ls-step' },
        createElement('div', { className: 'dsh-geo-ls-step-title' }, createElement('span', { className: 'dsh-geo-ls-step-num' }, '2'), createElement('span', null, '选取样式')),
        createElement('p', { className: 'dsh-geo-ls-hint' }, '从下拉框选择样式模板，选中后即时应用。'),
        createElement(
          'select',
          {
            className: 'dsh-geo-input dsh-geo-ls-field-select dsh-geo-ls-template-select',
            'aria-label': '选取样式',
            'data-smart-template': activeTemplate,
            value: activeTemplate,
            disabled: !styleable || Boolean(lineSmartLoading[item.id]),
            onChange: (e: { target: { value: string } }) => {
              const id = e.target.value as LineSmartTemplate
              if (id === activeTemplate) return
              const extra: Partial<LineSmartParams> = {}
              if ((id === 'color-size' || id === 'unique-size') && !params.secondaryField) {
                const candidate = fieldOptions.find(f => f.numeric && f.name !== params.field)
                extra.secondaryField = candidate?.name
              }
              if (id === 'dot-density' && !params.field) {
                const candidate = fieldOptions.find(f => f.numeric)
                if (!candidate?.name) {
                  setNotice('点密度模板需要可用的数值字段，当前图层未找到可用数值字段，已保持当前样式')
                  return
                }
                extra.field = candidate.name
                extra.valueExpression = undefined
                extra.valueExpressionTitle = undefined
              }
              runLineSmart(item, { ...params, ...extra, template: id })
            },
          },
          ...templates.map(t => createElement('option', { key: t.id, value: t.id, 'data-smart-template': t.id }, t.title)),
        ),
      ) : null,
      fieldSelected ? createElement(
        'div',
        { className: `dsh-geo-cim-block dsh-geo-ls-opts${lineSmartOptsOpen ? '' : ' is-collapsed'}`, key: 'ls-opts-block' },
        createElement(
          'button',
          { type: 'button', className: 'dsh-geo-cim-block-head', 'aria-expanded': lineSmartOptsOpen, onClick: () => setLineSmartOptsOpen(open => !open) },
          createElement('span', { className: 'dsh-geo-ls-opts-badge', 'aria-hidden': true }, '▤'),
          createElement('span', { className: 'dsh-geo-cim-block-title' }, `样式选项 · ${activeTitle}`),
          createElement('span', { className: 'dsh-geo-cim-block-chev', 'aria-hidden': true }, '▾'),
        ),
        lineSmartOptsOpen ? createElement('div', { className: 'dsh-geo-cim-block-body' }, ...optionControls, ...legendControlsFor(item)) : null,
      ) : null,
    )
  }

  /** 点/面图层智能制图面板。 */
  const renderFeatureSmartMapping = (item: GeoLayerDescriptor, geometry: FeatureSmartGeometry) => {
    const styleable = STYLEABLE_COLOR.has(item.sourceType)
    const layer = layersRef.current.get(item.id)?.layer
    const params = featureParamsFor(item, geometry)
    const fieldOptions = layer
      ? listLineMappingFields(layer)
      : (layerFields[item.id] ?? []).map(f => ({ name: f.name, alias: f.alias, numeric: false, kind: undefined as string | undefined, type: f.type ?? '' }))
    const fieldSelected = Boolean(params.field || params.valueExpression)
    const geoWord = geometry === 'point' ? '点' : '面'
    const attrKinds = attributeKindsForParams(layer, params)

    const templates: Array<{ id: FeatureSmartTemplate; title: string }> = recommendTemplates(geometry, attrKinds)
      .filter(t => t.id !== 'heatmap')
      .map(t => ({ id: t.id as FeatureSmartTemplate, title: t.title }))
    if (geometry === 'point' && (!fieldSelected || item.renderer?.type === 'heatmap' || params.template === 'heatmap') && !templates.some(t => t.id === 'heatmap')) templates.splice(1, 0, { id: 'heatmap' as const, title: '热点图' })
    if (!templates.some(t => t.id === params.template)) {
      templates.push({ id: params.template, title: SMART_TEMPLATE_TITLES[params.template] })
    }
    const activeTemplate: FeatureSmartTemplate = params.template === 'heatmap' && item.renderer?.type === 'heatmap' ? 'heatmap' : templates.some(t => t.id === params.template) ? params.template : 'location'
    const activeTitle = templates.find(t => t.id === activeTemplate)?.title ?? '位置(单一符号)'

    const handleFieldChange = (fieldName: string) => {
      if (!fieldName) {
        runFeatureSmart(item, geometry, { ...params, field: undefined, valueExpression: undefined, valueExpressionTitle: undefined, secondaryField: undefined, normalizationField: undefined, template: 'location' })
        return
      }
      const opt = fieldOptions.find(f => f.name === fieldName)
      const numeric = opt ? opt.numeric : layer ? fieldKindOf(layer, fieldName) === 'numeric' : false
      const nextTemplate: FeatureSmartTemplate = params.field === fieldName && !params.valueExpression && params.template !== 'location'
        ? params.template
        : numeric ? 'color' : 'unique'
      runFeatureSmart(item, geometry, {
        ...params,
        field: fieldName,
        valueExpression: undefined,
        valueExpressionTitle: undefined,
        template: nextTemplate,
        valueColors: undefined,
        valueOrder: undefined,
        valueLabels: undefined,
        normalizationField: undefined,
      })
    }

    const patchParams = (patch: Partial<FeatureSmartParams>) => {
      if (activeTemplate === 'location' && item.renderer?.type === 'simple' && item.renderer.symbol?.cimRef) {
        const nextRenderer = patchCimLocationRenderer(item.renderer, patch, geometry)
        if (nextRenderer) {
          applyLineRendererSpec(item.id, nextRenderer)
          return
        }
      }
      runFeatureSmart(item, geometry, { ...params, ...patch })
    }

    const disabledCtl = !styleable || Boolean(lineSmartLoading[item.id])
    const numRow = smartNumRowBound(disabledCtl, styleable)
    const selectRow = (key: string, label: string, value: string, options: Array<{ value: string; label: string }>, onChange: (v: string) => void) =>
      smartSelectRow(key, label, value, options, onChange, !styleable)
    const colorRow = (key: string, label: string, value: string, onPick: (v: string) => void) =>
      smartColorRow(key, label, value, onPick, !styleable)

    const transparencyRow = numRow(
      'fs-transparency',
      '透明度',
      Math.round((1 - (params.opacity ?? 1)) * 100),
      { min: 0, max: 100, step: 1, unit: '%', title: '图层符号透明度（0% 为不透明，100% 为完全透明）' },
      v => patchParams({ opacity: Number(Math.max(0.05, 1 - v / 100).toFixed(2)) }),
    )
    const outlineColorRow = colorRow('fs-outline-color', '轮廓颜色', params.outlineColor ?? defaultOutlineFor(geometry), v => patchParams({ outlineColor: v }))
    const outlineWidthRow = numRow('fs-outline-width', '轮廓宽度', params.outlineWidth ?? 1, { min: 0, max: 6, step: 0.5, unit: '像素', title: geometry === 'polygon' ? '多边形轮廓宽度（0 为无轮廓）' : '点符号描边宽度（0 为无描边）' }, v => patchParams({ outlineWidth: v }))
    const shapeRow = selectRow('fs-marker', '形状', params.marker ?? 'circle', [
      { value: 'circle', label: '圆形' }, { value: 'square', label: '方形' }, { value: 'triangle', label: '三角形' }, { value: 'diamond', label: '菱形' }, { value: 'cross', label: '十字' },
    ], v => patchParams({ marker: v as FeatureSmartParams['marker'] }))
    const fillPatternRow = selectRow('fs-fill-pattern', '填充样式', params.fill ?? 'solid', [
      { value: 'solid', label: '实心填充' }, { value: 'diagonal', label: '斜线填充' }, { value: 'cross', label: '十字网格' }, { value: 'horizontal', label: '水平线填充' },
    ], v => patchParams({ fill: v as FeatureSmartParams['fill'] }))

    const effNorm = effectiveNormalizationField(params.template, params.normalizationField)
    const sampleKey = params.field || params.valueExpression
      ? smartSampleCacheKey(item.id, params.field ?? '', params.valueExpression ? undefined : effNorm, params.valueExpression)
      : ''
    const rawSampleVals = sampleKey ? lineSmartSamplesRef.current.get(sampleKey) ?? [] : []
    const sampleNumbers = rawSampleVals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))

    let optionControls: any[] = []
    if (activeTemplate === 'location') {
      optionControls = [
        colorRow('fs-color', geometry === 'polygon' ? '填充颜色' : '颜色', params.color ?? '#0f766e', v => patchParams({ color: v })),
        ...(geometry === 'point' ? [shapeRow] : [fillPatternRow]),
        ...(geometry === 'point' ? [numRow('fs-base-size', '大小', params.baseSize ?? 10, { min: 4, max: 48, step: 1, unit: '像素', title: '点符号大小（像素）' }, v => patchParams({ baseSize: v }))] : []),
        outlineColorRow,
        outlineWidthRow,
        transparencyRow,
      ]
    } else if (activeTemplate === 'color' || activeTemplate === 'color-size') {
      optionControls = [
        inlineColorRampGallery(params, 'color', patchParams, 'fs-color-ramp-gallery'),
        rampToolbarRow(item, params, patchParams, disabledCtl, 'fs-ramp-toolbar'),
        smartThemeSelectRow(item, params, patchParams, !styleable, 'fs-theme'),
        ...themeAnchorControls(params, sampleNumbers, patchParams, !styleable),
        ...classificationCoreControls(item, params, patchParams, disabledCtl, rawSampleVals, '颜色'),
        ...breakSwatchListControls(item, 'fs-color'),
        histogramControl(item, params, false, geometry, rawSampleVals, patchParams, 'fs-histogram'),
        ...(activeTemplate === 'color-size' ? secondarySizeControls(geometry, params, fieldOptions, patchParams, disabledCtl, 'fs-cs') : []),
        ...(geometry === 'point'
          ? [shapeRow, numRow('fs-color-size', '符号大小', params.baseSize ?? 10, { min: 4, max: 48, step: 1, unit: '像素', title: '点符号大小（像素）' }, v => patchParams({ baseSize: v }))]
          : [fillPatternRow]),
        outlineColorRow,
        outlineWidthRow,
        transparencyRow,
        fallbackControlsFor(item, true, !styleable),
      ]
    } else if (activeTemplate === 'size') {
      optionControls = [
        numRow('fs-min-size', '最小大小', params.minSize ?? 6, { min: 2, max: 40, step: 1, unit: '像素', title: '大小范围下限（最小点符号尺寸）' }, v => patchParams({ minSize: v, maxSize: Math.max(v, params.maxSize ?? 28) })),
        numRow('fs-max-size', '最大大小', params.maxSize ?? 28, { min: 4, max: 60, step: 1, unit: '像素', title: '大小范围上限（最大点符号尺寸）' }, v => patchParams({ maxSize: Math.max(params.minSize ?? 6, v) })),
        selectRow('fs-size-theme', '主题', params.theme === 'low-to-high' ? 'low-to-high' : 'high-to-low', [
          { value: 'high-to-low', label: '小到大（值越大符号越大）' },
          { value: 'low-to-high', label: '大到小（值越大符号越小）' },
        ], v => patchParams({ theme: v as FeatureSmartParams['theme'] })),
        ...classificationCoreControls(item, params, patchParams, disabledCtl, rawSampleVals, '大小'),
        shapeRow,
        ...breakSwatchListControls(item, 'fs-size-color'),
        outlineColorRow,
        outlineWidthRow,
        transparencyRow,
        fallbackControlsFor(item, true, !styleable),
      ]
    } else if (activeTemplate === 'heatmap' && item.renderer?.type === 'heatmap') {
      const hm = item.renderer
      const patchHeatmap = (patch: Partial<HeatmapSpecParams>) => {
        const nextRadius = patch.radius ?? (patch.blurRadius !== undefined ? Number((patch.blurRadius * HEATMAP_RADIUS_PER_BLUR).toFixed(2)) : hm.radius)
        const nextBlur = patch.blurRadius ?? (patch.radius !== undefined ? Number((patch.radius / HEATMAP_RADIUS_PER_BLUR).toFixed(2)) : hm.blurRadius)
        applyLineRendererSpec(
          item.id,
          buildHeatmapSpec({
            ...patch,
            field: hm.field,
            rampId: patch.rampId ?? hm.rampId,
            radius: nextRadius,
            blurRadius: nextBlur,
            minDensity: hm.minDensity,
            maxDensity: hm.maxDensity,
            referenceScale: hm.referenceScale,
            opacity: patch.opacity ?? hm.opacity,
            legendOptions: patch.legendOptions ?? hm.legendOptions,
            colorStops: undefined,
          }),
        )
      }
      const hmTextRow = (key: string, label: string, value: string, placeholder: string, onChange: (v: string) => void) =>
        createElement(
          'div',
          { className: 'dsh-geo-cim-field', key },
          createElement('span', { className: 'dsh-geo-cim-field-label' }, label),
          createElement('div', { className: 'dsh-geo-cim-field-ctl' },
            createElement('input', {
              type: 'text',
              className: 'dsh-geo-input dsh-geo-cim-select',
              value,
              placeholder,
              disabled: disabledCtl,
              title: label,
              'aria-label': label,
              onChange: (e: { target: { value: string } }) => onChange(e.target.value),
            }),
          ),
        )
      optionControls = [
        createElement(
          'div',
          { className: 'dsh-geo-ls-ramp-group', key: 'hm-ramps' },
          ...HEATMAP_COLOR_RAMPS.map(r => createElement(
            'div',
            { className: 'dsh-geo-ls-ramp-row', key: r.id },
            createElement('button', {
              type: 'button',
              className: `dsh-geo-ls-ramp-btn${(hm.rampId ?? 'heat') === r.id ? ' is-active' : ''}`,
              style: { background: `linear-gradient(90deg, ${r.colors.join(',')})` },
              title: `热力色带：${r.label}`,
              'aria-label': `热力色带 ${r.label}`,
              disabled: disabledCtl,
              onClick: () => patchHeatmap({ rampId: r.id }),
            }),
            createElement('span', { className: 'dsh-geo-ls-ramp-label' }, r.label),
          )),
        ),
        hmTextRow('hm-min-label', '低标签', hm.legendOptions?.minLabel ?? '', '低（默认）', v => patchHeatmap({ legendOptions: { ...hm.legendOptions, minLabel: v } })),
        hmTextRow('hm-max-label', '高标签', hm.legendOptions?.maxLabel ?? '', '高（默认）', v => patchHeatmap({ legendOptions: { ...hm.legendOptions, maxLabel: v } })),
        numRow('hm-radius', '影响区域', hm.radius ?? 18, { min: 4, max: 40, step: 1, unit: '像素', title: '影响区域半径（4–40），对应 HeatmapRenderer.radius' }, v => patchHeatmap({ radius: v })),
        numRow('hm-blur', '柔化边缘', hm.blurRadius ?? 10, { min: 2.5, max: 60, step: 0.5, unit: '像素', title: '高斯模糊柔化半径（2.5–60 像素，步长 0.5），对应 HeatmapRenderer.blurRadius' }, v => patchHeatmap({ blurRadius: v })),
        numRow('hm-opacity', '色带不透明度', Math.round((hm.opacity ?? 1) * 100), { min: 0, max: 100, step: 1, unit: '%', title: '热力色带不透明度（写入 colorStops alpha；0% 全透明，100% 不透明）' }, v => patchHeatmap({ opacity: Number((v / 100).toFixed(2)) })),
        createElement('p', { className: 'dsh-geo-style-empty', key: 'hm-opacity-note' }, '热力色带不透明度只控制密度色带本身；如需调整个图层（含叠加显示）的整体不透明度，请使用图层卡片上的「不透明度」滑块。'),
      ]
    } else if (activeTemplate === 'dot-density') {
      optionControls = dotDensityOptionControls(fieldOptions, params, patchParams, colorRow, numRow, selectRow, 'fs')
    } else {
      optionControls = [
        inlineColorRampGallery(params, 'palette', patchParams, 'fs-palette-gallery'),
        ...(activeTemplate === 'unique-size' ? secondarySizeControls(geometry, params, fieldOptions, patchParams, disabledCtl, 'fs-us') : []),
        ...(geometry === 'point' ? [shapeRow, numRow('fs-unique-size', '大小', params.baseSize ?? 10, { min: 4, max: 48, step: 1, unit: '像素', title: '点符号大小（像素）' }, v => patchParams({ baseSize: v }))] : [fillPatternRow]),
        outlineColorRow,
        outlineWidthRow,
        selectRow('fs-unique-limit', '分类数量', String(params.uniqueLimit ?? 0), [
          { value: '0', label: '全部（最多 500 类）' },
          { value: '8', label: '前 8 类' },
          { value: '16', label: '前 16 类' },
          { value: '30', label: '前 30 类' },
          { value: '50', label: '前 50 类' },
          { value: '100', label: '前 100 类' },
        ], v => patchParams({ uniqueLimit: Number(v) })),
        transparencyRow,
        ...uniqueListAndFallback(item, params, false, geometry, rawSampleVals, patchParams, 'fs'),
      ]
    }

    return createElement(
      'div',
      { className: 'dsh-geo-ls-wrap', key: `${geometry}-smart-mapping` },
      renderSmartMappingHeader(geoWord, Boolean(lineSmartLoading[item.id]), geometry === 'point'),
      createElement(
        'div',
        { className: 'dsh-geo-ls-step' },
        createElement('div', { className: 'dsh-geo-ls-step-title' }, createElement('span', { className: 'dsh-geo-ls-step-num' }, '1'), createElement('span', null, '选择属性')),
        createElement(
            'select',
            { className: 'dsh-geo-input dsh-geo-ls-field-select',
              value: params.field ?? '',
              disabled: disabledCtl,
              'aria-label': '选择智能制图字段',
              onChange: (e: { target: { value: string } }) => handleFieldChange(e.target.value) },
            createElement('option', { value: '', hidden: true, disabled: true }, '请选择字段'),
            ...fieldOptions.map(f => createElement('option', { key: f.name, value: f.name }, `${f.alias}${f.alias !== f.name ? ` (${f.name})` : ''} · ${f.type || (f.kind === 'date' ? 'date' : f.numeric ? 'double' : 'string')}`))
          )
      ),
      fieldSelected ? createElement(
        'div',
        { className: 'dsh-geo-ls-step' },
        createElement('div', { className: 'dsh-geo-ls-step-title' }, createElement('span', { className: 'dsh-geo-ls-step-num' }, '2'), createElement('span', null, '选取样式')),
        createElement('p', { className: 'dsh-geo-ls-hint' }, geometry === 'point' ? '从下拉框选择样式模板（含热点图、大小分级等），选中后即时应用。' : '从下拉框选择样式模板，选中后即时应用。'),
        createElement(
          'select',
          {
            className: 'dsh-geo-input dsh-geo-ls-field-select dsh-geo-ls-template-select',
            'aria-label': '选取样式',
            'data-smart-template': activeTemplate,
            value: activeTemplate,
            disabled: disabledCtl,
            onChange: (e: { target: { value: string } }) => {
              const id = e.target.value as FeatureSmartTemplate
              if (id === activeTemplate) return
              const extra: Partial<FeatureSmartParams> = {}
              if ((id === 'color-size' || id === 'unique-size') && !params.secondaryField) {
                const candidate = fieldOptions.find(f => f.numeric && f.name !== params.field)
                extra.secondaryField = candidate?.name
              }
              if (id === 'dot-density' && !params.field) {
                const candidate = fieldOptions.find(f => f.numeric)
                if (!candidate?.name) {
                  setNotice('点密度模板需要可用的数值字段，当前图层未找到可用数值字段，已保持当前样式')
                  return
                }
                extra.field = candidate.name
                extra.valueExpression = undefined
                extra.valueExpressionTitle = undefined
              }
              runFeatureSmart(item, geometry, { ...params, ...extra, template: id })
            },
          },
          ...templates.map(t => createElement('option', { key: t.id, value: t.id, 'data-smart-template': t.id }, t.title)),
        ),
      ) : null,
      fieldSelected ? createElement(
        'div',
        { className: `dsh-geo-cim-block dsh-geo-ls-opts${lineSmartOptsOpen ? '' : ' is-collapsed'}`, key: 'fs-opts-block' },
        createElement(
          'button',
          { type: 'button', className: 'dsh-geo-cim-block-head', 'aria-expanded': lineSmartOptsOpen, onClick: () => setLineSmartOptsOpen(open => !open) },
          createElement('span', { className: 'dsh-geo-ls-opts-badge', 'aria-hidden': true }, '▤'),
          createElement('span', { className: 'dsh-geo-cim-block-title' }, `样式选项 · ${activeTitle}`),
          createElement('span', { className: 'dsh-geo-cim-block-chev', 'aria-hidden': true }, '▾'),
        ),
        lineSmartOptsOpen ? createElement('div', { className: 'dsh-geo-cim-block-body' }, ...optionControls, ...legendControlsFor(item)) : null,
      ) : null,
    )
  }

  const renderStyleEditor = (
    item: GeoLayerDescriptor,
    inline?: {
      color: string
      onPickColor: (color: string) => void
      title: string
      onClose: () => void
      /** 分类/分级内联编辑时，样式参数与“更换符号”只作用于该类别自己的符号覆盖。 */
      classTarget?: GeoClassSymbolTarget
    },
  ) => {
    const renderer = item.renderer
    if (renderer?.type === 'heatmap') {
      return createElement(
        'p',
        { className: 'dsh-geo-style-empty', key: 'heatmap-style-note' },
        '当前为热力图样式：色带、高低标签、影响区域与柔化边缘请在上方「样式选项」调整；图层整体不透明度请使用图层卡片上的「不透明度」滑块。',
      )
    }
    if (renderer?.type === 'dot-density') {
      return createElement(
        'p',
        { className: 'dsh-geo-style-empty', key: 'dot-density-style-note' },
        '当前为点密度（DotDensity）样式：请在上方「样式选项」调整点颜色、每个点代表的数值与点大小；图层整体不透明度请使用图层卡片上的「不透明度」滑块。',
      )
    }
    const simpleColor = !renderer || renderer.type === 'simple'
    // 分类/分级渲染：颜色由字段取值决定，各类可各自覆盖基础符号；内联编辑时读写该类别专属符号。
    const classRenderer = renderer?.type === 'unique-value' || renderer?.type === 'class-breaks'
    const symbolRenderer = renderer?.type === 'simple' || classRenderer ? renderer : undefined
    const classTarget = inline?.classTarget
    const classOverride = classTarget && classRenderer ? classSymbolOverrideOf(renderer, classTarget) : undefined
    // 当前生效符号：分类内联编辑优先取该类别覆盖（未覆盖则回退共用 symbol），其余情况直接用渲染器 symbol。
    const symbolSpec = classTarget && classRenderer ? classSymbolOf(renderer, classTarget) : symbolRenderer?.symbol
    const color = renderer?.type === 'simple' && renderer.color ? renderer.color : '#0f766e'
    // 符号选择：按已加载图层的几何类型给出点/线/面常用符号。
    const geometry = layerStates[item.id]?.geometry
    const symbolConfig = geometry === 'raster' || !geometry ? null : SYMBOL_OPTIONS[geometry]
    const symbolEnabled = Boolean(symbolConfig) && STYLEABLE_COLOR.has(item.sourceType)
    const currentSymbol =
      symbolSpec?.[symbolConfig?.key ?? 'marker'] ?? symbolConfig?.fallback
    const cimRef = symbolSpec?.cimRef
    const cimStyle = symbolSpec?.cimColors
    // 分类/分级渲染的统一颜色覆盖：存在时全部分类共用一色，关闭后恢复按字段着色。
    const unifiedColor = classRenderer ? renderer?.unifiedColor : undefined
    // 当前分类/分级依据的字段：优先显示中文别名，缺失时回退字段名。
    const classField =
      renderer?.type === 'unique-value' || renderer?.type === 'class-breaks' ? renderer.field : undefined
    const classFieldLabel = classField
      ? layerFields[item.id]?.find(f => f.name === classField)?.alias || classField
      : undefined
    const cimEntry = cimRef
      ? symbolManifest?.symbols.find(
          entry =>
            entry.src === cimRef.src || (entry.id === cimRef.id && entry.geometry === (cimRef.geometry ?? geometry)),
        )
      : undefined
    const hasCimOverrides = hasCimStyleOverrides(cimStyle)
    // 已选 CIM 符号：改色后优先显示实时预览；新缩略图渲染完成前保留同一符号的上一次预览，
    // 不同符号才回退画廊缓存缩略图与内置几何示意，避免改色时按钮图标闪回默认图标。
    const previewForSameSymbol =
      cimPreview && cimRef && cimPreview.key.startsWith(`${cimRef.src}|`) ? cimPreview.html : undefined
    const currentCimThumb = cimRef ? previewForSameSymbol ?? symbolThumbs[cimRef.src] : undefined
    // 点图层分类渲染时统一色由上方「颜色」行控制，此行必须可用（不再依赖 simpleColor）。
    const colorDisabled =
      !STYLEABLE_COLOR.has(item.sourceType) || (!simpleColor && !(classRenderer && isPointGeometry(geometry)))
    /** 写入符号补丁：分类内联编辑写入当前类别自己的覆盖，其余写入渲染器共用符号。 */
    const writeSymbolPatch = (patch: Partial<GeoSymbolSpec>) => {
      if (classTarget) {
        editClassSymbol(item.id, classTarget, (override, shared) => ({ ...(override ?? shared ?? {}), ...patch }))
      } else {
        updateLayerStyle(item.id, { symbol: { ...(symbolSpec ?? {}), ...patch } })
      }
    }
    /** 基于当前生效符号原地修改（删除字段、联动多个字段时使用）；同样区分单类覆盖与共用符号。 */
    const editSymbolSpec = (mutate: (draft: GeoSymbolSpec) => GeoSymbolSpec) => {
      if (classTarget) {
        editClassSymbol(item.id, classTarget, (override, shared) => mutate({ ...(override ?? shared ?? {}) }))
      } else {
        updateLayerStyle(item.id, { symbol: mutate({ ...(symbolSpec ?? {}) }) })
      }
    }
    const patchCimOverrides = (patch: Partial<GeoCimStyleOverrides> | null) => {
      if (!cimRef) return
      if (classTarget) {
        // 单类别 CIM 细调：以该类别当前生效符号为基准生成/更新专属覆盖，不动渲染器共用 symbol。
        editClassSymbol(item.id, classTarget, (override, shared) => {
          const current = override ?? shared
          if (!current?.cimRef) return override
          const nextSymbol: GeoSymbolSpec = { ...current, cimRef: current.cimRef }
          if (patch === null) delete nextSymbol.cimColors
          else nextSymbol.cimColors = { ...(current.cimColors ?? {}), ...patch }
          return nextSymbol
        })
        return
      }
      const nextSymbol: GeoSymbolSpec = { ...(symbolSpec ?? {}), cimRef }
      if (patch === null) {
        delete nextSymbol.cimColors
      } else {
        nextSymbol.cimColors = { ...(symbolSpec?.cimColors ?? {}), ...patch }
      }
      updateLayerStyle(item.id, { symbol: nextSymbol })
    }
    const cimColorRow = (
      key: string,
      label: string,
      value: string,
      title: string,
      onPick: (value: string) => void,
    ) =>
      createElement(
        'div',
        { className: 'dsh-geo-cim-color-row', key },
        createElement('span', { className: 'dsh-geo-style-label' }, label),
        createElement(
          'span',
          { className: 'dsh-geo-cim-color-ctl' },
          createElement('span', { className: 'dsh-geo-cim-hex' }, value.toUpperCase()),
          createElement(ColorPickerField, { color: hexInputColor(value, '#0f766e'), disabled: colorDisabled, title, onChange: onPick }),
        ),
      )
    const cimNumberRow = (
      key: string,
      label: string,
      value: number,
      opts: { min: number; max: number; step: number; unit?: string; title?: string; disabled?: boolean },
      onChange: (value: number) => void,
    ) =>
      createElement(
        'div',
        { className: 'dsh-geo-cim-field', key },
        createElement('span', { className: 'dsh-geo-cim-field-label' }, label),
        createElement(
          'div',
          { className: 'dsh-geo-cim-field-ctl' },
            createElement('input', {
            type: 'range',
            className: 'dsh-geo-cim-range',
            value: String(value),
            min: opts.min,
            max: opts.max,
            step: opts.step,
            disabled: opts.disabled ?? !STYLEABLE_COLOR.has(item.sourceType),
            title: opts.title ?? label,
            'aria-label': opts.title ?? label,
            onChange: (event: { target: { value: string } }) => onChange(Number(event.target.value)),
          }),
          createElement(CimNumberField, {
            value,
            min: opts.min,
            max: opts.max,
            step: opts.step,
            unit: opts.unit,
            title: opts.title ?? label,
            disabled: opts.disabled ?? !STYLEABLE_COLOR.has(item.sourceType),
            onChange,
          }),
        ),
      )
    const openSymbolMenu = (
      event: { currentTarget: HTMLElement },
      scope?: { target: GeoClassSymbolTarget; label: string },
    ) => {
      if (!symbolConfig) return
      // 仅当图层、编辑对象（整层 / 同一类别）都相同才视为再次点击收起；换一行类别则切换到该类别。
      const sameScope =
        symbolMenu?.id === item.id &&
        ((!scope && !symbolMenu.target) ||
          (scope &&
            symbolMenu.target &&
            scope.target.kind === symbolMenu.target.kind &&
            (scope.target.kind === 'unique' && symbolMenu.target.kind === 'unique'
              ? uniqueValueKey(scope.target.value) === uniqueValueKey(symbolMenu.target.value)
              : scope.target.kind === 'break' &&
                symbolMenu.target.kind === 'break' &&
                scope.target.index === symbolMenu.target.index)))
      if (sameScope) {
        setSymbolMenu(null)
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      const width = 300
      const margin = 8
      const gap = 4
      const desiredHeight = 420
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))
      const spaceBelow = window.innerHeight - rect.bottom - gap - margin
      const spaceAbove = rect.top - gap - margin
      const scopeFields = scope ? { target: scope.target, targetLabel: scope.label } : {}
      if (spaceBelow >= 280 || spaceBelow >= spaceAbove) {
        setSymbolMenu({
          id: item.id,
          left,
          top: rect.bottom + gap,
          maxHeight: Math.max(180, Math.min(desiredHeight, spaceBelow)),
          geometry: geometry as 'point' | 'line' | 'polygon',
          ...scopeFields,
        })
      } else {
        setSymbolMenu({
          id: item.id,
          left,
          bottom: window.innerHeight - rect.top + gap,
          maxHeight: Math.max(180, Math.min(desiredHeight, spaceAbove)),
          geometry: geometry as 'point' | 'line' | 'polygon',
          ...scopeFields,
        })
      }
    }
    // —— 已选 CIM 符号：在线样式面板式详细配置 ——
    const cimStrokeWidthValue =
      typeof cimStyle?.strokeWidth === 'number' ? cimStyle.strokeWidth : cimEntry?.outlineWidth ?? 1
    const cimMarkerSizeValue =
      typeof cimStyle?.markerSize === 'number' ? cimStyle.markerSize : cimEntry?.markerSize ?? 16
    const cimMarkerRotationValue =
      typeof cimStyle?.markerRotation === 'number' ? cimStyle.markerRotation : cimEntry?.markerRotation ?? 0
    const cimPlacementValue = cimStyle?.markerPlacement ?? cimEntry?.markerPlacement ?? 'fixed'
    const cimBlock = (key: 'stroke' | 'marker' | 'fill', title: string, children: any[]) => {
      const open = cimBlocksOpen[key]
      return createElement(
        'div',
        { className: `dsh-geo-cim-block${open ? '' : ' is-collapsed'}`, key: `cim-block-${key}` },
        createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-geo-cim-block-head',
            'aria-expanded': open,
            onClick: () => setCimBlocksOpen(previous => ({ ...previous, [key]: !previous[key] })),
          },
          createElement('span', { className: `dsh-geo-cim-block-icon is-${key}`, 'aria-hidden': true }),
          createElement('span', { className: 'dsh-geo-cim-block-title' }, title),
          createElement('span', { className: 'dsh-geo-cim-block-chev', 'aria-hidden': true }, '▾'),
        ),
        open ? createElement('div', { className: 'dsh-geo-cim-block-body' }, ...children) : null,
      )
    }
    const cimDetail = cimRef
      ? [
          // 轮廓宽度：多边形外轮廓（与「实线笔划 - 宽度」同一参数）
          cimEntry && geometry === 'polygon' && typeof cimEntry.outlineWidth === 'number'
            ? cimNumberRow(
                'cim-outline-width',
                '轮廓宽度',
                cimStrokeWidthValue,
                { min: 0.1, max: 10, step: 0.1, unit: '像素', title: '多边形轮廓宽度' },
                value => patchCimOverrides({ strokeWidth: value }),
              )
            : null,
          // 实线笔划：线要素本身 / 多边形轮廓
          cimEntry && typeof cimEntry.outlineWidth === 'number'
            ? cimBlock('stroke', '实线笔划', [
                cimColorRow(
                  'cim-stroke-color',
                  '颜色',
                  cimStyle?.stroke ?? cimEntry.strokeColor ?? '#0f766e',
                  '轮廓/线条颜色（保留透明度）',
                  value => patchCimOverrides({ stroke: value }),
                ),
                cimNumberRow(
                  'cim-stroke-transparency',
                  '透明度',
                  typeof cimStyle?.strokeTransparency === 'number' ? cimStyle.strokeTransparency : 0,
                  { min: 0, max: 100, step: 1, unit: '%', title: '实线笔划透明度' },
                  value => patchCimOverrides({ strokeTransparency: value }),
                ),
                cimNumberRow(
                  'cim-stroke-width',
                  '宽度',
                  cimStrokeWidthValue,
                  { min: 0.1, max: 10, step: 0.1, unit: '像素', title: '实线笔划宽度' },
                  value => patchCimOverrides({ strokeWidth: value }),
                ),
              ])
            : null,
          // 矢量标记：点符号标记，以及 Hatch / Landscape 等面填充图案
          cimEntry && typeof cimEntry.markerSize === 'number'
            ? cimBlock('marker', '矢量标记', [
                // 分类/分级按类别配色：颜色统一由内联面板顶部「颜色」区写入该类别 color（flatColor 着色），
                // 这里不再放 CIM 主色/统一颜色控件，避免“改一个类别却把全部分类刷成同一颜色”。
                ...(!classRenderer
                  ? [
                      cimColorRow(
                        'cim-marker-color',
                        '颜色',
                        cimStyle?.color ?? cimEntry.fillColor ?? cimEntry.strokeColor ?? symbolManifest?.color ?? '#0f766e',
                        '矢量标记颜色（整体重着色，保留明暗层次）',
                        value => patchCimOverrides({ color: value }),
                      ),
                    ]
                  : []),
                // 点图层统一色由上方「颜色」行控制，不再显示「统一颜色 / 全部分类同色」分类色开关；
                // 线/面图层仍按分类着色，保留该开关。
                ...(classRenderer && !isPointGeometry(geometry) && !classTarget
                  ? [
                      createElement(
                        'div',
                        { className: 'dsh-geo-cim-field', key: 'cim-unified-color' },
                        createElement('span', { className: 'dsh-geo-cim-field-label' }, '统一颜色'),
                        createElement(
                          'div',
                          { className: 'dsh-geo-cim-field-ctl' },
                          createElement('input', {
                            type: 'checkbox',
                            className: 'dsh-geo-cim-check',
                            checked: Boolean(unifiedColor),
                            disabled: !STYLEABLE_COLOR.has(item.sourceType),
                            title: '开启后全部分类使用同一颜色，关闭后恢复按字段取值着色',
                            onChange: (event: { target: { checked: boolean } }) =>
                              setUnifiedColor(
                                item.id,
                                event.target.checked ? (unifiedColor ?? cimStyle?.color ?? cimEntry.fillColor ?? '#0f766e') : null,
                              ),
                          }),
                          createElement(
                            'span',
                            {
                              className: 'dsh-geo-cim-field-hint',
                              title: classField
                                ? `当前按字段「${classFieldLabel ?? classField}」分类着色，关闭统一颜色后按该字段取值恢复多色`
                                : undefined,
                            },
                            unifiedColor
                              ? isPointGeometry(geometry)
                                ? '全部分类同色'
                                : `全部分类同色（按 ${classFieldLabel ?? classField ?? '字段'} 分类）`
                              : `按「${classFieldLabel ?? classField ?? '字段'}」分类着色`,
                          ),
                          unifiedColor
                            ? createElement(ColorPickerField, {
                                color: unifiedColor,
                                title: '统一颜色',
                                onChange: (value: string) => setUnifiedColor(item.id, value),
                              })
                            : null,
                        ),
                      ),
                    ]
                  : []),
                cimNumberRow(
                  'cim-marker-transparency',
                  '透明度',
                  typeof cimStyle?.markerTransparency === 'number' ? cimStyle.markerTransparency : 0,
                  { min: 0, max: 100, step: 1, unit: '%', title: '矢量标记透明度' },
                  value => patchCimOverrides({ markerTransparency: value }),
                ),
                cimNumberRow(
                  'cim-marker-size',
                  '大小',
                  cimMarkerSizeValue,
                  { min: 4, max: 128, step: 1, unit: '像素', title: '矢量标记大小' },
                  value => patchCimOverrides({ markerSize: value }),
                ),
                cimNumberRow(
                  'cim-marker-rotation',
                  '旋转',
                  cimMarkerRotationValue,
                  { min: 0, max: 360, step: 1, unit: '°', title: '矢量标记旋转角度' },
                  value => patchCimOverrides({ markerRotation: value }),
                ),
                // 点符号锚点：3×3 网格决定符号相对地理点的对齐位置（仅点几何）。
                geometry === 'point'
                  ? createElement(
                      'div',
                      { className: 'dsh-geo-cim-field', key: 'cim-anchor-point' },
                      createElement('span', { className: 'dsh-geo-cim-field-label' }, '锚点位置'),
                      createElement(
                        'div',
                        { className: 'dsh-geo-cim-field-ctl' },
                        createElement(
                          'div',
                          { className: 'dsh-geo-cim-anchor-grid', role: 'group', 'aria-label': '点符号锚点位置' },
                          ...CIM_ANCHOR_POINTS.map(anchor =>
                            createElement('button', {
                              key: anchor,
                              type: 'button',
                              className: `dsh-geo-cim-anchor${(cimStyle?.anchorPoint ?? 'center-center') === anchor ? ' is-active' : ''}`,
                              title: CIM_ANCHOR_LABEL[anchor],
                              'aria-label': CIM_ANCHOR_LABEL[anchor],
                              'aria-pressed': (cimStyle?.anchorPoint ?? 'center-center') === anchor,
                              disabled: !STYLEABLE_COLOR.has(item.sourceType),
                              onClick: () => patchCimOverrides({ anchorPoint: anchor }),
                            }),
                          ),
                        ),
                      ),
                    )
                  : null,
                cimEntry.markerPlacement
                  ? createElement(
                      'div',
                      { className: 'dsh-geo-cim-field', key: 'cim-marker-placement' },
                      createElement('span', { className: 'dsh-geo-cim-field-label' }, '标记放置'),
                      createElement(
                        'div',
                        { className: 'dsh-geo-cim-field-ctl' },
                        createElement(
                          'select',
                          {
                            className: 'dsh-geo-input dsh-geo-cim-select',
                            value: cimPlacementValue,
                            disabled: colorDisabled,
                            title: '矢量标记在面内的分布方式',
                            onChange: (event: { target: { value: string } }) =>
                              patchCimOverrides({
                                markerPlacement: event.target.value === 'random' ? 'random' : 'fixed',
                              }),
                          },
                          createElement('option', { value: 'fixed' }, '固定网格'),
                          createElement('option', { value: 'random' }, '随机分布'),
                        ),
                      ),
                    )
                  : null,
              ])
            : null,
          // 实心填充：Polygon Fill 的面填充
          cimEntry?.fillLayer
            ? cimBlock('fill', '实心填充', [
                // 单类别编辑：填充主色统一由内联面板顶部「颜色」控制（按类别 flatColor 着色），避免两个颜色来源冲突。
                ...(classTarget
                  ? []
                  : [
                      cimColorRow(
                        'cim-fill-color',
                        '填充颜色',
                        cimStyle?.fill ?? cimEntry.fillColor ?? '#0f766e',
                        '实心填充颜色',
                        value => patchCimOverrides({ fill: value }),
                      ),
                    ]),
                cimNumberRow(
                  'cim-fill-transparency',
                  '填充透明度',
                  typeof cimStyle?.fillTransparency === 'number' ? cimStyle.fillTransparency : 0,
                  { min: 0, max: 100, step: 1, unit: '%', title: '实心填充透明度' },
                  value => patchCimOverrides({ fillTransparency: value }),
                ),
              ])
            : null,
          // 清单尚未就绪时的基本回退：仍可调整主色（单类别编辑由顶部颜色区控制，不重复显示）
          !cimEntry && !classTarget
            ? cimColorRow(
                'cim-main-color',
                '符号颜色',
                cimStyle?.color ?? symbolManifest?.color ?? '#0f766e',
                '符号主色（整体重着色，保留明暗层次）',
                value => patchCimOverrides({ color: value }),
              )
            : null,
          hasCimOverrides
            ? createElement(
                'div',
                { className: 'dsh-geo-cim-color-actions', key: 'cim-reset-row' },
                createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-geo-mini dsh-geo-cim-reset',
                    title: '恢复该符号的默认颜色与参数',
                    onClick: () => patchCimOverrides(null),
                  },
                  '恢复默认样式',
                ),
              )
            : null,
        ].filter(Boolean)
      : null

    const nonCimStyleExtras: any[] = symbolRenderer && !cimRef
      ? [
          ...(geometry === 'line' || geometry === 'polygon'
            ? [
                createElement(
                  'div',
                  { className: 'dsh-geo-cim-field', key: 'outline-style-row', style: { gridColumn: '1 / -1' } },
                  createElement('span', { className: 'dsh-geo-cim-field-label' }, geometry === 'line' ? '线型样式' : '轮廓线型'),
                  createElement('div', { className: 'dsh-geo-cim-field-ctl' },
                    createElement(
                      'select',
                      {
                        className: 'dsh-geo-input dsh-geo-cim-select',
                        value: symbolSpec?.outlineStyle ?? (geometry === 'line' ? symbolSpec?.line ?? 'solid' : 'solid'),
                        disabled: !STYLEABLE_COLOR.has(item.sourceType),
                        'aria-label': '轮廓线型',
                        onChange: (e: { target: { value: string } }) => {
                          const v = e.target.value
                          editSymbolSpec(draft => {
                            draft.outlineStyle = v
                            if (geometry === 'line') draft.line = v as GeoSymbolSpec['line']
                            return draft
                          })
                        },
                      },
                      ...[
                        ['solid', '实线 (solid)'], ['dash', '虚线 (dash)'], ['dot', '点线 (dot)'], ['dash-dot', '点划线 (dash-dot)'],
                        ['long-dash', '长虚线 (long-dash)'], ['long-dash-dot', '长点划线 (long-dash-dot)'],
                        ['short-dash', '短虚线 (short-dash)'], ['short-dot', '短点线 (short-dot)'],
                      ].map(([v, label]) => createElement('option', { key: v, value: v }, label)),
                    ),
                  ),
                ),
              ]
            : []),
          ...(symbolSpec?.url
            ? [
                createElement(
                  'div',
                  { key: 'symbol-url-note', style: { gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 4 } },
                  createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                    createElement('img', { src: symbolSpec.url, alt: '当前图片符号', style: { width: 28, height: 28, objectFit: 'contain' } }),
                    createElement('button', {
                      type: 'button',
                      className: 'dsh-geo-mini',
                      disabled: !STYLEABLE_COLOR.has(item.sourceType),
                      onClick: () => {
                        editSymbolSpec(draft => {
                          delete draft.url
                          return draft
                        })
                      },
                    }, '清除图片符号（恢复内置矢量符号）'),
                  ),
                  createElement('span', { className: 'dsh-geo-style-empty', style: { margin: 0 } }, '图片符号放大时不如矢量符号清晰。'),
                ),
              ]
            : []),
        ]
      : []

    const nonCimSymbolLabel = symbolConfig
      ? symbolConfig.options.find(o => o.value === currentSymbol)?.label ?? '内置符号'
      : '内置符号'
    const nonCimSymbolName = symbolSpec?.url ? '自定义图片符号' : nonCimSymbolLabel
    const nonCimThumbNode = symbolSpec?.url
      ? createElement('img', { src: symbolSpec.url, alt: '当前图片符号', style: { width: 28, height: 28, objectFit: 'contain' } })
      : currentCimThumb
        ? createElement('span', { className: 'dsh-geo-symbol-cim', dangerouslySetInnerHTML: { __html: currentCimThumb } })
        : geometry
          ? symbolSwatch(geometry as 'point' | 'line' | 'polygon', String(currentSymbol), color)
          : null

    const nonCimParams: any[] = !cimRef && symbolRenderer && symbolConfig
      ? [
          cimColorRow(
            'nc-color',
            geometry === 'polygon' ? '填充颜色' : '颜色',
            color,
            simpleColor ? '符号颜色' : '分类/分级配色请在上方样式选项调整，或开启统一颜色',
            value => {
              if (simpleColor) updateLayerStyle(item.id, { color: value })
              else if (classRenderer) setUnifiedColor(item.id, value)
            },
          ),
          ...(geometry === 'point'
            ? [
                createElement(
                  'div',
                  { className: 'dsh-geo-cim-field', key: 'nc-marker-shape' },
                  createElement('span', { className: 'dsh-geo-cim-field-label' }, '形状'),
                  createElement('div', { className: 'dsh-geo-cim-field-ctl' },
                    createElement('select', {
                      className: 'dsh-geo-input dsh-geo-cim-select',
                      value: String(currentSymbol),
                      disabled: !symbolEnabled,
                      'aria-label': '符号形状',
                      onChange: (e: { target: { value: string } }) => writeSymbolPatch({ marker: e.target.value as GeoSymbolSpec['marker'] }),
                    }, ...symbolConfig.options.map(o => createElement('option', { key: o.value, value: o.value }, o.label))),
                  ),
                ),
                cimNumberRow('nc-marker-size', '大小', symbolSpec?.size ?? 10, { min: 2, max: 64, step: 1, unit: '像素', title: '点符号大小' }, value => writeSymbolPatch({ size: value })),
                cimColorRow('nc-outline-color', '轮廓颜色', symbolSpec?.outlineColor ?? '#ffffff', '点符号轮廓颜色', value => writeSymbolPatch({ outlineColor: value })),
                cimNumberRow('nc-outline-width', '轮廓宽度', symbolSpec?.outlineWidth ?? 1, { min: 0, max: 10, step: 0.5, unit: '像素', title: '点符号轮廓宽度' }, value => writeSymbolPatch({ outlineWidth: value })),
              ]
            : []),
          ...(geometry === 'line'
            ? [cimNumberRow('nc-line-width', '线宽', symbolSpec?.width ?? 2, { min: 0.5, max: 24, step: 0.5, unit: '像素', title: '线条宽度' }, value => writeSymbolPatch({ width: value }))]
            : []),
          ...(geometry === 'polygon'
            ? [
                createElement(
                  'div',
                  { className: 'dsh-geo-cim-field', key: 'nc-fill-style' },
                  createElement('span', { className: 'dsh-geo-cim-field-label' }, '填充样式'),
                  createElement('div', { className: 'dsh-geo-cim-field-ctl' },
                    createElement('select', {
                      className: 'dsh-geo-input dsh-geo-cim-select',
                      value: symbolSpec?.fill ?? 'solid',
                      disabled: !symbolEnabled,
                      'aria-label': '填充样式',
                      onChange: (e: { target: { value: string } }) => writeSymbolPatch({ fill: e.target.value as GeoSymbolSpec['fill'] }),
                    },
                    createElement('option', { value: 'solid' }, '实心填充'),
                    createElement('option', { value: 'diagonal' }, '斜线填充'),
                    createElement('option', { value: 'cross' }, '十字网格'),
                    createElement('option', { value: 'horizontal' }, '水平线填充')),
                  ),
                ),
                cimColorRow('nc-poly-outline-color', '轮廓颜色', symbolSpec?.outlineColor ?? '#ffffff', '面符号轮廓颜色', value => writeSymbolPatch({ outlineColor: value })),
                cimNumberRow('nc-poly-outline-width', '轮廓宽度', symbolSpec?.outlineWidth ?? 1, { min: 0, max: 12, step: 0.5, unit: '像素', title: '面符号轮廓宽度' }, value => writeSymbolPatch({ outlineWidth: value })),
              ]
            : []),
          ...nonCimStyleExtras,
          simpleColor
            ? cimNumberRow('nc-opacity', '不透明度', Math.round(((renderer?.type === 'simple' ? renderer.opacity : undefined) ?? 1) * 100), { min: 5, max: 100, step: 1, unit: '%', title: '渲染器不透明度' }, value => updateRendererFields(item.id, { opacity: Number((value / 100).toFixed(2)) }))
            : null,
        ].filter(Boolean)
      : []

    const symbolParamsOpen = Boolean(symbolStyleParamsOpen[item.id])
    const cardDisabled = !symbolEnabled

    if (inline) {
      const presets = ['#0f766e', '#2563eb', '#06b6d4', '#22c55e', '#84cc16', '#eab308', '#f97316', '#ef4444', '#ec4899', '#a855f7', '#6366f1', '#78350f', '#64748b', '#1e293b', '#ffffff', '#94a3b8', '#fb7185', '#14b8a6']
      const symbolNodes = cimRef ? (cimDetail ?? []) : (classRenderer ? nonCimParams.filter(n => n?.key !== 'nc-color') : nonCimParams)
      return createElement(
        'div',
        { className: 'dsh-geo-inline-style-editor', key: `inline-style-editor-${item.id}` },
        createElement(
          'div',
          { className: 'dsh-geo-ise-head' },
          createElement('span', null, '修改样式'),
          createElement('span', { className: 'dsh-geo-ise-title', title: inline.title }, inline.title),
          classTarget && classOverride
            ? createElement('button', {
                type: 'button',
                className: 'dsh-geo-mini',
                title: `清除「${inline.title}」的专属样式，恢复使用图层共用符号（不影响其他分类）`,
                onClick: () => editClassSymbol(item.id, classTarget, () => undefined),
              }, '还原共用')
            : null,
          createElement('button', {
            type: 'button',
            className: 'dsh-geo-mini',
            disabled: !symbolConfig,
            onClick: (event: { currentTarget: HTMLElement }) =>
              openSymbolMenu(event, classTarget ? { target: classTarget, label: inline.title } : undefined),
          }, '更换符号'),
          createElement('button', {
            type: 'button',
            className: 'dsh-geo-mini',
            onClick: inline.onClose,
          }, '收起'),
        ),
        createElement(
          'div',
          { className: 'dsh-geo-ise-color-section' },
          createElement('div', { className: 'dsh-geo-style-label', style: { marginBottom: 4 } }, '颜色'),
          createElement(
            'div',
            { className: 'dsh-geo-ise-color-row' },
            createElement(
              'div',
              { className: 'dsh-geo-ise-preset-grid' },
              ...presets.map(c => createElement('button', {
                key: c,
                type: 'button',
                className: 'dsh-geo-ise-preset',
                style: { background: c },
                title: `应用颜色 ${c}`,
                'aria-label': `快捷颜色 ${c}`,
                onClick: () => inline.onPickColor(c),
              })),
            ),
            createElement(ColorPickerField, {
              color: inline.color,
              title: '自定义颜色',
              onChange: inline.onPickColor,
            }),
          ),
        ),
        createElement(
          'div',
          { className: 'dsh-geo-style-params-wrap' },
          ...symbolNodes,
        ),
      )
    }

    // 非单一符号（分类/分级）不显示独立「当前符号」卡片，由上方色块在下方展开修改样式面板。
    if (classRenderer) return null

    return createElement(
      'div',
      { className: `dsh-geo-style${cimRef ? ' is-cim-detail' : ''}` },
      createElement(CurrentSymbolCard, {
        key: 'current-symbol-card',
        preview: nonCimThumbNode,
        name: cimRef ? (cimEntry?.title ?? cimRef.title ?? 'CIM 符号') : nonCimSymbolName,
        subtitle: cimRef ? 'CIM' : classRenderer ? '分类/分级共用' : '内置符号',
        disabled: cardDisabled,
        editExpanded: symbolParamsOpen,
        onChangeSymbol: openSymbolMenu,
        onEditStyle: () => openAndScrollSymbolStyleParams(item.id),
      }),
      createElement(
        'div',
        {
          key: 'symbol-style-params-anchor',
          ref: (el: HTMLDivElement | null): void => {
            if (el) styleParamsRefs.current.set(item.id, el)
            else styleParamsRefs.current.delete(item.id)
          },
          className: 'dsh-geo-style-params-anchor',
          style: { scrollMarginTop: 8 },
        },
        symbolParamsOpen
          ? createElement(
              'div',
              { className: 'dsh-geo-style-params-wrap' },
              createElement(
                'div',
                { className: 'dsh-geo-style-params-head' },
                createElement('span', null, '符号样式参数'),
                createElement('button', {
                  type: 'button',
                  className: 'dsh-geo-mini',
                  onClick: () => setSymbolStyleParamsOpen(prev => ({ ...prev, [item.id]: false })),
                }, '收起'),
              ),
              ...(cimRef ? (cimDetail ?? []) : nonCimParams),
            )
          : null,
      ),
      ...(item.sourceType === 'geotiff' || item.sourceType === 'imageserver'
        ? [
            createElement('span', { className: 'dsh-geo-style-label', key: 'raster-role-label' }, '数据用途'),
            createElement(
              'select',
              {
                key: 'raster-role',
                className: 'dsh-geo-input',
                value: item.rasterRole ?? 'imagery',
                onChange: (event: { target: { value: string } }) =>
                  updateRasterOptions(item.id, { rasterRole: event.target.value as 'imagery' | 'elevation' }),
              },
              createElement('option', { value: 'imagery' }, '普通影像'),
              createElement('option', { value: 'elevation' }, '高程数据（DEM）'),
            ),
            createElement('span', { className: 'dsh-geo-style-label', key: 'terrain-label' }, '三维地形'),
            createElement(
              'label',
              { key: 'terrain', className: 'dsh-geo-style-value', title: '启用后让 SceneView 地面真正起伏' },
              createElement('input', {
                type: 'checkbox',
                checked: item.terrainEnabled === true,
                disabled: item.rasterRole !== 'elevation' || viewMode === '2d',
                onChange: (event: { target: { checked: boolean } }) =>
                  updateRasterOptions(item.id, { terrainEnabled: event.target.checked }),
              }),
              viewMode === '2d' ? ' 需切换三维' : ' 作为地形高程',
            ),
            // 本地 GeoTIFF 可换算英尺→米；ImageServer 的垂直单位由服务定义，不能在此改写。
            ...(item.sourceType === 'geotiff'
              ? [
                  createElement('span', { className: 'dsh-geo-style-label', key: 'unit-label' }, '高度单位'),
                  createElement(
                    'select',
                    {
                      key: 'unit',
                      className: 'dsh-geo-input',
                      value: item.verticalUnit ?? 'meter',
                      disabled: item.rasterRole !== 'elevation',
                      onChange: (event: { target: { value: string } }) =>
                        updateRasterOptions(item.id, { verticalUnit: event.target.value as 'meter' | 'foot' }),
                    },
                    createElement('option', { value: 'meter' }, '米'),
                    createElement('option', { value: 'foot' }, '英尺'),
                  ),
                ]
              : [createElement('span', { className: 'dsh-geo-style-value', key: 'unit-note' }, '高程单位由服务自带')]),
          ]
        : []),
    )
  }

  /** 窄屏（.dsh-geo-panel 容器 ≤1023px，与 CSS 抽屉断点一致）时图层抽屉与样式抽屉互斥，避免打开样式后无法回到图层列表。 */
  const isNarrowDrawerLayout = () =>
    (containerRef.current?.closest('.dsh-geo-panel')?.clientWidth ?? window.innerWidth) <= 1023

  /** 样式面板仅由图层样式按钮/菜单触发：同一图层再次点击则收起；切到另一图层时切换到该图层。 */
  const toggleStylePanel = (id: string) => {
    if (stylingId === id && styleOpen && !propsOpen) {
      setStyleOpen(false)
      setLabelStyleTarget(null)
      return
    }
    setBasemapMenu(null)
    setViewModeMenu(null)
    setLayerMenu(null)
    setPropsOpen(false)
    if (isNarrowDrawerLayout()) setLayersOpen(false)
    setStylingId(id)
    setLabelStyleTarget(null)
    setStyleOpen(true)
  }

  /** 图层属性面板：与图层样式共用右侧抽屉容器，包含透明度与可自定义缩放比例。 */
  const togglePropertiesPanel = (id: string) => {
    if (propsLayerId === id && propsOpen) {
      setPropsOpen(false)
      return
    }
    setBasemapMenu(null)
    setViewModeMenu(null)
    setLayerMenu(null)
    setStyleOpen(false)
    setLabelStyleTarget(null)
    if (isNarrowDrawerLayout()) setLayersOpen(false)
    setPropsLayerId(id)
    setPropsOpen(true)
  }

  const closePropertiesPanel = () => setPropsOpen(false)

  /** 关闭样式面板时一并退出标注样式子视图，下次打开回到标注要素列表。 */
  const closeStylePanel = () => {
    setLabelStyleTarget(null)
    setStyleOpen(false)
  }

  const openLayerMenu = (id: string, event: { currentTarget: HTMLElement }) => {
    setGroupMenu(null)
    if (layerMenu?.id === id) {
      setLayerMenu(null)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const width = 184
    const height = 11 * 30 + 56
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    const top =
      rect.bottom + height + 8 > window.innerHeight ? Math.max(8, rect.top - height - 4) : rect.bottom + 4
    setLayerMenu({ id, left, top })
  }

  const openGroupMenu = (id: string, event: { currentTarget: HTMLElement }) => {
    setLayerMenu(null)
    if (groupMenu?.id === id) {
      setGroupMenu(null)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const width = 176
    const height = 5 * 30 + 16
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    const top =
      rect.bottom + height + 8 > window.innerHeight ? Math.max(8, rect.top - height - 4) : rect.bottom + 4
    setGroupMenu({ id, left, top })
  }

  /** GeoLibre 风格图层色块：按几何类型 + 渲染颜色显示点/线/面，栅格回退为类型图标。 */
  const renderLayerSwatch = (item: GeoLayerDescriptor, geometry?: LayerGeometry) => {
    if (!geometry || geometry === 'raster') {
      return createElement(
        'span',
        { className: 'dsh-geo-layer-icon', title: item.sourceType },
        icon(layerGlyph(item, geometry), 13),
      )
    }
    const renderer = item.renderer
    const color = renderer?.type === 'simple' && renderer.color ? renderer.color : '#0f766e'
    return createElement(
      'span',
      { className: `dsh-geo-swatch is-${geometry}`, title: item.sourceType, 'aria-hidden': true },
      createElement('span', { className: 'dsh-geo-swatch-mark', style: { background: color } }),
    )
  }

  const renderLayerRow = (
    item: GeoLayerDescriptor,
    options?: { draggable?: boolean; inGroup?: boolean },
  ) => {
    const state = layerStates[item.id]
    const hidden = hiddenIds.has(item.id)
    const title = item.title ?? sourceNameOf(item)
    const styleActive = stylingId === item.id && styleOpen
    const rowClasses = [
      'dsh-geo-layer-item',
      options?.inGroup ? 'is-in-group' : '',
      styleActive || (propsOpen && propsLayerId === item.id) ? 'is-active-row' : '',
      hidden ? 'is-hidden' : '',
      options?.draggable && draggedId === item.id ? 'is-dragging' : '',
      options?.draggable && dropTarget?.kind === 'row' && dropTarget.id === item.id && dropTarget.place === 'before' ? 'is-drop-before' : '',
      options?.draggable && dropTarget?.kind === 'row' && dropTarget.id === item.id && dropTarget.place === 'after' ? 'is-drop-after' : '',
    ]
      .filter(Boolean)
      .join(' ')
    // 仅左侧手柄可发起拖拽，避免按钮、重命名输入框等交互被 HTML5 拖拽抢占。
    const dragProps = options?.draggable
      ? {
          onDragOver: (event: DragEventLike) => handleLayerRowDragOver(event, item),
          onDrop: (event: DragEventLike) => handleDrop(event),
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
              {
                className: 'dsh-geo-grip',
                title: '拖拽调整绘制顺序',
                'aria-hidden': true,
                draggable: true,
                onDragStart: (event: DragEventLike) => handleDragStart(event, item.id),
                onDragEnd: handleDragEnd,
              },
              icon(ICON_GRIP, 14),
            )
          : null,
        state && state.state !== 'loaded'
          ? createElement('span', {
              className: `dsh-geo-state is-${state.state}`,
              title: state.state === 'failed' ? state.message ?? '图层加载失败' : '图层加载中',
            })
          : null,
        renderLayerSwatch(item, state?.geometry),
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
          'span',
          { className: 'dsh-geo-type', title: item.sourceType },
          LAYER_TYPE_LABEL[item.sourceType] ?? item.sourceType,
        ),
        createElement(
          'button',
          {
            type: 'button',
            className: `dsh-geo-icon-btn dsh-geo-eye${hidden ? ' is-off' : ''}`,
            title: hidden ? '显示图层（已隐藏，始终显示按钮）' : '显示 / 隐藏图层（悬浮卡片显示）',
            'aria-label': hidden ? '显示图层' : '隐藏图层',
            onClick: () => toggleVisible(item.id),
          },
          icon(hidden ? ICON_EYE_OFF : ICON_EYE, 14),
        ),
        createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-geo-row-more dsh-geo-more',
            title: '更多操作',
            'aria-label': '更多操作',
            onClick: (event: { currentTarget: HTMLElement }) => openLayerMenu(item.id, event),
          },
          '···',
        ),
      ),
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
          style: { left: layerMenu.left, top: layerMenu.top, minWidth: 180 },
        },
        entry('缩放至图层', ICON_ZOOM_IN, () => zoomLayer(item.id), { title: '将地图范围缩放至该图层' }),
        entry(
          '刷新图层',
          ['M13 8a5 5 0 1 1-1.6-3.7', 'M13.2 2.6v3.2H10'],
          () => reloadLayer(item.id),
          { title: '刷新（重新加载数据源）' },
        ),
        entry(
          '图层属性',
          ['M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2Z', 'M8 7.3v4.2', 'M8 4.5h.01'],
          () => togglePropertiesPanel(item.id),
          { active: propsOpen && propsLayerId === item.id, title: '打开图层属性（透明度与自定义缩放比例）' },
        ),
        entry(
          '图层样式',
          ICON_STYLE,
          () => toggleStylePanel(item.id),
          { active: styleOpen && stylingId === item.id, title: '打开图层样式' },
        ),
        entry(
          '属性表',
          ['M2.2 3.2h11.6v9.6H2.2Z', 'M2.2 6.4h11.6', 'M6.4 3.2v9.6'],
          () => {
            setAttrKeyword('')
            setAttrTableId(attrTableId === item.id ? null : item.id)
          },
          {
            disabled: !ATTRIBUTABLE.has(item.sourceType),
            active: attrTableId === item.id,
            title: ATTRIBUTABLE.has(item.sourceType) ? '显示图层属性表（再次点击关闭）' : `${item.sourceType} 暂不支持属性表`,
          },
        ),
        entry(
          '重命名',
          ['M10.8 2.2l3 3-7.6 7.6-3.4.4.4-3.4Z'],
          () => setRenaming({ id: item.id, value: item.title ?? sourceNameOf(item) }),
          { title: '重命名图层' },
        ),
        groupIdOf(item, layerGroups)
          ? entry('移出分组', ['M2.4 8h7.2', 'M6.8 5.4 4.2 8l2.6 2.6', 'M9.6 2.6h3.2a1 1 0 0 1 1 1v8.8a1 1 0 0 1-1 1H9.6'], () => moveLayerToGroup(item.id, undefined), {
              title: '移出当前图层组，保留图层',
            })
          : null,
        createElement(
          'div',
          { key: 'group-picker', className: 'dsh-geo-menu-group-row' },
          createElement('span', { className: 'dsh-geo-menu-group-label' }, '图层组'),
          createElement(
            'select',
            {
              className: 'dsh-geo-menu-group-select',
              value: groupIdOf(item, layerGroups) ?? '',
              'aria-label': '所属图层组',
              onChange: (event: { target: { value: string } }) => moveLayerToGroup(item.id, event.target.value || undefined),
            },
            createElement('option', { value: '' }, '未分组'),
            ...layerGroups.map(group => createElement('option', { key: group.id, value: group.id }, group.title)),
          ),
          createElement(
            'button',
            {
              type: 'button',
              className: 'dsh-geo-menu-group-new',
              title: '新建图层组并将当前图层移入',
              'aria-label': '新建图层组并移入',
              onClick: () => createGroupAndMoveLayer(item.id),
            },
            '+',
          ),
        ),
        entry(
          '弹窗配置',
          ['M2.2 2.6h11.6v10.8H2.2Z', 'M4.2 5.2h7.6', 'M4.2 8h5.6'],
          () => setPopupEditId(item.id),
          { title: '配置弹窗标题与显示字段' },
        ),
        entry(
          exportingId === item.id ? '导出中…' : '导出',
          ['M8 2.2v7.2', 'M5 6.6l3 3 3-3', 'M2.4 11v2.4h11.2V11'],
          () => openExportDialog(item.id),
          {
            disabled: !EXPORTABLE.has(item.sourceType) || exportingId === item.id,
            active: exportDialogId === item.id,
            title: EXPORTABLE.has(item.sourceType)
              ? '打开导出弹窗（GeoJSON / Shapefile）'
              : `${item.sourceType} 暂不支持导出`,
          },
        ),
        entry('移除图层', ICON_TRASH, () => removeDescriptorIds([item.id]), { danger: true }),
      ),
      containerRef.current ?? document.body,
    )
  }

  const renderSymbolMenu = () => {
    if (!symbolMenu) return null
    const item = descriptors.find(descriptor => descriptor.id === symbolMenu.id)
    if (!item) return null
    const geometry = symbolMenu.geometry
    const renderer = item.renderer
    const symbolRenderer =
      !renderer || renderer.type === 'simple' || renderer.type === 'unique-value' || renderer.type === 'class-breaks'
        ? renderer
        : undefined
    // 支持更换符号的渲染器：单值 / 分类（唯一值）/ 分级；其他渲染器（热力图、点密度等）仅可查看。
    const symbolSelectable = !renderer || renderer.type === 'simple' || renderer.type === 'unique-value' || renderer.type === 'class-breaks'
    // 分类内联“更换符号”：高亮取该类别当前生效符号（专属覆盖优先），其余取渲染器共用符号。
    const currentSymbolSpec = symbolMenu.target && isClassRenderer(renderer)
      ? classSymbolOf(renderer, symbolMenu.target)
      : symbolRenderer && 'symbol' in symbolRenderer
        ? symbolRenderer.symbol
        : undefined
    const currentCimId = currentSymbolSpec?.cimRef?.id
    const currentCimSrc = currentSymbolSpec?.cimRef?.src
    const manifest = symbolManifest
    const groups = groupsForGeometry(manifest, geometry)
    // 类别下拉按 family（经典符号 / 矢量符号）分组显示；第一项「全部」与「已上传的符号」置顶。
    const families: Array<{ name: string; items: typeof groups }> = []
    for (const group of groups) {
      const family = families.find(entry => entry.name === group.family)
      if (family) family.items.push(group)
      else families.push({ name: group.family, items: [group] })
    }
    const isSpecialGroup = symbolGroup === ALL_SYMBOLS_GROUP_ID || symbolGroup === CUSTOM_SYMBOLS_GROUP_ID
    const activeGroup = isSpecialGroup || groups.some(group => group.id === symbolGroup)
      ? symbolGroup
      : ALL_SYMBOLS_GROUP_ID
    const query = symbolSearch.trim().toLowerCase()
    const visibleSymbols = activeGroup === CUSTOM_SYMBOLS_GROUP_ID
      ? []
      : filterSymbolsForGallery(manifest, geometry, activeGroup, symbolSearch)
    const visibleCustom = geometry === 'point'
      ? customSymbols.filter(rec => {
          if (query) return rec.title.toLowerCase().includes(query) || rec.id.toLowerCase().includes(query)
          if (activeGroup === CUSTOM_SYMBOLS_GROUP_ID || activeGroup === ALL_SYMBOLS_GROUP_ID) return true
          return false
        })
      : []
    const groupTitle = activeGroup === ALL_SYMBOLS_GROUP_ID
      ? '全部符号'
      : activeGroup === CUSTOM_SYMBOLS_GROUP_ID
        ? '已上传的符号'
        : groups.find(g => g.id === activeGroup)?.title ?? geometryTitleOf(manifest, geometry)
    const geometryTitle = geometryTitleOf(manifest, geometry)
    const canUploadCustom = geometry === 'point' && symbolSelectable

    const chooseSymbol = (entry: SymbolManifestEntry) => {
      // 防御：点/线/面样式严格隔离，任何跨几何类型的符号都不会被写入图层。
      if (entry.geometry !== geometry || !symbolSelectable) return
      // 使尚未返回的智能制图字段采样请求失效，避免选完符号后被异步回包覆盖回分类/分级样式。
      lineSmartSeqRef.current[item.id] = (lineSmartSeqRef.current[item.id] ?? 0) + 1
      if (lineSmartLoading[item.id]) setLineSmartLoading(previous => ({ ...previous, [item.id]: false }))
      // 单一符号直接生效所选 CIM 原生样式（同时清除 url）；分类/分级从某类别内联进入时只覆盖该类别，
      // 否则替换共用基础符号并保留分类配色。
      const nextRenderer = buildRendererWithCimSelection(entry, renderer, geometry, symbolMenu.target)
      applyLineRendererSpec(item.id, nextRenderer)
      setSymbolMenu(null)
    }

    const applyCustomSymbol = (rec: CustomSymbolRecord) => {
      if (geometry !== 'point' || !symbolSelectable) return
      // 图片符号与 CIM / 内置参数互不污染：清除 cimRef、cimColors，选回内置/CIM 时由画廊路径清 url。
      const buildCustomSymbol = (base: GeoSymbolSpec | undefined): GeoSymbolSpec => {
        const nextSymbol: GeoSymbolSpec = { ...(base ?? {}), url: rec.url, size: base?.size ?? 24 }
        delete nextSymbol.cimRef
        delete nextSymbol.cimColors
        return nextSymbol
      }
      if (symbolMenu.target && isClassRenderer(renderer)) {
        const nextRenderer = updateClassSymbol(renderer, symbolMenu.target, (override, shared) => buildCustomSymbol(override ?? shared))
        if (nextRenderer) applyLineRendererSpec(item.id, nextRenderer)
        return
      }
      const nextSymbol = buildCustomSymbol(currentSymbolSpec)
      if (renderer && (renderer.type === 'unique-value' || renderer.type === 'class-breaks')) {
        applyLineRendererSpec(item.id, { ...renderer, symbol: nextSymbol })
      } else {
        applyLineRendererSpec(item.id, {
          type: 'simple',
          ...(renderer?.type === 'simple' ? renderer : {}),
          symbol: nextSymbol,
        })
      }
    }

    const handleUploadChange = (event: { target: HTMLInputElement }) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file || !canUploadCustom) return
      const lower = file.name.toLowerCase()
      if (!lower.endsWith('.svg') && !lower.endsWith('.png')) {
        setSymbolUploadError('仅支持 .svg 或 .png 图片文件')
        return
      }
      void (async () => {
        try {
          const dataUrl = await rasterizeSymbolFileToDataUrl(file, 128)
          const rec: CustomSymbolRecord = {
            id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            title: file.name.replace(/\.(svg|png)$/i, '') || '上传符号',
            url: dataUrl,
            geometry: 'point',
            createdAt: Date.now(),
          }
          const nextList = [rec, ...customSymbols]
          const saved = saveCustomSymbols(nextList)
          // 即使 localStorage 配额超限，本次会话内存中仍保留并应用该符号，同时明确提示用户。
          setCustomSymbols(nextList)
          setSymbolUploadError(saved ? '' : '本地存储空间不足，符号已在本次会话应用但未能持久保存，请删除部分已上传符号后重试')
          applyCustomSymbol(rec)
          setSymbolGroup(CUSTOM_SYMBOLS_GROUP_ID)
        } catch (err) {
          setSymbolUploadError(`符号上传失败：${err instanceof Error ? err.message : String(err)}`)
        }
      })()
    }

    const customTiles = visibleCustom.map(rec => {
      const active = Boolean(currentSymbolSpec?.url && currentSymbolSpec.url === rec.url)
      return createElement(
        'div',
        { key: rec.id, style: { position: 'relative', display: 'inline-flex' } },
        createElement(
          'button',
          {
            type: 'button',
            className: `dsh-geo-sg-tile${active ? ' is-active' : ''}`,
            title: `${rec.title}（已上传符号）`,
            'aria-pressed': active,
            disabled: !symbolSelectable,
            onClick: () => applyCustomSymbol(rec),
          },
          createElement('span', { className: 'dsh-geo-sg-thumb', style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } },
            createElement('img', { src: rec.url, alt: rec.title, style: { width: 28, height: 28, objectFit: 'contain' } }),
          ),
          createElement('span', { className: 'dsh-geo-sg-label' }, rec.title),
        ),
        createElement('button', {
          type: 'button',
          title: `删除已上传符号 ${rec.title}`,
          'aria-label': `删除上传符号 ${rec.title}`,
          style: { position: 'absolute', top: 2, right: 2, border: 0, borderRadius: 8, fontSize: 10, lineHeight: '14px', padding: '0 4px', cursor: 'pointer', background: 'rgba(15,23,42,0.55)', color: '#fff' },
          onClick: (ev: { stopPropagation: () => void }) => {
            ev.stopPropagation()
            const nextList = customSymbols.filter(c => c.id !== rec.id)
            const saved = saveCustomSymbols(nextList)
            if (!saved) setSymbolUploadError('删除后保存到本地存储失败')
            setCustomSymbols(nextList)
          },
        }, '×'),
      )
    })

    const builtInTiles = visibleSymbols.map(entry => {
      const active =
        !currentSymbolSpec?.url &&
        entry.geometry === geometry &&
        (currentCimSrc ? currentCimSrc === entry.src : currentCimId === entry.id)
      const thumb = symbolThumbs[entry.src]
      return createElement(
        'button',
        {
          key: entry.id,
          ref: active ? activeSymbolTileRef : undefined,
          className: `dsh-geo-sg-tile${active ? ' is-active' : ''}`,
          title: entry.title,
          disabled: !symbolSelectable,
          onClick: () => chooseSymbol(entry),
        },
        createElement('span', {
          className: `dsh-geo-sg-thumb${thumb ? '' : ' is-loading'}`,
          dangerouslySetInnerHTML: { __html: thumb ?? '' },
        }),
        createElement('span', { className: 'dsh-geo-sg-label' }, entry.title),
      )
    })

    return createPortal(
      createElement(
        'div',
        {
          className: `dsh-geo-symbol-gallery${
            containerRef.current?.closest('.dsh-geo-panel')?.classList.contains('calcite-mode-dark')
              ? ' calcite-mode-dark'
              : ''
          }`,
          ref: symbolMenuRef,
          style:
            symbolMenu.bottom != null
              ? { left: symbolMenu.left, bottom: symbolMenu.bottom, maxHeight: symbolMenu.maxHeight }
              : { left: symbolMenu.left, top: symbolMenu.top, maxHeight: symbolMenu.maxHeight },
        },
        // 头部：标题（带几何类型徽标）+ 网格/列表切换
        createElement(
          'div',
          { className: 'dsh-geo-sg-head', key: 'head' },
          createElement(
            'span',
            { className: 'dsh-geo-sg-title' },
            '符号样式',
            createElement('span', { className: 'dsh-geo-sg-geo' }, geometryTitle),
          ),
          createElement(
            'div',
            { className: 'dsh-geo-sg-viewtoggle', role: 'group', 'aria-label': '视图' },
            createElement(
              'button',
              {
                className: `dsh-geo-sg-viewbtn${symbolGridView ? ' is-active' : ''}`,
                title: '网格视图',
                'aria-label': '网格视图',
                onClick: () => setSymbolGridView(true),
              },
              '▦',
            ),
            createElement(
              'button',
              {
                className: `dsh-geo-sg-viewbtn${symbolGridView ? '' : ' is-active'}`,
                title: '列表视图',
                'aria-label': '列表视图',
                onClick: () => setSymbolGridView(false),
              },
              '☰',
            ),
          ),
          createElement(
            'button',
            {
              type: 'button',
              className: 'dsh-geo-sg-close',
              title: '关闭符号库',
              'aria-label': '关闭符号库',
              onClick: () => setSymbolMenu(null),
            },
            '×',
          ),
        ),
        // 单类别换符号提示：明确只影响当前类别，其余分类保持原样式。
        symbolMenu.targetLabel
          ? createElement(
              'div',
              {
                key: 'target-scope',
                style: {
                  margin: '0 10px 8px',
                  padding: '5px 8px',
                  borderRadius: 6,
                  border: '1px dashed var(--geo-border)',
                  fontSize: 11,
                  lineHeight: 1.45,
                  color: 'var(--geo-desc)',
                },
              },
              `仅修改「${symbolMenu.targetLabel}」的样式，其他分类不受影响`,
            )
          : null,
        // 搜索框：输入非空时忽略当前类别按 title/id 匹配当前几何类型的符号
        createElement(
          'div',
          { className: 'dsh-geo-sg-cat', key: 'search-row' },
          createElement('span', { className: 'dsh-geo-style-label' }, '搜索'),
          createElement('input', {
            type: 'text',
            className: 'dsh-geo-input dsh-geo-sg-search',
            placeholder: '搜索符号',
            value: symbolSearch,
            'aria-label': '搜索符号',
            onChange: (event: { target: { value: string } }) => setSymbolSearch(event.target.value),
          }),
        ),
        // 类别下拉：第一项「全部」、第二项「已上传的符号」，其余按 family 分组
        createElement(
          'div',
          { className: 'dsh-geo-sg-cat', key: 'cat' },
          createElement('span', { className: 'dsh-geo-style-label' }, '类别'),
          createElement(
            'select',
            {
              className: 'dsh-geo-input dsh-geo-sg-select',
              value: activeGroup,
              disabled: !symbolSelectable,
              onChange: (event: { target: { value: string } }) => setSymbolGroup(event.target.value),
            },
            createElement('option', { key: 'all-symbols', value: ALL_SYMBOLS_GROUP_ID }, '全部'),
            ...(geometry === 'point'
              ? [createElement('option', { key: 'custom-symbols', value: CUSTOM_SYMBOLS_GROUP_ID }, `已上传的符号（${customSymbols.length}）`)]
              : []),
            ...families.map(family =>
              createElement(
                'optgroup',
                { key: family.name, label: family.name },
                ...family.items.map(group =>
                  createElement('option', { key: group.id, value: group.id }, group.title),
                ),
              ),
            ),
          ),
        ),
        createElement(
          'div',
          { className: 'dsh-geo-sg-cat', key: 'upload-row', style: { flexDirection: 'column', alignItems: 'stretch', gap: 4 } },
          createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6 } },
            createElement('button', {
              type: 'button',
              className: 'dsh-geo-mini dsh-geo-sg-upload',
              disabled: !canUploadCustom,
              title: canUploadCustom ? '上传 .svg / .png 图片符号（自动缩放至最长边 ≤128px）' : '上传符号仅对点几何开放，线/面几何不支持图片符号',
              onClick: () => symbolFileInputRef.current?.click(),
            }, '+ 上传符号'),
            geometry !== 'point'
              ? createElement('span', { style: { fontSize: 10.5, color: 'var(--geo-desc)' } }, '仅点符号支持上传图片')
              : createElement('span', { style: { fontSize: 10.5, color: 'var(--geo-desc)' } }, '支持 .svg / .png，最长边 ≤128px'),
          ),
          createElement('input', {
            ref: symbolFileInputRef,
            type: 'file',
            accept: '.svg,.png',
            style: { display: 'none' },
            onChange: handleUploadChange,
          }),
          symbolUploadError
            ? createElement('span', { role: 'alert', style: { fontSize: 10.5, color: '#dc2626' } }, symbolUploadError)
            : null,
        ),
        // 提示
        !symbolSelectable
          ? createElement(
              'p',
              { className: 'dsh-geo-style-empty', key: 'not-selectable' },
              '当前为热力图或点密度样式，不使用基础符号；如需更换符号，请点击上方「位置(单一符号)」卡片切换。',
            )
          : createElement('p', { className: 'dsh-geo-style-empty', key: 'img-hint', style: { margin: '0 8px 4px', fontSize: 10 } }, '图片符号放大时不如矢量符号清晰。'),
        // 缩略图墙（已上传符号 + 内置/CIM 符号合并展示）
        createElement(
          'div',
          {
            className: `dsh-geo-sg-body${symbolGridView ? ' is-grid' : ' is-list'}`,
            key: 'body',
          },
          ...(customTiles.length + builtInTiles.length > 0
            ? [...customTiles, ...builtInTiles]
            : [
                createElement(
                  'p',
                  { className: 'dsh-geo-style-empty', key: 'empty' },
                  query
                    ? '没有匹配的符号'
                    : activeGroup === CUSTOM_SYMBOLS_GROUP_ID
                      ? '尚未上传自定义符号，点击上方「+ 上传符号」添加'
                      : !manifest
                        ? '符号库加载中或不可用…'
                        : '该类别暂无符号',
                ),
              ]),
        ),
        // 底部说明
        createElement(
          'div',
          { className: 'dsh-geo-sg-footer', key: 'footer' },
          createElement('span', null, groupTitle),
          createElement('span', { className: 'dsh-geo-sg-count' }, `${customTiles.length + builtInTiles.length} 个符号`),
        ),
      ),
      document.body,
    )
  }

  const renderLayerGroupBlock = (group: LayerGroupMeta, items: GeoLayerDescriptor[]) => {
    const vis = groupVisibilityState(items, hiddenIds)
    const isDropInto = dropTarget?.kind === 'group' && dropTarget.id === group.id
    const blockClasses = [
      'dsh-geo-group-block',
      group.expanded ? '' : 'is-collapsed',
      draggedGroupId === group.id ? 'is-dragging' : '',
      isDropInto ? 'is-drop-into' : '',
      dropTarget?.kind === 'edge' && dropTarget.id === group.id && dropTarget.place === 'before' ? 'is-drop-before' : '',
      dropTarget?.kind === 'edge' && dropTarget.id === group.id && dropTarget.place === 'after' ? 'is-drop-after' : '',
    ]
      .filter(Boolean)
      .join(' ')
    return createElement(
      'div',
      { key: group.id, className: blockClasses, 'data-group-id': group.id },
      createElement(
        'div',
        {
          className: 'dsh-geo-group-row',
          onDragOver: (event: DragEventLike) => handleGroupHeaderDragOver(event, group.id),
          onDrop: (event: DragEventLike) => handleDrop(event),
        },
        createElement(
          'span',
          {
            className: 'dsh-geo-grip',
            title: items.length > 0 ? '拖拽调整整个图层组的叠放次序' : '空分组暂不参与叠放排序，请先拖入图层',
            'aria-hidden': true,
            draggable: true,
            onDragStart: (event: DragEventLike) => handleGroupDragStart(event, group.id),
            onDragEnd: handleDragEnd,
          },
          icon(ICON_GRIP, 14),
        ),
        createElement(
          'button',
          {
            type: 'button',
            className: `dsh-geo-group-chevron${group.expanded ? ' is-expanded' : ''}`,
            'aria-label': group.expanded ? '折叠图层组' : '展开图层组',
            'aria-expanded': group.expanded,
            title: group.expanded ? '折叠组内图层列表（不影响地图显隐）' : '展开组内图层列表',
            onClick: () => toggleGroupExpanded(group.id),
          },
          icon(['M6 3.2 10.8 8 6 12.8'], 12),
        ),
        createElement(
          'span',
          { className: 'dsh-geo-group-folder', 'aria-hidden': true },
          icon(['M2.2 4.2a1 1 0 0 1 1-1h3.2l1.4 1.6h5a1 1 0 0 1 1 1v6.8a1 1 0 0 1-1 1h-9.6a1 1 0 0 1-1-1Z'], 14),
        ),
        renamingGroup?.id === group.id
          ? createElement('input', {
              className: 'dsh-geo-rename',
              autoFocus: true,
              value: renamingGroup.value,
              'aria-label': '图层组名称',
              onChange: (event: { target: { value: string } }) =>
                setRenamingGroup({ id: group.id, value: event.target.value }),
              onBlur: commitGroupRename,
              onKeyDown: (event: { key: string }) => {
                if (event.key === 'Enter') commitGroupRename()
                if (event.key === 'Escape') setRenamingGroup(null)
              },
            })
          : createElement(
              'span',
              {
                className: 'dsh-geo-group-title',
                title: `${group.title}（双击重命名，可拖拽图层到此）`,
                onDoubleClick: () => setRenamingGroup({ id: group.id, value: group.title }),
              },
              group.title,
            ),
        createElement('span', { className: 'dsh-geo-group-count' }, String(items.length)),
        createElement(
          'button',
          {
            type: 'button',
            className: `dsh-geo-icon-btn dsh-geo-eye${vis === 'none' ? ' is-off' : vis === 'mixed' ? ' is-mixed' : ''}`,
            disabled: items.length === 0,
            title:
              items.length === 0
                ? '空分组，拖入图层后可统一控制显隐'
                : vis === 'all'
                  ? '隐藏组内全部图层'
                  : '显示组内全部图层',
            'aria-label': vis === 'all' ? '隐藏图层组' : '显示图层组',
            onClick: () => setGroupMembersVisible(group.id, vis !== 'all'),
          },
          icon(vis === 'none' ? ICON_EYE_OFF : ICON_EYE, 14),
        ),
        createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-geo-row-more dsh-geo-more',
            title: '图层组操作',
            'aria-label': '图层组更多操作',
            onClick: (event: { currentTarget: HTMLElement }) => openGroupMenu(group.id, event),
          },
          '···',
        ),
      ),
      group.expanded
        ? createElement(
            'div',
            { className: 'dsh-geo-group-children' },
            items.length === 0
              ? createElement(
                  'div',
                  {
                    className: 'dsh-geo-group-empty-drop',
                    onDragOver: (event: DragEventLike) => handleGroupHeaderDragOver(event, group.id),
                    onDrop: (event: DragEventLike) => handleDrop(event),
                  },
                  '拖拽图层到分组标题或此处加入分组',
                )
              : items.map(item => renderLayerRow(item, { draggable: true, inGroup: true })),
          )
        : null,
    )
  }

  const renderGroupMenu = () => {
    if (!groupMenu) return null
    const group = layerGroups.find(candidate => candidate.id === groupMenu.id)
    if (!group) return null
    const groups = layerGroupsRef.current
    const members = descriptors.filter(item => groupIdOf(item, groups) === group.id)
    const entry = (
      label: string,
      paths: string[],
      action: () => void,
      options?: { danger?: boolean; disabled?: boolean; title?: string },
    ) =>
      createElement(
        'button',
        {
          className: `dsh-geo-layer-menu-item${options?.danger ? ' is-danger' : ''}`,
          disabled: options?.disabled,
          title: options?.title,
          onClick: () => {
            setGroupMenu(null)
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
          className: 'dsh-geo-layer-menu dsh-geo-group-menu',
          'data-group-menu': group.id,
          ref: groupMenuRef,
          style: { left: groupMenu.left, top: groupMenu.top, minWidth: 172 },
        },
        entry('全部显示', ICON_EYE, () => setGroupMembersVisible(group.id, true), {
          disabled: members.length === 0,
          title: '显示组内全部图层',
        }),
        entry('全部隐藏', ICON_EYE_OFF, () => setGroupMembersVisible(group.id, false), {
          disabled: members.length === 0,
          title: '隐藏组内全部图层',
        }),
        entry(
          '重命名分组',
          ['M10.8 2.2l3 3-7.6 7.6-3.4.4.4-3.4Z'],
          () => setRenamingGroup({ id: group.id, value: group.title }),
          { title: '重命名图层组' },
        ),
        entry(
          '解散分组',
          ['M2.2 5.2h4.4l1.2 1.4h6v6.2H2.2Z', 'M6 2.6l4 10.8'],
          () => dissolveLayerGroup(group.id),
          { title: '删除分组定义，组内图层保留并移回未分组' },
        ),
        entry('删除分组及图层', ICON_TRASH, () => removeGroupWithLayers(group.id), {
          danger: true,
          title: members.length > 0 ? `同时移除组内 ${members.length} 个图层` : '删除该空分组',
        }),
      ),
      containerRef.current ?? document.body,
    )
  }

  const renderLayerPanel = () => {
    const blocks = buildLayerGroupBlocks(descriptors, layerGroups)
    return createElement(
      'div',
      { className: 'dsh-geo-layer-wrap' },
      createElement(
        'div',
        { className: 'dsh-geo-layer-view' },
        createElement(
          'span',
          { className: 'dsh-geo-view-label', title: '按绘制顺序列出，可拖拽左侧手柄调整叠放次序或拖入图层组' },
          icon(['M8 2.2 13.8 5 8 7.8 2.2 5Z', 'M2.2 8 8 10.8 13.8 8', 'M2.2 11 8 13.8 13.8 11'], 12),
          '绘制顺序',
        ),
        createElement('span', { className: 'dsh-geo-layer-count' }, `${descriptors.length} 个图层`),
        createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-geo-group-add-btn',
            'aria-label': '新建图层组',
            title: '新建图层组（可将图层拖入分组，或在图层 ··· 菜单中指定所属分组）',
            onClick: createLayerGroup,
          },
          icon(['M9.2 2.8H3.2v10.4h9.6V6.6L9.2 2.8Z', 'M8.8 8h4.4', 'M11 5.8v4.4'], 12),
          '图层组',
        ),
      ),
      activeTerrain
        ? createElement(
            'div',
            { className: 'dsh-geo-layer-hint', title: '该数据源当前作为 SceneView.ground 的高程地形' },
            `当前地形：${activeTerrain.title ?? sourceNameOf(activeTerrain)}${
              activeTerrain.sourceType === 'geotiff'
                ? `（${activeTerrain.verticalUnit === 'foot' ? '英尺→米' : '米'}）`
                : ''
            }`,
          )
        : null,
      createElement(
        'div',
        { className: 'dsh-geo-layer-scroll' },
        descriptors.length === 0 && layerGroups.length === 0
          ? createElement('p', { className: 'dsh-geo-layer-empty' }, '没有数据图层。请从底部工具条添加数据，或点击右上角「图层组」新建分组。')
          : createElement(
              'div',
              { className: 'dsh-geo-groups' },
              blocks.map(block =>
                block.type === 'layer'
                  ? renderLayerRow(block.item, { draggable: true })
                  : renderLayerGroupBlock(block.group, block.items),
              ),
            ),
      ),
    )
  }

  const renderPropertiesPanel = () => {
    const item = descriptors.find(descriptor => descriptor.id === propsLayerId)
    if (!item) {
      return createElement(
        'div',
        { className: 'dsh-geo-style-panel' },
        createElement(
          'div',
          { className: 'dsh-geo-side-head dsh-geo-style-head' },
          createElement('span', null, '属性 Properties'),
          createElement(
            'button',
            { type: 'button', className: 'dsh-geo-side-close', 'aria-label': '关闭图层属性面板', onClick: closePropertiesPanel },
            '×',
          ),
        ),
        createElement('p', { className: 'dsh-geo-style-empty' }, '图层已被移除，请重新选择图层查看属性。'),
      )
    }
    return createElement(LayerPropertiesPanel, {
      key: item.id,
      title: item.title ?? sourceNameOf(item),
      sourceType: item.sourceType,
      typeLabel: LAYER_TYPE_LABEL[item.sourceType] ?? item.sourceType,
      opacity: item.opacity ?? 1,
      scaleRange: scaleRangeOf(item),
      onOpacityChange: value => updateLayerStyle(item.id, { opacity: value }),
      onScaleRangeChange: next => updateScaleRange(item.id, next),
      onClose: closePropertiesPanel,
    })
  }

  const renderStylePanel = () => {
    const item = descriptors.find(descriptor => descriptor.id === stylingId)
    const geometry = item ? layerStates[item.id]?.geometry : undefined
    const geometryLabel = geometry ? geometry.charAt(0).toUpperCase() + geometry.slice(1) : 'Layer'

    // 标注样式子面板：从「标注要素」里的某个标注类进入，返回后仍在标注要素分区。
    if (item && labelStyleTarget && labelStyleTarget.layerId === item.id) {
      const labeling = normalizeLabeling(item.labeling)
      const targetClass = labeling.classes.find(cls => cls.id === labelStyleTarget.classId)
      if (targetClass) {
        return createElement(
          'div',
          { className: 'dsh-geo-style-panel is-label-style' },
          createElement(
            'div',
            { className: 'dsh-geo-side-head dsh-geo-style-head' },
            createElement(
              'button',
              {
                type: 'button',
                className: 'dsh-geo-label-back',
                title: '返回标注要素',
                'aria-label': '返回标注要素',
                onClick: () => setLabelStyleTarget(null),
              },
              '‹',
            ),
            createElement('span', { className: 'dsh-geo-label-style-title' }, '标注样式'),
            createElement(
              'button',
              {
                type: 'button',
                className: 'dsh-geo-side-close',
                title: '返回标注要素',
                'aria-label': '关闭标注样式',
                onClick: () => setLabelStyleTarget(null),
              },
              '×',
            ),
          ),
          createElement(
            'div',
            { className: 'dsh-geo-style-sub' },
            `${targetClass.name || targetClass.field || '标注类'} · ${item.title ?? sourceNameOf(item)}`,
          ),
          createElement(
            'div',
            { className: 'dsh-geo-side-body dsh-geo-label-style-body' },
            createElement(LabelStyleEditor, {
              style: targetClass.style,
              geometry: geometry === 'point' || geometry === 'line' || geometry === 'polygon' ? geometry : undefined,
              onChange: patch => updateLabelClassStyle(item.id, targetClass.id, patch),
            }),
          ),
          createElement('div', { className: 'dsh-geo-style-footer' }, '修改即时生效 · 无需应用'),
        )
      }
    }

    // 点 / 线 / 面向量图层共用「标注要素」分区；栅格图层不显示。
    const labelable = Boolean(item && STYLEABLE_COLOR.has(item.sourceType) && geometry !== 'raster')
    const labeling = item ? normalizeLabeling(item.labeling) : null
    const labelCount = labeling?.classes.length ?? 0

    return createElement(
      'div',
      { className: 'dsh-geo-style-panel' },
      createElement(
        'div',
        { className: 'dsh-geo-side-head dsh-geo-style-head' },
        createElement('span', null, '样式 Style'),
        createElement('span', { className: 'dsh-geo-geom-badge' }, geometryLabel),
        createElement(
          'button',
          {
            className: 'dsh-geo-side-close',
            title: '关闭样式面板',
            'aria-label': '关闭样式面板',
            onClick: closeStylePanel,
          },
          '×',
        ),
      ),
      item
        ? createElement('div', { className: 'dsh-geo-style-sub' }, `${item.title ?? sourceNameOf(item)} · ${item.sourceType}`)
        : null,
      createElement(
        'div',
        { className: 'dsh-geo-side-body' },
        item
          ? [
              STYLEABLE_COLOR.has(item.sourceType)
                ? createElement(
                'div',
                { className: `dsh-geo-style-section${styleSectionOpen ? '' : ' is-collapsed'}`, key: 'section' },
                createElement(
                  'button',
                  {
                    className: 'dsh-geo-style-section-head',
                    'aria-expanded': styleSectionOpen,
                    onClick: () => setStyleSectionOpen(open => !open),
                  },
                  createElement('span', { className: 'dsh-geo-style-chev' }, '▾'),
                  createElement('span', null, '符号与颜色'),
                  createElement(
                    'span',
                    { className: 'dsh-geo-style-sec-badge' },
                    !item.renderer || item.renderer.type === 'simple'
                      ? 'Simple'
                      : item.renderer.type === 'unique-value'
                        ? '唯一值'
                        : item.renderer.type === 'class-breaks'
                          ? '分级'
                          : item.renderer.type === 'heatmap'
                            ? '热力图'
                            : 'Simple',
                  ),
                ),
                styleSectionOpen
                  ? createElement(
                      'div',
                      { className: 'dsh-geo-style-section-body' },
                      geometry === 'line'
                        ? renderLineSmartMapping(item)
                        : geometry === 'point' || geometry === 'polygon'
                          ? renderFeatureSmartMapping(item, geometry)
                          : null,
                      item.renderer && (item.renderer.type === 'unique-value' || item.renderer.type === 'class-breaks')
                        ? createElement('p', { className: 'dsh-geo-style-empty', style: { padding: '6px 2px', fontSize: 11 }, key: 'class-swatch-hint' }, '点击上方分级色块或值列表中的色块，即可在下方展开修改样式面板。')
                        : createElement('p', { className: 'dsh-geo-style-empty', style: { padding: '6px 2px', fontSize: 11 }, key: 'single-symbol-hint' }, '下方「当前符号」可更换符号并点击「修改样式」调整参数。'),
                      renderStyleEditor(item),
                    )
                  : null,
              )
                : null,
              labelable
                ? createElement(
                    'div',
                    {
                      className: `dsh-geo-style-section dsh-geo-label-section${labelSectionOpen ? '' : ' is-collapsed'}`,
                      key: 'label-section',
                    },
                    createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-geo-style-section-head',
                        'aria-expanded': labelSectionOpen,
                        onClick: () => setLabelSectionOpen(open => !open),
                      },
                      createElement('span', { className: 'dsh-geo-style-chev' }, '▾'),
                      createElement('span', null, '标注要素'),
                      createElement(
                        'span',
                        { className: 'dsh-geo-style-sec-badge' },
                        labelCount > 0 ? `${labelCount} 类` : '标注',
                      ),
                    ),
                    labelSectionOpen
                      ? createElement(
                          'div',
                          { className: 'dsh-geo-style-section-body' },
                          createElement(LabelingSection, {
                            fields: layerFields[item.id] ?? [],
                            labeling: item.labeling,
                            onChange: next => updateLayerLabeling(item.id, next),
                            onEditStyle: classId => setLabelStyleTarget({ layerId: item.id, classId }),
                          }),
                        )
                      : null,
                  )
                : null,
            ]
          : createElement(
              'p',
              { className: 'dsh-geo-style-empty' },
              '点击图层「···」菜单中的「样式」，即可在此调整颜色与符号。',
            ),
      ),
      createElement('div', { className: 'dsh-geo-style-footer' }, '修改即时生效 · 无需应用'),
    )
  }

  const renderBasemapMenu = () => {
    if (!basemapMenu) return null
    return createPortal(
      createElement(
        'div',
        {
          className: 'dsh-geo-basemap-menu',
          ref: basemapMenuRef,
          style: { left: basemapMenu.left, top: basemapMenu.top },
        },
        ...basemapItems.map(item =>
          createElement(
            'button',
            {
              key: item.id,
              className: `dsh-geo-menu-item${item.id === basemapId ? ' is-active' : ''}${item.disabled ? ' is-disabled' : ''}`,
              disabled: item.disabled,
              title: item.disabled ? (item.disabledReason ?? '当前不可用') : item.label,
              onClick: () => {
                setBasemapMenu(null)
                selectBasemap(item.id)
              },
            },
            item.label,
          ),
        ),
        createElement('div', { className: 'dsh-geo-menu-sep' }),
        createElement(
          'button',
          {
            className: 'dsh-geo-menu-item',
            onClick: () => {
              setBasemapMenu(null)
              openDialog('basemap')
            },
          },
          '底图配置…',
        ),
      ),
      containerRef.current ?? document.body,
    )
  }

  const renderViewModeMenu = () => {
    if (!viewModeMenu) return null
    const entries: { id: 'auto' | '2d' | '3d'; label: string; hint: string }[] = [
      { id: 'auto', label: '自动', hint: '三维图层或地形 DEM 触发三维' },
      { id: '2d', label: '2D', hint: '强制二维 MapView' },
      { id: '3d', label: '3D', hint: '强制三维 SceneView' },
    ]
    return createPortal(
      createElement(
        'div',
        {
          className: 'dsh-geo-viewmode-menu',
          ref: viewModeMenuRef,
          style: { left: viewModeMenu.left, top: viewModeMenu.top },
        },
        ...entries.map(entry =>
          createElement(
            'button',
            {
              key: entry.id,
              className: `dsh-geo-menu-item${viewMode === entry.id ? ' is-active' : ''}`,
              title: entry.hint,
              onClick: () => {
                setViewMode(entry.id)
                setViewModeMenu(null)
              },
            },
            entry.label,
          ),
        ),
      ),
      containerRef.current ?? document.body,
    )
  }

  /** 导出图层弹窗：独立于数据导入弹窗，支持 GeoJSON / Shapefile 格式卡片选择。 */
  const renderExportDialog = () => {
    if (!exportDialogId) return null
    const item = descriptors.find(descriptor => descriptor.id === exportDialogId)
    if (!item) return null
    const canExport = EXPORTABLE.has(item.sourceType)
    return createElement(ExportLayerDialog, {
      key: item.id,
      title: item.title ?? sourceNameOf(item),
      sourceType: item.sourceType,
      typeLabel: LAYER_TYPE_LABEL[item.sourceType] ?? item.sourceType,
      canExport,
      disabledReason: `${item.sourceType} 暂不支持导出（仅矢量图层支持 GeoJSON / Shapefile）`,
      exporting: exportingId === item.id,
      error: exportDialogError,
      downloadedName: exportDoneName,
      onClose: closeExportDialog,
      onExport: (format, baseName) => void exportLayer(item, format, baseName),
    })
  }

  const renderDialog = () => {

    if (dialog === 'none') return null

    if (layerPick) {
      const isEmptyLayer = (name: string) => (layerPick.layerCounts?.[name] ?? -1) === 0
      const selectableLayers = layerPick.layers.filter(name => !isEmptyLayer(name))
      const allPicked = selectableLayers.length > 0 && selectableLayers.every(name => pickedLayers.includes(name))
      const toggleLayer = (name: string) => {
        if (isEmptyLayer(name)) return
        setPickedLayers(previous =>
          previous.includes(name) ? previous.filter(item => item !== name) : [...previous, name],
        )
      }
      const toggleAll = () => {
        setPickedLayers(allPicked ? [] : [...selectableLayers])
      }
      const isFileImportPick = layerPick.kind === 'filegdb' && dialog === 'file'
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
          layerPick.layers.map(name => {
            const empty = isEmptyLayer(name)
            const fsEntries =
              layerPick.kind === 'featureserver'
                ? ((layerPick.descriptor.metadata?.arcgisLayers ?? []) as { id: number; name: string }[])
                : []
            const fsId = fsEntries.find(item => item.name === name)?.id
            const labelText = empty
              ? `${name}（空图层）`
              : fsId === undefined ? name : `${name} (id: ${fsId})`
            return createElement(
              'label',
              {
                key: name,
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '3px 0',
                  cursor: empty ? 'not-allowed' : 'pointer',
                  ...(empty ? { opacity: 0.55 } : {}),
                },
              },
              createElement('input', {
                type: 'checkbox',
                disabled: empty,
                checked: !empty && pickedLayers.includes(name),
                onChange: () => toggleLayer(name),
              }),
              createElement('span', null, labelText),
            )
          }),
        ),
        dialogErrorNode,
        createElement(
          'div',
          { className: 'dsh-geo-row' },
          createElement('button', {
            className: 'dsh-geo-btn',
            onClick: () => {
              setLayerPick(null)
              setPickedLayers([])
              if (isFileImportPick) setDialog('none')
            },
          }, isFileImportPick ? '取消' : '返回工作区'),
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
        tiandituDisabled: tdAvail.disabled,
        tiandituDisabledReason: tdAvail.reason,
        onSave: input => void saveBasemapConfig(input),
        onClose: closeDialog,
      })
    }

    if (dialog === 'workspace') {
      const segments = workspace?.path ? workspace.path.split('/') : []
      const list = workspace?.entries ?? []
      return mask(
        dialogHead('从工作区添加'),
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
        dialogHead('从文件添加'),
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
            onDrop: (event: { preventDefault(): void; dataTransfer: DataTransfer }) => {
              event.preventDefault()
              setDragOver(false)
              void handleDropzoneDrop(event.dataTransfer)
            },
          },
          icon(ICON_UPLOAD, 26),
          createElement('strong', null, '点击选择文件，或拖拽文件 / .gdb 文件夹到此处'),
          createElement(
            'span',
            { className: 'dsh-geo-hint' },
            '支持 FileGDB（拖入 .gdb 文件夹或上传 .gdb.zip）/ Shapefile(zip) / GeoTIFF / GeoJSON / CSV，可多选',
          ),
        ),
        busy ? createElement('p', { className: 'dsh-geo-hint' }, '正在解析文件…') : null,
        dialogErrorNode,
      )
    }

    if (dialog === 'url') {
      const urlField = (label: string, node: ReactNode) =>
        createElement(
          'label',
          { className: 'dsh-geo-bm-field' },
          createElement('span', { className: 'dsh-geo-bm-field-label' }, label),
          node,
        )
      const urlText = (key: keyof UrlFormState, placeholder: string, password = false) =>
        createElement('input', {
          className: 'dsh-geo-input',
          type: password ? 'password' : 'text',
          placeholder,
          value: urlForm[key] as string,
          onChange: (event: { target: { value: string } }) =>
            updateUrlForm({ [key]: event.target.value } as Partial<UrlFormState>),
        })
      const urlSelect = (
        key: keyof UrlFormState,
        options: Array<{ value: string; label: string }>,
      ) =>
        createElement(
          'select',
          {
            className: 'dsh-geo-input dsh-geo-select',
            value: urlForm[key] as string,
            onChange: (event: { target: { value: string } }) =>
              updateUrlForm({ [key]: event.target.value } as Partial<UrlFormState>),
          },
          ...options.map(option =>
            createElement('option', { value: option.value, key: option.value }, option.label),
          ),
        )
      const urlToggle = (key: keyof UrlFormState, label: string) =>
        createElement(
          'label',
          {
            className: 'dsh-geo-row is-start',
            style: { gap: 6, alignItems: 'center', fontSize: 12, cursor: 'pointer' },
          },
          createElement('input', {
            type: 'checkbox',
            checked: Boolean(urlForm[key]),
            onChange: (event: { target: { checked: boolean } }) =>
              updateUrlForm({ [key]: event.target.checked } as Partial<UrlFormState>),
          }),
          createElement('span', null, label),
        )
      const grid = (...children: ReactNode[]) =>
        createElement('div', { className: 'dsh-geo-bm-grid' }, ...children)

      const type = urlType
      const arcgisService =
        type === 'mapserver'
          ? 'MapServer'
          : type === 'featureserver'
            ? 'FeatureServer'
            : type === 'imageserver'
              ? 'ImageServer'
              : type === 'sceneserver'
                ? 'SceneServer'
                : type === 'vectortileserver'
                  ? 'VectorTileServer'
                  : ''
      const placeholder =
        type === 'auto'
          ? 'https://example.com/...'
          : arcgisService
            ? `https://server/arcgis/rest/services/x/${arcgisService}`
            : type === 'tiles3d'
              ? 'https://server/tileset.json'
              : type === 'wms'
                ? 'https://server/geoserver/wms'
                : type === 'wmts'
                  ? 'https://server/geoserver/gwc/service/wmts'
                  : type === 'xyz'
                    ? 'https://server/tiles/{z}/{x}/{y}.png'
                    : type === 'csv'
                      ? 'https://example.com/points.csv'
                      : 'https://example.com/points.geojson'

      const isArcgis = arcgisService !== ''

      return mask(
        dialogHead('从 URL 添加'),
        createElement(
          'p',
          { className: 'dsh-geo-hint' },
          '先选择数据类型，再按需填写该类型的参数；选择“自动识别”时使用探测结果。',
        ),
        createElement('input', {
          className: 'dsh-geo-input',
          placeholder,
          value: addValue,
          autoFocus: true,
          onChange: (event: { target: { value: string } }) => setAddValue(event.target.value),
          onKeyDown: (event: { key: string }) => {
            if (event.key === 'Enter') void addUrl()
          },
        }),
        grid(
          urlField(
            '数据类型',
            createElement(
              'select',
              {
                className: 'dsh-geo-input dsh-geo-select',
                value: urlType,
                onChange: (event: { target: { value: SourceType | 'auto' } }) => {
                  setUrlType(event.target.value)
                  setUrlForm(DEFAULT_URL_FORM)
                },
              },
              ...URL_TYPE_OPTIONS.map(option =>
                createElement('option', { value: option.value, key: option.value }, option.label),
              ),
            ),
          ),
          urlField('CRS（可选，如 EPSG:3857）', urlText('crs', '留空按探测结果')),
        ),
        grid(urlField('请求头（可选，每行 Key: Value 或 JSON）', urlText('headers', 'Authorization: Bearer …'))),
        type === 'xyz'
          ? grid(
              urlField(
                '瓦片方案',
                urlSelect('xyzScheme', [
                  { value: 'xyz', label: 'XYZ（左上原点）' },
                  { value: 'tms', label: 'TMS（左下原点）' },
                ]),
              ),
              urlField('瓦片大小', urlText('tileSize', '默认 256')),
              urlField('最小层级', urlText('minZoom', '如 0')),
              urlField('最大层级', urlText('maxZoom', '如 18')),
              urlField('子域名', urlText('subDomains', 'a,b,c（可选）')),
            )
          : null,
        type === 'wms'
          ? createElement(
              'div',
              null,
              grid(
                urlField('图层（逗号分隔）', urlText('wmsLayers', '如 0,1 或 ns:layer')),
                urlField(
                  '版本',
                  urlSelect('wmsVersion', [
                    { value: '1.3.0', label: '1.3.0' },
                    { value: '1.1.1', label: '1.1.1' },
                  ]),
                ),
                urlField('样式（可选，数量与图层一致）', urlText('wmsStyles', '如 default,line；默认样式可留空占位')),
                urlField('图片格式', urlText('wmsFormat', 'image/png')),
              ),
              urlToggle('wmsTransparent', '透明背景'),
            )
          : null,
        type === 'wmts'
          ? grid(
              urlField('Layer', urlText('wmtsLayer', '如 img_w')),
              urlField('Style', urlText('wmtsStyle', '默认 default')),
              urlField('TileMatrixSet', urlText('wmtsMatrixSet', '如 GoogleMapsCompatible')),
              urlField('Format', urlText('wmtsFormat', '如 image/png')),
              urlField(
                '请求方式',
                urlSelect('wmtsServiceMode', [
                  { value: 'KVP', label: 'KVP' },
                  { value: 'RESTful', label: 'RESTful' },
                ]),
              ),
            )
          : null,
        type === 'csv'
          ? createElement(
              'div',
              null,
              grid(
                urlField(
                  '几何字段方式',
                  urlSelect('csvGeometryKind', [
                    { value: 'coordinates', label: '经度 + 纬度字段' },
                    { value: 'wkt', label: 'WKT 几何字段' },
                  ]),
                ),
                urlForm.csvGeometryKind === 'coordinates'
                  ? urlField('经度字段', urlText('csvLongitudeField', '如 lon / x；无表头用 col0'))
                  : urlField('WKT 字段', urlText('csvWktField', '如 wkt / geometry；无表头用 col0')),
                urlForm.csvGeometryKind === 'coordinates'
                  ? urlField('纬度字段', urlText('csvLatitudeField', '如 lat / y；无表头用 col1'))
                  : null,
                urlField('分隔符（可选）', urlText('csvDelimiter', '默认自动识别；制表符填 \\t')),
                urlField('编码（可选）', urlText('csvEncoding', '默认 UTF-8，可填 GBK')),
              ),
              urlToggle('csvHasHeader', '第一行是字段名（取消后字段名为 col0、col1…）'),
            )
          : null,
        isArcgis
          ? grid(
              type === 'featureserver'
                ? urlField('Layer ID（默认 0）', urlText('arcgisLayerId', '如 0'))
                : null,
              type === 'mapserver'
                ? urlField('子图层 ID（可选，逗号分隔）', urlText('arcgisSublayers', '如 0,2；留空显示全部'))
                : null,
              urlField('Token（可选）', urlText('arcgisToken', '服务需要的 token', true)),
              urlField('附加 URL 查询参数（JSON，可选）', urlText('arcgisQuery', '{"key":"value"}')),
            )
          : null,
        type === 'imageserver'
          ? createElement(
              'div',
              null,
              grid(
                urlField(
                  '用途',
                  urlSelect('rasterRole', [
                    { value: 'imagery', label: '普通影像' },
                    { value: 'elevation', label: '高程数据' },
                  ]),
                ),
              ),
              urlToggle('terrainEnabled', '作为三维地形加载（需用途=高程数据；单位由服务自带）'),
            )
          : null,
        type === 'tiles3d'
          ? grid(urlField('tileset.json 地址（可选）', urlText('tilesetUrl', '留空使用当前 URL')))
          : null,
        type === 'auto'
          ? createElement(
              'p',
              { className: 'dsh-geo-hint' },
              '自动识别会联网探测服务类型；若结果不符合预期，请在上方选择具体类型后重试。',
            )
          : null,
        dialogErrorNode,
        submitRow('加载', () => void addUrl(), busy || addValue.trim() === ''),
      )
    }

    const jsonTabButton = (value: 'edit' | 'help', label: string) =>
      createElement(
        'button',
        {
          type: 'button',
          className: `dsh-geo-tab${jsonTab === value ? ' is-active' : ''}`,
          onClick: () => setJsonTab(value),
        },
        label,
      )

    const jsonExamples = [
      '// ════════ 在线服务：ref.kind = "url" ════════',
      '',
      '// GeoJSON',
      '{',
      '  "id": "demo-geojson",',
      '  "sourceType": "geojson",',
      '  "title": "示例点位",',
      '  "ref": { "kind": "url", "url": "https://example.com/points.geojson" }',
      '}',
      '',
      '// CSV（经纬度字段映射）',
      '{',
      '  "id": "demo-csv",',
      '  "sourceType": "csv",',
      '  "ref": { "kind": "url", "url": "https://example.com/points.csv" },',
      '  "csv": { "geometryKind": "coordinates", "longitudeField": "lon", "latitudeField": "lat", "delimiter": ",", "hasHeader": true }',
      '}',
      '',
      '// WMS（layers 必须是数组）',
      '{',
      '  "id": "demo-wms",',
      '  "sourceType": "wms",',
      '  "crs": "EPSG:4326",',
      '  "ref": { "kind": "url", "url": "https://example.com/geoserver/wms" },',
      '  "wms": { "layers": ["topp:states"], "styles": ["default"], "version": "1.3.0", "format": "image/png", "transparent": true }',
      '}',
      '',
      '// WMTS',
      '{',
      '  "id": "demo-wmts",',
      '  "sourceType": "wmts",',
      '  "ref": { "kind": "url", "url": "https://example.com/wmts" },',
      '  "wmts": { "layer": "img_w", "style": "default", "tileMatrixSet": "GoogleMapsCompatible", "format": "image/png", "serviceMode": "KVP" }',
      '}',
      '',
      '// 切片图层（XYZ / TMS）',
      '{',
      '  "id": "demo-xyz",',
      '  "sourceType": "xyz",',
      '  "ref": { "kind": "url", "url": "https://example.com/tiles/{z}/{x}/{y}.png" },',
      '  "xyz": { "tileScheme": "xyz", "tileSize": 256, "minZoom": 0, "maxZoom": 18 }',
      '}',
      '',
      '// ArcGIS MapServer：sublayers 选择子图层，query 是附加 URL 查询参数',
      '{',
      '  "id": "demo-mapserver",',
      '  "sourceType": "mapserver",',
      '  "ref": { "kind": "url", "url": "https://server/arcgis/rest/services/x/MapServer" },',
      '  "arcgis": { "sublayers": [0, 2], "token": "<可选 token>", "query": { "key": "value" } }',
      '}',
      '',
      '// ArcGIS FeatureServer：layerId 选择单个要素图层',
      '{ "id": "demo-feature", "sourceType": "featureserver", "ref": { "kind": "url", "url": "https://server/arcgis/rest/services/x/FeatureServer" }, "arcgis": { "layerId": 0 } }',
      '',
      '// 3D Tiles',
      '{',
      '  "id": "demo-tiles3d",',
      '  "sourceType": "tiles3d",',
      '  "ref": { "kind": "url", "url": "https://example.com/tileset.json" }',
      '}',
      '',
      '// ════════ 本地文件：ref.kind = "workspacePath" ════════',
      '',
      '// Shapefile(zip)，相对路径按当前会话工作区解析',
      '{',
      '  "id": "demo-shp",',
      '  "sourceType": "shapefile",',
      '  "ref": { "kind": "workspacePath", "path": "data/points.zip" }',
      '}',
      '',
      '// FileGDB(zip)：layerName 指定库内图层',
      '{',
      '  "id": "demo-gdb",',
      '  "sourceType": "filegdb",',
      '  "ref": { "kind": "workspacePath", "path": "data/survey.gdb" },',
      '  "filegdb": { "layerName": "parcel" }',
      '}',
      '',
      '// GeoTIFF：高程数据可开启三维地形',
      '{',
      '  "id": "demo-dem",',
      '  "sourceType": "geotiff",',
      '  "ref": { "kind": "workspacePath", "path": "data/dem.tif" },',
      '  "rasterRole": "elevation",',
      '  "terrainEnabled": true',
      '}',
      '',
      '// ════════ 以下三种 ref 由系统生成，不要手写 ════════',
      '',
      '// attachment：对话附件的内部 id，geo_probe 返回中常见',
      '{ "id": "att-1", "sourceType": "geojson", "ref": { "kind": "attachment", "attachmentId": "<附件id>", "name": "points.geojson" } }',
      '',
      '// dataUri：把小文件内容 base64 后直接写进 JSON（内联数据）',
      '{ "id": "inline-1", "sourceType": "geojson", "ref": { "kind": "dataUri", "dataUri": "data:application/json;base64,eyJ0eXBlIjoiRmVhdHVyZUNvbGxlY3Rpb24ifQ==", "name": "inline.geojson" } }',
      '',
      '// hostAsset：宿主转换后的内部地址，由工具自动生成',
      '{ "id": "asset-1", "sourceType": "geojson", "ref": { "kind": "hostAsset", "url": "/dsh-geo/files/<任务id>/points.geojson" } }',
    ].join('\n')

    return mask(
      dialogHead('从 JSON 添加'),
      createElement(
        'div',
        { className: 'dsh-geo-tabs' },
        jsonTabButton('edit', '编辑'),
        jsonTabButton('help', '说明'),
      ),
      jsonTab === 'edit'
        ? createElement(
            'div',
            { className: 'dsh-geo-tab-body' },
            createElement(
              'p',
              { className: 'dsh-geo-hint' },
              '粘贴一个 GeoLayerDescriptor（geo_probe 的返回值可直接使用），id、sourceType、ref 为必填。',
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
        : createElement(
            'div',
            { className: 'dsh-geo-tab-body' },
            createElement(
              'p',
              { className: 'dsh-geo-hint' },
              '用途：把一段 GeoLayerDescriptor 直接加成图层，最常用的是粘贴 geo_probe 工具的返回结果。id、sourceType、ref 为必填。',
            ),
            createElement(
              'p',
              { className: 'dsh-geo-hint' },
              '在线服务用 ref.kind = "url"：geojson / csv / xyz / wms / wmts / tiles3d / mapserver / featureserver / imageserver / sceneserver / vectortileserver。',
            ),
            createElement(
              'p',
              { className: 'dsh-geo-hint' },
              '本地文件用 ref.kind = "workspacePath"（当前会话工作区内的路径，可写相对路径）：shapefile(zip) / filegdb(zip) / geotiff / geojson / csv。其中 shapefile、filegdb、geotiff 只支持本地文件，不能用 url。',
            ),
            createElement(
              'p',
              { className: 'dsh-geo-hint' },
              '日常只需要 url 和 workspacePath 两种 ref。另外三种由系统生成、不要手写：attachment 是对话附件的内部 id；dataUri 是把小文件内容 base64 后直接写进 JSON（内联数据，上传小文件时内部使用）；hostAsset 是宿主转换后的内部地址。它们会出现在 geo_probe 的返回里，原样粘贴即可。',
            ),
            createElement('pre', { className: 'dsh-geo-code' }, jsonExamples),
            createElement(
              'p',
              { className: 'dsh-geo-hint' },
              '类型参数：WMS 必须提供 wms.layers；styles 若填写，数量须与 layers 一致。WMTS 必须提供 wmts.layer。FeatureServer 用 arcgis.layerId，MapServer 用 arcgis.sublayers；arcgis.token 或 ref.headers 可传鉴权，arcgis.query 只表示附加 URL 查询参数。XYZ 层级须为 0..30 整数且 minZoom ≤ maxZoom。',
            ),
          ),
    )
  }

  const hasKey = Boolean(config?.tianditu.hasKey || config?.tianditu.key)
  const activeTerrain = descriptors.find(item => item.terrainEnabled && item.rasterRole === 'elevation')
  const effectiveTheme = theme
  const panelClasses = [
    'dsh-geo-panel',
    effectiveTheme === 'dark' ? 'calcite-mode-dark' : '',
    layersOpen ? 'layers-open' : '',
    styleOpen || propsOpen ? 'style-open' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const viewModeLabel = viewMode === 'auto' ? '自动' : viewMode === '2d' ? '2D' : '3D'
  const styledLayer = descriptors.find(descriptor => descriptor.id === stylingId)
  const attrLayer = attrTableId ? descriptors.find(descriptor => descriptor.id === attrTableId) : undefined
  const popupLayer = popupEditId ? descriptors.find(descriptor => descriptor.id === popupEditId) : undefined
  const infoCoord =
    viewState && viewState.longitude != null && viewState.latitude != null
      ? `${viewState.longitude.toFixed(4)}, ${viewState.latitude.toFixed(4)}`
      : '—'
  const infoZoom = viewState ? viewState.zoom.toFixed(2) : '—'
  const infoAltitude = viewState?.altitude != null ? formatInfoAltitude(viewState.altitude) : '—'
  const infoHeading = viewState ? `${viewState.heading.toFixed(1)}°` : '—'
  const infoTilt = viewState ? `${viewState.tilt.toFixed(1)}°` : '—'
  const infoBbox = viewState?.bbox ? viewState.bbox.map(value => value.toFixed(4)).join(', ') : '—'
  const infoCrs = viewState?.crs ?? (viewType === '3d' ? 'Globe' : 'EPSG:3857')

  return createElement(
    'div',
    { className: panelClasses, 'data-basemap': basemapId },
    createElement(
      'div',
      { className: 'dsh-geo-workbench' },
      createElement(
        'aside',
        { className: 'dsh-geo-side dsh-geo-side-layers', hidden: !layersOpen, 'aria-label': '图层面板' },
        createElement(
          'div',
          { className: 'dsh-geo-side-head' },
          createElement('span', null, '图层'),
          createElement(
            'button',
            {
              className: 'dsh-geo-side-close',
              title: '关闭图层面板',
              'aria-label': '关闭图层面板',
              onClick: () => setLayersOpen(false),
            },
            '×',
          ),
        ),
        createElement('div', { className: 'dsh-geo-side-body' }, renderLayerPanel()),
      ),
      createElement(
        'div',
        { className: 'dsh-geo-map-wrap' },
        createElement('div', { ref: containerRef, className: 'dsh-geo-map' }),
        createElement(LegendCard, {
          layers: descriptors,
          onHideLayer: (id: string) => updateDescriptorFields(id, { legendVisible: false }),
        }),
        styleApplying
          ? createElement(
              'div',
              { className: 'dsh-geo-style-apply', role: 'status', 'aria-live': 'polite' },
              createElement(
                'div',
                { className: 'dsh-geo-style-apply-card' },
                createElement('span', { className: 'dsh-geo-style-apply-spinner', 'aria-hidden': true }),
                createElement('span', null, '正在更新图层样式…'),
              ),
            )
          : null,
        createElement(
          'div',
          { className: 'dsh-geo-toolbar' },
          toolButton({
            title: '从文件添加',
            label: '',
            paths: ICON_FILE,
            extraClass: 'dsh-geo-tool-add-item dsh-geo-tool-add-file',
            onClick: () => openDialog('file'),
          }),
          toolButton({
            title: '从 URL 添加',
            label: '',
            paths: ICON_URL,
            extraClass: 'dsh-geo-tool-add-item dsh-geo-tool-add-url',
            onClick: () => openDialog('url'),
          }),
          toolButton({
            title: '从工作区添加',
            label: '',
            paths: ICON_FOLDER,
            extraClass: 'dsh-geo-tool-add-item dsh-geo-tool-add-workspace',
            onClick: () => openDialog('workspace'),
          }),
          toolButton({
            title: '从 JSON 添加',
            label: '',
            paths: ICON_JSON,
            extraClass: 'dsh-geo-tool-add-item dsh-geo-tool-add-json',
            onClick: () => openDialog('json'),
          }),
          createElement('span', { className: 'dsh-geo-divider' }),
          toolButton({
            title: layersOpen ? '关闭图层面板' : '打开图层面板',
            label: '图层',
            paths: ICON_LAYERS,
            active: layersOpen,
            extraClass: 'dsh-geo-tool-layers',
            onClick: () => {
              setBasemapMenu(null)
              setViewModeMenu(null)
              const nextOpen = !layersOpen
              if (nextOpen && isNarrowDrawerLayout()) {
                setStyleOpen(false)
                setLabelStyleTarget(null)
              }
              setLayersOpen(nextOpen)
            },
          }),
          toolButton({
            title: '底图切换与配置（天地图 / 自定义底图）',
            label: '底图',
            paths: ICON_BASEMAP_SWITCH,
            accent: !hasKey,
            disabled: basemapItems.length === 0,
            onClick: event => {
              const wasOpen = Boolean(basemapMenu)
              setViewModeMenu(null)
              if (wasOpen) {
                setBasemapMenu(null)
                return
              }
              const rect = event.currentTarget.getBoundingClientRect()
              const width = 148
              const height = (basemapItems.length + 1) * 30 + 18
              const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8))
              setBasemapMenu({ left, top: Math.max(8, rect.top - height - 6) })
            },
          }),
          viewType === '3d'
            ? toolButton({
                title: '重置方向（指北）',
                label: '指北',
                paths: ICON_COMPASS,
                disabled: !sessionReady,
                onClick: () => sessionRef.current?.resetOrientation(),
              })
            : null,
          createElement('span', { className: 'dsh-geo-divider' }),
          createElement(
            'button',
            {
              className: 'dsh-geo-tool dsh-geo-tool-viewmode',
              title: `二三维切换：${viewModeLabel}（点击切换）`,
              'aria-label': `二三维切换：${viewModeLabel}`,
              onClick: (event: { currentTarget: HTMLElement }) => {
                const wasOpen = Boolean(viewModeMenu)
                setBasemapMenu(null)
                if (wasOpen) {
                  setViewModeMenu(null)
                  return
                }
                const rect = event.currentTarget.getBoundingClientRect()
                const width = 96
                const height = 3 * 30 + 16
                const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8))
                setViewModeMenu({ left, top: Math.max(8, rect.top - height - 6) })
              },
            },
            createElement('span', { className: 'dsh-geo-tool-label' }, viewModeLabel),
          ),
        ),
      ),
      createElement(
        'aside',
        {
          className: 'dsh-geo-side dsh-geo-side-style',
          hidden: !(styleOpen || propsOpen),
          'aria-label': propsOpen ? '图层属性面板' : '样式面板',
        },
        propsOpen ? renderPropertiesPanel() : renderStylePanel(),
      ),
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
    notice
      ? createElement(
          'div',
          {
            className: 'dsh-geo-error',
            style: { background: 'rgba(240, 195, 109, 0.16)', borderColor: 'rgba(240, 195, 109, 0.55)', color: 'inherit' },
          },
          createElement('span', null, notice),
          createElement('button', {
            type: 'button',
            className: 'dsh-geo-error-close',
            title: '关闭此提示',
            onClick: () => setNotice(null),
          }, '×'),
        )
      : null,
    attrLayer
      ? createElement(AttributeTable, {
          key: `${attrLayer.id}:${attrKeyword}`,
          descriptor: attrLayer,
          title: attrLayer.title ?? sourceNameOf(attrLayer),
          bridge,
          initialKeyword: attrKeyword,
          onSelectionChange: (indices: number[]) => {
            const session = sessionRef.current
            if (!session) return
            const entry = layersRef.current.get(attrLayer.id)
            if (indices.length === 0 || !entry) {
              session.clearHighlight()
              return
            }
            void session.highlightFeatures(entry.layer, indices).catch(() => undefined)
          },
          onClose: () => {
            sessionRef.current?.clearHighlight()
            setAttrKeyword('')
            setAttrTableId(null)
          },
        })
      : null,
    popupLayer
      ? createElement(PopupEditor, {
          key: popupLayer.id,
          descriptor: popupLayer,
          title: popupLayer.title ?? sourceNameOf(popupLayer),
          fields: layerFields[popupLayer.id] ?? [],
          onSave: (popup: GeoPopupSpec) => {
            updateLayerPopup(popupLayer.id, popup)
            setPopupEditId(null)
          },
          onClose: () => setPopupEditId(null),
        })
      : null,
    createElement(
      'footer',
      { className: 'dsh-geo-footer', 'aria-label': '地图信息' },
      createElement(
        'span',
        { className: 'dsh-geo-info-coord', title: '地图中心坐标（WGS84 经纬度）' },
        `坐标: ${infoCoord}`,
      ),
      createElement('span', { className: 'dsh-geo-info-zoom' }, `缩放: ${infoZoom}`),
      createElement(
        'span',
        { className: 'dsh-geo-info-alt', title: '视点高度（二维视图按可视范围估算）' },
        `视点高度: ${infoAltitude}`,
      ),
      createElement('span', { className: 'dsh-geo-info-heading' }, `方位角: ${infoHeading}`),
      createElement('span', { className: 'dsh-geo-info-tilt' }, `俯仰角: ${infoTilt}`),
      createElement(
        'span',
        { className: 'dsh-geo-info-bbox', title: infoBbox === '—' ? '当前可视范围' : `边界框: ${infoBbox}` },
        `边界框: ${infoBbox}`,
      ),
      createElement('span', { className: 'dsh-geo-info-crs', title: '地图显示坐标系' }, `Map CRS: ${infoCrs}`),
    ),
    createElement('input', {
      ref: fileInputRef,
      type: 'file',
      multiple: true,
      style: { display: 'none' },
      accept: '.zip,.tif,.tiff,.cog,.geojson,.csv',
      onChange: (event: { target: HTMLInputElement }) => void handleFiles(event.target.files),
    }),
    renderDialog(),
    renderExportDialog(),
    renderLayerMenu(),
    renderGroupMenu(),
    renderSymbolMenu(),
    renderBasemapMenu(),
    renderViewModeMenu(),
  )
}
