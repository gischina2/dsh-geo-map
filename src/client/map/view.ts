import type { ArcgisModule } from '../arcgis'
import type { BBox, GeoLayerDescriptor, ViewType } from '@shared/types'
import { createDensePointLabels } from './densePointLabels'
import { createPolygonLabelOverlay } from './polygonLabels'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface BasemapItem {
  id: string
  label: string
  /** 置灰不可选：无网络 / 天地图不可达 / 配置禁用在线底图时为 true。 */
  disabled?: boolean
  disabledReason?: string
}

/** 底部信息条展示的视图状态（坐标与范围统一转为 WGS84 经纬度）。 */
export interface ViewState {
  zoom: number
  longitude: number | null
  latitude: number | null
  /** 视点高度（米）。二维视图用可视范围估算，三维取相机海拔。 */
  altitude: number | null
  /** 方位角（度，0 = 正北）。 */
  heading: number
  /** 俯仰角（度，0 = 垂直俯视）。 */
  tilt: number
  /** 可视范围 [xmin, ymin, xmax, ymax]（WGS84 经纬度）。 */
  bbox: [number, number, number, number] | null
  /** 显示坐标系：三维为 Globe，二维为 EPSG 编号。 */
  crs: string
}

export interface MapSessionOptions {
  arcgis: ArcgisModule
  container: HTMLElement
  viewType: '2d' | '3d'
  center?: [number, number]
  zoom?: number
  /**
   * Layers added to the Map before the view is created. Needed because a Map
   * with `basemap: null` and no layers cannot establish a spatialReference,
   * which leaves MapView.when() pending forever.
   */
  initialBasemap?: { base: unknown | null; annotation: unknown | null }
  /** 天地图底图是否可用（由面板在底图菜单中展示）。 */
  basemapItems?: BasemapItem[]
  /** Id of the active entry, e.g. `vec`, `img`, `custom:<id>`. */
  basemapKind?: string
  /** Invoked when the view state changes, used by the bottom info bar. */
  onViewStateChange?: (state: ViewState) => void
}

export interface MapSession {
  arcgis: ArcgisModule
  map: any
  view: any
  viewType: '2d' | '3d'
  setBasemap(base: any | null, annotation: any | null): void
  zoomIn(): void
  zoomOut(): void
  goHome(): void
  /** 3D only: toggle between pan and rotate navigation. */
  toggleNavigationMode(): void
  /** 3D only: current navigation mode. */
  navigationMode(): 'pan' | 'rotate'
  /** 3D only: reset camera heading/orientation to north-up. */
  resetOrientation(): void
  /**
   * 标注配置原地更新后同步伴随标注：面图层的视野内重复标注伴随层，
   * 以及密集点图层的视野内标注采样。
   */
  syncPolygonLabelOverlay(layer: any): void
  addLayer(layer: any): void
  removeLayer(layer: any): void
  /** Re-apply draw order for operational layers (basemap stays at the bottom). */
  reorderLayers(layers: any[]): void
  zoomToBBox(bbox?: BBox): Promise<void>
  zoomToLayer(layer: any): Promise<void>
  /**
   * 按属性表行号高亮图层要素（行号对应数据源原始顺序）；传入空数组清除高亮。
   * 单个要素时同时将视图定位到该要素。
   */
  highlightFeatures(layer: any, indices: number[]): Promise<void>
  clearHighlight(): void
  resize(): void
  destroy(): void
}

export function supportsWebGL2(): boolean {
  if (typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    return canvas.getContext('webgl2') !== null
  } catch {
    return false
  }
}

/**
 * 3D layers are only valid in SceneView. A SceneView can host 2D layers too,
 * so a single 3D layer promotes the whole panel to 3D.
 */
export function pickViewType(descriptors: GeoLayerDescriptor[], requested: ViewType = 'auto'): '2d' | '3d' {
  if (requested === '2d' || requested === '3d') return requested
  const has3d = descriptors.some(
    d =>
      d.sourceType === 'sceneserver' ||
      d.sourceType === 'tiles3d' ||
      d.viewType === '3d' ||
      d.terrainEnabled === true,
  )
  return has3d ? '3d' : '2d'
}

const WEB_MERCATOR_LIMIT = 20037508.342789244

function spatialRefWkid(sr: any): number | null {
  const wkid = sr?.latestWkid ?? sr?.wkid
  return typeof wkid === 'number' && Number.isFinite(wkid) ? wkid : null
}

function isGeographicWkid(wkid: number | null): boolean {
  return wkid === 4326 || wkid === 4490 || wkid === 4269 || wkid === 4258
}

