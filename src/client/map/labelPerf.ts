/**
 * 大数据量标注性能保护的纯逻辑工具（无 ArcGIS 运行时依赖，便于 Node 单元测试）。
 *
 * 包含：
 * - 密集标注阈值与视野内标注预算；
 * - 视野分格 + 均匀抽样（避免 OID 前缀集中在屏幕一角）；
 * - 标注 where 子句构造；
 * - 屏幕空间网格间距去重（替代 O(n²) 两两碰撞检测）；
 * - 高频事件合并调度器（尾部防抖 + rAF 合并，支持取消且不丢最后一次更新）。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 图层总要素数超过该阈值时启用视野内标注抽样。 */
export const DENSE_LABEL_FEATURE_THRESHOLD = 500
/** 密集点图层视野内最大标注要素数（短 OID 列表，SDK 的 where 解析稳定）。 */
export const POINT_VIEW_LABEL_BUDGET = 160
/** 密集线图层视野内最大标注要素数（线标注几何计算更重，预算略收紧）。 */
export const LINE_VIEW_LABEL_BUDGET = 200
/** 面标注采样时单次从源图层拉取的视野内要素上限。 */
export const POLYGON_MAX_SAMPLE_FEATURES = 800
/** 面标注伴随点图层单次最大标注点数（保护主线程标签布局与文字栅格化成本）。 */
export const POLYGON_MAX_COMPANION_POINTS = 600
/** 视野抽样默认分格数（computeTileExtents 缺省参数，保留 3×3 兼容）。 */
export const VIEW_SAMPLE_GRID = 3
/**
 * 密集点/线「缩放后视野重抽样」分格数（2×2 = 4 个子范围）。
 * 原 3×3=9 个并发查询会占满浏览器单源 6 个 HTTP/1.1 连接中的 9 个名额并分两轮排队，
 * 与 FeatureLayer 自身的瓦片要素请求争抢连接；2×2 保持四象限空间覆盖同时把请求数减半以上。
 */
export const EXTENT_SAMPLE_GRID = 2
/** 面伴随层视野重抽样分格数（2×2 = 4 个子查询，同样配合轮询交织保持空间均匀）。 */
export const POLYGON_SAMPLE_GRID = 2

export interface SimpleExtentBox {
  /** 必须带 type:'extent'：ArcGIS Query 序列化纯对象几何时缺少 type 会忽略空间范围过滤。 */
  type?: 'extent'
  xmin: number
  ymin: number
  xmax: number
  ymax: number
  spatialReference?: any
}

/** 是否为参与密集视野抽样的几何类型（点 / 多点 / 线）。 */
export function isDenseSampledGeometry(geometryType: unknown): boolean {
  return geometryType === 'point' || geometryType === 'multipoint' || geometryType === 'polyline'
}

/** 按几何类型返回视野内最大标注要素预算；非密集抽样几何返回 0。 */
export function resolveViewLabelBudget(geometryType: unknown): number {
  if (geometryType === 'point' || geometryType === 'multipoint') return POINT_VIEW_LABEL_BUDGET
  if (geometryType === 'polyline') return LINE_VIEW_LABEL_BUDGET
  return 0
}

/** 把视野范围切成 grid × grid 个子范围，用于并行小批量查询（每个子范围带 num 上限）。 */
export function computeTileExtents(extent: SimpleExtentBox, grid: number = VIEW_SAMPLE_GRID): SimpleExtentBox[] {
  const n = Number.isFinite(grid) && grid >= 1 ? Math.min(8, Math.floor(grid)) : 1
  const width = extent.xmax - extent.xmin
  const height = extent.ymax - extent.ymin
  if (!(width > 0) || !(height > 0)) return []
  const out: SimpleExtentBox[] = []
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      out.push({
        type: 'extent',
        xmin: extent.xmin + (width * col) / n,
        ymin: extent.ymin + (height * row) / n,
        xmax: extent.xmin + (width * (col + 1)) / n,
        ymax: extent.ymin + (height * (row + 1)) / n,
        spatialReference: extent.spatialReference,
      })
    }
  }
  return out
}

