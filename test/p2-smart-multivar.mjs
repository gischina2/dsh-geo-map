/**
 * P2-1 / P2-2 / P2-4 智能样式与多属性内核验收测试：
 *  - 字段列表放开 date（kind 标记 + 保留 numeric 布尔）与缓存 key 兼容；
 *  - recommendTemplates 几何 × 0–3 属性类型推荐矩阵与旧模板兼容；
 *  - dot-density spec 校验与构建、color-size / unique-size SizeVariable 合并；
 *  - valueExpression 与 field 互斥、缓存隔离，以及真实 Arcade 编译 + 样本求值（含语法错误与运行时无有效值报错）；
 *  - computeSmartSpecForLayer 表达式采样、直方图断点、stats 补充字段与 dot-density 统计。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-p2-smart-'))
const entryFile = path.join(tmpDir, 'entry.ts')
const outFile = path.join(tmpDir, 'mod.mjs')

fs.writeFileSync(entryFile, [
  `export * from '${posix(path.join(root, 'src/client/map/lineSmartStyle.ts'))}'`,
  `export * as fsb from '${posix(path.join(root, 'src/client/map/featureSmartStyle.ts'))}'`,
  `export * as sa from '${posix(path.join(root, 'src/client/map/smartApply.ts'))}'`,
  `export * as tc from '${posix(path.join(root, 'src/client/map/templateCatalog.ts'))}'`,
  `export * as ax from '${posix(path.join(root, 'src/client/map/arcadeExpression.ts'))}'`,
].join('\n') + '\n')

await build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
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

try {
  const mod = await import(pathToFileURL(outFile).href)
  const arcade = await import('@arcgis/core/arcade.js')
  const { sa, tc, ax, fsb } = mod

  const fakeLayer = {
    geometryType: 'polygon',
    fields: [
      { name: 'OBJECTID', type: 'oid' },
      { name: 'pop', type: 'double', alias: '人口' },
      { name: 'area', type: 'double', alias: '面积' },
      { name: 'kind', type: 'string', alias: '类型' },
      { name: 'created', type: 'date', alias: '创建时间' },
      { name: 'shape', type: 'geometry' },
    ],
    load: async () => {},
    queries: [],
    async queryFeatures(q) {
      this.queries.push(q)
      const n = 60
      const features = Array.from({ length: n }, (_, i) => ({
        attributes: {
          OBJECTID: i + 1,
          pop: (i + 1) * 10,
          area: 5,
          kind: i % 3 === 0 ? '甲' : i % 3 === 1 ? '乙' : '丙',
          created: 1700000000000 + i * 86400000,
        },
      }))
      return { features }
    },
  }

  await check('P2-1 listLineMappingFields 放开 date（kind=numeric/categorical/date、保留 numeric 布尔，date 直方图不走数值）', () => {
    const list = mod.listLineMappingFields(fakeLayer)
    assert.deepEqual(list.map(f => f.name), ['pop', 'area', 'kind', 'created'])
    assert.deepEqual(list.map(f => f.kind), ['numeric', 'numeric', 'categorical', 'date'])
    assert.deepEqual(list.map(f => f.numeric), [true, true, false, false])
    assert.equal(mod.fieldKindOf(fakeLayer, 'created'), 'categorical', 'fieldKindOf 对 date 仍归 categorical 避免时间戳直方图')
    assert.equal(mod.fieldMappingKindOf(fakeLayer, 'created'), 'date')
    assert.equal(mod.fieldMappingKindOf(fakeLayer, 'pop'), 'numeric')
  })

  await check('P2-2 smartSampleCacheKey 含 valueExpression 且向后兼容旧三段 key', () => {
    assert.equal(mod.smartSampleCacheKey('L1', 'pop', 'area'), 'L1:pop:area')
    assert.equal(mod.smartSampleCacheKey('L1', 'pop', undefined), 'L1:pop:')
    const k1 = mod.smartSampleCacheKey('L1', '', undefined, '$feature.pop / $feature.area')
    const k2 = mod.smartSampleCacheKey('L1', '', undefined, '$feature.pop')
    assert.notEqual(k1, k2)
    assert.ok(k1.includes('expr:'), '表达式 key 含 expr: 前缀隔离')
  })

  await check('P2-4 recommendTemplates 推荐矩阵：0/1/2/3 属性 × 点线面类型与顺序、旧 id 与高亮兼容', () => {
    const ids = (g, attrs) => tc.recommendTemplates(g, attrs).map(c => c.id)
    assert.deepEqual(ids('point', []), ['location', 'heatmap'])
    assert.deepEqual(ids('line', []), ['location'])
    assert.deepEqual(ids('polygon', []), ['location'])
    assert.deepEqual(ids('point', ['numeric']), ['color', 'size', 'location', 'unique'])
    assert.deepEqual(ids('line', ['numeric']), ['color', 'size', 'location', 'unique'])
    assert.deepEqual(ids('polygon', ['numeric']), ['color', 'location', 'unique'])
    assert.ok(ids('point', ['numeric']).every(id => id !== 'dot-density'), '数值型推荐去掉点密度')
    assert.deepEqual(ids('point', ['categorical']), ['unique', 'location'])
    assert.deepEqual(ids('polygon', ['date']), ['unique', 'location'])
    assert.deepEqual(ids('line', ['date']), ['unique', 'location'])
    assert.deepEqual(ids('point', ['numeric', 'numeric']), ['color-size', 'color', 'size', 'location'])
    assert.equal(ids('polygon', ['numeric', 'numeric'])[0], 'color-size')
    assert.deepEqual(ids('point', ['categorical', 'numeric']), ['unique-size', 'unique', 'location'])
    assert.deepEqual(ids('point', ['date', 'numeric']), ['unique-size', 'unique', 'location'])
    assert.deepEqual(ids('point', ['numeric', 'categorical']), ['unique', 'location'])
    const three = tc.recommendTemplates('point', ['numeric', 'numeric', 'categorical']).map(c => c.id)
    assert.ok(three.includes('color-size'), '3 属性沿用前 2 个属性推荐')
    assert.equal(new Set(three).size, three.length, '模板 id 不重复')
    assert.equal(tc.defaultTemplateForAttributes('point', ['numeric', 'numeric']), 'color-size')
    assert.equal(tc.defaultTemplateForAttributes('polygon', ['categorical']), 'unique')
  })

  await check('P2-4 buildDotDensitySpec / validateDotDensityParams：field 与 fields 二选一、dotValue/dotSize 边界', () => {
    const s1 = tc.buildDotDensitySpec({ field: 'pop', color: '#112233', dotValue: 100, dotSize: 3 })
    assert.deepEqual(s1, { type: 'dot-density', field: 'pop', color: '#112233', dotValue: 100, dotSize: 3 })
    const s2 = tc.buildDotDensitySpec({ fields: [{ field: 'pop', color: '#ff0000' }, { field: 'area' }], dotValue: 5, dotSize: 2 })
    assert.equal(s2.fields.length, 2)
    assert.equal(s2.fields[1].color, tc.DOT_PALETTE[1], '多字段未给色时按色板补齐')
    assert.throws(() => tc.buildDotDensitySpec({ field: 'pop', fields: [{ field: 'area' }] }), /二选一/)
    assert.throws(() => tc.buildDotDensitySpec({}), /field/)
    assert.throws(() => tc.buildDotDensitySpec({ field: 'pop', dotValue: 0 }), /dotValue/)
    assert.throws(() => tc.buildDotDensitySpec({ field: 'pop', dotSize: 0 }), /dotSize/)
    assert.throws(() => tc.buildDotDensitySpec({ field: 'pop', dotSize: 11 }), /dotSize/)
  })

  await check('P2-2/P2-4 computeSmartSpecFromSample：valueExpression 与 field 二选一、color-size/unique-size SizeVariable 与 dot-density', () => {
    const expr = '$feature.pop / $feature.area'
    const uvExpr = sa.computeSmartSpecFromSample({ geometry: 'line', valueExpression: expr, rawValues: [1, 2, 3, 4], params: { valueExpression: expr, template: 'color', classes: 2, method: 'equal-interval' } })
    assert.equal(uvExpr.type, 'class-breaks')
    assert.equal(uvExpr.valueExpression, expr)
    assert.ok(!('field' in uvExpr), '表达式渲染器 spec 绝不携带 field 键')
    assert.ok(!('normalizationField' in uvExpr) || !uvExpr.normalizationField, '表达式不携带 normalizationField')

    const uvField = sa.computeSmartSpecFromSample({ geometry: 'line', field: 'pop', rawValues: [1, 2, 3, 4], params: { field: 'pop', template: 'color', classes: 2, method: 'equal-interval' } })
    assert.equal(uvField.field, 'pop')
    assert.ok(!('valueExpression' in uvField), '字段模式不携带 valueExpression 键')

    const catExpr = sa.computeSmartSpecFromSample({ geometry: 'point', valueExpression: 'IIf($feature.pop > 100, "高", "低")', rawValues: ['高', '低', '高'], params: { valueExpression: 'IIf($feature.pop > 100, "高", "低")', template: 'unique' } })
    assert.equal(catExpr.type, 'unique-value')
    assert.equal(catExpr.valueExpression, 'IIf($feature.pop > 100, "高", "低")')
    assert.ok(!('field' in catExpr))

    const cs = sa.computeSmartSpecFromSample({
      geometry: 'point', field: 'pop', rawValues: [10, 20, 30, 40],
      params: { template: 'color-size', field: 'pop', secondaryField: 'area', sizeRange: [4, 30], secondarySamples: [100, 200, 300, 400], classes: 2, method: 'equal-interval' },
    })
    assert.equal(cs.type, 'class-breaks')
    assert.equal(cs.secondaryField, 'area')
    assert.deepEqual(cs.sizeRange, [4, 30])
    assert.equal(cs.sizeMinValue, 100)
    assert.equal(cs.sizeMaxValue, 400)
    assert.equal(cs.visualVariables?.size?.field, 'area')
    assert.equal(cs.visualVariables?.size?.minValue, 100)
    assert.equal(cs.visualVariables?.size?.maxValue, 400)

    const us = sa.computeSmartSpecFromSample({
      geometry: 'line', field: 'kind', rawValues: ['甲', '乙', '甲'],
      params: { template: 'unique-size', field: 'kind', secondaryField: 'pop', sizeRange: [2, 12], secondarySamples: [10, 50] },
    })
    assert.equal(us.type, 'unique-value')
    assert.equal(us.visualVariables?.size?.field, 'pop')

    const polyCS = sa.computeSmartSpecFromSample({
      geometry: 'polygon', field: 'pop', rawValues: [10, 20, 30],
      params: { template: 'color-size', field: 'pop', secondaryField: 'area', sizeRange: [2, 12], classes: 2, method: 'equal-interval' },
    })
    assert.equal(polyCS.type, 'class-breaks')
    assert.equal(polyCS.visualVariables?.size, undefined, '面图层不缩放面形大小')

    const dd = sa.computeSmartSpecFromSample({ geometry: 'polygon', field: 'pop', rawValues: [], params: { template: 'dot-density', field: 'pop', dotValue: 500, dotSize: 2.5, color: '#ff0000' } })
    assert.deepEqual(dd, { type: 'dot-density', field: 'pop', color: '#ff0000', dotValue: 500, dotSize: 2.5 })

    const directB = fsb.buildFeatureSmartRenderer('polygon', { template: 'dot-density', field: 'pop', dotValue: 500, dotSize: 2.5, color: '#ff0000' }, [])
    assert.deepEqual(dd, directB, '内核与 feature builder 产出 deepEqual')
  })

  await check('P2-2 真实 Arcade 编译与样本求值：A/B、A*100/(A+B)、IIf/Concatenate、语法错误与无效值报错', async () => {
    const exprA = ax.buildExampleExpression('ratio', 'pop', 'area')
    const exprP = ax.buildExampleExpression('percent', 'pop', 'area')
    const exprC = ax.buildExampleExpression('compare', 'pop', 'area')
    assert.equal(exprA, '$feature.pop / $feature.area')
    assert.equal(exprP, '($feature.pop * 100) / ($feature.pop + $feature.area)')
    assert.ok(exprC.includes('$feature.pop'))

    const ratio = await ax.sampleArcadeExpressionValues(fakeLayer, exprA, arcade)
    assert.equal(ratio.values.length, 60)
    assert.equal(ratio.values[0], 2) // pop=10, area=5 → 2
    assert.equal(ratio.numeric.min, 2)

    const pct = await ax.sampleArcadeExpressionValues(fakeLayer, '($feature.pop * 100) / ($feature.pop + $feature.area)', arcade)
    assert.ok(Math.abs(pct.values[0] - (1000 / 15)) < 1e-9)

    const iif = await ax.sampleArcadeExpressionValues(fakeLayer, 'IIf($feature.pop > 250, "大", "小")', arcade)
    assert.equal(iif.values[0], '小')
    assert.equal(iif.values[59], '大')

    const concat = await ax.sampleArcadeExpressionValues(fakeLayer, 'Concatenate($feature.kind, "-", $feature.pop)', arcade)
    assert.ok(String(concat.values[0]).startsWith('甲-'))

    const bad = await ax.testArcadeExpression(fakeLayer, '$feature.pop + (', arcade)
    assert.equal(bad.ok, false)
    assert.ok(bad.error.includes('表达式语法编译失败'), `语法错误含明确中文提示：${bad.error}`)

    const badField = await ax.testArcadeExpression(fakeLayer, '$feature.NOT_EXIST_XYZ + 1', arcade)
    assert.equal(badField.ok, false)

    const okRes = await ax.testArcadeExpression(fakeLayer, 'Round($feature.pop / $feature.area, 2)', arcade)
    assert.equal(okRes.ok, true)
    assert.equal(okRes.sampled, 60)
    assert.equal(okRes.min, 2)
    assert.equal(okRes.max, 120, 'pop 最大 600 / area=5 → 最大比值 120')
    assert.equal(okRes.samples.length, 60)

    // 缺 arcade 运行时明确报错不静默回退 JS eval
    await assert.rejects(() => ax.sampleArcadeExpressionValues(fakeLayer, '$feature.pop', undefined), /Arcade 运行时/)
  })

  await check('P2-2 computeSmartSpecForLayer：互斥校验、真实 Arcade 表达式采样断点、合并 outFields 查询与 stats 扩展', async () => {
    fakeLayer.queries = []
    await assert.rejects(
      () => sa.computeSmartSpecForLayer(fakeLayer, { field: 'pop', valueExpression: '$feature.pop', template: 'color' }, undefined, { arcade }),
      /互斥/,
    )
    await assert.rejects(
      () => sa.computeSmartSpecForLayer(fakeLayer, { template: 'dot-density' }, undefined, { arcade }),
      /点密度模板.*field/,
    )
    await assert.rejects(
      () => sa.computeSmartSpecForLayer(fakeLayer, { template: 'color' }, undefined, { arcade }),
      /缺少字段名/,
    )

    const expr = '$feature.pop * 100 / ($feature.pop + $feature.area)'
    const r1 = await sa.computeSmartSpecForLayer(
      fakeLayer,
      { valueExpression: expr, template: 'color', method: 'quantile', classes: 4 },
      undefined,
      { arcade },
    )
    assert.equal(r1.renderer.type, 'class-breaks')
    assert.equal(r1.renderer.valueExpression, expr)
    assert.ok(!('field' in r1.renderer))
    assert.equal(r1.stats.template, 'color')
    assert.equal(r1.stats.valueExpression, expr)
    assert.equal(r1.stats.breakCount, r1.renderer.classBreakInfos.length)
    assert.equal(r1.stats.breakCount, 4)
    assert.ok(r1.stats.numeric && r1.stats.numeric.max > 60, '表达式样本进入数值断点与统计')

    fakeLayer.queries = []
    const r2 = await sa.computeSmartSpecForLayer(
      fakeLayer,
      { field: 'pop', secondaryField: 'area', template: 'color-size', sizeRange: [2, 20], classes: 3 },
      undefined,
      { arcade },
    )
    assert.equal(r2.renderer.secondaryField, 'area')
    assert.equal(r2.stats.secondaryField, 'area')
    assert.equal(r2.stats.template, 'color-size')
    assert.equal(r2.renderer.sizeMinValue, 5)
    assert.equal(r2.renderer.sizeMaxValue, 5)
    assert.ok(fakeLayer.queries.length >= 1, '产生样本查询')
    for (const q of fakeLayer.queries) {
      assert.ok(q.outFields.includes('pop'), `每条查询 outFields 含主字段 pop（实际 ${JSON.stringify(q.outFields)}）`)
      assert.ok(q.outFields.includes('area'), '合并查询同时含第二字段 area')
    }

    const r3 = await sa.computeSmartSpecForLayer(fakeLayer, { field: 'pop', template: 'dot-density', dotValue: 25, dotSize: 2 }, undefined, { arcade })
    assert.equal(r3.renderer.type, 'dot-density')
    assert.equal(r3.renderer.dotValue, 25)
    assert.equal(r3.stats.method, 'dot-density')
    assert.equal(r3.stats.template, 'dot-density')
    assert.equal(r3.stats.breakCount, 0)

    // 日期字段 unique 模板支持（1 日期默认 unique）
    const r4 = await sa.computeSmartSpecForLayer(fakeLayer, { field: 'created', template: 'unique' }, undefined, { arcade })
    assert.equal(r4.renderer.type, 'unique-value')
    assert.ok(r4.renderer.values.length >= 1)
  })
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nP2 SMART MULTIVAR SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) process.exitCode = 1
else console.log('P2 SMART MULTIVAR TEST PASSED')
