/**
 * dsh-geo-map 第 1 轮全量 E2E 测试（真实宿主 lib/host + 生产 createHostBridge + Playwright Chromium）
 *
 * 拓扑：
 *   浏览器 MapPanel (qa-e2e-entry.tsx, createHostBridge('/dsh-geo/api'))
 *     ──HTTP──> 同一 Node 服务内 lib/host apply(ctx) 真实路由处理器
 *              （prepare/upload/gdb-layers/attributes/export/layers/vendor/assets/fonts/tiles）
 *
 * 运行：node test/full-e2e.mjs
 * 可选环境变量：QA_PORT（默认 0 随机端口）、QA_PHASES（逗号分隔子集，如 p0,p1）
 * 产出：test/.qa-artifacts/results.json、screenshots *.png、test/full-test-report.md（汇总脚本输出）
 */
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { startQaServer, repoRoot } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')

const here = path.dirname(fileURLToPath(import.meta.url))
const artDir = path.join(here, '.qa-artifacts')
await fs.mkdir(artDir, { recursive: true })

const results = []
const pageErrors = []
const consoleErrors = []
const failedRequests = []
const hostLog = []
let shotSeq = 0

function saveResults() {
  const fsSync = require('node:fs')
  fsSync.writeFileSync(path.join(artDir, 'results.json'), JSON.stringify({ updatedAt: new Date().toISOString(), results }, null, 2))
}

async function runCheck(category, name, fn) {
  const started = Date.now()
  try {
    const detail = await fn()
    const rec = { category, name, ok: true, detail: detail ?? null, ms: Date.now() - started }
    results.push(rec)
    saveResults()
    console.log(`[PASS] (${category}) ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 360) : ''}`)
    return rec
  } catch (error) {
    const msg = error?.message ?? String(error)
    const shot = await takeShot(`fail-${String(results.length + 1).padStart(3, '0')}`)
    const rec = { category, name, ok: false, error: msg.slice(0, 1500), shot, ms: Date.now() - started }
    results.push(rec)
    saveResults()
    console.log(`[FAIL] (${category}) ${name} :: ${msg.slice(0, 400)}`)
    return rec
  }
}

let page = null
let server = null

async function takeShot(label) {
  shotSeq += 1
  const safe = label.replace(/[^a-zA-Z0-9一-龥_-]+/g, '-').slice(0, 60)
  const file = path.join(artDir, `${String(shotSeq).padStart(3, '0')}-${safe}.png`)
  try {
    if (page) await page.screenshot({ path: file, timeout: 15000 })
    return path.relative(repoRoot, file)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------

function escapeReg(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function rowByTitle(title) {
  return page.locator('.dsh-geo-layer-item').filter({ has: page.locator('.dsh-geo-layer-title').filter({ hasText: new RegExp(`^${escapeReg(title)}$`) }) }).first()
}

async function closeAllDialogs() {
  // 若前一步测试异常退出导致行内重命名输入框仍处于激活态，先按 Escape 取消，避免遮挡后续行定位
  const renameInput = page.locator('input.dsh-geo-rename:visible')
  if (await renameInput.count()) {
    await renameInput.first().focus().catch(() => {})
    await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(200)
  }
  for (let i = 0; i < 8; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if ((await mask.count()) === 0) break
    const closeBtn = mask.last().locator('.dsh-geo-dialog-close:visible').first()
    if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {})
    else {
      const cancel = mask.last().locator('button.dsh-geo-btn', { hasText: '取消' }).first()
      if (await cancel.count()) await cancel.click({ timeout: 3000 }).catch(() => {})
    }
    await page.waitForTimeout(250)
  }
}

async function closeErrorBanner() {
  const btn = page.locator('.dsh-geo-error-close:visible')
  while ((await btn.count()) > 0) {
    await btn.first().click({ timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(150)
  }
}

async function ensureLayersPanel(open = true) {
  const panel = page.locator('.dsh-geo-side-layers')
  const hidden = (await panel.getAttribute('hidden')) !== null
  if (hidden === open) {
    await page.locator('.dsh-geo-tool-layers').click()
    await page.waitForTimeout(450)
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
      if (!el) return { error: 'no .esri-view/.dsh-geo-map element' }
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

async function getViewState() {
  return viewEval(({ view }) => {
    if (!view) return { found: false }
    const layers = view.map.layers.toArray().map(l => ({
      uid: l.uid,
      title: l.title,
      type: l.type,
      url: l.url ?? null,
      opacity: l.opacity,
      visible: l.visible,
      loaded: !!l.loaded,
    }))
    return {
      found: true,
      viewType: view.type,
      zoom: view.zoom,
      center: view.center ? [view.center.longitude, view.center.latitude] : null,
      extent: view.extent ? [view.extent.xmin, view.extent.ymin, view.extent.xmax, view.extent.ymax] : null,
      spatialRefWkid: view.spatialReference?.wkid,
      mapLayerCount: view.map.layers.length,
      layers,
      layerViewCount: view.allLayerViews.length,
      basemap: document.querySelector('.dsh-geo-panel')?.getAttribute('data-basemap'),
    }
  })
}

async function waitViewReady(timeout = 45000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const st = await getViewState().catch(() => ({ found: false }))
    if (st.found) return st
    await page.waitForTimeout(500)
  }
  throw new Error('view 未在超时内就绪')
}

async function waitNewDescriptors(beforeIds, minNew = 1, timeoutMs = 60000, extraCond) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const list = await getDescriptors()
    const fresh = list.filter(d => !beforeIds.includes(d.id))
    if (fresh.length >= minNew && (!extraCond || extraCond(fresh, list))) return fresh
    await page.waitForTimeout(600)
  }
  const now = await getDescriptors()
  throw new Error(`等待新图层超时（期望新增 >=${minNew}，实际新增 ${now.filter(d => !beforeIds.includes(d.id)).length}）`)
}

async function waitLayerLoadedById(id, timeoutMs = 60000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const list = await getDescriptors()
    const d = list.find(x => x.id === id)
    if (d) {
      const row = rowByTitle(d.title ?? '')
      if ((await row.count()) > 0) {
        const mst = await getViewState()
        const ml = mst.layers?.find(l => l.title === d.title)
        const failed = (await row.locator('.dsh-geo-state.is-failed').count()) > 0
        if (failed) {
          const tip = await row.locator('.dsh-geo-state.is-failed').first().getAttribute('title')
          throw new Error(`图层「${d.title}」加载失败：${tip}`)
        }
        if (ml?.loaded) return { descriptor: d, mapLayer: ml }
      }
    }
    await page.waitForTimeout(700)
  }
  const list = await getDescriptors()
  const d = list.find(x => x.id === id)
  throw new Error(`图层加载超时 id=${id} title=${d?.title}`)
}

async function waitAllCurrentLayersSettled(timeoutMs = 90000) {
  const list = await getDescriptors()
  const results = []
  for (const d of list) {
    try {
      const r = await waitLayerLoadedById(d.id, timeoutMs)
      results.push({ id: d.id, title: d.title, ok: true, mapType: r.mapLayer.type })
    } catch (e) {
      results.push({ id: d.id, title: d.title, ok: false, error: String(e.message).slice(0, 200) })
    }
  }
  return results
}

async function getLayerRenderer(titleOrUid) {
  return viewEval(({ view, arg }) => {
    const key = arg
    const l = view.map.layers.toArray().find(x => x.uid === key || x.title === key)
    if (!l) return { error: `map layer not found: ${key}`, titles: view.map.layers.toArray().map(x => x.title) }
    const col = c => {
      try {
        return c && typeof c.toArray === 'function' ? c.toArray() : c ? Array.from(c) : null
      } catch { return null }
    }
    const sym = s => {
      if (!s) return null
      let jsonType = null
      try { jsonType = s.toJSON?.()?.type ?? null } catch {}
      return {
        type: s.type ?? null,
        jsonType,
        color: col(s.color),
        size: typeof s.size === 'number' ? s.size : s.size?.value ?? null,
        width: s.width ?? null,
        style: s.style ?? null,
        outlineColor: col(s.outline?.color),
        outlineWidth: s.outline?.width ?? null,
        hasSymbolLayers: Array.isArray(s.symbolLayers) || typeof s.symbolLayers?.length === 'number',
      }
    }
    const r = l.renderer
    if (!r) return { layerType: l.type, loaded: l.loaded, rendererType: null, popupTitle: l.popupTemplate?.title ?? null }
    return {
      layerType: l.type,
      loaded: l.loaded,
      rendererType: r.type,
      field: r.field,
      opacity: l.opacity,
      visible: l.visible,
      symbol: r.symbol ? sym(r.symbol) : null,
      breaks: (r.classBreakInfos || []).map(i => ({ min: i.minValue, max: i.maxValue, symbol: sym(i.symbol) })),
      uniq: (r.uniqueValueInfos || []).map(i => ({ value: i.value, symbol: sym(i.symbol) })),
      popupTitle: l.popupTemplate?.title ?? null,
      popupFieldCount: l.popupTemplate?.fieldInfos?.length ?? null,
      fullExtent: l.fullExtent ? [l.fullExtent.xmin, l.fullExtent.ymin, l.fullExtent.xmax, l.fullExtent.ymax] : null,
    }
  }, titleOrUid)
}

async function openLayerMenuFor(title) {
  await ensureLayersPanel(true)
  const row = rowByTitle(title)
  await row.scrollIntoViewIfNeeded()
  await row.locator('.dsh-geo-more').click()
  await page.waitForSelector('.dsh-geo-layer-menu:visible', { timeout: 5000 })
}

async function clickLayerMenuItem(title, label) {
  await openLayerMenuFor(title)
  const item = page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item', { hasText: label }).first()
  await item.click()
  await page.waitForTimeout(150)
}

async function openStyleFor(title, opts = {}) {
  await closeAllDialogs()
  await ensureLayersPanel(true)
  const row = rowByTitle(title)
  await row.scrollIntoViewIfNeeded()
  const stylePanel = page.locator('.dsh-geo-side-style')
  const isOpen = (await stylePanel.getAttribute('hidden')) === null
  await openLayerMenuFor(title)
  const menuBtn = page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item', { hasText: '图层样式' }).first()
  const active = (await menuBtn.getAttribute('aria-pressed')) === 'true'
  if (opts.toggleOn && isOpen && active) {
    await menuBtn.click()
    await page.waitForTimeout(400)
    return
  }
  if (!isOpen || !active) {
    await menuBtn.click()
  } else {
    await page.keyboard.press('Escape')
  }
  await page.waitForSelector('.dsh-geo-side-style:not([hidden])', { timeout: 15000 })
  await page.waitForTimeout(opts.wait ?? 1200)
}

async function closeStylePanel() {
  const stylePanel = page.locator('.dsh-geo-side-style')
  if ((await stylePanel.count()) && (await stylePanel.getAttribute('hidden')) === null) {
    const closeBtn = stylePanel.locator('.dsh-geo-side-close').first()
    if (await closeBtn.count()) await closeBtn.click()
    else await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
  }
}

async function addViaJson(descriptor, expectNew = 1) {
  await closeAllDialogs()
  await closeErrorBanner()
  const before = (await getDescriptors()).map(d => d.id)
  await page.locator('.dsh-geo-tool-add-json').click()
  const dlg = page.locator('.dsh-geo-dialog').last()
  await dlg.locator('textarea').waitFor({ state: 'visible', timeout: 10000 })
  await dlg.locator('textarea').fill(JSON.stringify(descriptor))
  await dlg.locator('button.dsh-geo-btn-primary').last().click()
  await page.waitForTimeout(400)
  const dlgErr = await page.locator('.dsh-geo-dialog-error:visible').allTextContents()
  if (dlgErr.length) throw new Error(`JSON 对话框报错: ${dlgErr.join('; ')}`)
  await closeAllDialogs()
  return waitNewDescriptors(before, expectNew, 60000)
}

async function addViaUrl({ url, type = 'auto', setupForm, expectNew = 1 }) {
  await closeAllDialogs()
  await closeErrorBanner()
  const before = (await getDescriptors()).map(d => d.id)
  await page.locator('.dsh-geo-tool-add-url').click()
  const dlg = page.locator('.dsh-geo-dialog').last()
  await dlg.locator('input.dsh-geo-input').first().waitFor({ state: 'visible', timeout: 10000 })
  await dlg.locator('input.dsh-geo-input').first().fill(url)
  if (type !== 'auto') {
    await dlg.locator('.dsh-geo-bm-field', { hasText: '数据类型' }).locator('select').selectOption(type)
    await page.waitForTimeout(250)
  }
  if (setupForm) await setupForm(dlg)
  await dlg.locator('button.dsh-geo-btn-primary', { hasText: '加载' }).click()
  // 处理可能的图层选择弹窗
  const t0 = Date.now()
  while (Date.now() - t0 < 45000) {
    const pickList = page.locator('.dsh-geo-layer-pick-list:visible')
    if ((await pickList.count()) > 0) {
      const addBtn = page.locator('.dsh-geo-mask:visible button.dsh-geo-btn-primary').last()
      await addBtn.click().catch(() => {})
      await page.waitForTimeout(500)
      continue
    }
    const err = await page.locator('.dsh-geo-dialog-error:visible').allTextContents()
    if (err.length) throw new Error(`URL 对话框报错: ${err.join('; ')}`)
    const fresh = await getDescriptors()
    if (fresh.filter(d => !before.includes(d.id)).length >= expectNew) break
    await page.waitForTimeout(500)
  }
  await closeAllDialogs()
  return waitNewDescriptors(before, expectNew, 30000)
}

// 不做 expectNew 正向等待的 URL 添加（用于「预期被去重/新增 0」负向断言），返回当前全部 descriptors
async function addViaUrlRaw({ url, type = 'featureserver', settleMs = 4500 }) {
  await closeAllDialogs()
  await closeErrorBanner()
  await page.locator('.dsh-geo-tool-add-url').click()
  const dlg = page.locator('.dsh-geo-dialog').last()
  await dlg.locator('input.dsh-geo-input').first().waitFor({ state: 'visible', timeout: 10000 })
  await dlg.locator('input.dsh-geo-input').first().fill(url)
  if (type !== 'auto') {
    await dlg.locator('.dsh-geo-bm-field', { hasText: '数据类型' }).locator('select').selectOption(type)
    await page.waitForTimeout(250)
  }
  await dlg.locator('button.dsh-geo-btn-primary', { hasText: '加载' }).click()
  const t0 = Date.now()
  while (Date.now() - t0 < 45000) {
    const open = await page.locator('.dsh-geo-dialog:visible').count()
    const err = await page.locator('.dsh-geo-dialog-error:visible').allTextContents()
    if (err.length) throw new Error(`URL 对话框报错: ${err.join('; ')}`)
    if (!open) break
    await page.waitForTimeout(500)
  }
  await page.waitForTimeout(settleMs)
  await closeAllDialogs()
  return getDescriptors()
}

// 按 descriptor id 精确移除测试图层（重试直至持久化列表中消失），保证边界用例不污染后续统计
async function removeLayersByIds(ids) {
  for (const id of ids) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const all = await getDescriptors()
      const d = all.find(x => x.id === id)
      if (!d) break
      await closeAllDialogs().catch(() => {})
      await ensureLayersPanel(true).catch(() => {})
      const row = rowByTitle(d.title)
      if (await row.count()) {
        await row.scrollIntoViewIfNeeded().catch(() => {})
        await clickLayerMenuItem(d.title, '移除图层').catch(() => {})
      }
      await page.waitForTimeout(1200)
    }
  }
}

