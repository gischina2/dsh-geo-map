/**
 * 独立 QA 回归：大数据量标注性能 + 图层/标注状态正确性（真实 Playwright Chromium + SwiftShader WebGL）。
 *
 * 用法（在仓库根目录执行）：
 *   node test/label-perf.qa.mjs                 # 默认跑 smoke（6k 点 + 6k 线）
 *   QA_SUITE=point100k node test/label-perf.qa.mjs
 *   QA_SUITE=line100k  node test/label-perf.qa.mjs
 *   QA_SUITE=poly100k  node test/label-perf.qa.mjs
 *   QA_SUITE=point200k node test/label-perf.qa.mjs
 *   QA_SUITE=line200k  node test/label-perf.qa.mjs
 *   QA_SUITE=edge      node test/label-perf.qa.mjs
 */
import { createRequire } from 'node:module'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { startQaServer } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')

const here = path.dirname(fileURLToPath(import.meta.url))
const ARTIFACT_DIR = path.join(here, '.qa-artifacts', 'label-perf')
const CHROME_PATH = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe'
const SUITE = process.env.QA_SUITE || 'smoke'

await fs.mkdir(ARTIFACT_DIR, { recursive: true })

function makeGeoJson(kind, count, opts = {}) {
  const features = new Array(count)
  const cx = opts.cx ?? 115.5
  const cy = opts.cy ?? 35.75
  const spanW = opts.spanW ?? (kind === 'polygon' ? 2.4 : kind === 'line' ? null : 5.0)
  const spanH = opts.spanH ?? (kind === 'polygon' ? 1.8 : kind === 'line' ? null : 3.5)
  let wEff = spanW, hEff = spanH
  if (kind === 'line' && spanW === null) {
    // 固定地面间距约 300m（Web Mercator x/y），使 6k 与 100k 在线视图下都有约 380 个线中心在视野内
    wEff = 0.0027 * Math.ceil(Math.sqrt(count * (0.0027 / 0.00215)))
    hEff = 0.00215 * Math.ceil(count / Math.ceil(Math.sqrt(count * (0.0027 / 0.00215))))
  }
  const aspect = wEff / hEff
  const cols = Math.ceil(Math.sqrt(count * aspect))
  const rows = Math.ceil(count / cols)
  const dx = wEff / cols
  const dy = hEff / rows
  for (let i = 0; i < count; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    // 在格内做确定性抖动，避免完全对齐网格导致采样偏差
    const jx = (((i * 73) % 101) / 101 - 0.5) * dx * 0.5
    const jy = (((i * 97) % 103) / 103 - 0.5) * dy * 0.5
    const x = cx - wEff / 2 + (col + 0.5) * dx + jx
    const y = cy - hEff / 2 + (row + 0.5) * dy + jy
    const props = {
      name: kind === 'line' ? `R${(i % 89) + 1}` : `${kind === 'point' ? 'PT' : 'PG'}_${i}`,
      label2: `ALT${(i % 10000).toString().padStart(4, '0')}`,
      pop: ((i * 7919) % 9999) + 1,
      cat: ['A', 'B', 'C', 'D'][i % 4],
    }
    if (kind === 'point') {
      features[i] = { type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [Number(x.toFixed(6)), Number(y.toFixed(6))] } }
    } else if (kind === 'line') {
      const lx = dx * 0.95
      const coords = []
      for (let k = 0; k < 5; k++) {
        coords.push([Number((x - lx / 2 + (k / 4) * lx).toFixed(6)), Number((y + Math.sin(i * 0.7 + k) * dy * 0.12).toFixed(6))])
      }
      features[i] = { type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } }
    } else {
      // 交替构造凹多边形（L 形）与带洞多边形（外环 CCW、内洞 CW）
      const s = Math.min(dx, dy) * 0.62
      const half = s / 2
      let rings
      if (i % 2 === 0) {
        const outer = [
          [x - half, y - half], [x + half, y - half], [x + half, y + half],
          [x - half, y + half], [x - half, y - half],
        ].map(p => [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))])
        // 确保 CCW
        const hole = [
          [x - half * 0.35, y - half * 0.35], [x - half * 0.35, y + half * 0.35],
          [x + half * 0.35, y + half * 0.35], [x + half * 0.35, y - half * 0.35],
          [x - half * 0.35, y - half * 0.35],
        ].map(p => [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))])
        rings = [outer, hole]
      } else {
        const lShape = [
          [-1, -1], [1, -1], [1, -0.2], [-0.2, -0.2], [-0.2, 1], [-1, 1], [-1, -1],
        ].map(([px, py]) => [Number((x + px * half).toFixed(6)), Number((y + py * half).toFixed(6))])
        rings = [lShape]
      }
      features[i] = { type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: rings } }
    }
  }
  return { type: 'FeatureCollection', features }
}

function countMagentaPixels(pngBuffer) {
  const png = PNG.sync.read(pngBuffer)
  let count = 0
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i] > 200 && png.data[i + 2] > 200 && png.data[i + 1] < 90) count++
  }
  return count
}