function mercatorToLngLat(x: number, y: number): [number, number] {
  const longitude = (x / 6378137) * (180 / Math.PI)
  const clampedY = Math.max(-WEB_MERCATOR_LIMIT, Math.min(WEB_MERCATOR_LIMIT, y))
  const latitude = (2 * Math.atan(Math.exp(clampedY / 6378137)) - Math.PI / 2) * (180 / Math.PI)
  return [longitude, latitude]
}

function pointToLngLat(point: any, view: any): [number, number] | null {
  if (!point) return null
  const x = Number.isFinite(point.x) ? point.x : point.longitude
  const y = Number.isFinite(point.y) ? point.y : point.latitude
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const wkid = spatialRefWkid(point.spatialReference ?? view?.spatialReference)
  const geographic = isGeographicWkid(wkid) || (wkid == null && Math.abs(x) <= 180 && Math.abs(y) <= 90)
  return geographic ? [x, y] : mercatorToLngLat(x, y)
}

function extentToBbox(extent: any, view: any): [number, number, number, number] | null {
  if (!extent) return null
  const { xmin, ymin, xmax, ymax } = extent
  if (![xmin, ymin, xmax, ymax].every((value: unknown) => typeof value === 'number' && Number.isFinite(value))) {
    return null
  }
  const wkid = spatialRefWkid(extent.spatialReference ?? view?.spatialReference)
  const geographic =
    isGeographicWkid(wkid) ||
    (wkid == null &&
      Math.abs(xmin) <= 180 &&
      Math.abs(xmax) <= 180 &&
      Math.abs(ymin) <= 90 &&
      Math.abs(ymax) <= 90)
  if (geographic) return [xmin, ymin, xmax, ymax]
  const [west, south] = mercatorToLngLat(xmin, ymin)
  const [east, north] = mercatorToLngLat(xmax, ymax)
  return [west, south, east, north]
}

function readZoom(view: any): number {
  const raw = view?.zoom
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw
  // 无底图时视图未就绪，zoom 会停在 -1；用 scale 反推缩放级别。
  const scale = view?.scale
  if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0) {
    return Math.max(0, Math.log2(591657527.591555 / scale))
  }
  return 0
}

function readViewState(view: any, viewType: '2d' | '3d'): ViewState {
  const center = pointToLngLat(view?.center, view)
  const longitude = center ? center[0] : null
  const latitude = center ? center[1] : null
  const zoom = readZoom(view)

  let heading = 0
  let tilt = 0
  let altitude: number | null = null
  if (viewType === '3d') {
    const camera = view?.camera
    if (Number.isFinite(camera?.heading)) heading = camera.heading
    if (Number.isFinite(camera?.tilt)) tilt = camera.tilt
    const z = camera?.position?.z
    if (Number.isFinite(z)) altitude = z
  } else {
    if (Number.isFinite(view?.rotation)) heading = view.rotation
    tilt = 0
  }
  if (altitude == null) {
    // 二维 MapView 没有相机高度：用可视范围高度估算视点高度。
    const extent = view?.extent
    if (extent && Number.isFinite(extent.ymin) && Number.isFinite(extent.ymax)) {
      const height = Math.abs(extent.ymax - extent.ymin)
      const latRad = ((latitude ?? 0) * Math.PI) / 180
      const groundHeight = height * Math.cos(latRad)
      // 垂直视场按 55° 估算：视点高度 ≈ 可视地面高度 / (2 tan(fov/2))
      const fov = (55 * Math.PI) / 180
      const estimate = groundHeight / (2 * Math.tan(fov / 2))
      if (Number.isFinite(estimate) && estimate > 0) altitude = estimate
    }
  }

  const wkid = spatialRefWkid(view?.spatialReference)
  const crs =
    viewType === '3d' ? 'Globe' : `EPSG:${wkid === 102100 || wkid === 102113 ? 3857 : (wkid ?? 3857)}`

  return {
    zoom,
    longitude,
    latitude,
    altitude,
    heading: ((heading % 360) + 360) % 360,
    tilt,
    bbox: extentToBbox(view?.extent, view),
    crs,
  }
}