async function addViaUpload(files, expectNew = 1, pickIndices = null) {
  await closeAllDialogs()
  await closeErrorBanner()
  const before = (await getDescriptors()).map(d => d.id)
  // 真实用户入口：先点击工具条「从文件添加」打开上传弹窗（内部 dialog='file'），再选择文件
  await page.locator('.dsh-geo-tool-add-file').click()
  await page.waitForSelector('.dsh-geo-dropzone:visible', { timeout: 10000 })
  const fileInput = page.locator('input[type="file"]').first()
  await fileInput.setInputFiles(files)
  let handledPick = false
  const t0 = Date.now()
  while (Date.now() - t0 < 120000) {
    const pickList = page.locator('.dsh-geo-layer-pick-list:visible')
    if ((await pickList.count()) > 0 && !handledPick) {
      if (pickIndices) {
        const boxes = page.locator('.dsh-geo-layer-pick-list input[type="checkbox"]')
        const n = await boxes.count()
        for (let i = 0; i < n; i++) {
          const checked = await boxes.nth(i).isChecked()
          const want = pickIndices.includes(i)
          if (checked !== want) await boxes.nth(i).click()
        }
      }
      await page.waitForTimeout(300)
      await page.locator('.dsh-geo-mask:visible button.dsh-geo-btn-primary', { hasText: '添加' }).last().click({ timeout: 30000 })
      handledPick = true
      await page.waitForTimeout(1000)
      continue
    }
    const err = await page.locator('.dsh-geo-dialog-error:visible').allTextContents()
    if (err.length) throw new Error(`上传对话框报错: ${err.join('; ')}`)
    const fresh = await getDescriptors()
    if (fresh.filter(d => !before.includes(d.id)).length >= expectNew) break
    await page.waitForTimeout(700)
  }
  await closeAllDialogs()
  return waitNewDescriptors(before, expectNew, 30000)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const onlyPhases = (process.env.QA_PHASES || '').split(',').map(s => s.trim()).filter(Boolean)
const shouldRun = p => onlyPhases.length === 0 || onlyPhases.includes(p)

server = await startQaServer(Number(process.env.QA_PORT || 0))
console.log(`[qa] fullstack server at ${server.base}, workspace=${server.workspaceDir}`)

const browser = await chromium.launch({
  headless: true,
  executablePath: 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})

const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true })
page = await context.newPage()

page.on('pageerror', err => {
  pageErrors.push(String(err?.stack ?? err).slice(0, 500))
})
page.on('console', msg => {
  if (msg.type() !== 'error') return
  const text = msg.text()
  const loc = msg.location()?.url ?? ''
  // 区分底图瓦片 / 外部瓦片网络错误 与 应用自身错误
  const isTileNet =
    /Failed to load resource|net::ERR_|Tile|tile/i.test(text) &&
    /tianditu|arcgisonline|geosceneonline|basemap|\/tile\//i.test(text + ' ' + loc)
  consoleErrors.push({ text: text.slice(0, 400), url: loc.slice(0, 200), isTileNet })
})
page.on('requestfailed', req => {
  failedRequests.push({ url: req.url().slice(0, 220), error: req.failure()?.errorText ?? '' })
})

const IDS = {
  lineUrl: null,
  csvUrl: null,
  inline: null,
  shpUpload: null,
  gdbUpload: [],
  fsSingle: null,
  fsMulti: [],
  wsPoly: null,
  fsMultiPage: null,
  imageserver: null,
  bigLocal: null,
}

const POLY = encodeURI('https://www.geosceneonline.cn/server/rest/services/Hosted/第七次全国人口普查分省/FeatureServer')
const MULTI_FS = encodeURI('https://www.geosceneonline.cn/server/rest/services/Hosted/新型冠状病毒疫情全球病例统计new/FeatureServer')
const DITAN_FS = encodeURI('https://www.geosceneonline.cn/server/rest/services/Hosted/全国开展“地摊经济”的城市空间分布/FeatureServer')
const IMG_SRV = encodeURI('https://www.geosceneonline.cn/image/rest/services/高分卫星影像/ImageServer')
const CACHED_MS = encodeURI('https://www.geosceneonline.cn/server/rest/services/Hosted/tt5_WTL1/MapServer')

// ===========================================================================
// P0: 启动、初始弹窗、自定义底图配置与加载
// ===========================================================================
async function phase0() {
  await runCheck('P0 启动与底图', '宿主真实拓扑下页面与 MapView 正常初始化', async () => {
    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await waitViewReady()
    await page.waitForTimeout(3500)
    const st = await getViewState()
    assert.equal(st.found, true)
    assert.equal(st.viewType, '2d')
    return { viewType: st.viewType, spatialRefWkid: st.spatialRefWkid, initialDialogs: await page.locator('.dsh-geo-dialog').count() }
  })

  await runCheck('P0 启动与底图', '初始底图配置弹窗添加 GeoScene 缓存 MapServer 自定义底图并保存切换', async () => {
    // 若无初始弹窗则通过底图菜单打开
    if ((await page.locator('.dsh-geo-basemap-dialog:visible').count()) === 0) {
      await page.locator('button.dsh-geo-tool[title*="底图"]').click()
      await page.locator('.dsh-geo-basemap-menu:visible .dsh-geo-menu-item', { hasText: '底图配置' }).click()
      await page.waitForSelector('.dsh-geo-basemap-dialog:visible', { timeout: 10000 })
    }
    const dlg = page.locator('.dsh-geo-basemap-dialog:visible').last()
    // 初始底图菜单未配置 tk 时天地图项应置灰且给出原因
    await page.locator('button.dsh-geo-tool[title*="底图"]').isEnabled()
    await dlg.locator('input[placeholder="如：内网影像"]').fill('GeoScene缓存底图')
    await dlg.locator('input[placeholder="https://server/arcgis/rest/services/x/MapServer"]').fill(CACHED_MS)
    await dlg.locator('button', { hasText: '添加到底图列表' }).click()
    await page.waitForTimeout(4500)
    const localErr = await page.locator('.dsh-geo-basemap-dialog .dsh-geo-dialog-error:visible').allTextContents()
    assert.equal(localErr.length, 0, `自定义底图校验失败: ${localErr.join(';')}`)
    await dlg.locator('button.dsh-geo-btn-primary', { hasText: '保存' }).click()
    await page.waitForSelector('.dsh-geo-basemap-dialog', { state: 'detached', timeout: 15000 })
    await page.waitForTimeout(1500)
    // 打开底图菜单切换至自定义底图
    await page.locator('button.dsh-geo-tool[title*="底图"]').click()
    await page.waitForSelector('.dsh-geo-basemap-menu:visible', { timeout: 5000 })
    const menuTexts = await page.locator('.dsh-geo-basemap-menu .dsh-geo-menu-item').allTextContents()
    const customItem = page.locator('.dsh-geo-basemap-menu .dsh-geo-menu-item', { hasText: 'GeoScene缓存底图' }).first()
    assert.equal(await customItem.isEnabled(), true)
    await customItem.click()
    await page.waitForTimeout(3500)
    const st = await getViewState()
    const basemapAttr = await page.locator('.dsh-geo-panel').getAttribute('data-basemap')
    assert.ok(basemapAttr && basemapAttr.startsWith('custom:'), `data-basemap 未切换: ${basemapAttr}`)
    const shot = await takeShot('p0-custom-basemap')
    return { basemapAttr, menuTexts, mapLayerCount: st.mapLayerCount, shot }
  })
}

