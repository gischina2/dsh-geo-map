/**
 * QA full-stack E2E browser entry: mounts the real MapPanel with the production
 * HTTP bridge (createHostBridge() -> /dsh-geo/api) inside a DSH-like session wrapper.
 */
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MapPanel } from '@client/panel/MapPanel'
import { installPanelStyles } from '@client/panel/styles'

installPanelStyles('/dsh-geo/fonts')

const mount = document.getElementById('qa-root')
if (!mount) throw new Error('#qa-root not found')

createRoot(mount).render(
  createElement(
    'div',
    {
      'data-sidebar-right-session': 'qa-session',
      style: { width: '100%', height: '100%', display: 'flex', flexDirection: 'column' },
    },
    createElement(MapPanel, {
      vendorBase: '/dsh-geo/vendor',
      assetsBase: '/dsh-geo/assets',
      fontsBase: '/dsh-geo/fonts',
      tiandituBase: '/dsh-geo/tianditu',
    }),
  ),
)
