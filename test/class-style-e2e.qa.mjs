/**
 * QA 回归 E2E：分类（唯一值）面图层「单个类别修改样式」只影响该类别。
 * 复现路径：值列表 → 山西省「修改样式」→ 填充样式 / 更换符号（CIM）/ CIM 轮廓宽度 / 还原共用，
 * 断言渲染器共用 symbol 与其他类别完全不变，地图仅目标类别变化。
 * 运行：node test/class-style-e2e.qa.mjs
 */
import path from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { startQaServer } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')

const results = []
const pageErrors = []
const consoleErrors = []
let page = null
let server = null

async function runCheck(name, fn) {
  const t0 = Date.now()
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail, ms: Date.now() - t0 })
    console.log(`[PASS] ${name} :: ${JSON.stringify(detail ?? {}).slice(0, 500)}`)
  } catch (err) {
    results.push({ name, ok: false, error: String(err?.stack ?? err), ms: Date.now() - t0 })
    console.log(`[FAIL] ${name} :: ${String(err?.stack ?? err).slice(0, 900)}`)
    try { await page.screenshot({ path: `test/.tmp-class-e2e-fail-${results.length}.png` }) } catch {}
  }
}

const rowByTitle = title =>
  page.locator('.dsh-geo-layer-item').filter({
    has: page.locator('.dsh-geo-layer-title').filter({ hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }),
  }).first()

async function closeAllDialogs() {
  for (let i = 0; i < 8; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if ((await mask.count()) === 0) break
    const closeBtn = mask.last().locator('.dsh-geo-dialog-close:visible, .dsh-geo-basemap-dialog-close:visible').first()
    if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {})
    else await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(250)
  }
}

async function ensureLayersPanel(open = true) {
  const panel = page.locator('.dsh-geo-side-layers')
  if ((await panel.count()) === 0) return
  const hidden = (await panel.getAttribute('hidden')) !== null
  if (hidden === open) {
    await page.locator('.dsh-geo-tool-layers').click()
    await page.waitForTimeout(350)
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
  return page.evaluate(({ fnStr, a }) => {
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
  }, { fnStr: fn.toString(), a: arg })
}

async function mapRendererBrief(title) {
  return viewEval(({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    if (!l || !l.renderer) return null
    const r = l.renderer
    const kind = s => (!s ? null : s.type === 'cim' ? 'cim' : s.type ?? s.constructor?.name ?? null)
    return {
      type: r.type,
      uniq: (r.uniqueValueInfos || []).map(i => ({
        value: i.value,
        kind: kind(i.symbol),
        style: typeof i.symbol?.style === 'string' ? i.symbol.style : null,
        outlineWidth: typeof i.symbol?.outline?.width === 'number' ? i.symbol.outline.width : null,
      })),
    }
  }, title)
}

async function waitDescriptor(id, pred, timeoutMs = 15000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < timeoutMs) {
    const list = await getDescriptors()
    last = list.find(d => d.id === id) ?? null
    try {
      if (last && pred(last.renderer, last)) return last
    } catch {}
    await page.waitForTimeout(250)
  }
  throw new Error(`等待 descriptor 超时: ${JSON.stringify(last?.renderer)?.slice(0, 1200)}`)
}

async function waitMap(title, pred, timeoutMs = 20000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < timeoutMs) {
    last = await mapRendererBrief(title)
    try {
      if (last && pred(last)) return last
    } catch {}
    await page.waitForTimeout(300)
  }
  throw new Error(`等待地图渲染器超时: ${JSON.stringify(last)}`)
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
      const title = fresh[0].title
      const t1 = Date.now()
      while (Date.now() - t1 < 60000) {
        const info = await viewEval(({ view, arg }) => {
          const l = view.map.layers.toArray().find(x => x.title === arg)
          return l ? { loaded: !!l.loaded } : null
        }, title)
        if (info?.loaded) return fresh[0]
        await page.waitForTimeout(400)
      }
      throw new Error('图层加载超时')
    }
    const errs = await page.locator('.dsh-geo-dialog-error:visible').allTextContents()
    if (errs.length) throw new Error(`JSON 添加报错: ${errs.join(';')}`)
    await page.waitForTimeout(400)
  }
  throw new Error('添加图层超时')
}

async function setInputNative(locator, value) {
  await locator.scrollIntoViewIfNeeded()
  await locator.evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, String(v))
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

async function uvRowByLabel(label) {
  const rows = page.locator('.dsh-geo-uv-item')
  const n = await rows.count()
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i)
    const input = row.locator('.dsh-geo-ls-uv-row input.dsh-geo-ls-uv-label').first()
    if ((await input.count()) && (await input.inputValue()) === label) return row
  }
  throw new Error(`未找到值列表行: ${label}`)
}

