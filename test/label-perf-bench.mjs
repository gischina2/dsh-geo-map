/**
 * 大数据量标注性能压测（真实 MapPanel + lib/host + Chromium WebGL）。
 *
 * 用法：
 *   node test/label-perf-bench.mjs
 * 环境变量：
 *   BENCH_COUNT=100000       每种几何的要素总数（默认 100000）
 *   BENCH_KINDS=point,line,polygon  要测的几何类型
 *   BENCH_LABEL=BENCH        输出 JSON 标签
 *   BENCH_TIMEOUT_MS=120000  单次操作最长等待时间
 *   BENCH_COMPLEX_POLY=1     面图层使用高顶点复杂面（每个面 600+ 顶点）压测几何计算
 *
 * 该脚本为独立手动压测工具，不接入 npm test（避免拉长常规单测时间）。
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { startQaServer } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')

const here = path.dirname(fileURLToPath(import.meta.url))
const COUNT = Number(process.env.BENCH_COUNT || 100000)
const KINDS = (process.env.BENCH_KINDS || 'point,line,polygon').split(',').map(s => s.trim()).filter(Boolean)
const TIMEOUT = Number(process.env.BENCH_TIMEOUT_MS || 120000)
const LABEL = process.env.BENCH_LABEL || 'label-perf'
const COMPLEX_POLY = process.env.BENCH_COMPLEX_POLY === '1'

/** 生成围绕中心点分布的 GeoJSON，让首屏视野内包含全部要素。 */
function makeGeoJson(kind, count) {
  const features = new Array(count)
  const cols = Math.ceil(Math.sqrt(count))
  for (let i = 0; i < count; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    const x = 114.5 + (col / cols) * 3 + (((i * 37) % 100) / 100) * 0.001
    const y = 35.5 + (row / cols) * 3 + (((i * 53) % 100) / 100) * 0.001
    const props = { name: `${kind}-${i}`, pop: (i % 9999) + 1, cat: ['A', 'B', 'C', 'D'][i % 4] }
    if (kind === 'point') {
      features[i] = { type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [x, y] } }
    } else if (kind === 'line') {
      const dx = 0.012
      const coords = []
      for (let k = 0; k < 6; k++) coords.push([Number((x + k * dx).toFixed(5)), Number((y + Math.sin(k + i) * 0.003).toFixed(5))])
      features[i] = { type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } }
    } else {
      const s = COMPLEX_POLY ? 0.03 : 0.018
      let ring
      if (COMPLEX_POLY) {
        // 锯齿星形多环外环（模拟真实高顶点边界），测试 ringBBoxes / pointInRings 最坏开销。
        ring = []
        const verts = 600
        for (let k = 0; k <= verts; k++) {
          const angle = (k / verts) * Math.PI * 2
          const radius = s * (0.5 + 0.45 * ((k % 3) / 2))
          ring.push([Number((x + s / 2 + Math.cos(angle) * radius).toFixed(6)), Number((y + s / 2 + Math.sin(angle) * radius).toFixed(6))])
        }
      } else {
        ring = [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]
      }
      features[i] = { type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [ring] } }
    }
  }
  return { type: 'FeatureCollection', features }
}

async function viewEval(page, fn, arg) {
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

async function startMonitor(page, key) {
  await page.evaluate(k => {
    window.__benchMonitors = window.__benchMonitors || {}
    const mon = { longTasks: [], maxFrameGap: 0, frames: 0, stopped: false, lastTs: performance.now() }
    window.__benchMonitors[k] = mon
    try {
      const obs = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) mon.longTasks.push({ start: entry.startTime, duration: entry.duration })
      })
      obs.observe({ entryTypes: ['longtask'] })
      mon.obs = obs
    } catch {}
    const loop = ts => {
      if (mon.stopped) return
      const gap = ts - mon.lastTs
      mon.lastTs = ts
      mon.frames += 1
      if (gap > mon.maxFrameGap) mon.maxFrameGap = gap
      requestAnimationFrame(loop)
    }
    mon.raf = requestAnimationFrame(loop)
  }, key)
}

