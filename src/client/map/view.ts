import type { ArcgisModule } from '../arcgis'
import type { BBox, GeoLayerDescriptor, ViewType } from '@shared/types'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface BasemapItem {
  id: string
  label: string
  /** 置灰不可选：无网络 / 天地图不可达 / 配置禁用在线底图时为 true。 */
  disabled?: boolean
  disabledReason?: string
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
  /** Entries of the basemap switcher: two Tianditu defaults plus custom ones. */
  basemapItems?: BasemapItem[]
  /** Id of the active entry, e.g. `vec`, `img`, `custom:<id>`. */
  basemapKind?: string
  /** Invoked when the user picks a basemap from the switcher. */
  onBasemapSelect?: (id: string) => void
  /** Current 2D/3D preference, highlighted in the view-mode switcher. */
  viewMode?: 'auto' | '2d' | '3d'
  /** Invoked when the user picks 自动 / 2D / 3D from the view-mode switcher. */
  onViewModeSelect?: (mode: 'auto' | '2d' | '3d') => void
  /**
   * Custom layer panel element (data-source grouped). When omitted the default
   * ArcGIS LayerList is used.
   */
  layerPanelElement?: HTMLElement
}

export interface MapSession {
  arcgis: ArcgisModule
  map: any
  view: any
  viewType: '2d' | '3d'
  setBasemap(base: any | null, annotation: any | null): void
  /** Rebuild the basemap switcher after custom basemaps are added or removed. */
  updateBasemapMenu(items: BasemapItem[], activeId: string): void
  /** Re-highlight the view-mode switcher after the mode changes. */
  updateViewMode(mode: 'auto' | '2d' | '3d'): void
  addLayer(layer: any): void
  removeLayer(layer: any): void
  /** Re-apply draw order for operational layers (basemap stays at the bottom). */
  reorderLayers(layers: any[]): void
  zoomToBBox(bbox?: BBox): Promise<void>
  zoomToLayer(layer: any): Promise<void>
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
  const widgets = [new arcgis.Zoom({ view }), new arcgis.Home({ view })]
  if (viewType === '3d') {
    // 三维导航：平移/旋转模式切换 + 指南针（重置地图方向），放在缩放按钮下方。
    widgets.push(new arcgis.NavigationToggle({ view }))
    widgets.push(new arcgis.Compass({ view }))
  }
  for (const widget of widgets) view.ui.add(widget, 'top-left')

  const layerList = new arcgis.Expand({
    view,
    content: options.layerPanelElement ?? new arcgis.LayerList({ view }),
    expanded: false,
    group: 'top-right',
    expandIcon: 'layers',
    expandTooltip: '图层管理',
  })

  const basemapPanel = document.createElement('div')
  basemapPanel.className = 'dsh-geo-basemap-expand'
  const renderBasemapMenu = (items: BasemapItem[], activeId: string) => {
    basemapPanel.textContent = ''
    for (const item of items) {
      const btn = document.createElement('button')
      const isActive = item.id === activeId
      btn.className = `dsh-geo-menu-item${isActive ? ' is-active' : ''}${item.disabled ? ' is-disabled' : ''}`
      btn.textContent = item.label
      if (item.disabled) {
        btn.disabled = true
        btn.title = item.disabledReason ?? '当前不可用'
      } else {
        btn.addEventListener('click', () => {
          basemapPanel.querySelectorAll('.dsh-geo-menu-item').forEach(el => el.classList.remove('is-active'))
          btn.classList.add('is-active')
          options.onBasemapSelect?.(item.id)
        })
      }
      basemapPanel.append(btn)
    }
  }
  const initialItems = options.basemapItems?.length
    ? options.basemapItems
    : [
        { id: 'vec', label: '天地图矢量' },
        { id: 'img', label: '天地图影像' },
      ]
  renderBasemapMenu(initialItems, options.basemapKind ?? 'vec')

  // 4.34 的 Expand.icon 是只读的，toggle 按钮实际读取 expandIcon（Calcite 图标名）。
  // 'globe' 对应离线资产 assets/components/assets/icon/globe16|24|32.json。
  const basemapExpand = new arcgis.Expand({
    view,
    content: basemapPanel,
    expanded: false,
    group: 'bottom-right',
    expandIcon: 'globe',
    expandTooltip: '底图切换',
  })
  view.ui.add(layerList, 'top-right')
  view.ui.add(basemapExpand, 'bottom-right')

  // 二三维切换：图层管理按钮正下方，与图层管理同样的 calcite-action 按钮，
  // 文字直接显示当前模式（自动 / 2D / 3D），点击弹出切换菜单。
  const viewModePanel = document.createElement('div')
  viewModePanel.className = 'dsh-geo-viewmode-menu'
  viewModePanel.hidden = true
  const viewModeButton = document.createElement('button')
  viewModeButton.type = 'button'
  viewModeButton.className = 'dsh-geo-viewmode-btn'
  viewModeButton.title = '二三维切换'
  viewModeButton.setAttribute('aria-expanded', 'false')
  const viewModeLabel = document.createElement('span')
  viewModeLabel.className = 'dsh-geo-viewmode-label'
  viewModeButton.append(viewModeLabel)
  const closeViewModeMenu = () => {
    viewModePanel.hidden = true
    viewModeButton.setAttribute('aria-expanded', 'false')
  }
  const renderViewModeMenu = (mode: 'auto' | '2d' | '3d') => {
    viewModeLabel.textContent = mode === 'auto' ? '自动' : mode === '2d' ? '2D' : '3D'
    viewModePanel.textContent = ''
    for (const item of [
      { id: 'auto' as const, label: '自动', hint: '三维图层或地形 DEM 触发三维' },
      { id: '2d' as const, label: '2D', hint: '强制二维 MapView' },
      { id: '3d' as const, label: '3D', hint: '强制三维 SceneView' },
    ]) {
      const btn = document.createElement('button')
      btn.className = `dsh-geo-menu-item${item.id === mode ? ' is-active' : ''}`
      btn.textContent = item.label
      btn.title = item.hint
      btn.addEventListener('click', () => {
        closeViewModeMenu()
        options.onViewModeSelect?.(item.id)
      })
      viewModePanel.append(btn)
    }
  }
  renderViewModeMenu(options.viewMode ?? 'auto')
  viewModeButton.addEventListener('click', () => {
    if (viewModePanel.hidden) {
      viewModePanel.hidden = false
      viewModeButton.setAttribute('aria-expanded', 'true')
    } else {
      closeViewModeMenu()
    }
  })
  const viewModeWidget = document.createElement('div')
  viewModeWidget.className = 'dsh-geo-viewmode'
  viewModeWidget.append(viewModeButton, viewModePanel)
  // 后 add 的控件排在图层管理下面。
  view.ui.add(viewModeWidget, 'top-right')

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
    updateBasemapMenu(items, activeId) {
      renderBasemapMenu(items, activeId)
    },
    updateViewMode(mode) {
      renderViewModeMenu(mode)
    },
    addLayer(layer) {
      map.add(layer)
    },
    removeLayer(layer) {
      map.remove(layer)
      layer?.destroy?.()
    },
    reorderLayers(layers) {
      if (layers.length === 0) return
      // Basemap base/annotation may occupy the first slots; keep them below.
      const offset = Math.max(0, map.layers.length - layers.length)
      layers.forEach((layer, index) => {
        if (map.layers.includes(layer)) map.reorder(layer, offset + index)
      })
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
    resize() {
      view.resize()
    },
    destroy() {
      observer?.disconnect()
      try {
        view.destroy()
        map.destroy()
      } catch {
        // already destroyed
      }
    },
  }
}
