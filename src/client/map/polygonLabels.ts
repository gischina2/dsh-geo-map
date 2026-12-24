/**
 * 面图层大要素的「视野内重复标注」。
 *
 * ArcGIS 5.x 的面标注只支持 always-horizontal，且每个面只在单个内点
 * （通常是质心）放置一次标注。放大进入大面的一角后，内点落在视野外，
 * 地图上就完全看不到这个面的标注（例如用树木 CIM 面符号填充的大面）。
 *
 * 这里的做法是：对「内点已离开视野」的面要素，在其当前可见区域内按
 * 网格采样若干点，生成一个仅用于标注的伴随点图层（透明点符号），
 * 复用原图层的 LabelClass（表达式 / where / 比例范围 / 文字样式），
 * 把文字铺在可见部分内。普通面要素的内点在视野内时仍由原生面标注渲染，
 * 不会重复出字。标注开关、可见性、图层顺序与销毁都跟随源图层。
 */
import type { ArcgisModule } from '../arcgis'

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
const MAX_SAMPLE_FEATURES = 1200
const MAX_COMPANION_POINTS = 1200
const MAX_POINTS_PER_FEATURE = 6
const REFRESH_DELAY_MS = 220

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

/** 单个网格单元内的候选探针（中心优先，再向四角与边中点扩散）。 */
const CELL_PROBES: [number, number][] = [
  [0.5, 0.5],
  [0.33, 0.33],
  [0.67, 0.33],
  [0.33, 0.67],
  [0.67, 0.67],
  [0.5, 0.25],
  [0.5, 0.75],
  [0.25, 0.5],
  [0.75, 0.5],
]

interface OverlayEntry {
  source: any
  companion: any
  fields: string[]
  /** 源图层原始的标注类（未静音），用于构造伴随点层的标注。 */
  rawClasses: any[]
  visibleWatch: any
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  pending: boolean
  destroyed: boolean
  lastPointsKey: string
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

function buildCompanionClasses(arcgis: ArcgisModule, rawClasses: any[]): any[] {
  const out: any[] = []
  for (const labelClass of rawClasses) {
    try {
      let clone: any = null
      if (typeof labelClass?.clone === 'function') clone = labelClass.clone()
      else if (typeof labelClass?.toJSON === 'function') clone = new arcgis.LabelClass(labelClass.toJSON())
      if (!clone) continue
      // 伴随层是点要素：用品标签的居中锚点，文字落在采样点中心。
      clone.labelPlacement = 'center-center'
      clone.repeatLabel = false
      // 采样点标签不做碰撞避让：否则相邻面的采样点会互相隐藏，重新出现
      // “有的面有标签、有的面没标签”。
      clone.deconflictionStrategy = 'none'
      out.push(clone)
    } catch {
      // 单个标注类克隆失败时跳过，其余标注照常显示。
    }
  }
  return out
}

function pointInRings(x: number, y: number, rings: any[]): boolean {
  let inside = false
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 3) continue
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i]?.[0]
      const yi = ring[i]?.[1]
      const xj = ring[j]?.[0]
      const yj = ring[j]?.[1]
      if (![xi, yi, xj, yj].every((value: any) => typeof value === 'number' && Number.isFinite(value))) continue
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}

function ringsBbox(rings: any[]): { xmin: number; ymin: number; xmax: number; ymax: number } | null {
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
 * 估算 ArcGIS 面标注的落点：优先面积加权质心（在面内时），否则在包围盒
 * 网格中找一个面内点。用来判断原生面标注是否已离开当前视野。
 */
function polygonLabelAnchor(rings: any[]): { x: number; y: number } | null {
  const bbox = ringsBbox(rings)
  if (!bbox) return null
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
      if (![ax, ay, bx, by].every((value: any) => typeof value === 'number' && Number.isFinite(value))) continue
      const cross = ax * by - bx * ay
      twiceArea += cross
      cx += (ax + bx) * cross
      cy += (ay + by) * cross
    }
  }
  if (Math.abs(twiceArea) > 1e-9) {
    const x = ox + cx / (3 * twiceArea)
    const y = oy + cy / (3 * twiceArea)
    if (Number.isFinite(x) && Number.isFinite(y) && pointInRings(x, y, rings)) return { x, y }
  }
  const width = bbox.xmax - bbox.xmin
  const height = bbox.ymax - bbox.ymin
  // 中心向外扫描，尽量贴近原生内点位置。
  const fractions = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]
  for (const fy of fractions) {
    for (const fx of fractions) {
      const x = bbox.xmin + width * fx
      const y = bbox.ymin + height * fy
      if (pointInRings(x, y, rings)) return { x, y }
    }
  }
  return { x: (bbox.xmin + bbox.xmax) / 2, y: (bbox.ymin + bbox.ymax) / 2 }
}