async function stopMonitor(page, key) {
  return page.evaluate(k => {
    const mon = window.__benchMonitors?.[k]
    if (!mon) return null
    mon.stopped = true
    cancelAnimationFrame(mon.raf)
    try { mon.obs?.disconnect() } catch {}
    const durations = mon.longTasks.map(t => t.duration)
    return {
      longTaskCount: durations.length,
      longTaskTotalMs: Math.round(durations.reduce((a, b) => a + b, 0)),
      maxLongTaskMs: Math.round(durations.length ? Math.max(...durations) : 0),
      maxFrameGapMs: Math.round(mon.maxFrameGap),
      frames: mon.frames,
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
    await page.waitForTimeout(300)
  }
  const errClose = page.locator('.dsh-geo-error-close:visible')
  while ((await errClose.count()) > 0) {
    await errClose.first().click({ timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(150)
  }
}

async function layerState(page, title) {
  return viewEval(
    page,
    async ({ view, arg }) => {
      const layers = view.map.layers.toArray()
      const l = layers.find(x => x.title === arg)
      const comps = layers.filter(x => x.title === '__dsh_polygon_labels__')
      let companionFeatures = 0
      for (const c of comps) {
        try {
          const r = await c.queryFeatures({ where: '1=1', outFields: [], returnGeometry: false, num: 5000 })
          companionFeatures += r?.features?.length || 0
        } catch {}
      }
      const where = l?.labelingInfo?.[0]?.where ?? null
      const inMatch = where ? /\bIN\s*\(([^)]*)\)/i.exec(where) : null
      const oidCount = inMatch && inMatch[1] ? inMatch[1].split(',').filter(Boolean).length : 0
      return {
        sourceLabelsVisible: l?.labelsVisible ?? null,
        sourceClassCount: l?.labelingInfo?.length ?? 0,
        whereLen: where ? where.length : 0,
        oidCount,
        wherePrefix: where ? where.slice(0, 40) : null,
        hasSampleClause: where ? /IN\s*\(/.test(where) : false,
        sourceMuted: where === '1=2',
        companionCount: comps.length,
        companionLabelsVisible: comps.map(c => Boolean(c.labelsVisible)),
        companionFeatures,
        viewScale: Math.round(view.scale || 0),
      }
    },
    title,
  )
}

async function main() {
  let server = null
  let browser = null
  const report = { label: LABEL, count: COUNT, complexPoly: COMPLEX_POLY, results: [] }
  try {
    server = await startQaServer(0)
    for (const kind of KINDS) {
      const fc = makeGeoJson(kind, COUNT)
      await fs.writeFile(path.join(server.workspaceDir, `bench-${kind}-${COUNT}.geojson`), JSON.stringify(fc))
    }

    browser = await chromium.launch({
      headless: true,
      executablePath: 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe',
      args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    })
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(TIMEOUT)
    page.on('pageerror', err => console.error('[pageerror]', String(err?.message ?? err).slice(0, 300)))

    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(4000)
    await closeAllDialogs(page)

    for (const kind of KINDS) {
      await closeAllDialogs(page)
      const result = { kind, steps: {} }
      report.results.push(result)
      const title = `Bench-${kind}-${COUNT}`
      const t0 = Date.now()
      await page.locator('.dsh-geo-tool-add-json').click()
      const dlg = page.locator('.dsh-geo-dialog').last()
      await dlg.locator('textarea').waitFor({ state: 'visible' })
      const desc = {
        id: `bench-${kind}-${COUNT}`,
        title,
        sourceType: 'geojson',
        ref: { kind: 'url', url: `${server.base}/fixtures/bench-${kind}-${COUNT}.geojson` },
      }
      await dlg.locator('textarea').fill(JSON.stringify(desc))
      await dlg.locator('button.dsh-geo-btn-primary').last().click()
      await page.waitForTimeout(800)
      await closeAllDialogs(page)

      const layerLoadMs = await (async () => {
        const start = Date.now()
        while (Date.now() - start < TIMEOUT) {
          const info = await viewEval(page, ({ view, arg }) => {
            const l = view.map.layers.toArray().find(x => x.title === arg)
            return l ? { loaded: l.loaded, geom: l.geometryType } : null
          }, title)
          if (info?.loaded) return Date.now() - start
          await page.waitForTimeout(400)
        }
        return -1
      })()
      result.steps.layerLoadMs = layerLoadMs
      assert.ok(layerLoadMs >= 0, `图层加载超时: ${title}`)

      // 无瓦片 LOD 的底图 zoom 恒为 -1，必须显式用 scale 控制视野比例尺。
      await viewEval(page, ({ view }) => {
        view.goTo({ center: [116.0, 37.0], scale: 600000 }, { duration: 0 }).catch(() => {})
      })
      await page.waitForTimeout(3000)

      await closeAllDialogs(page)
      const panel = page.locator('.dsh-geo-side-layers')
      if ((await panel.count()) && (await panel.getAttribute('hidden')) !== null) {
        await page.locator('.dsh-geo-tool-layers').click()
        await page.waitForTimeout(400)
      }
      const row = page.locator('.dsh-geo-layer-item').filter({
        has: page.locator('.dsh-geo-layer-title').filter({ hasText: new RegExp(`^${title}$`) }),
      }).first()
      await row.scrollIntoViewIfNeeded()
      await row.getByRole('button', { name: '图层样式' }).click()
      await page.locator('.dsh-geo-style-panel').waitFor({ state: 'visible' })
      const secHead = page.locator('.dsh-geo-label-section .dsh-geo-style-section-head')
      if ((await secHead.getAttribute('aria-expanded')) !== 'true') await secHead.click()
      await page.waitForTimeout(400)

      // 1. 开启标注
      const sw = page.locator('.dsh-geo-label-editor button[role="switch"][aria-label="启用标注"]')
      await sw.scrollIntoViewIfNeeded()
      await startMonitor(page, `${kind}-enable`)
      const e0 = Date.now()
      await sw.click({ timeout: TIMEOUT })
      const clickWallMs = Date.now() - e0
      await page.waitForTimeout(8000)
      result.steps.enable = { clickWallMs, ...(await stopMonitor(page, `${kind}-enable`)), ...(await layerState(page, title)) }

      // 2. 添加标注类
      await startMonitor(page, `${kind}-addClass`)
      const a0 = Date.now()
      await page.locator('button.dsh-geo-label-add', { hasText: '添加标注类' }).click()
      await page.waitForTimeout(5000)
      result.steps.addClass = { actionWallMs: Date.now() - a0, ...(await stopMonitor(page, `${kind}-addClass`)), ...(await layerState(page, title)) }

      // 3. 改字段 + 改字号/颜色样式
      const select = page.locator('.dsh-geo-label-select[aria-label="标注字段"]').first()
      if (await select.count()) await select.selectOption('pop')
      await page.locator('button.dsh-geo-label-picker', { hasText: '编辑标注样式' }).first().click()
      await page.locator('input[title="字号（points）"]').first().waitFor({ state: 'visible' })

      await startMonitor(page, `${kind}-style`)
      const s0 = Date.now()
      await page.locator('input[title="字号（points）"]').first().fill('16')
      await page.locator('input[title="字号（points）"]').first().fill('20')
      await page.locator('button.dsh-geo-label-preset[title="使用 #22C55E"]').first().click()
      const fillMs = Date.now() - s0
      await page.waitForTimeout(5000)
      result.steps.styleEdit = { actionMs: fillMs, ...(await stopMonitor(page, `${kind}-style`)), ...(await layerState(page, title)) }

      // 返回标注列表，继续平移缩放
      await page.locator('button[aria-label="返回标注要素"]').first().click().catch(() => {})

      // 4. 连续平移缩放
      await startMonitor(page, `${kind}-pan`)
      const p0 = Date.now()
      const panRes = await viewEval(page, async ({ view }) => {
        const tStart = performance.now()
        const scales = [600000, 450000, 700000, 500000, 620000, 480000]
        for (let i = 0; i < 6; i++) {
          const dx = i % 2 === 0 ? 0.8 : -0.8
          await view.goTo({ center: [116.0 + (i % 2 === 0 ? 0.2 : -0.2) * (i + 1) * 0.5, 37.0 + (i - 2) * 0.06], scale: scales[i] }, { duration: 250 }).catch(() => {})
        }
        return Math.round(performance.now() - tStart)
      })
      await page.waitForTimeout(3000)
      result.steps.panZoom = { goToWallMs: Date.now() - p0, goToInnerMs: panRes, ...(await stopMonitor(page, `${kind}-pan`)), ...(await layerState(page, title)) }

      console.log(`[bench] ${JSON.stringify(result)}`)
    }
  } catch (err) {
    console.error('[bench failed]', String(err?.message ?? err).slice(0, 800))
    for (const r of report.results) console.log(`[partial] ${JSON.stringify(r)}`)
    throw err
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (server) {
      await server.close().catch(() => {})
      await fs.rm(server.root, { recursive: true, force: true }).catch(() => {})
    }
  }
  const outFile = process.env.BENCH_OUT
  if (outFile) await fs.writeFile(outFile, JSON.stringify(report, null, 2))
  console.log(`BENCH_RESULT ${LABEL} count=${COUNT} kinds=${report.results.length} done`)
  void here
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