const targetValue = r => (r?.values ?? []).find(v => v.value === '山西省')
const othersHaveNoOverride = r => (r?.values ?? []).filter(v => v.value !== '山西省').every(v => v.symbol === undefined)

try {
  server = await startQaServer(Number(process.env.QA_PORT || 0))
  console.log(`[qa-class-style-e2e] server=${server.base}`)
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  })
  try {
    const context = await browser.newContext({ viewport: { width: 1680, height: 1050 } })
    page = await context.newPage()
    page.on('pageerror', err => pageErrors.push(String(err?.stack ?? err).slice(0, 800)))
    page.on('console', msg => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      if (/tianditu|Failed to load resource|net::ERR_|Tile|tile|favicon/i.test(text)) return
      consoleErrors.push(text.slice(0, 400))
    })
    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(4000)
    await closeAllDialogs()

    const polyFc = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: '太原', cat: '山西省' }, geometry: { type: 'Polygon', coordinates: [[[116.24, 39.8], [116.34, 39.8], [116.34, 39.88], [116.24, 39.88], [116.24, 39.8]]] } },
        { type: 'Feature', properties: { name: '石家庄', cat: '河北省' }, geometry: { type: 'Polygon', coordinates: [[[116.38, 39.8], [116.48, 39.8], [116.48, 39.88], [116.38, 39.88], [116.38, 39.8]]] } },
        { type: 'Feature', properties: { name: '济南', cat: '山东省' }, geometry: { type: 'Polygon', coordinates: [[[116.52, 39.8], [116.62, 39.8], [116.62, 39.88], [116.52, 39.88], [116.52, 39.8]]] } },
      ],
    }
    const mkDataUri = fc => 'data:application/geo+json;base64,' + Buffer.from(JSON.stringify(fc)).toString('base64')
    const desc = await addViaJson({
      id: 'qa-class-style-pl',
      title: 'QA-类别面',
      sourceType: 'geojson',
      ref: { kind: 'dataUri', dataUri: mkDataUri(polyFc) },
    })
    const id = desc.id
    await viewEval(({ view }) => view.goTo({ center: [116.43, 39.84], zoom: 11 }, { duration: 0 }))
    await page.waitForTimeout(1500)

    await runCheck('准备：选择类别字段 cat 生成唯一值分类面样式', async () => {
      await openStyleFor('QA-类别面')
      const sel = page.locator('.dsh-geo-style-panel select.dsh-geo-ls-field-select')
      await sel.selectOption('cat')
      const d = await waitDescriptor(id, r => r?.type === 'unique-value' && (r.values?.length ?? 0) === 3)
      await waitMap('QA-类别面', r => r?.type === 'unique-value' && r.uniq.length === 3)
      assert.equal(targetValue(d.renderer).symbol, undefined)
      assert.ok(othersHaveNoOverride(d.renderer))
      assert.equal(d.renderer.symbol?.cimRef, undefined)
      assert.ok(await page.locator('.dsh-geo-uv-item').count() >= 3)
      return { values: d.renderer.values.map(v => v.value), shared: d.renderer.symbol ?? null }
    })

    const sharedBefore = (await getDescriptors()).find(d => d.id === id).renderer.symbol ?? null

    await runCheck('修改「山西省」填充样式为斜线：仅山西省变为 forward-diagonal，其余仍为实心', async () => {
      const row = await uvRowByLabel('山西省')
      await row.locator('.dsh-geo-inline-swatch-btn').first().click()
      const editor = page.locator('.dsh-geo-inline-style-editor')
      await editor.waitFor({ state: 'visible', timeout: 8000 })
      assert.ok((await editor.locator('.dsh-geo-ise-title').textContent())?.includes('山西省'))
      await editor.locator('select[aria-label="填充样式"]').selectOption('diagonal')
      const d = await waitDescriptor(id, r => targetValue(r)?.symbol?.fill === 'diagonal')
      assert.equal(JSON.stringify(d.renderer.symbol ?? null), JSON.stringify(sharedBefore), '共用 symbol 不应被修改')
      assert.ok(othersHaveNoOverride(d.renderer), '其他类别不应出现专属 symbol')
      const map = await waitMap('QA-类别面', r => r.uniq.find(i => i.value === '山西省')?.style === 'forward-diagonal')
      const byVal = Object.fromEntries(map.uniq.map(i => [i.value, i]))
      assert.equal(byVal['山西省'].style, 'forward-diagonal')
      assert.equal(byVal['河北省'].style, 'solid')
      assert.equal(byVal['山东省'].style, 'solid')
      return { shanxi: byVal['山西省'], hebei: byVal['河北省'], shandong: byVal['山东省'] }
    })

    await runCheck('「山西省」更换符号为斜线 CIM：仅山西省使用 CIM，其他类别仍为内置实心面', async () => {
      const editor = page.locator('.dsh-geo-inline-style-editor')
      await editor.getByRole('button', { name: '更换符号' }).click()
      const g = page.locator('.dsh-geo-symbol-gallery')
      await g.waitFor({ state: 'visible', timeout: 10000 })
      assert.ok((await g.innerText()).includes('仅修改「山西省」的样式，其他分类不受影响'), '画廊应提示仅作用于当前类别')
      await page.waitForTimeout(500)
      await g.locator('select.dsh-geo-sg-select').selectOption('polygon-hatch')
      await page.waitForTimeout(600)
      const tile = g.locator('.dsh-geo-sg-tile[title="斜线"]').first()
      await tile.scrollIntoViewIfNeeded()
      await tile.click()
      await page.locator('.dsh-geo-symbol-gallery').waitFor({ state: 'detached', timeout: 10000 })
      const d = await waitDescriptor(id, r => targetValue(r)?.symbol?.cimRef?.id === 'diagonal')
      assert.equal(JSON.stringify(d.renderer.symbol ?? null), JSON.stringify(sharedBefore), '共用 symbol 不应被替换为 CIM')
      assert.ok(othersHaveNoOverride(d.renderer), '其他类别不应出现专属 symbol')
      const map = await waitMap('QA-类别面', r => r.uniq.find(i => i.value === '山西省')?.kind === 'cim')
      const byVal = Object.fromEntries(map.uniq.map(i => [i.value, i]))
      assert.equal(byVal['山西省'].kind, 'cim')
      assert.equal(byVal['河北省'].kind, 'simple-fill')
      assert.equal(byVal['山东省'].kind, 'simple-fill')
      return { target: targetValue(d.renderer).symbol, mapKind: byVal['山西省'].kind, others: [byVal['河北省'].kind, byVal['山东省'].kind] }
    })

    await runCheck('「山西省」CIM 矢量标记大小改为 30：仅写入该类别 cimColors，共用 symbol 与其他类别不变', async () => {
      const editor = page.locator('.dsh-geo-inline-style-editor')
      const sizeRange = editor.locator('input[type="range"][title="矢量标记大小"]').first()
      await sizeRange.waitFor({ state: 'visible', timeout: 8000 })
      await setInputNative(sizeRange, 30)
      const d = await waitDescriptor(id, r => targetValue(r)?.symbol?.cimColors?.markerSize === 30)
      assert.equal(targetValue(d.renderer).symbol.cimRef.id, 'diagonal')
      assert.equal(JSON.stringify(d.renderer.symbol ?? null), JSON.stringify(sharedBefore), '共用 symbol 不应被写入 cimColors')
      assert.ok(othersHaveNoOverride(d.renderer))
      const map = await waitMap('QA-类别面', r => r.uniq.find(i => i.value === '山西省')?.kind === 'cim')
      const byVal = Object.fromEntries(map.uniq.map(i => [i.value, i]))
      assert.equal(byVal['河北省'].kind, 'simple-fill')
      assert.equal(byVal['山东省'].kind, 'simple-fill')
      return { classCimColors: targetValue(d.renderer).symbol.cimColors, others: [byVal['河北省'].kind, byVal['山东省'].kind] }
    })

    await runCheck('点击「还原共用」：山西省恢复共用实心样式，其他类别未受任何影响', async () => {
      const editor = page.locator('.dsh-geo-inline-style-editor')
      await editor.getByRole('button', { name: '还原共用' }).click()
      const d = await waitDescriptor(id, r => targetValue(r)?.symbol === undefined)
      assert.equal(JSON.stringify(d.renderer.symbol ?? null), JSON.stringify(sharedBefore), '共用 symbol 应保持初始状态')
      assert.ok(othersHaveNoOverride(d.renderer))
      const map = await waitMap('QA-类别面', r => r.uniq.every(i => i.kind === 'simple-fill'))
      assert.deepEqual(map.uniq.map(i => i.style), ['solid', 'solid', 'solid'])
      return { mapStyles: map.uniq.map(i => `${i.value}:${i.style}`) }
    })

    await runCheck('页面无未处理异常', async () => {
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
      return { pageErrors: 0, consoleErrors: 0 }
    })
  } finally {
    await browser.close().catch(() => {})
  }
} finally {
  if (server?.close) await server.close().catch(() => {})
}

const failed = results.filter(r => !r.ok)
console.log(`\nCLASS STYLE E2E SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) process.exitCode = 1