export async function createMapSession(options: MapSessionOptions): Promise<MapSession> {
  const { arcgis, container, viewType } = options
  const center = options.center ?? [104.0, 35.0]
  const zoom = options.zoom ?? 3

  const map = new arcgis.Map({
    basemap: null,
    // Never let SceneView default to the ArcGIS Online world elevation service.
    ...(viewType === '3d' ? { ground: 'absolute' } : {}),
  })

  // Add the initial basemap layers BEFORE creating the view so the Map has a
  // spatialReference (otherwise view.when() never resolves).
  const initBase = options.initialBasemap?.base ?? null
  const initAnnotation = options.initialBasemap?.annotation ?? null
  if (initBase) map.add(initBase)
  if (initAnnotation) map.add(initAnnotation)

  const view =
    viewType === '3d'
      ? new arcgis.SceneView({
          container,
          map,
          center,
          zoom,
          padding: { top: 8 },
          qualityProfile: 'medium',
          environment: { atmosphereEnabled: true, starsEnabled: false },
          ui: { components: [] },
        })
      : new arcgis.MapView({
          container,
          map,
          // Leave room for the floating toolbar on the top-right.
          padding: { top: 8 },
          // 二维视图始终固定 Web Mercator。即使初始没有底图，也不能让视图
          // 退化为 EPSG:4326，否则后续加入天地图、GeoTIFF 和 XYZ 瓦片会不兼容。
          // 初始范围仍覆盖中国，坐标由经纬度 72/15/137/54 转为 EPSG:3857。
          spatialReference: { wkid: 3857 },
          extent: {
            xmin: 8011254.98,
            ymin: 1689200.14,
            xmax: 15248019.68,
            ymax: 7156345.55,
            spatialReference: { wkid: 3857 },
          },
          constraints: { rotationEnabled: false },
          ui: { components: [] },
        })

  // 注意：不要在无底图（首次未配置 tk）时 await view.when()。
  // Map 没有空间参考时视图初始化会一直挂起，导致会话永远不就绪，
  // 之后保存 Key 也无法把底图加进来。控件可以在视图就绪前添加。
  // 控件实例只保留能力，不再挂到 view.ui：地图画面保持干净，
  // 缩放 / 主页 / 导航模式 / 指北 / 二三维切换 / 底图切换统一由面板底部操作条驱动。
  const zoomWidget = new arcgis.Zoom({ view })
  const homeWidget = new arcgis.Home({ view })
  const navigationToggle = viewType === '3d' ? new arcgis.NavigationToggle({ view }) : null
  const compass = viewType === '3d' ? new arcgis.Compass({ view }) : null

  let basemapBase: any | null = initBase
  let basemapAnnotation: any | null = initAnnotation

  const observer =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          try {
            view.resize()
          } catch {
            // view may be destroyed while the observer fires
          }
        })
  observer?.observe(container)

  // 底部信息条：合并 center / zoom / extent / rotation / camera 变化，120ms 节流后上报。
  const emitViewState = () => {
    try {
      options.onViewStateChange?.(readViewState(view, viewType))
    } catch {
      // 视图销毁过程中读取状态可能抛错，忽略。
    }
  }
  let stateTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleViewState = () => {
    if (stateTimer !== null) return
    stateTimer = setTimeout(() => {
      stateTimer = null
      emitViewState()
    }, 120)
  }
  const watchView = (property: string) => {
    try {
      return view.watch?.(property, scheduleViewState) ?? null
    } catch {
      // 某些视图不支持该属性（如二维没有 camera），跳过即可。
      return null
    }
  }
  const stateWatches = ['center', 'zoom', 'extent', 'rotation', 'camera']
    .map(watchView)
    .filter(Boolean)

  // 缩放 / 拖动（view.interacting）期间临时隐藏标注：ArcGIS 标注引擎会在
  // 每一帧交互时对标签重算碰撞避让与文字栅格化，密集点图层缩放时单帧可达
  // 60–90ms。交互期间隐藏标注，交互停止约 350ms 后再恢复（连续滚轮/拖动
  // 期间不反复重算），缩放/拖动保持流畅；用户手动关闭标注的图层不会被恢复。
  let resumeLabelTimer: ReturnType<typeof setTimeout> | null = null
  let interactionLabelsHidden = false
  const isViewInteracting = (): boolean => {
    try {
      return view.interacting === true || Boolean((view as any).animation)
    } catch {
      return false
    }
  }
  const syncInteractionLabels = () => {
    try {
      const active = isViewInteracting()
      if (active) {
        if (resumeLabelTimer !== null) {
          clearTimeout(resumeLabelTimer)
          resumeLabelTimer = null
        }
        if (interactionLabelsHidden) return
        interactionLabelsHidden = true
        const layers: any[] = (map as any).layers?.toArray?.() ?? []
        for (const layer of layers) {
          if (!layer || !('labelsVisible' in layer)) continue
          if (layer.labelsVisible) {
            layer.__dshResumeLabels = true
            layer.labelsVisible = false
          }
        }
        return
      }
      if (!interactionLabelsHidden) return
      // 交互结束：稍作延迟再恢复标注，避免连续滚轮/拖动期间反复重算。
      if (resumeLabelTimer !== null) clearTimeout(resumeLabelTimer)
      resumeLabelTimer = setTimeout(() => {
        resumeLabelTimer = null
        interactionLabelsHidden = false
        try {
          const layers: any[] = (map as any).layers?.toArray?.() ?? []
          for (const layer of layers) {
            if (!layer || layer.__dshResumeLabels !== true) continue
            layer.__dshResumeLabels = false
            layer.labelsVisible = true
          }
        } catch {
          // 恢复标注失败不影响地图本身
        }
      }, 350)
    } catch {
      // 交互状态切换失败不影响地图本身
    }
  }
  const interactingWatch = (() => {
    try {
      return view.watch?.('interacting', syncInteractionLabels)
    } catch {
      return null
    }
  })()
  const animationWatch = (() => {
    try {
      // 程序化缩放/跳转（工具按钮、goTo）走 animation 而非 interacting，一并处理。
      return view.watch?.('animation', syncInteractionLabels)
    } catch {
      return null
    }
  })()
  // 面图层大要素的视野内重复标注（仅在二维视图启用）。
  const polygonLabelOverlay = createPolygonLabelOverlay({
    arcgis,
    map,
    view,
    viewType,
    isBusy: isViewInteracting,
  })
  // 密集点图层按当前视野采样参与标注的要素（避免大数量点标注全量渲染卡顿或全部消失）。
  const densePointLabels = createDensePointLabels({
    arcgis,
    view,
    viewType,
    isBusy: isViewInteracting,
  })
  emitViewState()
  void Promise.resolve(view.when?.())
    .then(() => emitViewState())
    .catch(() => {
      // 无底图时 view.when 可能一直挂起或被拒绝，忽略。
    })

  // 属性表选中联动：缓存图层要素（按数据源顺序），用 layerView.highlight 高亮。
  let highlightHandle: any = null
  let highlightSeq = 0
  const featureCache = new WeakMap<object, Promise<{ layerView: any | null; features: any[] }>>()

  const loadLayerFeatures = (layer: any): Promise<{ layerView: any | null; features: any[] }> => {
    if (!layer || typeof layer !== 'object') return Promise.resolve({ layerView: null, features: [] })
    const cached = featureCache.get(layer)
    if (cached) return cached
    const pending = (async () => {
      try {
        const layerView = await view.whenLayerView(layer)
        if (!layerView) return { layerView: null, features: [] }
        // 图层/视图刚创建或尺寸变化期间 queryFeatures 可能暂时失败或返回空，重试几次。
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            // 优先查整个图层（layerView.queryFeatures 只返回视图内的要素，会和属性表行号错位）。
            const result = await layer.queryFeatures({ where: '1=1', outFields: ['*'], returnGeometry: true })
            const features = result?.features ?? []
            if (features.length > 0) return { layerView, features }
          } catch {
            // 稍后重试
          }
          await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)))
        }
        featureCache.delete(layer)
        return { layerView, features: [] }
      } catch {
        featureCache.delete(layer)
        return { layerView: null, features: [] }
      }
    })()
    featureCache.set(layer, pending)
    return pending
  }

  const clearHighlight = () => {
    highlightSeq++
    if (!highlightHandle) return
    try {
      highlightHandle.remove?.()
    } catch {
      // layerView 可能已随图层销毁
    }
    highlightHandle = null
  }

  return {
    arcgis,
    map,
    view,
    viewType,
    setBasemap(base, annotation) {
      if (basemapBase) map.remove(basemapBase)
      if (basemapAnnotation) map.remove(basemapAnnotation)
      basemapBase = base
      basemapAnnotation = annotation
      if (base) map.add(base, 0)
      if (annotation) map.add(annotation, base ? 1 : 0)
    },
    zoomIn() {
      try {
        zoomWidget.viewModel?.zoomIn?.()
      } catch {
        // 视图尚未就绪时忽略
      }
    },
    zoomOut() {
      try {
        zoomWidget.viewModel?.zoomOut?.()
      } catch {
        // 视图尚未就绪时忽略
      }
    },
    goHome() {
      try {
        homeWidget.viewModel?.go?.()
      } catch {
        // 视图尚未就绪时忽略
      }
    },
    toggleNavigationMode() {
      try {
        navigationToggle?.toggle?.()
      } catch {
        // 非三维或视图未就绪时忽略
      }
    },
    navigationMode() {
      return navigationToggle?.viewModel?.navigationMode === 'rotate' ? 'rotate' : 'pan'
    },
    resetOrientation() {
      try {
        compass?.viewModel?.reset?.()
      } catch {
        // 非三维或视图未就绪时忽略
      }
    },
    syncPolygonLabelOverlay(layer) {
      polygonLabelOverlay.refresh(layer)
      densePointLabels.refresh(layer)
    },
    addLayer(layer) {
      map.add(layer)
      polygonLabelOverlay.register(layer)
      polygonLabelOverlay.bringToTop()
      densePointLabels.register(layer)
    },
    removeLayer(layer) {
      polygonLabelOverlay.unregister(layer)
      densePointLabels.unregister(layer)
      map.remove(layer)
      layer?.destroy?.()
    },
    reorderLayers(layers) {
      if (layers.length === 0) return
      // Basemap base/annotation may occupy the first slots; companion label
      // layers sit on top and must not be counted as operational layers.
      const companions = new Set(polygonLabelOverlay.companionLayers())
      const offset = Math.max(0, map.layers.length - layers.length - companions.size)
      layers.forEach((layer, index) => {
        if (map.layers.includes(layer)) map.reorder(layer, offset + index)
      })
      polygonLabelOverlay.bringToTop()
    },
    async zoomToBBox(bbox) {
      if (!bbox) return
      const [xmin, ymin, xmax, ymax] = bbox
      const extent = new arcgis.Extent({ xmin, ymin, xmax, ymax, spatialReference: { wkid: 4326 } })
      await view.goTo(extent)
    },
    async zoomToLayer(layer) {
      // SceneLayer / ImageLayer 的 fullExtent 要等图层加载完成才可用。
      try {
        await layer?.when?.()
      } catch {
        // 图层加载失败时忽略，保留当前视图
      }
      if (layer?.fullExtent) await view.goTo(layer.fullExtent)
    },
    async highlightFeatures(layer, indices) {
      clearHighlight()
      const seq = highlightSeq
      const unique = [...new Set(indices)].filter(index => Number.isInteger(index) && index >= 0)
      if (unique.length === 0) return
      const { layerView, features } = await loadLayerFeatures(layer)
      if (seq !== highlightSeq || !layerView || features.length === 0) return
      const picked = unique.map(index => features[index]).filter(Boolean)
      if (picked.length === 0) return
      let handle: any = null
      try {
        handle = layerView.highlight(picked)
      } catch {
        return
      }
      if (seq !== highlightSeq) {
        try {
          handle?.remove?.()
        } catch {
          // 已被后续选择替换
        }
        return
      }
      highlightHandle = handle
      if (picked.length !== 1) return
      const geometry = picked[0]?.geometry
      if (!geometry) return
      try {
        if (geometry.type === 'point') {
          // 无底图时 MapView 的 zoom 目标可能不生效，改用点周围的小范围 Extent 定位。
          const x = Number.isFinite(geometry.x) ? geometry.x : geometry.longitude
          const y = Number.isFinite(geometry.y) ? geometry.y : geometry.latitude
          const wkid = spatialRefWkid(geometry.spatialReference ?? view.spatialReference) ?? 3857
          if (Number.isFinite(x) && Number.isFinite(y)) {
            const half = isGeographicWkid(wkid) ? 0.04 : 4500
            const extent = new arcgis.Extent({
              xmin: x - half,
              ymin: y - half,
              xmax: x + half,
              ymax: y + half,
              spatialReference: { wkid },
            })
            await view.goTo(extent, { duration: 350 })
          } else {
            await view.goTo({ center: geometry }, { duration: 350 })
          }
        } else {
          await view.goTo(geometry, { duration: 350 })
        }
      } catch {
        // 视图未就绪或无法定位时保留高亮即可
      }
    },
    clearHighlight,
    resize() {
      view.resize()
    },
    destroy() {
      observer?.disconnect()
      if (stateTimer !== null) {
        clearTimeout(stateTimer)
        stateTimer = null
      }
      for (const watch of stateWatches) {
        try {
          ;(watch as any)?.remove?.()
        } catch {
          // watch may already be removed with the view
        }
      }
      try {
        interactingWatch?.remove?.()
        animationWatch?.remove?.()
      } catch {
        // watch may already be removed with the view
      }
      if (resumeLabelTimer !== null) {
        clearTimeout(resumeLabelTimer)
        resumeLabelTimer = null
      }
      polygonLabelOverlay.destroy()
      densePointLabels.destroy()
      for (const widget of [zoomWidget, homeWidget, navigationToggle, compass]) {
        try {
          widget?.destroy?.()
        } catch {
          // widget may already be destroyed with the view
        }
      }
      try {
        view.destroy()
        map.destroy()
      } catch {
        // already destroyed
      }
    },
  }
}