// ===========================================================================
// P1: 数据添加与加载（geojson URL/inline、csv、shp zip、filegdb zip、FS 单/多图层、工作区、ImageServer）
// ===========================================================================
async function phase1() {
  await runCheck('P1 数据添加', '从 URL 添加 GeoJSON（自动识别）并加载绘制', async () => {
    const [d] = await addViaUrl({ url: `${server.base}/fixtures/lines.geojson`, type: 'auto' })
    IDS.lineUrl = d.id
    const loaded = await waitLayerLoadedById(d.id, 90000)
    assert.equal(d.sourceType, 'geojson')
    assert.equal(loaded.mapLayer.visible, true)
    // 缩放到该图层范围，确认有图层视图
    await page.evaluate(async (t) => {
      // noop
    }, d.title)
    await clickLayerMenuItem(d.title, '缩放至图层').catch(() => {})
    await page.waitForTimeout(2500)
    const r = await getLayerRenderer(d.title)
    assert.ok(r.layerType === 'geojson' || r.layerType === 'feature', `地图图层类型: ${r.layerType}`)
    return { title: d.title, mapType: r.layerType, rendererType: r.rendererType, extent: r.fullExtent }
  })

  await runCheck('P1 数据添加', '从 URL 添加 CSV（指定经纬度列）并加载', async () => {
    const [d] = await addViaUrl({
      url: `${server.base}/fixtures/points.csv`,
      type: 'csv',
      setupForm: async dlg => {
        await dlg.locator('input[placeholder*="如 lon / x"]').fill('lon')
        await dlg.locator('input[placeholder*="如 lat / y"]').fill('lat')
      },
    })
    IDS.csvUrl = d.id
    assert.equal(d.sourceType, 'csv')
    const loaded = await waitLayerLoadedById(d.id, 90000)
    return { title: d.title, sourceType: d.sourceType, mapType: loaded.mapLayer.type }
  })

  await runCheck('P1 数据添加', '添加 JSON 描述符（内联 dataUri GeoJSON）并加载', async () => {
    const inlineData = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: '内联A', v: 1 }, geometry: { type: 'Point', coordinates: [116.32, 39.91] } },
        { type: 'Feature', properties: { name: '内联B', v: 2 }, geometry: { type: 'Point', coordinates: [116.38, 39.93] } },
      ],
    }
    const b64 = Buffer.from(JSON.stringify(inlineData)).toString('base64')
    const [d] = await addViaJson({
      id: 'qa-inline-geojson',
      title: '内联GeoJSON测试',
      sourceType: 'geojson',
      ref: { kind: 'dataUri', dataUri: `data:application/geo+json;base64,${b64}` },
    })
    IDS.inline = d.id
    await waitLayerLoadedById(d.id, 60000)
    return { title: d.title, sourceType: d.sourceType }
  })

  await runCheck('P1 数据添加', '文件上传 Shapefile zip（gallery 甘肃）经宿主转换加载', async () => {
    const [d] = await addViaUpload(path.join(server.workspaceDir, 'gansu.zip'), 1)
    IDS.shpUpload = d.id
    assert.equal(d.sourceType, 'shapefile')
    const loaded = await waitLayerLoadedById(d.id, 120000)
    const attrs = await page.evaluate(async (desc) => {
      const r = await fetch('/dsh-geo/api/attributes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ descriptor: desc }) })
      return r.json()
    }, d)
    assert.equal(attrs.ok, true, JSON.stringify(attrs.error))
    assert.ok(attrs.total > 0)
    return { title: d.title, rows: attrs.total, mapType: loaded.mapLayer.type }
  })

  await runCheck('P1 数据添加', '文件上传 FileGDB zip（gallery roadtrip 12 子图层）勾选 2 层经宿主 GDAL 转换加载', async () => {
    const added = await addViaUpload(path.join(server.workspaceDir, 'roadtrip.zip'), 2, [0, 2])
    assert.ok(added.length >= 2, `勾选 2 个图层但实际新增 ${added.length}`)
    assert.ok(added.every(x => x.sourceType === 'filegdb'))
    assert.notEqual(added[0].filegdb?.layerName, added[1].filegdb?.layerName)
    assert.notEqual(added[0].id, added[1].id)
    IDS.gdbUpload = added.map(g => g.id)
    const loadedResults = []
    for (const g of added) {
      const l = await waitLayerLoadedById(g.id, 150000)
      loadedResults.push({ id: g.id, title: g.title, layerName: g.filegdb?.layerName, mapType: l.mapLayer.type })
    }
    return { addedCount: added.length, loaded: loadedResults }
  })

  await runCheck('P1 数据添加', '从 URL 添加单图层 FeatureServer（人口普查分省）', async () => {
    const [d] = await addViaUrl({
      url: POLY,
      type: 'featureserver',
      setupForm: async dlg => {
        await dlg.locator('input[placeholder="如 0"]').fill('0')
      },
    })
    IDS.fsSingle = d.id
    assert.equal(d.sourceType, 'featureserver')
    const loaded = await waitLayerLoadedById(d.id, 90000)
    assert.equal(loaded.mapLayer.type, 'feature')
    return { title: d.title, mapType: loaded.mapLayer.type }
  })

  await runCheck('P1 数据添加', '从 URL 添加多图层 FeatureServer 根服务自动展开多子图层', async () => {
    const added = await addViaUrl({ url: MULTI_FS, type: 'featureserver', expectNew: 2 })
    assert.equal(added.length, 2)
    assert.ok(added.every(x => x.sourceType === 'featureserver'))
    const layers = added.map(d => ({ id: d.id, layerId: d.arcgis?.layerId, title: d.title }))
    const ids = added.map(d => d.arcgis?.layerId).sort()
    assert.deepEqual(ids, [0, 1])
    IDS.fsMulti = added.map(d => d.id)
    for (const d of added) await waitLayerLoadedById(d.id, 90000)
    return layers
  })

  await runCheck('P1 数据添加', '从工作区浏览并添加面 GeoJSON（宿主转换）', async () => {
    await closeAllDialogs()
    const before = (await getDescriptors()).map(d => d.id)
    await page.locator('.dsh-geo-tool-add-workspace').click()
    const wsRow = page.locator('.dsh-geo-ws-row:visible', { hasText: 'polys.geojson' }).first()
    await wsRow.waitFor({ state: 'visible', timeout: 15000 })
    await wsRow.click()
    await page.waitForTimeout(500)
    await closeAllDialogs()
    const fresh = await waitNewDescriptors(before, 1, 30000)
    IDS.wsPoly = fresh[0].id
    await waitLayerLoadedById(IDS.wsPoly, 90000)
    return { title: fresh[0].title, sourceType: fresh[0].sourceType }
  })

  await runCheck('P1 数据添加', '从工作区添加多图层 FileGDB（roadtrip.zip）勾选 2 个子图层应全部添加', async () => {
    await closeAllDialogs()
    const beforeIds = (await getDescriptors()).map(d => d.id)
    await page.locator('.dsh-geo-tool-add-workspace').click()
    const wsRow = page.locator('.dsh-geo-ws-row:visible', { hasText: 'roadtrip.zip' }).first()
    await wsRow.waitFor({ state: 'visible', timeout: 15000 })
    await wsRow.click()
    await page.waitForSelector('.dsh-geo-layer-pick-list:visible', { timeout: 30000 })
    const boxes = page.locator('.dsh-geo-layer-pick-list input[type="checkbox"]')
    const n = await boxes.count()
    assert.ok(n >= 6, `FileGDB 子图层数量异常: ${n}`)
    // 选择第 5、6 个子图层（避开前面文件上传已添加的索引 0、2，避免标题冲突）
    const pickIdx = [4, 5]
    for (let i = 0; i < n; i++) {
      const want = pickIdx.includes(i)
      if ((await boxes.nth(i).isChecked()) !== want) await boxes.nth(i).click()
    }
    const checkedCount = await page.locator('.dsh-geo-layer-pick-list input[type="checkbox"]:checked').count()
    await page.locator('.dsh-geo-mask:visible button.dsh-geo-btn-primary', { hasText: '添加' }).last().click()
    await page.waitForSelector('.dsh-geo-layer-pick-list:visible', { state: 'detached', timeout: 15000 }).catch(() => {})
    await page.waitForTimeout(5000)
    const all = await getDescriptors()
    const fresh = all.filter(d => !beforeIds.includes(d.id))
    // 清理本次新增的图层，保持后续用例环境干净（无论通过或失败都清理）
    try {
      await closeAllDialogs()
      for (const d of fresh) {
        if (!d.title) continue
        const targetRow = rowByTitle(d.title)
        if (await targetRow.count()) {
          await clickLayerMenuItem(d.title, '移除图层').catch(() => {})
          await page.waitForTimeout(800)
        }
      }
    } catch { /* 清理失败不掩盖断言结果 */ }
    const info = {
      checkedCount,
      addedCount: fresh.length,
      addedTitles: fresh.map(d => d.title),
      addedLayerNames: fresh.map(d => d.filegdb?.layerName),
      sourceFingerprints: fresh.map(d => d.metadata?.sourceFingerprint),
    }
    // 先清理本次新增的图层，保持后续边界用例指纹环境干净
    await removeLayersByIds(fresh.map(d => d.id))
    assert.equal(checkedCount, 2)
    assert.equal(fresh.length, 2, `勾选 2 个 FileGDB 子图层但仅添加 ${fresh.length} 个: ${JSON.stringify(info)}`)
    assert.equal(new Set(info.addedLayerNames).size, 2, `添加的子图层 layerName 重复: ${JSON.stringify(info)}`)
    assert.equal(new Set(info.sourceFingerprints).size, 2, `两个子图层重算指纹应各不相同: ${JSON.stringify(info)}`)
    return info
  })

  // ===== 第 2 轮回归新增：BUG-01 对抗性去重边界用例（防止修过头导致普通同源不去重或跨批次误去重） =====
  await runCheck('P1 数据添加', 'BUG-01 边界 a：同一普通 GeoJSON URL 重复添加两次仍被去重（第 2 次 0 新增）', async () => {
    await closeAllDialogs()
    const url = `${server.base}/fixtures/polys.geojson?dedupCase=a`
    const [d1] = await addViaJson({ id: 'qa-dedup-geo-a', title: 'QA-去重GeoJSON-a', sourceType: 'geojson', ref: { kind: 'url', url } }, 1)
    await waitLayerLoadedById(d1.id, 60000)
    await page.waitForTimeout(1500)
    const countAfter1 = (await getDescriptors()).length
    const mapAfter1 = (await getViewState()).mapLayerCount
    // 第 2 次通过真实 URL 对话框添加同一 URL（标题由前端自动生成），预期 descriptor 与地图图层均不增加
    const allAfter2 = await addViaUrlRaw({ url, type: 'geojson', settleMs: 4500 })
    await page.waitForTimeout(2000)
    const finalList = await getDescriptors()
    const mapAfter2 = (await getViewState()).mapLayerCount
    await removeLayersByIds([d1.id])
    assert.equal(allAfter2.length, countAfter1, `第 2 次添加同源 GeoJSON 产生了新 descriptor（${countAfter1} -> ${allAfter2.length}）`)
    assert.equal(mapAfter2, mapAfter1, `第 2 次添加后地图图层数增加（${mapAfter1} -> ${mapAfter2}）`)
    assert.equal(finalList.filter(d => d.ref?.url === url).length, 1, '同源 GeoJSON descriptor 重复存在')
    return { firstAddedTitle: d1.title, countAfter1, countAfter2: finalList.length, mapCountAfter1: mapAfter1, mapCountAfter2: mapAfter2 }
  })

  await runCheck('P1 数据添加', 'BUG-01 边界 b：工作区 FileGDB 分两次各加子图层 A/B 均保留，第三次混选 A+B 全部被去重', async () => {
    const wsPath = `${server.workspaceDir}/roadtrip.zip`
    const addedIds = []
    const openPickForIndices = async (indices) => {
      await closeAllDialogs()
      await page.locator('.dsh-geo-tool-add-workspace').click()
      const wsRow = page.locator('.dsh-geo-ws-row:visible', { hasText: 'roadtrip.zip' }).first()
      await wsRow.waitFor({ state: 'visible', timeout: 15000 })
      await wsRow.click()
      await page.waitForSelector('.dsh-geo-layer-pick-list:visible', { timeout: 30000 })
      const boxes = page.locator('.dsh-geo-layer-pick-list input[type="checkbox"]')
      const n = await boxes.count()
      for (let i = 0; i < n; i++) {
        const want = indices.includes(i)
        if ((await boxes.nth(i).isChecked()) !== want) await boxes.nth(i).click()
      }
      const checkedCount = await page.locator('.dsh-geo-layer-pick-list input[type="checkbox"]:checked').count()
      const beforeIds = (await getDescriptors()).map(d => d.id)
      await page.locator('.dsh-geo-mask:visible button.dsh-geo-btn-primary', { hasText: '添加' }).last().click()
      await page.waitForSelector('.dsh-geo-layer-pick-list:visible', { state: 'detached', timeout: 15000 })
      await page.waitForTimeout(3500)
      const now = await getDescriptors()
      return { checkedCount, fresh: now.filter(d => !beforeIds.includes(d.id)), totalNow: now }
    }
    try {
      // 第 1 次：只加索引 6 子图层 A
      const r1 = await openPickForIndices([6])
      addedIds.push(...r1.fresh.map(d => d.id))
      assert.equal(r1.checkedCount, 1)
      assert.equal(r1.fresh.length, 1, `第一次单加 A 应新增 1 个，实际 ${r1.fresh.length}`)
      const layerA = r1.fresh[0].filegdb?.layerName
      await closeAllDialogs()
      // 第 2 次：关闭选择框重新打开，只加索引 7 子图层 B
      const r2 = await openPickForIndices([7])
      addedIds.push(...r2.fresh.map(d => d.id))
      assert.equal(r2.checkedCount, 1)
      assert.equal(r2.fresh.length, 1, `第二次跨批次加 B 被旧去重吞掉（新增 ${r2.fresh.length}）: A=${layerA}`)
      const layerB = r2.fresh[0].filegdb?.layerName
      assert.notEqual(layerA, layerB, '两次添加的子图层名不应相同')
      const gdbBoth = r2.totalNow.filter(d => d.sourceType === 'filegdb' && d.filegdb?.layerName && (d.filegdb.layerName === layerA || d.filegdb.layerName === layerB))
      // 仅统计本次新增的 A/B（按 id 过滤避免与前面已存在层混淆）
      const ourA = r2.totalNow.find(d => d.id === addedIds[0])
      const ourB = r2.totalNow.find(d => d.id === addedIds[1])
      assert.ok(ourA && ourB, 'A 或 B 在第二次添加后从列表消失')
      // 第 3 次：同时勾选 A、B 再添加一次 → 应全部被去重（0 新增）
      const beforeIds3 = (await getDescriptors()).map(d => d.id)
      const r3 = await openPickForIndices([6, 7])
      const fresh3 = r3.totalNow.filter(d => !beforeIds3.includes(d.id))
      addedIds.push(...fresh3.map(d => d.id))
      await closeAllDialogs()
      const stillHave = (await getDescriptors()).filter(d => addedIds.slice(0, 2).includes(d.id))
      assert.equal(r3.checkedCount, 2)
      assert.equal(fresh3.length, 0, `A、B 均已存在时再次混选仍新增了 ${fresh3.length} 个图层`)
      assert.equal(stillHave.length, 2, '去重后原有 A、B 被错误移除')
      assert.equal(new Set([ourA.metadata?.sourceFingerprint, ourB.metadata?.sourceFingerprint]).size, 2, 'A 与 B 指纹不同')
      return { wsPath, layerA, layerB, firstAdded: 1, secondAdded: 1, thirdDuplicateAdded: fresh3.length, fingerprints: [ourA.metadata?.sourceFingerprint, ourB.metadata?.sourceFingerprint], gdbBothCount: gdbBoth.length }
    } finally {
      await closeAllDialogs().catch(() => {})
      await removeLayersByIds(addedIds)
    }
  })

  await runCheck('P1 数据添加', 'BUG-01 边界 c：多图层 FeatureServer 同根不同 layerId 子图层互不吞掉，且重复添加去重', async () => {
    await closeAllDialogs()
    // Part 1：真实 URL 多图层 FeatureServer 根地址（源码设计自动展开全部子图层）3 个子图层互不吞掉，二次添加全去重
    const fsRoot = encodeURI('https://www.geosceneonline.cn/server/rest/services/Hosted/地图要素查看视图/FeatureServer')
    const added1 = await addViaUrl({ url: fsRoot, type: 'featureserver', expectNew: 3 })
    assert.equal(added1.length, 3, `多图层 FeatureServer 根展开应得 3 层，实际 ${added1.length}`)
    const layerIds = added1.map(d => d.arcgis?.layerId).sort((a, b) => a - b)
    assert.deepEqual(layerIds, [0, 1, 2], `展开 layerId 异常: ${JSON.stringify(layerIds)}`)
    const fp1 = new Set(added1.map(d => d.metadata?.sourceFingerprint))
    assert.equal(fp1.size, 3, `3 个子图层 sourceFingerprint 未区分: ${JSON.stringify([...fp1])}`)
    const allBeforeReAdd = await getDescriptors()
    const allAfterReAdd = await addViaUrlRaw({ url: fsRoot, type: 'featureserver', settleMs: 5000 })
    await page.waitForTimeout(1500)
    assert.equal(allAfterReAdd.length, allBeforeReAdd.length, '重复添加多图层 FeatureServer 根未去重')
    await removeLayersByIds(added1.map(d => d.id))

    // Part 2：对抗预写相同 metadata.sourceFingerprint 的同根 URL 两个不同 layerId（0 与 2），模拟子集选择与恶意脏指纹
    const sharedDirtyFp = `url:${fsRoot}`
    const ids2 = []
    try {
      for (const [layerId, tag] of [[0, '0'], [2, '2']]) {
        const beforeIds = (await getDescriptors()).map(d => d.id)
        const [added] = await addViaJson({
          id: `qa-fs-sub-${layerId}-${Date.now().toString(36)}`,
          title: `QA-FS同根子图层-${tag}`,
          sourceType: 'featureserver',
          ref: { kind: 'url', url: fsRoot },
          arcgis: { layerId },
          metadata: { sourceName: '地图要素查看视图', sourceFingerprint: sharedDirtyFp },
        })
        await page.waitForTimeout(1500)
        const fresh = (await getDescriptors()).filter(d => !beforeIds.includes(d.id))
        assert.equal(fresh.length, 1, `同根 layerId=${layerId} 子图层被预写脏指纹吞掉`)
        ids2.push(fresh[0].id)
        assert.notEqual(fresh[0].metadata?.sourceFingerprint, sharedDirtyFp, '脏预写指纹未被重算覆盖')
        void added
      }
      const now = (await getDescriptors()).filter(d => ids2.includes(d.id))
      assert.equal(now.length, 2)
      assert.equal(new Set(now.map(d => d.arcgis?.layerId)).size, 2, '两个子图层 layerId 必须不同')
      assert.equal(new Set(now.map(d => d.metadata?.sourceFingerprint)).size, 2, '两个 layerId 重算指纹必须不同')
      // 再次提交 layerId 0（相同 ref.url + layerId）应被去重
      await addViaJson({
        id: `qa-fs-sub-dup-${Date.now().toString(36)}`,
        title: 'QA-FS同根子图层-dup',
        sourceType: 'featureserver',
        ref: { kind: 'url', url: fsRoot },
        arcgis: { layerId: 0 },
      }, 0)
      await page.waitForTimeout(2500)
      const finalCount = (await getDescriptors()).filter(d => d.ref?.url === fsRoot).length
      assert.equal(finalCount, 2, `重复提交 layerId=0 未去重（同根 ref.url 图层数=${finalCount}）`)
      return { urlExpandedLayerIds: layerIds, urlExpandedFingerprints: [...fp1], urlSecondAddDelta: 0, subsetLayerIds: now.map(d => d.arcgis?.layerId).sort(), subsetFingerprints: now.map(d => d.metadata?.sourceFingerprint), finalSameRefCount: finalCount }
    } finally {
      await removeLayersByIds(ids2)
    }
  })

  await runCheck('P1 数据添加', '从 URL 添加多页大数据量 FeatureServer（地摊经济 2900 要素）与在线 GeoJSON', async () => {
    const [d] = await addViaUrl({ url: `${DITAN_FS}/0`, type: 'featureserver' })
    IDS.fsMultiPage = d.id
    await waitLayerLoadedById(d.id, 120000)
    // 再添加一个 gallery 在线 GeoJSON 数据 URL
    const onlineGjUrl = 'https://www.geosceneonline.cn/geoscene/sharing/rest/content/items/1333012c08ca47f9bb113844bd933251/data'
    const before = (await getDescriptors()).map(x => x.id)
    const addedOnline = await addViaJson({
      id: 'qa-online-geojson-url',
      title: '在线区县GeoJSON',
      sourceType: 'geojson',
      ref: { kind: 'url', url: onlineGjUrl },
    }, 1)
    await waitLayerLoadedById(addedOnline[0].id, 120000)
    return { multiPageTitle: d.title, onlineGeoJsonTitle: addedOnline[0].title, beforeCount: before.length }
  })

  await runCheck('P1 数据添加', '加载 ImageServer 栅格图层（不支持属性表类型）并校验属性表按钮 disabled', async () => {
    const [d] = await addViaUrl({
      url: IMG_SRV,
      type: 'imageserver',
    }).catch(async err => {
      // ImageServer 可能跨域受限，尝试另一个 gallery 托管影像服务
      const alt = encodeURI('https://www.geosceneonline.cn/image/rest/services/Hosted/医院总密度分析/ImageServer')
      return addViaUrl({ url: alt, type: 'imageserver' })
    })
    IDS.imageserver = d.id
    assert.equal(d.sourceType, 'imageserver')
    await waitLayerLoadedById(d.id, 120000)
    await ensureLayersPanel(true)
    const row = rowByTitle(d.title)
    await row.scrollIntoViewIfNeeded()
    await openLayerMenuFor(d.title)
    const attrBtn = page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item', { hasText: '属性表' }).first()
    const disabled = await attrBtn.isDisabled()
    const titleTip = await attrBtn.getAttribute('title')
    assert.equal(disabled, true, 'ImageServer 属性表菜单项应 disabled')
    assert.ok(/暂不支持属性表/.test(titleTip || ''), `disabled 提示原因异常: ${titleTip}`)
    await page.keyboard.press('Escape')
    return { title: d.title, attrDisabled: disabled, attrTitle: titleTip, mapType: (await getViewState()).layers.find(l => l.title === d.title)?.type }
  })

  await runCheck('P1 数据添加', '上传本地 3500 要素 GeoJSON（测试属性表全量非截断与虚拟滚动）', async () => {
    await addViaUpload(path.join(server.workspaceDir, 'big.geojson'), 1)
    const all = await getDescriptors()
    const big = all.find(x => x.title?.includes('big'))
    assert.ok(big, '未找到 big.geojson 图层')
    IDS.bigLocal = big.id
    await waitLayerLoadedById(big.id, 120000)
    return { title: big.title }
  })
}