/** 计算每个子范围单次候选拉取上限（带超采系数，最小 8，保证候选池略大于最终标注预算）。 */
export function resolveTileSampleCount(budget: number, tileCount: number, oversample = 3): number {
  const b = Math.max(0, Math.floor(Number.isFinite(budget) ? budget : 0))
  const n = Math.max(1, Math.floor(Number.isFinite(tileCount) && tileCount > 0 ? tileCount : 1))
  const ratio = Number.isFinite(oversample) && oversample > 0 ? oversample : 3
  if (b <= 0) return 8
  return Math.max(8, Math.ceil((b / n) * ratio))
}

/** 在已返回的候选 ID 列表中按索引均匀抽取至多 budget 个（保持先后顺序，无重复下标）。 */
export function evenlySampleOids<T>(ids: readonly T[], budget: number): T[] {
  const cap = Math.max(0, Math.floor(budget))
  if (cap === 0 || ids.length === 0) return []
  if (ids.length <= cap) return Array.from(ids)
  const picked: T[] = []
  for (let i = 0; i < cap; i++) {
    const idx = Math.floor(((i + 0.5) * ids.length) / cap)
    const id = ids[Math.min(ids.length - 1, Math.max(0, idx))]!
    picked.push(id)
  }
  return picked
}

/**
 * 跨多个子范围的候选 ID 列表做轮询交织抽样：
 * 每个子范围轮流贡献一个尚未出现的 ID，直到达到 budget。
 * 避免单一子范围或 OID 前缀垄断标注名额，并自动去重。
 */
export function roundRobinSampleOids<T>(lists: readonly (readonly T[])[], budget: number): T[] {
  const cap = Math.max(0, Math.floor(budget))
  if (cap === 0 || lists.length === 0) return []
  const result: T[] = []
  const seen = new Set<T>()
  const indices = new Array<number>(lists.length).fill(0)
  let active = true
  while (result.length < cap && active) {
    active = false
    for (let t = 0; t < lists.length && result.length < cap; t++) {
      const list = lists[t]
      if (!list) continue
      let i = indices[t]!
      while (i < list.length) {
        const id = list[i]!
        i++
        if (!seen.has(id)) {
          seen.add(id)
          indices[t] = i
          result.push(id)
          active = true
          break
        }
      }
      indices[t] = i
      if (i < list.length) active = true
    }
  }
  return result
}

/** 构造标注类的抽样 where：空集用 `1=2`（不匹配任何要素），非空用 OID IN 列表。 */
export function buildSampledWhere(oidField: string, ids: readonly (number | string)[]): string {
  if (ids.length === 0) return '1=2'
  const field = /^[A-Za-z_][A-Za-z0-9_]*$/.test(oidField) ? oidField : `"${oidField.replaceAll('"', '""')}"`
  return `${field} IN (${ids.join(',')})`
}

/** 把用户原有过滤条件与视野抽样条件合并（保留两边括号优先级）。 */
export function combineLabelWhere(baseWhere: unknown, sampleClause: string): string {
  const base = typeof baseWhere === 'string' ? baseWhere.trim() : ''
  const clause = sampleClause.trim()
  if (!clause) return base
  return base ? `(${base}) AND (${clause})` : clause
}

/**
 * 屏幕空间标签最小间距网格索引。
 * 把屏幕划分为与最小间距相同的网格单元，每次插入只检查周围 3×3 个单元，
 * 单次查询平均 O(1)，总复杂度 O(n)，杜绝 O(n²) 两两碰撞循环。
 *
 * 间距判定采用矩形（轴对齐包围盒）最小间距：仅当 |dx| < minGapX 且 |dy| < minGapY 时才算冲突。
 * 文字标签本身是水平矩形，椭圆距离判定会留下斜向漏洞（如 dx≈40, dy≈21 在 gx=84.5, gy=23.4 时
 * 椭圆归一化距离 >1 被放行，但横向 40px 远小于 7 个汉字宽度，导致文字横向压盖重影）。
 */
export class LabelGridIndex {
  private readonly cells = new Map<string, Array<readonly [number, number]>>()

  constructor(
    private readonly minGapX: number,
    private readonly minGapY: number,
  ) {}

  private overlaps(x: number, y: number, px: number, py: number): boolean {
    const gx = this.minGapX > 0 ? this.minGapX : 1
    const gy = this.minGapY > 0 ? this.minGapY : 1
    return Math.abs(x - px) < gx && Math.abs(y - py) < gy
  }