export function createPolygonLabelOverlay(options: PolygonLabelOverlayOptions): PolygonLabelOverlay {
  const { arcgis, map, view, viewType } = options
  const entries = new Map<any, OverlayEntry>()
  let destroyed = false
  let extentWatch: any = null
  let extentTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (entry: OverlayEntry) => {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
  }

  const destroyEntry = (entry: OverlayEntry) => {
    if (entry.destroyed) return
    entry.destroyed = true
    clearTimer(entry)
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
        // 面标注改由伴随点层全权渲染：ArcGIS 原生的面标注要求文字能放进面内，
        // 小面 / 放大后的小块面会直接漏标。把源图层的标注类 where 改为空集
        // 静音，同时保留 labelsVisible=true，交互隐藏与恢复逻辑不受影响。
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
    }
    try {
      entry.companion.labelingInfo = buildCompanionClasses(arcgis, entry.rawClasses)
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
    const hiddenByInteraction = source.labelsVisible === false && source.__dshResumeLabels === true
    try {
      if (hiddenByInteraction) {
        companion.__dshResumeLabels = true
        companion.labelsVisible = false
      } else {
        if ('__dshResumeLabels' in companion) companion.__dshResumeLabels = false
        companion.labelsVisible = true
      }
    } catch {
      // ignore
    }
  }

  const scheduleEntry = (entry: OverlayEntry, delay: number) => {
    if (entry.destroyed) return
    clearTimer(entry)
    entry.timer = setTimeout(() => {
      entry.timer = null
      if (!entry.destroyed) void runEntry(entry)
    }, delay)
  }

  /**
   * 面要素的可见采样：
   * - 原生面标注只在内点可见时渲染一次；内点离开视野的面由伴随点补标签。
   * - 采样位置按「每个面自己的包围盒 ∩ 当前视野」布网格，面与面之间互不
   *   抢占位置（旧实现用全屏固定比例点 + 全局去重，同屏多面时只有第一个
   *   面能拿到点，其余面全部没有标注）。
   * - 可见区域越大布点越多（最多 2×2，细长面沿长边最多 4 个），
   *   放大进入大面后视野内仍有重复标注。
   */
  const computePoints = (
    entry: OverlayEntry,
    features: any[],
    extent: any,
  ): SamplePoint[] => {
    const width = extent.xmax - extent.xmin
    const height = extent.ymax - extent.ymin
    if (!(width > 0) || !(height > 0)) return []
    const viewW = Number(view?.width) > 0 ? Number(view.width) : 1280
    const viewH = Number(view?.height) > 0 ? Number(view.height) : 800
    const points: SamplePoint[] = []

    const addPoint = (feature: any, x: number, y: number, rings: any[], local: Set<string>): boolean => {
      if (!pointInRings(x, y, rings)) return false
      const key = `${Math.round(((x - extent.xmin) / width) * 20000)}:${Math.round(((y - extent.ymin) / height) * 20000)}`
      if (local.has(key)) return false
      local.add(key)
      const attributes: Record<string, any> = {}
      const raw = feature?.attributes ?? {}
      for (const field of entry.fields) {
        const value = raw[field]
        if (value !== undefined) attributes[field] = value
      }
      points.push({ x, y, attributes })
      return true
    }

    for (const feature of features) {
      if (points.length >= MAX_COMPANION_POINTS) break
      const rings = feature?.geometry?.rings
      if (!Array.isArray(rings) || rings.length === 0) continue
      const bbox = ringsBbox(rings)
      if (!bbox) continue
      const anchor = polygonLabelAnchor(rings)
      if (!anchor) continue
      const local = new Set<string>()
      let added = 0
      if (
        anchor.x >= extent.xmin &&
        anchor.x <= extent.xmax &&
        anchor.y >= extent.ymin &&
        anchor.y <= extent.ymax
      ) {
        // 内点在视野内：与原生一致，只在一个落点放标注（小面也能显示文字，
        // 不再因为文字放不进面内被 ArcGIS 隐藏）。
        if (addPoint(feature, anchor.x, anchor.y, rings, local)) continue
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

      // 可见区域够大时按 2×2 布 4 个点；细长面（绿带等）沿长边最多 4 个。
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
          if (points.length >= MAX_COMPANION_POINTS) break
          const x0 = ix0 + cellW * col
          const y0 = iy0 + cellH * row
          for (const [px, py] of CELL_PROBES) {
            if (addPoint(feature, x0 + cellW * px, y0 + cellH * py, rings, local)) {
              added++
              break
            }
          }
        }
      }
      if (added === 0) {
        // 极细 / 凹形面在网格里没采到：对交集区域做更密的扫描，保证至少一个点。
        const scanX = 9
        const scanY = 7
        for (let row = 0; row < scanY && added === 0; row++) {
          for (let col = 0; col < scanX && added === 0; col++) {
            if (points.length >= MAX_COMPANION_POINTS) break
            const x = ix0 + (iw * (col + 0.5)) / scanX
            const y = iy0 + (ih * (row + 0.5)) / scanY
            if (addPoint(feature, x, y, rings, local)) added++
          }
        }
      }
    }
    return points
  }

  const applyPoints = async (entry: OverlayEntry, points: SamplePoint[]) => {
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
      if (entry.destroyed || !entry.companion) return
      const existing = await companion.queryFeatures({
        where: '1=1',
        outFields: [COMPANION_OID],
        returnGeometry: false,
      })
      const deleteFeatures = (existing?.features ?? []).map((feature: any) => ({
        objectId: feature?.attributes?.[COMPANION_OID],
      }))
      const addFeatures = points.map((point, index) => ({
        geometry: {
          type: 'point',
          x: point.x,
          y: point.y,
          spatialReference: view.spatialReference,
        },
        attributes: { ...point.attributes, [COMPANION_OID]: index + 1 },
      }))
      if (deleteFeatures.length === 0 && addFeatures.length === 0) {
        entry.lastPointsKey = key
        return
      }
      await companion.applyEdits({ deleteFeatures, addFeatures })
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
    // 交互中或交互刚结束的标注恢复冷却期内不写入采样点：
    // 若在伴随层隐藏时 applyEdits，恢复可见后 ArcGIS 可能不会重绘新标签。
    if (options.isBusy?.() || labelsHiddenByInteraction(entry.source)) {
      scheduleEntry(entry, 160)
      return
    }
    entry.running = true
    try {
      const source = entry.source
      const extent = view?.extent
      if (!source || entry.destroyed) return
      if (!extent || !(extent.width > 0) || !(extent.height > 0)) return
      const response = await source.queryFeatures({
        where: '1=1',
        geometry: extent,
        outFields: ['*'],
        returnGeometry: true,
        outSpatialReference: view.spatialReference,
        num: MAX_SAMPLE_FEATURES,
      })
      if (entry.destroyed || !entry.companion) return
      // 查询异步期间可能又开始交互：等标注恢复可见后再落盘采样点。
      if (options.isBusy?.() || labelsHiddenByInteraction(entry.source)) {
        scheduleEntry(entry, 160)
        return
      }
      const features: any[] = Array.isArray(response?.features) ? response.features : []
      const points = computePoints(entry, features, extent)
      await applyPoints(entry, points)
      syncCompanionState(entry)
    } catch {
      // 查询失败（图层未就绪 / 被移除等）时静默跳过，不影响地图本身。
    } finally {
      entry.running = false
      if (entry.pending && !entry.destroyed) {
        entry.pending = false
        scheduleEntry(entry, 0)
      }
    }
  }

  const register = (layer: any) => {
    if (destroyed || viewType !== '2d' || !layer) return
    if (entries.has(layer)) return
    if (!layer.geometryType) {
      // URL 图层（GeoJSON / FeatureLayer）创建时几何类型尚未确定；等元数据
      // 就绪后再判断，否则伴随层永远注册不上，大面标注就会缺失。
      // 瓦片/影像等非矢量图层没有 geometryType：等过一次后标记 checked，避免 when() 已就绪时无限重入。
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
      visibleWatch: null,
      timer: null,
      running: false,
      pending: false,
      destroyed: false,
      lastPointsKey: '',
    }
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
    syncCompanionClasses(entry)
    syncCompanionState(entry)
    scheduleEntry(entry, 0)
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

  const scheduleAll = (delay: number) => {
    if (destroyed || entries.size === 0) return
    if (extentTimer !== null) clearTimeout(extentTimer)
    extentTimer = setTimeout(() => {
      extentTimer = null
      if (destroyed) return
      for (const entry of entries.values()) scheduleEntry(entry, 0)
    }, delay)
  }

  try {
    extentWatch = view.watch?.('extent', () => scheduleAll(REFRESH_DELAY_MS)) ?? null
  } catch {
    extentWatch = null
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
      if (extentTimer !== null) {
        clearTimeout(extentTimer)
        extentTimer = null
      }
      try {
        extentWatch?.remove?.()
      } catch {
        // watch 已随视图销毁
      }
      for (const entry of [...entries.values()]) destroyEntry(entry)
    },
  }
}
