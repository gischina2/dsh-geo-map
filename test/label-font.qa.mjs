/**
 * 标注字体切换 QA 回归（真实 Playwright Chromium + SwiftShader WebGL + 离线全栈 host）。
 *
 * 用法（在仓库根目录执行）：
 *   node test/label-font.qa.mjs
 *
 * 验证内容：
 * - 2D 下拉框全部 13 个字体/字重/字形选项真实切换后 LabelClass font 值、离线图字形 woff2 加载、
 *   非空品红文字像素与字体间像素差异（证明外观真实变化，而非仅改配置或统一回退）；
 * - 面图层伴随层 clone LabelClass 后字体同步更新并真实渲染；
 * - 10 万密集点抽样图层改字体：长任务、源空间查询增量、renderer 不变、抽样 LabelClass 字体更新；
 * - 未知自定义字族离线回退 Arial Unicode MS 且不缺字、无 woff2 404；
 * - 3D LabelSymbol3D 字体属性与系统字体 FontFace 可用性；
 * - 全程无标注 PBF 请求、无字体 404、无 pageError。
 */
import { createRequire } from 'node:module'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { startQaServer } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ARTIFACT_DIR = path.join(root, 'test/.qa-artifacts/label-font')
const CHROME_PATH = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe'

await fs.mkdir(ARTIFACT_DIR, { recursive: true })

const FONT_OPTIONS = [
  { value: 'Microsoft YaHei|normal|normal', label: '微软雅黑 Regular', family: 'Microsoft YaHei', weight: 'normal', style: 'normal' },
  { value: 'Microsoft YaHei|bold|normal', label: '微软雅黑 Bold', family: 'Microsoft YaHei', weight: 'bold', style: 'normal' },
  { value: 'SimSun|normal|normal', label: '宋体 Regular', family: 'SimSun', weight: 'normal', style: 'normal' },
  { value: 'SimHei|normal|normal', label: '黑体 Regular', family: 'SimHei', weight: 'normal', style: 'normal' },
  { value: 'KaiTi|normal|normal', label: '楷体 Regular', family: 'KaiTi', weight: 'normal', style: 'normal' },
  { value: 'FangSong|normal|normal', label: '仿宋 Regular', family: 'FangSong', weight: 'normal', style: 'normal' },
  { value: 'DengXian|normal|normal', label: '等线 Regular', family: 'DengXian', weight: 'normal', style: 'normal' },
  { value: 'Arial|normal|normal', label: 'Arial Regular', family: 'Arial', weight: 'normal', style: 'normal' },
  { value: 'Arial|bold|normal', label: 'Arial Bold', family: 'Arial', weight: 'bold', style: 'normal' },
  { value: 'Times New Roman|normal|normal', label: 'Times New Roman Regular', family: 'Times New Roman', weight: 'normal', style: 'normal' },
  { value: 'Times New Roman|bold|normal', label: 'Times New Roman Bold', family: 'Times New Roman', weight: 'bold', style: 'normal' },
  { value: 'Times New Roman|normal|italic', label: 'Times New Roman Italic', family: 'Times New Roman', weight: 'normal', style: 'italic' },
  { value: 'Courier New|normal|normal', label: 'Courier New Regular', family: 'Courier New', weight: 'normal', style: 'normal' },
]

function labelSpec(fontFamily, extra = {}) {
  return {
    enabled: true,
    classes: [{
      id: 'lc-font-1',
      name: 'font',
      field: 'name',
      expression: '',
      where: '',
      minScale: 0,
      maxScale: 0,
      style: {
        fontFamily,
        fontWeight: 'normal',
        fontStyle: 'normal',
        fontSize: 24,
        color: '#ff00ff',
        transparency: 0,
        haloEnabled: false,
        haloColor: '#ffffff',
        haloTransparency: 0,
        haloSize: 1,
        backgroundEnabled: false,
        backgroundColor: '#ffffff',
        backgroundTransparency: 0,
        placement: 'center-center',
        offsetX: 0,
        offsetY: 0,
        ...(extra || {}),
      },
    }],
  }
}

function makePointGeoJson(count, opts = {}) {
  const features = new Array(count)
  const cx = opts.cx ?? 116.4
  const cy = opts.cy ?? 39.9
  const spanW = opts.spanW ?? 1.6
  const spanH = opts.spanH ?? 1.0
  const labels = opts.labels
  const cols = Math.ceil(Math.sqrt(count * (spanW / spanH)))
  const rows = Math.ceil(count / cols)
  for (let i = 0; i < count; i++) {
    const x = cx - spanW / 2 + ((i % cols) + 0.5) * (spanW / cols)
    const y = cy - spanH / 2 + (Math.floor(i / cols) + 0.5) * (spanH / rows)
    features[i] = {
      type: 'Feature',
      properties: {
        name: labels ? labels[i % labels.length] : `点${i % 1000}`,
        pop: (i * 7919) % 9999,
      },
      geometry: { type: 'Point', coordinates: [Number(x.toFixed(6)), Number(y.toFixed(6))] },
    }
  }
  return { type: 'FeatureCollection', features }
}

function makePolygonGeoJson() {
  const features = []
  let id = 0
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      id++
      const x = 116.0 + c * 0.22
      const y = 39.6 + r * 0.16
      features.push({
        type: 'Feature',
        properties: { name: `地块${id}区` },
        geometry: { type: 'Polygon', coordinates: [[[x, y], [x + 0.18, y], [x + 0.18, y + 0.12], [x, y + 0.12], [x, y]]] },
      })
    }
  }
  return { type: 'FeatureCollection', features }
}

function countMagenta(buf) {
  const png = PNG.sync.read(buf)
  let n = 0
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i] > 190 && png.data[i + 2] > 190 && png.data[i + 1] < 90) n++
  }
  return n
}

function diffScreenshots(aBuf, bBuf) {
  const a = PNG.sync.read(aBuf)
  const b = PNG.sync.read(bBuf)
  let changed = 0
  let aOnly = 0
  let bOnly = 0
  let both = 0
  const isMag = (d, i) => d[i] > 190 && d[i + 2] > 190 && d[i + 1] < 90
  for (let i = 0; i < a.data.length; i += 4) {
    const am = isMag(a.data, i)
    const bm = isMag(b.data, i)
    if (am && bm) both++
    else if (am) aOnly++
    else if (bm) bOnly++
    if (Math.abs(a.data[i] - b.data[i]) > 30 || Math.abs(a.data[i + 1] - b.data[i + 1]) > 30 || Math.abs(a.data[i + 2] - b.data[i + 2]) > 30) changed++
  }
  const union = aOnly + bOnly + both
  return { changedPixels: changed, magentaA: aOnly + both, magentaB: bOnly + both, maskIou: union > 0 ? Number((both / union).toFixed(3)) : 1 }
}

