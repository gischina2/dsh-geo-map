/**
 * 密集点图层标注的「视野内抽样」。
 *
 * 点数超过阈值时，若给全部要素开启标注，ArcGIS 标注引擎会在每次缩放/拖动时对所有
 * 标签做碰撞避让与文字栅格化，主线程出现数百毫秒级卡顿（实测 2 万点全量标注峰值约
 * 470ms）。之前的做法是对整份数据按 OBJECTID 均匀抽取约 500 个要素，把标注类的
 * `where` 固定为 `OBJECTID IN (...)`：但抽样是全局的（例如 3.2 万 POI 只抽 1.5%），
 * 任意视野里最多命中两三个点，而且 `IN (...)` 列表很长的标注类在当前 SDK 版本下还
 * 会整体失效——用户看到的现象就是「打开了标注，地图上什么都不显示」。
 *
 * 这里改成按当前视野采样：
 * - 视野内的要素数 ≤ 预算：全部参与标注（不写 where，行为与普通图层一致）；
 * - 视野内要素超预算：按 OBJECTID 均匀抽取至多 MAX_VIEW_LABELS 个（列表短、
 *   不会触发 SDK 的 where 失效，也足够填满视野）。
 * 视图范围变化并静止后重算，交互（缩放/拖动/动画）期间不重算，避免与交互抢主线程。
 */
import type { ArcgisModule } from '../arcgis'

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

/** 超过该要素数的点图层启用视野采样，避免全量标注拖慢交互。 */
export const DENSE_POINT_THRESHOLD = 500
/** 单次视野内最多参与标注的要素数：160 个短 ID 的 IN 列表约 1KB，检索快且标注足够密。 */
const MAX_VIEW_LABELS = 160
const EXTENT_DEBOUNCE_MS = 260
const RETRY_MS = 160

/** 标记本模块写入的标注类，刷新时据此区分「新的标注配置」与「自己上一次的采样结果」。 */
const SAMPLED_FLAG = '__dshViewSampled'

interface DenseEntry {
  layer: any
  oidField: string
  /** applyLabeling 生成、尚未采样的原始标注类（含用户过滤器），采样在其基础上追加 where。 */
  base: any[]
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  pending: boolean
  destroyed: boolean
  /** 已确认要素数超过阈值；未确认前不改写标注类。 */
  confirmed: boolean
  lastKey: string
}

function toClassArray(layer: any): any[] {
  const raw = layer?.labelingInfo
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  if (typeof raw.toArray === 'function') return raw.toArray()
  if (typeof raw.length === 'number') return Array.from(raw as ArrayLike<any>)
  return []
}

function isDenseGeometry(geometryType: unknown): boolean {
  return geometryType === 'point' || geometryType === 'multipoint'
}

function labelsActive(layer: any): boolean {
  if (toClassArray(layer).length === 0) return false
  return layer.labelsVisible === true || layer.__dshResumeLabels === true
}

function cloneClass(layer: any, lc: any): any {
  try {
    if (typeof lc?.clone === 'function') return lc.clone()
  } catch {
    // 某些实例缺少 clone，退化为直接复用（仍不修改原对象）
  }
  return lc
}

