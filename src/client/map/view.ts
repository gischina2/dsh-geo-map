import type { ArcgisModule } from '../arcgis'
import type { BBox, GeoLayerDescriptor, ViewType } from '@shared/types'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface BasemapItem {
  id: string
  label: string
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
  const has3d = descriptors.some(
    d => d.sourceType === 'sceneserver' || d.sourceType === 'tiles3d' || d.viewType === '3d',
  )
  if (has3d) return '3d'
  if (requested === '3d') return '3d'
  return '2d'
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
          // With `basemap: null` there is no basemap-provided spatialReference.
          // Passing center/zoom alone leaves the view waiting for a spatial
          // reference forever (view.when() never resolves, scale stays 0).
          // An initial extent carries an explicit spatialReference and lets the
          // view initialize correctly; the initial region covers China.
          extent: {
            xmin: 72,
            ymin: 15,
            xmax: 137,
            ymax: 54,
            spatialReference: { wkid: 4326 },
          },
          constraints: { rotationEnabled: false },
          ui: { components: [] },
        })

  // 注意：不要在无底图（首次未配置 Key）时 await view.when()。
  // Map 没有空间参考时视图初始化会一直挂起，导致会话永远不就绪，
  // 之后保存 Key 也无法把底图加进来。控件可以在视图就绪前添加。
  const widgets = [new arcgis.Zoom({ view }), new arcgis.Home({ view })]
  for (const widget of widgets) view.ui.add(widget, 'top-left')

  const layerList = new arcgis.Expand({
    view,
    content: options.layerPanelElement ?? new arcgis.LayerList({ view }),
    expanded: false,
    group: 'top-right',
    expandIcon: 'mapContents',
    expandTooltip: '图层管理',
  })

  const basemapPanel = document.createElement('div')
  basemapPanel.className = 'dsh-geo-basemap-expand'
  const renderBasemapMenu = (items: BasemapItem[], activeId: string) => {
    basemapPanel.textContent = ''
    for (const item of items) {
      const btn = document.createElement('button')
      btn.className = `dsh-geo-menu-item${item.id === activeId ? ' is-active' : ''}`
      btn.textContent = item.label
      btn.addEventListener('click', () => {
        basemapPanel.querySelectorAll('.dsh-geo-menu-item').forEach(el => el.classList.remove('is-active'))
        btn.classList.add('is-active')
        options.onBasemapSelect?.(item.id)
      })
      basemapPanel.append(btn)
    }
  }
  const initialItems = options.basemapItems?.length
    ? options.basemapItems
    : [
        { id: 'vec', label: '矢量底图' },
        { id: 'img', label: '影像底图' },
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
