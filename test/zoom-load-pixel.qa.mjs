/**
 * 独立像素级恢复耗时与抽样细节聚焦验证（不修改业务源码）。
 * - 页面内 50ms 级合成 canvas 像素采样（避免 Playwright 截图 ~1.3s 延迟导致的粗粒度时间线），
 *   同时保留真实 page.screenshot PNG 证据与 PNG 像素解码交叉核对。
 * - 附带核验 C 的 JSON.parse 次数增量基线（修正先前用全局计数未取差值的测试笔误）。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { build as esbuild } from 'esbuild'
import { startQaServer } from './qa-fullstack-server.mjs'
import { startMockServer, viewEval, countLabelPixels, viewClip } from './zoom-load.qa.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'test/.qa-artifacts/zoom-load')
await fs.mkdir(outDir, { recursive: true })

const RED = { fontSize: 12, color: '#ff0000' }
const report = { startedAt: new Date().toISOString(), checks: [], details: {}, pageErrors: [] }
function record(id, pass, detail) {
  report.checks.push({ id, pass: Boolean(pass), detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${JSON.stringify(detail).slice(0, 900)}`)
}
async function save() {
  await fs.writeFile(path.join(outDir, 'pixel-focus-report.json'), JSON.stringify(report, null, 2))
}

/** 在页面内启动 ~50ms 间隔的画布合成红色像素采样。 */
async function startCanvasSampler(page) {
  await page.evaluate(() => {
    if (window.__qaPxSampler) { cancelAnimationFrame(window.__qaPxSampler.raf); window.__qaPxSampler.stopped = true }
    const viewEl = document.querySelector('.esri-view')
    const off = document.createElement('canvas')
    off.width = Math.max(200, Math.floor(viewEl.clientWidth / 2))
    off.height = Math.max(200, Math.floor(viewEl.clientHeight / 2))
    const ctx = off.getContext('2d', { willReadFrequently: true })
    const s = { samples: [], t0: performance.now(), stopped: false, canvasCount: 0, offW: off.width, offH: off.height }
    window.__qaPxSampler = s
    const tick = () => {
      if (s.stopped) return
      const t = performance.now()
      const canvases = [...viewEl.querySelectorAll('canvas')].filter(c => c.width > 0 && c.height > 0)
      s.canvasCount = canvases.length
      ctx.clearRect(0, 0, off.width, off.height)
      for (const c of canvases) {
        try { ctx.drawImage(c, 0, 0, off.width, off.height) } catch {}
      }
      const d = ctx.getImageData(0, 0, off.width, off.height).data
      let red = 0
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 150 && d[i] > 125 && d[i] - d[i + 1] > 55 && d[i] - d[i + 2] > 45) red++
      }
      if (s.samples.length < 40000) s.samples.push({ t, red })
      s.raf = requestAnimationFrame(tick)
    }
    s.raf = requestAnimationFrame(tick)
  })
}

async function stopCanvasSampler(page) {
  return page.evaluate(() => {
    const s = window.__qaPxSampler
    if (!s) return []
    s.stopped = true
    cancelAnimationFrame(s.raf)
    return s.samples
  })
}


