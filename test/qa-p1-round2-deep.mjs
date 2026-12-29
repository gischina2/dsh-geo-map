/**
 * QA P1 Round 2 边界深挖回归（独立文件，保持原 3 个 QA 套件 21/6/4 断言计数不变）。
 * 不修改 src/ 业务源码；临时构建目录在 test/ 下并自动清理。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const stamp = `${Date.now()}-${process.pid}`
const tmpDir = path.join(root, 'test', `.tmp-qa-p1-r2-${stamp}`)
fs.mkdirSync(tmpDir, { recursive: true })
const hostCfgDir = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-qa-p1-r2-host-`))
process.env.DSH_GEO_CONFIG = path.join(hostCfgDir, 'config.json')

const { apply } = await import('../lib/host/index.js')
let handler = null
const tools = {}
apply({
  connection: { requestRejection: () => undefined },
  webServer: { register: ({ handler: h }) => { handler = h; return () => {} } },
  tools: { register: def => { tools[def.name] = def } },
  effect: fn => fn(),
  get: () => undefined,
  logger: { info: () => {}, warn: () => {}, error: () => {} },
})
const server = http.createServer((req, res) => handler(req, res))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const execCtx = { agent: { session: { id: 'qa-r2-deep-session' } } }

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS: ${name}`)
  } catch (err) {
    results.push({ name, ok: false, error: err })
    console.error(`FAIL: ${name}\n  ${err?.message ?? err}`)
  }
}

async function pollCommand(layerId, maxTries = 40) {
  for (let i = 0; i < maxTries; i++) {
    const list = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
    const found = (list.items ?? []).find(it => it.action === 'command' && it.command?.layerId === layerId)
    if (found) return found
    await new Promise(r => setTimeout(r, 20))
  }
  return null
}

async function bundleDir(subDir, lines, opts = {}) {
  const dir = path.join(tmpDir, subDir)
  fs.mkdirSync(dir, { recursive: true })
  const entry = path.join(dir, 'entry.ts')
  const out = path.join(dir, 'bundle.mjs')
  fs.writeFileSync(entry, lines.join('\n') + '\n')
  await build({
    entryPoints: [entry], outfile: out, bundle: true, format: 'esm', platform: 'node', target: ['node22'],
    alias: { '@shared': path.join(root, 'src/shared'), ...(opts.alias || {}) },
    external: opts.external || [],
    logLevel: 'silent',
  })
  return { mod: await import(pathToFileURL(out).href), dir }
}

const shimReactPath = path.join(tmpDir, 'react-shim.mjs')
const shimDomPath = path.join(tmpDir, 'react-dom-shim.mjs')
fs.writeFileSync(shimReactPath, [
  'let states = [], cursor = 0',
  'export function __beginRender() { cursor = 0 }',
  'export function createElement(type, props, ...children) {',
  '  return { type, props: props || {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false) }',
  '}',
  'export function useMemo(fn) { return fn() }',
  'export function useState(init) {',
  '  const i = cursor++',
  '  if (!(i in states)) states[i] = typeof init === "function" ? init() : init',
  '  const set = v => { states[i] = typeof v === "function" ? v(states[i]) : v }',
  '  return [states[i], set]',
  '}',
  'export default { createElement, useMemo, useState }',
].join('\n'))
fs.writeFileSync(shimDomPath, 'export const createPortal = node => node\nexport default { createPortal }\n')

function walk(node, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (Array.isArray(node)) {
    for (const x of node) walk(x, acc)
    return acc
  }
  acc.push(node)
  if (Array.isArray(node.children)) walk(node.children, acc)
  return acc
}

function extractHandlerFromStyleHistogram(mp, propName) {
  const sf = ts.createSourceFile('MapPanel.tsx', mp, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let found = null
  const visit = node => {
    if (found) return
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createElement'
      && ts.isIdentifier(node.arguments[0]) && node.arguments[0].text === 'StyleHistogram') {
      const obj = node.arguments[1]
      if (obj && ts.isObjectLiteralExpression(obj)) {
        for (const prop of obj.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === propName) found = prop.initializer.getText(sf)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  assert.ok(found, `StyleHistogram ${propName} 存在`)
  return found
}

try {
  const { mod: core } = await bundleDir('core', [
    `export * from '${posix(path.join(root, 'src/client/map/lineSmartStyle.ts'))}'`,
    `export * as sa from '${posix(path.join(root, 'src/client/map/smartApply.ts'))}'`,
    `export * as fs2 from '${posix(path.join(root, 'src/client/map/featureSmartStyle.ts'))}'`,
    `export * as cr from '${posix(path.join(root, 'src/client/map/colorRamps.ts'))}'`,
    `export * as lm from '${posix(path.join(root, 'src/client/map/legendModel.ts'))}'`,
  ])

  await check('Bug 1 复测深挖：5 个新定性色板图库选色在 existing 存在与不存在时均生效', () => {
    const prev = core.buildLineSmartRenderer({ template: 'unique', field: 'k' }, ['a', 'b', 'c', 'd', 'a'])
    const samples = ['a', 'b', 'c', 'd', 'a', 'b']
    for (const id of ['cb-safe', 'pastel-map', 'vivid', 'dark-neon', 'muted-cool']) {
      const pal = core.cr.getColorRamp(id)
      for (const existing of [undefined, prev]) {
        const spec = core.sa.computeSmartSpecFromSample({
          geometry: 'line', field: 'k', rawValues: samples, existing,
          params: { template: 'unique', field: 'k', paletteId: id, paletteColors: pal.colors, valueColors: undefined },
        })
        assert.equal(spec.type, 'unique-value')
        for (let i = 0; i < spec.values.length; i++) {
          assert.equal(spec.values[i].color, pal.colors[i % pal.colors.length], `${id} 第 ${i} 类颜色应来自新色板（existing=${Boolean(existing)}）`)
        }
      }
    }
  })

  await check('Bug 1 复测深挖：完整 P1 参数在线/点/面（唯一值+分级）内核与直接 builder 全部 deepEqual', () => {
    const rawCat = ['甲', '乙', '丙', '丁', '甲', '乙']
    const rawNum = [0, 5, 12, 18, 27, 35, 50, 64, 88, 100]
    const uvParams = {
      template: 'unique', field: 'k', paletteId: 'pastel-map', paletteColors: core.cr.getColorRamp('pastel-map').colors,
      valueOrder: ['丙', '甲', '丁', '乙'], valueLabels: { 甲: '自定义甲' }, valueColors: { 乙: '#222222' },
      hiddenValues: { [core.lm.uniqueValueKey('丁')]: true },
      showDefault: false, defaultColor: '#445566', defaultLabel: '其它兜底', defaultOpacity: 0.25, includeDefaultInLegend: false, uniqueLimit: 10,
    }
    const cbParams = {
      template: 'color', field: 'v', method: 'std-dev', stdDevMultiplier: 0.5, classes: 7, roundClasses: 5,
      rampId: 'rdbu', theme: 'above-below', themeAnchor: 40, themeBandWidth: 12, reverseRamp: true, normalizationField: 'area',
      showDefault: true, defaultColor: '#abcdef', defaultLabel: '超界', includeDefaultInLegend: true, opacity: 0.8,
    }
    for (const g of ['line', 'point', 'polygon']) {
      const bUV = g === 'line'
        ? core.buildLineSmartRenderer({ ...uvParams, field: 'k' }, rawCat, undefined, undefined)
        : core.fs2.buildFeatureSmartRenderer(g, { ...uvParams, field: 'k' }, rawCat, undefined, undefined)
      const kUV = core.sa.computeSmartSpecFromSample({ geometry: g, field: 'k', rawValues: rawCat, params: { ...uvParams, field: 'k' } })
      assert.deepEqual(kUV, bUV, `${g} 唯一值完整参数 deepEqual`)

      const bCB = g === 'line'
        ? core.buildLineSmartRenderer({ ...cbParams, field: 'v' }, rawNum, undefined, undefined)
        : core.fs2.buildFeatureSmartRenderer(g, { ...cbParams, field: 'v' }, rawNum, undefined, undefined)
      const kCB = core.sa.computeSmartSpecFromSample({ geometry: g, field: 'v', rawValues: rawNum, params: { ...cbParams, field: 'v' } })
      assert.deepEqual(kCB, bCB, `${g} 分级完整参数 deepEqual`)
    }
  })

  await check('Bug 2 复测深挖：computeSmartSpecForLayer 对 color/size 及比值域非法 manualBreaks 抛错，合法端点放行', async () => {
    const mkLayer = (fieldValues, normValues) => ({
      geometryType: 'polyline',
      fields: [{ name: 'pop', type: 'double' }, ...(normValues ? [{ name: 'area', type: 'double' }] : [])],
      load: async () => {},
      queryFeatures: async () => ({ features: fieldValues.map((v, i) => ({ attributes: { pop: v, ...(normValues ? { area: normValues[i] } : {}) } })) }),
    })
    const plainLayer = mkLayer([0, 20, 40, 60, 80, 100])
    for (const tpl of ['color', 'size']) {
      for (const bad of [[-5, 20], [10, 500], [30, 20], [20, 20], [], [NaN]]) {
        await assert.rejects(
          () => core.sa.computeSmartSpecForLayer(plainLayer, { field: 'pop', template: tpl, method: 'manual', manualBreaks: bad }),
          /手动断点非法/,
          `${tpl} 非法 manualBreaks ${JSON.stringify(bad)} 必须 throw`,
        )
      }
    }
    const v1 = await core.sa.computeSmartSpecForLayer(plainLayer, { field: 'pop', template: 'color', method: 'manual', manualBreaks: [20, 40] })
    assert.deepEqual(v1.renderer.classBreakInfos.map(b => [b.min, b.max]), [[0, 20], [20, 40], [40, 100]])
    const v2 = await core.sa.computeSmartSpecForLayer(plainLayer, { field: 'pop', template: 'color', method: 'manual', manualBreaks: [0, 20, 50, 100] })
    assert.deepEqual(v2.renderer.classBreakInfos.map(b => [b.min, b.max]), [[0, 20], [20, 50], [50, 100]])

    // 归一化比值域样本范围 [2, 5, 8]，断点必须落在比值域内而非原始值域
    const normLayer = mkLayer([10, 20, 40], [5, 4, 5]) // ratios [2, 5, 8]
    await assert.rejects(
      () => core.sa.computeSmartSpecForLayer(normLayer, { field: 'pop', template: 'color', method: 'manual', manualBreaks: [10, 30], normalizationField: 'area' }),
      /手动断点非法/,
    )
    const normOk = await core.sa.computeSmartSpecForLayer(normLayer, { field: 'pop', template: 'color', method: 'manual', manualBreaks: [4], normalizationField: 'area' })
    assert.deepEqual(normOk.renderer.classBreakInfos.map(b => [b.min, b.max]), [[2, 4], [4, 8]])
    assert.equal(normOk.renderer.normalizationField, 'area')

    // 纯 builder 安全回退兼容保留
    const fallback = core.buildLineSmartRenderer({ template: 'color', field: 'pop', method: 'manual', manualBreaks: [10, 500], classes: 5 }, [0, 20, 40, 60, 80, 100])
    assert.equal(fallback.classBreakInfos.length, 5)
  })

  await check('直方图真实 MapPanel 回调：0..100→30..90→10..90→0..100 恢复与非枚举属性干净', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const rawSample = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    const baseSpec = core.buildLineSmartRenderer({ template: 'color', field: 'v', classes: 5, method: 'equal-interval' }, rawSample)
    const item = { id: 'L1', renderer: baseSpec }
    let currentSpec = baseSpec
    const applyLineRendererSpec = (id, r) => { currentSpec = r; item.renderer = r }
    const ctx = { item, applyLineRendererSpec, applyClassBreaksRange: core.applyClassBreaksRange }
    const makeHandler = name => new Function(...Object.keys(ctx), `return ${ts.transpileModule(`(${extractHandlerFromStyleHistogram(mp, name)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}`)(...Object.values(ctx))
    const onChangeRange = makeHandler('onChangeRange')

    onChangeRange(30, 90)
    assert.equal(currentSpec.classBreakInfos[0].min, 30)
    assert.equal(currentSpec.classBreakInfos.at(-1).max, 90)
    const desc = Object.getOwnPropertyDescriptor(currentSpec, '__histogramBaseSpec')
    assert.ok(desc && desc.enumerable === false, '__histogramBaseSpec 为非枚举自有属性')
    assert.ok(!JSON.stringify(currentSpec).includes('__histogramBaseSpec'), 'JSON.stringify 不含内部缓存属性')

    onChangeRange(10, 90)
    assert.equal(currentSpec.classBreakInfos[0].min, 10)
    onChangeRange(0, 100)
    assert.equal(currentSpec.classBreakInfos.length, 5)
    assert.equal(currentSpec.classBreakInfos[0].min, 0)
    assert.equal(currentSpec.classBreakInfos.at(-1).max, 100)
  })

  await check('直方图真实回调：裁剪后改 rampId/reverseRamp/theme 重建 renderer，再调范围使用新断点与新颜色不残留旧 base', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const rawSample = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    const p0 = { template: 'color', field: 'v', classes: 5, method: 'equal-interval', rampId: 'blue', theme: 'high-to-low' }
    const baseSpec = core.buildLineSmartRenderer(p0, rawSample)
    const item = { id: 'L1', renderer: baseSpec }
    const applyLineRendererSpec = (id, r) => { currentSpec = r; item.renderer = r }
    let currentSpec = baseSpec
    const ctx = { item, applyLineRendererSpec, applyClassBreaksRange: core.applyClassBreaksRange }
    const onChangeRange = new Function(...Object.keys(ctx), `return ${ts.transpileModule(`(${extractHandlerFromStyleHistogram(mp, 'onChangeRange')})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}`)(...Object.values(ctx))

    onChangeRange(30, 90)
    const oldCroppedColors = currentSpec.classBreakInfos.map(i => i.color)
    // 模拟 runLineSmart 改色带/主题/翻转：builder 生成全新 renderer 对象（不 mutate 旧对象）
    const pNew = { ...p0, rampId: 'teal', reverseRamp: true, theme: 'high-to-low' }
    const rebuilt = core.buildLineSmartRenderer(pNew, rawSample)
    item.renderer = rebuilt
    currentSpec = rebuilt
    assert.equal(Object.getOwnPropertyDescriptor(rebuilt, '__histogramBaseSpec'), undefined, 'builder 新对象不携带旧 __histogramBaseSpec')
    assert.notDeepEqual(rebuilt.classBreakInfos.map(i => i.color), oldCroppedColors, '新色带颜色确实变化')

    onChangeRange(10, 60)
    assert.equal(currentSpec.classBreakInfos[0].min, 10)
    assert.equal(currentSpec.classBreakInfos.at(-1).max, 60)
    // 与全新未裁剪 spec 按同一区间裁剪的颜色应一致（都是 teal 翻转色带新颜色）
    const expectedCrop = core.applyClassBreaksRange(rebuilt, 10, 60)
    assert.deepEqual(currentSpec.classBreakInfos.map(i => i.color), expectedCrop.classBreakInfos.map(i => i.color), '使用新色带颜色')
  })

  await check('直方图真实 onResetRange：空样本触发 runLineSmart/runFeatureSmart 重抽样且不直接覆盖 renderer', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const jsReset = ts.transpileModule(`(${extractHandlerFromStyleHistogram(mp, 'onResetRange')})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const orig = { type: 'class-breaks', field: 'v', classBreakInfos: [{ min: 0, max: 100, color: '#123456', label: '0-100' }] }
    for (const isLine of [true, false]) {
      const calls = { line: 0, feature: 0, apply: 0 }
      const item = { id: 'L9', renderer: orig }
      const ctx = {
        item, rawSampleValues: [], params: { field: 'v', template: 'color' }, isLine, geometry: isLine ? undefined : 'point',
        applyLineRendererSpec: () => { calls.apply++ },
        computeSmartSpecFromSample: core.sa.computeSmartSpecFromSample,
        runLineSmart: (it, p) => { calls.line++; assert.equal(p.template, 'color'); assert.equal(it.id, 'L9') },
        runFeatureSmart: (it, geo, p) => { calls.feature++; assert.equal(geo, 'point'); assert.equal(p.template, 'color') },
      }
      const fn = new Function(...Object.keys(ctx), `return ${jsReset}`)(...Object.values(ctx))
      fn()
      assert.equal(calls.apply, 0, '空样本时绝不直接 applyLineRendererSpec 覆盖')
      assert.equal(calls.line, isLine ? 1 : 0)
      assert.equal(calls.feature, isLine ? 0 : 1)
    }
    // 连 runLineSmart 也不可用时安全保留原 renderer 且不抛错
    const calls = []
    const ctxEmpty = {
      item: { id: 'L9', renderer: orig }, rawSampleValues: [], params: { field: 'v', template: 'color' }, isLine: true, geometry: undefined,
      applyLineRendererSpec: r => calls.push(r), computeSmartSpecFromSample: core.sa.computeSmartSpecFromSample,
    }
    const fnEmpty = new Function(...Object.keys(ctxEmpty), `return ${jsReset}`)(...Object.values(ctxEmpty))
    fnEmpty()
    assert.equal(calls.length, 0)
  })

  await check('Bug 4 复测深挖：legendModel/renderers/MapPanel 均无 String(value) 回退，双向隐藏互不干扰', async () => {
    const lmSrc = fs.readFileSync(path.join(root, 'src/client/map/legendModel.ts'), 'utf8')
    assert.ok(!lmSrc.includes('hiddenValues[String('), 'isUniqueValueHidden 无 String 回退')
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const uvStart = mp.indexOf('const uniqueListAndFallback = (')
    const uvBlock = mp.slice(uvStart, uvStart + 5000)
    assert.ok(!uvBlock.includes('delete nextHidden[String('), 'checkbox handler 无 String 删除回退')

    const { mod: rMod } = await bundleDir('renderers-r2', [
      `export { applyRenderer } from '${posix(path.join(root, 'src/client/map/renderers.ts'))}'`,
    ])
    class S { constructor(p) { Object.assign(this, p) } }
    const mockArcgis = {
      SimpleRenderer: class extends S {}, UniqueValueRenderer: class extends S {},
      ClassBreaksRenderer: class extends S {}, SimpleMarkerSymbol: S, SimpleLineSymbol: S, SimpleFillSymbol: S,
    }
    const baseSpec = {
      type: 'unique-value', field: 'k',
      values: [{ value: 1, color: '#111111', label: 'num1' }, { value: '1', color: '#222222', label: 'str1' }],
      symbol: { marker: 'circle' },
    }
    // 只隐藏字符串 '1'
    const hideStr = { [core.lm.uniqueValueKey('1')]: true }
    const l1 = { geometryType: 'point' }
    await rMod.applyRenderer(mockArcgis, l1, { ...baseSpec, hiddenValues: hideStr })
    assert.deepEqual(l1.renderer.uniqueValueInfos.map(i => i.value), [1], '隐藏字符串 "1" 只剔除字符串')
    // 只隐藏数值 1
    const hideNum = { [core.lm.uniqueValueKey(1)]: true }
    const l2 = { geometryType: 'point' }
    await rMod.applyRenderer(mockArcgis, l2, { ...baseSpec, hiddenValues: hideNum })
    assert.deepEqual(l2.renderer.uniqueValueInfos.map(i => i.value), ['1'], '隐藏数值 1 只剔除数值')
  })

  await check('Bug 5 + Bug 2 host HTTP 全链：theme 8 合法全入队、非法拒绝；越界 manualBreaks 工具 ok:false 且原 renderer 不变', async () => {
    for (const t of ['high-to-low', 'low-to-high', 'diverging', 'above-below', 'above', 'below', 'center', 'extreme']) {
      const id = `qa-r2-theme-${t}-${Date.now()}`
      const p = tools.geo_smart_style.execute({ id, field: 'pop', theme: t }, execCtx).then(v => JSON.parse(v))
      const found = await pollCommand(id)
      assert.ok(found, `合法 theme ${t} 应入队`)
      assert.equal(found.command.theme, t)
      await fetch(`${base}/dsh-geo/api/command-result`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seq: found.seq, ok: true, data: { renderer: { type: 'simple' } } }),
      })
      const res = await p
      assert.equal(res.ok, true)
      assert.equal(res.state, 'applied')
    }

    // 越界与合法 manualBreaks 走真实队列 + 模拟 MapPanel 成功才写 descriptor 的分支
    for (const [mb, expectOk] of [[[-5, 20], false], [[10, 500], false], [[0, 20, 50, 100], true]]) {
      const id = `qa-r2-manual-${JSON.stringify(mb).replace(/\W/g, '')}-${Date.now()}`
      const originalRenderer = { type: 'class-breaks', field: 'pop', classBreakInfos: [{ min: 0, max: 100, color: '#123456', label: '原有' }] }
      let rendererState = originalRenderer
      const p = tools.geo_smart_style.execute({ id, field: 'pop', method: 'manual', manualBreaks: mb }, execCtx).then(v => JSON.parse(v))
      const found = await pollCommand(id)
      assert.ok(found, '通过 host 基础校验后入队')
      let clientBody
      try {
        const r = await core.sa.computeSmartSpecForLayer({
          geometryType: 'polyline', fields: [{ name: 'pop', type: 'double' }], load: async () => {},
          queryFeatures: async () => ({ features: [0, 20, 40, 60, 80, 100].map(v => ({ attributes: { pop: v } })) }),
        }, { ...found.command })
        rendererState = r.renderer
        clientBody = { seq: found.seq, ok: true, data: { renderer: r.renderer } }
      } catch (err) {
        clientBody = { seq: found.seq, ok: false, error: { code: 'COMMAND_FAILED', message: String(err?.message ?? err) } }
      }
      await fetch(`${base}/dsh-geo/api/command-result`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(clientBody),
      })
      const res = await p
      assert.equal(res.ok, expectOk, `manualBreaks=${JSON.stringify(mb)} 工具 ok 期望 ${expectOk}，实际 ${JSON.stringify(res)}，clientBody=${JSON.stringify(clientBody).slice(0, 500)}`)
      if (!expectOk) {
        assert.deepEqual(rendererState, originalRenderer, '失败后原 renderer 完全未变')
      } else {
        assert.deepEqual(rendererState.classBreakInfos.map(b => [b.min, b.max]), [[0, 20], [20, 50], [50, 100]])
      }
    }
  })

  await check('UI 清理核查：StyleHistogram/LegendCard 真实 React SSR 无 DOM 属性告警且 SVG 属性正确输出', async () => {
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { mod: uiReal } = await bundleDir('ui-ssr-real', [
      `export { StyleHistogram } from '${posix(path.join(root, 'src/client/panel/StyleHistogram.tsx'))}'`,
      `export { LegendCard } from '${posix(path.join(root, 'src/client/panel/LegendCard.tsx'))}'`,
    ], { external: ['react', 'react-dom'] })

    const errors = []
    const origError = console.error
    console.error = (...args) => { errors.push(args.map(String).join(' ')) }
    let h1, h2
    try {
      h1 = renderToStaticMarkup(createElement(uiReal.StyleHistogram, {
        values: [1, 2, 3, 4, 5, 10], min: 2, max: 8, anchor: 5, showAnchor: true, rampId: 'blue',
        onChangeRange: () => {}, onResetRange: () => {}, onFlipRamp: () => {}, onChangeAnchor: () => {},
      }))
      h2 = renderToStaticMarkup(createElement(uiReal.LegendCard, {
        layers: [{ id: 'a', title: 'L', legendVisible: true, renderer: { type: 'unique-value', field: 'x', symbol: { width: 3 }, values: [{ value: 'v', color: '#123456', label: 'v' }] } }],
      }))
    } finally {
      console.error = origError
    }
    assert.deepEqual(errors, [], `SSR 不得有 React 属性告警: ${errors.join(' | ')}`)
    assert.ok(h1.includes('stroke-width="1.8"') && h1.includes('stroke-dasharray="2 2"') && h1.includes('text-anchor="middle"'), 'SSR SVG 输出正确的标准 kebab 属性')
    assert.ok(h2.includes('stroke-width=') && h2.includes('stroke-linecap="round"'), 'LegendCard 线符号 SVG 属性正常')
  })

  await check('UI 清理核查：ColorRampGallery 过滤规则与选项集合（color 无 qualitative 卡死风险）', () => {
    const qual = core.cr.listColorRamps({ category: 'qualitative' })
    assert.ok(qual.length >= 9)

    // 直接通过 shim 组件实例化并切换 select category
    return bundleDir('ui-gallery-shim', [
      `export { ColorRampGallery } from '${posix(path.join(root, 'src/client/panel/ColorRampGallery.tsx'))}'`,
      `export { __beginRender } from '${posix(shimReactPath)}'`,
    ], { alias: { react: shimReactPath, 'react-dom': shimDomPath } }).then(({ mod: gal }) => {
      const prevDoc = globalThis.document
      globalThis.document = {}
      try {
        for (const mode of ['color', 'palette']) {
          gal.__beginRender()
          const t0 = gal.ColorRampGallery({ mode, selectedId: 'blue', onSelect: () => {}, onClose: () => {} })
          const select0 = walk(t0).find(n => n.type === 'select')
          const optionNodes = select0.children.filter(c => c && c.type === 'option')
          const optionValues = optionNodes.map(o => o.props.value)
          if (mode === 'color') {
            assert.ok(!optionValues.includes('qualitative'), 'color 模式下拉不渲染 qualitative')
          } else {
            assert.deepEqual(optionValues, ['discrete', 'continuous'], '唯一值颜色下拉仅「离散/连续配色方案」两项')
            assert.deepEqual(optionNodes.map(o => o.children[0]), ['离散配色方案', '连续配色方案'])
          }
          let schemeChanges = 0
          const galleryProps = {
            mode,
            selectedId: undefined,
            onSelect: () => {},
            onClose: () => {},
            onSchemeChange: () => { schemeChanges++ },
          }
          for (const cat of optionValues) {
            gal.__beginRender()
            const t = gal.ColorRampGallery(galleryProps)
            const select = walk(t).find(n => n.type === 'select')
            select.props.onChange({ target: { value: cat } })
            gal.__beginRender()
            const tree = gal.ColorRampGallery(galleryProps)
            const cards = walk(tree).filter(n => n.props && n.props['data-ramp-id'])
            assert.ok(cards.length > 0, `${mode} 类别 ${cat} 网格非空`)
            const rampTypes = cards.map(c => core.cr.getColorRamp(c.props['data-ramp-id']).type)
            if (mode === 'color') assert.ok(rampTypes.every(t => t !== 'qualitative'), 'color 模式不混入定性')
            if (mode === 'palette' && cat === 'discrete') assert.ok(rampTypes.every(t => t === 'qualitative'), '离散配色方案只返回固定色板')
            if (mode === 'palette' && cat === 'continuous') assert.ok(rampTypes.every(t => t !== 'qualitative'), '连续配色方案只返回连续色带')
          }
          if (mode === 'palette') assert.equal(schemeChanges, 2, '两种配色方案切换均通知父级')
        }
        // MapPanel 挂载方式核对：色带改为内联平铺挂载，不再使用弹框与 setRampGallery
        const mp = fs.readFileSync(path.join(root, "src/client/panel/MapPanel.tsx"), "utf8")
        assert.ok(mp.includes("createElement(ColorRampGallery") && !mp.includes("setRampGallery("), "色带内联挂载且无弹框开关状态")
      } finally {
        if (prevDoc === undefined) delete globalThis.document
        else globalThis.document = prevDoc
      }
    })
  })

  await check('UI 清理核查：legendModel class-breaks 兜底行 shape 与空 items 安全', () => {
    const lineItems = core.lm.legendItemsForRenderer({ type: 'class-breaks', field: 'v', symbol: { width: 2 }, classBreakInfos: [{ min: 0, max: 1, color: '#111', width: 2 }] })
    assert.equal(lineItems.at(-1).shape, 'line')
    const circleItems = core.lm.legendItemsForRenderer({ type: 'class-breaks', field: 'v', symbol: {}, classBreakInfos: [{ min: 0, max: 1, color: '#111', size: 12 }] })
    assert.equal(circleItems.at(-1).shape, 'circle')
    const emptyItems = core.lm.legendItemsForRenderer({ type: 'class-breaks', field: 'v', symbol: {}, classBreakInfos: [] })
    assert.equal(emptyItems.length, 1)
    assert.equal(emptyItems[0].shape, 'rect')
  })
} finally {
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.rmSync(hostCfgDir, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA P1 ROUND2 DEEP SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) {
  process.exitCode = 1
} else {
  console.log('QA P1 ROUND2 DEEP TEST PASSED')
}
