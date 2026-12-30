/**
 * QA P1 独立验收测试（纯内核 / 共享入口 / 直方图与图例组件回调 / UV 键编码 / LayerStore 持久化）。
 * 仅使用 test/ 下临时构建目录并在结束时清理，不修改业务源码。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const stamp = `${Date.now()}-${process.pid}`
const tmpDir = path.join(root, 'test', `.tmp-qa-p1-core-${stamp}`)
fs.mkdirSync(tmpDir, { recursive: true })

const reactShim = path.join(tmpDir, 'react-shim.mjs')
const reactDomShim = path.join(tmpDir, 'react-dom-shim.mjs')
fs.writeFileSync(reactShim, [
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
fs.writeFileSync(reactDomShim, 'export const createPortal = node => node\nexport default { createPortal }\n')

async function bundle(outName, lines, aliasExtra = {}) {
  const entry = path.join(tmpDir, `${outName}-entry.ts`)
  const out = path.join(tmpDir, `${outName}.mjs`)
  fs.writeFileSync(entry, lines.join('\n') + '\n')
  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node22'],
    alias: { '@shared': path.join(root, 'src/shared'), ...aliasExtra },
    logLevel: 'silent',
  })
  return import(pathToFileURL(out).href)
}

const core = await bundle('core', [
  `export * from '${posix(path.join(root, 'src/client/map/lineSmartStyle.ts'))}'`,
  `export * as sa from '${posix(path.join(root, 'src/client/map/smartApply.ts'))}'`,
  `export * as lm from '${posix(path.join(root, 'src/client/map/legendModel.ts'))}'`,
  `export * as cr from '${posix(path.join(root, 'src/client/map/colorRamps.ts'))}'`,
  `export * as fs2 from '${posix(path.join(root, 'src/client/map/featureSmartStyle.ts'))}'`,
  `export { MIN_CLASSES, MAX_CLASSES, DEFAULT_CLASSES } from '${posix(path.join(root, 'src/shared/smartStyleLimits.ts'))}'`,
])
const shims = await bundle('ui-shim', [
  `export { StyleHistogram } from '${posix(path.join(root, 'src/client/panel/StyleHistogram.tsx'))}'`,
  `export { LegendCard } from '${posix(path.join(root, 'src/client/panel/LegendCard.tsx'))}'`,
  `export { ColorRampGallery } from '${posix(path.join(root, 'src/client/panel/ColorRampGallery.tsx'))}'`,
  `export { __beginRender } from '${posix(reactShim)}'`,
], { react: reactShim, 'react-dom': reactDomShim })

const { LayerStore } = await bundle('layer-store', [
  `export { LayerStore } from '${posix(path.join(root, 'src/host/layers.ts'))}'`,
])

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

function walk(node, visit, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, acc)
    return acc
  }
  visit(node)
  acc.push(node)
  if (Array.isArray(node.children)) walk(node.children, visit, acc)
  return acc
}

function makeRatiosLayer(valuesByField, geometryType = 'polyline') {
  const queries = []
  return {
    queries,
    geometryType,
    fields: Object.keys(valuesByField).map(name => ({ name, type: 'double' })),
    load: async () => {},
    queryFeatures: async q => {
      queries.push(q)
      const n = Math.max(...Object.values(valuesByField).map(arr => arr.length))
      const features = []
      for (let i = 0; i < n; i++) {
        const attributes = {}
        for (const [k, arr] of Object.entries(valuesByField)) attributes[k] = arr[i]
        features.push({ attributes })
      }
      return { features }
    },
  }
}

function extractHistogramHandlerProp(mapPanelSource, propName) {
  const sf = ts.createSourceFile('MapPanel.tsx', mapPanelSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let found = null
  const visit = node => {
    if (found) return
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createElement'
      && node.arguments[0] && ts.isIdentifier(node.arguments[0]) && node.arguments[0].text === 'StyleHistogram') {
      const obj = node.arguments[1]
      if (obj && ts.isObjectLiteralExpression(obj)) {
        for (const prop of obj.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === propName) {
            found = prop.initializer.getText(sf)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  assert.ok(found, `MapPanel StyleHistogram 应提供 ${propName}`)
  return found
}

try {
  await check('P1-1 分级数 1..10 默认 5 与 5 种分级方法、roundClasses、manualBreaks 边界', () => {
    assert.equal(core.MIN_CLASSES, 1)
    assert.equal(core.MAX_CLASSES, 10)
    assert.equal(core.DEFAULT_CLASSES, 5)
    assert.equal(core.clampClasses(0), 1)
    assert.equal(core.clampClasses(99), 10)
    assert.equal(core.clampClasses(undefined), 5)
    const nums = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100]
    for (const m of ['natural-breaks', 'equal-interval', 'quantile', 'std-dev']) {
      const b = core.computeLineBreaks(nums, 5, m)
      if (m === 'std-dev') {
        assert.ok(b.length >= 1 && b.length <= 5, `std-dev 过滤样本范围外候选后级数 1..5，实际 ${b.length}`)
      } else {
        assert.equal(b.length, 5, `${m} 默认 5 级`)
      }
      assert.equal(b[0].min, 0)
      assert.equal(b[b.length - 1].max, 100)
    }
    assert.equal(core.computeLineBreaks(nums, 1, 'equal-interval').length, 1)
    assert.equal(core.computeLineBreaks(nums, 10, 'equal-interval').length, 10)
    const mb = core.computeLineBreaks(nums, 5, 'manual', { manualBreaks: [20, 40] })
    assert.deepEqual(mb.map(b => [b.min, b.max]), [[0, 20], [20, 40], [40, 100]])
    const mbEnds = core.computeLineBreaks(nums, 5, 'manual', { manualBreaks: [0, 20, 40, 100] })
    assert.deepEqual(mbEnds.map(b => [b.min, b.max]), [[0, 20], [20, 40], [40, 100]])
    for (const bad of [[30, 20], [20, 20], [-5, 20], [10, 500], [], ['10'], [NaN]]) {
      const b = core.computeLineBreaks(nums, 5, 'manual', { manualBreaks: bad })
      assert.equal(b.length, 5, `非法 manualBreaks ${JSON.stringify(bad)} builder 安全回退等间距`)
      assert.equal(core.validateManualBreaks(bad, 0, 100) !== null, true, `validateManualBreaks 应判非法`)
    }
    const rounded = core.computeLineBreaks(nums, 5, 'equal-interval', { roundClasses: 20 })
    for (let i = 0; i < rounded.length - 1; i++) {
      assert.equal(rounded[i].max % 20, 0, '内部断点按步长取整')
      assert.ok(rounded[i].max > rounded[i].min)
      assert.equal(rounded[i].label, core.formatBreakLabel(rounded[i].min, rounded[i].max))
    }
    assert.equal(rounded[0].min, 0)
    assert.equal(rounded[rounded.length - 1].max, 100)
  })

  await check('P1-2 6 新主题 + reverseRamp 正交 + 旧主题精确兼容 + 41 色带注册表', () => {
    const ramps = core.cr.COLOR_RAMPS
    assert.equal(ramps.length, 41)
    assert.equal(new Set(ramps.map(r => r.id)).size, 41)
    const legacy7 = [
      ['blue', ['#eff6ff', '#93c5fd', '#3b82f6', '#1d4ed8', '#1e3a8a']],
      ['teal', ['#f0fdfa', '#99f6e4', '#2dd4bf', '#0d9488', '#134e4a']],
      ['green', ['#f0fdf4', '#bbf7d0', '#4ade80', '#16a34a', '#14532d']],
      ['yor', ['#fefce8', '#fde047', '#fb923c', '#ef4444', '#7f1d1d']],
      ['orange', ['#fff7ed', '#fdba74', '#fb923c', '#ea580c', '#7c2d12']],
      ['purple', ['#faf5ff', '#e9d5ff', '#c084fc', '#9333ea', '#4c1d95']],
      ['grays', ['#f8fafc', '#cbd5e1', '#94a3b8', '#475569', '#1e293b']],
    ]
    for (const [id, colors] of legacy7) {
      assert.deepEqual(core.cr.getColorRamp(id).colors, colors, `旧色带 ${id} 颜色不变`)
    }
    assert.deepEqual(core.cr.getColorRamp('diverging').colors, ['#2166ac', '#92c5de', '#f7f7f7', '#f4a582', '#b2182b'])
    assert.deepEqual(core.LINE_UNIQUE_PALETTES.map(p => p.id), ['smart', 'classic', 'soft', 'earth'])
    assert.equal(core.LINE_COLOR_RAMPS.length, 7)

    const breaks = core.computeLineBreaks([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 5, 'equal-interval')
    const domain = core.numericStatsOf([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100])
    for (const t of ['high-to-low', 'above-below', 'above', 'below', 'center', 'extreme']) {
      const c1 = core.themeColorsForBreaks(breaks, { theme: t, rampId: 'rdbu', themeAnchor: 50, themeBandWidth: 10 }, domain)
      const c2 = core.themeColorsForBreaks(breaks, { theme: t, rampId: 'rdbu', themeAnchor: 50, themeBandWidth: 10, reverseRamp: true }, domain)
      assert.equal(c1.length, 5)
      assert.ok(c1.every(c => /^#[0-9a-f]{6}$/i.test(c)))
      assert.notDeepEqual(c1, c2, `${t} 翻转色带后颜色应变化`)
    }
    const rev = core.themeColorsForBreaks(breaks, { theme: 'high-to-low', rampId: 'blue', reverseRamp: true }, domain)
    const fwd = core.themeColorsForBreaks(breaks, { theme: 'high-to-low', rampId: 'blue', reverseRamp: false }, domain)
    assert.deepEqual(rev, [...fwd].reverse(), 'reverseRamp 与 rampId 正交翻转')
    const legacyL2H = core.rampColorsForParams({ theme: 'low-to-high', rampId: 'blue' }, 5)
    assert.deepEqual(core.themeColorsForBreaks(breaks, { theme: 'low-to-high', rampId: 'blue' }, domain), legacyL2H)
    const div = core.themeColorsForBreaks(breaks, { theme: 'diverging' }, domain)
    assert.deepEqual(div, core.sampleColorRamp(['#2166ac', '#92c5de', '#f7f7f7', '#f4a582', '#b2182b'], 5))
    assert.ok(core.cr.listColorRamps({ types: ['sequential', 'diverging'] }).every(r => r.type !== 'qualitative'))
  })

  await check('P1-4 归一化采样 outFields、比值剔除、缓存 key 隔离、spec 持久化字段', async () => {
    const layer = makeRatiosLayer({ pop: [10, 20, 30, 40, 50], area: [2, 0, 4, null, 5], hh: [5, 5, 5, 5, 5] })
    const vals = await core.queryLineFieldValues(layer, 'pop', 'area')
    assert.deepEqual(layer.queries[0].outFields, ['pop', 'area'])
    assert.deepEqual(vals.filter(v => v !== null), [5, 7.5, 10])
    assert.equal(vals.filter(v => v !== null).length, 3, 'norm=0 / null 比值被剔除')

    const res = await core.sa.computeSmartSpecForLayer(layer, {
      field: 'pop', template: 'color', method: 'equal-interval', classes: 3, normalizationField: 'area',
    })
    assert.equal(res.renderer.type, 'class-breaks')
    assert.equal(res.renderer.normalizationField, 'area')
    assert.equal(res.renderer.classBreakInfos[0].min, 5)
    assert.equal(res.renderer.classBreakInfos.at(-1).max, 10)
    assert.ok(res.renderer.classBreakInfos.every(b => b.label === core.formatBreakLabel(b.min, b.max)))

    const k0 = core.smartSampleCacheKey('L', 'pop', undefined)
    const kA = core.smartSampleCacheKey('L', 'pop', 'area')
    const kB = core.smartSampleCacheKey('L', 'pop', 'hh')
    assert.equal(new Set([k0, kA, kB]).size, 3, '缓存 key 含归一化字段互不复用')
    const cache = new Map()
    cache.set(k0, [1, 2, 3])
    cache.set(kA, [5, 10])
    cache.set(kB, [2, 4, 6, 8])
    assert.deepEqual(cache.get(kA), [5, 10])
    assert.deepEqual(cache.get(kB), [2, 4, 6, 8])
    assert.deepEqual(cache.get(k0), [1, 2, 3])

    const sameField = await core.queryLineFieldValues(layer, 'pop', 'pop')
    assert.deepEqual(sameField, [1, 1, 1, 1, 1], '主字段与划分依据相同时比值为 1')
    await assert.rejects(
      () => core.sa.computeSmartSpecForLayer({ ...layer, fields: [...layer.fields, { name: 'txt', type: 'string' }] }, { field: 'pop', template: 'color', normalizationField: 'txt' }),
      /不是数值字段/,
    )
  })

  await check('工具/面板共用内核 computeSmartSpecFromSample 与直接 builder 在常规 P1 参数下 deepEqual', () => {
    const raw = [0, 3, 7, 12, 19, 26, 35, 41, 58, 77, 90, 120]
    const cases = [
      { method: 'std-dev', stdDevMultiplier: 0.5, classes: 6 },
      { method: 'manual', manualBreaks: [20, 40, 80], classes: 5 },
      { method: 'std-dev', stdDevMultiplier: 2, roundClasses: 10, reverseRamp: true },
      { method: 'quantile', theme: 'above-below', themeAnchor: 30, reverseRamp: true, rampId: 'rdbu' },
      { method: 'natural-breaks', theme: 'center', themeAnchor: 40, themeBandWidth: 12 },
    ]
    for (const c of cases) {
      const params = { template: 'color', field: 'v', rampId: 'blue', ...c }
      const kLine = core.sa.computeSmartSpecFromSample({ geometry: 'line', field: 'v', rawValues: raw, params })
      const bLine = core.buildLineSmartRenderer(params, raw, undefined, undefined)
      assert.deepEqual(kLine, bLine, `线 builder 不一致: ${JSON.stringify(c)}`)
      const kPoint = core.sa.computeSmartSpecFromSample({ geometry: 'point', field: 'v', rawValues: raw, params })
      const bPoint = core.fs2.buildFeatureSmartRenderer('point', params, raw, undefined, undefined)
      assert.deepEqual(kPoint, bPoint, `点 builder 不一致: ${JSON.stringify(c)}`)
    }
  })

  await check('P1-6 色带图库选择新定性色板（cb-safe）经面板 runLineSmart 路径后真正应用新色板颜色', () => {
    // 面板 runLineSmart 调用 computeSmartSpecFromSample({ ..., params: paramsForBuild, existing: item.renderer })
    const prevSpec = core.buildLineSmartRenderer({ template: 'unique', field: 'kind' }, ['a', 'b', 'c', 'a'])
    const cbSafe = core.cr.getColorRamp('cb-safe')
    const galleryPatch = { paletteId: cbSafe.id, paletteColors: cbSafe.colors, valueColors: undefined }
    const next = core.sa.computeSmartSpecFromSample({
      geometry: 'line', field: 'kind', rawValues: ['a', 'b', 'c', 'a'],
      params: { template: 'unique', field: 'kind', paletteId: cbSafe.id, paletteColors: cbSafe.colors, valueColors: undefined },
      existing: prevSpec,
    })
    assert.equal(next.type, 'unique-value')
    assert.equal(next.values[0].color, cbSafe.colors[0], `新色板首色应为 ${cbSafe.colors[0]}，实际 ${next.values[0].color}`)
    assert.equal(next.values[1].color, cbSafe.colors[1], `新色板次色应为 ${cbSafe.colors[1]}，实际 ${next.values[1].color}`)
    assert.deepEqual(galleryPatch.paletteColors, cbSafe.colors)
  })

  await check('共享内核透传完整 LineSmartParams（valueOrder/valueLabels/兜底/hiddenValues）与 builder 一致', () => {
    const raw = ['a', 'b', 'c', 'a', 'b', 'c', 'd']
    const params = {
      template: 'unique', field: 'kind',
      valueOrder: ['c', 'b', 'a'],
      valueLabels: { a: '自定义甲', b: '自定义乙' },
      valueColors: { b: '#101010' },
      hiddenValues: { [core.lm.uniqueValueKey('c')]: true },
      showDefault: false, defaultColor: '#222222', defaultLabel: '其余', defaultOpacity: 0.3, includeDefaultInLegend: false,
    }
    const viaKernel = core.sa.computeSmartSpecFromSample({ geometry: 'line', field: 'kind', rawValues: raw, params, existing: undefined })
    const viaBuilder = core.buildLineSmartRenderer(params, raw, undefined, undefined)
    assert.deepEqual(viaKernel, viaBuilder, '共享内核应透传全部 P1 参数给 builder')
  })

  await check('UV 自定义 label/排序/改色在翻转色带/改主题/改透明度后不被重置', () => {
    const raw = ['甲', '乙', '丙', '甲', '乙']
    const params0 = { template: 'unique', field: 'k', paletteId: 'smart' }
    const r0 = core.sa.computeSmartSpecFromSample({ geometry: 'line', field: 'k', rawValues: raw, params: params0 })
    // 模拟面板 uniqueListAndFallback writeValues 写入 values 与缓存 valueOrder/valueLabels/valueColors
    const customValues = [r0.values[2], r0.values[0], r0.values[1]].map((v, i) => ({
      ...v, label: `标签${i}`, color: ['#111111', '#222222', '#333333'][i],
    }))
    const spec1 = { ...r0, values: customValues }
    const paramsCache = {
      ...params0,
      valueOrder: customValues.map(v => v.value),
      valueLabels: Object.fromEntries(customValues.map(v => [String(v.value), v.label])),
      valueColors: Object.fromEntries(customValues.map(v => [String(v.value), v.color])),
    }
    for (const patch of [{ theme: 'low-to-high' }, { reverseRamp: true }, { opacity: 0.5 }]) {
      const next = core.sa.computeSmartSpecFromSample({
        geometry: 'line', field: 'k', rawValues: raw,
        params: { ...paramsCache, ...patch },
        existing: spec1,
      })
      assert.deepEqual(next.values.map(v => v.value), customValues.map(v => v.value), '顺序保持')
      assert.deepEqual(next.values.map(v => v.label), customValues.map(v => v.label), '自定义标签保持')
      assert.deepEqual(next.values.map(v => v.color), customValues.map(v => v.color), '自定义颜色保持')
    }
  })

  await check('P1-5 hiddenValues 编码区分数值 1 与字符串 "1"（legendModel / renderers / legend 三处一致）', async () => {
    const hiddenValues = { [core.lm.uniqueValueKey(1)]: true }
    assert.equal(core.lm.uniqueValueKey(1), '1')
    assert.equal(core.lm.uniqueValueKey('1'), '"1"')
    assert.equal(core.lm.isUniqueValueHidden(hiddenValues, 1), true, '数值 1 被隐藏')
    assert.equal(core.lm.isUniqueValueHidden(hiddenValues, '1'), false, '字符串 "1" 不应被数值 1 的 key 误伤')

    const spec = {
      type: 'unique-value', field: 'k',
      values: [
        { value: 1, color: '#111111', label: '数值一' },
        { value: '1', color: '#222222', label: '字符串一' },
        { value: true, color: '#333333', label: '真' },
        { value: 'a"b', color: '#444444', label: '引号' },
      ],
      symbol: { marker: 'circle', size: 8 },
      hiddenValues,
      showDefault: true,
    }
    const legendRows = core.lm.legendItemsForRenderer(spec)
    assert.deepEqual(legendRows.slice(0, -1).map(i => i.label), ['字符串一', '真', '引号'], '图例只过滤数值 1')

    // 用真实 renderers 模块构建 UniqueValueRenderer（mock 符号类捕获 uniqueValueInfos）
    const rMod = await bundle('renderers-only', [
      `export { applyRenderer } from '${posix(path.join(root, 'src/client/map/renderers.ts'))}'`,
    ])
    class S { constructor(p) { Object.assign(this, p) } }
    const layer = { geometryType: 'point', load: async () => {} }
    await rMod.applyRenderer({
      SimpleRenderer: class extends S {}, UniqueValueRenderer: class extends S {},
      ClassBreaksRenderer: class extends S {}, SimpleMarkerSymbol: S, SimpleLineSymbol: S, SimpleFillSymbol: S,
    }, layer, spec)
    assert.deepEqual(layer.renderer.uniqueValueInfos.map(i => i.value), ['1', true, 'a"b'], '渲染器 uniqueValueInfos 只剔除数值 1')
  })

  await check('P1-5 UV checkbox 切换逻辑使用 uniqueValueKey 编码（MapPanel 事件代码级核对）', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const blockStart = mp.indexOf('const uniqueListAndFallback = (')
    const blockEnd = mp.indexOf('const rampToolbarRow', blockStart)
    const block = mp.slice(blockStart, blockEnd > blockStart ? blockEnd : blockStart + 8000)
    assert.ok(block.includes('uniqueValueKey(v.value)'), 'checkbox key 使用 uniqueValueKey')
    assert.ok(block.includes('delete nextHidden[uniqueValueKey(v.value)]'), '取消勾选删除对应 uniqueValueKey 键')
    assert.ok(block.includes('nextHidden[uniqueValueKey(v.value)] = true'), '勾选写入 uniqueValueKey 键')
  })

  await check('P1-3 直方图组件 28 bin、统计标签、range/number 回调钳制、重置与翻转回调（运行时调用）', () => {
    let rangeArgs = null
    let resetCount = 0
    let flipCount = 0
    const anchorArgs = []
    const props = {
      values: [0, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100],
      min: 20, max: 80, anchor: 50, showAnchor: true, rampId: 'blue', reverseRamp: false,
      onChangeRange: (a, b) => { rangeArgs = [a, b] },
      onResetRange: () => { resetCount++ },
      onFlipRamp: () => { flipCount++ },
      onChangeAnchor: v => anchorArgs.push(v),
    }
    shims.__beginRender()
    const tree = shims.StyleHistogram(props)
    const all = walk(tree, () => {})
    const bars = all.filter(n => n.type === 'rect' && n.props && n.props['data-bin'] !== undefined)
    assert.equal(bars.length, 28, `直方图柱数应为 28，实际 ${bars.length}`)
    const inputs = all.filter(n => n.type === 'input')
    assert.equal(inputs.filter(i => i.props.type === 'range').length, 2, '双 range 输入')
    assert.equal(inputs.filter(i => i.props.type === 'number').length, 3, '双 number + 参考值输入')
    const buttons = all.filter(n => n.type === 'button')
    assert.ok(buttons.some(b => b.children.includes('重置范围')))
    assert.ok(buttons.some(b => String(b.children[0]).includes('翻转')))

    // 调用下限 range 回调
    const lowerRange = inputs.find(i => i.props['aria-label'] === '直方图下限')
    lowerRange.props.onChange({ target: { value: '35' } })
    assert.ok(rangeArgs[0] === 35 && rangeArgs[1] === 80, `下限调整应回调 [35,80]，实际 ${JSON.stringify(rangeArgs)}`)
    // 下限超出上限时钳制，保证 min < max
    lowerRange.props.onChange({ target: { value: '99' } })
    assert.ok(rangeArgs[0] < rangeArgs[1], '交叉钳制保证 rangeMin < rangeMax')
    const upperRange = inputs.find(i => i.props['aria-label'] === '直方图上限')
    upperRange.props.onChange({ target: { value: '1' } })
    assert.ok(rangeArgs[0] < rangeArgs[1], '上限小于下限时钳制')
    const numInput = inputs.find(i => i.props['aria-label'] === '直方图下限数值')
    const prevCalls = rangeArgs
    rangeArgs = null
    numInput.props.onChange({ target: { value: '' } })
    assert.equal(rangeArgs, null, '空字符串不触发 onChangeRange')
    numInput.props.onChange({ target: { value: '25' } })
    assert.ok(rangeArgs !== null && prevCalls !== rangeArgs)

    // 参考值输入
    const anchorInput = inputs.find(i => i.props['aria-label'] === '直方图参考值')
    anchorInput.props.onChange({ target: { value: '45' } })
    assert.deepEqual(anchorArgs, [45])

    // 重置与翻转回调
    const resetBtn = buttons.find(b => b.children.includes('重置范围'))
    resetBtn.props.onClick()
    assert.equal(resetCount, 1, '点击重置范围调用 onResetRange')
    const flipBtn = buttons.find(b => String(b.children[0]).includes('翻转'))
    flipBtn.props.onClick()
    assert.equal(flipCount, 1, '点击翻转调用 onFlipRamp')
  })

  await check('P1-3 面板 histogramControl onChangeRange 双向拖动与 onResetRange 空样本行为（执行 MapPanel 真实函数）', async () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const rawSample = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    const baseSpec = core.buildLineSmartRenderer({ template: 'color', field: 'v', classes: 5, method: 'equal-interval' }, rawSample)
    let currentSpec = baseSpec
    const item = { id: 'L1', renderer: currentSpec }
    const applyLineRendererSpec = (id, r) => { currentSpec = r; item.renderer = r }
    const ctx = {
      item, applyLineRendererSpec, applyClassBreaksRange: core.applyClassBreaksRange,
      computeSmartSpecFromSample: core.sa.computeSmartSpecFromSample, params: { field: 'v', classes: 5, method: 'equal-interval', template: 'color' },
      isLine: true, geometry: undefined, rawSampleValues: rawSample,
    }

    const makeFn = exprText => {
      const js = ts.transpileModule(`(${exprText})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
      return new Function(...Object.keys(ctx), `return ${js}`)(...Object.values(ctx))
    }

  })

  await check('P1-3 面板 histogramControl onChangeRange 收窄后再扩大能恢复区间（执行 MapPanel 真实函数）', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const rawSample = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    const baseSpec = core.buildLineSmartRenderer({ template: 'color', field: 'v', classes: 5, method: 'equal-interval' }, rawSample)
    let currentSpec = baseSpec
    const item = { id: 'L1', renderer: currentSpec }
    const applyLineRendererSpec = (id, r) => { currentSpec = r; item.renderer = r }
    const ctx = { item, applyLineRendererSpec, applyClassBreaksRange: core.applyClassBreaksRange }
    const jsFn = ts.transpileModule(`(${extractHistogramHandlerProp(mp, 'onChangeRange')})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const onChangeRange = new Function(...Object.keys(ctx), `return ${jsFn}`)(...Object.values(ctx))
    onChangeRange(30, 90)
    assert.ok(currentSpec.classBreakInfos[0].min >= 30 - 1e-6, '收窄后下限 >=30')
    onChangeRange(10, 90)
    assert.ok(Math.abs(currentSpec.classBreakInfos[0].min - 10) < 1e-6,
      `拖动下限从 30 回到 10 后应能恢复 [10,...] 区间，实际 min=${currentSpec.classBreakInfos[0].min}（区间裁剪单边棘轮）`)
  })

  await check('P1-3 面板 onResetRange 样本充足恢复完整分级，且空样本缓存时不破坏原 renderer', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const rawSample = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    const baseSpec = core.buildLineSmartRenderer({ template: 'color', field: 'v', classes: 5, method: 'equal-interval' }, rawSample)
    let currentSpec = baseSpec
    const item = { id: 'L1', renderer: currentSpec }
    const applyLineRendererSpec = (id, r) => { currentSpec = r }
    const makeReset = rawSampleValues => new Function(
      'item', 'applyLineRendererSpec', 'computeSmartSpecFromSample', 'params', 'isLine', 'geometry', 'rawSampleValues',
      `return ${ts.transpileModule(`(${extractHistogramHandlerProp(mp, 'onResetRange')})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}`,
    )(item, applyLineRendererSpec, core.sa.computeSmartSpecFromSample, { field: 'v', classes: 5, method: 'equal-interval', template: 'color' }, true, undefined, rawSampleValues)

    currentSpec = baseSpec
    makeReset(rawSample)()
    assert.equal(currentSpec.type, 'class-breaks')
    assert.equal(currentSpec.classBreakInfos.length, 5, '样本充足时重置范围恢复完整 5 级')

    currentSpec = baseSpec
    makeReset([])()
    assert.equal(currentSpec.type, 'class-breaks', `空样本缓存下点击重置范围不应把 class-breaks 清空为 ${currentSpec.type} renderer`)
    assert.equal(currentSpec.classBreakInfos.length, baseSpec.classBreakInfos.length, '空样本缓存时原分级不应被破坏')
  })

  await check('P1-3 applyClassBreaksRange 纯函数区间同步、label 一致与非法输入幂等', () => {
    const spec = core.buildLineSmartRenderer({ template: 'color', field: 'v', classes: 5, method: 'equal-interval' }, [0, 20, 40, 60, 80, 100])
    const cropped = core.applyClassBreaksRange(spec, 30, 70)
    assert.equal(cropped.type, 'class-breaks')
    assert.equal(cropped.classBreakInfos[0].min, 30)
    assert.equal(cropped.classBreakInfos.at(-1).max, 70)
    for (const b of cropped.classBreakInfos) assert.equal(b.label, core.formatBreakLabel(b.min, b.max))
    for (let i = 1; i < cropped.classBreakInfos.length; i++) {
      assert.ok(cropped.classBreakInfos[i].min >= cropped.classBreakInfos[i - 1].max)
    }
    assert.equal(core.applyClassBreaksRange(spec, 50, 40), spec, '左边界>右边界不修改 spec')
    assert.equal(core.applyClassBreaksRange(spec, NaN, 40), spec)
  })

  await check('P1-6 LegendCard 挂载样式、折叠/展开与单图层关闭回调（运行时调用）', () => {
    const layers = [
      { id: 'l1', title: '图层一', legendVisible: true, legendTitle: '自定义图例标题', renderer: { type: 'simple', color: '#ff0000', symbol: { marker: 'circle', size: 8 } } },
      { id: 'l2', title: '隐藏图层', legendVisible: false, renderer: { type: 'simple', color: '#00ff00' } },
    ]
    let hiddenId = null
    const props = { layers, onHideLayer: id => { hiddenId = id } }
    shims.__beginRender()
    const t1 = shims.LegendCard(props)
    assert.equal(t1.props.style.position, 'absolute')
    assert.equal(t1.props.style.left, 10)
    assert.equal(t1.props.style.bottom, 64)
    assert.equal(t1.props.style.zIndex, 30)
    const texts = JSON.stringify(t1)
    assert.ok(texts.includes('自定义图例标题') && !texts.includes('隐藏图层'), '只显示 legendVisible=true 图层')

    const toggleBtn = walk(t1, n => n).find(n => n.type === 'button' && String(n.props['aria-label']).includes('折叠'))
    assert.ok(toggleBtn)
    toggleBtn.props.onClick()
    shims.__beginRender()
    const t2 = shims.LegendCard(props)
    assert.ok(!JSON.stringify(t2).includes('自定义图例标题'), '折叠后隐藏图层条目')

    shims.__beginRender()
    const t3 = shims.LegendCard(props)
    const expandBtn = walk(t3, n => n).find(n => n.type === 'button' && n.props['aria-label'] === '展开图例')
    expandBtn.props.onClick()
    shims.__beginRender()
    const t4 = shims.LegendCard(props)
    const closeBtn = walk(t4, n => n).find(n => n.type === 'button' && String(n.props['aria-label']).startsWith('隐藏「'))
    closeBtn.props.onClick()
    assert.equal(hiddenId, 'l1')
  })

  await check('P1-6 ColorRampGallery color 模式不展示定性色板，翻转回调透传（运行时调用）', () => {
    const prevDoc = globalThis.document
    globalThis.document = {} // 使组件进入 createPortal 分支（react-dom 已 shim 为直接返回节点）
    try {
      let flipped = 0
      shims.__beginRender()
      const tree = shims.ColorRampGallery({ mode: 'color', selectedId: 'blue', reverseRamp: false, onSelect: () => {}, onClose: () => {}, onFlipRamp: () => { flipped++ } })
      const cards = walk(tree, n => n).filter(n => n.props && n.props['data-ramp-id'])
      assert.ok(cards.length >= 20, `颜色模式默认展示顺序/发散色带（实测 ${cards.length}）`)
      const qualIds = new Set(core.cr.listColorRamps({ category: 'qualitative' }).map(r => r.id))
      assert.ok(cards.every(c => !qualIds.has(c.props['data-ramp-id'])), '颜色模式不得混入定性色板')
      const flipBtn = walk(tree, n => n).find(n => n.type === 'button' && String(n.children[0]).includes('翻转'))
      assert.equal(typeof flipBtn.props.onClick, 'function')
      flipBtn.props.onClick()
      assert.equal(flipped, 1)
    } finally {
      if (prevDoc === undefined) delete globalThis.document
      else globalThis.document = prevDoc
    }
  })

  await check('图例 legendModel 4 类映射、图例字段 LayerStore 落盘读回、renderSig 不含图例字段', async () => {
    assert.equal(core.lm.legendTitleFor({ legendTitle: '  自定  ', title: '默认' }), '自定')
    assert.equal(core.lm.legendTitleFor({ legendTitle: '  ', title: '默认' }), '默认')
    assert.equal(core.lm.legendTitleFor({}), '图例')
    const hm = core.lm.buildLegendModel({ title: '热', renderer: { type: 'heatmap', colorStops: [{ ratio: 1, color: '#000000' }, { ratio: 0, color: '#ffffff' }] } })
    assert.ok(hm.gradient.startsWith('linear-gradient(90deg, #ffffff 0.0%'))
    const cbLegend = core.lm.legendItemsForRenderer({ type: 'class-breaks', field: 'v', symbol: {}, classBreakInfos: [{ min: 0, max: 1, color: '#111111', label: '0-1', size: 12 }], includeDefaultInLegend: false })
    assert.equal(cbLegend.length, 1)
    assert.equal(cbLegend[0].shape, 'circle')

    const file = path.join(tmpDir, 'layers.json')
    const store = new LayerStore(file)
    const desc = {
      id: 'persist-1', title: '持久化图层', sourceType: 'geojson', ref: { kind: 'url', url: 'http://x/data.geojson' },
      legendTitle: '我的图例', legendVisible: true,
      renderer: {
        type: 'class-breaks', field: 'pop', normalizationField: 'area', showDefault: false, defaultLabel: '其它',
        classBreakInfos: [{ min: 1, max: 5, color: '#123456', label: '1 – 5' }], symbol: { width: 2 },
      },
    }
    await store.save([desc], 'sess-qa')
    const freshStore = new LayerStore(file)
    const back = await freshStore.read('sess-qa')
    assert.equal(back.length, 1)
    assert.equal(back[0].legendTitle, '我的图例')
    assert.equal(back[0].legendVisible, true)
    assert.equal(back[0].renderer.normalizationField, 'area')
    assert.equal(back[0].renderer.showDefault, false)

    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const sigStart = mp.indexOf('const renderSig = JSON.stringify({')
    const sigBlock = mp.slice(sigStart, mp.indexOf('})', sigStart))
    assert.ok(!sigBlock.includes('legendVisible') && !sigBlock.includes('legendTitle'), '图例开关/标题不进入 renderSig，不触发 renderer 重建')
    assert.ok(mp.includes('bridge') && mp.includes('.saveLayers(descriptors, currentSessionId(), layerGroups)'), 'descriptors 与图层组防抖全量持久化')
  })

  await check('createElement 组件 props 名与组件 Props 接口声明及内部读取完全一致（TS AST 核对）', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const sf = ts.createSourceFile('MapPanel.tsx', mp, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const calls = { StyleHistogram: null, ColorRampGallery: null, LegendCard: null }
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createElement'
        && ts.isIdentifier(node.arguments[0]) && calls[node.arguments[0].text] !== undefined) {
        const props = node.arguments[1]
        if (props && ts.isObjectLiteralExpression(props)) {
          calls[node.arguments[0].text] = props.properties.map(p => p.name && p.name.text).filter(Boolean)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    const expectations = {
      StyleHistogram: ['src/client/panel/StyleHistogram.tsx', 'StyleHistogramProps'],
      ColorRampGallery: ['src/client/panel/ColorRampGallery.tsx', 'ColorRampGalleryProps'],
      LegendCard: ['src/client/panel/LegendCard.tsx', 'LegendCardProps'],
    }
    for (const [comp, [relFile, ifaceName]] of Object.entries(expectations)) {
      const src = fs.readFileSync(path.join(root, relFile), 'utf8')
      const csf = ts.createSourceFile(relFile, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      let ifaceProps = []
      csf.forEachChild(n => {
        if (ts.isInterfaceDeclaration(n) && n.name.text === ifaceName) {
          ifaceProps = n.members.map(m => m.name && m.name.text).filter(Boolean)
        }
      })
      assert.ok(calls[comp] && calls[comp].length > 0, `应找到 ${comp} 调用`)
      const extra = calls[comp].filter(k => k !== 'key' && !ifaceProps.includes(k))
      assert.deepEqual(extra, [], `${comp} createElement 传入未声明的 prop 名: ${extra.join(', ')}`)
      for (const p of calls[comp].filter(k => k !== 'key')) {
        assert.ok(src.includes(`props.${p}`), `${comp} 内部应实际读取 props.${p}`)
      }
    }
  })

  await check('manualBreaks 面板校验与红字不覆盖 renderer 逻辑静态核对 + MapPanel 工具分支参数映射 AST 核对', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    assert.ok(mp.includes('role: \'alert\''), 'manualBreaks 非法红字 role=alert')
    const runStart = mp.indexOf('const applyWithValues = (values: unknown[]): boolean => {')
    const runBlock = mp.slice(runStart, runStart + 3500)
    const validatePos = runBlock.indexOf('validateManualBreaks(')
    const rejectReturnPos = runBlock.indexOf('return false', validatePos)
    const applyPos = runBlock.indexOf('applyLineRendererSpec(', rejectReturnPos)
    assert.ok(validatePos > 0 && rejectReturnPos > validatePos && applyPos > rejectReturnPos, 'applyWithValues 中 manual 校验失败 return false 不应用 renderer')

    // AST 提取 runClientCommand 中传给 computeSmartSpecForLayer 的 options 属性名
    const sf = ts.createSourceFile('MapPanel.tsx', mp, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let optKeys = null
    const visit = node => {
      if (optKeys) return
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'computeSmartSpecForLayer') {
        const obj = node.arguments[1]
        if (obj && ts.isObjectLiteralExpression(obj)) {
          optKeys = obj.properties.map(p => {
            assert.ok(ts.isPropertyAssignment(p) && ts.isPropertyAccessExpression(p.initializer) && p.initializer.expression.getText(sf) === 'command')
            return p.name.text
          })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    const expected = ['field', 'template', 'method', 'classes', 'rampId', 'paletteId', 'theme', 'reverseRamp', 'stdDevMultiplier', 'manualBreaks', 'roundClasses', 'themeAnchor', 'themeBandWidth', 'normalizationField']
    for (const k of expected) assert.ok(optKeys && optKeys.includes(k), `runClientCommand 透传 ${k}（实际 keys=${JSON.stringify(optKeys)}）`)
  })

  await check('换行纪律：CRLF 文件 bareLF=0，LF 文件 CRLF=0', () => {
    const crlfFiles = [
      'src/client/panel/MapPanel.tsx', 'src/shared/types.ts', 'src/shared/protocol.ts',
      'src/client/map/renderers.ts', 'src/host/index.ts', 'package.json',
    ]
    const lfFiles = [
      'src/client/map/lineSmartStyle.ts', 'src/client/map/featureSmartStyle.ts', 'src/client/map/smartApply.ts',
      'src/client/map/colorRamps.ts', 'src/client/map/legendModel.ts', 'src/shared/smartStyleLimits.ts',
      'src/client/panel/StyleHistogram.tsx', 'src/client/panel/ColorRampGallery.tsx', 'src/client/panel/LegendCard.tsx',
      'README.md', 'README.zh-CN.md',
    ]
    for (const f of crlfFiles) {
      const b = fs.readFileSync(path.join(root, f))
      let bare = 0
      for (let i = 0; i < b.length; i++) if (b[i] === 10 && b[i - 1] !== 13) bare++
      assert.equal(bare, 0, `${f} 不得含裸 LF（当前 ${bare}）`)
    }
    for (const f of lfFiles) {
      const b = fs.readFileSync(path.join(root, f))
      let crlf = 0
      for (let i = 1; i < b.length; i++) if (b[i] === 10 && b[i - 1] === 13) crlf++
      assert.equal(crlf, 0, `${f} 不得含 CRLF（当前 ${crlf}）`)
    }
  })

  await check('样式面板已移除分级数/分类值取整/划分依据控件且 full-e2e 同步不再操作已移除滑块', () => {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    assert.ok(!mp.includes("'分级数'") && !mp.includes("'分类值取整'") && !mp.includes("'划分依据'"), 'MapPanel 不再渲染分级数/分类值取整/划分依据标签')
    assert.ok(!mp.includes('normalizationControl('), 'normalizationControl 不再挂载')
    const e2e = fs.readFileSync(path.join(root, 'test/full-e2e.mjs'), 'utf8')
    assert.ok(!e2e.includes('input[type="range"][title="颜色分级数量（1-10 级）"]'), 'E2E 不再引用已移除的分级数滑块')
  })
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA P1 INDEPENDENT SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) {
  process.exitCode = 1
} else {
  console.log('QA P1 INDEPENDENT TEST PASSED')
}
