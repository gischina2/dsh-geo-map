/**
 * QA P2 Round 1 独立验收测试 —— 内核、渲染器、视觉变量、模板与符号（独立于工程师自测编写）。
 * 不修改 src/ 业务源码；临时 esbuild 目录在 test/.tmp-* 下并于 finally 清理。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'
import CIMSymbol from '@arcgis/core/symbols/CIMSymbol.js'
import SimpleRenderer from '@arcgis/core/renderers/SimpleRenderer.js'
import UniqueValueRenderer from '@arcgis/core/renderers/UniqueValueRenderer.js'
import ClassBreaksRenderer from '@arcgis/core/renderers/ClassBreaksRenderer.js'
import DotDensityRenderer from '@arcgis/core/renderers/DotDensityRenderer.js'
import HeatmapRenderer from '@arcgis/core/renderers/HeatmapRenderer.js'
import SimpleMarkerSymbol from '@arcgis/core/symbols/SimpleMarkerSymbol.js'
import SimpleLineSymbol from '@arcgis/core/symbols/SimpleLineSymbol.js'
import SimpleFillSymbol from '@arcgis/core/symbols/SimpleFillSymbol.js'
import PictureMarkerSymbol from '@arcgis/core/symbols/PictureMarkerSymbol.js'
import * as realArcade from '@arcgis/core/arcade.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const tmpDir = path.join(root, 'test', `.tmp-qa-p2-core-${process.pid}-${Date.now()}`)
fs.mkdirSync(tmpDir, { recursive: true })

const arcgis = {
  CIMSymbol, SimpleRenderer, UniqueValueRenderer, ClassBreaksRenderer, DotDensityRenderer, HeatmapRenderer,
  SimpleMarkerSymbol, SimpleLineSymbol, SimpleFillSymbol, PictureMarkerSymbol,
}

const entry = path.join(tmpDir, 'entry.ts')
const out = path.join(tmpDir, 'core.mjs')
fs.writeFileSync(entry, [
  `export * as ls from '${posix(path.join(root, 'src/client/map/lineSmartStyle.ts'))}'`,
  `export * as fsb from '${posix(path.join(root, 'src/client/map/featureSmartStyle.ts'))}'`,
  `export * as sa from '${posix(path.join(root, 'src/client/map/smartApply.ts'))}'`,
  `export * as tc from '${posix(path.join(root, 'src/client/map/templateCatalog.ts'))}'`,
  `export * as ax from '${posix(path.join(root, 'src/client/map/arcadeExpression.ts'))}'`,
  `export * as lm from '${posix(path.join(root, 'src/client/map/legendModel.ts'))}'`,
  `export * as sy from '${posix(path.join(root, 'src/client/map/symbols.ts'))}'`,
  `export * as cim from '${posix(path.join(root, 'src/client/map/cimSymbolSelection.ts'))}'`,
  `export * as cs from '${posix(path.join(root, 'src/client/map/classSymbols.ts'))}'`,
  `export { applyRenderer, applyVisualVariables } from '${posix(path.join(root, 'src/client/map/renderers.ts'))}'`,
].join('\n') + '\n')

await build({
  entryPoints: [entry], outfile: out, bundle: true, format: 'esm', platform: 'node', target: ['node22'],
  alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'silent',
})

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS: ${name}`)
  } catch (err) {
    results.push({ name, ok: false, error: err })
    console.error(`FAIL: ${name}\n  ${err?.stack ?? err}`)
  }
}

function tsToJs(code) {
  return ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText.trim().replace(/;$/, '')
}

const originalFetch = globalThis.fetch
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

try {
  const m = await import(pathToFileURL(out).href)
  const { ls, fsb, sa, tc, ax, lm, sy, cim, cs, applyRenderer, applyVisualVariables } = m

  // —— P2-1 字段弹窗与 date 字段 ——
  await check('P2-1 独立：date 字段纳入映射字段列表 kind=date/numeric=false，fieldKindOf 与 fieldMappingKindOf 各司其职', () => {
    const layer = {
      fields: [
        { name: 'OBJECTID', type: 'oid' }, { name: 'shape', type: 'geometry' },
        { name: 'a', type: 'double', alias: '甲' }, { name: 'b', type: 'string', alias: '乙' }, { name: 'd', type: 'date', alias: '丙' },
      ],
    }
    const list = ls.listLineMappingFields(layer)
    assert.deepEqual(list.map(f => [f.name, f.kind, f.numeric]), [['a', 'numeric', true], ['b', 'categorical', false], ['d', 'date', false]])
    assert.equal(ls.fieldKindOf(layer, 'd'), 'categorical', 'fieldKindOf 对 date 兼容归 categorical')
    assert.equal(ls.fieldMappingKindOf(layer, 'd'), 'date')
  })

  

  await check('P2-1 独立（面板契约更新）：字段下拉 handleFieldChange 选数值/类别/清空行为正确，面板无弹窗与表达式入口', () => {
    const mpSrc = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    assert.ok(!mpSrc.includes('FieldPickerDialog') && !mpSrc.includes('ExpressionEditor') && !mpSrc.includes('renderAttributeChipsControls'), '面板不再含字段弹窗/表达式编辑器/芯片')
    assert.ok(!mpSrc.includes('fieldPickerModel') && !mpSrc.includes('fieldPickerModel.ts'), '面板不引用 fieldPickerModel')
    assert.ok(mpSrc.includes('dsh-geo-ls-info-bubble') && mpSrc.includes('智能制图说明'), '智能制图标题含浮动说明图标')

    const sf = ts.createSourceFile('MapPanel.tsx', mpSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const handlers = []
    const visit = n => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'handleFieldChange' && n.initializer) {
        handlers.push(n.initializer.getText(sf))
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
    assert.equal(handlers.length, 2, '找到线与点面两个 handleFieldChange')
    const lineSrc = handlers.find(h => h.includes('runLineSmart'))
    const featSrc = handlers.find(h => h.includes('runFeatureSmart'))
    assert.ok(lineSrc && featSrc)
    assert.ok(!lineSrc.includes('__expression__') && !featSrc.includes('__expression__'), '下拉 change 不处理表达式伪选项')

    const lineFn = new Function('fieldOptions', 'layer', 'fieldKindOf', 'params', 'runLineSmart', 'item', 'return ' + tsToJs(lineSrc))
    const featFn = new Function('fieldOptions', 'layer', 'fieldKindOf', 'params', 'runFeatureSmart', 'item', 'geometry', 'return ' + tsToJs(featSrc))
    const fieldOptions = [{ name: 'pop', alias: '人口', numeric: true, kind: 'numeric' }, { name: 'kind', alias: '类型', numeric: false, kind: 'categorical' }]
    const layer = { fields: [{ name: 'pop', type: 'double' }, { name: 'kind', type: 'string' }] }
    const fieldKindOf = (l, n) => (l.fields.find(f => f.name === n)?.type === 'double' ? 'numeric' : 'categorical')

    let got = null
    const runLine = (_item, p) => { got = p }
    lineFn(fieldOptions, layer, fieldKindOf, { field: 'kind', template: 'unique', valueExpression: undefined, valueExpressionTitle: undefined, normalizationField: 'pop' }, runLine, { id: 'L' })('pop')
    assert.equal(got.field, 'pop')
    assert.equal(got.template, 'color')
    assert.equal(got.normalizationField, undefined)

    lineFn(fieldOptions, layer, fieldKindOf, { field: 'pop', template: 'color' }, runLine, { id: 'L' })('kind')
    assert.equal(got.template, 'unique', '下拉切换类别字段推荐 unique')

    lineFn(fieldOptions, layer, fieldKindOf, { field: 'pop', template: 'color', secondaryField: 'pop2' }, runLine, { id: 'L' })('')
    assert.equal(got.field, undefined)
    assert.equal(got.template, 'location')
    assert.equal(got.secondaryField, undefined)
    assert.equal(got.normalizationField, undefined)

    let fgot = null
    const runFeat = (_item, _geom, p) => { fgot = p }
    featFn(fieldOptions, layer, fieldKindOf, { field: 'kind', template: 'unique' }, runFeat, { id: 'P' }, 'point')('pop')
    assert.equal(fgot.field, 'pop')
    assert.equal(fgot.template, 'color')
  })

  // —— P2-2 Arcade valueExpression ——
  await check('P2-2 独立：field 与 valueExpression 输出对象严格互斥（键不存在），缓存 key 无表达式保持旧格式、有表达式互相隔离', async () => {
    const expr1 = '$feature.pop / $feature.area'
    const expr2 = 'Round($feature.pop, 1)'
    const s1 = sa.computeSmartSpecFromSample({ geometry: 'polygon', valueExpression: expr1, rawValues: [1, 2, 3, 4], params: { valueExpression: expr1, field: 'shouldNotWin', template: 'color', classes: 2, method: 'equal-interval' } })
    assert.equal(s1.type, 'class-breaks')
    assert.equal(s1.valueExpression, expr1)
    assert.ok(!('field' in s1), 'valueExpression 输出对象绝不携带 field 键（含 undefined 键也不允许）')
    assert.ok(!('valueExpression' in (sa.computeSmartSpecFromSample({ geometry: 'polygon', field: 'pop', rawValues: [1, 2, 3], params: { field: 'pop', template: 'color', classes: 2, method: 'equal-interval' } }))))

    assert.equal(ls.smartSampleCacheKey('L1', 'pop', 'area'), 'L1:pop:area')
    assert.equal(ls.smartSampleCacheKey('L1', 'pop'), 'L1:pop:')
    assert.equal(ls.smartSampleCacheKey('L1', 'pop', undefined, undefined), ls.smartSampleCacheKey('L1', 'pop', ''))
    const k1 = ls.smartSampleCacheKey('L1', '', undefined, expr1)
    const k2 = ls.smartSampleCacheKey('L1', '', undefined, expr2)
    const k3 = ls.smartSampleCacheKey('L1', expr1, undefined, undefined)
    assert.notEqual(k1, k2)
    assert.notEqual(k1, k3, '同名字段名与表达式内容缓存 key 隔离')

    // applyClassBreaksRange 在表达式 spec 上保持互斥并裁剪断点
    const ranged = ls.applyClassBreaksRange(s1, 2, 3.5)
    assert.equal(ranged.valueExpression, expr1)
    assert.ok(!('field' in ranged))
    assert.ok(ranged.classBreakInfos.every(b => b.min >= 2 && b.max <= 3.5))
  })

  await check('P2-2 独立：真实 SDK UV/CB 设置 valueExpression 后属性正确且 field 不被错误写入', async () => {
    const expr = '$feature.A / $feature.B'
    const pt = { geometryType: 'point', load: async () => {} }
    await applyRenderer(arcgis, pt, { type: 'unique-value', valueExpression: expr, values: [{ value: '1', color: '#123456' }], symbol: { marker: 'circle' } })
    assert.ok(pt.renderer instanceof UniqueValueRenderer)
    assert.equal(pt.renderer.valueExpression, expr)
    assert.ok(!pt.renderer.field, 'UV valueExpression 下 field 为空')
    await applyRenderer(arcgis, pt, { type: 'class-breaks', valueExpression: expr, normalizationField: 'area', classBreakInfos: [{ min: 0, max: 10, color: '#112233' }], symbol: { marker: 'circle' } })
    assert.ok(pt.renderer instanceof ClassBreaksRenderer)
    assert.equal(pt.renderer.valueExpression, expr)
    assert.ok(!pt.renderer.field, 'CB valueExpression 优先于 field')
    assert.ok(!pt.renderer.normalizationField, '表达式模式不写入 normalizationField')
  })

  await check('P2-2 独立（源码缺陷回归）：CB 冲突输入 valueExpression+field+normalizationField 不得写入 normalizationField', async () => {
    const pt = { geometryType: 'point', load: async () => {} }
    await applyRenderer(arcgis, pt, { type: 'class-breaks', valueExpression: '$feature.A', field: 'alsoPresent', normalizationField: 'area', classBreakInfos: [{ min: 0, max: 10, color: '#112233' }], symbol: { marker: 'circle' } })
    assert.ok(!pt.renderer.field, 'valueExpression 下不写字段')
    assert.ok(!pt.renderer.normalizationField, 'valueExpression 下 normalizationField 会与表达式冲突，不应写入')
  })

  await check('P2-2 独立：真实 Arcade 编译执行器区分正常表达式（A/B、Round）与语法错误、运行时错误，不回退 eval', async () => {
    const layer = {
      geometryType: 'point',
      fields: [{ name: 'A', type: 'double' }, { name: 'B', type: 'double' }],
      queryFeatures: async () => ({
        features: [1, 2, 3, 4].map((i, idx) => ({ attributes: { A: 10 + i, B: idx === 3 ? 0 : 2 } })),
      }),
    }
    const ok1 = await ax.testArcadeExpression(layer, '$feature.A / $feature.B', realArcade)
    assert.equal(ok1.ok, true)
    assert.equal(ok1.min, 5.5)
    assert.equal(ok1.max, 6.5)
    const ok2 = await ax.testArcadeExpression(layer, 'Round($feature.A / 3, 1)', realArcade)
    assert.equal(ok2.ok, true)
    assert.equal(ok2.preview[0], 3.7) // 11 / 3 = 3.666 -> 3.7
    for (const badExpr of ['$feature.A +', 'Round($feature.A, 1', 'THIS_IS_NOT_FUNC($feature.A)']) {
      const r = await ax.testArcadeExpression(layer, badExpr, realArcade)
      assert.equal(r.ok, false, `非法表达式应返回 ok:false：${badExpr}`)
      assert.ok(typeof r.error === 'string' && r.error.length > 0)
    }
    const divZero = await ax.testArcadeExpression(layer, '$feature.A / $feature.B', realArcade)
    assert.equal(divZero.ok, true, '部分行除零失败但多数行有效仍可采样')
    assert.ok(Number.isFinite(divZero.min) && Number.isFinite(divZero.max), 'min/max 统计不被 Infinity/NaN 污染')
    assert.ok(divZero.samples.slice(0, 3).every(v => typeof v === 'number' && Number.isFinite(v)))
  })

  await check('P2-2 独立：computeSmartSpecForLayer 表达式采样产出断点与 stats，与 field 采样缓存隔离', async () => {
    const layer = {
      geometryType: 'point',
      fields: [{ name: 'pop', type: 'double' }, { name: 'area', type: 'double' }],
      queries: [],
      load: async () => {},
      async queryFeatures(q) {
        this.queries.push(q)
        return { features: Array.from({ length: 40 }, (_, i) => ({ attributes: { pop: (i + 1) * 10, area: 5 } })) }
      },
    }
    const r1 = await sa.computeSmartSpecForLayer(layer, { valueExpression: '$feature.pop / $feature.area', template: 'color', method: 'quantile', classes: 4 }, undefined, { arcade: realArcade })
    assert.equal(r1.renderer.type, 'class-breaks')
    assert.equal(r1.renderer.valueExpression, '$feature.pop / $feature.area')
    assert.ok(!('field' in r1.renderer))
    assert.equal(r1.renderer.classBreakInfos.length, 4)
    assert.equal(r1.stats.valueExpression, '$feature.pop / $feature.area')
    await assert.rejects(() => sa.computeSmartSpecForLayer(layer, { field: 'pop', valueExpression: '$feature.pop', template: 'color' }, undefined, { arcade: realArcade }), /互斥/)
  })

  // —— P2-3 visualVariables（仅保留 size 大小视觉变量） ——
  await check('P2-3 独立：真实 SDK Simple/CB/UV applyVisualVariables 仅写入 size 并忽略历史旋转/透明度配置', async () => {
    const pt = { geometryType: 'point', load: async () => {} }
    await applyRenderer(arcgis, pt, {
      type: 'simple', color: '#2563eb',
      visualVariables: {
        rotation: { enabled: true, field: 'dir', type: 'arithmetic' },
        opacityByAttr: { enabled: true, field: 'op', minOpacity: 0.15, maxOpacity: 0.85, minValue: 10, maxValue: 90 },
        size: { enabled: true, field: 'area', minSize: 4, maxSize: 24, minValue: 10, maxValue: 90 },
      },
    })
    const vv = pt.renderer.visualVariables
    assert.equal(vv.length, 1)
    assert.equal(vv[0].type, 'size')
    assert.equal(vv[0].field, 'area')
    assert.deepEqual([vv[0].minDataValue, vv[0].maxDataValue], [10, 90])

    for (const spec of [
      { type: 'class-breaks', field: 'pop', classBreakInfos: [{ min: 0, max: 10, color: '#111' }], symbol: { marker: 'circle' } },
      { type: 'unique-value', field: 'pop', values: [{ value: 1, color: '#111' }], symbol: { marker: 'circle' } },
    ]) {
      await applyRenderer(arcgis, pt, { ...spec, visualVariables: { rotation: { enabled: true, field: 'dir', type: 'geographic' } } })
      assert.ok(!pt.renderer.visualVariables || pt.renderer.visualVariables.length === 0, '仅历史 rotation 配置不产生任何 SDK 视觉变量')
    }

    // size 边界：fallbackDomain、field/valueExpression 二选一、无目标不生成
    const fb = tc.buildVisualVariableSpecs({ size: { enabled: true, valueExpression: '$feature.area', minSize: 3, maxSize: 15 } }, { min: 5, max: 50 })
    assert.equal(fb.length, 1)
    assert.equal(fb[0].valueExpression, '$feature.area')
    assert.ok(!fb[0].field)
    assert.deepEqual([fb[0].minDataValue, fb[0].maxDataValue], [5, 50])
    assert.deepEqual(tc.buildVisualVariableSpecs({ size: { enabled: true, minSize: 3, maxSize: 15 } }), [], 'size 无 field 且无 valueExpression 不生成变量')
    applyVisualVariables(pt.renderer, { type: 'simple', color: '#fff' })
    assert.ok(!pt.renderer.visualVariables || pt.renderer.visualVariables.length === 0)
  })

  await check('P2-3 独立：大小视觉变量（visualVariables.size 与 secondaryField 两种来源）正确写入且面图层跳过', async () => {
    for (const useTopSecondary of [false, true]) {
      const pt = { geometryType: 'point', load: async () => {} }
      const spec = useTopSecondary
        ? { type: 'class-breaks', field: 'pop', classBreakInfos: [{ min: 0, max: 10, color: '#111' }], symbol: { marker: 'circle' }, secondaryField: 'area', sizeRange: [4, 28], sizeMinValue: 5, sizeMaxValue: 500 }
        : { type: 'simple', color: '#123456', visualVariables: { size: { enabled: true, field: 'area', minSize: 4, maxSize: 28, minValue: 5, maxValue: 500 } } }
      await applyRenderer(arcgis, pt, spec)
      const types = pt.renderer.visualVariables.map(v => v.type)
      assert.deepEqual(types, ['size'], `仅 size 视觉变量生效（useTopSecondary=${useTopSecondary}）`)
      const sz = pt.renderer.visualVariables.find(v => v.type === 'size')
      assert.equal(sz.field, 'area')
      assert.equal(sz.minSize, 4)
      assert.equal(sz.maxSize, 28)
      assert.equal(sz.minDataValue, 5)
      assert.equal(sz.maxDataValue, 500)
    }

    // 面图层跳过 size 视觉变量
    applyVisualVariables({ visualVariables: [] }, { type: 'simple', color: '#123456', visualVariables: { size: { enabled: true, field: 'area', minSize: 4, maxSize: 28 } } }, 'polygon')
    const polyR = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, polyR, { type: 'simple', color: '#123456', visualVariables: { size: { enabled: true, field: 'area', minSize: 4, maxSize: 28 } } })
    assert.ok(!polyR.renderer.visualVariables || polyR.renderer.visualVariables.length === 0, '面渲染器不写入 SizeVariable')
  })

  await check('P2-3 独立：showDefault:false / hiddenValues 与 visualVariables.size 叠加不冲突', async () => {
    const pt = { geometryType: 'point', load: async () => {} }
    await applyRenderer(arcgis, pt, {
      type: 'unique-value', field: 'k',
      values: [{ value: 1, color: '#111111' }, { value: '1', color: '#222222' }, { value: 'b', color: '#333333' }],
      hiddenValues: { [lm.uniqueValueKey(1)]: true },
      showDefault: false,
      visualVariables: { size: { enabled: true, field: 'area', minSize: 4, maxSize: 20 } },
    })
    assert.deepEqual(pt.renderer.uniqueValueInfos.map(i => i.value), ['1', 'b'], '数值 1 隐藏不误伤字符串 1')
    assert.equal(pt.renderer.visualVariables.length, 1)
    assert.equal(pt.renderer.visualVariables[0].type, 'size')
    assert.equal(pt.renderer.defaultSymbol.color[3] ?? pt.renderer.defaultSymbol.color.a, 0, 'showDefault:false 默认符号 alpha=0')
  })

  await check('P2-3 独立（契约回归）：重算 classes/rampId/模板后 size 正确更新且历史 rotation/opacityByAttr 不残留', async () => {
    const existing = {
      type: 'class-breaks', field: 'pop',
      classBreakInfos: [{ min: 0, max: 50, color: '#111' }, { min: 50, max: 100, color: '#333' }],
      visualVariables: {
        size: { enabled: true, field: 'area', minSize: 4, maxSize: 20 },
        rotation: { enabled: true, field: 'dir', type: 'geographic' },
        opacityByAttr: { enabled: true, field: 'conf', minOpacity: 0.2, maxOpacity: 0.9, minValue: 0, maxValue: 100 },
      },
    }
    const afterClasses = sa.computeSmartSpecFromSample({
      geometry: 'point', field: 'pop', rawValues: [0, 20, 40, 60, 80, 100], existing,
      params: { field: 'pop', template: 'color', classes: 3, method: 'equal-interval', rampId: 'teal' },
    })
    assert.ok(!afterClasses.visualVariables || Object.keys(afterClasses.visualVariables).length === 0, '切回 color 模板不继承历史视觉变量')

    const afterCS = sa.computeSmartSpecFromSample({
      geometry: 'point', field: 'pop', rawValues: [0, 20, 40, 60, 80, 100], existing,
      params: { field: 'pop', template: 'color-size', secondaryField: 'area', secondarySamples: [1, 2, 3], classes: 2, method: 'equal-interval' },
    })
    assert.equal(afterCS.type, 'class-breaks')
    assert.equal(afterCS.visualVariables?.size?.enabled, true, 'color-size 带 SizeVariable')
    assert.equal(afterCS.visualVariables?.size?.field, 'area')
    assert.ok(!afterCS.visualVariables?.rotation && !afterCS.visualVariables?.opacityByAttr, '不残留历史 rotation/opacityByAttr')

    const layer = {
      geometryType: 'point', fields: [{ name: 'pop', type: 'double' }],
      queryFeatures: async () => ({ features: [0, 25, 50, 75, 100].map(v => ({ attributes: { pop: v } })) }),
    }
    const viaTool = await sa.computeSmartSpecForLayer(layer, { field: 'pop', template: 'color', classes: 3, method: 'equal-interval' }, existing)
    assert.ok(!viaTool.renderer.visualVariables || Object.keys(viaTool.renderer.visualVariables).length === 0, 'geo_smart_style 内核改类数后不残留历史 rotation/opacityByAttr')
  })

  await check('P2-6/P2-3 独立：非 CIM angle/outlineStyle 映射正确，真实 CIM 与内置/图片符号来回切换互不污染', async () => {
    globalThis.fetch = async url => {
      const u = String(url)
      const marker = '/symbols/'
      const idx = u.indexOf(marker)
      if (u.startsWith('http://offline.local/') && idx >= 0) {
        const p = path.join(root, 'public/assets/symbols', u.slice(idx + marker.length))
        if (fs.existsSync(p)) return { ok: true, json: async () => JSON.parse(fs.readFileSync(p, 'utf8')) }
      }
      return { ok: false, json: async () => ({}) }
    }
    const assetsBase = 'http://offline.local/assets'
    const pt = { geometryType: 'point', load: async () => {} }
    await applyRenderer(arcgis, pt, { type: 'simple', color: '#ff0000', symbol: { marker: 'triangle', size: 16, angle: 45, outlineStyle: 'dash', outlineColor: '#00ff00' } }, assetsBase)
    assert.ok(pt.renderer.symbol instanceof SimpleMarkerSymbol)
    assert.equal(pt.renderer.symbol.angle, 45)
    assert.equal(pt.renderer.symbol.outline.style, 'dash')

    // 选回内置 CIM
    const manifest = await sy.loadSymbolManifest(assetsBase)
    assert.ok(manifest && manifest.symbols.length > 0)
    const entry = manifest.symbols.find(s => s.geometry === 'point' && s.src === 'cim/point/circle.json') ?? manifest.symbols.find(s => s.geometry === 'point')
    let currentRenderer = { type: 'simple', color: '#ff0000', symbol: { marker: 'triangle', size: 16 } }
    const setR = r => { currentRenderer = r; return applyRenderer(arcgis, pt, r, assetsBase) }
    const cimSpec = cim.buildRendererWithCimSelection(entry, currentRenderer, 'point')
    await applyRenderer(arcgis, pt, cimSpec, assetsBase)
    assert.ok(pt.renderer.symbol instanceof CIMSymbol, `CIM 符号应实例化为 CIMSymbol，实际 ${pt.renderer.symbol.type}`)

    // 应用自定义上传图片符号（执行真实 MapPanel applyCustomSymbol）
    let appliedSpec = null
    const customApplyFn = new Function('geometry', 'symbolSelectable', 'currentSymbolSpec', 'renderer', 'item', 'applyLineRendererSpec', 'symbolMenu', 'isClassRenderer', 'updateClassSymbol', `return (${extractCustomSymbolSource()});`)(
      'point', true, cimSpec.symbol, cimSpec, { id: 'layer-custom-1' }, (id, r) => { assert.equal(id, 'layer-custom-1'); appliedSpec = r },
      { target: null }, cs.isClassRenderer, cs.updateClassSymbol,
    )
    customApplyFn({ id: 'c1', title: '上传图标', url: PNG_DATA_URL })
    assert.ok(appliedSpec, 'applyCustomSymbol 写入新 renderer')
    assert.equal(appliedSpec.symbol.url, PNG_DATA_URL)
    assert.ok(!('cimRef' in appliedSpec.symbol) || !appliedSpec.symbol.cimRef, '自定义图片符号清除 cimRef')
    await applyRenderer(arcgis, pt, appliedSpec, assetsBase)
    assert.ok(pt.renderer.symbol instanceof PictureMarkerSymbol, '应用后为 PictureMarkerSymbol')
    assert.equal(pt.renderer.symbol.url, PNG_DATA_URL)
    assert.equal(pt.renderer.symbol.width, appliedSpec.symbol.size)

    // 再选回内置 CIM 与内置非 CIM
    const backToCim = cim.buildRendererWithCimSelection(entry, appliedSpec, 'point')
    assert.ok(!('url' in backToCim.symbol), '选回 CIM 清掉 url')
    await applyRenderer(arcgis, pt, backToCim, assetsBase)
    assert.ok(pt.renderer.symbol instanceof CIMSymbol, '切回 CIM 成功，图片不残留')

    // 经 patchCimLocationRenderer 显式选内置 marker 清 CIM 与 url
    const offCim = cim.patchCimLocationRenderer(backToCim, { marker: 'triangle' }, 'point')
    assert.ok(!offCim.symbol.cimRef && !('url' in offCim.symbol))
    await applyRenderer(arcgis, pt, { ...offCim, symbol: { ...offCim.symbol, angle: 30, outlineStyle: 'dot' } }, assetsBase)
    assert.ok(pt.renderer.symbol instanceof SimpleMarkerSymbol)
    assert.equal(pt.renderer.symbol.angle, 30)
    assert.equal(pt.renderer.symbol.outline.style, 'dot')
  })

  function extractCustomSymbolSource() {
    const src = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const sf = ts.createSourceFile('MapPanel.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let text = null
    const visit = n => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'applyCustomSymbol') text = n.initializer.getText(sf)
      ts.forEachChild(n, visit)
    }
    visit(sf)
    return tsToJs(text)
  }

  // —— P2-4 模板矩阵、点密度、双变量、同源一致、图例、vendor ——
  await check('P2-4 独立：recommendTemplates 推荐矩阵与默认项核对（0/1/2/3 字段 × 点线面）', () => {
    const ids = (g, a) => tc.recommendTemplates(g, a).map(c => c.id)
    assert.deepEqual(ids('point', []), ['location', 'heatmap'])
    assert.deepEqual(ids('line', []), ['location'])
    assert.deepEqual(ids('polygon', []), ['location'])
    assert.ok(!ids('line', []).includes('heatmap') && !ids('line', ['numeric']).includes('dot-density'))
    assert.deepEqual(ids('polygon', ['numeric']), ['color', 'location', 'unique'], '面 1 数值推荐颜色分级/位置/唯一值，不含点密度与分类大小')
    assert.ok(!ids('point', ['numeric']).includes('dot-density') && !ids('point', ['numeric']).includes('class-size'), '点数值推荐不含点密度与分类大小')
    assert.ok(!ids('polygon', ['numeric']).includes('size'), '面 1 数值不把面形大小作为推荐')
    assert.equal(tc.defaultTemplateForAttributes('point', ['numeric']), 'color')
    assert.equal(tc.defaultTemplateForAttributes('point', ['categorical']), 'unique')
    assert.equal(tc.defaultTemplateForAttributes('line', ['date']), 'unique')
    assert.deepEqual(ids('point', ['numeric', 'numeric'])[0], 'color-size')
    assert.deepEqual(ids('line', ['numeric', 'numeric'])[0], 'color-size')
    assert.deepEqual(ids('point', ['categorical', 'numeric'])[0], 'unique-size')
  })

  await check('P2-4 独立：真实 SDK DotDensityRenderer 单字段/多字段/dotValue/dotSize/referenceScale 全部正确', async () => {
    const poly = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, poly, { type: 'dot-density', field: 'pop', color: '#ff0000', dotValue: 500, dotSize: 3, referenceScale: 50000 })
    assert.ok(poly.renderer instanceof DotDensityRenderer)
    assert.equal(poly.renderer.dotValue, 500)
    assert.equal(poly.renderer.dotSize, 3)
    assert.equal(poly.renderer.referenceScale, 50000)
    assert.equal(poly.renderer.attributes.length, 1)
    assert.equal(poly.renderer.attributes[0].field, 'pop')
    assert.equal(String(poly.renderer.attributes[0].color.toHex()).toLowerCase(), '#ff0000')

    await applyRenderer(arcgis, poly, { type: 'dot-density', fields: [{ field: 'a', color: '#111111' }, { field: 'b', color: '#222222' }], dotValue: 25, dotSize: 2 })
    assert.equal(poly.renderer.attributes.length, 2)
    assert.deepEqual(poly.renderer.attributes.map(a => a.field), ['a', 'b'])
  })

  await check('P2-4 独立：color-size / unique-size spec 与 SizeVariable（点/线生效、面跳过且 UI 有明确说明）', async () => {
    const ptCS = sa.computeSmartSpecFromSample({ geometry: 'point', field: 'pop', rawValues: [1, 5, 10], params: { template: 'color-size', field: 'pop', secondaryField: 'area', sizeRange: [4, 24], secondarySamples: [10, 20, 30] } })
    assert.equal(ptCS.type, 'class-breaks')
    assert.equal(ptCS.field, 'pop')
    assert.equal(ptCS.visualVariables?.size?.field, 'area')
    const pt = { geometryType: 'point', load: async () => {} }
    await applyRenderer(arcgis, pt, ptCS)
    assert.ok(pt.renderer.visualVariables.some(v => v.type === 'size' && v.field === 'area'))

    const lineUS = sa.computeSmartSpecFromSample({ geometry: 'line', field: 'kind', rawValues: ['a', 'b'], params: { template: 'unique-size', field: 'kind', secondaryField: 'area', sizeRange: [2, 12] } })
    assert.equal(lineUS.type, 'unique-value')
    const ln = { geometryType: 'polyline', load: async () => {} }
    await applyRenderer(arcgis, ln, lineUS)
    assert.ok(ln.renderer.visualVariables.some(v => v.type === 'size' && v.field === 'area'))

    const polyCS = sa.computeSmartSpecFromSample({ geometry: 'polygon', field: 'pop', rawValues: [1, 5, 10], params: { template: 'color-size', field: 'pop', secondaryField: 'area', sizeRange: [4, 24] } })
    assert.equal(polyCS.type, 'class-breaks')
    assert.equal(polyCS.visualVariables?.size, undefined)
    const poly = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, poly, polyCS)
    assert.ok(!poly.renderer.visualVariables?.some?.(v => v.type === 'size'), '面图层不写入 SizeVariable')
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    assert.ok(mp.includes('面图层按面积缩放大小易引起误读'), '面图层双变量区有明确文字说明不缩放面形')
  })

  await check('P2-4 独立：computeSmartSpecFromSample / computeSmartSpecForLayer 与面板 builder 在 dot-density/color-size/valueExpression 下同源一致', async () => {
    const raw = [10, 20, 30, 40, 50]
    for (const geometry of ['line', 'point', 'polygon']) {
      for (const params of [
        { template: 'color-size', field: 'pop', secondaryField: 'area', sizeRange: [4, 20], secondarySamples: [2, 4, 6, 8, 10], classes: 3, method: 'equal-interval' },
        { template: 'unique-size', field: 'pop', secondaryField: 'area', sizeRange: [2, 12] },
        { template: 'valueExpression-placeholder', field: 'pop' },
      ]) {
        if (params.template === 'valueExpression-placeholder') continue
        const fromKernel = sa.computeSmartSpecFromSample({ geometry, field: 'pop', rawValues: params.template === 'unique-size' ? ['a', 'b', 'a', 'c'] : raw, params })
        const direct = geometry === 'line' ? ls.buildLineSmartRenderer(params, params.template === 'unique-size' ? ['a', 'b', 'a', 'c'] : raw) : fsb.buildFeatureSmartRenderer(geometry, params, params.template === 'unique-size' ? ['a', 'b', 'a', 'c'] : raw)
        assert.deepEqual(fromKernel, direct, `${geometry} ${params.template} 内核与 builder deepEqual`)
      }
      if (geometry !== 'line') {
        const ddParams = { template: 'dot-density', field: 'pop', dotValue: 100, dotSize: 2, color: '#2563eb' }
        assert.deepEqual(sa.computeSmartSpecFromSample({ geometry, field: 'pop', rawValues: raw, params: ddParams }), fsb.buildFeatureSmartRenderer(geometry, ddParams, raw))
      }
    }
    // valueExpression 表达式样本下 computeSmartSpecForLayer 与直接 computeSmartSpecFromSample 一致
    const layer = {
      geometryType: 'polygon', fields: [{ name: 'pop', type: 'double' }, { name: 'area', type: 'double' }],
      queryFeatures: async () => ({ features: raw.map((v, i) => ({ attributes: { pop: v, area: i + 1 } })) }),
    }
    const expr = '$feature.pop / $feature.area'
    const viaLayer = await sa.computeSmartSpecForLayer(layer, { valueExpression: expr, template: 'color', classes: 3, method: 'equal-interval' }, undefined, { arcade: realArcade })
    const directExpr = sa.computeSmartSpecFromSample({ geometry: 'polygon', valueExpression: expr, rawValues: viaLayer.rawValues, params: { valueExpression: expr, template: 'color', classes: 3, method: 'equal-interval' } })
    assert.deepEqual(viaLayer.renderer, directExpr)
    assert.ok(!('field' in viaLayer.renderer))
  })

  await check('P2-4 独立（源码缺陷回归）：dot-density 缺少 field 时 builder/内核不得产出 field:"" 的空字段分级脏 spec', () => {
    const fb = fsb.buildFeatureSmartRenderer('point', { template: 'dot-density' }, [1, 5, 9])
    const lb = ls.buildLineSmartRenderer({ template: 'dot-density' }, [1, 5, 9])
    const cs = sa.computeSmartSpecFromSample({ geometry: 'point', params: { template: 'dot-density' }, rawValues: [1, 5, 9] })
    const bad = []
    for (const [label, spec] of [['featureBuilder', fb], ['lineBuilder', lb], ['computeSmartSpecFromSample', cs]]) {
      if (spec.type === 'class-breaks' && spec.field === '') bad.push(`${label}=${JSON.stringify(spec).slice(0, 90)}`)
    }
    assert.deepEqual(bad, [], `dot-density 无 field 时产出了空字段分级：${bad.join(' | ')}`)
  })

  await check('P2-4 独立：legendModel dot-density 图例「每个点代表 X」与 P1 图例回归兼容', () => {
    const m1 = lm.buildLegendModel({ title: '人口点密度', renderer: { type: 'dot-density', field: 'pop', dotValue: 2500, color: '#ff0000', legendOptions: { unit: '人' } } })
    assert.ok((m1.note ?? '').includes('每个点代表 2500'), `note 含每个点代表：${JSON.stringify(m1)}`)
    const m2 = lm.buildLegendModel({ renderer: { type: 'dot-density', fields: [{ field: 'a', color: '#111' }], dotValue: 50 } })
    assert.ok(JSON.stringify(m2).includes('50'))
    const cb = lm.buildLegendModel({ renderer: { type: 'class-breaks', field: 'pop', classBreakInfos: [{ min: 0, max: 10, color: '#123456', label: '0-10' }] } })
    assert.ok(cb.items.some(i => i.label === '0-10'))
  })

  await check('P2 双入口 vendor：src/client/vendor/arcgis.ts 与 ArcgisModule 及构建产物均导出 DotDensityRenderer/PictureMarkerSymbol/arcade', () => {
    const vendorSrc = fs.readFileSync(path.join(root, 'src/client/vendor/arcgis.ts'), 'utf8')
    const typeSrc = fs.readFileSync(path.join(root, 'src/client/arcgis.ts'), 'utf8')
    for (const key of ['DotDensityRenderer', 'PictureMarkerSymbol', 'arcade']) {
      assert.ok(vendorSrc.includes(key), `vendor/arcgis.ts 导出 ${key}`)
      assert.ok(typeSrc.includes(key), `ArcgisModule 声明 ${key}`)
    }
    for (const removed of ['FeatureEffect', 'FeatureFilter']) {
      assert.ok(!vendorSrc.includes(removed) && !typeSrc.includes(removed), `已随图层外观移除的导出 ${removed} 不再打包`)
    }
    for (const f of ['dist/arcgis.js', 'public/vendor/arcgis.js']) {
      const s = fs.readFileSync(path.join(root, f), 'utf8')
      assert.ok(s.includes('DotDensityRenderer') && s.includes('PictureMarkerSymbol') && s.includes('createArcadeExecutor'), `${f} 含新增类与 Arcade`)
    }
    assert.ok(fs.readFileSync(path.join(root, 'dist/client.js'), 'utf8').length > 100000)
  })
} finally {
  globalThis.fetch = originalFetch
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA P2 CORE SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) process.exitCode = 1
else console.log('QA P2 CORE TEST PASSED')