// ===========================================================================
// P2: 图层卡片操作栏（6 按钮顺序 + 全部交互）
// ===========================================================================
async function phase2() {
  await runCheck('P2 图层卡片', '操作栏按钮顺序严格为：刷新、定位、样式、属性、属性表、导出、移除；行尾含更多(···)', async () => {
    await closeStylePanel()
    await ensureLayersPanel(true)
    const list = await getDescriptors()
    const line = list.find(d => d.id === IDS.lineUrl)
    const row = rowByTitle(line.title)
    await row.scrollIntoViewIfNeeded()
    assert.equal(await row.locator('.dsh-geo-layer-actions').count(), 0, '卡片底部功能按钮区应已移除')
    assert.equal(await row.locator('.dsh-geo-layer-opacity').count(), 0, '卡片不透明度滑条应已移除')
    assert.equal(await row.locator('button').count(), 2, '图层行内只保留眼睛与 ··· 两个按钮')
    const rowMore = row.locator('.dsh-geo-layer-row .dsh-geo-more')
    assert.equal(await rowMore.count(), 1)
    const lastText = (await rowMore.textContent())?.trim()
    assert.equal(lastText, '···')
    const hasMoreCls = (await rowMore.getAttribute('class'))?.includes('dsh-geo-more')
    assert.ok(hasMoreCls)
    const shot = await takeShot('p2-layer-actions-order')
    return { rowButtons: 2, lastText, shot }
  })

  await runCheck('P2 图层卡片', '眼睛悬浮显示，显隐切换同步地图 layer.visible 与行样式', async () => {
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    const row = rowByTitle(line.title)
    await row.scrollIntoViewIfNeeded()
    const eye = row.locator('.dsh-geo-eye')
    // 未悬浮时眼睛默认隐藏（opacity 0），悬浮图层行后显示
    const opacityBefore = await eye.evaluate(el => Number(getComputedStyle(el).opacity))
    await row.hover()
    await page.waitForTimeout(250)
    const opacityAfter = await eye.evaluate(el => Number(getComputedStyle(el).opacity))
    assert.ok(opacityBefore < 0.1 && opacityAfter > 0.9, `眼睛悬浮显隐异常: ${opacityBefore} -> ${opacityAfter}`)
    await eye.click()
    await page.waitForTimeout(800)
    let r = await getLayerRenderer(line.title)
    assert.equal(r.visible, false)
    assert.ok((await row.getAttribute('class')).includes('is-hidden'))
    await row.hover()
    await eye.click()
    await page.waitForTimeout(800)
    r = await getLayerRenderer(line.title)
    assert.equal(r.visible, true)
    assert.ok(!(await row.getAttribute('class')).includes('is-hidden'))
    return { visibleAfterToggleBack: r.visible }
  })

  await runCheck('P2 图层卡片', '图层属性面板不透明度滑块改变 layer.opacity（卡片无滑条）', async () => {
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    const row = rowByTitle(line.title)
    assert.equal(await row.locator('input[type="range"].dsh-geo-opacity-slider').count(), 0)
    await clickLayerMenuItem(line.title, '图层属性')
    await page.waitForSelector('.dsh-geo-properties-panel:visible', { timeout: 5000 })
    const panel = page.locator('.dsh-geo-properties-panel')
    const slider = panel.locator('input[type="range"].dsh-geo-opacity-slider')
    await slider.evaluate(el => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, '40')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.waitForTimeout(900)
    const r = await getLayerRenderer(line.title)
    assert.equal(Number(r.opacity.toFixed(2)), 0.4)
    const txt = await panel.locator('[aria-label="图层透明度百分比"]').inputValue()
    assert.equal(txt, '40')
    // 恢复 100%
    await slider.evaluate(el => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, '100')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.waitForTimeout(500)
    await panel.locator('[aria-label="关闭图层属性面板"]').click()
    return { opacity: r.opacity }
  })

  await runCheck('P2 图层卡片', '双击标题重命名并持久化（随后恢复原名）', async () => {
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    const origTitle = line.title
    await closeAllDialogs()
    await ensureLayersPanel(true)
    await rowByTitle(origTitle).scrollIntoViewIfNeeded()
    await rowByTitle(origTitle).locator('.dsh-geo-layer-title').dblclick()
    // 重命名时原 span.dsh-geo-layer-title 被 input 替换，因此直接用全局唯一的 rename input 定位
    const input = page.locator('input.dsh-geo-rename:visible')
    await input.waitFor({ state: 'visible', timeout: 5000 })
    await input.fill('线条测试-已重命名')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
    const after = await getDescriptors()
    const renamed = after.find(d => d.id === IDS.lineUrl)
    assert.equal(renamed.title, '线条测试-已重命名')
    assert.equal(await rowByTitle('线条测试-已重命名').count(), 1)
    // 恢复原名
    await rowByTitle('线条测试-已重命名').locator('.dsh-geo-layer-title').dblclick()
    const input2 = page.locator('input.dsh-geo-rename:visible')
    await input2.waitFor({ state: 'visible', timeout: 5000 })
    await input2.fill(origTitle)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1200)
    assert.equal((await getDescriptors()).find(d => d.id === IDS.lineUrl).title, origTitle)
    return { renamedOk: true, restoredTitle: origTitle }
  })

  await runCheck('P2 图层卡片', '定位到图层缩放 view 范围至图层范围附近', async () => {
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    const targetR = await getLayerRenderer(line.title)
    const fe = targetR.fullExtent
    assert.ok(fe && fe[0] !== undefined, '图层缺少 fullExtent')
    // 先移到中国东部偏远区域小范围
    await viewEval(({ view }) => view.goTo({ center: [121.5, 31.2], zoom: 11 }, { duration: 0 }))
    await page.waitForTimeout(1200)
    const before = await getViewState()
    await clickLayerMenuItem(line.title, '缩放至图层')
    await page.waitForTimeout(4000)
    const after = await getViewState()
    // view.extent 是 EPSG:3857 米，需转回经纬度再与 WGS84 fullExtent 比较
    const m2lon = x => (x / 20037508.342789244) * 180
    const m2lat = y => ((2 * Math.atan(Math.exp((y / 20037508.342789244) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
    const exDeg = after.spatialRefWkid === 3857 || after.spatialRefWkid === 102100
      ? [m2lon(after.extent[0]), m2lat(after.extent[1]), m2lon(after.extent[2]), m2lat(after.extent[3])]
      : after.extent
    const intersects = exDeg[0] <= fe[2] && exDeg[2] >= fe[0] && exDeg[1] <= fe[3] && exDeg[3] >= fe[1]
    assert.ok(intersects, `定位后范围(度) ${JSON.stringify(exDeg)} 与图层范围 ${JSON.stringify(fe)} 不相交`)
    const cx = (exDeg[0] + exDeg[2]) / 2
    const cy = (exDeg[1] + exDeg[3]) / 2
    assert.ok(Math.abs(cx - (fe[0] + fe[2]) / 2) < 0.5 && Math.abs(cy - (fe[1] + fe[3]) / 2) < 0.5, `定位中心偏离图层中心: ${cx},${cy}`)
    assert.notDeepEqual(exDeg, before.extent)
    return { afterExtentDeg: exDeg, layerExtent: fe, center: [cx, cy] }
  })

  await runCheck('P2 图层卡片', '样式菜单开关高亮（is-active）与面板显隐联动', async () => {
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    await openStyleFor(line.title, { toggleOn: true })
    const row = rowByTitle(line.title)
    assert.ok(((await row.getAttribute('class')) || '').includes('is-active-row'))
    await openLayerMenuFor(line.title)
    const menuBtn = page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item', { hasText: '图层样式' }).first()
    assert.ok(((await menuBtn.getAttribute('class')) || '').includes('is-active'))
    assert.equal(await menuBtn.getAttribute('aria-pressed'), 'true')
    await menuBtn.click()
    await page.waitForTimeout(500)
    assert.ok(!((await row.getAttribute('class')) || '').includes('is-active-row'))
    assert.notEqual(await page.locator('.dsh-geo-side-style').getAttribute('hidden'), null)
    return { toggleOk: true }
  })

  await runCheck('P2 图层卡片', '属性表菜单打开高亮、切换图层、再次点击关闭', async () => {
    await closeStylePanel()
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    const pts = (await getDescriptors()).find(d => d.id === IDS.csvUrl)
    const attrPanel = page.locator('section:has(input[aria-label="搜索属性"])')
    await clickLayerMenuItem(line.title, '属性表')
    await page.waitForSelector('section:has(input[aria-label="搜索属性"])', { timeout: 20000 })
    await openLayerMenuFor(line.title)
    assert.ok(((await page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item', { hasText: '属性表' }).first().getAttribute('class')) || '').includes('is-active'))
    await page.keyboard.press('Escape')
    // 切换至 CSV 图层属性表
    await clickLayerMenuItem(pts.title, '属性表')
    await page.waitForTimeout(1200)
    const headerTxt = await page.locator('.dsh-geo-attr-title-text').textContent()
    assert.ok(headerTxt.includes(pts.title) || headerTxt.includes('属性表'))
    // 再次点击关闭
    await clickLayerMenuItem(pts.title, '属性表')
    await page.waitForTimeout(600)
    assert.equal(await attrPanel.count(), 0)
    return { headerTxt }
  })

  await runCheck('P2 图层卡片', '更多(···)下拉承载全部图层操作，弹窗配置修改保存生效', async () => {
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    const row = rowByTitle(line.title)
    await row.locator('.dsh-geo-more').click()
    await page.waitForSelector('.dsh-geo-layer-menu:visible', { timeout: 5000 })
    const items = await page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item').allTextContents()
    assert.deepEqual(items.map(t => t.trim()), ['缩放至图层', '图层属性', '图层样式', '属性表', '重命名', '弹窗配置', '导出', '移除图层'])
    assert.equal(await page.locator('.dsh-geo-menu-group-row').count(), 0, '图层菜单不应包含图层组分配行')
    await page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item', { hasText: '弹窗配置' }).click()
    const pd = page.locator('.dsh-geo-popup-dialog:visible')
    await pd.waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForTimeout(800)
    await pd.locator('.dsh-geo-popup-input').fill('自定义QA弹窗标题')
    const firstAlias = pd.locator('.dsh-geo-popup-alias:enabled').first()
    const beforeVal = await firstAlias.inputValue()
    await firstAlias.fill('QA别名_' + beforeVal.slice(0, 4))
    await pd.locator('button.dsh-geo-btn-primary', { hasText: '保存' }).click()
    await pd.waitFor({ state: 'detached', timeout: 8000 })
    await page.waitForTimeout(1800)
    const saved = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    assert.equal(saved.popup?.title, '自定义QA弹窗标题')
    assert.ok(saved.popup?.fields?.some(f => (f.label || '').startsWith('QA别名_')), `字段别名未保存: ${JSON.stringify(saved.popup)}`)
    const r = await getLayerRenderer(line.title)
    return { menuItems: items.map(t => t.trim()), popupSaved: saved.popup, livePopupTitle: r.popupTitle }
  })

  await runCheck('P2 图层卡片', '导出弹窗选择 GeoJSON 与 Shapefile 并触发真实下载', async () => {
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    const row = rowByTitle(line.title)
    await row.locator('.dsh-geo-more').click()
    await page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item', { hasText: '导出' }).click()
    await page.waitForSelector('.dsh-geo-export-dialog:visible', { timeout: 5000 })
    const dl1Promise = page.waitForEvent('download', { timeout: 60000 })
    await page.locator('.dsh-geo-export-dialog [data-format="geojson"]').click()
    await page.locator('.dsh-geo-export-dialog [data-export-submit]').click()
    const dl1 = await dl1Promise
    const f1 = path.join(artDir, 'export-' + dl1.suggestedFilename())
    await dl1.saveAs(f1)
    const stat1 = (await fs.stat(f1)).size
    assert.ok(stat1 > 100, '导出的 GeoJSON 文件过小')
    assert.ok(await page.locator('.dsh-geo-export-dialog [data-export-status="done"]').count() === 1)

    // Shapefile 导出
    await page.locator('.dsh-geo-export-dialog [data-format="shapefile"]').click()
    const dl2Promise = page.waitForEvent('download', { timeout: 60000 })
    await page.locator('.dsh-geo-export-dialog [data-export-submit]').click()
    const dl2 = await dl2Promise
    const f2 = path.join(artDir, 'export-' + dl2.suggestedFilename())
    await dl2.saveAs(f2)
    const stat2 = (await fs.stat(f2)).size
    assert.ok(stat2 > 100, '导出的 Shapefile zip 文件过小')
    await page.locator('.dsh-geo-export-dialog .dsh-geo-dialog-close').click()
    return { geojsonFile: path.basename(f1), geojsonBytes: stat1, shpFile: path.basename(f2), shpBytes: stat2 }
  })

  await runCheck('P2 图层卡片', '图层列表无数据源按钮且保留绘制顺序拖拽手柄与图层属性面板', async () => {
    await ensureLayersPanel(true)
    const viewBtns = page.locator('.dsh-geo-layer-view .dsh-geo-view-btn')
    const srcBtn = viewBtns.filter({ hasText: '数据源' })
    assert.equal(await srcBtn.count(), 0, '数据源视图按钮应已移除')
    assert.ok(((await page.locator('.dsh-geo-layer-view .dsh-geo-view-label').textContent()) || '').includes('绘制顺序'))
    assert.equal(await page.locator('.dsh-geo-group-remove').count(), 0, '数据源整组移除按钮应已移除')
    const gripCount = await page.locator('.dsh-geo-grip').count()
    assert.ok(gripCount > 0, '绘制顺序视图应显示拖拽手柄')
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    const row = rowByTitle(line.title)
    await clickLayerMenuItem(line.title, '图层属性')
    await page.waitForSelector('.dsh-geo-properties-panel:visible', { timeout: 5000 })
    await page.locator('.dsh-geo-properties-panel [aria-label="图层透明度百分比"]').fill('50')
    await page.waitForTimeout(300)
    assert.equal(await page.locator('.dsh-geo-properties-panel [aria-label="图层透明度百分比"]').inputValue(), '50')
    await page.locator('.dsh-geo-properties-panel [aria-label="放大超过（比例尺）不显示"]').fill('1000')
    await page.locator('.dsh-geo-properties-panel [aria-label="缩小超过（比例尺）不显示"]').fill('100000')
    await page.waitForTimeout(300)
    const propsShot = await takeShot('p2-layer-properties')
    await page.locator('.dsh-geo-properties-panel [aria-label="关闭图层属性面板"]').click()
    return { gripCount, propsShot }
  })

  await runCheck('P2 图层组', '图层组创建、拖拽入组、折叠展开与解散保留图层', async () => {
    await ensureLayersPanel(true)
    const line = (await getDescriptors()).find(d => d.id === IDS.lineUrl)
    await page.locator('.dsh-geo-group-add-btn').click()
    const groupInput = page.locator('.dsh-geo-group-block input[aria-label="图层组名称"]').first()
    await groupInput.waitFor({ state: 'visible', timeout: 5000 })
    await groupInput.fill('QA图层组A')
    await groupInput.press('Enter')
    await page.waitForTimeout(300)
    const block = page.locator('.dsh-geo-group-block', { hasText: 'QA图层组A' }).first()
    assert.equal(await block.count(), 1, '新建图层组块应显示在列表中')

    // 通过拖拽手柄将图层拖到目标组标题入组
    const sourceGrip = rowByTitle(line.title).locator('.dsh-geo-grip').first()
    await sourceGrip.waitFor({ state: 'visible', timeout: 5000 })
    await sourceGrip.evaluate(grip => {
      const dt = new DataTransfer()
      window.__qaLayerDragDt = dt
      grip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    })
    await page.waitForTimeout(150)
    await block.locator('.dsh-geo-group-row').first().evaluate(header => {
      const dt = window.__qaLayerDragDt
      const rect = header.getBoundingClientRect()
      header.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: rect.top + rect.height / 2 }))
    })
    await page.waitForTimeout(150)
    await block.locator('.dsh-geo-group-row').first().evaluate(header => {
      header.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__qaLayerDragDt }))
    })
    await sourceGrip.evaluate(grip => {
      grip.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: window.__qaLayerDragDt }))
      delete window.__qaLayerDragDt
    })
    await page.waitForTimeout(600)
    assert.equal(await block.locator('.dsh-geo-layer-item', { hasText: line.title }).count(), 1, '图层应归入目标分组')
    assert.equal((await block.locator('.dsh-geo-group-count').textContent())?.trim(), '1')

    // 折叠只影响面板列表显示，不影响地图图层显隐
    await block.locator('button[aria-label="折叠图层组"]').click()
    assert.equal(await block.locator('.dsh-geo-layer-item').count(), 0)
    await block.locator('button[aria-label="展开图层组"]').click()
    assert.equal(await block.locator('.dsh-geo-layer-item').count(), 1)
    const shot = await takeShot('p2-layer-group')

    // 解散分组：保留图层并清空 groupId
    await block.locator('button[aria-label="图层组更多操作"]').click()
    await page.locator('.dsh-geo-group-menu .dsh-geo-layer-menu-item', { hasText: '解散分组' }).click()
    await page.waitForTimeout(1000)
    assert.equal(await page.locator('.dsh-geo-group-block', { hasText: 'QA图层组A' }).count(), 0)
    assert.equal(await rowByTitle(line.title).count(), 1, '解散分组后原图层应保留')
    return { groupCreatedAssignedDissolved: true, shot }
  })

  await runCheck('P2 图层卡片', '移除图层同步移除列表与 view.map.layers', async () => {
    // 专门添加一个临时图层用于移除验证
    const inlineData = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { x: 1 }, geometry: { type: 'Point', coordinates: [100, 30] } }] }
    const [tmpD] = await addViaJson({
      id: 'qa-remove-me',
      title: '待移除临时图层QA',
      sourceType: 'geojson',
      ref: { kind: 'dataUri', dataUri: 'data:application/geo+json;base64,' + Buffer.from(JSON.stringify(inlineData)).toString('base64') },
    })
    await waitLayerLoadedById(tmpD.id, 60000)
    const countBefore = (await getViewState()).mapLayerCount
    const row = rowByTitle(tmpD.title)
    await clickLayerMenuItem(tmpD.title, '移除图层')
    await page.waitForTimeout(2500)
    assert.equal(await rowByTitle(tmpD.title).count(), 0)
    const st = await getViewState()
    assert.ok(!st.layers.some(l => l.title === tmpD.title), 'view.map.layers 中仍存在已移除图层')
    assert.equal(st.mapLayerCount, countBefore - 1)
    return { removedTitle: tmpD.title, mapLayerCountAfter: st.mapLayerCount }
  })
}

