/**
 * QA 独立回归 E2E：单一符号 CIM 符号库选择与样式选项协同（真实 MapPanel + lib/host + Chromium WebGL）。
 * 运行：node test/cim-symbol-e2e.qa.mjs
 */
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { startQaServer, repoRoot } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')
const { PNG } = require('pngjs')

const here = path.dirname(fileURLToPath(import.meta.url))
const artDir = path.join(here, '.qa-artifacts', 'cim-e2e')
await fs.mkdir(artDir, { recursive: true })

const results = []
const pageErrors = []
const consoleErrors = []
let page = null
let server = null
let shotSeq = 0

async function runCheck(name, fn) {
  const t0 = Date.now()
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail, ms: Date.now() - t0 })
    console.log(`[PASS] ${name} :: ${JSON.stringify(detail).slice(0, 700)}`)
  } catch (err) {
    const msg = String(err?.stack ?? err?.message ?? err)
    let shot = null
    try {
      shotSeq += 1
      shot = `fail-${shotSeq}.png`
      await page.screenshot({ path: path.join(artDir, shot) })
    } catch {}
    results.push({ name, ok: false, error: msg.slice(0, 2500), shot, ms: Date.now() - t0 })
    console.log(`[FAIL] ${name} :: ${msg.slice(0, 600)}`)
  }
}

function escapeReg(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
function rowByTitle(title) {
  return page.locator('.dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: new RegExp(`^${escapeReg(title)}$`) }) }).first()
}

async function closeAllDialogs() {
  for (let i = 0; i < 8; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if ((await mask.count()) === 0) break
    const closeBtn = mask.last().locator('.dsh-geo-dialog-close:visible, .dsh-geo-basemap-dialog-close:visible').first()
    if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {})
    else await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(300)
  }
  const errClose = page.locator('.dsh-geo-error-close:visible')
  while ((await errClose.count()) > 0) {
    await errClose.first().click({ timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(150)
  }
}

async function ensureLayersPanel(open = true) {
  const panel = page.locator('.dsh-geo-side-layers')
  if ((await panel.count()) === 0) return
  const hidden = (await panel.getAttribute('hidden')) !== null
  if (hidden === open) {
    await page.locator('.dsh-geo-tool-layers').click()
    await page.waitForTimeout(400)
  }
}

async function getDescriptors() {
  return page.evaluate(async () => {
    const r = await fetch('/dsh-geo/api/layers?session=qa-session', { credentials: 'same-origin' })
    const j = await r.json()
    return j.layers || []
  })
}

async function viewEval(fn, arg) {
  return page.evaluate(
    ({ fnStr, a }) => {
      const runner = new Function('arg', `return (${fnStr})(arg)`)
      const el = document.querySelector('.esri-view') || document.querySelector('.dsh-geo-map')
      if (!el) return { error: 'no .esri-view' }
      const k = Object.keys(el).find(x => x.startsWith('__reactFiber'))
      let f = el[k]
      while (f && !(f.type && f.type.name === 'MapPanel')) f = f.return
      if (!f) return { error: 'MapPanel fiber not found' }
      let h = f.memoizedState
      let sess = null
      while (h) {
        if (h.memoizedState && h.memoizedState.current && h.memoizedState.current.view) {
          sess = h.memoizedState.current
          break
        }
        h = h.next
      }
      return runner({ view: sess?.view ?? null, session: sess, arg: a })
    },
    { fnStr: fn.toString(), a: arg },
  )
}

function summarizeRendererInBrowser(r) {
  if (!r) return null
  const col = c => {
    try {
      return c && typeof c.toArray === 'function' ? c.toArray() : c ? Array.from(c) : null
    } catch {
      return null
    }
  }
  const bareOf = s => {
    if (!s) return null
    if (s.data) {
      if (s.data.symbolLayers) return s.data
      if (s.data.symbol?.symbolLayers) return s.data.symbol
    }
    try {
      const j = s.toJSON?.()
      return j?.symbol?.symbolLayers ? j.symbol : j
    } catch {
      return null
    }
  }
  const cimSummary = bare => {
    if (!bare) return null
    const fills = []
    const strokes = []
    const markers = []
    const visit = node => {
      if (!node || typeof node !== 'object') return
      if (node.type === 'CIMSolidFill' && Array.isArray(node.color)) fills.push({ color: node.color })
      if (node.type === 'CIMSolidStroke' && Array.isArray(node.color)) strokes.push({ color: node.color, width: node.width })
      if (node.type === 'CIMVectorMarker') {
        markers.push({
          size: node.size,
          rotation: node.rotation ?? 0,
          anchorPoint: node.anchorPoint ?? null,
          placement: node.markerPlacement ? { type: node.markerPlacement.type, gridType: node.markerPlacement.gridType, randomness: node.markerPlacement.randomness } : null,
        })
      }
      for (const v of Object.values(node)) {
        if (v && typeof v === 'object') visit(v)
      }
    }
    visit(bare)
    return { type: bare.type, fills, strokes, markers }
  }
  const symInfo = s => {
    if (!s) return null
    const bare = s.type === 'cim' ? bareOf(s) : null
    return {
      type: s.type,
      jsonType: (() => { try { return s.toJSON?.()?.type ?? null } catch { return null } })(),
      color: col(s.color),
      colorAlpha255: typeof s.color?.a === 'number' ? Math.round(s.color.a * 255) : null,
      outlineColor: s.outline ? col(s.outline.color) : null,
      outlineAlpha255: s.outline?.color && typeof s.outline.color.a === 'number' ? Math.round(s.outline.color.a * 255) : null,
      size: typeof s.size === 'number' ? s.size : null,
      width: typeof s.width === 'number' ? s.width : null,
      style: s.style ?? null,
      cimType: bare?.type ?? null,
      cim: bare ? cimSummary(bare) : null,
      symbolLayersCount: s.symbolLayers?.length ?? null,
    }
  }
  return {
    type: r.type,
    field: r.field ?? null,
    rendererOpacityProp: 'opacity' in r ? r.opacity : undefined,
    rendererOwnKeys: Object.keys(r).filter(k => /opacity|color/i.test(k)),
    hasAuthoringInfo: Boolean(r.authoringInfo),
    symbol: r.symbol ? symInfo(r.symbol) : null,
    uniq: (r.uniqueValueInfos || []).map(i => ({ value: i.value, symbol: symInfo(i.symbol) })),
    breaks: (r.classBreakInfos || []).map(i => ({ min: i.minValue, max: i.maxValue, symbol: symInfo(i.symbol) })),
  }
}

async function getMapLayerInfo(title) {
  return viewEval(
    ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg.title)
      if (!l) return { error: `map layer not found: ${arg.title}` }
      const summarize = new Function(`return (${arg.helperSrc})`)()
      return {
        layerType: l.type,
        loaded: l.loaded,
        layerOpacity: l.opacity,
        visible: l.visible,
        renderer: summarize(l.renderer),
      }
    },
    { title, helperSrc: summarizeRendererInBrowser.toString() },
  )
}

async function waitMapRenderer(title, pred, timeoutMs = 20000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < timeoutMs) {
    last = await getMapLayerInfo(title)
    try {
      if (pred(last.renderer, last)) return last
    } catch {}
    await page.waitForTimeout(350)
  }
  throw new Error(`等待地图渲染器超时 ${title}: ${JSON.stringify(last).slice(0, 1200)}`)
}

async function waitDescriptorRenderer(id, pred, timeoutMs = 15000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < timeoutMs) {
    const list = await getDescriptors()
    last = list.find(d => d.id === id) ?? null
    try {
      if (last && pred(last.renderer, last)) return last
    } catch {}
    await page.waitForTimeout(350)
  }
  throw new Error(`等待 descriptor.renderer 超时 ${id}: ${JSON.stringify(last?.renderer).slice(0, 1200)}`)
}

