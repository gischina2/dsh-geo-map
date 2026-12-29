/**
 * 面图层大要素的「视野内重复标注」。
 *
 * ArcGIS 的面标注每个面只在单个内点（通常是质心）放置一次标注。放大进入大面的一角后，
 * 内点落在视野外，地图上就看不到这个面的标注；同时小面的标注又常因放不进面内被隐藏。
 *
 * 这里的做法是：创建仅用于标注的伴随点图层（透明点符号），复用原图层的 LabelClass
 * （表达式 / where / 比例范围 / 文字样式），把文字铺在视野内的采样点上，并把源图层面标注
 * 静音（where=1=2）避免双重渲染。
 *
 * 大数据量保护（防止主线程卡死）：
 * - 源图层查询带 geometry 视野过滤 + num 上限 + 只取必要字段（非 outFields:['*']）；
 * - 单要素探针次数收敛 + 环包围盒快速排除 + 屏幕空间网格间距去重（O(n) 空间索引，不做两两比较）；
 * - 采样计算分片让出主线程（单片预算内检查 seq 与总截止时间，超时立即返回已采样点）；
 * - 伴随图层增量状态本地记录（不再每次 queryFeatures 查 OID 再全删全加）；标注类不变时不重复赋值；
 * - 扩展事件（extent 防抖 + stationary 静止兜底）统一合并调度，交互期间不空转轮询；
 * - 所有异步链路带 seq 守卫，图层移除 / 视图销毁时完整移除监听、取消调度与删除伴随图层。
 */
import type { ArcgisModule } from '../arcgis'
import {
  LabelGridIndex,
  POLYGON_MAX_COMPANION_POINTS,
  POLYGON_MAX_SAMPLE_FEATURES,
  computeTileExtents,
  createCoalescedScheduler,
} from './labelPerf'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PolygonLabelOverlayOptions {
  arcgis: ArcgisModule
  map: any
  view: any
  viewType: '2d' | '3d'
  /** 缩放 / 拖动 / 动画期间为 true，暂不采样，避免与交互抢主线程。 */
  isBusy?: () => boolean
}

export interface PolygonLabelOverlay {
  register(layer: any): void
  refresh(layer: any): void
  unregister(layer: any): void
  bringToTop(): void
  companionLayers(): any[]
  destroy(): void
}

const COMPANION_OID = '__dshLblOid'
export const POLYGON_SAMPLE_MAX_FEATURES = POLYGON_MAX_SAMPLE_FEATURES
export const POLYGON_COMPANION_MAX_POINTS = POLYGON_MAX_COMPANION_POINTS
const MAX_POINTS_PER_FEATURE = 4
const REFRESH_DELAY_MS = 220
/** 采样分片单次最长同步执行毫秒数（超过则让出主线程一次）。 */
const SLICE_YIELD_MS = 10
/** 单次面采样几何计算的总时间预算（超时保留已算出的点，保证不产生长任务）。 */
const COMPUTE_DEADLINE_MS = 120

/** 原字段类型 → 伴随点图层可用字段类型（oid 复制成 integer，保留属性表达式引用）。 */
const FIELD_TYPE_MAP: Record<string, string> = {
  string: 'string',
  integer: 'integer',
  'small-integer': 'small-integer',
  double: 'double',
  single: 'single',
  date: 'date',
  guid: 'guid',
  'global-id': 'global-id',
  'big-integer': 'big-integer',
}

/** 单个网格单元内的候选探针（中心优先，再向四角扩散）。 */
const CELL_PROBES: [number, number][] = [
  [0.5, 0.5],
  [0.33, 0.33],
  [0.67, 0.33],
  [0.33, 0.67],
  [0.67, 0.67],
]

export interface BBoxBox {
  xmin: number
  ymin: number
  xmax: number
  ymax: number
}

