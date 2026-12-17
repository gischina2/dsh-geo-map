import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MapPanel } from '@client/panel/MapPanel'
import { createDemoBridge } from '@client/demo/bridge'
import { installPanelStyles } from '@client/panel/styles'

installPanelStyles('/fonts')

const container = document.getElementById('app')
if (!container) throw new Error('#app not found')

createRoot(container).render(
  createElement(MapPanel, {
    bridge: createDemoBridge(),
    vendorBase: '/vendor',
    assetsBase: '/assets',
    fontsBase: '/fonts',
    tiandituBase: '',
  }),
)