function lonLatToViewCoord(lon, lat, sr) {
  if (sr && (sr.wkid === 4326 || sr.wkid === 4269)) return [lon, lat]
  const x = (lon * 20037508.34) / 180
  const latClamped = Math.max(-85.05, Math.min(85.05, lat))
  const y = (Math.log(Math.tan(((90 + latClamped) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180)
  return [x, y]
}

async function viewEval(page, fn, arg) {
  return page.evaluate(
    async ({ fnStr, a }) => {
      const runner = new Function('arg', `return (${fnStr})(arg)`)
      const el = document.querySelector('.esri-view') || document.querySelector('.dsh-geo-map')
      if (!el) return { __error: 'no .esri-view' }
      const k = Object.keys(el).find(x => x.startsWith('__reactFiber'))
      let f = el[k]
      while (f && !(f.type && f.type.name === 'MapPanel')) f = f.return
      if (!f) return { __error: 'MapPanel fiber not found' }
      let h = f.memoizedState
      let sess = null
      while (h) {
        if (h.memoizedState && h.memoizedState.current && h.memoizedState.current.view) {
          sess = h.memoizedState.current
          break
        }
        h = h.next
      }
      if (!sess?.view) return { __error: 'view not found in MapPanel hooks' }
      return runner({ view: sess.view, session: sess, arg: a })
    },
    { fnStr: fn.toString(), a: arg },
  )
}

async function startMonitor(page, key) {
  await page.evaluate(k => {
    window.__qaMonitors = window.__qaMonitors || {}
    const mon = { longTasks: [], maxGap: 0, frames: 0, stopped: false, lastTs: performance.now(), start: performance.now() }
    window.__qaMonitors[k] = mon
    try {
      const obs = new PerformanceObserver(list => {
        for (const e of list.getEntries()) mon.longTasks.push({ d: Math.round(e.duration), t: Math.round(e.startTime) })
      })
      obs.observe({ entryTypes: ['longtask'] })
      mon.obs = obs
    } catch {}
    const loop = ts => {
      if (mon.stopped) return
      const gap = ts - mon.lastTs
      mon.lastTs = ts
      mon.frames++
      if (gap > mon.maxGap) mon.maxGap = gap
      mon.raf = requestAnimationFrame(loop)
    }
    mon.raf = requestAnimationFrame(loop)
  }, key)
}

async function stopMonitor(page, key) {
  return page.evaluate(k => {
    const mon = window.__qaMonitors?.[k]
    if (!mon) return null
    mon.stopped = true
    cancelAnimationFrame(mon.raf)
    try { mon.obs?.disconnect() } catch {}
    const wallMs = Math.round(performance.now() - mon.start)
    const ds = mon.longTasks.map(x => x.d)
    return {
      maxLongTaskMs: ds.length ? Math.max(...ds) : 0,
      longTaskCount: ds.length,
      longTaskTotalMs: ds.reduce((a, b) => a + b, 0),
      longTaskList: mon.longTasks.slice(0, 20),
      maxFrameGapMs: Math.round(mon.maxGap),
      frames: mon.frames,
      monitorWallMs: wallMs,
    }
  }, key)
}

async function closeAllDialogs(page) {
  for (let i = 0; i < 5; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if ((await mask.count()) === 0) break
    const closeBtn = mask.last().locator('.dsh-geo-dialog-close:visible, .dsh-geo-basemap-dialog-close:visible').first()
    if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {})
    else await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(250)
  }
}

function createContext(tag) {
  const checks = []
  return {
    checks,
    check(name, pass, detail = null) {
      const item = { name, pass: Boolean(pass), detail }
      checks.push(item)
      console.log(`${item.pass ? 'PASS' : 'FAIL'} [${tag}] ${name}${detail !== null ? ' :: ' + JSON.stringify(detail) : ''}`)
      return item.pass
    },
  }
}

async function addLayerViaUi(page, server, { id, title, filename, labeling }) {
  await closeAllDialogs(page)
  await page.locator('.dsh-geo-tool-add-json').click({ timeout: 15000 })
  const dlg = page.locator('.dsh-geo-dialog').last()
  await dlg.locator('textarea').waitFor({ state: 'visible', timeout: 15000 })
  const desc = {
    id,
    title,
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${server.base}/fixtures/${filename}` },
    ...(labeling ? { labeling } : {}),
  }
  await dlg.locator('textarea').fill(JSON.stringify(desc))
  await dlg.locator('button.dsh-geo-btn-primary').last().click()
  await page.waitForTimeout(500)
  await closeAllDialogs(page)
}

async function waitLayerLoaded(page, title, timeoutMs = 120000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const info = await viewEval(page, ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg)
      return l ? { loaded: l.loaded, geom: l.geometryType, destroyed: l.destroyed } : null
    }, title)
    if (info && info.loaded && info.geom) {
      // 等首帧绘制与自动定位稳定
      await page.waitForTimeout(3500)
      return Date.now() - start
    }
    await page.waitForTimeout(400)
  }
  throw new Error(`Layer load timeout: ${title}`)
}

async function setExplicitView(page, centerLonLat, scale) {
  return viewEval(page, async ({ view, arg }) => {
    const lon = arg.lon, lat = arg.lat, sr = view.spatialReference
    let x = lon, y = lat
    if (!sr || (sr.wkid !== 4326 && sr.wkid !== 4269)) {
      x = (lon * 20037508.34) / 180
      y = (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180)
    }
    const Pt = view.center.constructor
    const Ext = view.extent.constructor
    // 直接赋值 center + scale（同步无动画，不会被旧 goTo/pendingZoom 竞争覆盖），再赋 extent 确保比例尺一致
    view.center = new Pt({ x, y, spatialReference: sr })
    view.scale = arg.scale
    const halfW = (view.width || 1400) * (view.scale * 0.0002645833) / 2
    const halfH = (view.height || 870) * (view.scale * 0.0002645833) / 2
    void halfW; void halfH
    view.extent = new Ext({ xmin: x - (view.extent.width / 2), ymin: y - (view.extent.height / 2), xmax: x + (view.extent.width / 2), ymax: y + (view.extent.height / 2), spatialReference: sr })
    await new Promise(r => setTimeout(r, 300))
    return { cx: view.center.x, cy: view.center.y, scale: view.scale, ext: { xmin: view.extent.xmin, ymin: view.extent.ymin, xmax: view.extent.xmax, ymax: view.extent.ymax } }
  }, { lon: centerLonLat[0], lat: centerLonLat[1], scale }).then(async r => {
    await page.waitForTimeout(1200)
    return r
  })
}

async function openStylePanelForLayer(page, title) {
  await closeAllDialogs(page)
  // 若已在标注样式子页，先返回标注列表
  const back = page.locator('button[aria-label="返回标注要素"]:visible')
  if (await back.count()) await back.first().click().catch(() => {})
  const panel = page.locator('.dsh-geo-side-layers')
  if ((await panel.count()) && (await panel.getAttribute('hidden')) !== null) {
    await page.locator('.dsh-geo-tool-layers').click()
    await page.waitForTimeout(400)
  }
  const row = page.locator('.dsh-geo-layer-item').filter({
    has: page.locator('.dsh-geo-layer-title').filter({ hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }),
  }).first()
  await row.scrollIntoViewIfNeeded()
  await row.getByRole('button', { name: '图层样式' }).click()
  await page.locator('.dsh-geo-style-panel').waitFor({ state: 'visible', timeout: 15000 })
  const secHead = page.locator('.dsh-geo-label-section .dsh-geo-style-section-head')
  if ((await secHead.count()) && (await secHead.getAttribute('aria-expanded')) !== 'true') await secHead.click()
  await page.waitForTimeout(300)
  return row
}

async function wrapQueryCounters(page, title) {
  return viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    if (!l) return { ok: false, error: 'layer not found' }
    if (!l.renderer.__qaRefToken) l.renderer.__qaRefToken = 'rt-' + Math.random().toString(36).slice(2)
    if (l.__qaCountersWrapped) {
      l.__qaCounts = { qf: 0, qfGeom: 0, qoids: 0, qcount: 0 }
      return { ok: true, reset: true }
    }
    const counts = { qf: 0, qfGeom: 0, qoids: 0, qcount: 0 }
    l.__qaCounts = counts
    const wrap = (name, key, isGeom) => {
      const orig = l[name]
      if (typeof orig !== 'function') return
      l[name] = function (...args) {
        counts[key]++
        if (isGeom && args[0]?.geometry) counts.qfGeom++
        return orig.apply(this, args)
      }
    }
    wrap('queryFeatures', 'qf', true)
    wrap('queryObjectIds', 'qoids', false)
    wrap('queryFeatureCount', 'qcount', false)
    l.__qaCountersWrapped = true
    return { ok: true }
  }, title)
}

async function readCounters(page, title) {
  return viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    return l?.__qaCounts ? { ...l.__qaCounts } : null
  }, title)
}

async function readLayerLabelState(page, title) {
  return viewEval(page, async ({ view, arg }) => {
    const layers = view.map.layers.toArray()
    const l = layers.find(x => x.title === arg)
    if (!l) return { exists: false }
    const classes = Array.isArray(l.labelingInfo) ? l.labelingInfo : (l.labelingInfo?.toArray?.() ?? [])
    const clsInfo = classes.map(lc => {
      const w = typeof lc.where === 'string' ? lc.where : ''
      const m = /IN\s*\(([^)]*)\)/i.exec(w)
      const ids = m && m[1].trim() ? m[1].split(',').map(s => Number(s.trim())).filter(Number.isFinite) : []
      const sym = lc.symbol
      const col = sym?.color?.toArray ? sym.color.toArray() : sym?.color
      return {
        name: lc.name,
        where: w || null,
        oidCount: ids.length,
        inClauseCount: (w.match(/IN\s*\(/gi) || []).length,
        oids: ids,
        fontSize: sym?.font?.size ?? sym?.size ?? null,
        color: Array.isArray(col) ? col.slice(0, 4) : col ?? null,
        xoffset: sym?.xoffset ?? null,
        yoffset: sym?.yoffset ?? null,
        labelPlacement: lc.labelPlacement ?? null,
        minScale: lc.minScale ?? null,
        maxScale: lc.maxScale ?? null,
        deconflictionStrategy: lc.deconflictionStrategy ?? null,
        labelExpression: lc.labelExpressionInfo?.expression ?? null,
      }
    })
    const comps = layers.filter(x => x.title === '__dsh_polygon_labels__')
    const compStates = []
    for (const c of comps) {
      let featureCount = -1
      try {
        const ids = await c.queryObjectIds({ where: '1=1' })
        featureCount = Array.isArray(ids) ? ids.length : -2
      } catch { featureCount = -3 }
      const cc = Array.isArray(c.labelingInfo) ? c.labelingInfo : []
      compStates.push({
        uid: c.uid,
        visible: c.visible,
        labelsVisible: c.labelsVisible,
        inMap: view.map.layers.includes(c),
        aboveSource: view.map.layers.indexOf(c) > view.map.layers.indexOf(l),
        featureCount,
        classes: cc.map(lc => ({
          where: lc.where || null,
          fontSize: lc.symbol?.font?.size ?? lc.symbol?.size ?? null,
          color: lc.symbol?.color?.toArray ? lc.symbol.color.toArray() : null,
          labelPlacement: lc.labelPlacement ?? null,
        })),
      })
    }
    return {
      exists: true,
      mapLayerCount: view.map.layers.length,
      companionTotal: comps.length,
      layerUid: l.uid,
      geometryType: l.geometryType,
      objectIdField: l.objectIdField,
      loaded: l.loaded,
      labelsVisible: l.labelsVisible,
      resumeFlag: l.__dshResumeLabels ?? null,
      specEnabled: l.__dshLabelSpecEnabled ?? null,
      holding: Boolean(l.__dshDenseHolding),
      definitionExpression: l.definitionExpression ?? null,
      rendererUid: l.renderer?.__qaRefToken ?? null,
      classCount: classes.length,
      classes: clsInfo,
      companions: compStates,
      extent: view.extent ? { xmin: view.extent.xmin, ymin: view.extent.ymin, xmax: view.extent.xmax, ymax: view.extent.ymax, wkid: view.extent.spatialReference?.wkid } : null,
      scale: view.scale,
      stationary: view.stationary,
      interacting: view.interacting,
    }
  }, title)
}

async function queryFeaturesByOids(page, title, oids, fieldNames) {
  if (!oids || oids.length === 0) return { fetched: 0, requested: 0, insideCount: 0, passFilterCount: -1, values: [] }
  return viewEval(page, async ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    if (!l) return { error: 'layer missing' }
    const unique = [...new Set(arg.oids)]
    let features = []
    for (let i = 0; i < unique.length; i += 100) {
      try {
        const r = await l.queryFeatures({
          objectIds: unique.slice(i, i + 100),
          outFields: [l.objectIdField, ...arg.fields],
          returnGeometry: true,
          outSpatialReference: view.spatialReference,
        })
        features = features.concat(r?.features ?? [])
      } catch (err) {
        return { error: String(err?.message ?? err) }
      }
    }
    const e = view.extent
    let insideCount = 0
    let passFilterCount = 0
    const samples = []
    for (const f of features) {
      const g = f.geometry
      let cx = null, cy = null
      if (g) {
        if (typeof g.x === 'number' && typeof g.y === 'number') { cx = g.x; cy = g.y }
        else if (g.centroid && Number.isFinite(g.centroid.x)) { cx = g.centroid.x; cy = g.centroid.y }
        else if (g.extent?.center) { cx = g.extent.center.x; cy = g.extent.center.y }
      }
      const inside = cx !== null && e && cx >= e.xmin && cx <= e.xmax && cy >= e.ymin && cy <= e.ymax
      if (inside) insideCount++
      const a = f.attributes || {}
      const pass = Number(a.pop) > 5000
      if (pass) passFilterCount++
      if (samples.length < 5) samples.push({ oid: a[l.objectIdField], cx, cy, inside, name: a.name, pop: a.pop, cat: a.cat })
    }
    return {
      fetched: features.length,
      requested: unique.length,
      insideCount,
      insideRatio: unique.length ? insideCount / unique.length : 0,
      passFilterCount,
      samples,
    }
  }, { title, oids, fields: fieldNames })
}

async function mapPixelStats(page, tag, saveName) {
  const mapLoc = page.locator('.esri-view').first()
  const buf = await mapLoc.screenshot({ timeout: 30000 })
  if (saveName) await fs.writeFile(path.join(ARTIFACT_DIR, saveName), buf)
  void tag
  return { magenta: countMagentaPixels(buf), bytes: buf.length, buf }
}

async function setNativeInputValue(page, selector, value) {
  await page.locator(selector).first().waitFor({ state: 'visible', timeout: 15000 })
  await page.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel)
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(el, val)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }, { sel: selector, val: value })
}

async function setFilterValue(page, value) {
  const picker = page.locator('.dsh-geo-label-card-body button.dsh-geo-label-picker').first()
  // 展开过滤器（若尚未展开 input）
  if ((await page.locator('input[aria-label="标注过滤器"]').count()) === 0) {
    await picker.click()
    await page.locator('input[aria-label="标注过滤器"]').waitFor({ state: 'visible' })
  }
  await page.locator('input[aria-label="标注过滤器"]').first().fill(value)
}

async function waitForCondition(page, fn, timeoutMs = 20000, intervalMs = 400, label = 'condition') {
  const start = Date.now()
  let last = null
  while (Date.now() - start < timeoutMs) {
    last = await fn()
    if (last && last.ok) return last
    await page.waitForTimeout(intervalMs)
  }
  return last || { ok: false, timeoutLabel: label }
}

async function setSampledMagentaStyle(page, ctx, prefix) {
  await page.locator('.dsh-geo-label-card-body button.dsh-geo-label-picker').nth(1).click()
  await page.locator('.dsh-geo-label-style-editor').waitFor({ state: 'visible' })
  await setNativeInputValue(page, '.dsh-geo-label-style-editor input[title="字号（points）"]', '15')
  await page.locator('.dsh-geo-label-style-editor input[type="color"][aria-label="文字颜色"]').fill('#ff00ff')
  const haloSwitch = page.locator('.dsh-geo-label-style-editor button[role="switch"][aria-label="晕圈"]')
  if ((await haloSwitch.getAttribute('aria-checked')) === 'true') await haloSwitch.click()
  await page.waitForTimeout(800)
  // 返回标注类列表
  await page.locator('button[aria-label="返回标注要素"]').first().click()
  await page.waitForTimeout(400)
  void ctx
  void prefix
}

/**
 * 大图层完整流程（10 万 / 20 万，点 / 线 / 面）。
 */
async function runBigLayerSuite(browser, server, cfg) {
  const { tag, kind, count, title } = cfg
  const ctx = createContext(tag)
  const report = { tag, kind, count, steps: {}, checks: ctx.checks, pageErrors: [], consoleErrors: [] }
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(120000)
  page.on('pageerror', err => report.pageErrors.push(String(err?.message ?? err)))
  page.on('console', msg => {
    if (msg.type() === 'error') report.consoleErrors.push(msg.text().slice(0, 400))
  })

  try {
    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(4000)
    await closeAllDialogs(page)
    const filename = `${tag}.geojson`
    await fs.writeFile(path.join(server.workspaceDir, filename), JSON.stringify(makeGeoJson(kind, count)))
    const tAdd0 = Date.now()
    await addLayerViaUi(page, server, { id: tag, title, filename })
    const loadMs = await waitLayerLoaded(page, title)
    report.steps.layerLoadMs = loadMs + (Date.now() - tAdd0) * 0
    const mapBaseLayers = await viewEval(page, ({ view }) => view.map.layers.length)

    // 设置视野，确保视野内有数万要素
    const viewScale = kind === 'polygon' ? 220000 : kind === 'line' ? 20000 : 500000
    const centerLonLat = [115.5, 35.75]
    await setExplicitView(page, centerLonLat, viewScale)
    await wrapQueryCounters(page, title)
    const inViewCount = await viewEval(page, async ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg)
      const c = await l.queryFeatureCount({ geometry: view.extent })
      return { inViewCount: c, extent: { xmin: view.extent.xmin, ymin: view.extent.ymin, xmax: view.extent.xmax, ymax: view.extent.ymax }, scale: view.scale }
    }, title)
    report.steps.initialView = inViewCount
    const minInView = count <= 10000 ? (kind === 'line' ? 200 : 150) : (kind === 'line' ? 300 : 3000)
    ctx.check(`视野内要素充足（>${minInView}），非空视野假通过`, inViewCount.inViewCount >= minInView, inViewCount)

    await openStylePanelForLayer(page, title)
    const beforeState = await readLayerLabelState(page, title)
    ctx.check('初始未开启标注', beforeState.labelsVisible === false && beforeState.classCount === 0, { labelsVisible: beforeState.labelsVisible, classCount: beforeState.classCount })
    const oidField = beforeState.objectIdField
    report.oidField = oidField

    // 1. UI 开启标注
    const sw = page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]')
    await sw.scrollIntoViewIfNeeded()
    await startMonitor(page, `${tag}-enable`)
    const e0 = Date.now()
    await sw.click({ timeout: 60000 })
    const enableClickWall = Date.now() - e0
    await page.waitForTimeout(5000)
    const enablePerf = await stopMonitor(page, `${tag}-enable`)
    const enableState = await readLayerLabelState(page, title)
    report.steps.enable = { clickWallMs: enableClickWall, perf: enablePerf, state: enableState }
    ctx.check('开启标注 maxLongTask < 500ms', enablePerf.maxLongTaskMs < 500, { perf: enablePerf, clickWallMs: enableClickWall })

    // 选择字段 name（真实文字字段）
    await startMonitor(page, `${tag}-field`)
    await page.locator('.dsh-geo-label-select[aria-label="标注字段"]').first().selectOption('name')
    await page.waitForTimeout(3500)
    const fieldPerf = await stopMonitor(page, `${tag}-field`)
    const fieldState = await readLayerLabelState(page, title)
    report.steps.selectField = { perf: fieldPerf, state: fieldState }
    ctx.check('选择字段 maxLongTask < 500ms', fieldPerf.maxLongTaskMs < 500, { perf: fieldPerf })
    ctx.check('标注表达式切换为 $feature.name 且开启可见', fieldState.labelsVisible === true || (kind === 'polygon' && fieldState.companions.some(c => c.labelsVisible)), { labelsVisible: fieldState.labelsVisible, expr: fieldState.classes[0]?.labelExpression, companionLabels: fieldState.companions.map(c => c.labelsVisible) })

    if (kind === 'point' || kind === 'line') {
      const budget = kind === 'point' ? 160 : 200
      const st = fieldState
      const c0 = st.classes[0]
      ctx.check(`${kind} 抽样 where 含 OID 且数量受预算约束 (0 < n <= ${budget})`, Boolean(c0?.where) && c0.oidCount > 0 && c0.oidCount <= budget, { where: c0?.where, oidCount: c0?.oidCount })
      ctx.check('labelsVisible 恢复为 true（抽样后非长期挂起）', st.labelsVisible === true && !st.holding, { labelsVisible: st.labelsVisible, holding: st.holding })
      const oidInfo = await queryFeaturesByOids(page, title, c0?.oids || [], [])
      report.steps.initialOids = oidInfo
      ctx.check('抽样 OID 全部真实有效且中心在视野内', oidInfo.fetched === (c0?.oidCount ?? 0) && oidInfo.insideRatio >= 0.85, { fetched: oidInfo.fetched, expected: c0?.oidCount, insideCount: oidInfo.insideCount, insideRatio: oidInfo.insideRatio, error: oidInfo.error })
    }

    // 2. 添加标注类
    await startMonitor(page, `${tag}-addClass`)
    const a0 = Date.now()
    await page.locator('button.dsh-geo-label-add', { hasText: '添加标注类' }).click()
    const addWall = Date.now() - a0
    await page.waitForTimeout(4000)
    const addPerf = await stopMonitor(page, `${tag}-addClass`)
    const addState = await readLayerLabelState(page, title)
    report.steps.addClass = { wallMs: addWall, perf: addPerf, classCount: addState.classCount, oidCounts: addState.classes.map(c => c.oidCount), where: addState.classes.map(c => c.where) }
    ctx.check('添加标注类 maxLongTask < 500ms 且类数=2', addPerf.maxLongTaskMs < 500 && addState.classCount === 2, { perf: addPerf, classCount: addState.classCount })
    if (kind === 'point' || kind === 'line') {
      const budget = kind === 'point' ? 160 : 200
      ctx.check('两个标注类各自 OID 抽样预算均不超限', addState.classes.every(c => c.oidCount > 0 && c.oidCount <= budget), addState.classes.map(c => c.oidCount))
    }
    // 删除刚添加的第 2 个标注类（通过卡片菜单），验证标注类删除路径
    await page.locator('.dsh-geo-label-card').nth(1).locator('button[title="标注类操作"]').click()
    await page.locator('button.dsh-geo-label-menu-item.is-danger', { hasText: '删除标注类' }).click()
    await page.waitForTimeout(2000)
    const afterDeleteCls = await readLayerLabelState(page, title)
    ctx.check('删除第 2 个标注类后恢复单标注类', afterDeleteCls.classCount === 1, { classCount: afterDeleteCls.classCount })

    // 3. 改字号/颜色/偏移/锚点：不触发新空间查询、属性正确
    const cBeforeStyle = await wrapAndReadQueryBaseline(page, title)
    await page.locator('.dsh-geo-label-card-body button.dsh-geo-label-picker').nth(1).click()
    await page.locator('.dsh-geo-label-style-editor').waitFor({ state: 'visible' })
    await startMonitor(page, `${tag}-style`)
    const s0 = Date.now()
    await setNativeInputValue(page, '.dsh-geo-label-style-editor input[title="字号（points）"]', '16')
    await page.locator('.dsh-geo-label-style-editor input[type="color"][aria-label="文字颜色"]').fill('#ff00ff')
    const haloSwitch = page.locator('.dsh-geo-label-style-editor button[role="switch"][aria-label="晕圈"]')
    if ((await haloSwitch.getAttribute('aria-checked')) === 'true') await haloSwitch.click()
    await setNativeInputValue(page, '.dsh-geo-label-style-editor input[title="水平偏移（points）"]', kind === 'point' ? '5' : '7')
    if (kind === 'point') {
      await page.locator('.dsh-geo-label-style-editor button[aria-label="右"]').click()
    } else if (kind === 'line') {
      await page.locator('.dsh-geo-label-style-editor button[aria-label="线下方"]').click()
    }
    const styleActionMs = Date.now() - s0
    await page.waitForTimeout(4000)
    const stylePerf = await stopMonitor(page, `${tag}-style`)
    const cAfterStyle = await readCounters(page, title)
    const styleState = await readLayerLabelState(page, title)
    const styleCls = styleState.classes[0] || {}
    report.steps.style = {
      actionMs: styleActionMs,
      perf: stylePerf,
      spatialQueryDelta: {
        qfGeom: (cAfterStyle?.qfGeom ?? 0) - (cBeforeStyle?.qfGeom ?? 0),
        qoids: (cAfterStyle?.qoids ?? 0) - (cBeforeStyle?.qoids ?? 0),
        qf: (cAfterStyle?.qf ?? 0) - (cBeforeStyle?.qf ?? 0),
      },
      cls: styleCls,
      labelPlacement: styleState.classes[0]?.labelPlacement,
      companions: styleState.companions,
    }
    ctx.check('改标注样式 maxLongTask < 500ms', stylePerf.maxLongTaskMs < 500, { perf: stylePerf, actionMs: styleActionMs })
    ctx.check('纯标注样式改动不触发新空间查询（queryFeatures 带 geometry / queryObjectIds 增量=0）',
      styleState.companions.length > 0
        ? (cAfterStyle.qf - cBeforeStyle.qf) === 0 // 面：runEntry 用缓存候选重算，连非空间源查询也不应新增（伴随层自身查询不计入源 layer 计数器）
        : (cAfterStyle.qfGeom - cBeforeStyle.qfGeom) === 0 && (cAfterStyle.qoids - cBeforeStyle.qoids) === 0,
      { delta: report.steps.style.spatialQueryDelta, rawBefore: cBeforeStyle, rawAfter: cAfterStyle })
    ctx.check('改样式未重写 renderer 实例', styleState.rendererUid === fieldState.rendererUid, { before: fieldState.rendererUid, after: styleState.rendererUid })
    if (kind === 'point') {
      ctx.check('点字号/颜色/偏移/锚点属性正确', styleCls.fontSize === 16 && Math.abs((styleCls.color?.[0] ?? 0) - 255) < 2 && Math.abs((styleCls.color?.[2] ?? 0) - 255) < 2 && styleCls.xoffset === 5 && styleCls.labelPlacement === 'center-right', styleCls)
    } else if (kind === 'line') {
      ctx.check('线字号/颜色/偏移/锚点(labelPlacement=below-along)属性正确', styleCls.fontSize === 16 && styleCls.xoffset === 7 && styleCls.labelPlacement === 'below-along', styleCls)
    }
    await page.locator('button[aria-label="返回标注要素"]').first().click().catch(() => {})
    await page.waitForTimeout(500)

    // 像素验证：关标注 → 截图无品红；开标注 → 截图品红标签清晰
    await page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]').click()
    await page.waitForTimeout(2500)
    const offState = await readLayerLabelState(page, title)
    const offPix = await mapPixelStats(page, tag, `${tag}-labels-off.png`)
    report.steps.pixelOff = { magenta: offPix.magenta, labelsVisible: offState.labelsVisible, companionTotal: offState.companionTotal, where0: offState.classes[0]?.where ?? null }

    await page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]').click()
    // 轮询至标签真正绘制出品红像素
    let onPix = { magenta: 0 }
    const pStart = Date.now()
    while (Date.now() - pStart < 25000) {
      await page.waitForTimeout(1000)
      const s = await readLayerLabelState(page, title)
      const visibleOk = kind === 'polygon'
        ? s.companions.some(c => c.labelsVisible && c.featureCount > 0)
        : s.labelsVisible === true && s.classes[0]?.oidCount > 0
      if (visibleOk) {
        onPix = await mapPixelStats(page, tag, null)
        if (onPix.magenta > 300) break
      }
    }
    onPix = await mapPixelStats(page, tag, `${tag}-labels-on.png`)
    const onState = await readLayerLabelState(page, title)
    report.steps.pixelOn = { magenta: onPix.magenta, offMagenta: offPix.magenta, stateSummary: summarizeState(onState) }
    ctx.check('关闭标注后源图层/伴随层标签均隐藏且 where 无残留抽样 OID', offPix.magenta < Math.max(50, onPix.magenta * 0.05) && (kind === 'polygon' ? offState.companionTotal === 0 : offState.labelsVisible === false && !(offState.classes[0]?.where || '').includes('IN (')), { offPix: offPix.magenta, offVisible: offState.labelsVisible, offCompanions: offState.companionTotal, offWhere: offState.classes[0]?.where })
    ctx.check('开启标注后地图真实渲染出品红标签像素（非状态假通过）', onPix.magenta > 300 && onPix.magenta > offPix.magenta * 5, { onMagenta: onPix.magenta, offMagenta: offPix.magenta })

    // 面图层专项：源静音 + 伴随层上限与可见性 + 截图检查
    if (kind === 'polygon') {
      const comp = onState.companions.find(c => c.inMap) || onState.companions[0]
      ctx.check('面源图层 labelsVisible=false 且 LabelClass where=1=2 静音', onState.labelsVisible === false && onState.classes.every(c => c.where === '1=2'), { labelsVisible: onState.labelsVisible, wheres: onState.classes.map(c => c.where) })
      ctx.check('面伴随层存在、labelsVisible=true、采样点数量在 (0, 600] 且位于源图层之上', Boolean(comp) && comp.labelsVisible === true && comp.featureCount > 0 && comp.featureCount <= 600 && comp.aboveSource, comp)
    }

    // 4. 用户过滤器（含 OR 括号优先级）叠加 + definitionExpression 不被污染
    const origDefExpr = `cat = 'B'`
    await viewEval(page, ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg.title)
      l.definitionExpression = arg.def
      return l.definitionExpression
    }, { title, def: origDefExpr })
    await page.waitForTimeout(1500)
    await setFilterValue(page, 'pop > 5000')
    await page.waitForTimeout(3500)
    const filterState = await readLayerLabelState(page, title)
    const filterPix = await mapPixelStats(page, tag, `${tag}-filter.png`)
    report.steps.filter = { where: filterState.classes[0]?.where, defExpr: filterState.definitionExpression, pix: filterPix.magenta, companions: filterState.companions.map(c => ({ where: c.classes[0]?.where, count: c.featureCount, labelsVisible: c.labelsVisible })) }
    ctx.check('过滤器叠加后 layer.definitionExpression 未被抽样污染', filterState.definitionExpression === origDefExpr, { expected: origDefExpr, actual: filterState.definitionExpression })

    let filteredOidCheck = null
    if (kind === 'point' || kind === 'line') {
      const cwhere = filterState.classes[0]?.where || ''
      const c0 = filterState.classes[0]
      filteredOidCheck = await queryFeaturesByOids(page, title, c0?.oids || [], ['pop', 'cat'])
      ctx.check('过滤器括号优先级正确：`(pop > 5000) AND (OID IN (...))` 且仅单层 IN', new RegExp(`^\\(pop > 5000\\)\\s+AND\\s+\\(${oidField}\\s+IN\\s*\\(`).test(cwhere) && c0.inClauseCount === 1, { where: cwhere, oidField })
      // 注意：开启 definitionExpression="cat = 'B'" 后标签还要求 cat='B'；OID 抽样本身只满足 pop>5000 与 OID 列表，
      // 因此抽样 OID 中应同时存在满足与不满足 pop>5000 的要素，证明 LabelClass.where 并未丢掉过滤器或取反。
      ctx.check('抽样 OID 集合非退化（包含通过与不通过 pop>5000 的要素，过滤器负责筛选）', filteredOidCheck.fetched === c0.oidCount && filteredOidCheck.passFilterCount > 0 && filteredOidCheck.passFilterCount < filteredOidCheck.fetched, { fetched: filteredOidCheck.fetched, pass: filteredOidCheck.passFilterCount, insideRatio: filteredOidCheck.insideRatio })
    } else {
      ctx.check('面过滤器叠加后伴随层保留用户 where 且源仍静音，标签仍可见', filterState.companions.length > 0 && filterState.companions.every(c => c.classes.every(cl => cl.where === '(pop > 5000)' || cl.where === 'pop > 5000')) && filterState.labelsVisible === false && filterPix.magenta > 300, { pix: filterPix.magenta, comp: report.steps.filter.companions })
    }
    // 清除过滤器与 definitionExpression，避免影响后续平移标签像素判断
    await page.locator('button[title="清除过滤器"]').first().click().catch(() => {})
    await viewEval(page, ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg)
      l.definitionExpression = null
    }, title)
    await page.waitForTimeout(1500)

    // 5. 平移到新区域 → where 更新为新区域 OID 且新视野真实画出标签；图层自身 definitionExpression 原值
    const oldWhere = (await readLayerLabelState(page, title)).classes[0]?.where || ''
    const oldIds = (await readLayerLabelState(page, title)).classes[0]?.oids || []
    const newCenter = kind === 'line' ? [centerLonLat[0] + 0.075, centerLonLat[1] + 0.03] : [centerLonLat[0] + 0.9, centerLonLat[1] + 0.25] // 偏移足够远，与旧视野基本不重叠
    await startMonitor(page, `${tag}-pan`)
    const p0 = Date.now()
    await setExplicitView(page, newCenter, viewScale)
    const panWall = Date.now() - p0
    // 等视野抽样防抖 + 查询 + 标签重绘
    await waitForCondition(page, async () => {
      const st = await readLayerLabelState(page, title)
      if (kind === 'polygon') {
        const ok = st.companions.some(c => c.featureCount > 0 && c.labelsVisible)
        return { ok }
      }
      const w = st.classes[0]?.where || ''
      const cur = st.classes[0]?.oids || []
      const sameAsOld = cur.length === oldIds.length && cur.every(v => oldIds.includes(v))
      return { ok: st.labelsVisible === true && /IN\s*\(/.test(w) && !sameAsOld && st.stationary }
    }, 20000)
    await page.waitForTimeout(4000)
    const panPerf = await stopMonitor(page, `${tag}-pan`)
    const panState = await readLayerLabelState(page, title)
    const panPix = await mapPixelStats(page, tag, `${tag}-labels-panned.png`)
    report.steps.pan = { wallMs: panWall, perf: panPerf, state: summarizeState(panState), magenta: panPix.magenta, oldIdsCount: oldIds.length, newIdsCount: panState.classes[0]?.oidCount }

    if (kind === 'point' || kind === 'line') {
      const newIds = panState.classes[0]?.oids || []
      const overlap = newIds.filter(id => oldIds.includes(id)).length
      const newOidInfo = await queryFeaturesByOids(page, title, newIds, [])
      report.steps.pan.oidCheck = { ...newOidInfo, overlap }
      ctx.check('平移停止后 where 更新为新 OID（非旧集残留）', newIds.length > 0 && newIds.length <= (kind === 'point' ? 160 : 200) && !(newIds.length === oldIds.length && overlap === oldIds.length), { newCount: newIds.length, overlap, oldCount: oldIds.length })
      ctx.check('平移后抽样 OID 有效且中心落在当前新视野内（>=85%）', newOidInfo.fetched === newIds.length && newOidInfo.insideRatio >= 0.85, { fetched: newOidInfo.fetched, requested: newOidInfo.requested, insideCount: newOidInfo.insideCount, insideRatio: newOidInfo.insideRatio, error: newOidInfo.error })
    }
    ctx.check('平移缩放 maxFrameGap < 700ms 且无秒级 maxLongTask', panPerf.maxFrameGapMs < 700 && panPerf.maxLongTaskMs < 1000, panPerf)
    ctx.check('平移后新视野仍真实绘制标签（品红像素 > 200）', panPix.magenta > 200, { panMagenta: panPix.magenta })
    if (kind === 'polygon') {
      const compInView = await viewEval(page, async ({ view, arg }) => {
        const c = view.map.layers.toArray().find(x => x.title === '__dsh_polygon_labels__' && x.labelsVisible)
        if (!c) return { ok: false, reason: 'no visible companion' }
        const r = await c.queryFeatures({ where: '1=1', returnGeometry: true })
        const feats = r?.features ?? []
        const e = view.extent
        const inside = feats.filter(f => f.geometry && f.geometry.x >= e.xmin && f.geometry.x <= e.xmax && f.geometry.y >= e.ymin && f.geometry.y <= e.ymax).length
        return { ok: feats.length > 0 && inside / feats.length >= 0.98, total: feats.length, inside }
      }, title)
      ctx.check('面平移后伴随层采样点坐标均位于当前新视野内（非旧视野残留点）', compInView.ok, compInView)
    }

    // 6. 快速反复开关标注 10 次 → 图层数稳定、定时器清理、无残留 OID
    const beforeToggleCount = (await readLayerLabelState(page, title)).mapLayerCount
    await startMonitor(page, `${tag}-rapidToggle`)
    await viewEval(page, () => null) // noop 保持页面上下文
    const toggleSw = page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]')
    for (let i = 0; i < 10; i++) {
      await toggleSw.click()
      await page.waitForTimeout(25)
      await toggleSw.click()
      await page.waitForTimeout(25)
    }
    // 最后停在开启状态，再手动关闭检验无后台回写
    await toggleSw.click()
    await page.waitForTimeout(2500)
    const rapidPerf = await stopMonitor(page, `${tag}-rapidToggle`)
    const afterToggleOff1 = await readLayerLabelState(page, title)
    await page.waitForTimeout(2500)
    const afterToggleOff2 = await readLayerLabelState(page, title)
    report.steps.rapidToggle = { perf: rapidPerf, mapLayerCountBefore: beforeToggleCount, afterOff1: summarizeState(afterToggleOff1), afterOff2: summarizeState(afterToggleOff2) }
    ctx.check('快速开关 10 次后 map.layers 数量回到仅源图层基线、无残留伴随层', afterToggleOff2.mapLayerCount === mapBaseLayers && afterToggleOff2.companionTotal === 0, { base: mapBaseLayers, beforeToggleCount, after: afterToggleOff2.mapLayerCount, companions: afterToggleOff2.companionTotal })
    ctx.check('最终关闭标注后保持关闭且无定时器回写 OID/labelsVisible', afterToggleOff2.labelsVisible === false && afterToggleOff2.holding === false && JSON.stringify(afterToggleOff2.classes.map(c => c.where)) === JSON.stringify(afterToggleOff1.classes.map(c => c.where)) && !(afterToggleOff2.classes[0]?.where || '').includes('IN ('), { labelsVisible: afterToggleOff2.labelsVisible, w1: afterToggleOff1.classes[0]?.where, w2: afterToggleOff2.classes[0]?.where })
    ctx.check('快速开关 maxLongTask < 500ms', rapidPerf.maxLongTaskMs < 500, rapidPerf)

    // 再次开启 → 删除全部标注类 → 恢复开启 → 移除图层清理验证
    await toggleSw.click()
    await page.waitForTimeout(1500)
    // 连续切换字段 4 次，验证抽样 where 不叠加 IN 子句
    const fieldSel = page.locator('.dsh-geo-label-select[aria-label="标注字段"]').first()
    for (const f of ['pop', 'name', 'label2', 'name']) {
      await fieldSel.selectOption(f)
      await page.waitForTimeout(500)
    }
    await page.waitForTimeout(2500)
    const multiFieldState = await readLayerLabelState(page, title)
    ctx.check('多次切换字段后无抽样 IN 叠加串条件，表达式收敛为 $feature.name', multiFieldState.classes.length === 1 && multiFieldState.classes[0].inClauseCount <= 1 && multiFieldState.classes[0].labelExpression === '$feature.name', multiFieldState.classes[0])

    // 移除图层（此时标签处于开启状态，对 companion 清理是最强检验）
    const row = page.locator('.dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: title }) }).first()
    await row.scrollIntoViewIfNeeded()
    const layersBeforeRemove = await viewEval(page, ({ view }) => view.map.layers.length)
    await row.getByRole('button', { name: '移除图层' }).click()
    await page.waitForTimeout(1500)
    const removeSnap1 = await viewEval(page, ({ view, arg }) => {
      const ls = view.map.layers.toArray()
      const src = ls.find(x => x.title === arg)
      return {
        total: view.map.layers.length,
        srcExists: Boolean(src),
        companionCount: ls.filter(x => x.title === '__dsh_polygon_labels__').length,
      }
    }, title)
    await page.waitForTimeout(3500)
    const removeSnap2 = await viewEval(page, ({ view }) => ({
      total: view.map.layers.length,
      companionCount: view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').length,
    }))
    ctx.check('移除开启标注的图层后源图层与伴随图层一并清理、map.layers 回到基线', !removeSnap2.srcExists && removeSnap2.companionCount === 0 && removeSnap2.total === mapBaseLayers - 1, { mapBaseLayers, layersBeforeRemove, removeSnap1, removeSnap2 })
  } catch (err) {
    ctx.check('套件执行未抛出异常', false, String(err?.stack || err?.message || err).slice(0, 1500))
  } finally {
    report.pageErrorsCount = report.pageErrors.length
    ctx.check('全程 pageErrors === 0', report.pageErrors.length === 0, report.pageErrors.slice(0, 5))
    // 过滤 ArcGIS 字体/瓦片 404 网络类错误，单独列出以便核查
    report.consoleErrorsNonNetwork = report.consoleErrors.filter(e => !/Failed to load resource|net::|404|Status code/i.test(e))
    ctx.check('无与标注相关的新增 console.error', report.consoleErrorsNonNetwork.length === 0, report.consoleErrorsNonNetwork.slice(0, 5))
    report.summary = {
      passed: ctx.checks.filter(c => c.pass).length,
      failed: ctx.checks.filter(c => !c.pass).length,
      total: ctx.checks.length,
    }
    await fs.writeFile(path.join(ARTIFACT_DIR, `${tag}-report.json`), JSON.stringify(report, null, 2))
    console.log(`SUITE_SUMMARY ${tag} ${JSON.stringify(report.summary)}`)
    await context.close().catch(() => {})
  }
  return report
}

function summarizeState(s) {
  return {
    labelsVisible: s.labelsVisible,
    classCount: s.classCount,
    wheres: s.classes.map(c => c.where),
    oidCounts: s.classes.map(c => c.oidCount),
    fontSize: s.classes[0]?.fontSize ?? null,
    color: s.classes[0]?.color ?? null,
    placement: s.classes[0]?.labelPlacement ?? null,
    companionTotal: s.companionTotal,
    mapLayerCount: s.mapLayerCount,
  }
}

async function wrapAndReadQueryBaseline(page, title) {
  return readCounters(page, title)
}

/**
 * 边界与小数据套件：200 点/线/面、线比例范围/锚点、反复快速滑块+平移、交互中关标注、快速增删图层。
 */
async function runEdgeSuite(browser, server) {
  const tag = 'edge'
  const ctx = createContext(tag)
  const report = { tag, steps: {}, checks: ctx.checks, pageErrors: [], consoleErrors: [] }
  const execCtx = { agent: { session: { id: 'qa-session' } } }
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(60000)
  page.on('pageerror', err => report.pageErrors.push(String(err?.message ?? err)))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text().slice(0, 400)) })

  const callTool = async (name, args) => JSON.parse(await server.tools[name].execute(args, execCtx))

  try {
    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(5000)
    await closeAllDialogs(page)

    // A. 小数据量 200 要素：点 / 线 / 面不做 OID 抽样
    for (const kind of ['point', 'line', 'polygon']) {
      const title = `Small-${kind}-200`
      const filename = `edge-small-${kind}.geojson`
      await fs.writeFile(path.join(server.workspaceDir, filename), JSON.stringify(makeGeoJson(kind, 200, { cx: 116.5, cy: 39.9, spanW: 0.8, spanH: 0.6 })))
      const res = await callTool('geo_render', { descriptor: { id: `small-${kind}`, title, sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/${filename}` } } })
      report.steps[`small_${kind}`] = { renderRes: res }
      await waitLayerLoaded(page, title, 60000)
      await setExplicitView(page, [116.5, 39.9], kind === 'polygon' ? 200000 : 300000)
      await openStylePanelForLayer(page, title)
      await page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]').click()
      await page.locator('.dsh-geo-label-select[aria-label="标注字段"]').first().selectOption('name')
      await setSampledMagentaStyle(page, ctx, title)
      await page.waitForTimeout(4000)
      const st = await readLayerLabelState(page, title)
      const pix = await mapPixelStats(page, title, `edge-small-${kind}.png`)
      const summary = summarizeState(st)
      report.steps[`small_${kind}`].state = summary
      report.steps[`small_${kind}`].magenta = pix.magenta
      const noOidSample = st.classes.every(c => c.oidCount === 0 && !(c.where || '').includes(' IN ('))
      ctx.check(`小数据 ${kind}(200) 无 OID IN 抽样列表`, noOidSample, summary.wheres)
      if (kind !== 'polygon') {
        ctx.check(`小数据 ${kind}(200) 原生 labelsVisible=true 且正常绘制标签`, st.labelsVisible === true && pix.magenta > 200, { labelsVisible: st.labelsVisible, magenta: pix.magenta, companionTotal: st.companionTotal })
      } else {
        // 记录面伴随机制对小面是否接管（现有设计对任意面启用伴随层）：验证伴随层 where 无 OID 抽样且标签真实可见
        ctx.check(`小数据 polygon(200) 标签正常显示（伴随层标签激活且无 OID 抽样）`, st.companions.some(c => c.labelsVisible && c.featureCount > 0) && pix.magenta > 200, { magenta: pix.magenta, sourceLabelsVisible: st.labelsVisible, sourceWhere: st.classes[0]?.where, companions: st.companions.map(c => ({ lv: c.labelsVisible, n: c.featureCount, where: c.classes[0]?.where })) })
      }
      if (kind === 'polygon') {
        // 顺便测试 200 面用户过滤条件在伴随层保留
        await setFilterValue(page, "cat = 'A'")
        await page.waitForTimeout(2500)
        const fs1 = await readLayerLabelState(page, title)
        ctx.check('小面(200) 用户过滤条件原样保留在伴随层标注类（不被静音或改写为 OID）', fs1.companions.length > 0 && fs1.companions[0].classes.every(c => c.where === "cat = 'A'"), { sourceWhere: fs1.classes.map(c => c.where), compWhere: fs1.companions.map(c => c.classes.map(x => x.where)) })
        await page.locator('button[title="清除过滤器"]').first().click().catch(() => {})
      }
      // 移除该图层，保持下一个图层干净
      await page.locator('.dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: title }) }).first().getByRole('button', { name: '移除图层' }).click()
      await page.waitForTimeout(1500)
    }

    // B. 密集线：minScale/maxScale、where 与 placement 在抽样和 UI 改样式后不被覆盖
    const lineTitle = 'Edge-Line-100k'
    const lineFile = 'edge-line-100k.geojson'
    await fs.writeFile(path.join(server.workspaceDir, lineFile), JSON.stringify(makeGeoJson('line', 100000)))
    const labelingSpec = {
      enabled: true,
      classes: [{
        id: 'lc-edge-1',
        name: 'edgeLine',
        field: 'name',
        expression: '',
        where: "cat = 'A'",
        minScale: 50000,
        maxScale: 5000,
        style: {
          fontFamily: 'Microsoft YaHei', fontWeight: 'bold', fontStyle: 'normal', fontSize: 19,
          color: '#ff00ff', transparency: 0, haloEnabled: false, haloColor: '#ffffff', haloTransparency: 0, haloSize: 1,
          backgroundEnabled: false, backgroundColor: '#ffffff', backgroundTransparency: 0,
          placement: 'below-center', offsetX: 12, offsetY: -7,
        },
      }],
    }
    const lineRender = await callTool('geo_render', { descriptor: { id: 'edge-line-100k', title: lineTitle, sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/${lineFile}` }, labeling: labelingSpec } })
    report.steps.lineRender = lineRender
    await waitLayerLoaded(page, lineTitle, 120000)
    await setExplicitView(page, [115.5, 35.75], 20000)
    await openStylePanelForLayer(page, lineTitle)
    await wrapQueryCounters(page, lineTitle)
    // 用 geo_update 触发一次标注刷新，确保完整走 applyLabeling + sampling
    await callTool('geo_update', { id: 'edge-line-100k', patch: { labeling: labelingSpec } })
    await waitForCondition(page, async () => {
      const s = await readLayerLabelState(page, lineTitle)
      return { ok: s.labelsVisible && s.classes[0]?.oidCount > 0 }
    }, 20000)
    await page.waitForTimeout(2000)
    const ls1 = await readLayerLabelState(page, lineTitle)
    const lc1 = ls1.classes[0]
    ctx.check('带初始 where 的密集线启用标注后合并为 (userWhere) AND (OID IN ...) 单层 IN', lc1 && /^\(cat = 'A'\)\s+AND\s+\(.+\s+IN\s*\(/i.test(lc1.where) && lc1.inClauseCount === 1 && lc1.oidCount <= 200, lc1?.where)
    ctx.check('抽样后 minScale/maxScale/字号/颜色/偏移/锚点( below-along )全部保留', lc1?.minScale === 50000 && lc1?.maxScale === 5000 && lc1?.fontSize === 19 && lc1?.xoffset === 12 && lc1?.yoffset === -7 && lc1?.labelPlacement === 'below-along', lc1)
    let linePix = { magenta: 0 }
    const lpStart = Date.now()
    while (Date.now() - lpStart < 25000) {
      await page.waitForTimeout(1000)
      linePix = await mapPixelStats(page, 'line-minscale', null)
      if (linePix.magenta > 200) break
    }
    linePix = await mapPixelStats(page, 'line-minscale', 'edge-line-minscale.png')
    ctx.check('带过滤与比例范围的密集线抽样后真实绘制品红标签', linePix.magenta > 200, { magenta: linePix.magenta, viewScale: (await readLayerLabelState(page, lineTitle)).scale })

    // C. 快速连续改字号 20 次 + 快速连续平移/鼠标拖动 → 收敛到最后一次值 + 视野一致
    await page.locator('.dsh-geo-label-card-body button.dsh-geo-label-picker').nth(1).click()
    await page.locator('.dsh-geo-label-style-editor').waitFor({ state: 'visible' })
    await startMonitor(page, 'edge-rapid-font-pan')
    // 交错执行：20 次输入事件 + 并行 goTo 与鼠标拖动
    const panPromise = viewEval(page, async ({ view }) => {
      const sr = view.spatialReference
      const conv = (lon, lat) => {
        if (sr && (sr.wkid === 4326 || sr.wkid === 4269)) return { x: lon, y: lat, spatialReference: sr }
        const px = (lon * 20037508.34) / 180
        const py = (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180)
        return { x: px, y: py, spatialReference: sr }
      }
      for (let i = 0; i < 8; i++) {
        view.goTo({ center: conv(115.5 + i * 0.12, 35.75 + (i % 2) * 0.1), scale: 20000 + i * 1000 }, { duration: 120 }).catch(() => {})
        await new Promise(r => setTimeout(r, 80))
      }
    })
    for (let v = 1; v <= 20; v++) {
      await page.evaluate(val => {
        const el = document.querySelector('.dsh-geo-label-style-editor input[title="字号（points）"]')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, String(val))
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }, 10 + v)
    }
    await panPromise
    // 鼠标真实拖拽地图两次（触发 interacting watch + 标注隐藏恢复定时器）
    const mapBox = await page.locator('.esri-view').first().boundingBox()
    for (let d = 0; d < 2; d++) {
      await page.mouse.move(mapBox.x + mapBox.width * 0.5, mapBox.y + mapBox.height * 0.5)
      await page.mouse.down()
      for (let s = 1; s <= 8; s++) {
        await page.mouse.move(mapBox.x + mapBox.width * 0.5 + s * (d % 2 === 0 ? 25 : -25), mapBox.y + mapBox.height * 0.5 + s * 6)
        await page.waitForTimeout(20)
      }
      await page.mouse.up()
    }
    const rapidFPPerf = await stopMonitor(page, 'edge-rapid-font-pan')
    await page.locator('button[aria-label="返回标注要素"]').first().click().catch(() => {})
    await page.waitForTimeout(6000) // 等 350ms 恢复 + 220ms 防抖 + 标签重绘
    const afterRapidFP = await readLayerLabelState(page, lineTitle)
    const afterRapidFPOid = await queryFeaturesByOids(page, lineTitle, afterRapidFP.classes[0]?.oids || [], [])
    ctx.check('快速改字号 20 次 + 连续平移/拖拽后字号收敛为最后值 30、颜色/偏移/比例范围未丢', afterRapidFP.classes[0]?.fontSize === 30 && afterRapidFP.classes[0]?.xoffset === 12 && afterRapidFP.classes[0]?.minScale === 50000 && afterRapidFP.classes[0]?.labelPlacement === 'below-along', afterRapidFP.classes[0])
    ctx.check('交互结束后 labelsVisible 自动恢复且抽样 OID 属于当前视野（非旧区域/空集）', afterRapidFP.labelsVisible === true && afterRapidFP.classes[0]?.oidCount > 0 && afterRapidFPOid.insideRatio >= 0.85, { lv: afterRapidFP.labelsVisible, oidCount: afterRapidFP.classes[0]?.oidCount, insideRatio: afterRapidFPOid.insideRatio })
    // 30pt 字号线标签宽约 60px，在 scale 27000 下线长约 40px 放不下（ArcGIS 线长约束会隐藏放不下的线标签）；
    // 保持最终 fontSize=30 不变，仅放大到 scale 12000（线长 ~90px 且仍在 [maxScale 5000, minScale 50000] 内），验证标签恢复绘制。
    await setExplicitView(page, [115.5, 35.75], 12000)
    let afterRapidPix = { magenta: 0 }
    for (let k = 0; k < 20; k++) { await page.waitForTimeout(1000); afterRapidPix = await mapPixelStats(page, 'rapidfp', null); if (afterRapidPix.magenta > 200) break }
    const afterZoom30State = await readLayerLabelState(page, lineTitle)
    ctx.check('快速字号+平移收敛后（放大至线长可容纳 30pt 标签）地图仍真实绘制标签且字号保持 30', afterRapidPix.magenta > 200 && afterZoom30State.classes[0]?.fontSize === 30, { magenta: afterRapidPix.magenta, fontSize: afterZoom30State.classes[0]?.fontSize, oidCount: afterZoom30State.classes[0]?.oidCount })
    ctx.check('快速字号+平移组合操作 maxLongTask < 500ms 且 maxFrameGap < 700ms', rapidFPPerf.maxLongTaskMs < 500 && rapidFPPerf.maxFrameGapMs < 700, rapidFPPerf)
    report.steps.rapidFontPan = { perf: rapidFPPerf, state: summarizeState(afterRapidFP), insideRatio: afterRapidFPOid.insideRatio }

    // D. 动画平移过程中用户主动关闭标注 → 恢复定时器不得把标注重新打开（线与面伴随层分别验证）
    await viewEval(page, ({ view }) => {
      const sr = view.spatialReference
      const lon = 116.2, lat = 36.0
      const x = (lon * 20037508.34) / 180, y = (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180)
      void sr
      window.__qaAnimSeen = false
      const wh = view.watch('animation', v => { if (v) window.__qaAnimSeen = true })
      window.__qaAnimWatch = wh
      return view.goTo({ center: { x, y, spatialReference: view.spatialReference }, scale: 500000 }, { duration: 2500 }).catch(() => {})
    })
    await page.waitForTimeout(150) // 确认处于动画中
    const toggleBtn = page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]')
    if ((await toggleBtn.getAttribute('aria-checked')) !== 'false') await toggleBtn.click()
    await page.waitForTimeout(4500)
    const offDuringAnim = await readLayerLabelState(page, lineTitle)
    const animSeen = await page.evaluate(() => { const s = window.__qaAnimSeen; try { window.__qaAnimWatch?.remove?.() } catch {} return s })
    ctx.check('动画平移中关闭线标注，动画结束+恢复冷却期后仍保持关闭（已确认动画发生）', offDuringAnim.labelsVisible === false && animSeen === true, { labelsVisible: offDuringAnim.labelsVisible, resumeFlag: offDuringAnim.resumeFlag, animSeen })
    await page.locator('.dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: lineTitle }) }).first().getByRole('button', { name: '移除图层' }).click()
    await page.waitForTimeout(1500)

    // E. 面图层：交互隐藏期间关闭标注（潜在伴随层 __dshResumeLabels 竞态验证）
    const polyTitle = 'Edge-Poly-100k'
    const polyFile = 'edge-poly-100k.geojson'
    await fs.writeFile(path.join(server.workspaceDir, polyFile), JSON.stringify(makeGeoJson('polygon', 100000)))
    await callTool('geo_render', { descriptor: { id: 'edge-poly-100k', title: polyTitle, sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/${polyFile}` }, labeling: labelingSpec } })
    await waitLayerLoaded(page, polyTitle, 120000)
    await setExplicitView(page, [115.5, 35.75], 220000)
    await openStylePanelForLayer(page, polyTitle)
    await page.waitForTimeout(2500)
    // 先发起一段长平移动画，在动画期间点击关闭标注开关（开关当前为开启状态）
    await viewEval(page, ({ view }) => {
      const sr = view.spatialReference
      const lon = 116.3, lat = 36.2
      const x = (lon * 20037508.34) / 180, y = (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180)
      window.__qaAnimSeenP = false
      window.__qaAnimWatchP = view.watch('animation', v => { if (v) window.__qaAnimSeenP = true })
      return view.goTo({ center: { x, y, spatialReference: sr }, scale: 230000 }, { duration: 2500 }).catch(() => {})
    })
    await page.waitForTimeout(120)
    const polySwitch = page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]')
    const polySwitchStateBefore = await polySwitch.getAttribute('aria-checked')
    if (polySwitchStateBefore !== 'false') await polySwitch.click()
    await page.waitForTimeout(5000)
    const polyAfterAnimOff = await readLayerLabelState(page, polyTitle)
    const polyOffPix = await mapPixelStats(page, 'poly-off-anim', 'edge-poly-off-during-anim.png')
    report.steps.polyOffDuringAnim = { switchBefore: polySwitchStateBefore, state: summarizeState(polyAfterAnimOff), companions: polyAfterAnimOff.companions, magenta: polyOffPix.magenta }
    const animSeenP = await page.evaluate(() => { const s = window.__qaAnimSeenP; try { window.__qaAnimWatchP?.remove?.() } catch {} return s })
    ctx.check('面动画平移中关闭标注后：伴随层被移除且无隐藏标签被恢复显示（已确认动画发生）', polyAfterAnimOff.companionTotal === 0 && polyOffPix.magenta < 100 && animSeenP === true, { companions: polyAfterAnimOff.companionTotal, magenta: polyOffPix.magenta, layers: polyAfterAnimOff.mapLayerCount, animSeenP })
    // 重新开启面标注验证恢复 + 过滤器条件保留
    await polySwitch.click()
    await page.waitForTimeout(4000)
    const polyReOn = await readLayerLabelState(page, polyTitle)
    ctx.check('面关闭后再开启标注：重新生成唯一伴随层并恢复标签', polyReOn.companions.filter(c => c.inMap).length === 1 && polyReOn.companions.some(c => c.labelsVisible && c.featureCount > 0), polyReOn.companions.map(c => ({ inMap: c.inMap, lv: c.labelsVisible, n: c.featureCount })))

    // F. 移除面图层时正处于采样查询中 → 无孤儿伴随层、后续不再发源查询
    await wrapQueryCounters(page, polyTitle)
    await viewEval(page, ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg)
      window.__qaRemovedPolyRef = l
      return Boolean(l)
    }, polyTitle)
    const beforeRemoveCounter = await readCounters(page, polyTitle)
    // 通过鼠标拖动触发新视野采样，然后立刻移除图层
    await page.mouse.move(mapBox.x + mapBox.width * 0.5, mapBox.y + mapBox.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(mapBox.x + mapBox.width * 0.5 + 180, mapBox.y + mapBox.height * 0.5 + 90, { steps: 4 })
    await page.mouse.up()
    await page.locator('.dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: polyTitle }) }).first().getByRole('button', { name: '移除图层' }).click()
    await page.waitForTimeout(1500)
    const afterPolyRm1 = await viewEval(page, ({ view }) => ({ total: view.map.layers.length, comps: view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').length }))
    const qAfterRm1 = await page.evaluate(() => ({ ...(window.__qaRemovedPolyRef?.__qaCounts || {}) }))
    await page.waitForTimeout(3000)
    const afterPolyRm2 = await viewEval(page, ({ view }) => ({ total: view.map.layers.length, comps: view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').length }))
    const qAfterRm2 = await page.evaluate(() => ({ ...(window.__qaRemovedPolyRef?.__qaCounts || {}) }))
    ctx.check('平移采样中移除面图层后无孤儿伴随层残留、已删源图层不再发新查询', afterPolyRm1.comps === 0 && afterPolyRm2.comps === 0 && qAfterRm2.qf === qAfterRm1.qf && qAfterRm2.qfGeom === qAfterRm1.qfGeom, { beforeRemoveCounter, qAfterRm1, qAfterRm2, afterPolyRm1, afterPolyRm2 })

    // G. 初始 descriptor 开启标注的大面快速添加后立即移除（验证 when/addLayer 生命周期无孤儿）
    const fastTitle = 'Edge-Fast-Poly-150k'
    const fastFile = 'edge-fast-poly-150k.geojson'
    await fs.writeFile(path.join(server.workspaceDir, fastFile), JSON.stringify(makeGeoJson('polygon', 150000, { cx: 110, cy: 32 })))
    const fastRenderP = callTool('geo_render', { descriptor: { id: 'edge-fast-poly', title: fastTitle, sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/${fastFile}` }, labeling: labelingSpec } })
    // 一旦行出现立即移除（不等图层加载完成）
    const fastRow = page.locator('.dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: fastTitle }) }).first()
    await fastRow.waitFor({ state: 'visible', timeout: 15000 })
    await fastRow.getByRole('button', { name: '移除图层' }).click().catch(() => {})
    const fastRenderRes = await fastRenderP.catch(e => ({ error: String(e) }))
    await page.waitForTimeout(6000)
    const afterFast = await viewEval(page, ({ view, arg }) => ({
      total: view.map.layers.length,
      hasSource: view.map.layers.toArray().some(x => x.title === arg),
      comps: view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').length,
    }), fastTitle)
    report.steps.fastAddRemove = { fastRenderRes, afterFast }
    ctx.check('初始开启标注的大面刚添加立即移除后：无残留源/伴随层', !afterFast.hasSource && afterFast.comps === 0, { afterFast, fastRenderState: fastRenderRes?.state })
  } catch (err) {
    ctx.check('边界套件执行未抛出异常', false, String(err?.stack || err?.message || err).slice(0, 1500))
  } finally {
    ctx.check('边界全程 pageErrors === 0', report.pageErrors.length === 0, report.pageErrors.slice(0, 5))
    report.consoleErrorsNonNetwork = report.consoleErrors.filter(e => !/Failed to load resource|net::|404|Status code/i.test(e))
    ctx.check('边界全程无与标注相关的新增 console.error', report.consoleErrorsNonNetwork.length === 0, report.consoleErrorsNonNetwork.slice(0, 5))
    report.summary = { passed: ctx.checks.filter(c => c.pass).length, failed: ctx.checks.filter(c => !c.pass).length, total: ctx.checks.length }
    await fs.writeFile(path.join(ARTIFACT_DIR, `${tag}-report.json`), JSON.stringify(report, null, 2))
    console.log(`SUITE_SUMMARY ${tag} ${JSON.stringify(report.summary)}`)
    await context.close().catch(() => {})
  }
  return report
}

async function main() {
  let server = null
  let browser = null
  const suites = []
  try {
    server = await startQaServer(0)
    browser = await chromium.launch({
      headless: true,
      executablePath: CHROME_PATH,
      args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    })
    if (SUITE === 'smoke') {
      const basePage = await browser.newPage()
      // 各套件自建 context，但需先有一个页面打开应用以初始化 host 会话？geo_render 需要面板已挂载。
      // 大数据套件通过 UI 添加图层，MapPanel 打开页面即挂载；先确保首页加载过一次并开启图层面板。
      await basePage.goto(server.base + '/', { waitUntil: 'domcontentloaded' })
      await basePage.waitForSelector('.esri-view', { timeout: 60000 })
      await basePage.waitForTimeout(4000)
      await basePage.close()
      suites.push(await runBigLayerSuite(browser, server, { tag: 'smoke-point6k', kind: 'point', count: 6000, title: 'Smoke-Point-6k' }))
      suites.push(await runBigLayerSuite(browser, server, { tag: 'smoke-line6k', kind: 'line', count: 6000, title: 'Smoke-Line-6k' }))
      suites.push(await runBigLayerSuite(browser, server, { tag: 'smoke-poly6k', kind: 'polygon', count: 6000, title: 'Smoke-Poly-6k' }))
    } else {
      // 确保 host 的 fakeSession 有活跃面板消费 pending 队列：每个 suite 自己的页面打开时即消费。
      // runBigLayerSuite 用 UI 添加不依赖 host 队列；edge 套件在页面打开后调用 geo_render。
      if (SUITE === 'edge') {
        suites.push(await runEdgeSuite(browser, server))
      } else {
        const map = {
          point100k: { kind: 'point', count: 100000 },
          line100k: { kind: 'line', count: 100000 },
          poly100k: { kind: 'polygon', count: 100000 },
          point200k: { kind: 'point', count: 200000 },
          line200k: { kind: 'line', count: 200000 },
          poly200k: { kind: 'polygon', count: 200000 },
        }
        const item = map[SUITE]
        if (!item) throw new Error(`Unknown QA_SUITE=${SUITE}`)
        suites.push(await runBigLayerSuite(browser, server, { tag: SUITE, kind: item.kind, count: item.count, title: `QA-${item.kind}-${item.count}` }))
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (server) {
      await server.close().catch(() => {})
      await fs.rm(server.root, { recursive: true, force: true }).catch(() => {})
    }
  }
  const failed = suites.reduce((acc, s) => acc + (s.summary?.failed || 0), 0)
  console.log(`ALL_SUITES_DONE suite=${SUITE} failedChecks=${failed}`)
  if (failed > 0) process.exitCode = 1
}

main().catch(err => {
  console.error(err)
  process.exitCode = 2
})