  /** 不修改索引地判断该屏幕位置是否满足与已放置标签的最小间距。 */
  hasRoom(x: number, y: number): boolean {
    const cw = this.minGapX > 0 ? this.minGapX : 1
    const ch = this.minGapY > 0 ? this.minGapY : 1
    const cx = Math.floor(x / cw)
    const cy = Math.floor(y / ch)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = this.cells.get(`${cx + dx}:${cy + dy}`)
        if (!bucket) continue
        for (const [px, py] of bucket) {
          if (this.overlaps(x, y, px, py)) return false
        }
      }
    }
    return true
  }

  /** 若与已放置标签的屏幕间距过近返回 false；否则记录该位置并返回 true。 */
  add(x: number, y: number): boolean {
    if (!this.hasRoom(x, y)) return false
    const cw = this.minGapX > 0 ? this.minGapX : 1
    const ch = this.minGapY > 0 ? this.minGapY : 1
    const key = `${Math.floor(x / cw)}:${Math.floor(y / ch)}`
    const existing = this.cells.get(key)
    if (existing) existing.push([x, y])
    else this.cells.set(key, [[x, y]])
    return true
  }

  /** 当前已放置的标签数量。 */
  get size(): number {
    let total = 0
    for (const bucket of this.cells.values()) total += bucket.length
    return total
  }
}

/** 解析源图层的 OID 字段名：优先 objectIdField，其次 fields 中 type==='oid' 的字段。 */
export function resolveFeatureOidField(layer: any): string | null {
  const direct = layer?.objectIdField
  if (typeof direct === 'string' && direct.trim()) return direct
  const fields = Array.isArray(layer?.fields) ? layer.fields : []
  for (const field of fields) {
    if (field && field.type === 'oid' && typeof field.name === 'string' && field.name) return field.name
  }
  return null
}

function readFeatureAttribute(feature: any, name: string): unknown {
  const attrs = feature?.attributes
  if (attrs && typeof attrs === 'object' && name in attrs) return attrs[name]
  if (typeof feature?.getAttribute === 'function') {
    try {
      return feature.getAttribute(name)
    } catch {
      return undefined
    }
  }
  return feature?.[name]
}

function isUsableOidValue(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * 计算候选要素的去重键：
 * 1. 优先使用 objectIdField（或 OBJECTID/objectid/FID 等常见字段）的属性值；
 * 2. 无 OID 时回退到几何指纹（bbox + 环数/顶点数/首顶点，点几何用坐标）+ 属性摘要；
 * 3. 连几何与属性都没有时返回 null（由调用方按对象引用去重）。
 */
export function featureDedupeKey(feature: any, oidField?: string | null): string | null {
  if (!feature) return null
  const candidates = [oidField, 'OBJECTID', 'objectid', 'ObjectID', 'FID', 'fid']
  const tried = new Set<string>()
  for (const field of candidates) {
    if (typeof field !== 'string' || !field || tried.has(field)) continue
    tried.add(field)
    const value = readFeatureAttribute(feature, field)
    if (isUsableOidValue(value)) return `oid:${String(value)}`
  }
  const geometry = feature.geometry
  if (geometry && Array.isArray(geometry.rings)) {
    let xmin = Infinity
    let ymin = Infinity
    let xmax = -Infinity
    let ymax = -Infinity
    let vertices = 0
    for (const ring of geometry.rings) {
      if (!Array.isArray(ring)) continue
      for (const pt of ring) {
        const x = pt?.[0]
        const y = pt?.[1]
        if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) continue
        if (x < xmin) xmin = x
        if (y < ymin) ymin = y
        if (x > xmax) xmax = x
        if (y > ymax) ymax = y
        vertices++
      }
    }
    if (vertices > 0 && Number.isFinite(xmin)) {
      return `geom:${xmin.toFixed(6)},${ymin.toFixed(6)},${xmax.toFixed(6)},${ymax.toFixed(6)}:${geometry.rings.length}:${vertices}`
    }
  }
  if (geometry && Number.isFinite(geometry.x) && Number.isFinite(geometry.y)) {
    return `pt:${Number(geometry.x).toFixed(6)},${Number(geometry.y).toFixed(6)}`
  }
  if (feature.attributes && typeof feature.attributes === 'object' && Object.keys(feature.attributes).length > 0) {
    try {
      return `attr:${JSON.stringify(feature.attributes)}`
    } catch {
      return null
    }
  }
  return null
}