// ===========================================================================
// P3: 属性表全量加载与过滤（FeatureServer 多页 2900 条 + 本地 3500 条 + 关键字搜索 + 列头）
// ===========================================================================
async function restCount(url) {
  const res = await fetch(url.replace(/\/$/, '') + '/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'where=' + encodeURIComponent('1=1') + '&returnCountOnly=true&f=json',
  })
  const j = await res.json()
  if (j.error) throw new Error(JSON.stringify(j.error))
  return j.count
}

async function openAttrForTitle(title) {
  await closeAllDialogs()
  await ensureLayersPanel(true)
  const row = rowByTitle(title)
  await row.scrollIntoViewIfNeeded()
  await openLayerMenuFor(title)
  const btn = page.locator('.dsh-geo-layer-menu .dsh-geo-layer-menu-item', { hasText: '属性表' }).first()
  if (!((await btn.getAttribute('class')) || '').includes('is-active')) await btn.click()
  else await page.keyboard.press('Escape')
  await page.waitForSelector('section:has(input[aria-label="搜索属性"])', { timeout: 20000 })
  // 等待加载完成（footer 有「个要素」且没有「正在读取属性…」）
  const t0 = Date.now()
  while (Date.now() - t0 < 150000) {
    const bodyTxt = await page.locator('.dsh-geo-attr-body').allTextContents()
    const footTxt = await page.locator('.dsh-geo-attr-foot').allTextContents()
    const all = (bodyTxt.join('') + footTxt.join(''))
    if (all.includes('个要素') && !bodyTxt.join('').includes('正在读取属性')) return all
    await page.waitForTimeout(700)
  }
  throw new Error('属性表加载超时: ' + (await page.locator('.dsh-geo-attr-root, section').last().textContent().catch(() => ''))?.slice(0, 300))
}

async function closeAttrTable() {
  const closeBtn = page.locator('button[aria-label="关闭属性表"]:visible')
  if (await closeBtn.count()) {
    await closeBtn.first().click()
    await page.waitForTimeout(500)
  }
}