async function openStyleFor(title) {
  await closeAllDialogs()
  await ensureLayersPanel(true)
  const row = rowByTitle(title)
  await row.scrollIntoViewIfNeeded()
  const styleBtn = row.getByRole('button', { name: '图层样式' })
  if (!((await styleBtn.getAttribute('class')) || '').includes('is-active')) {
    await styleBtn.click()
  }
  await page.waitForSelector('.dsh-geo-side-style:not([hidden])', { timeout: 15000 })
  await page.locator('.dsh-geo-style-panel').waitFor({ state: 'visible', timeout: 15000 })
  await page.waitForFunction(
    t => document.querySelector('.dsh-geo-style-sub')?.textContent?.includes(t),
    title.slice(0, 8),
    { timeout: 10000 },
  ).catch(() => {})
  await page.waitForTimeout(1000)
}

async function closeStylePanel() {
  const sp = page.locator('.dsh-geo-side-style')
  if ((await sp.count()) && (await sp.getAttribute('hidden')) === null) {
    await sp.locator('.dsh-geo-side-close').first().click().catch(() => {})
    await page.waitForTimeout(400)
  }
}

async function addViaJson(descriptor) {
  await closeAllDialogs()
  const before = (await getDescriptors()).map(d => d.id)
  await page.locator('.dsh-geo-tool-add-json').click()
  const dlg = page.locator('.dsh-geo-dialog').last()
  await dlg.locator('textarea').waitFor({ state: 'visible', timeout: 10000 })
  await dlg.locator('textarea').fill(JSON.stringify(descriptor))
  await dlg.locator('button.dsh-geo-btn-primary').last().click()
  const t0 = Date.now()
  while (Date.now() - t0 < 60000) {
    const all = await getDescriptors()
    const fresh = all.filter(d => !before.includes(d.id))
    if (fresh.length >= 1) {
      const id = fresh[0].id
      // 等地图图层加载完成
      const t1 = Date.now()
      while (Date.now() - t1 < 60000) {
        const st = await getMapLayerInfo(fresh[0].title)
        if (st.loaded) return fresh[0]
        await page.waitForTimeout(500)
      }
      throw new Error(`图层未加载完成 id=${id}`)
    }
    const errs = await page.locator('.dsh-geo-dialog-error:visible').allTextContents()
    if (errs.length) throw new Error(`JSON 添加报错: ${errs.join(';')}`)
    await page.waitForTimeout(500)
  }
  throw new Error('添加图层超时')
}

async function ensureLocationTemplate() {
  const panel = page.locator('.dsh-geo-style-panel')
  const sel = panel.locator('select.dsh-geo-ls-field-select')
  const cur = await sel.inputValue()
  if (cur !== '') {
    await sel.selectOption('')
  }
  // 新契约：未选字段时样式卡片与样式选项隐藏；位置模板本身仍为单一符号，先选任一字段以展开卡片
  const firstField = await sel.locator('option').evaluateAll(els => els.map(o => o.value).find(v => v) || null)
  if (firstField) {
    await sel.selectOption(firstField)
    await page.waitForTimeout(1200)
  }
  // 若当前缓存已是 location 但 renderer 不是 simple（如热力图），点击位置卡片
  await page.waitForTimeout(1200)
  const locCard = panel.locator('button[data-smart-template="location"]')
  if ((await locCard.getAttribute('aria-pressed')) !== 'true') {
    await locCard.click()
    await page.waitForTimeout(1200)
  }
  await locCard.scrollIntoViewIfNeeded()
}

async function openGalleryFromStyle() {
  const panel = page.locator('.dsh-geo-style-panel')
  const cimCard = panel.locator('.dsh-geo-cim-current-card')
  if ((await cimCard.count()) > 0 && (await cimCard.isVisible())) {
    await cimCard.scrollIntoViewIfNeeded()
    await cimCard.click()
  } else {
    const btn = panel.locator('.dsh-geo-symbol-btn').first()
    await btn.scrollIntoViewIfNeeded()
    await btn.click()
  }
  await page.locator('.dsh-geo-symbol-gallery').waitFor({ state: 'visible', timeout: 10000 })
  await page.waitForTimeout(500)
}

async function pickInGallery(groupId, entryTitle) {
  const g = page.locator('.dsh-geo-symbol-gallery')
  await g.locator('select.dsh-geo-sg-select').selectOption(groupId)
  await page.waitForTimeout(600)
  const tile = g.locator(`.dsh-geo-sg-tile[title="${entryTitle}"]`).first()
  await tile.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await tile.click()
  await page.locator('.dsh-geo-symbol-gallery').waitFor({ state: 'detached', timeout: 10000 })
}

