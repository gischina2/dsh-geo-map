/**
 * Independent QA regression for label font family / weight / style switching.
 * Uses real MapPanel + fullstack host + Chromium SwiftShader and writes evidence to
 * test/.qa-artifacts/label-font-qa/. Does not modify business source or public/fonts.
 */
import { createRequire } from 'node:module'
import { promises as fs } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { startQaServer } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ART = path.join(ROOT, 'test/.qa-artifacts/label-font-qa')
const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe'
const EXEC_CTX = { agent: { session: { id: 'qa-session' } } }

const DROPDOWN = [
  { label: '微软雅黑 Regular', family: 'Microsoft YaHei', weight: 'normal', style: 'normal' },
  { label: '微软雅黑 Bold', family: 'Microsoft YaHei', weight: 'bold', style: 'normal' },
  { label: '宋体 Regular', family: 'SimSun', weight: 'normal', style: 'normal' },
  { label: '黑体 Regular', family: 'SimHei', weight: 'normal', style: 'normal' },
  { label: '楷体 Regular', family: 'KaiTi', weight: 'normal', style: 'normal' },
  { label: '仿宋 Regular', family: 'FangSong', weight: 'normal', style: 'normal' },
  { label: '等线 Regular', family: 'DengXian', weight: 'normal', style: 'normal' },
  { label: 'Arial Regular', family: 'Arial', weight: 'normal', style: 'normal' },
  { label: 'Arial Bold', family: 'Arial', weight: 'bold', style: 'normal' },
  { label: 'Times New Roman Regular', family: 'Times New Roman', weight: 'normal', style: 'normal' },
  { label: 'Times New Roman Bold', family: 'Times New Roman', weight: 'bold', style: 'normal' },
  { label: 'Times New Roman Italic', family: 'Times New Roman', weight: 'normal', style: 'italic' },
  { label: 'Courier New Regular', family: 'Courier New', weight: 'normal', style: 'normal' },
].map(o => ({ ...o, value: `${o.family}|${o.weight}|${o.style}` }))

const capability = {
  'microsoft yahei': ['Microsoft YaHei', true, false],
  simsun: ['SimSun', true, false],
  simhei: ['SimHei', false, false],
  kaiti: ['KaiTi', false, false],
  fangsong: ['FangSong', false, false],
  dengxian: ['DengXian', true, false],
  arial: ['Arial', true, false],
  'times new roman': ['Times New Roman', true, true],
  'courier new': ['Courier New', true, false],
  'arial unicode ms': ['Arial Unicode MS', true, false],
  'noto serif': ['Noto Serif', false, false],
  'ubuntu mono': ['Ubuntu Mono', false, false],
  'cabin sketch': ['Cabin Sketch', false, false],
  redressed: ['Redressed', false, false],
}

function expected2D(family, weight = 'normal', style = 'normal') {
  const entry = capability[String(family).trim().toLowerCase()]
  const w = weight === 'bold' ? 'bold' : 'normal'
  const s = style === 'italic' ? 'italic' : 'normal'
  if (!entry) return { family: 'Arial Unicode MS', weight: w, style: 'normal' }
  return { family: entry[0], weight: entry[1] || w === 'normal' ? w : 'normal', style: entry[2] ? s : 'normal' }
}

function stackFile(font) {
  const base = font.family.toLowerCase().replaceAll(' ', '-')
  if (font.weight === 'bold' && font.style === 'italic') return `${base}-bold-italic.woff2`
  if (font.weight === 'bold') return `${base}-bold.woff2`
  if (font.style === 'italic') return `${base}-italic.woff2`
  return `${base}-regular.woff2`
}

function baseStyle(overrides = {}) {
  return {
    fontFamily: 'Microsoft YaHei', fontWeight: 'normal', fontStyle: 'normal', fontSize: 30,
    color: '#ff00ff', transparency: 0, haloEnabled: false, haloColor: '#ffffff', haloTransparency: 0, haloSize: 1,
    backgroundEnabled: false, backgroundColor: '#ffffff', backgroundTransparency: 0,
    placement: 'center-center', offsetX: 0, offsetY: 0, ...overrides,
  }
}

function labelSpec(classes, enabled = true) {
  return { enabled, classes: classes.map((c, i) => ({ id: c.id || `cls-${i}`, name: c.name || `类${i}`, field: c.field ?? 'label', expression: c.expression ?? '', where: c.where ?? '', minScale: 0, maxScale: 0, style: baseStyle(c.style) })) }
}

function fontRowsGeoJson() {
  const rows = [
    { row: 1, label: '西围幼儿园' },
    { row: 2, label: 'XiWei 123' },
    { row: 3, label: '西围幼儿园 XiWei 123' },
  ]
  return {
    type: 'FeatureCollection',
    features: rows.map(r => ({
      type: 'Feature',
      properties: { label: r.label, cn: '西围幼儿园', en: 'XiWei 123', row: r.row, pop: r.row * 10 },
      geometry: { type: 'Point', coordinates: [116.4, Number((39.9 + (2 - r.row) * 0.2).toFixed(5))] },
    })),
  }
}

function gridPoints(count, cx = 116.4, cy = 39.9, spanW = 1.5, spanH = 1.0) {
  const features = new Array(count)
  const cols = Math.ceil(Math.sqrt(count * (spanW / spanH)))
  const rows = Math.ceil(count / cols)
  for (let i = 0; i < count; i++) {
    const x = cx - spanW / 2 + ((i % cols) + 0.5) * (spanW / cols)
    const y = cy - spanH / 2 + (Math.floor(i / cols) + 0.5) * (spanH / rows)
    features[i] = { type: 'Feature', properties: { name: `点位${i % 997}区`, label: `点位${i % 997}区`, en: `Point ${i}`, pop: i, row: i }, geometry: { type: 'Point', coordinates: [Number(x.toFixed(6)), Number(y.toFixed(6))] } }
  }
  return { type: 'FeatureCollection', features }
}

function linesGeoJson() {
  const features = []
  for (let i = 0; i < 12; i++) {
    const x = 116.0 + (i % 4) * 0.22
    const y = 39.55 + Math.floor(i / 4) * 0.22
    features.push({ type: 'Feature', properties: { name: `道路${i + 1}路`, label: `道路${i + 1}路` }, geometry: { type: 'LineString', coordinates: [[x, y], [x + 0.08, y + 0.05], [x + 0.18, y + 0.03]] } })
  }
  return { type: 'FeatureCollection', features }
}

function polygonsGeoJson() {
  const features = []
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
    const x = 115.9 + c * 0.26
    const y = 39.5 + r * 0.2
    features.push({ type: 'Feature', properties: { name: `地块${r * 4 + c + 1}区`, label: `地块${r * 4 + c + 1}区` }, geometry: { type: 'Polygon', coordinates: [[[x, y], [x + 0.21, y], [x + 0.21, y + 0.15], [x, y + 0.15], [x, y]]] } })
  }
  return { type: 'FeatureCollection', features }
}

function isMagenta(d, i) {
  return d[i] > 135 && d[i + 2] > 135 && d[i] - d[i + 1] > 45 && d[i + 2] - d[i + 1] > 45
}

function inspectPng(buf) {
  const p = PNG.sync.read(buf)
  let ink = 0
  let strongInk = 0
  let minX = p.width, minY = p.height, maxX = -1, maxY = -1
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const i = (y * p.width + x) * 4
    if (isMagenta(p.data, i)) {
      ink++
      if (p.data[i] > 215 && p.data[i + 2] > 215 && p.data[i + 1] < 60) strongInk++
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return { width: p.width, height: p.height, ink, strongInk, bbox: maxX >= 0 ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, cx: (minX + maxX) / 2, bottom: maxY } : null }
}

function maskIou(aBuf, bBuf) {
  const a = PNG.sync.read(aBuf)
  const b = PNG.sync.read(bBuf)
  let both = 0, union = 0
  for (let i = 0; i < a.data.length; i += 4) {
    const am = isMagenta(a.data, i)
    const bm = isMagenta(b.data, i)
    if (am || bm) union++
    if (am && bm) both++
  }
  return union ? Number((both / union).toFixed(3)) : (union === 0 ? 1 : 0)
}

async function writePng(name, buf) {
  const file = path.join(ART, name)
  await fs.writeFile(file, buf)
  return file
}

