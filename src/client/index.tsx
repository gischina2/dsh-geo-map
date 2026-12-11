import { createElement } from 'react'
import { MapPanel } from './panel/MapPanel'
import { installPanelStyles } from './panel/styles'
import { createHostBridge } from './hostBridge'

/* eslint-disable @typescript-eslint/no-explicit-any */

export const GEO_ID = 'dsh-geo-map'
const GEO_NS = 'dshGeoMap'

/** Built-in DSH faces required by the right-sidebar panel. */
export const inject = ['slots', 'locale', 'sidebarRightTabs']

function GeoIcon(props: { size?: number }) {
  const size = props.size ?? 16
  return createElement(
    'svg',
    { viewBox: '0 0 64 64', width: size, height: size, 'aria-hidden': true, style: { display: 'block' } },
    createElement('path', {
      d: 'M6 14 L24 8 L40 14 L58 8 V50 L40 56 L24 50 L6 56 Z M24 8 V50 M40 14 V56',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 4,
      strokeLinejoin: 'round',
    }),
  )
}

function GeoTitle() {
  return createElement('span', null, '地图')
}

function definition() {
  return {
    id: GEO_ID,
    kind: GEO_ID,
    keepMounted: true,
    priority: 'extension',
    title: () => '地图',
    guide: [
      {
        id: GEO_ID,
        order: 20,
        title: () => '空间数据可视化',
        description: () => '渲染 GeoJSON / Shapefile / CSV / GeoTIFF / WMS / WMTS / 3D Tiles / ArcGIS REST',
        icon: GeoIcon,
      },
    ],
  }
}

function safeEffect(ctx: any, label: string, body: () => unknown): void {
  try {
    ctx.effect(() => {
      const result = body()
      return typeof result === 'function' ? result : undefined
    }, label)
  } catch (error) {
    console.warn(`[dsh-geo-map] ${label} 注册失败`, error)
  }
}

let watcherStarted = false

/**
 * Session that owns the visible right sidebar. The host renders this attribute,
 * so it is the reliable way to avoid opening another session's tab. When
 * several sidebars are mounted, prefer the one with a non-zero layout box.
 */
function activeSidebarSession(): string | undefined {
  if (typeof document === 'undefined') return undefined
  const owners = document.querySelectorAll('[data-sidebar-right-session]')
  let fallback: string | undefined
  for (const owner of owners) {
    const id = owner.getAttribute('data-sidebar-right-session')
    if (!id) continue
    if (!fallback) fallback = id
    const rect = owner.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return id
  }
  // A single collapsed sidebar is still unambiguous.
  return owners.length === 1 ? fallback : undefined
}

/**
 * Always-on pending watcher: opens the map tab when the current session has a
 * new queued descriptor. It never consumes descriptors; the panel consumes and
 * acknowledges them, so this stays a cheap session-scoped count probe.
 */
function startPendingWatcher(openTab: () => void): () => void {
  if (watcherStarted) return () => {}
  watcherStarted = true

  const bridge = createHostBridge()
  let lastSession: string | undefined
  let lastSeq = 0
  let stopped = false

  const timer = setInterval(() => {
    if (stopped) return
    void (async () => {
      try {
        const session = activeSidebarSession()
        // 无法确定会话归属时不开页签，避免把别的会话的任务弹到当前会话。
        if (!session) return
        if (session !== lastSession) {
          lastSession = session
          lastSeq = 0
        }
        const head = await bridge.pendingHead(session)
        if (!head.ok || head.count === 0) return
        if (head.latestSeq === lastSeq) return
        lastSeq = head.latestSeq
        openTab()
      } catch {
        // Host may still be starting; retry on the next tick.
      }
    })()
  }, 2000)

  return () => {
    stopped = true
    watcherStarted = false
    clearInterval(timer)
  }
}

export function apply(ctx: any): void {
  if (!ctx?.sidebarRightTabs || !ctx?.slots) {
    console.warn('[dsh-geo-map] 宿主未提供 sidebarRightTabs/slots，地图页签不会挂载')
    return
  }

  safeEffect(ctx, 'dsh-geo-map styles', () => installPanelStyles())
  safeEffect(ctx, 'dsh-geo-map tab type', () => ctx.sidebarRightTabs.register(definition()))

  safeEffect(ctx, 'dsh-geo-map tab body', () =>
    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register({ name: 'sidebar.right.pane.tab', key: GEO_ID, locale: GEO_NS }, MapPanel),
    ),
  )

  safeEffect(ctx, 'dsh-geo-map tab title', () =>
    ctx.slots.inject('sidebar.right.pane.tab.title', () =>
      ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: GEO_ID }, GeoTitle),
    ),
  )

  // sidebarRight is optional: older hosts may not expose it. Without it the tab
  // still works; only the automatic "open on new descriptor" is lost.
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['sidebarRight'], (scope: any) => {
        safeEffect(scope, 'dsh-geo-map pending watcher', () =>
          startPendingWatcher(() => scope.sidebarRight?.openTab?.(GEO_ID)),
        )
      })
    } catch (error) {
      console.warn('[dsh-geo-map] sidebarRight 不可用，自动打开页签已跳过', error)
    }
  }
}