async function setInputNative(locator, value) {
  await locator.scrollIntoViewIfNeeded()
  await locator.evaluate((el, v) => {
    const proto = el.type === 'range' || el.type === 'color' ? HTMLInputElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(el, String(v))
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

async function setOptRange(title, value) {
  const opts = page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts')
  const input = opts.locator(`input[type="range"][title="${title}"]`).first()
  await input.waitFor({ state: 'visible', timeout: 5000 })
  await setInputNative(input, value)
}

async function setOptColor(title, hex) {
  const opts = page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts')
  const input = opts.locator(`input[type="color"][title="${title}"]`).first()
  await input.waitFor({ state: 'visible', timeout: 5000 })
  await setInputNative(input, hex)
}

async function screenshotAndCrop(label, centerScreen, halfSize = 70) {
  shotSeq += 1
  const fullFile = path.join(artDir, `${String(shotSeq).padStart(2, '0')}-${label}.png`)
  const buf = await page.screenshot({ path: fullFile })
  if (!centerScreen) return { fullFile: path.relative(repoRoot, fullFile) }
  const png = PNG.sync.read(buf)
  const size = halfSize * 2
  const crop = new PNG({ width: size, height: size })
  const x0 = Math.round(centerScreen.x - halfSize)
  const y0 = Math.round(centerScreen.y - halfSize)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sx = Math.min(png.width - 1, Math.max(0, x0 + x))
      const sy = Math.min(png.height - 1, Math.max(0, y0 + y))
      const si = (sy * png.width + sx) * 4
      const di = (y * size + x) * 4
      crop.data[di] = png.data[si]
      crop.data[di + 1] = png.data[si + 1]
      crop.data[di + 2] = png.data[si + 2]
      crop.data[di + 3] = 255
    }
  }
  // 3 倍最近邻放大便于肉眼核查细节
  const scale = 3
  const big = new PNG({ width: size * scale, height: size * scale })
  for (let y = 0; y < size * scale; y++) {
    for (let x = 0; x < size * scale; x++) {
      const si = (Math.floor(y / scale) * size + Math.floor(x / scale)) * 4
      const di = (y * size * scale + x) * 4
      crop.data[si] && 0
      big.data[di] = crop.data[si]
      big.data[di + 1] = crop.data[si + 1]
      big.data[di + 2] = crop.data[si + 2]
      big.data[di + 3] = 255
    }
  }
  const cropFile = path.join(artDir, `${String(shotSeq).padStart(2, '0')}-${label}-crop3x.png`)
  await fs.writeFile(cropFile, PNG.sync.write(big))
  // 统计颜色分布
  let orange = 0
  let white = 0
  let teal = 0
  let blue = 0
  let nearBlack = 0
  const buckets = new Set()
  for (let i = 0; i < crop.data.length; i += 4) {
    const r = crop.data[i], g = crop.data[i + 1], b = crop.data[i + 2]
    if (r > 195 && g > 40 && g < 130 && b < 60) orange++
    if (r > 235 && g > 235 && b > 235) white++
    if (r < 60 && g > 100 && b > 100) teal++
    if (r < 70 && g > 90 && b > 180) blue++
    if (r < 50 && g < 50 && b < 50) nearBlack++
    buckets.add(`${r >> 4},${g >> 4},${b >> 4}`)
  }
  // 背景色（左上角 2x2 均值）
  const bg = [crop.data[0], crop.data[1], crop.data[2]]
  return {
    full: path.relative(repoRoot, fullFile),
    crop: path.relative(repoRoot, cropFile),
    stats: { orange, white, teal, blue, nearBlack, buckets: buckets.size, bg },
  }
}

async function screenCenterOf(lon, lat) {
  const r = await viewEval(({ view, arg }) => {
    const [lon, lat] = arg
    const pt = view.toScreen({ x: lon, y: lat, spatialReference: { wkid: 4326 } })
    const canvas = document.querySelector('.esri-view canvas')
    const rect = canvas?.getBoundingClientRect()
    return { x: (rect?.left ?? 0) + pt.x, y: (rect?.top ?? 0) + pt.y, rawX: pt.x, rawY: pt.y }
  }, [lon, lat])
  return r
}

async function goToCenter(lon, lat, zoom = 15) {
  await viewEval(({ view, arg }) => {
    view.goTo({ center: [arg.lon, arg.lat], zoom: arg.zoom }, { duration: 0 })
  }, { lon, lat, zoom })
  await page.waitForTimeout(2500)
}

try {
  server = await startQaServer(Number(process.env.QA_PORT || 0))
  console.log(`[qa-cim-e2e] server=${server.base}`)
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  })
  try {
    const context = await browser.newContext({ viewport: { width: 1680, height: 1050 } })
    page = await context.newPage()
    page.on('pageerror', err => {
      pageErrors.push(String(err?.stack ?? err).slice(0, 800))
    })
    page.on('console', msg => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      if (/tianditu|Failed to load resource|net::ERR_|Tile|tile/i.test(text)) return
      consoleErrors.push(text.slice(0, 400))
    })

    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(4500)
    await closeAllDialogs()
    // 记录初始弹窗与关闭情况
    await runCheck('P0 页面初始化与弹窗清理', async () => {
      const viewInfo = await viewEval(({ view }) => ({ hasView: !!view, wkid: view?.spatialReference?.wkid }))
      assert.equal(viewInfo.hasView, true)
      await closeAllDialogs()
      return { viewInfo, remainingMasks: await page.locator('.dsh-geo-mask:visible').count() }
    })

    // 构造四个空间分离的本地 GeoJSON 图层（互不遮挡，便于像素核查）
    const pointFc = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: 'P0', kind: '商业', pop: 10 }, geometry: { type: 'Point', coordinates: [116.2, 39.8] } },
        { type: 'Feature', properties: { name: 'P1', kind: '住宅', pop: 20 }, geometry: { type: 'Point', coordinates: [116.21, 39.802] } },
        { type: 'Feature', properties: { name: 'P2', kind: '工业', pop: 30 }, geometry: { type: 'Point', coordinates: [116.2, 39.81] } },
        { type: 'Feature', properties: { name: 'P3', kind: '绿地', pop: 40 }, geometry: { type: 'Point', coordinates: [116.21, 39.812] } },
      ],
    }
    const hmFc = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: 'H0' }, geometry: { type: 'Point', coordinates: [116.52, 39.84] } },
        { type: 'Feature', properties: { name: 'H1' }, geometry: { type: 'Point', coordinates: [116.53, 39.85] } },
      ],
    }
    const lineFc = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { road: '高速' }, geometry: { type: 'LineString', coordinates: [[116.295, 39.795], [116.305, 39.805]] } },
        { type: 'Feature', properties: { road: '国道' }, geometry: { type: 'LineString', coordinates: [[116.295, 39.805], [116.305, 39.795]] } },
        { type: 'Feature', properties: { road: '省道' }, geometry: { type: 'LineString', coordinates: [[116.295, 39.8], [116.305, 39.8]] } },
      ],
    }
    const polyFc = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { cat: '林地' }, geometry: { type: 'Polygon', coordinates: [[[116.39, 39.795], [116.41, 39.795], [116.41, 39.805], [116.39, 39.805], [116.39, 39.795]]] } },
      ],
    }
    const mkDataUri = fc => 'data:application/geo+json;base64,' + Buffer.from(JSON.stringify(fc)).toString('base64')

    let ptId = '', lnId = '', plId = '', hmId = ''
    await runCheck('P0b 添加点/线/面/热力图四个测试图层并加载', async () => {
      const p = await addViaJson({ id: 'qa-cim-pt', title: 'QA-CIM点', sourceType: 'geojson', ref: { kind: 'dataUri', dataUri: mkDataUri(pointFc) } })
      ptId = p.id
      const l = await addViaJson({ id: 'qa-cim-ln', title: 'QA-CIM线', sourceType: 'geojson', ref: { kind: 'dataUri', dataUri: mkDataUri(lineFc) } })
      lnId = l.id
      const pl = await addViaJson({ id: 'qa-cim-pl', title: 'QA-CIM面', sourceType: 'geojson', ref: { kind: 'dataUri', dataUri: mkDataUri(polyFc) } })
      plId = pl.id
      const hm = await addViaJson({ id: 'qa-cim-hm', title: 'QA-热力提示', sourceType: 'geojson', ref: { kind: 'dataUri', dataUri: mkDataUri(hmFc) }, renderer: { type: 'heatmap' } })
      hmId = hm.id
      await viewEval(({ view }) => view.goTo({ center: [116.4, 39.85], zoom: 11 }, { duration: 0 }))
      await page.waitForTimeout(2000)
      const hmMap = await getMapLayerInfo('QA-热力提示')
      assert.equal(hmMap.renderer?.type, 'heatmap', '热力图层地图渲染器应为 heatmap')
      return { added: [ptId, lnId, plId, hmId], heatmapRendererType: hmMap.renderer?.type, heatmapLayerType: hmMap.layerType }
    })

    // 1. 点：智能制图先映射字段(unique)，再选不映射字段(location) 得到默认圆点，再从符号库选「餐饮」
    await runCheck('P1 点图层 location 选「餐饮」后地图渲染原生多色 CIM、卡片与参数同步', async () => {
      await closeStylePanel()
      await openStyleFor('QA-CIM点')
      const sel = page.locator('.dsh-geo-style-panel select.dsh-geo-ls-field-select')
      await sel.selectOption('kind')
      await waitMapRenderer('QA-CIM点', r => r?.type === 'unique-value')
      await waitDescriptorRenderer(ptId, r => r?.type === 'unique-value')
      await page.waitForTimeout(2000)
      await sel.selectOption('')
      await waitDescriptorRenderer(ptId, r => r?.type === 'simple')
      const before = await waitMapRenderer('QA-CIM点', r => r?.type === 'simple' && r.symbol?.type === 'simple-marker', 30000)
      const btnBefore = await page.locator('.dsh-geo-style-panel .dsh-geo-symbol-btn').count()
      assert.ok(btnBefore > 0, '选符号前应显示符号选择按钮')

      await openGalleryFromStyle()
      await pickInGallery('point-poi', '餐饮')

      const desc = await waitDescriptorRenderer(ptId, r => r?.type === 'simple' && r.symbol?.cimRef?.id === 'poi-restaurant')
      const mapInfo = await waitMapRenderer('QA-CIM点', r => r?.type === 'simple' && r.symbol?.type === 'cim' && r.symbol?.cim?.type === 'CIMPointSymbol')
      const cardName = (await page.locator('.dsh-geo-style-panel .dsh-geo-cim-current-name').textContent())?.trim()
      const cardThumbHtml = await page.locator('.dsh-geo-style-panel .dsh-geo-cim-current-thumb').innerHTML()
      assert.equal(desc.renderer.symbol.cimColors, undefined, '新选 CIM 不应残留旧 cimColors')
      assert.equal(desc.renderer.symbol.outlineColor, undefined, '新选 CIM 不应带旧轮廓色')
      assert.equal(cardName, '餐饮')
      assert.ok(cardThumbHtml.length > 20, '缩略图不应为空')

      const cim = mapInfo.renderer.symbol.cim
      assert.equal(cim.markers[0]?.size, 18, `CIM 原生大小应为 18，实际 ${JSON.stringify(cim.markers)}`)
      const fillColors = cim.fills.map(f => f.color)
      const strokeColors = cim.strokes.map(s => s.color)
      assert.ok(fillColors.some(c => c[0] === 230 && c[1] === 81 && c[2] === 0), `橙色圆底未保留: ${JSON.stringify(fillColors)}`)
      assert.ok(strokeColors.some(c => c[0] === 255 && c[1] === 255 && c[2] === 255), `白色餐具未保留: ${JSON.stringify(strokeColors)}`)

      // 回显颜色与大小
      const hexLabel = (await page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts .dsh-geo-cim-hex').first().textContent())?.trim()
      const sizeRangeVal = await page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts input[type="range"][title="点符号大小（像素）"]').inputValue()

      await goToCenter(116.2, 39.8, 16)
      const centerScreen = await screenCenterOf(116.2, 39.8)
      const shot = await screenshotAndCrop('point-food-native', centerScreen, 60)
      return { hexLabel, sizeRangeVal, cimFills: fillColors, cimStrokes: strokeColors, cardName, thumbLen: cardThumbHtml.length, shot }
    })

    await runCheck('P2 点 CIM 样式选项协同：先设旋转/锚点，再调透明度/颜色/大小均不重置符号且保留旋转锚点', async () => {
      // 先在 CIM 细调中设置旋转 45 与锚点（右上角），每次间隔充足确保前序队列收尾
      const rotInput = page.locator('.dsh-geo-style-panel input[type="range"][title="矢量标记旋转角度"]')
      await rotInput.waitFor({ state: 'visible', timeout: 8000 })
      await setInputNative(rotInput, 45)
      await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.markers?.[0]?.rotation === 45)
      await page.waitForTimeout(1500)
      const anchorBtns = page.locator('.dsh-geo-style-panel .dsh-geo-cim-anchor')
      await anchorBtns.nth(2).click()
      await waitDescriptorRenderer(ptId, r => typeof r?.symbol?.cimColors?.anchorPoint === 'string')
      await page.waitForTimeout(2000)
      const setRot = await waitMapRenderer(
        'QA-CIM点',
        r => r?.symbol?.cim?.markers?.[0]?.rotation === 45 && r.symbol.cim.markers[0].anchorPoint?.x === 0.5 && r.symbol.cim.markers[0].anchorPoint?.y === 0.5,
      )
      const expectedAnchor = setRot.renderer.symbol.cim.markers[0].anchorPoint
      await page.waitForTimeout(1200)

      // 调透明度前先拍一张同机位基线图，用于像素级对比透明度是否真正作用于渲染
      await goToCenter(116.2, 39.8, 16)
      const csBeforeOp = await screenCenterOf(116.2, 39.8)
      const shotBeforeOpacity = await screenshotAndCrop('point-food-before-opacity', csBeforeOp, 60)

      // 1) 调透明度 -> 40% 透明 (opacity=0.6)
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 40)
      await waitDescriptorRenderer(ptId, r => r?.opacity === 0.6)
      await page.waitForTimeout(2500)
      const afterOpMap = await getMapLayerInfo('QA-CIM点')
      const cimAfterOp = afterOpMap.renderer.symbol.cim
      assert.equal(afterOpMap.layerOpacity, 1, 'CIM 透明度不应改动图层整体 layer.opacity')
      assert.ok(!afterOpMap.renderer.rendererOwnKeys.includes('opacity'), 'SimpleRenderer 不应再携带无效 opacity 参数')
      assert.equal(cimAfterOp.markers[0].size, 18, '调透明度不应改变大小')
      assert.ok(cimAfterOp.fills.some(f => f.color[0] === 230 && f.color[1] === 81 && Math.abs(f.color[3] - 153) <= 2), `CIM 橙底 alpha 应约为 153: ${JSON.stringify(cimAfterOp.fills)}`)
      assert.ok(cimAfterOp.strokes.some(s => s.color[0] === 255 && s.color[1] === 255 && s.color[2] === 255 && Math.abs(s.color[3] - 153) <= 2), `白餐具应保留纯白且 alpha 同步为 153: ${JSON.stringify(cimAfterOp.strokes)}`)
      assert.equal(cimAfterOp.markers[0].rotation, 45, '调透明度不应重置旋转')
      assert.deepEqual(cimAfterOp.markers[0].anchorPoint, expectedAnchor, '调透明度不应改锚点')
      const centerScreen = await screenCenterOf(116.2, 39.8)
      const shotOpacity = await screenshotAndCrop('point-food-opacity40', centerScreen, 60)
      const bPng0 = PNG.sync.read(await fs.readFile(path.join(repoRoot, shotBeforeOpacity.crop)))
      const aPng0 = PNG.sync.read(await fs.readFile(path.join(repoRoot, shotOpacity.crop)))
      let opDiffPx = 0
      for (let i = 0; i < bPng0.data.length; i += 4) {
        if (Math.abs(bPng0.data[i] - aPng0.data[i]) + Math.abs(bPng0.data[i + 1] - aPng0.data[i + 1]) + Math.abs(bPng0.data[i + 2] - aPng0.data[i + 2]) > 15) opDiffPx++
      }
      assert.ok(opDiffPx > 100, `透明度 0%→40% 地图像素应有明显变化，实际差异像素(3x)仅 ${opDiffPx}`)

      // 2) 调颜色 -> #2563eb 蓝：主色改变、白餐具保留、大小/透明度/旋转/锚点不丢
      await setOptColor('颜色', '#2563eb')
      await waitDescriptorRenderer(ptId, r => r?.symbol?.cimColors?.color === '#2563eb' && r.opacity === 0.6)
      await page.waitForTimeout(1500)
      const afterColorMap = await waitMapRenderer('QA-CIM点', r => r?.symbol?.type === 'cim')
      const cimAfterColor = afterColorMap.renderer.symbol.cim
      const whiteStillThere = cimAfterColor.strokes.some(s => s.color[0] === 255 && s.color[1] === 255 && s.color[2] === 255)
      assert.ok(whiteStillThere, `主色重着色后白餐具丢失: ${JSON.stringify(cimAfterColor.strokes)}`)
      assert.ok(!cimAfterColor.fills.some(f => f.color[0] === 230 && f.color[1] === 81), '主色未改变')
      assert.equal(cimAfterColor.markers[0].rotation, 45, '改颜色不应重置旋转')
      assert.deepEqual(cimAfterColor.markers[0].anchorPoint, expectedAnchor, '改颜色不应改锚点')
      const nameAfterColor = (await page.locator('.dsh-geo-style-panel .dsh-geo-cim-current-name').textContent())?.trim()
      assert.equal(nameAfterColor, '餐饮')

      // 3) 调大小 -> 30px
      await setOptRange('点符号大小（像素）', 30)
      await waitDescriptorRenderer(ptId, r => r?.symbol?.cimColors?.markerSize === 30 && r.symbol?.size === 30)
      await page.waitForTimeout(1500)
      const afterSizeMap = await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.markers?.[0]?.size === 30)
      const cimAfterSize = afterSizeMap.renderer.symbol.cim
      assert.ok(cimAfterSize.strokes.some(s => s.color[0] === 255 && s.color[1] === 255), '改大小后白细节丢失')
      assert.equal(cimAfterSize.markers[0].rotation, 45, '改大小不应重置旋转')
      assert.deepEqual(cimAfterSize.markers[0].anchorPoint, expectedAnchor, '改大小不应改锚点')
      assert.ok(!afterSizeMap.renderer.rendererOwnKeys.includes('opacity'), 'SimpleRenderer 不应携带 opacity 构造属性')
      assert.equal(afterSizeMap.layerOpacity, 1, '调大小后 layer.opacity 应保持 1')
      assert.ok(cimAfterSize.fills.every(f => Math.abs(f.color[3] - 153) <= 2), `调大小后 alphaScale=0.6 应保持生效(alpha≈153): ${JSON.stringify(cimAfterSize.fills)}`)
      assert.ok(cimAfterSize.strokes.every(s => Math.abs(s.color[3] - 153) <= 2), `调大小后白餐具 alpha 也应保持约 153: ${JSON.stringify(cimAfterSize.strokes)}`)
      const descFinal = (await getDescriptors()).find(d => d.id === ptId)
      const sizeRangeUi = await page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts input[type="range"][title="点符号大小（像素）"]').inputValue()
      const centerScreen2 = await screenCenterOf(116.2, 39.8)
      const shotFinal = await screenshotAndCrop('point-food-customized', centerScreen2, 80)

      // 比较调透明度前后两张同机位截图中心区域像素差异
      const beforePng = PNG.sync.read(await fs.readFile(path.join(repoRoot, shotBeforeOpacity.crop)))
      const afterPng = PNG.sync.read(await fs.readFile(path.join(repoRoot, shotOpacity.crop)))
      let changedPixels = 0
      let orangeBefore = 0, orangeAfter = 0
      for (let i = 0; i < beforePng.data.length; i += 4) {
        const r1 = beforePng.data[i], g1 = beforePng.data[i + 1], b1 = beforePng.data[i + 2]
        const r2 = afterPng.data[i], g2 = afterPng.data[i + 1], b2 = afterPng.data[i + 2]
        if (Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2) > 20) changedPixels++
        if (r1 > 195 && g1 > 40 && g1 < 130 && b1 < 60) orangeBefore++
        if (r2 > 195 && g2 > 40 && g2 < 130 && b2 < 60) orangeAfter++
      }
      assert.ok(changedPixels > 100, `透明度视觉变化像素必须 > 100，实际 ${changedPixels}`)
      return {
        rendererOpacityOnDescriptor: descFinal.renderer.opacity,
        layerOpacityOnMap: afterOpMap.layerOpacity,
        simpleRendererOpacityProp: afterOpMap.renderer.rendererOpacityProp,
        opacityPixelEffect: { changedPixelsInCrop3x: changedPixels, orangeBefore, orangeAfter, note: '3x放大图，除以9约为1x像素数' },
        sizeUiValue: sizeRangeUi,
        cimFinalFills: cimAfterSize.fills.map(f => f.color),
        cimFinalStrokes: cimAfterSize.strokes.map(s => ({ color: s.color, width: s.width })),
        markerFinal: cimAfterSize.markers[0],
        shotOpacity,
        shotFinal,
      }
    })

    await runCheck('P2b 连续两次样式修改（第二次落在前次重绘等待窗口内）不应丢失第二次修改', async () => {
      // 当前点符号为餐饮 CIM（可能已有 rotation 45 / anchor）。执行 A：大小改为 22
      const sizeInput = page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts input[type="range"][title="点符号大小（像素）"]')
      await setInputNative(sizeInput, 22)
      // 等到地图已应用 A 的大小 22（此时队列已退出 while 循环并进入 finally 的 waitForLayerDraw）
      await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.markers?.[0]?.size === 22, 10000)
      // 紧跟着执行 B：大小改为 34（模拟拖动滑块或连续调整选项）
      await setInputNative(sizeInput, 34)
      const descB = await waitDescriptorRenderer(ptId, r => r?.symbol?.size === 34, 5000)
      await page.waitForTimeout(3000)
      const mapAfterB = await getMapLayerInfo('QA-CIM点')
      assert.equal(
        mapAfterB.renderer.symbol?.cim?.markers?.[0]?.size,
        34,
        `第二次修改在面板/descriptor 已生效(size=${descB.renderer.symbol?.size})，但地图 CIM 大小停留在 ${mapAfterB.renderer.symbol?.cim?.markers?.[0]?.size}`,
      )
      return { mapSizeAfterB: mapAfterB.renderer.symbol?.cim?.markers?.[0]?.size }
    })

    await runCheck('P2c Bug B 压力：连续 4 次改大小（10→18→26→40，间隔 80ms）收敛到最终值且 loading 正常消退', async () => {
      const sizeInput = page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts input[type="range"][title="点符号大小（像素）"]')
      for (const v of [10, 18, 26, 40]) {
        await setInputNative(sizeInput, v)
        await page.waitForTimeout(80)
      }
      await waitDescriptorRenderer(ptId, r => r?.symbol?.size === 40 && r?.symbol?.cimColors?.markerSize === 40)
      const converged = await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.markers?.[0]?.size === 40, 20000)
      await page.locator('.dsh-geo-style-apply').waitFor({ state: 'detached', timeout: 20000 })
      assert.equal(await page.locator('.dsh-geo-ls-loading').count(), 0, '智能制图 loading 指示应消退')
      return { finalMapSize: converged.renderer.symbol.cim.markers[0].size, styleApplyDetached: true }
    })

    await runCheck('P2d Bug B + 透明度叠加：快速连改颜色/透明度/大小后地图与 descriptor 收敛一致且像素复核', async () => {
      await setOptColor('颜色', '#d97706')
      await page.waitForTimeout(90)
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 30) // opacity 0.7
      await page.waitForTimeout(90)
      await setOptRange('点符号大小（像素）', 26)
      await page.waitForTimeout(90)
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 10) // opacity 0.9

      const desc = await waitDescriptorRenderer(ptId, r => r?.opacity === 0.9 && r?.symbol?.cimColors?.color === '#d97706' && r?.symbol?.size === 26)
      const conv = await waitMapRenderer(
        'QA-CIM点',
        r => r?.symbol?.cim?.markers?.[0]?.size === 26 && r.symbol.cim.fills.every(f => Math.abs(f.color[3] - Math.round(255 * 0.9)) <= 3),
        20000,
      )
      await page.locator('.dsh-geo-style-apply').waitFor({ state: 'detached', timeout: 20000 })
      const cim = conv.renderer.symbol.cim
      assert.equal(cim.markers[0].size, 26)
      assert.ok(cim.fills.every(f => Math.abs(f.color[3] - Math.round(255 * 0.9)) <= 3), `收敛后 alpha 应约为 230: ${JSON.stringify(cim.fills)}`)
      assert.ok(cim.strokes.every(s => s.color[0] === 255 && s.color[1] === 255 && Math.abs(s.color[3] - Math.round(255 * 0.9)) <= 3), `白餐具应保留且 alpha≈230: ${JSON.stringify(cim.strokes)}`)
      assert.equal(cim.markers[0].rotation, 45, '快速连改不应重置旋转')
      assert.ok(Math.abs(cim.markers[0].anchorPoint.x - 0.5) < 1e-6 && Math.abs(cim.markers[0].anchorPoint.y - 0.5) < 1e-6, '快速连改不应重置锚点')
      assert.equal(conv.layerOpacity, 1)
      await goToCenter(116.2, 39.8, 16)
      const cs = await screenCenterOf(116.2, 39.8)
      const shot = await screenshotAndCrop('point-burst-color-opacity-converged', cs, 70)
      return { descOpacity: desc.renderer.opacity, cimFills: cim.fills, cimStrokes: cim.strokes, marker: cim.markers[0], shot }
    })

    await runCheck('P3 从「当前符号」卡片换第二个 CIM 符号（餐饮→购物），不残留上一个符号的蓝色覆盖', async () => {
      // 卡片本身点击打开符号库
      const card = page.locator('.dsh-geo-style-panel .dsh-geo-cim-current-card')
      await card.scrollIntoViewIfNeeded()
      await card.click()
      await page.locator('.dsh-geo-symbol-gallery').waitFor({ state: 'visible', timeout: 8000 })
      await pickInGallery('point-poi', '购物')
      await waitDescriptorRenderer(ptId, r => r?.symbol?.cimRef?.id === 'poi-shop')
      const mapInfo = await waitMapRenderer('QA-CIM点', r => r?.symbol?.type === 'cim' && r.symbol?.cim?.fills?.some(f => f.color[2] > 120 && f.color[1] > 100 && f.color[0] < 30))
      const cim = mapInfo.renderer.symbol.cim
      const name = (await page.locator('.dsh-geo-style-panel .dsh-geo-cim-current-name').textContent())?.trim()
      assert.equal(name, '购物')
      assert.equal(cim.markers[0].size, 18, '切换新符号后应恢复新符号原生大小而非旧的 30')
      assert.ok(!cim.fills.some(f => f.color[2] > 180 && f.color[0] < 60 && f.color[1] < 110), '不应残留上一个蓝色重着色')
      await goToCenter(116.2, 39.8, 16)
      const cs = await screenCenterOf(116.2, 39.8)
      const shot = await screenshotAndCrop('point-shop-switched', cs, 70)
      return { name, fills: cim.fills.map(f => f.color), size: cim.markers[0].size, shot }
    })

    await runCheck('P3b CIM 细调透明度与样式选项透明度相乘叠加，样式选项调回 0% 后细调透明度不被吞掉', async () => {
      // 当前为购物 CIM（原生 fill [0,131,143,255]）。先把样式选项透明度恢复 0%（前序步骤继承了 opacity=0.9），再用 CIM 细调设 50%
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 0)
      await waitDescriptorRenderer(ptId, r => r?.opacity === 1)
      await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.fills?.every(f => f.color[3] === 255), 10000)
      await page.waitForTimeout(1000)
      const detailTrans = page.locator('.dsh-geo-style-panel input[type="range"][title="矢量标记透明度"]')
      await detailTrans.waitFor({ state: 'visible', timeout: 8000 })
      await setInputNative(detailTrans, 50)
      const withDetail = await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.fills?.every(f => Math.abs(f.color[3] - 128) <= 2) && r.symbol.cim.strokes.every(s => Math.abs(s.color[3] - 128) <= 2))

      // 叠加样式选项透明度 40% -> opacity 0.6（fill/stroke 原细调 alpha 128，乘 0.6 后约 77）
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 40)
      await waitDescriptorRenderer(ptId, r => r?.opacity === 0.6)
      await page.waitForTimeout(2000)
      const stacked = await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.fills?.every(f => Math.abs(f.color[3] - 77) <= 3), 15000)
      const stFills = stacked.renderer.symbol.cim.fills
      const stStrokes = stacked.renderer.symbol.cim.strokes
      assert.ok(stStrokes.every(s => Math.abs(s.color[3] - 77) <= 3), `叠加后笔划 alpha 应约 77: ${JSON.stringify(stStrokes)}`)
      const descStack = (await getDescriptors()).find(d => d.id === ptId)
      assert.equal(descStack.renderer.symbol.cimColors.markerTransparency, 50, '叠加时 cimColors.markerTransparency 必须保留')

      // 样式选项透明度调回 0% -> opacity 1，细调 markerTransparency=50 应恢复显现（fill/stroke alpha 回到 128）
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 0)
      await waitDescriptorRenderer(ptId, r => r?.opacity === 1)
      const restored = await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.fills?.every(f => Math.abs(f.color[3] - 128) <= 2), 15000)
      assert.ok(restored.renderer.symbol.cim.strokes.every(s => Math.abs(s.color[3] - 128) <= 2), `调回 0% 后笔划 alpha 应回到细调的 128: ${JSON.stringify(restored.renderer.symbol.cim.strokes)}`)
      const descRest = (await getDescriptors()).find(d => d.id === ptId)
      assert.equal(descRest.renderer.symbol.cimColors.markerTransparency, 50)
      assert.equal(restored.renderer.rendererOwnKeys.includes('opacity'), false)
      // 清理细调透明度回 0 供后续测试
      await setInputNative(page.locator('.dsh-geo-style-panel input[type="range"][title="矢量标记透明度"]'), 0)
      await waitMapRenderer('QA-CIM点', r => r?.symbol?.cim?.fills?.every(f => Math.abs(f.color[3] - 255) <= 1), 10000)
      await page.waitForTimeout(1200)
      return { withDetailAlpha: withDetail.renderer.symbol.cim.fills[0].color[3], stackedFillAlpha: stFills[0].color[3], stackedStrokeAlpha: stStrokes[0].color[3], restoredFillAlpha: restored.renderer.symbol.cim.fills[0].color[3] }
    })

    await runCheck('P3c 内置 simple 非 CIM 圆点（方形）调透明度：颜色 alpha 与真实像素同步变化并可恢复', async () => {
      const shapeSel = page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts select[title="形状"]')
      await shapeSel.selectOption('square')
      await waitMapRenderer('QA-CIM点', r => r?.symbol?.type === 'simple-marker' && r.symbol.style === 'square')
      await page.waitForTimeout(1500)
      await goToCenter(116.2, 39.8, 16)
      const cs = await screenCenterOf(116.2, 39.8)
      const beforeShot = await screenshotAndCrop('builtin-square-op0', cs, 50)
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 50)
      await waitDescriptorRenderer(ptId, r => r?.opacity === 0.5)
      await page.waitForTimeout(2500)
      const midMap = await getMapLayerInfo('QA-CIM点')
      assert.equal(midMap.layerOpacity, 1)
      assert.equal(midMap.renderer.rendererOwnKeys.includes('opacity'), false)
      const symAlpha = midMap.renderer.symbol.colorAlpha255
      const midShot = await screenshotAndCrop('builtin-square-op50', cs, 50)
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 0)
      await waitDescriptorRenderer(ptId, r => r?.opacity === 1)
      await page.waitForTimeout(2000)
      const restMap = await getMapLayerInfo('QA-CIM点')
      const restAlpha = restMap.renderer.symbol.colorAlpha255

      const bPng = PNG.sync.read(await fs.readFile(path.join(repoRoot, beforeShot.crop)))
      const mPng = PNG.sync.read(await fs.readFile(path.join(repoRoot, midShot.crop)))
      let diff = 0
      for (let i = 0; i < bPng.data.length; i += 4) {
        if (Math.abs(bPng.data[i] - mPng.data[i]) + Math.abs(bPng.data[i + 1] - mPng.data[i + 1]) + Math.abs(bPng.data[i + 2] - mPng.data[i + 2]) > 15) diff++
      }
      assert.ok(Math.abs(symAlpha - 128) <= 2, `内置方形点 50% 透明度下颜色 alpha 应约 128，实际 ${symAlpha} (${JSON.stringify(midMap.renderer.symbol.color)})`)
      assert.ok(diff > 100, `内置方形点透明度 0%→50% 像素变化应明显，实际差异像素(3x)=${diff}`)
      assert.ok(Math.abs(restAlpha - 255) <= 1, `调回 0% 透明度后内置圆点 alpha 应恢复 255，实际 ${restAlpha}`)
      return { colorAtOp50: midMap.renderer.symbol.color, symAlpha50: symAlpha, restAlphaAfter0: restAlpha, pixelDiffInCrop3x: diff }
    })

    // 线：location 换 CIM 线符号（蓝白双实线），调线宽/透明度；再 unique 模式换符号保留分类配色
    await runCheck('P4a 线单一符号换「蓝色线路」：保留原生蓝/白双色笔划，卡片名称更新，调线宽生效', async () => {
      await closeStylePanel()
      await openStyleFor('QA-CIM线')
      await ensureLocationTemplate()
      await waitMapRenderer('QA-CIM线', r => r?.type === 'simple')
      await openGalleryFromStyle()
      await pickInGallery('line-transportation', '蓝色线路')

      await waitDescriptorRenderer(lnId, r => r?.symbol?.cimRef?.id === 'lt-blue-road')
      const mapInfo = await waitMapRenderer('QA-CIM线', r => r?.symbol?.type === 'cim' && r.symbol?.cim?.type === 'CIMLineSymbol')
      const strokes = mapInfo.renderer.symbol.cim.strokes
      assert.ok(strokes.some(s => s.color[0] === 30 && s.color[1] === 136 && s.color[2] === 229), `原生蓝笔划丢失: ${JSON.stringify(strokes)}`)
      assert.ok(strokes.some(s => s.color[0] === 255 && s.color[1] === 255 && s.color[2] === 255), `白色内衬笔划被平铺覆盖: ${JSON.stringify(strokes)}`)
      assert.ok(strokes.some(s => Math.abs(s.width - 3.2) < 0.01), `原生笔宽 3.2 未保留: ${JSON.stringify(strokes)}`)
      const cardName = (await page.locator('.dsh-geo-style-panel .dsh-geo-cim-current-name').textContent())?.trim()
      assert.equal(cardName, '蓝色线路')
      const widthUi = await page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts input[type="range"][title="线条宽度（像素）"]').inputValue()

      // 调线宽为 7，再调透明度为 20% 透明 (opacity 0.8)
      await setOptRange('线条宽度（像素）', 7)
      await waitDescriptorRenderer(lnId, r => r?.symbol?.cimColors?.strokeWidth === 7)
      await page.waitForTimeout(1500)
      await setOptRange('线条透明度（0% 为不透明，100% 为完全透明）', 20)
      await waitDescriptorRenderer(lnId, r => r?.opacity === 0.8)
      const after = await waitMapRenderer('QA-CIM线', r => r?.symbol?.cim?.strokes?.some(s => Math.abs(s.width - 7) < 0.01))
      assert.ok(after.renderer.symbol.cim.strokes.every(s => Math.abs(s.width - 7) < 0.01), `所有笔划宽度应同步为 7: ${JSON.stringify(after.renderer.symbol.cim.strokes)}`)
      assert.ok(after.renderer.symbol.cim.strokes.some(s => s.color[2] > 200 && s.color[0] < 50), '调线宽后蓝色丢失')
      assert.ok(after.renderer.symbol.cim.strokes.some(s => s.color[0] === 255 && s.color[1] === 255), '调线宽后白色丢失')
      assert.ok(after.renderer.symbol.cim.strokes.every(s => Math.abs(s.color[3] - Math.round(255 * 0.8)) <= 2), `线透明度 20% 后笔划 alpha 应约 204: ${JSON.stringify(after.renderer.symbol.cim.strokes)}`)
      assert.equal(after.renderer.rendererOwnKeys.includes('opacity'), false, '线 SimpleRenderer 不应带无效 opacity')
      assert.equal(after.layerOpacity, 1, '线透明度不应改 layer.opacity')
      await viewEval(({ view }) => { view.goTo({ center: [116.3, 39.8], zoom: 14 }, { duration: 0 }) })
      await page.waitForTimeout(2000)
      const cs = await viewEval(({ view }) => {
        const pt = view.toScreen({ x: 116.3, y: 39.8, spatialReference: { wkid: 4326 } })
        const rect = document.querySelector('.esri-view canvas')?.getBoundingClientRect()
        return { x: (rect?.left ?? 0) + pt.x, y: (rect?.top ?? 0) + pt.y }
      })
      const shot = await screenshotAndCrop('line-blue-road-cim', cs, 80)
      return { cardName, nativeStrokes: strokes, afterStrokes: after.renderer.symbol.cim.strokes, widthUi, layerOpacity: after.layerOpacity, rendererOpacityProp: after.renderer.rendererOpacityProp, shot }
    })

    await runCheck('P4b 线分类（唯一值）模式换 CIM 符号：保留各类配色，不强制单色平铺', async () => {
      await closeStylePanel()
      await openStyleFor('QA-CIM线')
      const sel = page.locator('.dsh-geo-style-panel select.dsh-geo-ls-field-select')
      await sel.selectOption('road')
      const uvBefore = await waitMapRenderer('QA-CIM线', r => r?.type === 'unique-value' && r.field === 'road' && r.uniq?.length >= 3)
      const beforeColors = uvBefore.renderer.uniq.map(u => u.symbol.color || u.symbol.cim?.strokes?.[0]?.color)
      const descBefore = (await getDescriptors()).find(d => d.id === lnId)

      await openGalleryFromStyle()
      // 分类模式按钮 title 带“保留分类/分级配色”提示
      await pickInGallery('line-transportation', '红色干线')
      const uvDesc = await waitDescriptorRenderer(lnId, r => r?.type === 'unique-value' && r.symbol?.cimRef?.id === 'lt-red-road')
      const uvAfter = await waitMapRenderer('QA-CIM线', r => r?.type === 'unique-value' && r.field === 'road' && r.uniq?.every(u => u.symbol?.type === 'cim'))
      assert.equal(uvDesc.renderer.unifiedColor, descBefore.renderer.unifiedColor, 'unifiedColor 开关不应被换符号改变')
      const afterColors = uvAfter.renderer.uniq.map(u => u.symbol.cim?.strokes?.map(s => s.color))
      // 验证每个类别的笔划色互不相同（保留分类配色，而不是全变成红色图标的 #d32f2f）
      const dominant = uvAfter.renderer.uniq.map(u => {
        const nonWhite = (u.symbol.cim?.strokes || []).filter(s => !(s.color[0] > 235 && s.color[1] > 235 && s.color[2] > 235))
        return nonWhite[0]?.color ?? u.symbol.cim?.strokes?.[0]?.color
      })
      const distinctSet = new Set(dominant.map(c => c?.slice(0, 3).join(',')))
      assert.equal(distinctSet.size, uvAfter.renderer.uniq.length, `各类颜色被平铺成同一色: ${JSON.stringify(dominant)}`)
      return { field: uvDesc.renderer.field, count: uvAfter.renderer.uniq.length, dominantColorsPerCategory: dominant, beforeColors, unifiedColor: uvDesc.renderer.unifiedColor }
    })

    // 面：location 换图案填充 CIM 符号，保留图案与原生绿
    await runCheck('P5 面图层 location 换「树木」图案符号：地图为原生 CIM 图案填充而非单色实心，卡片同步，调颜色/透明度协同', async () => {
      await closeStylePanel()
      await openStyleFor('QA-CIM面')
      await ensureLocationTemplate()
      await waitMapRenderer('QA-CIM面', r => r?.type === 'simple')
      await openGalleryFromStyle()
      await pickInGallery('polygon-landscape', '树木')
      await waitDescriptorRenderer(plId, r => r?.symbol?.cimRef?.id === 'trees')
      const mapInfo = await waitMapRenderer('QA-CIM面', r => r?.symbol?.type === 'cim' && r.symbol?.cim?.type === 'CIMPolygonSymbol')
      const cim = mapInfo.renderer.symbol.cim
      assert.ok(cim.markers.length > 0, '应保留 CIMVectorMarker 树木图案')
      assert.equal(cim.markers[0].size, 14, '原生标记大小 14 保留')
      assert.ok(cim.fills.some(f => f.color[0] === 56 && f.color[1] === 142 && f.color[2] === 60), `原生绿树色保留: ${JSON.stringify(cim.fills)}`)
      const name = (await page.locator('.dsh-geo-style-panel .dsh-geo-cim-current-name').textContent())?.trim()
      assert.equal(name, '树木')

      await setOptColor('填充颜色', '#d97706')
      await waitDescriptorRenderer(plId, r => r?.symbol?.cimColors?.color === '#d97706')
      await page.waitForTimeout(1200)
      const afterColor = await waitMapRenderer('QA-CIM面', r => r?.symbol?.type === 'cim')
      assert.ok(!afterColor.renderer.symbol.cim.fills.some(f => f.color[0] === 56 && f.color[1] === 142), '填充颜色未生效')
      assert.equal(afterColor.renderer.symbol.cim.markers[0].size, 14, '改颜色不应改图案大小')

      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 30)
      await waitDescriptorRenderer(plId, r => r?.opacity === 0.7)
      await page.waitForTimeout(1500)
      const afterOp = await getMapLayerInfo('QA-CIM面')
      assert.equal(afterOp.renderer.symbol.cim.markers[0].size, 14, '调透明度不应改图案大小')
      assert.ok(afterOp.renderer.symbol.cim.fills.every(f => Math.abs(f.color[3] - Math.round(255 * 0.7)) <= 2), `面 CIM 透明度 30% 后 fill alpha 应约 179: ${JSON.stringify(afterOp.renderer.symbol.cim.fills)}`)
      assert.equal(afterOp.renderer.rendererOwnKeys.includes('opacity'), false)
      assert.equal(afterOp.layerOpacity, 1)
      // 面透明度 0% 往返恢复 alpha
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 0)
      await waitDescriptorRenderer(plId, r => r?.opacity === 1)
      const polyRestored = await waitMapRenderer('QA-CIM面', r => r?.symbol?.cim?.fills?.every(f => Math.abs(f.color[3] - 255) <= 1), 15000)
      assert.equal(polyRestored.renderer.symbol.cim.markers[0].size, 14, '透明度调回 0% 后图案大小仍 14')
      // 切回内置 simple-fill 面符号检查 0.85 基准不透明度与轮廓 alpha
      const fillSel = page.locator('.dsh-geo-style-panel .dsh-geo-ls-opts select[title="填充样式"]')
      await fillSel.selectOption('solid')
      await waitMapRenderer('QA-CIM面', r => r?.symbol?.type === 'simple-fill')
      await page.waitForTimeout(1500)
      const builtinPoly0 = await getMapLayerInfo('QA-CIM面')
      const builtinPolyAlpha0 = builtinPoly0.renderer.symbol.colorAlpha255
      const builtinOutlineAlpha0 = builtinPoly0.renderer.symbol.outlineAlpha255
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 50)
      await waitDescriptorRenderer(plId, r => r?.opacity === 0.5)
      await page.waitForTimeout(2000)
      const builtinPoly50 = await getMapLayerInfo('QA-CIM面')
      const builtinPolyAlpha50 = builtinPoly50.renderer.symbol.colorAlpha255
      const builtinOutlineAlpha50 = builtinPoly50.renderer.symbol.outlineAlpha255
      await setOptRange('图层符号透明度（0% 为不透明，100% 为完全透明）', 0)
      await waitDescriptorRenderer(plId, r => r?.opacity === 1)
      await page.waitForTimeout(2000)
      const builtinPolyRest = await getMapLayerInfo('QA-CIM面')
      const builtinPolyAlphaRest = builtinPolyRest.renderer.symbol.colorAlpha255
      assert.ok(builtinPolyAlpha0 > 210 && builtinPolyAlpha0 <= 220, `内置面 0% 透明度基准 alpha 应约 217(0.85)，实际 ${builtinPolyAlpha0}`)
      assert.ok(builtinPolyAlpha50 < builtinPolyAlpha0 - 50, `内置面填充 50% 透明度 alpha 应明显降低: ${builtinPolyAlpha50} vs ${builtinPolyAlpha0}`)
      assert.ok(Math.abs(builtinPolyAlphaRest - builtinPolyAlpha0) <= 2, `内置面调回 0% 应恢复 0.85 基准 alpha: ${builtinPolyAlphaRest} vs ${builtinPolyAlpha0}`)
      assert.ok(builtinOutlineAlpha50 < 140 && Math.abs(builtinOutlineAlpha50 - 128) <= 2, `内置面轮廓在 50% 透明度下 alpha 应约 128，实际 ${builtinOutlineAlpha50}`)
      await viewEval(({ view }) => { view.goTo({ center: [116.4, 39.8], zoom: 13 }, { duration: 0 }) })
      await page.waitForTimeout(2000)
      const cs = await viewEval(({ view }) => {
        const pt = view.toScreen({ x: 116.4, y: 39.8, spatialReference: { wkid: 4326 } })
        const rect = document.querySelector('.esri-view canvas')?.getBoundingClientRect()
        return { x: (rect?.left ?? 0) + pt.x, y: (rect?.top ?? 0) + pt.y }
      })
      const shot = await screenshotAndCrop('poly-trees-pattern', cs, 90)
      return { cardName: name, nativeFills: cim.fills.map(f => f.color), nativeMarkers: cim.markers, afterColorFills: afterColor.renderer.symbol.cim.fills.map(f => f.color), layerOpacity: afterOp.layerOpacity, rendererOpacityProp: afterOp.renderer.rendererOpacityProp, shot }
    })

    // 热力图：不支持换符号的明确提示
    await runCheck('P6 热力图模式给出明确提示、符号格子禁用且不静默改坏渲染器', async () => {
      await closeStylePanel()
      await openStyleFor('QA-热力提示')
      const badge = (await page.locator('.dsh-geo-style-sec-badge').first().textContent())?.trim()
      assert.equal(badge, '热力图')
      const btnCount = await page.locator('.dsh-geo-style-panel .dsh-geo-symbol-btn').count()
      assert.ok(btnCount > 0, '热力图下应有符号入口按钮')
      const btnEnabled = await page.locator('.dsh-geo-style-panel .dsh-geo-symbol-btn').first().isEnabled()
      assert.equal(btnEnabled, true, '符号入口不应禁用而无反应')
      await page.locator('.dsh-geo-style-panel .dsh-geo-symbol-btn').first().click()
      const g = page.locator('.dsh-geo-symbol-gallery')
      await g.waitFor({ state: 'visible', timeout: 8000 })
      const hint = (await g.locator('p.dsh-geo-style-empty').first().textContent()) || ''
      assert.ok(hint.includes('不支持'), `缺少不支持提示: ${hint}`)
      const tiles = g.locator('.dsh-geo-sg-tile')
      const tileCount = await tiles.count()
      assert.ok(tileCount > 0, '提示下仍列出符号格子供浏览/禁用展示')
      const firstDisabled = await tiles.first().isDisabled()
      const selDisabled = await g.locator('select.dsh-geo-sg-select').isDisabled()
      assert.equal(firstDisabled, true, '热力图下符号格子应禁用')
      assert.equal(selDisabled, true, '热力图下类别下拉应禁用')
      await tiles.first().evaluate(el => el.click())
      await page.waitForTimeout(800)
      const mapInfo = await getMapLayerInfo('QA-热力提示')
      assert.equal(mapInfo.renderer.type, 'heatmap', '点击禁用格子后地图渲染器不应改变')
      const shotSeqLocal = shotSeq + 1
      const shot = await screenshotAndCrop('heatmap-gallery-hint', null)
      await g.locator('button[aria-label="关闭符号库"]').click()
      await g.waitFor({ state: 'detached', timeout: 5000 })
      return { hint, tileCount, firstDisabled, selDisabled, mapRendererAfter: mapInfo.renderer.type, shot }
    })

    await runCheck('P7 全程无未捕获异常 (pageErrors=0)', async () => {
      assert.equal(pageErrors.length, 0, `pageErrors: ${pageErrors.join('\n')}`)
      return { pageErrors: pageErrors.length, nonTileConsoleErrors: consoleErrors.slice(0, 10) }
    })
  } finally {
    await browser.close()
  }
} finally {
  if (server) {
    await server.close()
    await fs.rm(server.root, { recursive: true, force: true }).catch(() => {})
  }
  const out = { total: results.length, passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, pageErrors, consoleErrors, results }
  await fs.writeFile(path.join(artDir, 'results.json'), JSON.stringify(out, null, 2))
  console.log(`[qa-cim-e2e] SUMMARY total=${out.total} passed=${out.passed} failed=${out.failed} pageErrors=${pageErrors.length}`)
}