async function closeModals(page) {
  for (let i = 0; i < 5; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if (!(await mask.count())) break
    const btn = mask.last().locator('.dsh-geo-dialog-close:visible, .dsh-geo-basemap-dialog-close:visible, [aria-label="关闭"]:visible').first()
    if (await btn.count()) await btn.click({ timeout: 3000 }).catch(() => {})
    else await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(150)
  }
}

async function inSession(page, fn, arg) {
  return page.evaluate(async ({ fnStr, a }) => {
    const runner = new Function('arg', `return (${fnStr})(arg)`)
    const els = [...document.querySelectorAll('.esri-view')].reverse()
    for (const el of els) {
      const k = Object.keys(el).find(x => x.startsWith('__reactFiber'))
      let f = el[k]
      while (f && !(f.type && f.type.name === 'MapPanel')) f = f.return
      if (!f) continue
      let h = f.memoizedState
      while (h) {
        const m = h.memoizedState
        if (m && m.current && m.current.view && !m.current.view.destroyed) return runner({ view: m.current.view, session: m.current, arg: a })
        h = h.next
      }
    }
    throw new Error('MapPanel live view not found')
  }, { fnStr: fn.toString(), a: arg })
}

async function cleanBasemapAndCenter(page, lon = 116.4, lat = 39.9, scale = 700000) {
  await closeModals(page)
  const runGoTo = async () => inSession(page, async ({ view, session, arg }) => {
    try { view.animation?.cancel?.() } catch {}
    try { session.setBasemap(null, null) } catch { try { view.map.basemap = null } catch {} }
    const sr = view.spatialReference
    const merc = !(sr && (sr.wkid === 4326 || sr.wkid === 4269))
    const x = merc ? (arg.lon * 20037508.34) / 180 : arg.lon
    const y = merc ? (Math.log(Math.tan(((90 + arg.lat) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180) : arg.lat
    const target = new view.center.constructor({ x, y, spatialReference: sr })
    try { await view.goTo({ center: target, scale: arg.scale }, { animate: false }) } catch {
      view.center = target; view.scale = arg.scale
    }
    await new Promise(r => setTimeout(r, 500))
    const s = view.toScreen(target)
    return { screenOffsetX: s.x - view.width / 2, screenOffsetY: s.y - view.height / 2, scale: view.scale, animation: Boolean(view.animation), stationary: view.stationary, updating: view.updating }
  }, { lon, lat, scale })
  let res = await runGoTo()
  if (Math.abs(res.screenOffsetX) > 3 || Math.abs(res.screenOffsetY) > 3) {
    await page.waitForTimeout(1000)
    res = await runGoTo()
  }
  return res
}

async function waitViewIdle(page, extraMs = 1200, timeoutMs = 20000) {
  const start = Date.now()
  let prevScale = null
  while (Date.now() - start < timeoutMs) {
    const v = await inSession(page, ({ view }) => ({ updating: Boolean(view.updating), scale: view.scale })).catch(() => ({ updating: true }))
    if (!v.updating && prevScale !== null && Math.abs(v.scale - prevScale) / prevScale < 1e-5) break
    prevScale = v.scale
    await page.waitForTimeout(300)
  }
  if (extraMs > 0) await page.waitForTimeout(extraMs)
}

async function makePointSymbolsTransparent(page, title) {
  return inSession(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    if (!l?.renderer) return false
    try {
      const r = l.renderer.clone()
      if (r.symbol?.color) r.symbol.color = [0, 0, 0, 0]
      l.renderer = r
      return true
    } catch { return false }
  }, title)
}

async function setLayerVisible(page, title, visible) {
  return inSession(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    if (l) l.visible = arg.visible
    return Boolean(l)
  }, { title, visible })
}

async function readLayer(page, title) {
  return inSession(page, ({ view, arg }) => {
    const toArr = c => !c ? [] : Array.isArray(c) ? c : typeof c.toArray === 'function' ? c.toArray() : Array.from({ length: c.length || 0 }, (_, i) => typeof c.getItemAt === 'function' ? c.getItemAt(i) : c[i])
    const readCls = lc => {
      const sym = lc?.symbol
      const tl = sym?.symbolLayers ? toArr(sym.symbolLayers)[0] : null
      const font = sym?.font || tl?.font || {}
      return { type: sym?.type || null, family: font.family || null, weight: font.weight || 'normal', style: font.style || 'normal', size: font.size ?? tl?.size ?? null, where: lc?.where ?? '', placement: lc?.labelPlacement ?? null, expression: lc?.labelExpressionInfo?.expression ?? '', xoffset: sym?.xoffset ?? 0, yoffset: sym?.yoffset ?? 0 }
    }
    const l = view.map.layers.toArray().find(x => x.title === arg)
    const companions = view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').map(c => ({ labelsVisible: c.labelsVisible, visible: c.visible, classes: toArr(c.labelingInfo).map(readCls), ref: c }))
    return {
      exists: Boolean(l), loaded: Boolean(l?.loaded), destroyed: Boolean(l?.destroyed), labelsVisible: l?.labelsVisible, specEnabled: l?.__dshLabelSpecEnabled,
      geometryType: l?.geometryType || null, classes: l ? toArr(l.labelingInfo).map(readCls) : [], companions: companions.map(({ ref, ...rest }) => rest),
      companionObjects: undefined, companionsRawCount: companions.length,
    }
  }, title)
}

async function waitUntil(page, fn, label, timeoutMs = 30000) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeoutMs) {
    try { last = await fn() } catch (e) { last = String(e?.message || e) }
    if (last && last.ok) return last
    await page.waitForTimeout(250)
  }
  throw new Error(`Timeout ${label}: ${JSON.stringify(last).slice(0, 600)}`)
}