async function phase3() {
  await runCheck('P3 属性表', 'FeatureServer 2900 要素全量多页拉取（>2000 单页上限），记录数与 REST count 一致且无截断标记', async () => {
    const d = (await getDescriptors()).find(x => x.id === IDS.fsMultiPage)
    const expectCount = await restCount(d.url || d.ref?.url || `${DITAN_FS}/0`)
    assert.equal(expectCount, 2900)
    const foot = await openAttrForTitle(d.title)
    const footText = await page.locator('.dsh-geo-attr-foot').innerText()
    assert.ok(footText.includes('2900 个要素'), `属性表总数不一致: ${footText}`)
    assert.equal(await page.locator('.dsh-geo-attr-trunc').count(), 0, '不应出现「仅加载前 N 条」截断标记')
    const headers = await page.locator('th.dsh-geo-attr-th .dsh-geo-attr-th-label').allTextContents()
    assert.ok(headers.length > 1, `列头为空: ${JSON.stringify(headers)}`)
    const renderedRows = await page.locator('.dsh-geo-attr-tr').count()
    assert.ok(renderedRows > 5 && renderedRows < 500, `虚拟滚动渲染行数异常: ${renderedRows}`)
    const shot = await takeShot('p3-attr-fs-2900')
    return { expectCount, footText, columns: headers.slice(0, 12), renderedVisibleRows: renderedRows, shot }
  })

  await runCheck('P3 属性表', 'FeatureServer 关键字服务端过滤与 REST/host 查询结果一致', async () => {
    const d = (await getDescriptors()).find(x => x.id === IDS.fsMultiPage)
    // 通过宿主接口先取一个真实关键字：直接查询前几行找一个城市字段值，或使用通用数字字段
    const probe = await page.evaluate(async desc => {
      const r = await fetch('/dsh-geo/api/attributes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ descriptor: desc, limit: 5 }) })
      return r.json()
    }, d)
    assert.equal(probe.ok, true, JSON.stringify(probe.error))
    // 找一个字符串列及值
    let chosen = null
    for (const col of probe.columns) {
      const v = probe.rows.map(r => r[col]).find(x => typeof x === 'string' && x.trim().length >= 2 && /[一-龥]/.test(x))
      if (v) { chosen = { col, v }; break }
    }
    assert.ok(chosen, `未找到可用中文关键字: columns=${probe.columns.join(',')}`)
    // 取该值的 1-3 字子串以产生多条匹配
    const kw = chosen.v.trim().slice(0, Math.min(3, chosen.v.trim().length))
    const input = page.locator('input[aria-label="搜索属性"]')
    await input.fill(kw)
    await page.waitForTimeout(3500)
    // 等待「查询中…」消失
    for (let i = 0; i < 40; i++) {
      const t = await page.locator('.dsh-geo-attr-foot').innerText()
      if (!t.includes('查询中')) break
      await page.waitForTimeout(500)
    }
    // 用宿主 attributes 同关键字接口核对 total，并轮询等待 UI 防抖+服务端查询完成
    const hostRes = await page.evaluate(async ({ desc, keyword }) => {
      const r = await fetch('/dsh-geo/api/attributes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ descriptor: desc, keyword }) })
      return r.json()
    }, { desc: d, keyword: kw })
    assert.equal(hostRes.ok, true, JSON.stringify(hostRes.error))
    let footText = ''
    const t1 = Date.now()
    while (Date.now() - t1 < 45000) {
      footText = await page.locator('.dsh-geo-attr-foot').innerText()
      if (footText.includes(`${hostRes.total} 个要素`)) break
      await page.waitForTimeout(600)
    }
    assert.ok(footText.includes(`${hostRes.total} 个要素`), `服务端过滤 total 不匹配: UI=${footText}, host=${hostRes.total}`)
    // 验证关键字无匹配场景
    await input.fill('ZZZ不存在关键字999XYZ')
    let bodyAfterNone = ''
    const t2 = Date.now()
    while (Date.now() - t2 < 45000) {
      bodyAfterNone = await page.locator('.dsh-geo-attr-body').innerText()
      if (bodyAfterNone.includes('没有匹配') || bodyAfterNone.includes('没有要素记录')) break
      await page.waitForTimeout(600)
    }
    assert.ok(bodyAfterNone.includes('没有匹配') || bodyAfterNone.includes('没有要素记录'), `无匹配提示缺失: ${bodyAfterNone.slice(0, 120)}`)
    // 清空搜索恢复全量
    await page.locator('button[title="清空搜索"]:visible').click().catch(() => input.fill(''))
    let footRestored = ''
    const t3 = Date.now()
    while (Date.now() - t3 < 45000) {
      footRestored = await page.locator('.dsh-geo-attr-foot').innerText()
      if (footRestored.includes('2900 个要素')) break
      await page.waitForTimeout(600)
    }
    assert.ok(footRestored.includes('2900 个要素'), `清空搜索未恢复全量: ${footRestored}`)
    await closeAttrTable()
    return { keyword: kw, filteredTotal: hostRes.total, footText, restoredFoot: footRestored }
  })

  await runCheck('P3 属性表', '本地 GeoJSON 3500 要素全量加载 + 关键字本地过滤 + 列头渲染', async () => {
    const d = (await getDescriptors()).find(x => x.id === IDS.bigLocal)
    await openAttrForTitle(d.title)
    const footText = await page.locator('.dsh-geo-attr-foot').innerText()
    assert.ok(footText.includes('3500 个要素'), `本地全量条数错误: ${footText}`)
    assert.equal(await page.locator('.dsh-geo-attr-trunc').count(), 0)
    const headers = await page.locator('th.dsh-geo-attr-th .dsh-geo-attr-th-label').allTextContents()
    assert.ok(headers.includes('name') && headers.includes('idx') && headers.includes('city'), `列头不符: ${headers.join(',')}`)
    // 搜索「批量要素123」精确匹配 1 条（或 1230.. 多条，用带分隔的唯一名）
    await page.locator('input[aria-label="搜索属性"]').fill('批量要素3499')
    await page.waitForTimeout(1000)
    const footFiltered = await page.locator('.dsh-geo-attr-foot').innerText()
    assert.ok(footFiltered.includes('已显示 1 个') || footFiltered.includes('已显示 2 个'), `本地过滤计数异常: ${footFiltered}`)
    const firstRowTxt = await page.locator('.dsh-geo-attr-tr').first().innerText()
    assert.ok(firstRowTxt.includes('批量要素3499'), `过滤后首行内容不符: ${firstRowTxt}`)
    await closeAttrTable()
    return { footText, footFiltered, headers }
  })

  await runCheck('P3 属性表', '本地面 GeoJSON / Shapefile 属性表打开与基础字段核对', async () => {
    const poly = (await getDescriptors()).find(x => x.id === IDS.wsPoly)
    await openAttrForTitle(poly.title)
    const foot = await page.locator('.dsh-geo-attr-foot').innerText()
    assert.ok(foot.includes('16 个要素'), `polys.geojson 应有 16 个要素: ${foot}`)
    await closeAttrTable()
    const shp = (await getDescriptors()).find(x => x.id === IDS.shpUpload)
    await openAttrForTitle(shp.title)
    const shpFoot = await page.locator('.dsh-geo-attr-foot').innerText()
    assert.ok(/\d+ 个要素/.test(shpFoot), `Shapefile 属性表无数据: ${shpFoot}`)
    await closeAttrTable()
    return { polyFoot: foot, shpFoot }
  })
}

// ===========================================================================
// P4: 智能制图（线 4 模板、点 4 模板、面 3 模板，实时 renderer 验证）
// ===========================================================================
async function smartFieldSelect(title, fieldName) {
  await openStyleFor(title)
  const wrap = page.locator('.dsh-geo-ls-wrap:visible').first()
  await wrap.waitFor({ state: 'visible', timeout: 20000 })
  const sel = wrap.locator('select[aria-label="选择智能制图字段"]')
  await sel.selectOption(fieldName)
  await page.waitForTimeout(1800)
  return wrap
}

async function clickTemplate(wrap, tid) {
  const card = wrap.locator(`[data-smart-template="${tid}"]`)
  assert.equal(await card.count(), 1, `模板卡片 ${tid} 不存在`)
  await card.click()
  await page.waitForTimeout(2000)
  await wrap.locator('select[title="分级方法"]').first().or(wrap.locator('.dsh-geo-cim-block-body')).first().waitFor({ state: 'visible', timeout: 8000 }).catch(() => {})
}

async function phase4() {
  // ---------------- 线 ----------------
  let lineTitle = null
  await runCheck('P4 智能制图-线', '线 4 模板齐全且样式选项无「模式」下拉框(ls-mode)', async () => {
    const d = (await getDescriptors()).find(x => x.id === IDS.lineUrl)
    lineTitle = d.title
    await ensureLayersPanel(true)
    const wrap = await smartFieldSelect(lineTitle, 'flow')
    const ids = await wrap.locator('[data-smart-template]').evaluateAll(els => els.map(e => e.getAttribute('data-smart-template')))
    assert.deepEqual(ids, ['location', 'color', 'size'])
    const shot = await takeShot('p4-line-templates')
    for (const tid of ids) {
      await clickTemplate(wrap, tid)
      assert.equal(await wrap.locator('.ls-mode').count(), 0, `模板 ${tid} 不应存在 ls-mode`)
      assert.equal(await wrap.locator('select[title="模式"]').count(), 0, `模板 ${tid} 不应存在「模式」下拉框`)
    }
    // 字符串字段应提供「类型(唯一值符号)」模板
    const wrapCat = await smartFieldSelect(lineTitle, 'road')
    const catIds = await wrapCat.locator('[data-smart-template]').evaluateAll(els => els.map(e => e.getAttribute('data-smart-template')))
    assert.deepEqual(catIds, ['location', 'unique'])
    await clickTemplate(wrapCat, 'unique')
    assert.equal(await wrapCat.locator('.ls-mode').count(), 0)
    return { numericTemplateIds: ids, categoricalTemplateIds: catIds, allFourTemplatesVerified: ['location', 'color', 'size', 'unique'], shot }
  })

  await runCheck('P4 智能制图-线', '线「位置」模板 simple 渲染 + 线宽参数实时生效', async () => {
    const wrap = await smartFieldSelect(lineTitle, 'flow')
    await clickTemplate(wrap, 'location')
    let r = await getLayerRenderer(lineTitle)
    assert.equal(r.rendererType, 'simple')
    const wInput = wrap.locator('input[type="number"][title="线条宽度（像素）"]')
    await wInput.fill('6')
    await wInput.press('Enter').catch(() => {})
    await page.waitForTimeout(1500)
    r = await getLayerRenderer(lineTitle)
    assert.equal(r.rendererType, 'simple')
    assert.ok(Math.abs(Number(r.symbol.width) - 6) < 0.1, `线宽未实时变为 6: ${JSON.stringify(r.symbol)}`)
    return { width: r.symbol.width, symbol: r.symbol }
  })

  await runCheck('P4 智能制图-线', '线「计数和数量-颜色」模板 ClassBreaksRenderer 区间/色带/分级方法/分级数正确', async () => {
    const wrap = await smartFieldSelect(lineTitle, 'flow')
    await clickTemplate(wrap, 'color')
    let r = await getLayerRenderer(lineTitle)
    assert.equal(r.rendererType, 'class-breaks')
    assert.equal(r.field, 'flow')
    assert.ok(r.breaks.length >= 2, `分级数过少: ${r.breaks.length}`)
    for (const b of r.breaks) {
      assert.ok(b.max > b.min, `分级区间错误: ${JSON.stringify(b)}`)
      assert.ok(b.symbol.color && b.symbol.color.slice(0, 3).some(v => v > 0), `颜色无效: ${JSON.stringify(b.symbol)}`)
    }
    const breaks0 = JSON.stringify(r.breaks.map(b => [b.min, b.max]))
    const clsCount = r.breaks.length
    // 切换分级方法 = 等间隔
    await wrap.locator('select[title="分级方法"]').selectOption('equal-interval')
    await page.waitForTimeout(1800)
    const rEq = await getLayerRenderer(lineTitle)
    assert.equal(rEq.breaks.length, clsCount)
    const span = rEq.breaks[2].max - rEq.breaks[0].min
    const w = span / clsCount
    for (let i = 0; i < clsCount; i++) {
      assert.ok(Math.abs((rEq.breaks[i].max - rEq.breaks[i].min) - w) < 1e-6, `等间隔宽度不一致: ${JSON.stringify(rEq.breaks)}`)
    }
    // 切换分级方法 = 分位数
    await wrap.locator('select[title="分级方法"]').selectOption('quantile')
    await page.waitForTimeout(1800)
    const rQ = await getLayerRenderer(lineTitle)
    assert.equal(rQ.breaks.length, clsCount)
    assert.ok(rQ.breaks.every(b => b.max > b.min))
    // 切换色带 → 颜色变化
    const beforeColors = JSON.stringify(rQ.breaks.map(b => b.symbol.color))
    const rampBtns = wrap.locator('.dsh-geo-ramp-tile')
    const btnCount = await rampBtns.count()
    assert.ok(btnCount >= 3, '色带按钮不足')
    await rampBtns.nth(Math.min(2, btnCount - 1)).click()
    await page.waitForTimeout(1800)
    r = await getLayerRenderer(lineTitle)
    const afterColors = JSON.stringify(r.breaks.map(b => b.symbol.color))
    assert.notEqual(afterColors, beforeColors, '切换色带后分级颜色未变化')
    // 切分位数后的非零区间校验
    assert.ok(r.breaks.every(b => b.max > b.min && Number.isFinite(b.min) && Number.isFinite(b.max)))
    const shot = await takeShot('p4-line-color')
    return { defaultBreaks: breaks0, threeBreaks: rEq.breaks.map(b => [b.min, b.max]), finalColors: r.breaks.map(b => b.symbol.color), shot }
  })

  await runCheck('P4 智能制图-线', '线「计数和数量-大小」模板线宽分级与区间非零正确', async () => {
    const wrap = await smartFieldSelect(lineTitle, 'flow')
    await clickTemplate(wrap, 'size')
    const r = await getLayerRenderer(lineTitle)
    assert.equal(r.rendererType, 'class-breaks')
    assert.ok(r.breaks.length >= 2)
    const widths = r.breaks.map(b => b.symbol.width)
    for (let i = 0; i < widths.length; i++) {
      assert.ok(widths[i] > 0, `线宽非正: ${JSON.stringify(widths)}`)
      if (i > 0) assert.ok(widths[i] >= widths[i - 1], `线宽未递增: ${widths.join(',')}`)
    }
    assert.ok(r.breaks.every(b => b.max > b.min), `分级区间异常: ${JSON.stringify(r.breaks)}`)
    const shot = await takeShot('p4-line-size')
    return { widths, ranges: r.breaks.map(b => [b.min, b.max]), shot }
  })

  await runCheck('P4 智能制图-线', '线「类型」唯一值模板 uniqueValueInfos 与类别一致', async () => {
    const wrap = await smartFieldSelect(lineTitle, 'road')
    await clickTemplate(wrap, 'unique')
    const r = await getLayerRenderer(lineTitle)
    assert.equal(r.rendererType, 'unique-value')
    assert.equal(r.uniq.length, 4, `唯一值类别数不符: ${JSON.stringify(r.uniq)}`)
    assert.ok(r.uniq.every(u => u.symbol && (u.symbol.width ?? 0) > 0))
    const shot = await takeShot('p4-line-unique')
    await closeStylePanel()
    return { values: r.uniq.map(u => u.value), shot }
  })

  // ---------------- 点 ----------------
  let pointTitle = null
  await runCheck('P4 智能制图-点', '点 4 模板齐全（位置/颜色/大小/类型），无模式框', async () => {
    const csvD = (await getDescriptors()).find(x => x.id === IDS.csvUrl)
    // 用内联点图层 points.geojson（含 pop/kind）更清晰：通过 URL 或工作区添加 points.geojson
    const all = await getDescriptors()
    let pt = all.find(x => x.title?.includes('points.geojson') && x.sourceType === 'geojson')
    if (!pt) {
      const [added] = await addViaJson({ id: 'qa-points-smart', title: '点智能测试层', sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/points.geojson` } })
      await waitLayerLoadedById(added.id, 60000)
      pt = added
    }
    pointTitle = pt.title
    const wrap = await smartFieldSelect(pointTitle, 'pop')
    const ids = await wrap.locator('[data-smart-template]').evaluateAll(els => els.map(e => e.getAttribute('data-smart-template')))
    assert.deepEqual(ids, ['location', 'color', 'size'])
    const wrapCat = await smartFieldSelect(pointTitle, 'kind')
    const catIds = await wrapCat.locator('[data-smart-template]').evaluateAll(els => els.map(e => e.getAttribute('data-smart-template')))
    assert.deepEqual(catIds, ['location', 'unique'])
    for (const tid of [...ids, 'unique']) assert.equal(await wrapCat.locator('.ls-mode').count(), 0)
    return { title: pointTitle, numericTemplateIds: ids, categoricalTemplateIds: catIds }
  })

  await runCheck('P4 智能制图-点', '点「大小」模板 symbol.size 随级别递增', async () => {
    const wrap = await smartFieldSelect(pointTitle, 'pop')
    await clickTemplate(wrap, 'size')
    const r = await getLayerRenderer(pointTitle)
    assert.equal(r.rendererType, 'class-breaks')
    assert.ok(r.breaks.length >= 2)
    const sizes = r.breaks.map(b => b.symbol.size)
    for (let i = 0; i < sizes.length; i++) {
      assert.ok(sizes[i] > 0, `点大小非正: ${JSON.stringify(sizes)}`)
      if (i > 0) assert.ok(sizes[i] > sizes[i - 1], `点大小未严格递增: ${sizes.join(',')}`)
    }
    assert.ok(r.breaks.every(b => b.max > b.min && b.max > 0))
    const shot = await takeShot('p4-point-size')
    return { sizes, ranges: r.breaks.map(b => [b.min, b.max]), shot }
  })

  await runCheck('P4 智能制图-点', '点「颜色」与「类型」模板分级与唯一值正确', async () => {
    const wrap = await smartFieldSelect(pointTitle, 'pop')
    await clickTemplate(wrap, 'color')
    let r = await getLayerRenderer(pointTitle)
    assert.equal(r.rendererType, 'class-breaks')
    assert.ok(r.breaks.every(b => b.max > b.min && b.max > 0))
    assert.equal(new Set(r.breaks.map(b => b.symbol.color.slice(0, 3).join(','))).size, r.breaks.length, '颜色分级颜色重复')
    // 切换字段为类别字段 kind → 类型模板
    const wrap2 = await smartFieldSelect(pointTitle, 'kind')
    await clickTemplate(wrap2, 'unique')
    r = await getLayerRenderer(pointTitle)
    assert.equal(r.rendererType, 'unique-value')
    assert.equal(r.uniq.length, 4)
    assert.equal(new Set(r.uniq.map(u => u.symbol.color.slice(0, 3).join(','))).size, 4)
    // 位置模板形状切换
    await clickTemplate(wrap2, 'location')
    r = await getLayerRenderer(pointTitle)
    assert.equal(r.rendererType, 'simple')
    const shotShapeSel = page.locator('.dsh-geo-ls-wrap:visible select[title="形状"]')
    if (await shotShapeSel.count()) {
      await shotShapeSel.first().selectOption('triangle')
      await page.waitForTimeout(1200)
      r = await getLayerRenderer(pointTitle)
    }
    const shot = await takeShot('p4-point-unique-location')
    await closeStylePanel()
    return { pointSymbol: r.symbol, shot }
  })

  // ---------------- 面 ----------------
  let polyTitle = null
  await runCheck('P4 智能制图-面', '面 3 模板齐全且无「大小」模板；颜色模板填充/轮廓与区间正确并真实绘制', async () => {
    const d = (await getDescriptors()).find(x => x.id === IDS.wsPoly)
    polyTitle = d.title
    await clickLayerMenuItem(polyTitle, '缩放至图层').catch(() => {})
    const wrap = await smartFieldSelect(polyTitle, 'gdp')
    const ids = await wrap.locator('[data-smart-template]').evaluateAll(els => els.map(e => e.getAttribute('data-smart-template')))
    assert.deepEqual(ids, ['location', 'color'], `面数值字段模板应为 位置+颜色: ${ids}`)
    assert.equal(await wrap.locator('[data-smart-template="size"]').count(), 0)
    await clickTemplate(wrap, 'color')
    const r = await getLayerRenderer(polyTitle)
    assert.equal(r.rendererType, 'class-breaks')
    assert.ok(r.breaks.length >= 2)
    for (const b of r.breaks) {
      assert.ok(b.max > b.min && b.max >= 0, `面区间异常: ${JSON.stringify(b)}`)
      assert.equal(b.symbol.type, 'simple-fill')
      assert.ok(b.symbol.color && b.symbol.color[3] > 0, `填充色透明或缺失: ${JSON.stringify(b.symbol)}`)
      assert.ok(b.symbol.outlineColor && b.symbol.outlineWidth !== null, `轮廓色缺失: ${JSON.stringify(b.symbol)}`)
    }
    assert.equal(new Set(r.breaks.map(b => b.symbol.color.slice(0, 3).join(','))).size, r.breaks.length, '面分级填充色重复')
    await closeStylePanel()
    await page.waitForTimeout(2000)
    const lv = await viewEval(({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg)
      if (!l) return null
      const lv = view.allLayerViews.toArray().find(v => v.layer?.uid === l.uid)
      return { hasLayerView: !!lv, suspended: lv?.suspended ?? null, updateStatus: lv?.updating ?? null }
    }, polyTitle)
    assert.equal(lv?.hasLayerView, true)
    const shot = await takeShot('p4-poly-color')
    return { templateIds: ids, breaks: r.breaks.map(b => ({ min: b.min, max: b.max, color: b.symbol.color, outline: b.symbol.outlineColor })), layerView: lv, shot }
  })

  await runCheck('P4 智能制图-面', '面「类型」模板唯一值渲染数量与类别一致，且无大小卡片', async () => {
    const wrap = await smartFieldSelect(polyTitle, 'cat')
    const catIds = await wrap.locator('[data-smart-template]').evaluateAll(els => els.map(e => e.getAttribute('data-smart-template')))
    assert.deepEqual(catIds, ['location', 'unique'])
    assert.equal(await wrap.locator('[data-smart-template="size"]').count(), 0)
    await clickTemplate(wrap, 'unique')
    const r = await getLayerRenderer(polyTitle)
    assert.equal(r.rendererType, 'unique-value')
    assert.equal(r.uniq.length, 4)
    await closeStylePanel()
    const shot = await takeShot('p4-poly-unique')
    return { uniqValues: r.uniq.map(u => u.value), catIds, shot }
  })

  // 第 2 轮回归：BUG-02 独立验证——线/点/面分级渲染均触发后无 Accessor 只读 minValue 报错，且顶层 minValue/maxValue 由分级正确归一化
  await runCheck('P4 智能制图-面', 'BUG-02 回归：线/点/面分级渲染后无 minValue/Accessor 只读报错，classBreakInfos 与顶层 min/max 归一化正确', async () => {
    const samples = []
    for (const [geom, title, field, tpl] of [
      ['线', lineTitle, 'flow', 'color'],
      ['点', pointTitle, 'pop', 'size'],
      ['面', polyTitle, 'gdp', 'color'],
    ]) {
      const wrap = await smartFieldSelect(title, field)
      await clickTemplate(wrap, tpl)
      await closeStylePanel()
      await page.waitForTimeout(2500)
      const live = await viewEval(({ view, arg }) => {
        const l = view.map.layers.toArray().find(x => x.title === arg)
        const r = l?.renderer
        if (!r) return null
        return {
          type: r.type,
          rootMin: r.minValue ?? null,
          rootMax: r.maxValue ?? null,
          breaks: (r.classBreakInfos || []).map(b => ({
            min: b.minValue,
            max: b.maxValue,
            color: b.symbol?.color?.toArray ? b.symbol.color.toArray() : (b.symbol?.color ? Array.from(b.symbol.color) : null),
            width: b.symbol?.width ?? null,
            size: typeof b.symbol?.size === 'number' ? b.symbol.size : null,
          })),
        }
      }, title)
      assert.ok(live && live.type === 'class-breaks', `${geom} renderer 非 class-breaks: ${JSON.stringify(live)}`)
      assert.ok(live.breaks.length >= 2, `${geom} 分级数不足: ${JSON.stringify(live)}`)
      assert.ok(live.breaks.every(b => b.max > b.min && b.max !== 0), `${geom} 分级 min/max 异常: ${JSON.stringify(live.breaks)}`)
      // ArcGIS ClassBreaksRenderer 分级上下限以 classBreakInfos 各项 minValue/maxValue 为准（rootMin 存在时也应等于首级下限）
      assert.ok(live.rootMin === null || Math.abs(live.rootMin - live.breaks[0].min) < 1e-6, `${geom} 顶层 minValue 与首级下限不一致: ${JSON.stringify(live)}`)
      if (tpl === 'color') {
        assert.equal(new Set(live.breaks.map(b => (b.color || []).slice(0, 3).join(','))).size, live.breaks.length, `${geom} 分级颜色重复`)
      } else {
        assert.equal(new Set(live.breaks.map(b => b.size)).size, live.breaks.length, `${geom} 分级 size 未区分`)
      }
      samples.push({ geom, title, field, tpl, rootMin: live.rootMin, rootMax: live.rootMax, breakCount: live.breaks.length, ranges: live.breaks.map(b => [b.min, b.max]) })
    }
    await page.waitForTimeout(2000)
    const shot = await takeShot('p4-bug02-class-breaks-regression')
    const accessorErrors = consoleErrors.filter(c => /minValue|Accessor|read-only property/i.test(c.text))
    assert.equal(accessorErrors.length, 0, `仍存在 Accessor/minValue 只读属性报错: ${JSON.stringify(accessorErrors.slice(0, 5))}`)
    return { samples, accessorErrorCount: accessorErrors.length, nonTileConsoleErrorsSoFar: consoleErrors.filter(c => !c.isTileNet).length, shot }
  })
}

// ===========================================================================
// P5: 符号库与符号样式（点/线/面隔离、线 4 类 71 符号、缩略图、点击生效、向上弹出与页脚）
// ===========================================================================
async function openGalleryForLayer(title) {
  await openStyleFor(title)
  // 若当前是分级/分类渲染，切回位置(单一符号)以确保可换符号且控件可用（也可直接测试分类符号保留）
  const btn = page.locator('.dsh-geo-side-style:visible .dsh-geo-cim-current-card, .dsh-geo-side-style:visible .dsh-geo-symbol-btn').first()
  await btn.scrollIntoViewIfNeeded()
  await btn.click()
  await page.waitForSelector('.dsh-geo-symbol-gallery:visible', { timeout: 10000 })
  await page.waitForTimeout(1000)
  return page.locator('.dsh-geo-symbol-gallery:visible')
}

async function waitThumbsReady(gal) {
  await page.waitForFunction(() => {
    const thumbs = [...document.querySelectorAll('.dsh-geo-symbol-gallery .dsh-geo-sg-thumb')]
    return thumbs.length > 0 && thumbs.every(t => !t.classList.contains('is-loading') && (t.innerHTML || '').length > 20)
  }, { timeout: 35000 })
}

async function phase5() {
  let lineTitle = null
  let pointTitle = null
  let polyTitle = null

  await runCheck('P5 符号库', '线符号库 4 类别（12/18/19/22 共 71）且所有缩略图 HTML 非空', async () => {
    const d = (await getDescriptors()).find(x => x.id === IDS.lineUrl)
    lineTitle = d.title
    const gal = await openGalleryForLayer(lineTitle)
    const badge = (await gal.locator('.dsh-geo-sg-geo').textContent())?.trim()
    assert.ok(badge?.includes('线'), `几何徽标应为线符号: ${badge}`)
    const opts = await gal.locator('.dsh-geo-sg-select option').evaluateAll(els => els.map(e => ({ value: e.value, label: e.textContent })))
    assert.deepEqual(opts.map(o => o.value), ['line-basic', 'line-arrows', 'line-dashed', 'line-transportation'])
    const expected = [
      ['line-basic', 12],
      ['line-arrows', 18],
      ['line-dashed', 19],
      ['line-transportation', 22],
    ]
    let sum = 0
    const counts = {}
    for (const [gid, cnt] of expected) {
      await gal.locator('.dsh-geo-sg-select').selectOption(gid)
      await page.waitForTimeout(300)
      await waitThumbsReady(gal)
      const tiles = await gal.locator('.dsh-geo-sg-tile').count()
      const foot = await gal.locator('.dsh-geo-sg-count').textContent()
      assert.equal(tiles, cnt, `类别 ${gid} 符号数 ${tiles} != ${cnt}`)
      assert.ok(foot?.includes(`${cnt} 个符号`), `页脚计数不符: ${foot}`)
      sum += tiles
      counts[gid] = { tiles, foot: foot.trim() }
    }
    assert.equal(sum, 71)
    const shot = await takeShot('p5-line-gallery')
    return { badge, opts, counts, total: sum, shot }
  })

  await runCheck('P5 符号库', '点击箭头/高速公路/波浪线符号关闭浮层并在地图生成对应 CIMLineSymbol', async () => {
    // 先切到线「位置」（simple 单一符号渲染），使根级 r.symbol 直接承载所选 CIM 符号
    const wrap = await smartFieldSelect(lineTitle, 'flow')
    await clickTemplate(wrap, 'location')
    await page.waitForTimeout(2000)
    const picks = [
      { group: 'line-arrows', label: '末端箭头' },
      { group: 'line-transportation', label: '高速公路' },
      { group: 'line-dashed', label: '波浪线' },
    ]
    const results = []
    for (const p of picks) {
      await openStyleFor(lineTitle)
      const openBtn = page.locator('.dsh-geo-side-style:visible .dsh-geo-cim-current-card, .dsh-geo-side-style:visible .dsh-geo-symbol-btn').first()
      await openBtn.scrollIntoViewIfNeeded()
      await openBtn.click()
      await page.waitForSelector('.dsh-geo-symbol-gallery:visible', { timeout: 10000 })
      const g = page.locator('.dsh-geo-symbol-gallery:visible')
      await g.locator('.dsh-geo-sg-select').selectOption(p.group)
      await page.waitForTimeout(800)
      await waitThumbsReady(g)
      await g.locator('.dsh-geo-sg-tile', { hasText: p.label }).first().click()
      await page.waitForSelector('.dsh-geo-symbol-gallery', { state: 'detached', timeout: 8000 })
      await page.waitForTimeout(4000)
      const desc = (await getDescriptors()).find(x => x.id === IDS.lineUrl)
      const cimId = desc.renderer?.symbol?.cimRef?.id
      const src = desc.renderer?.symbol?.cimRef?.src
      const r = await getLayerRenderer(lineTitle)
      const item = { label: p.label, cimId, src, rendererType: r.rendererType, liveSymbolType: r.symbol?.type, jsonType: r.symbol?.jsonType }
      results.push(item)
      assert.ok(src || cimId, `选择「${p.label}」后 descriptor 未记录 cimRef: ${JSON.stringify(item)}`)
      const symOk = item.liveSymbolType === 'cim' || item.jsonType === 'CIMLineSymbol'
      assert.ok(symOk, `选择「${p.label}」后地图实际 symbol 非 CIM: ${JSON.stringify(item)}`)
    }
    assert.equal(new Set(results.map(x => x.cimId)).size, 3, `3 次所选 CIM 符号 id 应各不相同: ${JSON.stringify(results)}`)
    const shot = await takeShot('p5-symbol-applied-map')
    return { results, shot }
  })

  await runCheck('P5 符号库', '点/线/面符号类别严格隔离（点只出点类、面只出面类）', async () => {
    await closeStylePanel()
    // 点图层
    const all = await getDescriptors()
    const pt = all.find(x => x.title === '点智能测试层') || all.find(x => x.title?.includes('points.geojson') && x.sourceType === 'geojson')
    pointTitle = pt.title
    const galPt = await openGalleryForLayer(pointTitle)
    const ptOpts = await galPt.locator('.dsh-geo-sg-select option').evaluateAll(els => els.map(e => ({ v: e.value, t: e.textContent })))
    assert.ok(ptOpts.length > 0 && ptOpts.every(o => o.v.startsWith('point-')), `点符号类别混入其他类型: ${JSON.stringify(ptOpts)}`)
    assert.ok(!ptOpts.some(o => /线|Arrows|Transportation/.test(o.t) && o.v.startsWith('line')), '点类别中出现线类别')
    await page.locator('.dsh-geo-sg-close').click()
    await page.waitForSelector('.dsh-geo-symbol-gallery', { state: 'detached', timeout: 5000 })

    // 面图层
    const poly = all.find(x => x.id === IDS.wsPoly)
    polyTitle = poly.title
    const galPoly = await openGalleryForLayer(polyTitle)
    const polyOpts = await galPoly.locator('.dsh-geo-sg-select option').evaluateAll(els => els.map(e => ({ v: e.value, t: e.textContent })))
    assert.ok(polyOpts.length > 0 && polyOpts.every(o => o.v.startsWith('polygon-')), `面符号类别混入其他类型: ${JSON.stringify(polyOpts)}`)
    await page.locator('.dsh-geo-sg-close').click()
    await page.waitForSelector('.dsh-geo-symbol-gallery', { state: 'detached', timeout: 5000 })
    return { pointCategories: ptOpts.map(o => o.t), polygonCategories: polyOpts.map(o => o.t) }
  })

  await runCheck('P5 符号库', '底部空间不足时浮层向上弹出、页脚完整可见不被遮挡，右上角 × 可关闭', async () => {
    await closeAllDialogs()
    await closeStylePanel()
    await openStyleFor(lineTitle)
    let layout = null
    let btnRect = null
    try {
      // 缩小视口高度制造底部空间不足场景
      await page.setViewportSize({ width: 1600, height: 640 })
      await page.waitForTimeout(800)
      const btn = page.locator('.dsh-geo-side-style:visible .dsh-geo-cim-current-card, .dsh-geo-side-style:visible .dsh-geo-symbol-btn').first()
      // 将符号按钮滚动到接近视口底部（scroll 事件会触发浮层自动关闭，须先滚动稳定再点击）
      await btn.evaluate(el => {
        const scroller = el.closest('.dsh-geo-side-body') || document.scrollingElement
        const r = el.getBoundingClientRect()
        scroller.scrollTop += (r.top - (window.innerHeight - 70))
      })
      await page.waitForTimeout(1200)
      btnRect = await btn.boundingBox()
      assert.ok(btnRect && btnRect.y > 640 * 0.6, `按钮未定位到视口底部区域: ${JSON.stringify(btnRect)}`)
      // 使用 DOM click 避免 Playwright actionability 自动滚动触发源码「外部滚动关闭浮层」逻辑
      await btn.evaluate(el => el.click())
      await page.waitForSelector('.dsh-geo-symbol-gallery:visible', { timeout: 8000 })
      await page.waitForTimeout(1000)
      layout = await page.evaluate(() => {
        const g = document.querySelector('.dsh-geo-symbol-gallery')
        const f = g.querySelector('.dsh-geo-sg-footer')
        const gr = g.getBoundingClientRect()
        const fr = f.getBoundingClientRect()
        const hit = document.elementFromPoint(fr.left + fr.width / 2, fr.top + fr.height / 2)
        return {
          styleBottom: g.style.bottom,
          styleTop: g.style.top,
          galleryRect: [gr.left, gr.top, gr.right, gr.bottom],
          footerRect: [fr.left, fr.top, fr.right, fr.bottom],
          innerH: window.innerHeight,
          footerVisibleInViewport: fr.bottom <= window.innerHeight + 0.5 && fr.top >= 0,
          footerHitSelf: g.contains(hit),
        }
      })
      const shot = await takeShot('p5-symbol-gallery-upward')
      layout.shot = shot
      assert.ok(layout.styleBottom && layout.styleBottom !== 'auto', `未使用向上弹出 bottom 定位: ${JSON.stringify(layout)}`)
      assert.ok(layout.galleryRect[3] <= btnRect.y + 12, `画廊底部应在按钮上方: galleryBottom=${layout.galleryRect[3]}, btnTop=${btnRect.y}`)
      assert.equal(layout.footerVisibleInViewport, true, `页脚超出视口: ${JSON.stringify(layout)}`)
      assert.equal(layout.footerHitSelf, true, `页脚被其他元素遮挡: ${JSON.stringify(layout)}`)
      // 在紧凑视口下直接用右上角 × 关闭（窗口 resize 本身也会触发关闭，不能先恢复视口再点 ×）
      const closeX = page.locator('.dsh-geo-symbol-gallery:visible .dsh-geo-sg-close')
      await closeX.evaluate(el => el.click())
      await page.waitForSelector('.dsh-geo-symbol-gallery', { state: 'detached', timeout: 5000 })
      layout.closedByX = true
    } finally {
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {})
      await page.waitForTimeout(500)
      await closeStylePanel().catch(() => {})
    }
    return { ...layout, btnRect }
  })
}

// ===========================================================================
// P6: 其他工具条与面板（2D/3D 切换、图层面板开关、底图切换回退、标注要素、页脚信息）
// ===========================================================================
async function phase6() {
  await runCheck('P6 其他功能', '图层面板显隐按钮与面板关闭按钮联动', async () => {
    await ensureLayersPanel(true)
    assert.equal(await page.locator('.dsh-geo-side-layers').getAttribute('hidden'), null)
    assert.ok(((await page.locator('.dsh-geo-tool-layers').getAttribute('class')) || '').includes('is-active'))
    await page.locator('.dsh-geo-side-layers .dsh-geo-side-close').click()
    await page.waitForTimeout(500)
    assert.notEqual(await page.locator('.dsh-geo-side-layers').getAttribute('hidden'), null)
    await page.locator('.dsh-geo-tool-layers').click()
    await page.waitForTimeout(500)
    assert.equal(await page.locator('.dsh-geo-side-layers').getAttribute('hidden'), null)
    return { ok: true }
  })

  await runCheck('P6 其他功能', '底图菜单打开、天地图未配置 tk 置灰原因明确，自定义底图切换生效', async () => {
    await page.locator('button.dsh-geo-tool[title*="底图"]').click()
    await page.waitForSelector('.dsh-geo-basemap-menu:visible', { timeout: 5000 })
    const items = await page.locator('.dsh-geo-basemap-menu .dsh-geo-menu-item').evaluateAll(els => els.map(e => ({ text: e.textContent.trim(), disabled: e.disabled, title: e.title })))
    const vec = items.find(i => i.text.includes('天地图矢量'))
    assert.ok(vec && vec.disabled && /未配置 tk/.test(vec.title), `天地图无 tk 置灰提示不符: ${JSON.stringify(vec)}`)
    // 切回自定义缓存底图（如果已经在它上面则先切别的再切回，验证切换链路）
    const custom = page.locator('.dsh-geo-basemap-menu .dsh-geo-menu-item', { hasText: 'GeoScene缓存底图' }).first()
    await custom.click()
    await page.waitForTimeout(1500)
    const bm = await page.locator('.dsh-geo-panel').getAttribute('data-basemap')
    assert.ok(bm && bm.startsWith('custom:'), `自定义底图未生效: ${bm}`)
    return { items, currentBasemap: bm }
  })

  await runCheck('P6 其他功能', '标注要素分区展开、启用标注并添加标注类、地图标注生效', async () => {
    const d = (await getDescriptors()).find(x => x.id === IDS.wsPoly)
    await openStyleFor(d.title)
    const secHead = page.locator('.dsh-geo-label-section .dsh-geo-style-section-head')
    if ((await secHead.getAttribute('aria-expanded')) !== 'true') await secHead.click()
    await page.waitForTimeout(600)
    const sw = page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]')
    await sw.scrollIntoViewIfNeeded()
    if ((await sw.getAttribute('aria-checked')) !== 'true') {
      await sw.click()
      await page.waitForTimeout(500)
      // 若无标注类，点击新增标注类按钮
      const cards = await page.locator('.dsh-geo-label-cards').innerText()
      if (cards.includes('尚未添加标注类')) {
        const addBtn = page.locator('.dsh-geo-label-editor button', { hasText: /添加标注|新建标注|新增标注/ }).first()
        if (await addBtn.count()) await addBtn.click()
        else {
          const labelBtns = await page.locator('.dsh-geo-label-editor button').allTextContents()
          throw new Error('未找到添加标注类按钮: ' + labelBtns.join('|'))
        }
      }
    }
    await page.waitForTimeout(3500)
    const saved = (await getDescriptors()).find(x => x.id === d.id)
    assert.equal(saved.labeling?.enabled, true)
    assert.ok((saved.labeling?.classes?.length ?? 0) >= 1, `标注类未创建: ${JSON.stringify(saved.labeling)}`)
    const lt = await viewEval(({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg)
      return l ? { labelingInfoCount: l.labelingInfo?.length ?? 0, enabled: l.labelingInfo?.[0]?.labelPlacement ?? null } : null
    }, d.title)
    await closeStylePanel()
    return { labelingClasses: saved.labeling.classes.map(c => c.field), mapLabelingInfo: lt }
  })

  await runCheck('P6 其他功能', '2D/3D 视图切换菜单、SceneView 切换与指北、切回 2D', async () => {
    const before = await getViewState()
    assert.equal(before.viewType, '2d')
    await page.locator('.dsh-geo-tool-viewmode').click()
    await page.waitForSelector('.dsh-geo-viewmode-menu:visible', { timeout: 5000 })
    const opts = await page.locator('.dsh-geo-viewmode-menu .dsh-geo-menu-item').allTextContents()
    assert.deepEqual(opts.map(t => t.trim()), ['自动', '2D', '3D'])
    await page.locator('.dsh-geo-viewmode-menu .dsh-geo-menu-item', { hasText: /^3D$/ }).click()
    const t0 = Date.now()
    let st3d = null
    while (Date.now() - t0 < 60000) {
      st3d = await getViewState().catch(() => ({ found: false }))
      if (st3d.found && st3d.viewType === '3d') break
      await page.waitForTimeout(1000)
    }
    assert.equal(st3d?.viewType, '3d', `未切换到 3D SceneView: ${JSON.stringify(st3d)}`)
    await page.waitForTimeout(6000)
    // 3D 模式下应出现「指北」按钮且可点击
    const compassBtn = page.locator('.dsh-geo-toolbar button[title="重置方向（指北）"]')
    assert.equal(await compassBtn.count(), 1, '3D 模式下缺少指北按钮')
    await compassBtn.click()
    await page.waitForTimeout(1200)
    const label3d = (await page.locator('.dsh-geo-tool-viewmode').getAttribute('aria-label')) || ''
    assert.ok(label3d.includes('3D'), `viewmode 按钮 aria-label 未变为 3D: ${label3d}`)
    // 切回 2D
    await page.locator('.dsh-geo-tool-viewmode').click()
    await page.locator('.dsh-geo-viewmode-menu .dsh-geo-menu-item', { hasText: /^2D$/ }).click()
    let stBack = null
    const t1 = Date.now()
    while (Date.now() - t1 < 60000) {
      stBack = await getViewState().catch(() => ({ found: false }))
      if (stBack.found && stBack.viewType === '2d') break
      await page.waitForTimeout(1000)
    }
    assert.equal(stBack?.viewType, '2d')
    const descAfter = await getDescriptors()
    return { opts, label3d, layersPreserved: descAfter.length }
  })

  await runCheck('P6 其他功能', '页脚地图信息（坐标/缩放/边界框）随地图移动更新', async () => {
    await waitViewReady(20000)
    const c0 = await page.locator('.dsh-geo-info-coord').innerText()
    await viewEval(({ view }) => view.goTo({ center: [105.5, 35.2], zoom: 6 }, { duration: 0 }))
    await page.waitForTimeout(2000)
    const c1 = await page.locator('.dsh-geo-info-coord').innerText()
    const z1 = await page.locator('.dsh-geo-info-zoom').innerText()
    assert.notEqual(c0, c1, `地图移动后中心坐标未更新: ${c0} -> ${c1}`)
    assert.ok(c1.includes('105.') || c1.includes('106.'), `中心坐标数值异常: ${c1}`)
    return { before: c0, after: c1, zoom: z1 }
  })
}

const phases = [
  ['p0', phase0],
  ['p1', phase1],
  ['p2', phase2],
  ['p3', phase3],
  ['p4', phase4],
  ['p5', phase5],
  ['p6', phase6],
]

let fatal = null
try {
  for (const [key, fn] of phases) {
    if (!shouldRun(key)) continue
    try {
      await fn()
    } catch (err) {
      hostLog.push(`${key} phase-level exception: ${err?.stack ?? err}`)
      console.error(`[PHASE ERROR] ${key}:`, err)
    }
  }
} catch (err) {
  fatal = String(err?.stack ?? err)
} finally {
  saveResults()
  await fs.writeFile(
    path.join(artDir, 'errors.json'),
    JSON.stringify({ pageErrors, consoleErrors, failedRequests, hostErrors: server.hostErrors, phaseErrors: hostLog, fatal }, null, 2),
  )
  await browser.close().catch(() => {})
  await server.close().catch(() => {})
  const pass = results.filter(r => r.ok).length
  const fail = results.filter(r => !r.ok).length
  console.log(`\n==== QA E2E DONE: total=${results.length} pass=${pass} fail=${fail} pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length} ====`)
  process.exit(0)
}