async function closeAllDialogs(page) {
  for (let i = 0; i < 5; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if ((await mask.count()) === 0) break
    const closeBtn = mask.last().locator('.dsh-geo-dialog-close:visible, .dsh-geo-basemap-dialog-close:visible').first()
    if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {})
    else await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(200)
  }
}

async function viewEval(page, fn, arg) {
  return page.evaluate(async ({ fnStr, a }) => {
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
      if (h.memoizedState && h.memoizedState.current && h.memoizedState.current.view) { sess = h.memoizedState.current; break }
      h = h.next
    }
    if (!sess?.view) return { __error: 'view not found' }
    return runner({ view: sess.view, session: sess, arg: a })
  }, { fnStr: fn.toString(), a: arg })
}

async function setExplicitView(page, lon, lat, scale) {
  return viewEval(page, async ({ view, arg }) => {
    const sr = view.spatialReference
    let x = arg.lon, y = arg.lat
    if (sr && sr.wkid !== 4326 && sr.wkid !== 4269) {
      x = (arg.lon * 20037508.34) / 180
      y = (Math.log(Math.tan(((90 + arg.lat) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180)
    }
    const Pt = view.center.constructor
    const Ext = view.extent.constructor
    view.center = new Pt({ x, y, spatialReference: sr })
    view.scale = arg.scale
    view.extent = new Ext({ xmin: x - view.extent.width / 2, ymin: y - view.extent.height / 2, xmax: x + view.extent.width / 2, ymax: y + view.extent.height / 2, spatialReference: sr })
    await new Promise(r => setTimeout(r, 800))
    return { scale: view.scale }
  }, { lon, lat, scale })
}

async function openFontSelect(page, title) {
  await closeAllDialogs(page)
  // 若当前样式面板已经在编辑目标图层的标注样式，直接复用。
  const existingSelect = page.locator('.dsh-geo-label-style-editor select[aria-label="字体"]')
  if (await existingSelect.isVisible().catch(() => false)) {
    const panelTitle = await page.locator('.dsh-geo-style-panel').innerText().catch(() => '')
    if (panelTitle.includes(title)) return existingSelect
  }
  const back = page.locator('button[aria-label="返回标注要素"]:visible')
  if (await back.count()) await back.first().click().catch(() => {})

  const panel = page.locator('.dsh-geo-side-layers')
  if ((await panel.count()) === 0 || (await panel.getAttribute('hidden')) !== null) {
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
  // 字体属于标注样式子页（picker 第 2 个为文字样式）
  if (!(await existingSelect.isVisible().catch(() => false))) {
    await page.locator('.dsh-geo-label-card-body button.dsh-geo-label-picker').nth(1).click()
  }
  await existingSelect.waitFor({ state: 'visible', timeout: 15000 })
  return existingSelect
}

async function readLabelFonts(page, title) {
  return viewEval(page, async ({ view, arg }) => {
    const layers = view.map.layers.toArray()
    const l = layers.find(x => x.title === arg)
    if (!l) return { exists: false }
    const readCls = lc => {
      const layerFont = lc?.symbol?.symbolLayers?.getItemAt?.(0)?.font ?? null
      const font = lc?.symbol?.font ?? layerFont
      return {
        family: font?.family ?? null,
        weight: font?.weight || 'normal',
        style: font?.style || 'normal',
        fontType: lc?.symbol?.font ? 'text' : lc?.symbol?.symbolLayers ? 'label-3d' : null,
        type: lc?.symbol?.type ?? null,
        where: lc?.where ?? '',
        size: font?.size ?? null,
      }
    }
    const srcClasses = (Array.isArray(l.labelingInfo) ? l.labelingInfo : l.labelingInfo?.toArray?.() ?? []).map(readCls)
    const comps = layers.filter(x => x.title === '__dsh_polygon_labels__')
    const companions = []
    for (const c of comps) {
      let n = -1
      try { n = (await c.queryObjectIds({ where: '1=1' })).length } catch { n = -2 }
      companions.push({
        labelsVisible: c.labelsVisible,
        visible: c.visible,
        featureCount: n,
        classes: (Array.isArray(c.labelingInfo) ? c.labelingInfo : []).map(readCls),
      })
    }
    return {
      exists: true,
      labelsVisible: l.labelsVisible,
      loaded: l.loaded,
      classes: srcClasses,
      companions,
      rendererUid: l.renderer?.__qaFontToken || null,
    }
  }, title)
}

async function wrapRendererToken(page, title) {
  return viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    if (!l) return false
    l.renderer.__qaFontToken = 'rt-' + Math.random().toString(36).slice(2)
    return l.renderer.__qaFontToken
  }, title)
}

async function wrapQueryCounters(page, title) {
  return viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    if (!l) return false
    const counts = { qfGeom: 0, qoids: 0 }
    l.__qaFontCounts = counts
    const origQf = l.queryFeatures.bind(l)
    l.queryFeatures = (q, ...rest) => {
      if (q?.geometry) counts.qfGeom++
      return origQf(q, ...rest)
    }
    const origQoids = l.queryObjectIds.bind(l)
    l.queryObjectIds = (q, ...rest) => { counts.qoids++; return origQoids(q, ...rest) }
    return true
  }, title)
}

async function readQueryCounters(page, title) {
  return viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    return l?.__qaFontCounts ? { ...l.__qaFontCounts } : null
  }, title)
}

async function startMonitor(page) {
  return page.evaluate(() => {
    const mon = { longTasks: [], maxGap: 0, lastTs: performance.now(), stopped: false }
    window.__fontMon = mon
    try {
      const obs = new PerformanceObserver(list => { for (const e of list.getEntries()) mon.longTasks.push(Math.round(e.duration)) })
      obs.observe({ entryTypes: ['longtask'] })
      mon.obs = obs
    } catch {}
    const loop = ts => {
      if (mon.stopped) return
      mon.maxGap = Math.max(mon.maxGap, ts - mon.lastTs)
      mon.lastTs = ts
      mon.raf = requestAnimationFrame(loop)
    }
    mon.raf = requestAnimationFrame(loop)
  })
}