interface OverlayEntry {
  source: any
  companion: any
  fields: string[]
  /** 源图层原始的标注类（未静音），用于构造伴随点层的标注。 */
  rawClasses: any[]
  companionClassKey: string
  visibleWatch: any
  scheduler: { schedule(delayMs?: number): void; cancel(): void }
  running: boolean
  pending: boolean
  destroyed: boolean
  lastPointsKey: string
  /** 伴随图层当前已有的要素 OID（本地维护，避免每次刷新再 queryFeatures 查一遍）。 */
  appliedOids: number[]
  /** 最近一次成功拉取的视野内候选要素（字号/样式变化时无需重新查询源图层）。 */
  lastFeatures: any[]
  /** 上一次候选要素查询对应的视野键（视野未变时跳过源空间查询）。 */
  lastExtentKey: string
  /** 单调递增序号：使过期的异步查询 / 采样结果失效。 */
  seq: number
}

interface SamplePoint {
  x: number
  y: number
  attributes: Record<string, any>
}

function toClassArray(layer: any): any[] {
  const raw = layer?.labelingInfo
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  if (typeof raw.toArray === 'function') return raw.toArray()
  if (typeof raw.length === 'number') return Array.from(raw as ArrayLike<any>)
  return []
}

function isPolygonLayer(layer: any): boolean {
  const geometry = layer?.geometryType
  return geometry === 'polygon' || geometry === 'multipolygon'
}

function hasActiveLabels(layer: any): boolean {
  if (!isPolygonLayer(layer)) return false
  if (toClassArray(layer).length === 0) return false
  if (typeof layer.__dshLabelSpecEnabled === 'boolean') return layer.__dshLabelSpecEnabled
  return layer.labelsVisible === true || layer.__dshResumeLabels === true
}

/** 交互期间 / 交互结束后的恢复冷却期内，源图层标注处于临时隐藏状态。 */
function labelsHiddenByInteraction(layer: any): boolean {
  return layer?.labelsVisible === false && layer?.__dshResumeLabels === true
}

function buildFields(source: any): any[] {
  const fields: any[] = [{ name: COMPANION_OID, alias: 'ID', type: 'oid' }]
  const seen = new Set<string>([COMPANION_OID])
  const raw: any[] = Array.isArray(source?.fields) ? source.fields : []
  for (const field of raw) {
    const name = field?.name
    if (typeof name !== 'string' || !name || seen.has(name)) continue
    const rawType = String(field?.type ?? '')
    const type = rawType === 'oid' ? 'integer' : FIELD_TYPE_MAP[rawType]
    if (!type) continue
    seen.add(name)
    const def: any = {
      name,
      alias: typeof field.alias === 'string' && field.alias ? field.alias : name,
      type,
    }
    if (field.domain) def.domain = field.domain
    fields.push(def)
    if (fields.length >= 64) break
  }
  return fields
}

function classConfigKey(classes: any[]): string {
  try {
    return JSON.stringify(classes.map(lc => (typeof lc?.toJSON === 'function' ? lc.toJSON() : lc)))
  } catch {
    return String(classes.length)
  }
}

function buildCompanionClasses(arcgis: ArcgisModule, rawClasses: any[]): any[] {
  const out: any[] = []
  for (const labelClass of rawClasses) {
    try {
      let clone: any = null
      if (typeof labelClass?.clone === 'function') clone = labelClass.clone()
      else if (typeof labelClass?.toJSON === 'function') clone = new arcgis.LabelClass(labelClass.toJSON())
      if (!clone) continue
      // 伴随层是点要素：用点标签的居中锚点，文字落在采样点中心。
      clone.labelPlacement = 'center-center'
      clone.repeatLabel = false
      // 采样点已通过屏幕空间网格做了最小间距去重；这里仍关闭二次全局避让，
      // 避免相邻面采样点互相隐藏造成「有的面有标签、有的面没标签」。
      clone.deconflictionStrategy = 'none'
      out.push(clone)
    } catch {
      // 单个标注类克隆失败时跳过，其余标注照常显示。
    }
  }
  return out
}

/** 计算每个 ring 的包围盒，供 pointInRings 快速排除不相交 ring。 */
export function computeRingBBoxes(rings: any[]): Array<BBoxBox | null> {
  return rings.map(ring => {
    let xmin = Infinity
    let ymin = Infinity
    let xmax = -Infinity
    let ymax = -Infinity
    if (Array.isArray(ring)) {
      for (const point of ring) {
        const x = point?.[0]
        const y = point?.[1]
        if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) continue
        if (x < xmin) xmin = x
        if (y < ymin) ymin = y
        if (x > xmax) xmax = x
        if (y > ymax) ymax = y
      }
    }
    if (!Number.isFinite(xmin) || !(xmax >= xmin) || !(ymax >= ymin)) return null
    return { xmin, ymin, xmax, ymax }
  })
}