/**
 * 对候选要素列表按 OID（或兜底几何/属性键）去重，保持首次出现顺序，最多保留 maxCount 个。
 */
export function dedupeFeaturesByOid<T>(
  features: readonly T[],
  oidField?: string | null,
  maxCount: number = Number.POSITIVE_INFINITY,
): T[] {
  const cap = Math.max(0, Math.floor(maxCount))
  if (cap === 0 || !Array.isArray(features) || features.length === 0) return []
  const result: T[] = []
  const seenKeys = new Set<string>()
  const seenRefs = new Set<T>()
  for (const item of features) {
    if (result.length >= cap) break
    if (!item) continue
    const key = featureDedupeKey(item, oidField)
    if (key !== null) {
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
    } else {
      if (seenRefs.has(item)) continue
      seenRefs.add(item)
    }
    result.push(item)
  }
  return result
}

/**
 * 合并多个子范围（瓦片）查询返回的要素列表：轮询交织保持空间均匀，
 * 同时按 OID（或兜底键）去重——跨省界的大面会在多个子查询中重复返回完整几何，
 * 不去重会让同一要素被重复放入多个标注采样点。
 */
export function mergeDedupedTileFeatures<T>(
  lists: ReadonlyArray<ReadonlyArray<T> | null | undefined>,
  oidField?: string | null,
  maxCount: number = Number.POSITIVE_INFINITY,
): T[] {
  const cap = Math.max(0, Math.floor(maxCount))
  if (cap === 0 || !Array.isArray(lists) || lists.length === 0) return []
  const result: T[] = []
  const seenKeys = new Set<string>()
  const seenRefs = new Set<T>()
  const indices = new Array<number>(lists.length).fill(0)
  let active = true
  while (result.length < cap && active) {
    active = false
    for (let t = 0; t < lists.length && result.length < cap; t++) {
      const list = lists[t]
      if (!list || typeof list.length !== 'number') continue
      let i = indices[t] ?? 0
      while (i < list.length) {
        const item = list[i]
        i++
        if (!item) continue
        const key = featureDedupeKey(item, oidField)
        if (key !== null) {
          if (seenKeys.has(key)) continue
          seenKeys.add(key)
        } else {
          if (seenRefs.has(item)) continue
          seenRefs.add(item)
        }
        result.push(item)
        break
      }
      indices[t] = i
      if (i < list.length) active = true
    }
  }
  return result
}

export interface SchedulerTimers {
  setTimeout: (callback: () => void, ms: number) => any
  clearTimeout: (handle: any) => void
  requestAnimationFrame?: ((callback: () => void) => any) | undefined
  cancelAnimationFrame?: ((handle: any) => void) | undefined
}

/**
 * 高频事件合并调度器：尾部防抖（delayMs）+ 可选的下一帧执行。
 * - 连续高频调用只保留最新一次执行，避免每次都重绘；
 * - 停止调用后一定会再执行一次（不会永远停在旧位置）；
 * - cancel() 同时清理 timer 与 pending rAF。
 */
export function createCoalescedScheduler(
  onRun: () => void,
  defaultDelayMs: number,
  timers?: Partial<SchedulerTimers>,
): { schedule(delayMs?: number): void; cancel(): void; readonly pending: boolean } {
  const setT = timers?.setTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms))
  const clearT = timers?.clearTimeout ?? ((handle: any) => clearTimeout(handle))
  const raf = timers?.requestAnimationFrame
  const cancelRaf = timers?.cancelAnimationFrame
  let timerHandle: any = null
  let rafHandle: any = null

  const cancel = () => {
    if (timerHandle !== null) {
      clearT(timerHandle)
      timerHandle = null
    }
    if (rafHandle !== null && cancelRaf) {
      cancelRaf(rafHandle)
      rafHandle = null
    }
  }

  return {
    schedule(delayMs?: number) {
      cancel()
      const delay = Math.max(0, delayMs ?? defaultDelayMs)
      timerHandle = setT(() => {
        timerHandle = null
        if (raf) {
          rafHandle = raf(() => {
            rafHandle = null
            onRun()
          })
        } else {
          onRun()
        }
      }, delay)
    },
    cancel,
    get pending() {
      return timerHandle !== null || rafHandle !== null
    },
  }
}