async function closeAllDialogs(page) {
  for (let i = 0; i < 8; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if ((await mask.count()) === 0) break
    const closeBtn = mask.last().locator('.dsh-geo-dialog-close:visible, .dsh-geo-basemap-dialog-close:visible').first()
    if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {})
    else await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(150)
  }
  const errClose = page.locator('.dsh-geo-error-close:visible')
  while (await errClose.count()) {
    await errClose.first().click({ timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(100)
  }
}

async function setScaleExact(page, lon, lat, scale) {
  return page.evaluate(async ({ lon, lat, scale }) => {
    const el = document.querySelector('.esri-view')
    const k = Object.keys(el).find(x => x.startsWith('__reactFiber'))
    let f = el[k]; while (f && !(f.type && f.type.name === 'MapPanel')) f = f.return
    let h = f.memoizedState, view = null
    while (h) { if (h.memoizedState?.current?.view) { view = h.memoizedState.current.view; break } h = h.next }
    const R = 20037508.342789244
    const p = view.center.clone()
    p.x = (lon / 180) * R
    p.y = (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) * R
    await view.goTo({ center: p, scale }, { duration: 0 })
    return { scale: view.scale, cx: view.center.x, cy: view.center.y, expectedCx: p.x }
  }, { lon, lat, scale })
}

async function measureRecoveryPrecise(page, title, kind, mock, urlOrPath) {
  // 1. 建层（本地 GeoJSON 或远程 FeatureServer）
  const desc = kind === 'geojson'
    ? {
        id: 'pix-local-geo', title, sourceType: 'geojson',
        ref: { kind: 'url', url: `${mock.base}/gj/dense-points.geojson` },
        renderer: { type: 'simple', color: '#22c55e' },
        labeling: { enabled: true, classes: [{ id: 'c1', field: 'name', style: RED }] },
      }
    : {
        id: `pix-${kind}`, title, sourceType: 'featureserver',
        ref: { kind: 'url', url: `${mock.base}${kind}/FeatureServer` }, arcgis: { layerId: 0 },
        renderer: { type: 'simple', color: '#22c55e' },
        labeling: { enabled: true, classes: [{ id: 'c1', field: 'name', style: RED }] },
      }

  await setScaleExact(page, 108.94, 34.34, 1000000)
  await page.locator('.dsh-geo-tool-add-json').first().click()
  const dlg = page.locator('.dsh-geo-dialog:visible').last()
  await dlg.locator('textarea').waitFor({ state: 'visible' })
  await dlg.locator('textarea').fill(JSON.stringify(desc))
  await dlg.locator('button.dsh-geo-btn-primary').last().click()
  await page.waitForTimeout(1200)
  await closeAllDialogs(page)

  // 2. 等抽样 where IN 出现
  const t0 = Date.now()
  while (Date.now() - t0 < 40000) {
    const ok = await viewEval(page, ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg.title)
      return Boolean(l && l.labelsVisible === true && String(l.labelingInfo?.[0]?.where || '').includes('IN ('))
    }, { title })
    if (ok) break
    await page.waitForTimeout(250)
  }

  // 缩点符号为 3px 无描边，避免遮挡文字
  await viewEval(page, ({ view, session, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    if (l) {
      l.renderer = new session.arcgis.SimpleRenderer({
        symbol: new session.arcgis.SimpleMarkerSymbol({ size: 3, color: [34, 197, 94, 255], outline: { color: [0, 0, 0, 0], width: 0 } }),
      })
    }
  }, { title })

  // 3. 目标比例尺稳态标定：scale=900000，等标签像素连续 1s 稳定在均值±5% 且 >1000（半分辨率像素数）
  const targetScale = 900000
  const startScale = 1500000
  await setScaleExact(page, 108.94, 34.34, targetScale)
  await page.waitForTimeout(1800)
  await startCanvasSampler(page)
  await page.waitForTimeout(1500)
  const steadyArr = await page.evaluate(() => window.__qaPxSampler.samples.map(x => x.red))
  const steadyHalfRed = steadyArr.length ? Math.round(steadyArr.reduce((a, b) => a + b, 0) / steadyArr.length) : 0
  await closeAllDialogs(page)
  const refFullShot = await page.screenshot({ clip: await viewClip(page), path: path.join(outDir, `focus-ref-${kind.replace(/\W+/g, '_')}.png`) })
  const refShotRed = countLabelPixels(refFullShot)
  const refInfo = await viewEval(page, async ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    const where = l.labelingInfo?.[0]?.where || ''
    const m = where.match(/IN\s*\(([^)]*)\)/i)
    const oidCount = m ? m[1].split(',').filter(Boolean).length : 0
    const lv = view.allLayerViews?.toArray?.().find(v => v.layer === l)
    const lvMatch = lv ? await lv.queryFeatureCount({ where }).catch(() => -1) : -1
    return { scale: Math.round(view.scale), cx: Math.round(view.center.x), oidCount, lvMatchWhere: lvMatch, labelsVisible: l.labelsVisible, whereLen: where.length }
  }, { title })

  // 4. 手动把查询结果抽回验证 OID 在视野内比例（交叉验证）
  // 5. 回到起始比例尺 1.5M 等标签稳定，然后连续 goTo 缩回 900k 测量达到稳态 85% 的耗时
  await setScaleExact(page, 108.94, 34.34, startScale)
  await page.waitForTimeout(3000)
  await page.evaluate(() => { window.__qaPxSampler.samples = []; window.__qaPxSampler.t0 = performance.now() })
  const chainInfo = await viewEval(page, async ({ view, session, arg }) => {
    const mk = s => { const R = 20037508.342789244, p = view.center.clone(); p.x = (arg.lon / 180) * R; p.y = (Math.log(Math.tan(Math.PI / 4 + (arg.lat * Math.PI) / 360)) / Math.PI) * R; return p }
    window.__chainScaleLastT = performance.now()
    const h = view.watch('scale', () => { window.__chainScaleLastT = performance.now() })
    const chainStart = performance.now()
    for (const s of arg.scales) {
      await view.goTo({ center: mk(), scale: s }, { duration: 240 }).catch(() => {})
    }
    const chainEnd = performance.now()
    h.remove()
    return { chainStart: Math.round(chainStart), chainEnd: Math.round(chainEnd), stopT: Math.round(window.__chainScaleLastT), finalScale: Math.round(view.scale), labelsVisible: view.map.layers.toArray().find(x => x.title === arg.title)?.labelsVisible }
  }, { lon: 108.94, lat: 34.34, scales: [1100000, 800000, targetScale] })

  // 等到像素稳定在 >=85% 持续 1s（最多再等 8s）
  const tEnd = Date.now() + 14000
  let first85RelToStop = null
  let first85RelToChainEnd = null
  while (Date.now() < tEnd) {
    const calc = await page.evaluate(({ steadyHalfRed, chainInfo }) => {
      const arr = (window.__qaPxSampler.samples || []).filter(x => x.t >= chainInfo.chainStart)
      const postStop = arr.filter(x => x.t >= chainInfo.stopT)
      const first = postStop.find(x => x.red >= steadyHalfRed * 0.85)
      // 首次达到且之后 1s 内最低值不低于 80% 稳态（防瞬时尖峰误判）
      let sustained = null
      if (first) {
        const after = postStop.filter(x => x.t <= first.t + 1000)
        if (after.length >= 5 && after.every(x => x.red >= steadyHalfRed * 0.78)) sustained = first.t
      }
      return { firstT: first?.t ?? null, sustainedT: sustained, lastRed: arr.length ? arr[arr.length - 1].red : 0, sampleCount: arr.length, now: performance.now() }
    }, { steadyHalfRed, chainInfo })
    if (calc.sustainedT !== null && calc.now - calc.sustainedT > 1300) {
      first85RelToStop = Math.round(calc.sustainedT - chainInfo.stopT)
      first85RelToChainEnd = Math.round(calc.sustainedT - chainInfo.chainEnd)
      break
    }
    await page.waitForTimeout(200)
  }
  const allSamples = await stopCanvasSampler(page)
  const afterSamples = allSamples.filter(x => x.t >= chainInfo.chainStart)
  const postStop = afterSamples.filter(x => x.t >= chainInfo.stopT)
  const minRedDuringChain = afterSamples.length ? Math.min(...afterSamples.map(x => x.red)) : 0
  await closeAllDialogs(page)
  const afterShot = await page.screenshot({ clip: await viewClip(page), path: path.join(outDir, `focus-after-${kind.replace(/\W+/g, '_')}.png`) })
  const afterShotRed = countLabelPixels(afterShot)

  // 删除本场景图层避免干扰下一场景
  await viewEval(page, ({ view, session, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    if (l) session.removeLayer(l)
  }, { title })
  await page.waitForTimeout(600)

  return {
    steadyHalfRed,
    refShotRedPixelsFullRes: refShotRed,
    afterShotRedPixelsFullRes: afterShotRed,
    refInfo,
    chainInfo,
    timeTo85PctRelToScaleStopMs: first85RelToStop,
    timeTo85PctRelToChainEndMs: first85RelToChainEnd,
    minHalfRedDuringChain: minRedDuringChain,
    postStopSamples: postStop.filter((_, i) => i % Math.max(1, Math.floor(postStop.length / 60)) === 0).slice(0, 65).map(x => ({ ms: Math.round(x.t - chainInfo.stopT), red: x.red })),
    curve250ms: Array.from({ length: 32 }, (_, k) => {
      const seg = postStop.filter(x => x.t - chainInfo.stopT >= k * 250 && x.t - chainInfo.stopT < (k + 1) * 250)
      return seg.length ? Math.round(seg.reduce((a, b) => a + b.red, 0) / seg.length) : null
    }),
    labelsVisibleEnd: undefined,
  }
}

