/**
 * 密集点 / 线图层标注的「视野内抽样」。
 *
 * 大数据量（几万到几十万要素）下，若直接把未过滤的 labelingInfo 交给 ArcGIS，
 * 原生标注引擎会在下一帧对视野内所有要素求值表达式并做碰撞/文字栅格化，主线程出现秒级长任务。
 * 本模块在 label 配置写入后同步维护视野抽样：
 * - 图层总要素数 ≤ DENSE_POINT_THRESHOLD：保持原生全量标注，不写 where；
 * - 超过阈值：在视野内按 grid×grid 子范围并发小批量查询候选 OID（每次查询带 num 上限），
 *   跨子范围轮询交织均匀抽取至多预算数量的 OID，把标注类 where 收敛为短 IN 列表；
 * - 首次确认密度 / 采样完成前先临时挂起 labelsVisible，确认后恢复，彻底避免「先全量渲染一帧再过滤」；
 * - 标注样式/字段刷新时，同步先套用上一次的抽样 where（视野未变，旧 OID 仍在视野内），
 *   再用合并调度器异步刷新新视野样本；所有异步写入带 seq 守卫，过期结果直接丢弃。
 *
 * 面图层的标注由 polygonLabels.ts 的伴随图层处理，本模块不介入。
 */
import type { ArcgisModule } from '../arcgis'
import { resolveLabelPlacement } from './labeling'
import {
  DENSE_LABEL_FEATURE_THRESHOLD,
  EXTENT_SAMPLE_GRID,
  POINT_VIEW_LABEL_BUDGET,
  buildSampledWhere,
  combineLabelWhere,
  computeTileExtents,
  evenlySampleOids,
  isDenseSampledGeometry,
  resolveTileSampleCount,
  resolveViewLabelBudget,
  roundRobinSampleOids,
  createCoalescedScheduler,
  type SimpleExtentBox,
} from './labelPerf'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface DensePointLabelOptions {
  arcgis: ArcgisModule
  view: any
  viewType: '2d' | '3d'
  /** 缩放 / 拖动 / 动画期间为 true，暂不采样，避免与交互抢主线程。 */
  isBusy?: () => boolean
}

export interface DensePointLabels {
  register(layer: any): void
  refresh(layer: any): void
  unregister(layer: any): void
  destroy(): void
}

/** 超过该要素数的图层启用视野采样，避免全量标注拖慢交互。 */
export const DENSE_POINT_THRESHOLD = DENSE_LABEL_FEATURE_THRESHOLD
/** 单次视野内最多参与标注的点要素数（保留原默认预算）。 */
const MAX_VIEW_LABELS = POINT_VIEW_LABEL_BUDGET
const EXTENT_DEBOUNCE_MS = 220
const REFRESH_DEBOUNCE_MS = 40
const RETRY_MS = 160
/** 标记本模块写入的标注类（配合 WeakSet 双重识别，避免 clone 丢失自定义属性）。 */
const SAMPLED_FLAG = '__dshViewSampled'

interface DenseEntry {
  layer: any
  geometryType: string
  oidField: string
  budget: number
  /** applyLabeling 生成、尚未采样的原始标注类（含用户过滤器）。 */
  base: any[]
  baseVersion: number
  scheduler: { schedule(delayMs?: number): void; cancel(): void }
  running: boolean
  pending: boolean
  destroyed: boolean
  /** 已确认要素数超过阈值；未确认前不改写标注类。 */
  confirmed: boolean
  /** 初始采样期间临时挂起 labelsVisible 的标志。 */
  holdingLabels: boolean
  /** 用户在挂起期间主动关闭了标注。 */
  userDisabled: boolean
  /** 上一次写入的抽样 where 子句（用于样式刷新时同步先套用）。 */
  lastClause: string
  lastKey: string
  /** 上一次成功抽样对应的视野范围键：视野未变时避免重复空间查询。 */
  lastSampleExtentKey: string
  /** 连续采样失败次数（用于限制重试，避免图层异常时无限轮询）。 */
  sampleFailCount: number
  /** 缓存的 layerView Promise：客户端视野抽样复用同一 layerView，避免重复 whenLayerView。 */
  layerViewPromise: Promise<any | null> | null
  /** 图层 visible 监听：隐藏时跳过采样，重新显示时触发一次采样。 */
  visibleWatch: any
  /** 单调递增序号：每次发起新查询递增，过期异步结果不写回图层。 */
  seq: number
}