async function openFontEditor(page, title, classIndex = 0) {
  await closeModals(page)
  const back = page.locator('button[aria-label="返回标注要素"]:visible').first()
  if (await back.count()) await back.click()
  await page.waitForTimeout(150)
  const mainPanel = page.locator('.dsh-geo-style-panel:not(.is-label-style):visible')
  let onTarget = false
  if (await mainPanel.count()) {
    const sub = await mainPanel.locator('.dsh-geo-style-sub').innerText().catch(() => '')
    onTarget = sub.includes(title)
  }
  if (!onTarget) {
    const aside = page.locator('aside.dsh-geo-side-layers')
    if (!(await aside.isVisible().catch(() => false))) await page.locator('.dsh-geo-tool-layers').click()
    await page.waitForTimeout(250)
    const row = page.locator('aside.dsh-geo-side-layers .dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).first()
    await row.scrollIntoViewIfNeeded()
    await row.getByRole('button', { name: '图层样式', exact: true }).click()
  }
  const stylePanel = page.locator('.dsh-geo-style-panel:not(.is-label-style):visible')
  await stylePanel.waitFor({ state: 'visible', timeout: 15000 })
  const secHead = stylePanel.locator('.dsh-geo-label-section .dsh-geo-style-section-head')
  if ((await secHead.count()) && (await secHead.getAttribute('aria-expanded')) !== 'true') await secHead.click()
  const cards = stylePanel.locator('.dsh-geo-label-card')
  await cards.nth(classIndex).waitFor({ state: 'visible', timeout: 15000 })
  await cards.nth(classIndex).locator('button[title^="编辑标注样式"]').click()
  const select = page.locator('.dsh-geo-label-style-editor select[aria-label="字体"]:visible')
  await select.first().waitFor({ state: 'visible', timeout: 15000 })
  const subAfter = await page.locator('.dsh-geo-style-panel.is-label-style .dsh-geo-style-sub:visible').innerText().catch(() => '')
  if (!subAfter.includes(title)) throw new Error(`Opened wrong style subpage: ${subAfter} expected ${title}`)
  return select.first()
}

async function backToLabeling(page) {
  const back = page.locator('button[aria-label="返回标注要素"]:visible').first()
  if (await back.count()) await back.click()
  await page.waitForTimeout(200)
}

async function switchFontViaUi(page, title, opt, classIndex = 0) {
  const select = await openFontEditor(page, title, classIndex)
  await select.selectOption(opt.value || `${opt.family}|${opt.weight}|${opt.style}`)
  const exp = opt.expected || expected2D(opt.family, opt.weight, opt.style)
  await waitUntil(page, async () => {
    const st = await readLayer(page, title)
    const f = st.classes[classIndex]
    return { ok: Boolean(f && f.family === exp.family && f.weight === exp.weight && f.style === exp.style), f }
  }, `font applied ${opt.label || opt.value}`, 20000)
  return select
}

async function combinedGeometry(page, lon = 116.4, lats = [40.1, 39.9, 39.7]) {
  return inSession(page, ({ view, arg }) => {
    const rect = view.container.getBoundingClientRect()
    const pts = arg.lats.map(lat => {
      const p = view.toScreen(new view.center.constructor({ x: arg.lon, y: lat, spatialReference: { wkid: 4326 } }))
      return { x: rect.left + p.x, y: rect.top + p.y }
    })
    const clip = { x: Math.round(pts[1].x - 360), y: Math.round(pts[0].y - 70), width: 720, height: Math.round(pts[2].y - pts[0].y + 140) }
    return { geom: pts, clip }
  }, { lon, lats })
}

function sliceBand(combinedBuf, clip, anchorY) {
  const src = PNG.sync.read(combinedBuf)
  const sy = Math.round(anchorY - clip.y - 46)
  const dst = new PNG({ width: 660, height: 92 })
  const sx = Math.round((clip.width - 660) / 2)
  PNG.bitblt(src, dst, sx, Math.max(0, Math.min(src.height - 92, sy)), 660, 92, 0, 0)
  return PNG.sync.write(dst)
}

async function shotBandsOnce(page, prefix, saveCombined = true) {
  const { geom, clip } = await combinedGeometry(page)
  const combinedBuf = await page.screenshot({ clip, timeout: 30000 })
  const combinedFile = saveCombined ? await writePng(`${prefix}-combined.png`, combinedBuf) : null
  const bands = geom.map((p, i) => {
    const buf = sliceBand(combinedBuf, clip, p.y)
    const file = saveCombined ? null : null
    return { buf, anchorY: p.y, clip: { y: Math.round(p.y - 46), x: Math.round(p.x - 330) } }
  })
  return { combinedBuf, combinedFile, geom, clip, rawBands: bands }
}

async function finalizeBands(shot, prefix, saveRowFiles = true) {
  const bands = []
  for (let i = 0; i < shot.rawBands.length; i++) {
    const rb = shot.rawBands[i]
    const file = saveRowFiles ? await writePng(`${prefix}-row${i + 1}.png`, rb.buf) : null
    const m = inspectPng(rb.buf)
    const clipY = Math.round(rb.anchorY - 46)
    bands.push({ file, clip: { y: clipY }, anchorY: rb.anchorY, ...m, inkCenterOffsetY: m.bbox ? Number((clipY + m.bbox.y + (m.bbox.h - 1) / 2 - rb.anchorY).toFixed(1)) : null, bottomOffsetY: m.bbox ? Number((clipY + m.bbox.bottom - rb.anchorY).toFixed(1)) : null })
  }
  return { combinedFile: shot.combinedFile, bands, _bufs: shot.rawBands.map(b => b.buf) }
}

async function bandShots(page, lon = 116.4, lats = [40.1, 39.9, 39.7], prefix = 'font', saveCombined = true) {
  const shot = await shotBandsOnce(page, prefix, saveCombined)
  return finalizeBands(shot, prefix, saveCombined)
}

async function settledBandShots(page, title, prefix) {
  const t0 = Date.now()
  let lastHash = '', stableRounds = 0, shot = null
  while (Date.now() - t0 < 35000) {
    await page.waitForTimeout(850)
    shot = await shotBandsOnce(page, prefix, false)
    let h = 2166136261
    for (let i = 0; i < shot.combinedBuf.length; i++) h = Math.imul(h ^ shot.combinedBuf[i], 16777619) >>> 0
    const hash = `${shot.combinedBuf.length}:${h}`
    const up = await inSession(page, ({ view }) => Boolean(view.updating)).catch(() => true)
    if (hash === lastHash && !up) stableRounds++; else { lastHash = hash; stableRounds = 0 }
    if (Date.now() - t0 >= 3200 && stableRounds >= 3) break
  }
  shot.combinedFile = await writePng(`${prefix}-combined.png`, shot.combinedBuf)
  const fin = await finalizeBands(shot, prefix, true)
  return { ...fin, settleMs: Date.now() - t0 }
}

async function instrumentQueries(page, title) {
  return inSession(page, async ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    if (!l) return false
    const c = { layerQfGeom: 0, layerQoids: 0, lvQoids: 0, lvQf: 0 }
    l.__qaFontQueries = c
    const qf = l.queryFeatures?.bind(l)
    if (qf) l.queryFeatures = (q, ...rest) => { if (q?.geometry) c.layerQfGeom++; return qf(q, ...rest) }
    const qo = l.queryObjectIds?.bind(l)
    if (qo) l.queryObjectIds = (q, ...rest) => { c.layerQoids++; return qo(q, ...rest) }
    try {
      const lv = await view.whenLayerView(l)
      const lq = lv.queryObjectIds?.bind(lv)
      if (lq) lv.queryObjectIds = (q, ...rest) => { c.lvQoids++; return lq(q, ...rest) }
      const lqf = lv.queryFeatures?.bind(lv)
      if (lqf) lv.queryFeatures = (q, ...rest) => { c.lvQf++; return lqf(q, ...rest) }
      return true
    } catch { return false }
  }, title)
}

async function readQueries(page, title) {
  return inSession(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    return l?.__qaFontQueries ? { ...l.__qaFontQueries } : null
  }, title)
}

async function startMonitor(page, title) {
  return inSession(page, ({ view, arg }) => {
    window.__qaFontPerf?.stop?.()
    const layer = view.map.layers.toArray().find(x => x.title === arg)
    const m = { longTasks: [], maxGap: 0, hiddenSamples: 0, samples: 0, t0: performance.now(), stopped: false }
    try {
      const obs = new PerformanceObserver(list => { for (const e of list.getEntries()) m.longTasks.push(Math.round(e.duration)) })
      obs.observe({ entryTypes: ['longtask'] })
      m.obs = obs
    } catch {}
    let last = performance.now()
    const raf = ts => { if (m.stopped) return; m.maxGap = Math.max(m.maxGap, ts - last); last = ts; m.raf = requestAnimationFrame(raf) }
    m.raf = requestAnimationFrame(raf)
    m.iv = setInterval(() => { m.samples++; if (layer?.labelsVisible === false) m.hiddenSamples++ }, 25)
    m.stop = () => { m.stopped = true; cancelAnimationFrame(m.raf); clearInterval(m.iv); try { m.obs?.disconnect() } catch {} }
    window.__qaFontPerf = m
    return true
  }, title)
}

async function stopMonitor(page) {
  return page.evaluate(() => {
    const m = window.__qaFontPerf
    if (!m) return null
    m.stop()
    return { windowMs: Math.round(performance.now() - m.t0), maxLongTaskMs: m.longTasks.length ? Math.max(...m.longTasks) : 0, longTaskCount: m.longTasks.length, maxRafGapMs: Math.round(m.maxGap), hiddenSamples: m.hiddenSamples, samples: m.samples }
  })
}