async function stopMonitor(page) {
  return page.evaluate(() => {
    const mon = window.__fontMon
    if (!mon) return { maxLongTaskMs: -1, maxGapMs: -1 }
    mon.stopped = true
    cancelAnimationFrame(mon.raf)
    try { mon.obs?.disconnect() } catch {}
    return {
      maxLongTaskMs: mon.longTasks.length ? Math.max(...mon.longTasks) : 0,
      longTaskCount: mon.longTasks.length,
      maxGapMs: Math.round(mon.maxGap),
    }
  })
}

async function waitFor(page, fn, timeoutMs = 30000, label = 'condition') {
  const start = Date.now()
  let last = null
  while (Date.now() - start < timeoutMs) {
    last = await fn()
    if (last?.ok) return last
    await page.waitForTimeout(400)
  }
  throw new Error(`waitFor timeout (${label}): ${JSON.stringify(last).slice(0, 400)}`)
}

async function main() {
  const report = { checks: [], fontResults: [], pixelComparisons: [], fontRequests: [], failedFontResponses: [], pbfRequests: [], externalArcgisRequests: [], pageErrors: [], consoleErrors: [] }
  const check = (name, pass, detail) => {
    report.checks.push({ name, pass: Boolean(pass), detail })
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 600) : ''}`)
  }

  let server = null
  let browser = null
  try {
    server = await startQaServer(0)
    browser = await chromium.launch({
      headless: true,
      executablePath: CHROME_PATH,
      args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    })
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(60000)

    page.on('request', req => {
      const u = req.url()
      if (u.includes('/fonts/') && u.endsWith('.pbf')) report.pbfRequests.push(u)
      if (/https?:\/\/(static|js)\.arcgis\.com/i.test(u)) report.externalArcgisRequests.push(u)
      if (u.includes('/dsh-geo/fonts/woff2/')) report.fontRequests.push(u.split('/').pop())
    })
    page.on('response', res => {
      if (res.url().includes('/dsh-geo/fonts/') && res.status() >= 400) {
        report.failedFontResponses.push({ url: res.url(), status: res.status() })
      }
    })
    page.on('pageerror', err => report.pageErrors.push(String(err?.message || err)))
    page.on('console', msg => {
      if (msg.type() === 'error') report.consoleErrors.push(msg.text().slice(0, 300))
    })

    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(5000)
    await closeAllDialogs(page)

    // ---------- A. 2D 点图层 13 个下拉字体全部实测 ----------
    const pointLabels = ['北京 Beijing', '上海 Shanghai', '广州 Canton', '深圳 Shenzhen', '杭州 Hangzhou', '成都 Chengdu']
    const ptFile = 'font-qa-points.geojson'
    await fs.writeFile(path.join(server.workspaceDir, ptFile), JSON.stringify(makePointGeoJson(12, { labels: pointLabels, cx: 116.4, cy: 39.9, spanW: 1.2, spanH: 0.7 })))
    const execCtx = { agent: { session: { id: 'qa-session' } } }
    await server.tools.geo_render.execute({
      descriptor: { id: 'font-qa-pt', title: 'FontQA-Point', sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/${ptFile}` }, labeling: labelSpec('Microsoft YaHei') },
    }, execCtx)
    await waitFor(page, async () => {
      const st = await readLabelFonts(page, 'FontQA-Point')
      return { ok: st.exists && st.loaded && st.labelsVisible, st }
    }, 60000, 'point layer loaded with labels')

    await setExplicitView(page, 116.4, 39.9, 1600000)
    await wrapRendererToken(page, 'FontQA-Point')
    const pointRendererToken = (await readLabelFonts(page, 'FontQA-Point')).rendererUid
    await page.waitForTimeout(2500)

    const select = await openFontSelect(page, 'FontQA-Point')
    const hint = await page.locator('.dsh-geo-label-font-hint').innerText()
    check(
      '字体提示文案准确说明粗体/斜体支持与收敛规则（不再宣称统一使用 Arial Unicode MS）',
      !hint.includes('统一使用 Arial Unicode MS') && hint.includes('支持粗体') && hint.includes('支持斜体') && hint.includes('常规字形') && hint.includes('系统字体'),
      hint,
    )

    const shots = {}
    for (const opt of FONT_OPTIONS) {
      const reqBefore = report.fontRequests.length
      await select.selectOption(opt.value)
      // 等待图层 LabelClass font 更新
      await waitFor(page, async () => {
        const st = await readLabelFonts(page, 'FontQA-Point')
        const f = st.classes[0]
        return { ok: Boolean(f && f.family === opt.family && f.weight === opt.weight && f.style === opt.style), f }
      }, 20000, `font applied ${opt.value}`).catch(e => ({ err: String(e) }))
      // 等字形 woff2 加载与 SDF 文字纹理绘制稳定
      await page.waitForTimeout(4500)
      const st = await readLabelFonts(page, 'FontQA-Point')
      const buf = await page.locator('.esri-view').first().screenshot({ timeout: 30000 })
      const safeName = `${opt.family.replace(/\s+/g, '-')}-${opt.weight}-${opt.style}.png`
      await fs.writeFile(path.join(ARTIFACT_DIR, safeName), buf)
      shots[opt.value] = buf
      const magenta = countMagenta(buf)
      const f = st.classes[0] || {}
      const rendererSame = st.rendererUid === pointRendererToken
      const newWoff2 = [...new Set(report.fontRequests.slice(reqBefore))]
      const fontMatch = f.family === opt.family && f.weight === opt.weight && f.style === opt.style
      report.fontResults.push({ option: opt.label, symbolFont: { family: f.family, weight: f.weight, style: f.style }, magenta, newWoff2, rendererSame })
      check(`2D 下拉「${opt.label}」LabelClass font 精确生效且标签非空绘制`, fontMatch && magenta > 500 && rendererSame, { symbolFont: { family: f.family, weight: f.weight, style: f.style }, magenta, newWoff2, rendererSame })
    }

    // 字体间外观差异对比（粗体像素显著更多；不同字体像素掩码不雷同）
    const pairs = [
      ['Microsoft YaHei|normal|normal', 'SimSun|normal|normal'],
      ['Microsoft YaHei|normal|normal', 'KaiTi|normal|normal'],
      ['Microsoft YaHei|normal|normal', 'SimHei|normal|normal'],
      ['Times New Roman|normal|normal', 'Times New Roman|normal|italic'],
      ['Arial|normal|normal', 'Times New Roman|normal|normal'],
      ['Arial|normal|normal', 'Courier New|normal|normal'],
      ['Microsoft YaHei|normal|normal', 'Arial|normal|normal'],
    ]
    for (const [aKey, bKey] of pairs) {
      const d = diffScreenshots(shots[aKey], shots[bKey])
      report.pixelComparisons.push({ a: aKey, b: bKey, ...d })
      check(`字体外观真实不同：${aKey} vs ${bKey}（像素差异>500 且字形掩码 IoU<0.92）`, d.changedPixels > 500 && d.maskIou < 0.92, d)
    }
    const regMag = countMagenta(shots['Microsoft YaHei|normal|normal'])
    const boldMag = countMagenta(shots['Microsoft YaHei|bold|normal'])
    check('微软雅黑 Bold 品红像素显著多于 Regular（真实粗体字形）', boldMag > regMag * 1.3, { regular: regMag, bold: boldMag, ratio: Number((boldMag / Math.max(1, regMag)).toFixed(2)) })

    // ---------- A2. 自定义/边界组合：SimSun Bold 收敛、Noto Serif 回退、Arial/Courier 斜体、Times/粗斜体 ----------
    const customCases = [
      {
        key: 'simsun-bold', family: 'SimSun', weight: 'bold', style: 'normal',
        expect: { family: 'SimSun', weight: 'normal', style: 'normal' }, request: 'simsun-regular.woff2', reusedRequest: true,
        labelExpect: 'SimSun Bold', forbidden: ['simsun-bold.woff2'],
      },
      {
        key: 'dengxian-bold', family: 'DengXian', weight: 'bold', style: 'normal',
        expect: { family: 'DengXian', weight: 'bold', style: 'normal' }, request: 'dengxian-bold.woff2',
        labelExpect: 'DengXian Bold',
      },
      {
        key: 'noto-serif', family: 'Noto Serif', weight: 'normal', style: 'normal',
        expect: { family: 'Arial Unicode MS', weight: 'normal', style: 'normal' }, request: 'arial-unicode-ms-regular.woff2',
        labelExpect: 'Noto Serif Regular', forbidden: ['noto-serif-regular.woff2'],
      },
      {
        key: 'arial-italic', family: 'Arial', weight: 'normal', style: 'italic',
        expect: { family: 'Arial', weight: 'normal', style: 'italic' }, request: 'arial-italic.woff2',
        labelExpect: 'Arial Italic',
      },
      {
        key: 'arial-bold-italic', family: 'Arial', weight: 'bold', style: 'italic',
        expect: { family: 'Arial', weight: 'bold', style: 'italic' }, request: 'arial-bold-italic.woff2',
        labelExpect: 'Arial Bold Italic',
      },
      {
        key: 'courier-new-italic', family: 'Courier New', weight: 'normal', style: 'italic',
        expect: { family: 'Courier New', weight: 'normal', style: 'italic' }, request: 'courier-new-italic.woff2',
        labelExpect: 'Courier New Italic',
      },
      {
        key: 'courier-new-bold-italic', family: 'Courier New', weight: 'bold', style: 'italic',
        expect: { family: 'Courier New', weight: 'bold', style: 'italic' }, request: 'courier-new-bold-italic.woff2',
        labelExpect: 'Courier New Bold Italic',
      },
      {
        key: 'times-bold-italic', family: 'Times New Roman', weight: 'bold', style: 'italic',
        expect: { family: 'Times New Roman', weight: 'bold', style: 'italic' }, request: 'times-new-roman-bold-italic.woff2',
        labelExpect: 'Times New Roman Bold Italic',
      },
    ]
    const customShots = {}
    for (const c of customCases) {
      const reqBefore = report.fontRequests.length
      const spec = labelSpec(c.family, { fontWeight: c.weight, fontStyle: c.style })
      await server.tools.geo_update.execute({ id: 'font-qa-pt', patch: { labeling: spec } }, execCtx)
      await waitFor(page, async () => {
        const st = await readLabelFonts(page, 'FontQA-Point')
        const f = st.classes[0]
        return {
          ok: Boolean(st.labelsVisible && f && f.family === c.expect.family && f.weight === c.expect.weight && f.style === c.expect.style),
          f,
        }
      }, 30000, `custom font ${c.key}`)
      await page.waitForTimeout(5000)
      const st = await readLabelFonts(page, 'FontQA-Point')
      const f = st.classes[0] || {}
      const buf = await page.locator('.esri-view').first().screenshot({ timeout: 30000 })
      await fs.writeFile(path.join(ARTIFACT_DIR, `custom-${c.key}.png`), buf)
      customShots[c.key] = buf
      const magenta = countMagenta(buf)
      const newWoff2 = [...new Set(report.fontRequests.slice(reqBefore))]
      const sel = await openFontSelect(page, 'FontQA-Point')
      const selectedLabel = await sel.locator('option:checked').innerText().catch(() => '')
      const forbiddenHit = (c.forbidden || []).filter(name => report.fontRequests.includes(name))
      const requestSeen = report.fontRequests.includes(c.request) && (c.reusedRequest || newWoff2.includes(c.request))
      report.customFonts = report.customFonts || []
      report.customFonts.push({
        key: c.key,
        input: { family: c.family, weight: c.weight, style: c.style },
        expected: c.expect,
        symbolFont: { family: f.family, weight: f.weight, style: f.style },
        selectedLabel,
        expectedLabel: c.labelExpect,
        newWoff2,
        magenta,
      })
      check(
        `自定义/边界字体「${c.key}」解析与渲染正确（生效 ${c.expect.family} ${c.expect.weight}/${c.expect.style}，下拉标签「${selectedLabel}」）`,
        f.family === c.expect.family && f.weight === c.expect.weight && f.style === c.expect.style &&
          magenta > 500 && requestSeen && forbiddenHit.length === 0 &&
          report.failedFontResponses.length === 0 && selectedLabel === c.labelExpect,
        {
          symbolFont: { family: f.family, weight: f.weight, style: f.style },
          selectedLabel, expectedLabel: c.labelExpect, request: c.request, newWoff2,
          forbiddenHit, magenta, failedFonts: report.failedFontResponses.slice(0, 5),
        },
      )
    }
    const simsunBoldDiff = diffScreenshots(shots['SimSun|normal|normal'], customShots['simsun-bold'])
    check(
      '宋体自定义 Bold 收敛为常规后与宋体 Regular 外观一致（中文真实宋体笔画、非 SimSun-ExtB 方框）',
      simsunBoldDiff.maskIou > 0.94 && countMagenta(customShots['simsun-bold']) > 500,
      simsunBoldDiff,
    )
    for (const [key, baseKey] of [
      ['arial-italic', 'Arial|normal|normal'],
      ['arial-bold-italic', 'Arial|bold|normal'],
      ['courier-new-italic', 'Courier New|normal|normal'],
      ['courier-new-bold-italic', 'Courier New|normal|normal'],
      ['times-bold-italic', 'Times New Roman|normal|normal'],
    ]) {
      const d = diffScreenshots(shots[baseKey], customShots[key])
      check(
        `斜体外观真实生效：${key} vs ${baseKey}（像素差异>500 且字形掩码 IoU<0.92）`,
        d.changedPixels > 500 && d.maskIou < 0.92,
        d,
      )
    }
    const dengxianRegMag = countMagenta(shots['DengXian|normal|normal'])
    const dengxianBoldMag = countMagenta(customShots['dengxian-bold'])
    check(
      '等线 Bold 使用真实粗体 woff2，品红像素显著多于 Regular',
      dengxianBoldMag > dengxianRegMag * 1.25,
      { regular: dengxianRegMag, bold: dengxianBoldMag, ratio: Number((dengxianBoldMag / Math.max(1, dengxianRegMag)).toFixed(2)) },
    )
    check(
      '全程未请求 simsun-bold.woff2 / noto-serif-regular.woff2 等未合并或错误字库',
      !report.fontRequests.includes('simsun-bold.woff2') && !report.fontRequests.includes('noto-serif-regular.woff2'),
      { unique: [...new Set(report.fontRequests)] },
    )

    // ---------- B. 面图层伴随层字体同步 ----------
    const polyFile = 'font-qa-polys.geojson'
    await fs.writeFile(path.join(server.workspaceDir, polyFile), JSON.stringify(makePolygonGeoJson()))
    await server.tools.geo_render.execute({
      descriptor: { id: 'font-qa-poly', title: 'FontQA-Polygon', sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/${polyFile}` }, labeling: labelSpec('SimSun') },
    }, execCtx)
    await setExplicitView(page, 116.33, 39.84, 2000000)
    await waitFor(page, async () => {
      const st = await readLabelFonts(page, 'FontQA-Polygon')
      return { ok: st.exists && st.companions.some(c => c.labelsVisible && c.featureCount > 0), st }
    }, 60000, 'polygon companion active')
    await page.waitForTimeout(3000)

    for (const opt of [FONT_OPTIONS.find(o => o.value === 'KaiTi|normal|normal'), FONT_OPTIONS.find(o => o.value === 'Times New Roman|normal|italic')]) {
      const sel = await openFontSelect(page, 'FontQA-Polygon')
      await sel.selectOption(opt.value)
      await waitFor(page, async () => {
        const st = await readLabelFonts(page, 'FontQA-Polygon')
        const compFonts = st.companions.flatMap(c => c.classes)
        return { ok: compFonts.length > 0 && compFonts.every(f => f.family === opt.family && f.style === opt.style) }
      }, 25000, `companion font ${opt.value}`)
      await page.waitForTimeout(4500)
      const st = await readLabelFonts(page, 'FontQA-Polygon')
      const buf = await page.locator('.esri-view').first().screenshot({ timeout: 30000 })
      await fs.writeFile(path.join(ARTIFACT_DIR, `poly-${opt.family.replace(/\s+/g, '-')}-${opt.style}.png`), buf)
      const mag = countMagenta(buf)
      const compFonts = st.companions.flatMap(c => c.classes)
      check(`面伴随层字体同步生效并真实渲染：${opt.label}`, compFonts.length > 0 && compFonts.every(f => f.family === opt.family && f.weight === opt.weight && f.style === opt.style) && mag > 300, { compFonts: compFonts.slice(0, 1), companionVisible: st.companions.map(c => c.labelsVisible), magenta: mag })
    }

    // ---------- C. 10 万密集点抽样：改字体性能与抽样保留 ----------
    const bigCount = 100000
    const bigFile = 'font-qa-big-100k.geojson'
    await fs.writeFile(path.join(server.workspaceDir, bigFile), JSON.stringify(makePointGeoJson(bigCount, { cx: 115.5, cy: 35.75, spanW: 0.5, spanH: 0.4 })))
    await server.tools.geo_render.execute({
      descriptor: { id: 'font-qa-big', title: 'FontQA-Big100k', sourceType: 'geojson', ref: { kind: 'url', url: `${server.base}/fixtures/${bigFile}` }, labeling: labelSpec('Microsoft YaHei') },
    }, execCtx)
    await setExplicitView(page, 115.5, 35.75, 500000)
    await waitFor(page, async () => {
      const st = await readLabelFonts(page, 'FontQA-Big100k')
      const c = st.classes?.[0]
      return { ok: Boolean(st.labelsVisible && c && /IN\s*\(/.test(c.where)), c }
    }, 60000, 'dense 100k point OID sampling active')
    await page.waitForTimeout(3000)
    await wrapRendererToken(page, 'FontQA-Big100k')
    await wrapQueryCounters(page, 'FontQA-Big100k')
    const rendererBefore = (await readLabelFonts(page, 'FontQA-Big100k')).rendererUid
    const beforeCounts = await readQueryCounters(page, 'FontQA-Big100k')

    // 既有基线对照：只改字号（同走 applyLabeling + labelingInfo 替换路径）的 maxLongTask。
    const selInitial = await openFontSelect(page, 'FontQA-Big100k')
    void selInitial
    const setFontSizeInput = async val => {
      await page.evaluate(v => {
        const el = document.querySelector('.dsh-geo-label-style-editor input[title="字号（points）"]')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, String(v))
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }, val)
    }
    await setFontSizeInput(25)
    await page.waitForTimeout(4000)
    await startMonitor(page)
    await setFontSizeInput(24)
    await page.waitForTimeout(4500)
    const baselineSizePerf = await stopMonitor(page)
    report.bigFontSizeBaseline = baselineSizePerf
    console.log('INFO 10 万点改字号基线 perf:', JSON.stringify(baselineSizePerf))

    const bigFontResults = []
    for (const opt of [FONT_OPTIONS.find(o => o.value === 'SimSun|normal|normal'), FONT_OPTIONS.find(o => o.value === 'Times New Roman|normal|italic')]) {
      const sel = await openFontSelect(page, 'FontQA-Big100k')
      await startMonitor(page)
      const t0 = Date.now()
      await sel.selectOption(opt.value)
      await waitFor(page, async () => {
        const st = await readLabelFonts(page, 'FontQA-Big100k')
        const f = st.classes[0]
        return { ok: Boolean(f && f.family === opt.family && f.style === opt.style && /IN\s*\(/.test(f.where)), f }
      }, 30000, `big layer font ${opt.value}`)
      await page.waitForTimeout(5000)
      const wallMs = Date.now() - t0
      const perf = await stopMonitor(page)
      const st = await readLabelFonts(page, 'FontQA-Big100k')
      const afterCounts = await readQueryCounters(page, 'FontQA-Big100k')
      const qDelta = {
        qfGeom: (afterCounts?.qfGeom ?? 0) - (beforeCounts?.qfGeom ?? 0),
        qoids: (afterCounts?.qoids ?? 0) - (beforeCounts?.qoids ?? 0),
      }
      const buf = await page.locator('.esri-view').first().screenshot({ timeout: 30000 })
      await fs.writeFile(path.join(ARTIFACT_DIR, `big100k-${opt.family.replace(/\s+/g, '-')}-${opt.style}.png`), buf)
      const mag = countMagenta(buf)
      beforeCounts.qfGeom = afterCounts.qfGeom
      beforeCounts.qoids = afterCounts.qoids
      const f = st.classes[0]

      // 单次切换的干净长任务测量（先切走再切回目标字体，监控区间只包含一次目标切换，不混入其它字体切换）。
      await sel.selectOption('Arial|normal|normal')
      await page.waitForTimeout(4500)
      const beforeSingle = await readQueryCounters(page, 'FontQA-Big100k')
      await startMonitor(page)
      await sel.selectOption(opt.value)
      await waitFor(page, async () => {
        const stW = await readLabelFonts(page, 'FontQA-Big100k')
        const fW = stW.classes[0]
        return { ok: Boolean(fW && fW.family === opt.family && fW.style === opt.style) }
      }, 30000, `warm single switch ${opt.value}`)
      await page.waitForTimeout(4500)
      const warmPerf = await stopMonitor(page)
      const afterSingle = await readQueryCounters(page, 'FontQA-Big100k')
      const singleQDelta = { qfGeom: afterSingle.qfGeom - beforeSingle.qfGeom, qoids: afterSingle.qoids - beforeSingle.qoids }
      const warmState = await readLabelFonts(page, 'FontQA-Big100k')
      const warmMag = countMagenta(await page.locator('.esri-view').first().screenshot({ timeout: 30000 }))
      bigFontResults.push({ option: opt.label, coldPerf: perf, warmPerf, qDelta, symbolFont: f, warmSymbolFont: warmState.classes[0], magenta: mag })

      check(`10 万点切换字体为「${opt.label}」：无秒级长任务(<1500ms，SwiftShader 软渲染)、无源空间查询增量、renderer 不变、抽样保留且标签非空`,
        perf.maxLongTaskMs < 1500 && warmPerf.maxLongTaskMs < 1500 && qDelta.qfGeom === 0 && qDelta.qoids === 0 && singleQDelta.qfGeom === 0 && singleQDelta.qoids === 0 && st.rendererUid === rendererBefore && f.family === opt.family && f.style === opt.style && mag > 300 && warmMag > 300,
        { coldPerf: perf, warmSinglePerf: warmPerf, qDelta, singleQDelta, symbolFont: f, warmFont: warmState.classes[0], magenta: mag, baselineSizeMaxLongTask: baselineSizePerf?.maxLongTaskMs })
    }

    // ---------- D. 未知字族离线回退，不缺字、无字体 404 ----------
    const fallbackSpec = labelSpec('Totally Unknown Custom Font XYZ', { fontStyle: 'italic', fontWeight: 'bold' })
    await server.tools.geo_update.execute({ id: 'font-qa-pt', patch: { labeling: fallbackSpec } }, execCtx)
    await setExplicitView(page, 116.4, 39.9, 1600000)
    await waitFor(page, async () => {
      const st = await readLabelFonts(page, 'FontQA-Point')
      return { ok: st.classes?.[0]?.family === 'Arial Unicode MS' && st.labelsVisible, st }
    }, 30000, 'unknown family fallback to Arial Unicode MS')
    await page.waitForTimeout(5000)
    const fbState = await readLabelFonts(page, 'FontQA-Point')
    const fbBuf = await page.locator('.esri-view').first().screenshot({ timeout: 30000 })
    await fs.writeFile(path.join(ARTIFACT_DIR, 'fallback-unknown-family.png'), fbBuf)
    check('未知字族回退本地 Arial Unicode MS（保留 bold），标签真实非空且无字体 404',
      fbState.classes[0].family === 'Arial Unicode MS' && fbState.classes[0].weight === 'bold' && countMagenta(fbBuf) > 500 && report.failedFontResponses.length === 0,
      { font: fbState.classes[0], magenta: countMagenta(fbBuf), failedFonts: report.failedFontResponses.slice(0, 5) })

    // ---------- D2. 通过真实 UI 切换三维 SceneView 验证 LabelSymbol3D 中文/英文标签绘制 ----------
    await server.tools.geo_update.execute({ id: 'font-qa-pt', patch: { labeling: labelSpec('KaiTi') } }, execCtx)
    await waitFor(page, async () => {
      const st = await readLabelFonts(page, 'FontQA-Point')
      return { ok: st.classes?.[0]?.family === 'KaiTi' && st.labelsVisible, cls: st.classes?.[0] }
    }, 30000, 'point layer reset to KaiTi before 3D')
    await setExplicitView(page, 116.4, 39.9, 1600000)
    await closeAllDialogs(page)
    await page.locator('.dsh-geo-tool-viewmode').click()
    const sceneBtn = page.locator('.dsh-geo-viewmode-menu button.dsh-geo-menu-item[title="强制三维 SceneView"]')
    await sceneBtn.waitFor({ state: 'visible', timeout: 15000 })
    await sceneBtn.click()
    const sceneSwitch = await waitFor(page, async () => {
      const v = await viewEval(page, ({ view }) => ({ type: view.type, destroyed: view.destroyed, width: view.width, height: view.height }), null).catch(() => null)
      const st = await readLabelFonts(page, 'FontQA-Point')
      return {
        ok: Boolean(v && (v.type === '3d' || v.type === 'scene') && !v.destroyed && st.loaded && st.labelsVisible && st.classes?.[0]?.type === 'label-3d'),
        v, cls: st.classes?.[0],
      }
    }, 60000, 'real UI SceneView with LabelSymbol3D')
    await viewEval(page, async ({ view, arg }) => {
      try { view.animation?.cancel?.() } catch {}
      const sr = view.spatialReference
      const merc = !(sr && (sr.wkid === 4326 || sr.wkid === 4269))
      const x = merc ? (arg.lon * 20037508.34) / 180 : arg.lon
      const y = merc ? (Math.log(Math.tan(((90 + arg.lat) * Math.PI) / 360)) / (Math.PI / 180)) * (20037508.34 / 180) : arg.lat
      const target = new view.center.constructor({ x, y, spatialReference: sr })
      try { await view.goTo({ center: target, zoom: arg.zoom }, { animate: false }) } catch { view.center = target; view.zoom = arg.zoom }
      await new Promise(r => setTimeout(r, 1500))
      return { type: view.type, zoom: view.zoom }
    }, { lon: 116.4, lat: 39.9, zoom: 10 }).catch(() => null)
    await page.waitForTimeout(4000)
    // 3D 标注（LabelSymbol3D）首次渲染需要：图层标注异步初始化 + 文字纹理图集上传 + 去冲突器(Deconflictor)计算，
    // 在同一会话已加载 10 万点图层且 SwiftShader 软渲染时，首次标注出现可能超过 1 分钟，因此轮询截图直到品红像素达标（上限 150 秒）。
    const pollSceneInk = async (minInk, timeoutMs) => {
      const deadline = Date.now() + timeoutMs
      let buf = null
      let ink = 0
      while (Date.now() < deadline) {
        buf = await page.locator('.esri-view').first().screenshot({ timeout: 30000 })
        ink = countMagenta(buf)
        if (ink >= minInk) break
        await page.waitForTimeout(2000)
      }
      return { buf, ink }
    }
    const sceneUiState = await readLabelFonts(page, 'FontQA-Point')
    const sceneUiShot = await pollSceneInk(150, 150000)
    const sceneUiBuf = sceneUiShot.buf
    await fs.writeFile(path.join(ARTIFACT_DIR, 'scene3d-real-ui-kaiti.png'), sceneUiBuf)
    const sceneUiInk = sceneUiShot.ink
    check(
      '真实 UI 切到三维 SceneView 后 KaiTi LabelSymbol3D 透传并绘制中文/英文标签（非空白）',
      sceneSwitch.v && (sceneSwitch.v.type === '3d' || sceneSwitch.v.type === 'scene') && sceneSwitch.cls?.type === 'label-3d' && sceneUiState.classes?.[0]?.type === 'label-3d' &&
        sceneUiState.classes?.[0]?.family === 'KaiTi' && sceneUiState.labelsVisible && sceneUiInk > 150,
      { view: sceneSwitch.v, cls: sceneSwitch.cls, sceneUiState: sceneUiState.classes?.[0], sceneUiInk },
    )
    // 在真实 3D SceneView 中通过 UI 下拉切到 Times New Roman Italic，确认 3D 字体切换同步生效。
    let sceneItalicInk = 0
    let sceneItalicFont = null
    try {
      const sceneSelect = await openFontSelect(page, 'FontQA-Point')
      await sceneSelect.selectOption('Times New Roman|normal|italic')
      await waitFor(page, async () => {
        const st = await readLabelFonts(page, 'FontQA-Point')
        return {
          ok: st.classes?.[0]?.type === 'label-3d' && st.classes?.[0]?.family === 'Times New Roman' && st.classes?.[0]?.style === 'italic',
          cls: st.classes?.[0],
        }
      }, 20000, '3D font switch to Times New Roman Italic')
      await page.waitForTimeout(3000)
      const sceneItalicShot = await pollSceneInk(100, 45000)
      const sceneItalicBuf = sceneItalicShot.buf
      await fs.writeFile(path.join(ARTIFACT_DIR, 'scene3d-real-ui-times-italic.png'), sceneItalicBuf)
      sceneItalicInk = sceneItalicShot.ink
      sceneItalicFont = (await readLabelFonts(page, 'FontQA-Point')).classes?.[0] || null
    } catch (err) {
      report.scene3dFontSwitchError = String(err?.message || err)
    }
    check(
      '真实 3D SceneView 中切换字体为 Times New Roman Italic 后 LabelSymbol3D 透传并继续绘制标签',
      sceneItalicFont?.type === 'label-3d' && sceneItalicFont?.family === 'Times New Roman' && sceneItalicFont?.style === 'italic' && sceneItalicInk > 100,
      { font: sceneItalicFont, ink: sceneItalicInk, error: report.scene3dFontSwitchError },
    )
    await closeAllDialogs(page)
    await page.locator('.dsh-geo-tool-viewmode').click()
    await page.locator('.dsh-geo-viewmode-menu button.dsh-geo-menu-item[title="强制二维 MapView"]').click()
    const backTo2D = await waitFor(page, async () => {
      const v = await viewEval(page, ({ view }) => ({ type: view.type }), null).catch(() => null)
      const st = await readLabelFonts(page, 'FontQA-Point')
      return { ok: v?.type === '2d' && st.loaded && st.classes?.[0]?.type === 'text' && st.classes?.[0]?.family === 'Times New Roman' && st.classes?.[0]?.style === 'italic', v, cls: st.classes?.[0] }
    }, 60000, 'switch back from SceneView to 2D MapView')
    report.scene3dRealUi = { sceneSwitch, sceneUiFont: sceneUiState.classes?.[0], sceneUiInk, sceneItalicFont, sceneItalicInk, backTo2D: backTo2D.cls }

    // ---------- E. 3D LabelSymbol3D 字体属性 + SceneView 实际标注加载 + Canvas FontFace 外观差异 ----------
    const threeDCheck = await page.evaluate(async () => {
      const mod = await import('/dsh-geo/vendor/arcgis.js?v=qa-fullstack')
      const families = ['Microsoft YaHei', 'SimSun', 'SimHei', 'KaiTi', 'FangSong', 'DengXian', 'Arial', 'Times New Roman', 'Courier New']
      const fontChecks = families.map(family => {
        const sym = new mod.LabelSymbol3D({ symbolLayers: [new mod.TextSymbol3DLayer({ material: { color: [0, 0, 0, 1] }, size: 20, font: { family, weight: 'bold', style: 'normal' } })] })
        return { family, symbolFamily: sym.symbolLayers.getItemAt(0).font.family, symbolType: sym.type }
      })
      // 3D 文字最终由 Canvas 2D `ctx.font` 绘制（TextRenderParameters.setFontProperties）：
      // 直接用 Canvas 2D 量测各字体渲染同一文本的宽度与像素签名，验证系统字体与粗体/斜体真实生效。
      const canvasFontMetrics = (fontStr, text) => {
        const c = document.createElement('canvas')
        c.width = 900; c.height = 120
        const ctx = c.getContext('2d')
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height)
        ctx.font = fontStr
        ctx.fillStyle = '#000000'
        ctx.fillText(text, 20, 70)
        const width = ctx.measureText(text).width
        const img = ctx.getImageData(0, 0, c.width, c.height).data
        let ink = 0
        for (let i = 0; i < img.length; i += 4) if (img[i] < 128) ink++
        return { fontStr, width: Math.round(width * 10) / 10, ink }
      }
      const text = '北京 Beijing'
      const canvasSamples = {
        yahei: canvasFontMetrics('normal 32px "Microsoft YaHei"', text),
        yaheiBold: canvasFontMetrics('bold 32px "Microsoft YaHei"', text),
        simsun: canvasFontMetrics('normal 32px "SimSun"', text),
        kaiti: canvasFontMetrics('normal 32px "KaiTi"', text),
        times: canvasFontMetrics('normal 32px "Times New Roman"', text),
        timesItalic: canvasFontMetrics('italic 32px "Times New Roman"', text),
      }
      return { fontChecks, canvasSamples }
    })
    report.threeDCheck = threeDCheck
    const cs = threeDCheck.canvasSamples
    const distinctCanvasFonts = new Set([cs.yahei.width, cs.simsun.width, cs.kaiti.width, cs.times.width]).size
    check('3D TextSymbol3DLayer font.family 按所选字族+粗体构造，且 Canvas FontFace 中文/英文/粗体/斜体真实区分',
      threeDCheck.fontChecks.every(c => c.symbolFamily === c.family && c.symbolType === 'label-3d') &&
      distinctCanvasFonts >= 3 && cs.yaheiBold.ink > cs.yahei.ink * 1.2 && cs.timesItalic.width !== cs.times.width,
      { distinctCanvasFonts, canvasSamples: cs })

    // 真实 SceneView 中给 GeoJSONLayer 应用 LabelSymbol3D 标注并确认图层视图与标注加载成功。
    const sceneCheck = await page.evaluate(async () => {
      const mod = await import('/dsh-geo/vendor/arcgis.js?v=qa-fullstack')
      const host = document.createElement('div')
      host.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:650px;z-index:99999;background:#fff'
      document.body.appendChild(host)
      let sceneView = null
      try {
        const map = new mod.Map({ basemap: null })
        const fcUrl = `${location.origin}/fixtures/font-poc-scene.geojson`
        // 使用与 2D 相同的已有 GeoJSON 数据源
        const layer = new mod.GeoJSONLayer({
          url: `${location.origin}/fixtures/font-qa-points.geojson`,
          renderer: { type: 'simple', symbol: { type: 'simple-marker', size: 8, color: [30, 100, 200, 1] } },
        })
        map.add(layer)
        sceneView = new mod.SceneView({ container: host, map, center: { x: 116.4, y: 39.9, spatialReference: { wkid: 4326 } }, zoom: 10 })
        const withTimeout = (p, ms, tag) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + tag)), ms))])
        await withTimeout(sceneView.when(), 30000, 'sceneView.when')
        await withTimeout(layer.load(), 20000, 'layer.load')
        const sym = new mod.LabelSymbol3D({ symbolLayers: [new mod.TextSymbol3DLayer({ material: { color: [200, 0, 200, 1] }, size: 22, halo: { color: [255, 255, 255, 1], size: 1 }, font: { family: 'KaiTi', weight: 'normal', style: 'normal' } })] })
        layer.labelingInfo = [new mod.LabelClass({ labelExpressionInfo: { expression: '$feature.name' }, symbol: sym, labelPlacement: 'above-center' })]
        layer.labelsVisible = true
        await withTimeout(sceneView.whenLayerView(layer), 25000, 'whenLayerView')
        await new Promise(r => setTimeout(r, 6000))
        const res = { symbolType: layer.labelingInfo[0].symbol.type, fontFamily: layer.labelingInfo[0].symbol.symbolLayers.getItemAt(0).font.family, labelsVisible: layer.labelsVisible, layerLoaded: layer.loaded, width: sceneView.width, height: sceneView.height }
        return res
      } catch (e) {
        return { error: String(e?.message || e) }
      } finally {
        try { sceneView?.destroy() } catch {}
        host.remove()
      }
      void fcUrl
    }).catch(e => ({ error: String(e) }))
    report.sceneCheck = sceneCheck
    check('3D SceneView 真实加载 LabelSymbol3D（所选 KaiTi）并挂载到图层 labelingInfo',
      sceneCheck.fontFamily === 'KaiTi' && sceneCheck.labelsVisible === true && sceneCheck.layerLoaded === true,
      sceneCheck)

    // ---------- F. 全局离线 / 错误汇总 ----------
    check('全程 2D 标注 PBF 字形请求数为 0（woff2 复杂塑形不走 PBF）', report.pbfRequests.length === 0, { pbfCount: report.pbfRequests.length, sample: report.pbfRequests.slice(0, 5) })
    check('全程字体 HTTP 4xx/5xx 失败为 0', report.failedFontResponses.length === 0, report.failedFontResponses.slice(0, 5))
    check('全程未请求 ArcGIS 在线 CDN 字体/脚本域名（static.arcgis.com / js.arcgis.com）', report.externalArcgisRequests.length === 0, report.externalArcgisRequests.slice(0, 5))
    check('全程 pageErrors === 0', report.pageErrors.length === 0, report.pageErrors.slice(0, 5))
    const nonNetworkConsole = report.consoleErrors.filter(e => !/Failed to load resource|net::|404/i.test(e))
    check('全程无新增非网络类 console.error', nonNetworkConsole.length === 0, nonNetworkConsole.slice(0, 8))

    await context.close().catch(() => {})
  } catch (err) {
    check('QA 脚本执行未抛出未捕获异常', false, String(err?.stack || err).slice(0, 2000))
  } finally {
    report.summary = {
      passed: report.checks.filter(c => c.pass).length,
      failed: report.checks.filter(c => !c.pass).length,
      total: report.checks.length,
    }
    report.fontRequestsUnique = [...new Set(report.fontRequests)]
    await fs.writeFile(path.join(ARTIFACT_DIR, 'report.json'), JSON.stringify(report, null, 2)).catch(() => {})
    console.log('LABEL_FONT_QA_SUMMARY', JSON.stringify(report.summary))
    if (browser) await browser.close().catch(() => {})
    if (server) {
      await server.close().catch(() => {})
      await fs.rm(server.root, { recursive: true, force: true }).catch(() => {})
    }
  }
  if (report.summary.failed > 0) process.exitCode = 1
}

main().catch(err => {
  console.error(err)
  process.exitCode = 2
})