export function pointInRings(x: number, y: number, rings: any[], ringBBoxes?: Array<BBoxBox | null>): boolean {
  let inside = false
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r]
    if (!Array.isArray(ring) || ring.length < 3) continue
    const rb = ringBBoxes?.[r]
    if (rb && (x < rb.xmin || x > rb.xmax || y < rb.ymin || y > rb.ymax)) continue
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i]?.[0]
      const yi = ring[i]?.[1]
      const xj = ring[j]?.[0]
      const yj = ring[j]?.[1]
      if (typeof xi !== 'number' || typeof yi !== 'number' || typeof xj !== 'number' || typeof yj !== 'number') continue
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}

export function ringsBbox(rings: any[]): BBoxBox | null {
  let xmin = Infinity
  let ymin = Infinity
  let xmax = -Infinity
  let ymax = -Infinity
  for (const ring of rings) {
    if (!Array.isArray(ring)) continue
    for (const point of ring) {
      const x = point?.[0]
      const y = point?.[1]
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) continue
      if (x < xmin) xmin = x
      if (y < ymin) ymin = y
      if (x > xmax) xmax = x
      if (y > ymax) ymax = y
    }
  }
  if (!Number.isFinite(xmin) || !Number.isFinite(ymin) || xmax <= xmin || ymax <= ymin) return null
  return { xmin, ymin, xmax, ymax }
}

/**
 * 估算面标注锚点：优先面积加权质心（在面内时），否则在包围盒网格中找一个面内点。
 * 复用已计算的 ringBBoxes 做快速排除，避免反复全顶点扫描。
 */
export function polygonLabelAnchor(
  rings: any[],
  ringBBoxes?: Array<BBoxBox | null>,
  bbox?: BBoxBox | null,
): { x: number; y: number } | null {
  const box = bbox === undefined ? ringsBbox(rings) : bbox
  if (!box) return null
  const boxes = ringBBoxes ?? computeRingBBoxes(rings)
  const origin = rings[0]?.[0]
  let ox = 0
  let oy = 0
  if (Array.isArray(origin) && Number.isFinite(origin[0]) && Number.isFinite(origin[1])) {
    ox = origin[0]
    oy = origin[1]
  }
  let twiceArea = 0
  let cx = 0
  let cy = 0
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 3) continue
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = ring[i]?.[0] - ox
      const ay = ring[i]?.[1] - oy
      const bx = ring[j]?.[0] - ox
      const by = ring[j]?.[1] - oy
      if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)) continue
      const cross = ax * by - bx * ay
      twiceArea += cross
      cx += (ax + bx) * cross
      cy += (ay + by) * cross
    }
  }
  if (Math.abs(twiceArea) > 1e-9) {
    const x = ox + cx / (3 * twiceArea)
    const y = oy + cy / (3 * twiceArea)
    if (Number.isFinite(x) && Number.isFinite(y) && pointInRings(x, y, rings, boxes)) return { x, y }
  }
  const width = box.xmax - box.xmin
  const height = box.ymax - box.ymin
  const fractions = [0.5, 0.35, 0.65, 0.2, 0.8]
  for (const fy of fractions) {
    for (const fx of fractions) {
      const x = box.xmin + width * fx
      const y = box.ymin + height * fy
      if (pointInRings(x, y, rings, boxes)) return { x, y }
    }
  }
  return { x: (box.xmin + box.xmax) / 2, y: (box.ymin + box.ymax) / 2 }
}

function labelFontSizeOf(rawClasses: any[]): number {
  const size = Number(rawClasses?.[0]?.symbol?.font?.size ?? rawClasses?.[0]?.symbol?.size)
  return Number.isFinite(size) && size > 0 ? size : 13
}