async function renderGeoJson(server, fileName, data, descriptor) {
  await fs.writeFile(path.join(server.workspaceDir, fileName), JSON.stringify(data))
  await server.tools.geo_render.execute({ descriptor: { sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/${fileName}` }, ...descriptor } }, EXEC_CTX)
}

async function removeViaTool(server, page, id, title) {
  await server.tools.geo_remove.execute({ id }, EXEC_CTX)
  await waitUntil(page, async () => ({ ok: !(await readLayer(page, title)).exists }), `layer removed ${title}`, 20000)
}

async function freshCloneFontSimulation() {
  const tmp = path.join(ROOT, 'test', `.tmp-label-font-fresh-${process.pid}`)
  const fetchSix = [
    'arial-unicode-ms-regular.woff2', 'arial-unicode-ms-bold.woff2', 'noto-serif-regular.woff2',
    'ubuntu-mono-regular.woff2', 'cabin-sketch-regular.woff2', 'redressed-regular.woff2',
  ]
  try {
    await fs.mkdir(path.join(tmp, 'test'), { recursive: true })
    await fs.mkdir(path.join(tmp, 'public/fonts/woff2'), { recursive: true })
    await fs.symlink(path.join(ROOT, 'src'), path.join(tmp, 'src'), 'junction')
    await fs.copyFile(path.join(ROOT, 'test/label-font.mjs'), path.join(tmp, 'test/label-font.mjs'))
    for (const name of fetchSix) await fs.link(path.join(ROOT, 'public/fonts/woff2', name), path.join(tmp, 'public/fonts/woff2', name))
    const run = spawnSync(process.execPath, [path.join(tmp, 'test/label-font.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
    const allWoff2 = (await fs.readdir(path.join(ROOT, 'public/fonts/woff2'))).filter(f => f.endsWith('.woff2'))
    const missingAfterFetch = allWoff2.filter(f => !fetchSix.includes(f))
    return {
      simulatedExitCode: run.status,
      simulatedErrorSnippet: String(run.stderr || '').split('\n').filter(l => /Error|ENOENT|microsoft-yahei|at /.test(l)).slice(0, 8).join('\n'),
      allWoff2Count: allWoff2.length,
      fetchScriptProvidesCount: fetchSix.length,
      missingAfterFetchCount: missingAfterFetch.length,
      missingAfterFetch,
      pythonScriptInPrepare: false,
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
  }
}

async function main() {
  await fs.mkdir(ART, { recursive: true })
  const report = {
    checks: [], pageErrors: [], consoleErrors: [], fontPbfRequests: [], allPbfRequests: [], fontHttpErrors: [], externalFontRequests: [],
    woff2Responses: {}, fontDropdown: [], customFonts: [], scenarios: {}, artifacts: [], freshCloneSimulation: null,
  }
  const check = (name, pass, detail) => {
    report.checks.push({ name, pass: Boolean(pass), detail })
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 700) : ''}`)
  }

  report.freshCloneSimulation = await freshCloneFontSimulation()
  await writePng('fresh-clone-simulation.json', Buffer.from(JSON.stringify(report.freshCloneSimulation, null, 2)))
  check('fresh clone 仅经 fetch:fonts 后新增 17 个 woff2 缺失，且 test/label-font.mjs 强依赖失败（模拟验证）',
    report.freshCloneSimulation.simulatedExitCode !== 0 && report.freshCloneSimulation.missingAfterFetchCount === 17 && report.freshCloneSimulation.simulatedErrorSnippet.includes('ENOENT'),
    report.freshCloneSimulation)

  let server, browser
  try {
    server = await startQaServer(0)
    browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
    const page = await context.newPage()
    page.setDefaultTimeout(45000)
    page.on('pageerror', e => report.pageErrors.push(String(e?.message || e)))
    page.on('console', m => { if (m.type() === 'error') report.consoleErrors.push(m.text().slice(0, 300)) })
    page.on('request', req => {
      const u = req.url()
      if (/\.pbf(?:\?|$)/i.test(u)) report.allPbfRequests.push(u)
      if (u.includes('/fonts/') && /\.pbf(?:\?|$)/i.test(u)) report.fontPbfRequests.push(u)
      if (u.startsWith('http') && !/^http:\/\/(127\.0\.0\.1|localhost):/i.test(u) && (u.includes('/fonts/') || /\.woff2?(?:\?|$)/i.test(u) || /\.pbf(?:\?|$)/i.test(u))) report.externalFontRequests.push(u)
    })
    page.on('response', res => {
      const u = res.url()
      if (u.includes('/dsh-geo/fonts/') && res.status() >= 400) report.fontHttpErrors.push({ url: u, status: res.status() })
      if (u.includes('/dsh-geo/fonts/woff2/') && u.endsWith('.woff2')) {
        const name = u.split('/').pop()
        report.woff2Responses[name] = Math.max(res.status(), report.woff2Responses[name] || 0)
      }
    })

    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(5000)
    await cleanBasemapAndCenter(page)

    // A. Main 3-row label dataset (Chinese-only, English-only, mixed) — 13 dropdown options.
    const mainTitle = 'QaFontMain-Rows'
    const mainId = 'qa-font-main'
    await renderGeoJson(server, 'qa-independent-font-rows.geojson', fontRowsGeoJson(), {
      id: mainId, title: mainTitle, labeling: labelSpec([{ id: 'main-cls', name: '主标注', field: 'label', style: baseStyle({ fontFamily: 'Arial' }) }]),
    })
    await waitUntil(page, async () => { const s = await readLayer(page, mainTitle); return { ok: s.exists && s.loaded && s.labelsVisible, s } }, 'main font layer loaded', 60000)
    const camInit = await cleanBasemapAndCenter(page, 116.4, 39.9, 700000)
    await makePointSymbolsTransparent(page, mainTitle)
    await waitViewIdle(page, 2500)
    report.camInit = camInit
    await inSession(page, ({ view, arg }) => { const l = view.map.layers.toArray().find(x => x.title === arg); l.renderer.__qaRendererUid = 'renderer-main'; }, mainTitle)

    const flagState = await inSession(page, ({ view, session }) => ({ flag: session.arcgis.has?.cache?.['esri-2d-force-complex-shaping'], fontsUrl: session.arcgis.esriConfig.fontsUrl, viewType: view.type }), null)
    check('运行时开启 esri-2d-force-complex-shaping 且 fontsUrl 指向本地字体目录', flagState.flag === true && flagState.fontsUrl.includes('/dsh-geo/fonts'), flagState)

    const select0 = await openFontEditor(page, mainTitle, 0)
    const hint = await page.locator('.dsh-geo-label-font-hint:visible').innerText()
    report.fontHint = hint
    report.hintCheck = { hint }

    for (const opt of DROPDOWN) {
      await select0.selectOption(opt.value)
      await waitUntil(page, async () => {
        const st = await readLayer(page, mainTitle)
        const f = st.classes[0]
        return { ok: Boolean(f && f.family === opt.family && f.weight === opt.weight && f.style === opt.style), f }
      }, `dropdown font ${opt.value}`, 20000)
      const prefix = `font-${opt.family.replace(/\s+/g, '-')}-${opt.weight}-${opt.style}`
      const shot = await settledBandShots(page, mainTitle, prefix)
      const st = await readLayer(page, mainTitle)
      const rowSummary = shot.bands.map(b => ({ ink: b.ink, strongInk: b.strongInk, bboxW: b.bbox?.w || 0, bboxH: b.bbox?.h || 0, centerOffsetY: b.inkCenterOffsetY, baselineBottomOffsetY: b.bottomOffsetY, file: b.file }))
      const minInk = Math.min(...shot.bands.map(b => b.ink))
      report.fontDropdown.push({ label: opt.label, value: opt.value, settleMs: shot.settleMs, symbolFont: { family: st.classes[0].family, weight: st.classes[0].weight, style: st.classes[0].style, size: st.classes[0].size }, rows: rowSummary, combinedFile: shot.combinedFile, _bufs: shot._bufs })
      check(`下拉「${opt.label}」symbol font 精确匹配且三行文字均真实非空绘制`, st.classes[0].family === opt.family && st.classes[0].weight === opt.weight && st.classes[0].style === opt.style && minInk > 120, { symbolFont: st.classes[0], rows: rowSummary.map(r => ({ ink: r.ink, w: r.bboxW, h: r.bboxH, baseline: r.baselineBottomOffsetY })) })
    }

    // Cross-font pixel / metric comparisons (no reliance on engineer numbers).
    const byLabel = Object.fromEntries(report.fontDropdown.map(f => [f.label, f]))
    const comparisons = []
    const pair = (aName, bName, rowIdx) => {
      const a = byLabel[aName], b = byLabel[bName]
      comparisons.push({ a: aName, b: bName, row: rowIdx, maskIou: maskIou(a._bufs[rowIdx], b._bufs[rowIdx]), inkA: a.rows[rowIdx].ink, inkB: b.rows[rowIdx].ink, wA: a.rows[rowIdx].bboxW, wB: b.rows[rowIdx].bboxW, baselineA: a.rows[rowIdx].baselineBottomOffsetY, baselineB: b.rows[rowIdx].baselineBottomOffsetY })
    }
    pair('微软雅黑 Regular', '宋体 Regular', 0)
    pair('微软雅黑 Regular', '宋体 Regular', 2)
    pair('微软雅黑 Regular', 'Arial Regular', 0)
    pair('微软雅黑 Regular', 'Times New Roman Regular', 0)
    pair('微软雅黑 Regular', 'Courier New Regular', 0)
    pair('Arial Regular', 'Times New Roman Regular', 1)
    pair('Arial Regular', 'Courier New Regular', 1)
    pair('Times New Roman Regular', 'Times New Roman Italic', 1)
    report.fontComparisons = comparisons
    for (const f of report.fontDropdown) delete f._bufs

    const yahei = byLabel['微软雅黑 Regular'], yaheiBold = byLabel['微软雅黑 Bold'], simsun = byLabel['宋体 Regular'], times = byLabel['Times New Roman Regular'], timesBold = byLabel['Times New Roman Bold'], timesIt = byLabel['Times New Roman Italic']
    check('微软雅黑 Bold 相对 Regular 笔画/墨量明显变粗（三行墨量与像素差佐证）',
      yaheiBold.rows[0].strongInk > yahei.rows[0].strongInk * 1.2 && yaheiBold.rows[2].ink > yahei.rows[2].ink * 1.15,
      { regularStrong: yahei.rows[0].strongInk, boldStrong: yaheiBold.rows[0].strongInk, regularInk: yahei.rows[2].ink, boldInk: yaheiBold.rows[2].ink, files: [yahei.combinedFile, yaheiBold.combinedFile] })
    check('Times New Roman Bold 明显变粗、Italic 与 Regular 英文外观显著不同',
      timesBold.rows[1].strongInk > times.rows[1].strongInk * 1.15 && comparisons.find(c => c.a.startsWith('Times') && c.row === 1 && c.b.includes('Italic'))?.maskIou < 0.85,
      { regularStrong: times.rows[1].strongInk, boldStrong: timesBold.rows[1].strongInk, regularW: times.rows[1].bboxW, italicW: timesIt.rows[1].bboxW })

    const dropdownRequiredFiles = [...new Set(DROPDOWN.map(o => stackFile(expected2D(o.family, o.weight, o.style))))]
    const dropdownWoff2Ok = dropdownRequiredFiles.every(f => report.woff2Responses[f] === 200)
    check('下拉全部映射 woff2 均以 HTTP 200 从本地加载，且全程 0 PBF / 0 字体 404 / 0 外网 CDN 字体',
      dropdownWoff2Ok && report.fontPbfRequests.length === 0 && report.allPbfRequests.length === 0 && report.fontHttpErrors.length === 0 && report.externalFontRequests.length === 0,
      { missingOrFailed: dropdownRequiredFiles.filter(f => report.woff2Responses[f] !== 200), woff2LoadedCount: Object.keys(report.woff2Responses).length, pbf: report.allPbfRequests.length, fontHttpErrors: report.fontHttpErrors, externalFonts: report.externalFontRequests })

    // B. Custom / non-dropdown combinations and capability-table edge cases.
    const customCases = [
      { key: 'simsun-bold', label: 'SimSun Bold 自定义', family: 'SimSun', weight: 'bold', style: 'normal', shot: true },
      { key: 'dengxian-bold', label: 'DengXian Bold 自定义（单测漏验文件）', family: 'DengXian', weight: 'bold', style: 'normal', shot: true },
      { key: 'times-bold-italic', label: 'Times Bold Italic 自定义（单测漏验组合）', family: 'Times New Roman', weight: 'bold', style: 'italic', shot: true },
      { key: 'arial-italic', label: 'Arial Italic 自定义', family: 'Arial', weight: 'normal', style: 'italic', shot: true },
      { key: 'noto-serif-custom', label: 'Noto Serif 自定义（能力表含纯拉丁小字库）', family: 'Noto Serif', weight: 'normal', style: 'normal', shot: true },
    ]
    for (const c of customCases) {
      const spec = labelSpec([{ id: 'main-cls', name: '主标注', field: 'label', style: { fontFamily: c.family, fontWeight: c.weight, fontStyle: c.style } }])
      await server.tools.geo_update.execute({ id: mainId, patch: { labeling: spec } }, EXEC_CTX)
      const exp = expected2D(c.family, c.weight, c.style)
      await waitUntil(page, async () => { const st = await readLayer(page, mainTitle); const f = st.classes[0]; return { ok: Boolean(f && f.family === exp.family && f.weight === exp.weight && f.style === exp.style), f } }, c.key, 30000)
      const shot = await settledBandShots(page, mainTitle, `custom-${c.key}`)
      await makePointSymbolsTransparent(page, mainTitle)
      const editor = await openFontEditor(page, mainTitle, 0)
      const selectValue = await editor.inputValue()
      const selectedLabel = await editor.locator('option:checked').innerText()
      const st = await readLayer(page, mainTitle)
      const f = st.classes[0]
      report.customFonts.push({ case: c.key, label: c.label, input: { family: c.family, weight: c.weight, style: c.style }, symbolFont: { family: f.family, weight: f.weight, style: f.style }, expected: exp, uiSelectValue: selectValue, uiSelectedLabel: selectedLabel, woff2: stackFile(exp), woff2HttpStatus: report.woff2Responses[stackFile(exp)] || null, combinedFile: shot.combinedFile, rows: shot.bands.map(b => ({ ink: b.ink, strongInk: b.strongInk, bboxW: b.bbox?.w || 0, bboxH: b.bbox?.h || 0, file: b.file })) })
      check(`自定义字体组合解析与 woff2 加载一致：${c.label}`,
        f.family === exp.family && f.weight === exp.weight && f.style === exp.style && report.woff2Responses[stackFile(exp)] === 200 && report.fontHttpErrors.length === 0,
        { symbolFont: { family: f.family, weight: f.weight, style: f.style }, uiSelectedLabel: selectedLabel, woff2: stackFile(exp), status: report.woff2Responses[stackFile(exp)], rowInk: shot.bands.map(b => b.ink) })
    }

    // Restore via real UI dropdown and verify custom UI -> preset transition.
    await switchFontViaUi(page, mainTitle, DROPDOWN[4]) // KaiTi
    const kaiShot = await settledBandShots(page, mainTitle, 'restore-kaiti')

    // C. Field switch, enable/disable switch, zoom/pan stability.
    await backToLabeling(page)
    const mainStylePanel = page.locator('.dsh-geo-style-panel:not(.is-label-style):visible')
    await mainStylePanel.locator('.dsh-geo-label-card').first().locator('select[aria-label="标注字段"]').selectOption('en')
    await waitUntil(page, async () => { const s = await readLayer(page, mainTitle); return { ok: (s.classes[0]?.expression || '').includes('en'), s } }, 'field switched to en')
    const fieldEnShot = await settledBandShots(page, mainTitle, 'field-switched-en')
    await mainStylePanel.locator('.dsh-geo-label-card').first().locator('select[aria-label="标注字段"]').selectOption('label')
    await waitUntil(page, async () => { const s = await readLayer(page, mainTitle); return { ok: (s.classes[0]?.expression || '').includes('label') } }, 'field switched back label')

    const enableSwitch = mainStylePanel.getByRole('switch', { name: '启用标注' })
    await enableSwitch.click()
    await waitUntil(page, async () => { const s = await readLayer(page, mainTitle); return { ok: s.labelsVisible === false && s.specEnabled === false, s } }, 'labels disabled')
    await page.waitForTimeout(1200)
    const offShotBuf = await page.locator('.esri-view').first().screenshot()
    await writePng('labels-toggled-off.png', offShotBuf)
    const offInk = inspectPng(offShotBuf).ink
    await enableSwitch.click()
    await waitUntil(page, async () => { const s = await readLayer(page, mainTitle); return { ok: s.labelsVisible === true && s.specEnabled === true && s.classes[0]?.family === 'KaiTi', s } }, 'labels re-enabled')
    await page.waitForTimeout(2000)
    check('标注字段切换生效、关闭再开启标注后可见性恢复且字体保持楷体',
      fieldEnShot.bands[1].ink > 150 && offInk < 50 && kaiShot.bands[0].ink > 150,
      { fieldEnRow2Ink: fieldEnShot.bands[1].ink, offInk, afterOnKaiTi: (await readLayer(page, mainTitle)).classes[0] })

    const zoomStability = await inSession(page, async ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg)
      const lc0 = () => { const li = l.labelingInfo; if (!li) return null; return Array.isArray(li) ? li[0] : (li.getItemAt ? li.getItemAt(0) : li[0]) }
      let hidden = 0, fontMismatch = 0, samples = 0
      const iv = setInterval(() => { samples++; if (l.labelsVisible === false) hidden++; const fam = lc0()?.symbol?.font?.family; if (fam !== 'KaiTi') fontMismatch++ }, 30)
      const bx = view.center.x, by = view.center.y
      for (let i = 1; i <= 10; i++) {
        view.scale = 700000 * (1 - 0.25 * (i / 10))
        if (i % 3 === 0) view.center = new view.center.constructor({ x: bx + i * 1200, y: by + i * 700, spatialReference: view.spatialReference })
        await new Promise(r => setTimeout(r, 80))
      }
      for (let i = 10; i >= 1; i--) {
        view.scale = 700000 * (1 - 0.25 * (i / 10))
        if (i % 3 === 0) view.center = new view.center.constructor({ x: bx + i * 600, y: by + i * 300, spatialReference: view.spatialReference })
        await new Promise(r => setTimeout(r, 50))
      }
      clearInterval(iv)
      return { hidden, fontMismatch, samples, scale: view.scale }
    }, mainTitle)
    await cleanBasemapAndCenter(page, 116.4, 39.9, 700000)
    const afterZoom = await settledBandShots(page, mainTitle, 'after-zoom-pan')
    check('平移缩放过程中不隐藏标注、不丢字体，缩放后标签仍以所选楷体清晰绘制',
      zoomStability.hidden === 0 && zoomStability.fontMismatch === 0 && afterZoom.bands[0].ink > 150,
      { zoomStability, rowInkAfter: afterZoom.bands.map(b => b.ink) })

    // D. Multi-label-class: real UI "添加标注类", edit ONLY second class font.
    const multiTitle = 'QaFontMultiClass'
    const multiData = {
      type: 'FeatureCollection',
      features: [
        [115.95, 40.05], [116.85, 40.05], [115.95, 39.65], [116.85, 39.65],
      ].map(([x, y], i) => ({ type: 'Feature', properties: { mainLabel: `雅黑主${i + 1}`, subLabel: `楷体副${i + 1}` }, geometry: { type: 'Point', coordinates: [x, y] } })),
    }
    await renderGeoJson(server, 'qa-multi-class.geojson', multiData, {
      id: 'qa-multi-cls', title: multiTitle,
      labeling: labelSpec([{ id: 'multi-1', name: '第一类', field: 'mainLabel', style: baseStyle({ fontFamily: 'Microsoft YaHei', fontSize: 24 }) }]),
    })
    await setLayerVisible(page, mainTitle, false)
    await waitUntil(page, async () => { const s = await readLayer(page, multiTitle); return { ok: s.exists && s.loaded && s.labelsVisible } }, 'multi layer loaded')
    await cleanBasemapAndCenter(page, 116.4, 39.85, 900000)
    await makePointSymbolsTransparent(page, multiTitle)
    await openFontEditor(page, multiTitle, 0)
    await backToLabeling(page)
    const msPanel = page.locator('.dsh-geo-style-panel:not(.is-label-style):visible')
    await msPanel.locator('button.dsh-geo-label-add').click()
    await waitUntil(page, async () => { const s = await readLayer(page, multiTitle); return { ok: s.classes.length === 2, n: s.classes.length } }, 'second label class added via UI')
    const cardsM = msPanel.locator('.dsh-geo-label-card')
    await cardsM.nth(1).locator('select[aria-label="标注字段"]').selectOption('subLabel')
    await page.waitForTimeout(300)
    await openFontEditor(page, multiTitle, 1)
    const subBefore = await page.locator('.dsh-geo-style-panel.is-label-style .dsh-geo-style-sub:visible').innerText()
    const subEditor = page.locator('.dsh-geo-label-style-editor:visible')
    await subEditor.locator('select[aria-label="字体"]').selectOption('KaiTi|normal|normal')
    const setNumberInput = async (locator, val) => {
      await locator.evaluate((el, v) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true }))
      }, val)
    }
    await setNumberInput(subEditor.locator('input[title="字号（points）"]'), 26)
    await setNumberInput(subEditor.locator('.dsh-geo-label-offset-field').nth(1).locator('input'), 65)
    await waitUntil(page, async () => {
      const s = await readLayer(page, multiTitle)
      const c1 = s.classes[0], c2 = s.classes[1]
      return { ok: Boolean(c1 && c2 && c1.family === 'Microsoft YaHei' && c1.size === 24 && c2.family === 'KaiTi' && c2.size === 26 && Math.abs(c2.yoffset - 65) < 0.01 && c2.expression.includes('subLabel')), c1, c2 }
    }, 'second class only font/size/offset updated', 20000)
    await page.waitForTimeout(2800)
    const multiBuf = await page.locator('.esri-view').first().screenshot()
    const multiShotFile = await writePng('multi-class-second-kaiti-first-yahei.png', multiBuf)
    const multiState = await readLayer(page, multiTitle)
    report.scenarios.multiClass = { subBefore, state: multiState, screenshot: multiShotFile, magenta: inspectPng(multiBuf).ink }
    check('第二个（非主）标注类切字体/字号/偏移独立生效，第一类保持微软雅黑且两类同屏显示',
      subBefore.includes(multiTitle) && subBefore.includes('subLabel') && multiState.classes.length === 2 && multiState.classes[0].family === 'Microsoft YaHei' && multiState.classes[1].family === 'KaiTi' && multiState.classes[1].yoffset === 65 && inspectPng(multiBuf).ink > 1500,
      { subBefore, classes: multiState.classes.map(c => ({ family: c.family, size: c.size, yoffset: c.yoffset, expression: c.expression })), magenta: inspectPng(multiBuf).ink })
    await removeViaTool(server, page, 'qa-multi-cls', multiTitle)

    // E. Sparse line font + placement.
    const lineTitle = 'QaFontLines'
    await renderGeoJson(server, 'qa-font-lines.geojson', linesGeoJson(), { id: 'qa-font-lines', title: lineTitle, labeling: labelSpec([{ field: 'name', style: baseStyle({ fontSize: 22, placement: 'above-center' }) }]) })
    await waitUntil(page, async () => { const s = await readLayer(page, lineTitle); return { ok: s.exists && s.loaded } }, 'lines loaded')
    await cleanBasemapAndCenter(page, 116.35, 39.8, 1000000)
    await switchFontViaUi(page, lineTitle, DROPDOWN[4]) // KaiTi
    await waitViewIdle(page, 2800)
    const lineState = await readLayer(page, lineTitle)
    const lineBuf = await page.locator('.esri-view').first().screenshot()
    const lineShot = await writePng('line-kaiti-labels.png', lineBuf)
    const lineInk = inspectPng(lineBuf).ink
    check('线图层切字体后 LabelClass 字体与 above-along 位置生效并真实绘制', lineState.classes[0].family === 'KaiTi' && lineState.classes[0].placement === 'above-along' && lineState.labelsVisible && lineInk > 200, { font: lineState.classes[0], lineInk, lineShot })
    await removeViaTool(server, page, 'qa-font-lines', lineTitle)

    // F. Dense >500 points (1200) sampling where preserved.
    const denseTitle = 'QaFontDense1200'
    await renderGeoJson(server, 'qa-dense-1200.geojson', gridPoints(1200, 116.4, 39.9, 0.8, 0.5), {
      id: 'qa-dense-1200', title: denseTitle,
      labeling: { enabled: true, classes: [{ id: 'd1', name: '密集点', field: 'name', where: 'pop >= 0', style: baseStyle({ fontSize: 17 }) }] },
    })
    await waitUntil(page, async () => { const s = await readLayer(page, denseTitle); return { ok: s.exists && s.loaded && s.labelsVisible && /IN\s*\(/.test(s.classes[0]?.where || ''), w: s.classes[0]?.where } }, '1200 dense sampling active')
    await cleanBasemapAndCenter(page, 116.4, 39.9, 900000)
    await makePointSymbolsTransparent(page, denseTitle)
    await page.waitForTimeout(2500)
    await switchFontViaUi(page, denseTitle, DROPDOWN[5]) // FangSong
    await waitViewIdle(page, 3000)
    const denseState = await readLayer(page, denseTitle)
    const denseShot = await writePng('dense1200-fangsong-labels.png', await page.locator('.esri-view').first().screenshot())
    check('1200 点（>500 阈值）切仿宋后抽样 IN 与用户过滤 pop>=0 均保留且标签真实绘制',
      denseState.classes[0].family === 'FangSong' && /IN\s*\(/.test(denseState.classes[0].where) && denseState.classes[0].where.includes('pop >= 0') && inspectPng(await fs.readFile(denseShot)).ink > 300,
      { wherePrefix: denseState.classes[0].where.slice(0, 100), whereLength: denseState.classes[0].where.length, font: denseState.classes[0], denseShot })
    await removeViaTool(server, page, 'qa-dense-1200', denseTitle)

    // G. Polygon source muted + companion class font sync + visible rendering + UI removal cleanup.
    const polyTitle = 'QaFontPolygon'
    await renderGeoJson(server, 'qa-font-polys.geojson', polygonsGeoJson(), { id: 'qa-font-poly', title: polyTitle, labeling: labelSpec([{ field: 'name', style: baseStyle({ fontSize: 22 }) }]) })
    await waitUntil(page, async () => {
      const s = await readLayer(page, polyTitle)
      return { ok: s.exists && s.loaded && s.companions.some(c => c.labelsVisible && c.classes.length > 0), s }
    }, 'polygon companion active', 60000)
    await cleanBasemapAndCenter(page, 116.29, 39.8, 1200000)
    await page.waitForTimeout(2200)
    await switchFontViaUi(page, polyTitle, DROPDOWN[2]) // SimSun
    await page.waitForTimeout(2800)
    const polyInfo = await inSession(page, ({ view, arg }) => {
      const layers = view.map.layers.toArray()
      const src = layers.find(x => x.title === arg)
      const comps = layers.filter(x => x.title === '__dsh_polygon_labels__')
      const arr = li => !li ? [] : Array.isArray(li) ? li : li.toArray ? li.toArray() : []
      return Promise.all(comps.map(async c => {
        let count = -1
        try { count = (await c.queryObjectIds({ where: '1=1' })).length } catch {}
        return { labelsVisible: c.labelsVisible, visible: c.visible, featureCount: count }
      })).then(info => ({ sourceLabelsVisible: src.labelsVisible, sourceWhere: arr(src.labelingInfo).map(l => l.where), sourceFont: arr(src.labelingInfo)[0]?.symbol?.font?.family, info }))
    }, polyTitle)
    const polyState = await readLayer(page, polyTitle)
    const polyShot = await writePng('polygon-companion-simsun-labels.png', await page.locator('.esri-view').first().screenshot())
    const compFonts = polyState.companions.flatMap(c => c.classes)
    check('面图层切宋体后源面静音（where 1=2 + labelsVisible false），伴随层字体同步且采样点非空、标签真实绘制',
      polyInfo.sourceLabelsVisible === false && polyInfo.sourceWhere.every(w => w === '1=2') && compFonts.length > 0 && compFonts.every(f => f.family === 'SimSun') && polyInfo.info.some(c => c.labelsVisible && c.featureCount > 0) && inspectPng(await fs.readFile(polyShot)).ink > 300,
      { polyInfo, compFontSample: compFonts[0], polyShot })

    // Capture refs, remove polygon through real UI "移除图层" button.
    await inSession(page, ({ view, arg }) => { window.__qaRemovedRefs = view.map.layers.toArray().filter(x => x.title === arg || x.title === '__dsh_polygon_labels__'); }, polyTitle)
    const asideBeforeRemove = page.locator('aside.dsh-geo-side-layers')
    if (!(await asideBeforeRemove.isVisible().catch(() => false))) await page.locator('.dsh-geo-tool-layers').click()
    const polyRow = page.locator('aside.dsh-geo-side-layers .dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: /^QaFontPolygon$/ }) }).first()
    await polyRow.getByRole('button', { name: '移除图层', exact: true }).click()
    await waitUntil(page, async () => {
      const s = await readLayer(page, polyTitle)
      return { ok: !s.exists && s.companionsRawCount === 0, exists: s.exists, comps: s.companionsRawCount }
    }, 'polygon and companion removed via UI')
    const destroyedRefs = await page.evaluate(() => (window.__qaRemovedRefs || []).map(r => Boolean(r.destroyed)))
    check('移除面图层后源图层销毁且伴随标注层全部清理', destroyedRefs.length >= 2 && destroyedRefs.every(Boolean), { destroyedRefs })
    report.scenarios.polygon = { polyInfo, compFontSample: compFonts[0], screenshot: polyShot, removedViaUi: true, destroyedRefs }

    // H. 100k points: consecutive UI font switches YaHei -> SimSun -> KaiTi.
    const bigTitle = 'QaFontBig100k'
    await renderGeoJson(server, 'qa-font-big-100k.geojson', gridPoints(100000, 116.4, 39.9, 1.5, 1.0), {
      id: 'qa-big-100k', title: bigTitle,
      labeling: labelSpec([{ id: 'big-1', field: 'name', style: baseStyle({ fontFamily: 'Arial', fontSize: 17 }) }]),
    })
    await waitUntil(page, async () => { const s = await readLayer(page, bigTitle); return { ok: s.exists && s.loaded && s.labelsVisible && /IN\s*\(/.test(s.classes[0]?.where || ''), where: s.classes[0]?.where } }, '100k initial sampling', 90000)
    await cleanBasemapAndCenter(page, 116.4, 39.9, 800000)
    await page.waitForTimeout(6000)
    await openFontEditor(page, bigTitle, 0)
    await instrumentQueries(page, bigTitle)
    await inSession(page, ({ view, arg }) => { const l = view.map.layers.toArray().find(x => x.title === arg); l.renderer.__qaRendererUid = 'renderer-100k'; }, bigTitle)
    for (let attempt = 0; attempt < 5; attempt++) {
      const a = await readQueries(page, bigTitle)
      await page.waitForTimeout(2000)
      const b = await readQueries(page, bigTitle)
      const delta = Object.fromEntries(Object.keys(a).map(k => [k, (b[k] || 0) - (a[k] || 0)]))
      if (Object.values(delta).every(v => v === 0)) break
      await page.waitForTimeout(2500)
    }

    const runSequence = async (sequence, tag) => {
      const q0 = await readQueries(page, bigTitle)
      await startMonitor(page, bigTitle)
      const steps = []
      for (const label of sequence) {
        const opt = DROPDOWN.find(o => o.label === label)
        const t0 = Date.now()
        await page.locator('.dsh-geo-label-style-editor select[aria-label="字体"]:visible').selectOption(opt.value)
        await waitUntil(page, async () => { const s = await readLayer(page, bigTitle); const f = s.classes[0]; return { ok: Boolean(f && f.family === opt.family && f.weight === opt.weight && f.style === opt.style && /IN\s*\(/.test(f.where)), f } }, `${tag} ${label}`, 30000)
        steps.push({ label, applyMs: Date.now() - t0 })
        await page.waitForTimeout(450)
      }
      await page.waitForTimeout(3500)
      const perf = await stopMonitor(page)
      const q1 = await readQueries(page, bigTitle)
      const st = await readLayer(page, bigTitle)
      const shot = await writePng(`big100k-${tag}.png`, await page.locator('.esri-view').first().screenshot())
      const qDelta = Object.fromEntries(Object.keys(q0).map(k => [k, (q1[k] || 0) - (q0[k] || 0)]))
      const uidSame = await inSession(page, ({ view, arg }) => view.map.layers.toArray().find(x => x.title === arg)?.renderer?.__qaRendererUid, bigTitle)
      const inCount = (st.classes[0].where.match(/\d+/g) || []).length
      const result = { steps, perf, qDelta, finalFont: st.classes[0], labelsVisible: st.labelsVisible, rendererUidSame: uidSame === 'renderer-100k', inWhereNumbers: inCount, ink: inspectPng(await fs.readFile(shot)).ink, shot }
      report.scenarios[`big100k-${tag}`] = result
      check(`10 万点连续切换 ${sequence.join('→')}（${tag}）：IN 抽样不破坏、无空间重查询、renderer 不变、标签非空且无秒级卡死`,
        result.finalFont.family === DROPDOWN.find(o => o.label === sequence[sequence.length - 1]).family && /IN\s*\(/.test(result.finalFont.where) && result.labelsVisible && result.rendererUidSame && Object.values(qDelta).every(v => v === 0) && result.ink > 200 && perf.maxLongTaskMs < 1000,
        { perf, qDelta, finalFamily: result.finalFont.family, whereLength: result.finalFont.where.length, ink: result.ink, steps })
      return result
    }
    const seq3 = ['微软雅黑 Regular', '宋体 Regular', '楷体 Regular']
    await runSequence(seq3, 'cold-three-fonts')
    await runSequence(seq3, 'warm-three-fonts')

    // Remove 100k before 3D.
    await removeViaTool(server, page, 'qa-big-100k', bigTitle)

    // Restore main point layer alone at center, switch through real UI to 3D SceneView.
    await setLayerVisible(page, mainTitle, true)
    await cleanBasemapAndCenter(page, 116.4, 39.9, 700000)
    await switchFontViaUi(page, mainTitle, DROPDOWN[4]) // KaiTi normal in 2D before promotion
    await page.locator('.dsh-geo-tool-viewmode').click()
    // NOTE: Round 2 因旧选择器 hasText 匹配按钮正文（正文只有 "3D"，提示在 title 属性）超时；
    // 此处静态修正为 title 选择器，但受两轮测试纪律约束未再执行浏览器回归验证。
    await page.locator('.dsh-geo-viewmode-menu button.dsh-geo-menu-item[title="强制三维 SceneView"]').click()
    await waitUntil(page, async () => {
      const v = await inSession(page, ({ view, session }) => ({ type: view.type, destroyed: view.destroyed, w: view.width, h: view.height }), null).catch(() => null)
      const s = await readLayer(page, mainTitle)
      return { ok: v?.type === 'scene' && s.loaded && s.labelsVisible && s.classes[0]?.type === 'label-3d', v, cls: s.classes[0] }
    }, 'real SceneView created with LabelSymbol3D layers', 60000)
    await inSession(page, async ({ view, session }) => {
      try { view.animation?.cancel?.() } catch {}
      try { session.setBasemap(null, null) } catch {}
      const sr = view.spatialReference
      const merc = !(sr && (sr.wkid === 4326 || sr.wkid === 4269))
      const x = merc ? (116.4 * 20037508.34) / 180 : 116.4
      const y = merc ? (Math.log(Math.tan(((90 + 39.9) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180) : 39.9
      const target = new view.center.constructor({ x, y, spatialReference: sr })
      try { await view.goTo({ center: target, zoom: 10 }, { animate: false }) } catch { view.center = target; view.zoom = 10 }
      await new Promise(r => setTimeout(r, 1200))
      const s = view.toScreen(target)
      return { screenOffset: [s.x - view.width / 2, s.y - view.height / 2] }
    }, null)
    await openFontEditor(page, mainTitle, 0)
    const sceneResults = []
    for (const opt of [DROPDOWN[4], DROPDOWN[0 + 1], DROPDOWN[11]]) { // KaiTi, YaHei Bold, Times Italic
      await switchFontViaUi(page, mainTitle, opt)
      await page.waitForTimeout(2800)
      const st = await readLayer(page, mainTitle)
      const f = st.classes[0]
      const shotFile = await writePng(`scene3d-${opt.family.replace(/\s+/g, '-')}-${opt.weight}-${opt.style}.png`, await page.locator('.esri-view').first().screenshot())
      const ink = inspectPng(await fs.readFile(shotFile)).ink
      sceneResults.push({ option: opt.label, symbolType: f.type, font: { family: f.family, weight: f.weight, style: f.style }, ink, shotFile })
    }
    check('3D SceneView 真实 LabelSymbol3D 透传 family/weight/style（楷体常规、雅黑粗体、Times 斜体）并绘制标签',
      sceneResults.every(r => r.symbolType === 'label-3d' && r.font.family === DROPDOWN.find(o => o.label === r.option).family && r.font.weight === DROPDOWN.find(o => o.label === r.option).weight && r.font.style === DROPDOWN.find(o => o.label === r.option).style && r.ink > 200),
      sceneResults)

    // Switch back to 2D through real UI and confirm 2D font path restored on same layer.
    await page.locator('.dsh-geo-tool-viewmode').click()
    await page.locator('.dsh-geo-viewmode-menu button.dsh-geo-menu-item[title="强制二维 MapView"]').click()
    await waitUntil(page, async () => {
      const v = await inSession(page, ({ view }) => ({ type: view.type }), null).catch(() => null)
      const s = await readLayer(page, mainTitle)
      return { ok: v?.type === '2d' && s.loaded && s.classes[0]?.type === 'text' && s.classes[0]?.family === 'Times New Roman' && s.classes[0]?.style === 'italic', v, f: s.classes[0] }
    }, 'returned to real MapView 2D labels', 60000)
    report.scenarios.scene3d = { results: sceneResults, backTo2D: (await readLayer(page, mainTitle)).classes[0] }

    check('主测试页全程 pageErrors === 0 且无字体 404、PBF、外网 CDN 字体请求',
      report.pageErrors.length === 0 && report.fontHttpErrors.length === 0 && report.fontPbfRequests.length === 0 && report.externalFontRequests.length === 0,
      { pageErrors: report.pageErrors, fontHttpErrors: report.fontHttpErrors, fontPbf: report.fontPbfRequests, externalFont: report.externalFontRequests })
    await context.close().catch(() => {})

    // I. Simulate deployment missing SimSun woff2 on a clean browser context (no file deletion).
    const missingCtx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
    await missingCtx.route('**/dsh-geo/fonts/woff2/simsun-regular.woff2', route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'simulated missing untracked woff2' }))
    const mp = await missingCtx.newPage()
    const simReport = { pageErrors: [], consoleErrors: [], simulated404Requests: [] }
    mp.on('pageerror', e => simReport.pageErrors.push(String(e?.message || e)))
    mp.on('console', m => { if (m.type() === 'error') simReport.consoleErrors.push(m.text().slice(0, 300)) })
    mp.on('request', req => { if (req.url().endsWith('/simsun-regular.woff2')) simReport.simulated404Requests.push(req.url()) })
    await mp.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await mp.waitForSelector('.esri-view', { timeout: 60000 })
    await mp.waitForTimeout(5000)
    await cleanBasemapAndCenter(mp, 116.4, 39.9, 700000)
    const simTitle = 'MissingSimSunWoff2'
    await renderGeoJson(server, 'missing-simsun-font.geojson', fontRowsGeoJson(), {
      id: 'qa-missing-simsun', title: simTitle,
      labeling: labelSpec([{ field: 'label', style: baseStyle({ fontFamily: 'SimSun' }) }]),
    })
    await waitUntil(mp, async () => { const s = await readLayer(mp, simTitle); return { ok: s.exists && s.loaded && s.labelsVisible && s.classes[0]?.family === 'SimSun', s } }, 'SimSun layer ready with simulated 404', 60000)
    await makePointSymbolsTransparent(mp, simTitle)
    await cleanBasemapAndCenter(mp, 116.4, 39.9, 700000)
    const missShot = await settledBandShots(mp, simTitle, 'simulated-missing-simsun')
    simReport.rows = missShot.bands.map(b => ({ ink: b.ink, bboxW: b.bbox?.w || 0, file: b.file }))
    simReport.combinedFile = missShot.combinedFile
    simReport.baselineSimSunControlRows = simsun.rows.map(r => ({ ink: r.ink, bboxW: r.bboxW }))
    report.scenarios.missingWoff2Simulation = simReport
    check('缺失未入库 woff2 场景已完成模拟 404 并采集对比证据（具体影响见报告数值与截图）',
      simReport.simulated404Requests.length >= 1,
      { requests404: simReport.simulated404Requests.length, rows: simReport.rows.map(r => r.ink), control: simReport.baselineSimSunControlRows, pageErrors: simReport.pageErrors, consoleErrors: simReport.consoleErrors.slice(0, 5), file: simReport.combinedFile })
    await missingCtx.close().catch(() => {})
  } catch (err) {
    check('独立 QA 脚本未发生未捕获异常', false, String(err?.stack || err).slice(0, 2500))
  } finally {
    report.summary = { total: report.checks.length, passed: report.checks.filter(c => c.pass).length, failed: report.checks.filter(c => !c.pass).length }
    report.artifacts = (await fs.readdir(ART)).filter(f => /\.(png|json)$/.test(f)).map(f => path.join(ART, f))
    await fs.writeFile(path.join(ART, 'independent-report.json'), JSON.stringify(report, null, 2))
    console.log('INDEPENDENT_FONT_QA_SUMMARY', JSON.stringify(report.summary))
    if (browser) await browser.close().catch(() => {})
    if (server) { await server.close().catch(() => {}); await fs.rm(server.root, { recursive: true, force: true }).catch(() => {}) }
  }
  if (report.summary.failed > 0) process.exitCode = 1
}

main().catch(err => { console.error(err); process.exitCode = 2 })