export function createDensePointLabels(options: DensePointLabelOptions): DensePointLabels {
  const { arcgis, view, viewType } = options
  const entries = new Map<any, DenseEntry>()
  /** 要素数不超过阈值的图层无需再查计数（标注保持原生全量行为）。 */
  const sparseLayers = new WeakSet<object>()
  let destroyed = false
  let extentWatch: any = null
  let extentTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (entry: DenseEntry) => {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
  }

  const destroyEntry = (entry: DenseEntry) => {
    if (entry.destroyed) return
    entry.destroyed = true
    clearTimer(entry)
    entries.delete(entry.layer)
  }

  const scheduleEntry = (entry: DenseEntry, delay: number) => {
    if (entry.destroyed) return
    clearTimer(entry)
    entry.timer = setTimeout(() => {
      entry.timer = null
      if (!entry.destroyed) void runEntry(entry)
    }, delay)
  }

  /** 读取 applyLabeling 刚写入的标注类作为基准；若读到的只是本模块自己的采样结果则保留原基准。 */
  const captureBaseline = (entry: DenseEntry) => {
    const current = toClassArray(entry.layer)
    if (current.length === 0) return
    const ownSample = current.every((lc: any) => lc?.[SAMPLED_FLAG] === true)
    if (ownSample && entry.base.length > 0) return
    entry.base = current.map((lc: any) => {
      const copy = cloneClass(entry.layer, lc)
      try {
        copy[SAMPLED_FLAG] = false
      } catch {
        // 只读实例无法打标记也不影响采样
      }
      return copy
    })
    entry.lastKey = ''
  }

  const applySample = async (entry: DenseEntry) => {
    const layer = entry.layer
    const extent = view?.extent
    if (!extent || !(extent.width > 0) || !(extent.height > 0)) return
    if (entry.base.length === 0) return

    let visibleIds: any[] = []
    try {
      const ids = await layer.queryObjectIds({ geometry: extent })
      if (Array.isArray(ids)) visibleIds = ids
    } catch {
      // 空间查询失败时保留现有标注，下一次视图变化再试。
      return
    }
    if (entry.destroyed || !entry.layer) return

    let clause = '1=2'
    if (visibleIds.length > 0) {
      let picked = visibleIds
      if (visibleIds.length > MAX_VIEW_LABELS) {
        const stride = Math.ceil(visibleIds.length / MAX_VIEW_LABELS)
        picked = []
        for (let i = 0; i < visibleIds.length; i += stride) picked.push(visibleIds[i])
      }
      clause = `${entry.oidField} IN (${picked.join(',')})`
    }
    if (clause === entry.lastKey) return

    const next = entry.base.map((lc: any) => {
      const copy = cloneClass(layer, lc)
      try {
        copy[SAMPLED_FLAG] = true
      } catch {
        // ignore
      }
      const baseWhere = typeof lc?.where === 'string' ? lc.where.trim() : ''
      copy.where = baseWhere ? `(${baseWhere}) AND (${clause})` : clause
      return copy
    })
    try {
      layer.labelingInfo = next
      entry.lastKey = clause
    } catch {
      // 图层不可写时保留上一次的采样结果
    }
  }

  const runEntry = async (entry: DenseEntry) => {
    if (entry.destroyed || !entry.confirmed) return
    if (entry.running) {
      entry.pending = true
      return
    }
    if (options.isBusy?.()) {
      scheduleEntry(entry, RETRY_MS)
      return
    }
    entry.running = true
    try {
      await applySample(entry)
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
    const oidField = typeof layer.objectIdField === 'string' && layer.objectIdField ? layer.objectIdField : fallback
    return {
      layer,
      oidField,
      base: [],
      timer: null,
      running: false,
      pending: false,
      destroyed: false,
      confirmed: false,
      lastKey: '',
    }
  }

  const register = (layer: any) => {
    if (destroyed || viewType !== '2d' || !layer) return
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
    if (!isDenseGeometry(layer.geometryType)) return
    if (sparseLayers.has(layer)) return
    if (!labelsActive(layer)) return
    if (typeof layer.queryFeatureCount !== 'function' || typeof layer.queryObjectIds !== 'function') return

    const entry = createEntry(layer)
    entries.set(layer, entry)
    captureBaseline(entry)
    void (async () => {
      try {
        const count = await layer.queryFeatureCount()
        if (entry.destroyed) return
        if (typeof count !== 'number' || !Number.isFinite(count) || count <= DENSE_POINT_THRESHOLD) {
          // 要素数不多：保持原生全量标注，不写 where。
          sparseLayers.add(layer)
          destroyEntry(entry)
          return
        }
        entry.confirmed = true
        await applySample(entry)
      } catch {
        // 查询失败（图层未就绪 / 已被移除）：不影响原生标注
      }
    })()
  }

  const refresh = (layer: any) => {
    if (destroyed || viewType !== '2d' || !layer) return
    if (!isDenseGeometry(layer.geometryType)) {
      // 几何类型未知时走 register 的等待逻辑。
      if (!layer.geometryType) register(layer)
      return
    }
    const entry = entries.get(layer)
    if (!entry) {
      register(layer)
      return
    }
    if (!labelsActive(layer)) {
      destroyEntry(entry)
      return
    }
    // 标注配置已由 applyLabeling 重写：重新取基准并立刻按当前视野采样。
    captureBaseline(entry)
    scheduleEntry(entry, 0)
  }

  const unregister = (layer: any) => {
    const entry = entries.get(layer)
    if (entry) destroyEntry(entry)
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
    extentWatch = view.watch?.('extent', () => scheduleAll(EXTENT_DEBOUNCE_MS)) ?? null
  } catch {
    extentWatch = null
  }

  // arcgis 目前仅用于类型约束；保留引用避免打包器把参数判为未使用。
  void arcgis

  return {
    register,
    refresh,
    unregister,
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