export function createPolygonLabelOverlay(options: PolygonLabelOverlayOptions): PolygonLabelOverlay {
  const { arcgis, map, view, viewType } = options
  const entries = new Map<any, OverlayEntry>()
  let destroyed = false
  let extentWatch: any = null
  let stationaryWatch: any = null

  const yieldToMain = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

  const destroyEntry = (entry: OverlayEntry) => {
    if (entry.destroyed) return
    entry.destroyed = true
    entry.seq += 1
    entry.scheduler.cancel()
    try {
      entry.visibleWatch?.remove?.()
    } catch {
      // watch 已随图层销毁
    }
    try {
      if (entry.companion) {
        map.remove(entry.companion)
        entry.companion.destroy?.()
      }
    } catch {
      // 地图/视图销毁过程中忽略
    }
    entries.delete(entry.source)
  }

  const syncCompanionClasses = (entry: OverlayEntry) => {
    if (!entry.companion) return
    const current = toClassArray(entry.source)
    if (current.length > 0) {
      const muted = current.every((lc: any) => String(lc?.where ?? '').trim() === '1=2')
      if (!muted || entry.rawClasses.length === 0) {
        entry.rawClasses = current
        // 面标注改由伴随点层全权渲染：where='1=2' 与 labelsVisible=false 双保险静音源图层，
        // 只在当前未静音时写一次 labelingInfo。
        try {
          const mutedClasses = current.map((lc: any) => {
            try {
              const clone = typeof lc?.clone === 'function' ? lc.clone() : new arcgis.LabelClass(lc.toJSON())
              clone.where = '1=2'
              return clone
            } catch {
              return lc
            }
          })
          entry.source.labelingInfo = mutedClasses
        } catch {
          // 源图层不可写时保留原生标注
        }
      }
      // 直接保持源图层 labelsVisible=false（不只靠 where='1=2'）：避免 ArcGIS 源标注图层视图
      // 在几十万面要素上仍执行属性过滤/几何遍历/工作线程排标签任务；标签由伴随点层全权渲染。
      try {
        if (entry.source.labelsVisible !== false) entry.source.labelsVisible = false
      } catch {
        // ignore
      }
    }
    try {
      const key = classConfigKey(entry.rawClasses)
      if (key !== entry.companionClassKey) {
        entry.companion.labelingInfo = buildCompanionClasses(arcgis, entry.rawClasses)
        entry.companionClassKey = key
      }
    } catch {
      // 标注类克隆异常时保留上一次的标注配置
    }
  }

  const syncCompanionState = (entry: OverlayEntry) => {
    const { source, companion } = entry
    if (!companion) return
    try {
      companion.visible = source.visible !== false
    } catch {
      // ignore
    }
    // 交互隐藏期间（labelsVisible=false 且带恢复标记）保持伴随层同步隐藏，
    // 并打上恢复标记，交互结束由会话统一恢复。
    const hiddenByInteraction = labelsHiddenByInteraction(companion) || labelsHiddenByInteraction(source)
    try {
      if (hiddenByInteraction) {
        companion.__dshResumeLabels = true
        companion.labelsVisible = false
      } else {
        if ('__dshResumeLabels' in companion) companion.__dshResumeLabels = false
        companion.labelsVisible = hasActiveLabels(source)
      }
    } catch {
      // ignore
    }
  }

  const scheduleEntry = (entry: OverlayEntry, delay: number) => {
    if (entry.destroyed) return
    entry.scheduler.schedule(delay)
  }

  /**
   * 面要素的可见采样（分片让出主线程 + 屏幕空间最小间距去重）：
   * - 内点在视野内：放一个锚点标注；
   * - 内点不在视野内（大面放大一角等）：在可见区域交集布网格采样若干点；
   * - 所有候选点都经过 LabelGridIndex 最小间距过滤，相邻密集小面不会堆叠出上万字标签。
   */
  const computePoints = async (
    entry: OverlayEntry,
    features: any[],
    extent: any,
    isStale: () => boolean,
  ): Promise<SamplePoint[]> => {
    const width = extent.xmax - extent.xmin
    const height = extent.ymax - extent.ymin
    if (!(width > 0) || !(height > 0)) return []
    const viewW = Number(view?.width) > 0 ? Number(view.width) : 1280
    const viewH = Number(view?.height) > 0 ? Number(view.height) : 800
    const fontSize = labelFontSizeOf(entry.rawClasses)
    // 文本宽度通常约为字号的 6~8 倍，高度约 1.8 倍：用椭圆归一化间距避免标签相互压盖。
    const grid = new LabelGridIndex(Math.min(200, Math.max(48, fontSize * 6.5)), Math.min(44, Math.max(16, fontSize * 1.8)))
    const points: SamplePoint[] = []
    const deadline = performance.now() + COMPUTE_DEADLINE_MS
    let sliceStart = performance.now()

    const addPoint = (feature: any, x: number, y: number, rings: any[], boxes: Array<BBoxBox | null>): boolean => {
      if (!pointInRings(x, y, rings, boxes)) return false
      const px = ((x - extent.xmin) / width) * viewW
      const py = ((extent.ymax - y) / height) * viewH
      if (!grid.add(px, py)) return false
      const attributes: Record<string, any> = {}
      const raw = feature?.attributes ?? {}
      for (const field of entry.fields) {
        const value = raw[field]
        if (value !== undefined) attributes[field] = value
      }
      points.push({ x, y, attributes })
      return true
    }

    for (let index = 0; index < features.length; index++) {
      if (points.length >= POLYGON_COMPANION_MAX_POINTS) break
      if (isStale()) return points
      const now = performance.now()
      if (now - sliceStart >= SLICE_YIELD_MS) {
        if (now > deadline) return points
        await yieldToMain()
        if (isStale() || entry.destroyed) return points
        sliceStart = performance.now()
      }
      const feature = features[index]
      const rings = feature?.geometry?.rings
      if (!Array.isArray(rings) || rings.length === 0) continue
      const boxes = computeRingBBoxes(rings)
      const bbox = ringsBbox(rings)
      if (!bbox) continue
      const anchor = polygonLabelAnchor(rings, boxes, bbox)
      let added = 0
      if (
        anchor &&
        anchor.x >= extent.xmin &&
        anchor.x <= extent.xmax &&
        anchor.y >= extent.ymin &&
        anchor.y <= extent.ymax
      ) {
        if (addPoint(feature, anchor.x, anchor.y, rings, boxes)) continue
      }
      const ix0 = Math.max(bbox.xmin, extent.xmin)
      const iy0 = Math.max(bbox.ymin, extent.ymin)
      const ix1 = Math.min(bbox.xmax, extent.xmax)
      const iy1 = Math.min(bbox.ymax, extent.ymax)
      if (!(ix1 > ix0) || !(iy1 > iy0)) continue
      const iw = ix1 - ix0
      const ih = iy1 - iy0
      const pw = (iw / width) * viewW
      const ph = (ih / height) * viewH

      let cols = 1
      let rows = 1
      if (pw * ph >= 320 * 240) {
        cols = 2
        rows = 2
      }
      if (ph < 100 && pw >= 600) {
        cols = Math.min(4, Math.max(1, Math.round(pw / 300)))
        rows = 1
      }
      if (pw < 140 && ph >= 400) {
        rows = Math.min(4, Math.max(1, Math.round(ph / 280)))
        cols = 1
      }
      const budget = Math.min(MAX_POINTS_PER_FEATURE, cols * rows)
      const cellW = iw / cols
      const cellH = ih / rows
      for (let row = 0; row < rows && added < budget; row++) {
        for (let col = 0; col < cols && added < budget; col++) {
          if (points.length >= POLYGON_COMPANION_MAX_POINTS) break
          const x0 = ix0 + cellW * col
          const y0 = iy0 + cellH * row
          for (const [px, py] of CELL_PROBES) {
            if (addPoint(feature, x0 + cellW * px, y0 + cellH * py, rings, boxes)) {
              added++
              break
            }
          }
        }
      }
      if (added === 0) {
        // 极细 / 凹形面在网格里没采到：做一次轻量补充扫描（6×4，避免密集凹面逐点全量扫描）。
        const scanX = 6
        const scanY = 4
        for (let row = 0; row < scanY && added === 0; row++) {
          for (let col = 0; col < scanX && added === 0; col++) {
            if (points.length >= POLYGON_COMPANION_MAX_POINTS) break
            const x = ix0 + (iw * (col + 0.5)) / scanX
            const y = iy0 + (ih * (row + 0.5)) / scanY
            if (addPoint(feature, x, y, rings, boxes)) added++
          }
        }
      }
    }
    return points
  }

  const applyPoints = async (entry: OverlayEntry, points: SamplePoint[], seq: number) => {
    const companion = entry.companion
    if (!companion || entry.destroyed) return
    const key = JSON.stringify(
      points.map(point => [
        Math.round(point.x * 100) / 100,
        Math.round(point.y * 100) / 100,
        ...entry.fields.map(field => point.attributes[field] ?? null),
      ]),
    )
    if (key === entry.lastPointsKey) return
    try {
      await companion.load?.()
      if (entry.destroyed || !entry.companion || seq !== entry.seq) return
      const deleteFeatures = entry.appliedOids.map(objectId => ({ objectId }))
      // 不在 attributes 中传 objectIdField：客户端 FeatureLayer 要求 OID 由系统分配，
      // 显式指定会导致整批 addFeatures 失败（之前因此伴随层一直为空）。
      const addFeatures = points.map(point => ({
        geometry: {
          type: 'point',
          x: point.x,
          y: point.y,
          spatialReference: view.spatialReference,
        },
        attributes: { ...point.attributes },
      }))
      if (deleteFeatures.length === 0 && addFeatures.length === 0) {
        entry.lastPointsKey = key
        return
      }
      const result = await companion.applyEdits({ deleteFeatures, addFeatures })
      if (entry.destroyed || seq !== entry.seq) return
      const addedResults: any[] = Array.isArray(result?.addFeatureResults) ? result.addFeatureResults : []
      const nextOids: number[] = []
      for (const item of addedResults) {
        if (typeof item?.objectId === 'number') nextOids.push(item.objectId)
      }
      if (nextOids.length === points.length) {
        entry.appliedOids = nextOids
      } else if (typeof companion.queryObjectIds === 'function') {
        try {
          const ids = await companion.queryObjectIds({ where: '1=1' })
          if (!entry.destroyed && Array.isArray(ids)) entry.appliedOids = ids.map(Number).filter(Number.isFinite)
        } catch {
          // 查询失败时保留已知 OID 子集，下次刷新再对齐
        }
      }
      entry.lastPointsKey = key
    } catch {
      // 数据刷新失败时保留上一次的采样点，下一次视图变化再重试。
    }
  }

  const runEntry = async (entry: OverlayEntry) => {
    if (entry.destroyed) return
    if (entry.running) {
      entry.pending = true
      return
    }
    // 交互中或交互刚结束的冷却期内不写入采样点：延后到交互结束（由 stationary/extent 事件 + 兜底重试触发）。
    if (options.isBusy?.() || labelsHiddenByInteraction(entry.source) || labelsHiddenByInteraction(entry.companion)) {
      entry.pending = true
      scheduleEntry(entry, 250)
      return
    }
    if (entry.source?.visible === false) {
      syncCompanionState(entry)
      return
    }
    entry.running = true
    const seq = ++entry.seq
    try {
      const source = entry.source
      const extent = view?.extent
      if (!source || entry.destroyed) return
      if (!extent || !(extent.width > 0) || !(extent.height > 0)) return
      const extentSnapshot = {
        type: 'extent' as const,
        xmin: extent.xmin,
        ymin: extent.ymin,
        xmax: extent.xmax,
        ymax: extent.ymax,
        spatialReference: extent.spatialReference ?? view.spatialReference,
      }
      const extentScale = Math.max(1, Math.abs(extentSnapshot.xmax - extentSnapshot.xmin))
      const roundCoord = (v: number) => Math.round((v / extentScale) * 10000)
      const extentKey = `${roundCoord(extentSnapshot.xmin)},${roundCoord(extentSnapshot.ymin)},${roundCoord(extentSnapshot.xmax)},${roundCoord(extentSnapshot.ymax)}`

      let features: any[] = []
      if (entry.lastFeatures.length > 0 && entry.lastExtentKey === extentKey) {
        features = entry.lastFeatures
      } else {
        // 分 3×3 个子范围并发小批量查询：避免单次 num 查询只取到某个 OID 密集条带（如底部一行），
        // 保证采样要素均匀覆盖整个视野；同时用 maxAllowableOffset 按像素精度抽稀顶点，减少传输与几何计算。
        const viewW = Number(view?.width) > 0 ? Number(view.width) : 1280
        const mapUnitsPerPixel = (extentSnapshot.xmax - extentSnapshot.xmin) / viewW
        const tiles = computeTileExtents(extentSnapshot, 3)
        const perTileNum = Math.ceil(POLYGON_MAX_SAMPLE_FEATURES / Math.max(1, tiles.length))
        const queryOne = (geometry: any, num: number) =>
          source.queryFeatures({
            where: '1=1',
            geometry,
            outFields: entry.fields,
            returnGeometry: true,
            outSpatialReference: view.spatialReference,
            maxAllowableOffset: mapUnitsPerPixel * 1.5,
            num,
          })
        const responses = await Promise.all(
          tiles.map(tile => queryOne(tile, perTileNum).catch(() => null)),
        )
        if (entry.destroyed || !entry.companion || seq !== entry.seq) return
        // 查询异步期间可能又开始交互：先不落盘，等恢复可见后再刷新。
        if (options.isBusy?.() || labelsHiddenByInteraction(entry.source) || labelsHiddenByInteraction(entry.companion)) {
          entry.pending = true
          scheduleEntry(entry, 250)
          return
        }
        if (responses.every(res => Array.isArray(res?.features))) {
          // 跨子范围轮询交织要素列表，控制总量不超过 POLYGON_MAX_SAMPLE_FEATURES。
          const tileLists = responses.map(res => res.features as any[])
          for (let cursor = 0; features.length < POLYGON_MAX_SAMPLE_FEATURES; cursor++) {
            let any = false
            for (const list of tileLists) {
              if (cursor < list.length) {
                any = true
                if (features.length >= POLYGON_MAX_SAMPLE_FEATURES) break
                features.push(list[cursor])
              }
            }
            if (!any) break
          }
        } else {
          // 部分子查询失败（如被更新的查询取代）：回退到单次完整视野查询，避免只采样局部条带。
          try {
            const single = await queryOne(extentSnapshot, POLYGON_MAX_SAMPLE_FEATURES)
            if (entry.destroyed || !entry.companion || seq !== entry.seq) return
            features = Array.isArray(single?.features) ? single.features : []
          } catch {
            features = []
          }
        }
        entry.lastFeatures = features
        entry.lastExtentKey = extentKey
      }
      const points = await computePoints(entry, features, extentSnapshot, () => entry.destroyed || seq !== entry.seq)
      if (entry.destroyed || seq !== entry.seq) return
      await applyPoints(entry, points, seq)
      if (entry.destroyed || seq !== entry.seq) return
      syncCompanionState(entry)
    } catch {
      // 查询失败（图层未就绪 / 被移除等）时静默跳过，不影响地图本身。
    } finally {
      entry.running = false
      if (entry.pending && !entry.destroyed && seq === entry.seq) {
        entry.pending = false
        scheduleEntry(entry, 60)
      }
    }
  }

  const register = (layer: any) => {
    if (destroyed || viewType !== '2d' || !layer) return
    if (entries.has(layer)) return
    if (!layer.geometryType) {
      // URL 图层（GeoJSON / FeatureLayer）创建时几何类型尚未确定；等元数据就绪后再判断。
      if (typeof layer.when === 'function' && !layer.__dshOverlayPending && !layer.__dshOverlayChecked) {
        try {
          layer.__dshOverlayPending = true
          Promise.resolve(layer.when())
            .then(() => {
              layer.__dshOverlayPending = false
              layer.__dshOverlayChecked = true
              if (!destroyed && !entries.has(layer)) register(layer)
            })
            .catch(() => {
              layer.__dshOverlayPending = false
              layer.__dshOverlayChecked = true
            })
        } catch {
          layer.__dshOverlayPending = false
          layer.__dshOverlayChecked = true
        }
      }
      return
    }
    if (!hasActiveLabels(layer)) return
    const fields = buildFields(layer)
    const fieldNames = fields.map(field => field.name).filter(name => name !== COMPANION_OID)
    let companion: any
    try {
      companion = new arcgis.FeatureLayer({
        source: [],
        objectIdField: COMPANION_OID,
        geometryType: 'point',
        spatialReference: view.spatialReference,
        fields,
        renderer: {
          type: 'simple',
          symbol: {
            type: 'simple-marker',
            style: 'circle',
            size: 1,
            color: [0, 0, 0, 0],
            outline: { color: [0, 0, 0, 0], width: 0 },
          },
        },
        popupEnabled: false,
        legendEnabled: false,
        labelsVisible: true,
        visible: layer.visible !== false,
        title: `__dsh_polygon_labels__`,
      })
    } catch {
      return
    }
    const entry: OverlayEntry = {
      source: layer,
      companion,
      fields: fieldNames,
      rawClasses: [],
      companionClassKey: '',
      visibleWatch: null,
      scheduler: null as any,
      running: false,
      pending: false,
      destroyed: false,
      lastPointsKey: '',
      appliedOids: [],
      lastFeatures: [],
      lastExtentKey: '',
      seq: 0,
    }
    entry.scheduler = createCoalescedScheduler(
      () => {
        void runEntry(entry)
      },
      REFRESH_DELAY_MS,
      {
        requestAnimationFrame: typeof requestAnimationFrame === 'function' ? cb => requestAnimationFrame(cb) : undefined,
        cancelAnimationFrame:
          typeof cancelAnimationFrame === 'function' ? handle => cancelAnimationFrame(handle) : undefined,
      },
    )
    entries.set(layer, entry)
    syncCompanionClasses(entry)
    syncCompanionState(entry)
    try {
      entry.visibleWatch = layer.watch?.('visible', (visible: any) => {
        try {
          if (entry.companion) entry.companion.visible = visible !== false
        } catch {
          // ignore
        }
        if (visible !== false && !entry.destroyed) scheduleEntry(entry, 60)
      }) ?? null
    } catch {
      entry.visibleWatch = null
    }
    try {
      map.add(companion)
    } catch {
      destroyEntry(entry)
      return
    }
    scheduleEntry(entry, 0)
  }

  const refresh = (layer: any) => {
    if (destroyed || viewType !== '2d') return
    const entry = entries.get(layer)
    if (!entry) {
      register(layer)
      return
    }
    if (!hasActiveLabels(layer)) {
      destroyEntry(entry)
      return
    }
    // 标注配置已更新：立即使旧的在途采样失效，并同步静音源图层 / 更新伴随层样式。
    entry.seq += 1
    syncCompanionClasses(entry)
    syncCompanionState(entry)
    // 若字号变化导致网格最小间距变化，立即用缓存候选点重算间距（视野未变时不重查源图层）。
    entry.scheduler.cancel()
    entry.scheduler.schedule(REFRESH_DELAY_MS)
  }

  const unregister = (layer: any) => {
    const entry = entries.get(layer)
    if (entry) destroyEntry(entry)
  }

  const bringToTop = () => {
    for (const entry of entries.values()) {
      try {
        if (entry.companion && map.layers.includes(entry.companion)) {
          map.reorder(entry.companion, map.layers.length - 1)
        }
      } catch {
        // ignore
      }
    }
  }

  const allScheduler = createCoalescedScheduler(
    () => {
      if (destroyed) return
      for (const entry of entries.values()) scheduleEntry(entry, 0)
    },
    REFRESH_DELAY_MS,
  )

  const scheduleAll = (delay: number) => {
    if (destroyed || entries.size === 0) return
    allScheduler.schedule(delay)
  }

  try {
    extentWatch = view.watch?.('extent', () => scheduleAll(REFRESH_DELAY_MS)) ?? null
  } catch {
    extentWatch = null
  }
  try {
    stationaryWatch = view.watch?.('stationary', (value: any) => {
      if (value === true) scheduleAll(REFRESH_DELAY_MS)
    }) ?? null
  } catch {
    stationaryWatch = null
  }

  return {
    register,
    refresh,
    unregister,
    bringToTop,
    companionLayers() {
      const layers: any[] = []
      for (const entry of entries.values()) {
        if (entry.companion) layers.push(entry.companion)
      }
      return layers
    },
    destroy() {
      destroyed = true
      allScheduler.cancel()
      try {
        extentWatch?.remove?.()
      } catch {
        // watch 已随视图销毁
      }
      try {
        stationaryWatch?.remove?.()
      } catch {
        // watch 已随视图销毁
      }
      for (const entry of [...entries.values()]) destroyEntry(entry)
    },
  }
}
