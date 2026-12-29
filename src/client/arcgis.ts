/**
 * Lazy ArcGIS loader.
 *
 * The vendor bundle is an ESM file served from the plugin's own origin:
 *   - DSH:   /dsh-geo/vendor/arcgis.js
 *   - Demo:  /vendor/arcgis.js
 *
 * Nothing here touches js.arcgis.com or static.arcgis.com.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ArcgisModule {
  esriConfig: Record<string, any> & {
    assetsPath: string
    fontsUrl: string
    locale?: string
  }
  has?: {
    add: (name: string, value: unknown, invoke?: boolean, overwrite?: boolean) => void
    cache: Record<string, unknown>
  }
  Map: any
  MapView: any
  SceneView: any
  GeoJSONLayer: any
  CSVLayer: any
  WebTileLayer: any
  WMSLayer: any
  WMTSLayer: any
  IntegratedMesh3DTilesLayer: any
  GaussianSplatLayer: any
  MapImageLayer: any
  TileLayer: any
  VectorTileLayer: any
  FeatureLayer: any
  ImageryLayer: any
  ImageryTileLayer: any
  SceneLayer: any
  BuildingSceneLayer: any
  PointCloudLayer: any
  IntegratedMeshLayer: any
  VoxelLayer: any
  Extent: any
  TileInfo: any
  ElevationLayer: any
  BaseElevationLayer: any
  /** Custom tile layer base used by the demo bridge to render local GeoTIFFs. */
  BaseTileLayer: any
  SimpleMarkerSymbol: any
  SimpleLineSymbol: any
  SimpleFillSymbol: any
  /** Labeling (point / line / polygon share one implementation). */
  LabelClass: any
  TextSymbol: any
  LabelSymbol3D: any
  TextSymbol3DLayer: any
  /** CIM symbol parsing; used by the self-authored symbol gallery. */
  CIMSymbol: {
    fromJSON(json: unknown): any
    new (properties?: Record<string, any>): any
  }
  /** Symbol preview rendering for the gallery thumbnails. */
  symbolUtils: {
    renderPreviewHTML(symbol: any, options?: Record<string, any>): Promise<HTMLElement>
  }
  SimpleRenderer: any
  UniqueValueRenderer: any
  ClassBreaksRenderer: any
  HeatmapRenderer: any
  DotDensityRenderer: any
  PictureMarkerSymbol: any
  arcade: {
    createArcadeProfile(profile?: string): any
    createArcadeExecutor(script: string, profile?: any): Promise<any>
  }
  Zoom: any
  Home: any
  LayerList: any
  Expand: any
  NavigationToggle: any
  Compass: any
}

export interface ArcgisRuntimeOptions {
  /** e.g. `/dsh-geo/assets` or `/assets` */
  assetsBase: string
  /** e.g. `/dsh-geo/fonts` or `/fonts` */
  fontsBase: string
  /** e.g. `/dsh-geo/vendor` or `/vendor` */
  vendorBase: string
  locale?: string
}

const cache = new Map<string, Promise<ArcgisModule>>()

/** 构建期注入的 ArcGIS bundle 哈希，用于让插件升级后绕过旧缓存。 */
declare const __DSH_GEO_ARCGIS_VERSION__: string

function arcgisVersion(): string {
  try {
    return typeof __DSH_GEO_ARCGIS_VERSION__ === 'string' ? __DSH_GEO_ARCGIS_VERSION__ : 'dev'
  } catch {
    return 'dev'
  }
}

export function loadArcgis(vendorBase: string): Promise<ArcgisModule> {
  const normalized = vendorBase.replace(/\/+$/, '')
  const existing = cache.get(normalized)
  if (existing) return existing

  const url = `${normalized}/arcgis.js?v=${encodeURIComponent(arcgisVersion())}`
  const promise = import(/* @vite-ignore */ url).then(mod => mod as unknown as ArcgisModule)
  cache.set(normalized, promise)
  return promise
}

let cssObserver: MutationObserver | null = null

function currentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

/** Install the locally copied ArcGIS theme; never import it from node_modules. */
export function ensureArcgisCss(assetsBase: string): void {
  if (typeof document === 'undefined') return
  const id = 'dsh-geo-arcgis-theme'
  const base = assetsBase.replace(/\/+$/, '')
  const applyHref = (link: HTMLLinkElement) => {
    // Follow dsh's theme (light / dark / system resolved by dsh itself).
    link.href = `${base}/esri/themes/${currentTheme()}/main.css`
  }
  let link = document.getElementById(id) as HTMLLinkElement | null
  if (!link) {
    link = document.createElement('link')
    link.id = id
    link.rel = 'stylesheet'
    link.setAttribute('data-plugin', 'dsh-geo-map')
    document.head.appendChild(link)
  }
  applyHref(link)
  if (!cssObserver) {
    const el = link
    cssObserver = new MutationObserver(() => applyHref(el))
    cssObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
  }
}

export function removeArcgisCss(): void {
  if (typeof document === 'undefined') return
  cssObserver?.disconnect()
  cssObserver = null
  document.getElementById('dsh-geo-arcgis-theme')?.remove()
}

/**
 * Offline-first runtime configuration.
 *
 * Deliberately does NOT set portalUrl/geometryServiceUrl to empty strings:
 * empty strings have been observed to produce malformed internal URLs. Instead
 * we simply never depend on the portal and always render a null basemap unless
 * Tianditu is enabled.
 */
export function configureArcgis(mod: ArcgisModule, options: ArcgisRuntimeOptions): void {
  mod.esriConfig.assetsPath = options.assetsBase.replace(/\/+$/, '')
  mod.esriConfig.fontsUrl = options.fontsBase.replace(/\/+$/, '')
  if (options.locale) mod.esriConfig.locale = options.locale
  // 2D 标注默认按 fontstack 请求 PBF 字形页（离线仅内置 Arial Unicode MS）。
  // 开启复杂塑形路径后，GlyphWorker 改为从本地 `${fontsUrl}/woff2/<fontstack>.woff2`
  // 加载字体并以 HarfBuzz 塑形 + 轮廓生成 SDF 字形，所选字体/粗体/斜体无需 PBF 即可离线渲染。
  // 必须在 MapView / 标注 worker 创建前设置（workerFactory 会把该 flag 传入 worker）。
  mod.has?.add?.('esri-2d-force-complex-shaping', true, false, true)
}