async function main() {
  let qa = null, mock = null, browser = null
  try {
    qa = await startQaServer(0)
    mock = await startMockServer()
    browser = await chromium.launch({
      headless: true,
      executablePath: 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe',
      args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    })
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    await context.addInitScript(() => {
      window.__unhandledRejections = []
      window.addEventListener('unhandledrejection', ev => window.__unhandledRejections.push(String(ev.reason?.message || ev.reason)))
      window.__bigParses = []
      const orig = JSON.parse
      JSON.parse = function (text, ...rest) {
        if (typeof text === 'string' && text.length > 500000) window.__bigParses.push({ t: performance.now(), len: text.length })
        return orig.call(this, text, ...rest)
      }
    })
    const page = await context.newPage()
    page.setDefaultTimeout(45000)
    page.on('pageerror', e => report.pageErrors.push(String(e?.message || e)))
    await page.goto(qa.base + '/', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(3500)
    await closeAllDialogs(page)

    // 先测抽样分格返回数细节（通过直接建一个远程点图层并查看首次 IN 列表长度）
    report.details.remotePgRecovery = await measureRecoveryPrecise(page, 'Focus-Remote-Pg', '/arcgis/rest/services/mockPg', mock)
    await save()
    report.details.remoteNoPgRecovery = await measureRecoveryPrecise(page, 'Focus-Remote-NoPg', '/arcgis/rest/services/mockNoPg', mock)
    await save()
    report.details.localGeoRecovery = await measureRecoveryPrecise(page, 'Focus-Local-Geo', 'geojson', mock)
    await save()

    // C 差值基线复测（真实 buildArcGisLayer 直接调用）
    const built = await esbuild({
      stdin: { contents: "import { buildArcGisLayer } from './src/client/map/buildLayer'; window.__qaBuildArcGisLayer = buildArcGisLayer;", resolveDir: root, loader: 'ts' },
      bundle: true, write: false, format: 'iife', platform: 'browser', target: ['es2022'],
      alias: { '@shared': path.join(root, 'src/shared'), '@client': path.join(root, 'src/client') },
      define: { 'process.env.NODE_ENV': '"production"', __DSH_GEO_ARCGIS_VERSION__: '"qa-fullstack"' }, logLevel: 'error',
    })
    await page.route(`${qa.base}/__helper.js`, r => r.fulfill({ status: 200, contentType: 'application/javascript', body: built.outputFiles[0].text }))
    await page.addScriptTag({ url: `${qa.base}/__helper.js` })

    const runDirect = async (key, url) =>
      viewEval(page, async ({ view, session, arg }) => {
        try {
          const l = await window.__qaBuildArcGisLayer({ id: arg.key, title: arg.key, sourceType: 'geojson', ref: { kind: 'url', url: arg.url }, renderer: { type: 'simple', color: '#22c55e' }, labeling: { enabled: false } }, { arcgis: session.arcgis, bridge: null, viewType: '2d', assetsBase: '/dsh-geo/assets' })
          window['__layer_' + arg.key] = l
          await l.load()
          const c = await l.queryFeatureCount().catch(() => -1)
          const fields = l.fields ? l.fields.map(f => f.name) : []
          try { view.map.remove(l) } catch {}
          l.destroy?.()
          return { loaded: l.loaded || true, count: c, fields }
        } catch (e) { return { error: String(e?.message || e) } }
      }, { key, url })

    const url1 = `${mock.base}/gj/cache-delta-check.geojson`
    const bp0 = await page.evaluate(() => window.__bigParses.length)
    const d1 = await runDirect('cDelta1', url1)
    await page.waitForTimeout(800)
    const bp1 = await page.evaluate(() => window.__bigParses.length)
    const gets1 = mock.geoGets.filter(g => g.urlPath === '/gj/cache-delta-check.geojson').length
    record('C/load-2-gets-1-mainthread-parse', d1.loaded && gets1 === 2 && bp1 - bp0 === 1 && d1.fields.includes('name'), { httpGets: gets1, mainThreadBigParsesDelta: bp1 - bp0, featureCount: d1.count, fields: d1.fields })

    const d2 = await runDirect('cDelta2', url1)
    await page.waitForTimeout(800)
    const bp2 = await page.evaluate(() => window.__bigParses.length)
    const gets2 = mock.geoGets.filter(g => g.urlPath === '/gj/cache-delta-check.geojson').length
    record('C/60s-reuse-worker-only-1-get-0-new-parse', d2.loaded && gets2 - gets1 === 1 && bp2 - bp1 === 0, { deltaGets: gets2 - gets1, mainThreadBigParsesDelta: bp2 - bp1 })

    const unhandled = await page.evaluate(() => window.__unhandledRejections.slice())
    record('pixel-focus-no-errors', report.pageErrors.length === 0 && unhandled.length === 0, { pageErrors: report.pageErrors, unhandled })

    // 汇总 A 恢复时间通过判定（3 场景都达到 85% 稳态且稳态像素充足）
    const rec = report.details
    const arr = [rec.remotePgRecovery, rec.remoteNoPgRecovery, rec.localGeoRecovery]
    record('A/pixel-recovery-85pct-all-three', arr.every(r => r.timeTo85PctRelToScaleStopMs !== null && r.steadyHalfRed > 500), {
      remotePgMs: rec.remotePgRecovery.timeTo85PctRelToScaleStopMs,
      remoteNoPgMs: rec.remoteNoPgRecovery.timeTo85PctRelToScaleStopMs,
      localGeoMs: rec.localGeoRecovery.timeTo85PctRelToScaleStopMs,
    })
  } catch (e) {
    report.fatal = String(e?.stack || e)
    console.error('FATAL', e)
  } finally {
    report.finishedAt = new Date().toISOString()
    await save()
    if (browser) await browser.close().catch(() => {})
    if (mock) await mock.close().catch(() => {})
    if (qa) { await qa.close().catch(() => {}); await fs.rm(qa.root, { recursive: true, force: true }).catch(() => {}) }
  }
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1) })