function toClassArray(layer: any): any[] {
  const raw = layer?.labelingInfo
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  if (typeof raw.toArray === 'function') return raw.toArray()
  if (typeof raw.length === 'number') return Array.from(raw as ArrayLike<any>)
  return []
}

function labelsActive(layer: any): boolean {
  if (toClassArray(layer).length === 0) return false
  if (typeof layer.__dshLabelSpecEnabled === 'boolean') return layer.__dshLabelSpecEnabled
  return layer.labelsVisible === true || layer.__dshResumeLabels === true
}

function cloneClass(lc: any): any {
  try {
    if (typeof lc?.clone === 'function') return lc.clone()
  } catch {
    // 某些实例缺少 clone，退化为直接复用（仍不修改原对象）
  }
  return { ...lc }
}

function isViewBusy(options: DensePointLabelOptions, view: any): boolean {
  if (options.isBusy) return options.isBusy()
  try {
    return view?.interacting === true || Boolean(view?.animation)
  } catch {
    return false
  }
}

export function createDensePointLabels(options: DensePointLabelOptions): DensePointLabels {
  const { view } = options
  const entries = new Map<any, DenseEntry>()
  /** 已确认要素数不超过阈值的图层：后续标注修改直接走原生全量标注，不再查询计数。 */
  const sparseLayers = new WeakSet<object>()
  /** 本模块写入过的 LabelClass 实例集合（防止 Accessor 包装丢失自定义标记）。 */
  const ownClassInstances = new WeakSet<object>()
  let destroyed = false
  let extentWatch: any = null
  let stationaryWatch: any = null

  const writeSampledClasses = (entry: DenseEntry, clause: string): void => {
    const layer = entry.layer
    if (!entry.lastClause && !clause) return
    const key = `${entry.baseVersion}|${clause}`
    if (key === entry.lastKey) return
    const next = entry.base.map((lc: any, index: number) => {
      const copy = cloneClass(lc)
      try {
        copy.where = combineLabelWhere(lc?.where, clause)
        copy[SAMPLED_FLAG] = true
        if (copy.labelPlacement == null && layer.geometryType) {
          const anchor = Array.isArray(layer.__dshLabelAnchors) ? layer.__dshLabelAnchors[index] : undefined
          const placement = anchor ? resolveLabelPlacement(layer.geometryType, anchor) : undefined
          if (placement) copy.labelPlacement = placement
        }
      } catch {
        // ignore
      }
      if (copy && typeof copy === 'object') ownClassInstances.add(copy)
      return copy
    })
    try {
      layer.labelingInfo = next
      entry.lastKey = key
      entry.lastClause = clause
    } catch {
      // 图层不可写时保留上一次的采样结果
    }
  }

  const releaseHold = (entry: DenseEntry) => {
    if (!entry.holdingLabels) return
    entry.holdingLabels = false
    try {
      if (entry.userDisabled || toClassArray(entry.layer).length === 0 || !labelsActive(entry.layer)) {
        entry.layer.labelsVisible = false
      } else {
        // 初始挂起结束立即恢复标注（view 不再在交互期间隐藏标注，无需再交给外部定时器恢复）。
        entry.layer.labelsVisible = true
      }
    } catch {
      // ignore
    }
  }

  const destroyEntry = (entry: DenseEntry) => {
    if (entry.destroyed) return
    entry.destroyed = true
    entry.seq += 1
    entry.scheduler.cancel()
    try {
      entry.visibleWatch?.remove?.()
    } catch {
      // watch 已随图层销毁
    }
    entry.visibleWatch = null
    entry.layerViewPromise = null
    entries.delete(entry.layer)
  }

  /** 获取并缓存图层对应的 layerView（仅用于客户端采样，失败返回 null 走服务端回退）。 */
  const getLayerView = (entry: DenseEntry): Promise<any | null> => {
    if (entry.layerViewPromise) return entry.layerViewPromise
    const promise = Promise.resolve()
      .then(() => (typeof view.whenLayerView === 'function' ? view.whenLayerView(entry.layer) : null))
      .then((lv: any) => lv ?? null)
      .catch(() => null)
    entry.layerViewPromise = promise
    return promise
  }

  /**
   * 从 layerView 客户端缓存抽样（worker 内执行 queryObjectIds，0 网络请求、不占 HTTP 连接）。
   * 仅当 layerView 已完成当前视野更新时调用，保证采样 OID 就是图面已经加载的要素。
   */
  const queryLayerViewTileOids = async (
    lv: any,
    entry: DenseEntry,
    tile: SimpleExtentBox,
    num: number,
  ): Promise<Array<number | string> | null> => {
    try {
      if (typeof lv.createQuery !== 'function' || typeof lv.queryObjectIds !== 'function') return null
      const q = lv.createQuery()
      const ExtentCtor = options.arcgis?.Extent
      q.geometry = typeof ExtentCtor === 'function' ? new ExtentCtor(tile) : tile
      q.returnGeometry = false
      q.outFields = [entry.oidField]
      q.num = num
      const ids = await lv.queryObjectIds(q)
      if (!Array.isArray(ids)) return null
      return ids as Array<number | string>
    } catch {
      return null
    }
  }

  /** 服务端 / 图层查询回退（带 num 上限 + 只取 OID 字段，不返回几何与属性）。 */
  const queryServerTileOids = async (
    entry: DenseEntry,
    tile: SimpleExtentBox,
    num: number,
  ): Promise<Array<number | string> | null> => {
    const layer = entry.layer
    try {
      if (typeof layer.queryFeatures === 'function') {
        const result = await layer.queryFeatures({
          geometry: tile,
          where: '1=1',
          outFields: [entry.oidField],
          returnGeometry: false,
          num,
        })
        const features: any[] = Array.isArray(result?.features) ? result.features : []
        const ids: Array<number | string> = []
        for (const feature of features) {
          const id = feature?.attributes?.[entry.oidField] ?? feature?.getAttribute?.(entry.oidField)
          if (typeof id === 'number' || (typeof id === 'string' && id !== '')) ids.push(id)
        }
        return ids
      }
      if (typeof layer.queryObjectIds === 'function') {
        const ids = await layer.queryObjectIds({ geometry: tile })
        if (Array.isArray(ids)) return ids as Array<number | string>
      }
      return null
    } catch {
      return null
    }
  }

  const extentKeyOf = (extent: any): string => {
    if (!extent) return ''
    const scale = Math.max(1, Math.abs(extent.xmax - extent.xmin))
    // 四舍五入到约 0.01% 视野宽度，忽略像素级微小抖动，避免同一视野反复查询。
    const round = (v: number) => Math.round((v / scale) * 10000)
    return `${round(extent.xmin)},${round(extent.ymin)},${round(extent.xmax)},${round(extent.ymax)}`
  }

  /** 返回 true 表示已成功写入（或本来就有有效样本可保留）；false 表示需要重试。 */
  const applySample = async (entry: DenseEntry): Promise<boolean> => {
    const layer = entry.layer
    const extent = view?.extent
    if (!extent || !(extent.width > 0) || !(extent.height > 0)) return false
    if (entry.base.length === 0 || budgetOf(entry) <= 0) return false
    const budget = budgetOf(entry)
    const extentKey = extentKeyOf(extent)
    if (entry.lastClause && entry.lastSampleExtentKey === extentKey) return true
    const seq = ++entry.seq
    const snapshotExtent: SimpleExtentBox = {
      type: 'extent',
      xmin: extent.xmin,
      ymin: extent.ymin,
      xmax: extent.xmax,
      ymax: extent.ymax,
      spatialReference: extent.spatialReference ?? view?.spatialReference,
    }

    let picked: Array<number | string> | null = null
    try {
      const tiles = computeTileExtents(snapshotExtent, EXTENT_SAMPLE_GRID)
      const perTileNum = resolveTileSampleCount(budget, tiles.length, 3)
      const lv = await getLayerView(entry)
      if (entry.destroyed || seq !== entry.seq) return true
      // 优先走 layerView 客户端缓存抽样：0 网络请求、不与瓦片加载争抢连接，且抽到的 OID 一定已在图面要素库中。
      if (lv && lv.updating !== true && lv.dataUpdating !== true) {
        const lvResults = await Promise.all(tiles.map(tile => queryLayerViewTileOids(lv, entry, tile, perTileNum)))
        if (entry.destroyed || seq !== entry.seq) return true
        if (lvResults.every(list => Array.isArray(list))) {
          const clientPicked = roundRobinSampleOids(lvResults as Array<Array<number | string>>, budget)
          // layerView 尚未装入要素时可能返回空集：非空才直接采纳，空集回退图层查询确认（避免误写 1=2 后不再恢复）。
          if (clientPicked.length > 0) picked = clientPicked
        }
      }
      // layerView 不可用 / 正在加载 / 返回空集时走服务端 2×2 小批量查询（4 个请求 < 浏览器单源 6 连接上限）。
      if (!picked) {
        const results = await Promise.all(tiles.map(tile => queryServerTileOids(entry, tile, perTileNum)))
        if (entry.destroyed || seq !== entry.seq) return true
        // 必须全部子范围成功才采纳分格抽样；部分成功时残缺样本会导致标注挤在某个条带，
        // 统一回退到单次视野查询保证覆盖完整视野。
        if (results.every(list => Array.isArray(list))) {
          picked = roundRobinSampleOids(results as Array<Array<number | string>>, budget)
        }
      }
    } catch {
      // 走下方单次视野回退查询
    }

    if (!picked) {
      try {
        if (typeof layer.queryFeatures === 'function') {
          const result = await layer.queryFeatures({
            geometry: snapshotExtent,
            where: '1=1',
            outFields: [entry.oidField],
            returnGeometry: false,
            num: Math.max(budget * 2, 64),
          })
          if (entry.destroyed || seq !== entry.seq) return true
          const ids: Array<number | string> = []
          for (const feature of result?.features ?? []) {
            const id = feature?.attributes?.[entry.oidField] ?? feature?.getAttribute?.(entry.oidField)
            if (typeof id === 'number' || (typeof id === 'string' && id !== '')) ids.push(id)
          }
          picked = evenlySampleOids(ids, budget)
        } else if (typeof layer.queryObjectIds === 'function') {
          const ids = await layer.queryObjectIds({ geometry: snapshotExtent })
          if (entry.destroyed || seq !== entry.seq) return true
          picked = evenlySampleOids(Array.isArray(ids) ? ids : [], budget)
        }
      } catch {
        picked = null
      }
    }

    if (entry.destroyed || seq !== entry.seq) return true
    if (!picked) {
      entry.sampleFailCount += 1
      // 已有旧样本时保留旧样本稍后重试；连续失败 5 次后停止重试，交由后续视野变化事件驱动。
      if (entry.sampleFailCount <= 5) scheduleEntry(entry, RETRY_MS)
      return false
    }
    entry.sampleFailCount = 0
    const clause = buildSampledWhere(entry.oidField, picked)
    writeSampledClasses(entry, clause)
    entry.lastSampleExtentKey = extentKey
    return true
  }

  const budgetOf = (entry: DenseEntry): number => entry.budget || resolveViewLabelBudget(entry.geometryType) || MAX_VIEW_LABELS

  const scheduleEntry = (entry: DenseEntry, delay: number) => {
    if (entry.destroyed) return
    entry.scheduler.schedule(delay)
  }

  const runEntry = async (entry: DenseEntry) => {
    if (entry.destroyed || !entry.confirmed) return
    if (entry.running) {
      entry.pending = true
      return
    }
    // 图层整体隐藏时不发抽样查询（重新显示由 visible watch 触发）。
    if (entry.layer?.visible === false) return
    if (isViewBusy(options, view) || view?.interacting === true || Boolean(view?.animation)) {
      scheduleEntry(entry, RETRY_MS)
      return
    }
    entry.running = true
    try {
      await applySample(entry)
      // 初始挂起期间只有拿到抽样 where（或重试达上限放弃抽样）才恢复 labelsVisible，
      // 避免失败重试窗口内以未过滤的标注类全量排标签。
      if (entry.holdingLabels && (entry.lastClause || entry.sampleFailCount > 5)) releaseHold(entry)
    } finally {
      entry.running = false
      if (entry.pending && !entry.destroyed) {
        entry.pending = false
        scheduleEntry(entry, 0)
      }
    }
  }

  const createEntry = (layer: any): DenseEntry => {
    const fields: any[] = Array.isArray(layer.fields) ? layer.fields : []
    const fallback = fields.some(f => f?.name === 'OBJECTID') ? 'OBJECTID' : '__OBJECTID'
    const oidField =
      typeof layer.objectIdField === 'string' && layer.objectIdField ? layer.objectIdField : fallback
    const geometryType = String(layer.geometryType)
    const entry: DenseEntry = {
      layer,
      geometryType,
      oidField,
      budget: resolveViewLabelBudget(geometryType),
      base: [],
      baseVersion: 0,
      scheduler: null as any,
      running: false,
      pending: false,
      destroyed: false,
      confirmed: false,
      holdingLabels: false,
      userDisabled: false,
      lastClause: '',
      lastKey: '',
      lastSampleExtentKey: '',
      sampleFailCount: 0,
      layerViewPromise: null,
      visibleWatch: null,
      seq: 0,
    }
    entry.scheduler = createCoalescedScheduler(
      () => {
        void runEntry(entry)
      },
      RETRY_MS,
      {
        requestAnimationFrame: typeof requestAnimationFrame === 'function' ? cb => requestAnimationFrame(cb) : undefined,
        cancelAnimationFrame:
          typeof cancelAnimationFrame === 'function' ? handle => cancelAnimationFrame(handle) : undefined,
      },
    )
    captureBaseline(entry)
    return entry
  }

  /** 读取 applyLabeling 刚写入的标注类作为基准；若读到的只是本模块自己的采样结果则保留原基准。 */
  const captureBaseline = (entry: DenseEntry) => {
    const current = toClassArray(entry.layer)
    if (current.length === 0) return
    const ownSample = current.every(
      (lc: any) => lc?.[SAMPLED_FLAG] === true || (lc && typeof lc === 'object' && ownClassInstances.has(lc)),
    )
    if (ownSample && entry.base.length > 0) return
    entry.base = current.map((lc: any) => {
      const copy = cloneClass(lc)
      try {
        copy[SAMPLED_FLAG] = false
      } catch {
        // ignore
      }
      return copy
    })
    entry.baseVersion += 1
    entry.lastKey = ''
  }

  const runInitial = async (entry: DenseEntry) => {
    const layer = entry.layer
    // 同步挂起标注：避免 queryFeatureCount / queryFeatures 异步返回前原生引擎先对全量要素排一版标签。
    if (layer.labelsVisible === true) {
      entry.holdingLabels = true
      try {
        layer.__dshDenseHolding = true
        layer.labelsVisible = false
      } catch {
        entry.holdingLabels = false
      }
    }
    try {
      const count = await layer.queryFeatureCount()
      if (entry.destroyed) return
      if (typeof count !== 'number' || !Number.isFinite(count) || count <= DENSE_POINT_THRESHOLD) {
        sparseLayers.add(layer)
        releaseHold(entry)
        destroyEntry(entry)
        return
      }
      entry.confirmed = true
      const sampled = await applySample(entry)
      if (entry.destroyed) return
      if (sampled || entry.lastClause || entry.sampleFailCount > 5) {
        releaseHold(entry)
      } else {
        // 初次采样瞬态失败：保持临时挂起，由 scheduler 重试成功后再恢复显示。
        scheduleEntry(entry, RETRY_MS)
      }
    } catch {
      // 查询失败（图层未就绪 / 已被移除）：恢复标注并退出抽样，不影响原生行为。
      if (!entry.destroyed) {
        releaseHold(entry)
        destroyEntry(entry)
      }
    } finally {
      try {
        if (layer) delete layer.__dshDenseHolding
      } catch {
        // ignore
      }
    }
  }

  const register = (layer: any) => {
    if (destroyed || !layer) return
    if (entries.has(layer)) return
    if (!layer.geometryType) {
      // URL 图层（GeoJSON / FeatureLayer / CSV）创建时几何类型尚未确定，等元数据就绪再判断。
      // 瓦片/影像等非矢量图层没有 geometryType：等过一次后标记 checked，避免 when() 已就绪时无限重入。
      if (typeof layer.when === 'function' && !layer.__dshDensePending && !layer.__dshDenseChecked) {
        try {
          layer.__dshDensePending = true
          Promise.resolve(layer.when())
            .then(() => {
              layer.__dshDensePending = false
              layer.__dshDenseChecked = true
              if (!destroyed && !entries.has(layer)) register(layer)
            })
            .catch(() => {
              layer.__dshDensePending = false
              layer.__dshDenseChecked = true
            })
        } catch {
          layer.__dshDensePending = false
          layer.__dshDenseChecked = true
        }
      }
      return
    }
    if (!isDenseSampledGeometry(layer.geometryType)) return
    if (sparseLayers.has(layer)) return
    if (!labelsActive(layer)) return
    if (typeof layer.queryFeatureCount !== 'function') return
    if (typeof layer.queryFeatures !== 'function' && typeof layer.queryObjectIds !== 'function') return

    const entry = createEntry(layer)
    entries.set(layer, entry)
    try {
      entry.visibleWatch = layer.watch?.('visible', (visible: any) => {
        if (entry.destroyed) return
        if (visible !== false) scheduleEntry(entry, REFRESH_DEBOUNCE_MS)
      }) ?? null
    } catch {
      entry.visibleWatch = null
    }
    void runInitial(entry)
  }

  const refresh = (layer: any) => {
    if (destroyed || !layer) return
    if (!layer.geometryType) {
      // 几何类型未知时走 register 的等待逻辑。
      register(layer)
      return
    }
    if (!isDenseSampledGeometry(layer.geometryType)) {
      const existing = entries.get(layer)
      if (existing) {
        existing.holdingLabels = false
        destroyEntry(existing)
      }
      return
    }
    if (sparseLayers.has(layer)) return

    const entry = entries.get(layer)
    if (!entry) {
      register(layer)
      return
    }
    if (!labelsActive(layer) && !entry.holdingLabels) {
      destroyEntry(entry)
      return
    }
    if (labelsActive(layer)) entry.userDisabled = false
    else entry.userDisabled = true

    // 标注配置已由 applyLabeling 重写：重新取基准；已确认密集图层先同步套用旧视野样本，
    // 保证浏览器下一帧不会用未过滤的 where 全量排标签，随后异步刷新当前视野的新样本。
    captureBaseline(entry)
    if (entry.confirmed) {
      if (entry.lastClause) writeSampledClasses(entry, entry.lastClause)
      // 视野未变且已有样本时无需重新空间查询（样式/字段/颜色修改直接复用当前 OID 集）。
      const currentExtentKey = extentKeyOf(view?.extent)
      if (!entry.lastClause || entry.lastSampleExtentKey !== currentExtentKey) {
        scheduleEntry(entry, REFRESH_DEBOUNCE_MS)
      }
    }
  }

  const unregister = (layer: any) => {
    const entry = entries.get(layer)
    if (entry) {
      entry.holdingLabels = false
      destroyEntry(entry)
    }
  }

  const scheduleAll = (delay: number) => {
    if (destroyed || entries.size === 0) return
    for (const entry of entries.values()) scheduleEntry(entry, delay)
  }

  // extent 与 stationary 统一收敛到同一个 per-entry scheduler：同一图层一个防抖定时器，
  // 不再经过二级 extentScheduler 造成 extent 尾部一次 + stationary 一次的双触发链。
  try {
    extentWatch = view.watch?.('extent', () => scheduleAll(EXTENT_DEBOUNCE_MS)) ?? null
  } catch {
    extentWatch = null
  }
  try {
    stationaryWatch = view.watch?.('stationary', (value: any) => {
      if (value === true) scheduleAll(REFRESH_DEBOUNCE_MS)
    }) ?? null
  } catch {
    stationaryWatch = null
  }

  return {
    register,
    refresh,
    unregister,
    destroy() {
      destroyed = true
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
