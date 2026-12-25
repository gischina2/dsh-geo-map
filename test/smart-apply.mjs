import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = Date.now()
const outFile = path.join(os.tmpdir(), `dsh-smart-apply-${stamp}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-smart-apply-entry-${stamp}.ts`)
const posix = p => p.replace(/\\/g, '/')
fs.writeFileSync(
  entryFile,
  [
    `export * from '${posix(path.join(root, 'src/client/map/smartApply'))}'`,
    `export { buildFeatureSmartRenderer } from '${posix(path.join(root, 'src/client/map/featureSmartStyle'))}'`,
    `export { buildLineSmartRenderer } from '${posix(path.join(root, 'src/client/map/lineSmartStyle'))}'`,
    `export { computeSmartStyle, buildSmartRenderer } from '${posix(path.join(root, 'src/client/map/smartStyle'))}'`,
  ].join('\n') + '\n',
)

await build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node18'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

try {
  const mod = await import(pathToFileURL(outFile).href)
  const {
    computeSmartSpecFromSample,
    computeSmartSpecForLayer,
    buildFeatureSmartRenderer,
    buildLineSmartRenderer,
    computeSmartStyle,
    buildSmartRenderer,
  } = mod

  const nums = Array.from({ length: 200 }, (_, i) => i + 1)
  const cats = ['商业', '住宅', '工业', '商业', '公园', '住宅', '学校', '商业', '医疗', '住宅']

  function fakePointLayer() {
    const queries = []
    return {
      geometryType: 'point',
      fields: [
        { name: 'pop', alias: '人口', type: 'double' },
        { name: 'kind', alias: '类型', type: 'string' },
      ],
      load: async () => {},
      queryFeatures: async q => {
        queries.push(q)
        const key = q.outFields[0]
        const vals = key === 'pop' ? nums : cats
        return { features: vals.slice(0, q.num ?? vals.length).map(v => ({ attributes: { [key]: v } })) }
      },
      queries,
    }
  }

  // 1. 工具图层入口：点唯一值 / 分级不含 unifiedColor 且颜色真实不同，抽样上限 10000
  const pointLayer = fakePointLayer()
  const toolUnique = await computeSmartSpecForLayer(pointLayer, { field: 'kind', method: 'unique' })
  assert.equal(toolUnique.renderer.type, 'unique-value')
  assert.ok(!('unifiedColor' in toolUnique.renderer), '工具唯一值 spec 不得含 unifiedColor')
  assert.ok(new Set(toolUnique.renderer.values.map(v => v.color)).size > 1, '唯一值各类颜色必须不同')
  assert.equal(pointLayer.queries[0].num, 10000, '抽样上限必须与面板一致为 10000')
  assert.equal(toolUnique.stats.categorical.distinct, 6)
  assert.ok(toolUnique.rawValues.length === cats.length)

  const toolBreaks = await computeSmartSpecForLayer(pointLayer, { field: 'pop', method: 'class-breaks' })
  assert.equal(toolBreaks.renderer.type, 'class-breaks')
  assert.ok(!('unifiedColor' in toolBreaks.renderer), '工具分级 spec 不得含 unifiedColor')
  assert.equal(toolBreaks.renderer.classBreakInfos.length, 5, '默认 5 级')
  assert.ok(new Set(toolBreaks.renderer.classBreakInfos.map(i => i.color)).size > 1, '分级各级颜色必须不同')

  // 纯内核路径同样不注入 unifiedColor
  const pureUnique = computeSmartSpecFromSample({
    geometryType: 'point',
    field: 'kind',
    rawValues: cats,
    params: { method: 'unique' },
  })
  assert.equal(pureUnique.type, 'unique-value')
  assert.ok(!('unifiedColor' in pureUnique))
  assert.ok(new Set(pureUnique.values.map(v => v.color)).size > 1)

  // 2. 共享内核 vs 直接调用面板 builder：同参数产出深度一致
  const lineSamples = nums.concat([3, 3, 7, 42])
  const lineCases = [
    { template: 'location', method: 'natural-breaks', classes: 5 },
    { template: 'color', method: 'natural-breaks', classes: 5, rampId: 'teal' },
    { template: 'color', method: 'equal-interval', classes: 4, rampId: 'yor' },
    { template: 'color', method: 'quantile', classes: 6, rampId: 'purple', theme: 'low-to-high' },
    { template: 'size', method: 'equal-interval', classes: 4, paletteId: 'smart' },
    { template: 'unique', method: 'natural-breaks', classes: 5, paletteId: 'earth' },
  ]
  for (const c of lineCases) {
    const fromKernel = computeSmartSpecFromSample({
      geometryType: 'polyline',
      field: c.template === 'location' ? undefined : 'len',
      rawValues: lineSamples,
      params: { ...c, field: c.template === 'location' ? undefined : 'len' },
    })
    const direct = buildLineSmartRenderer({ ...c, field: c.template === 'location' ? undefined : 'len' }, lineSamples)
    assert.deepEqual(fromKernel, direct, `线模板 ${c.template}/${c.method} 与面板 builder 必须一致`)
  }

  const pointCases = [
    { template: 'location', method: 'natural-breaks', classes: 5, field: undefined },
    { template: 'color', method: 'natural-breaks', classes: 5, rampId: 'purple', field: 'pop' },
    { template: 'color', method: 'quantile', classes: 3, rampId: 'blue', field: 'pop' },
    { template: 'size', method: 'equal-interval', classes: 6, color: '#ef4444', field: 'pop' },
    { template: 'unique', method: 'natural-breaks', classes: 5, paletteId: 'classic', field: 'kind' },
  ]
  for (const c of pointCases) {
    const raw = c.field === 'kind' ? cats : nums
    const params = { template: c.template, method: c.method, classes: c.classes, rampId: c.rampId, paletteId: c.paletteId, color: c.color, field: c.field }
    const fromKernel = computeSmartSpecFromSample({ geometryType: 'point', field: c.field, rawValues: raw, params })
    const direct = buildFeatureSmartRenderer('point', params, raw)
    assert.deepEqual(fromKernel, direct, `点模板 ${c.template} 与面板 builder 必须一致`)
  }

  const polyRaw = cats.concat(nums.slice(0, 20))
  const polyParams = { template: 'color', method: 'quantile', classes: 5, rampId: 'green', field: 'pop' }
  assert.deepEqual(
    computeSmartSpecFromSample({ geometryType: 'polygon', field: 'pop', rawValues: nums, params: polyParams }),
    buildFeatureSmartRenderer('polygon', polyParams, nums),
    '面颜色分级与面板 builder 必须一致',
  )
  void polyRaw

  // 3. 旧 method 参数兼容映射
  const autoNum = computeSmartSpecFromSample({ geometryType: 'point', field: 'pop', rawValues: nums, params: { method: 'auto' } })
  assert.equal(autoNum.type, 'class-breaks')
  const autoCat = computeSmartSpecFromSample({ geometryType: 'point', field: 'kind', rawValues: cats, params: { method: 'auto' } })
  assert.equal(autoCat.type, 'unique-value')
  const legacyUnique = computeSmartSpecFromSample({ geometryType: 'point', field: 'kind', rawValues: cats, params: { method: 'unique' } })
  assert.equal(legacyUnique.type, 'unique-value')
  const legacyBreaks = computeSmartSpecFromSample({
    geometryType: 'point',
    field: 'pop',
    rawValues: nums,
    params: { method: 'class-breaks', classes: 11 },
  })
  assert.equal(legacyBreaks.type, 'class-breaks')
  assert.equal(legacyBreaks.classBreakInfos.length, 10, '共享 builder 分级范围收敛到面板 1..10')

  // 显式 template 优先于旧 method
  const explicitSize = computeSmartSpecFromSample({
    geometryType: 'point',
    field: 'pop',
    rawValues: nums,
    params: { template: 'size', method: 'class-breaks', classes: 4 },
  })
  assert.equal(explicitSize.type, 'class-breaks')
  assert.ok(explicitSize.classBreakInfos[0].size !== undefined, '显式 size 模板优先于旧 class-breaks method')

  // 4. computeSmartStyle 薄封装仍可用且与共享内核一致
  const viaCompat = await computeSmartStyle(fakePointLayer(), 'kind', { method: 'auto' })
  assert.equal(viaCompat.renderer.type, 'unique-value')
  assert.ok(!('unifiedColor' in viaCompat.renderer))
  const viaPureCompat = buildSmartRenderer('pop', nums, { method: 'class-breaks', classes: 3 })
  assert.equal(viaPureCompat.renderer.type, 'class-breaks')
  assert.equal(viaPureCompat.stats.numeric.classes, 3)

  // heatmap 模板经共享入口产出完整 heatmap spec（无需查询字段值）
  const hmLayer = fakePointLayer()
  const hmResult = await computeSmartSpecForLayer(hmLayer, { template: 'heatmap', opacity: 0.6 })
  assert.equal(hmResult.renderer.type, 'heatmap')
  assert.equal(hmLayer.queries.length, 0, '无权重字段热力图无需抽样查询')

  // 源码层面：MapPanel 不再引用 unifyPointRenderer 或分叉的 smartStyle 计算
  const panelSrc = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
  assert.ok(!panelSrc.includes('unifyPointRenderer'), 'MapPanel 中应彻底移除 unifyPointRenderer')
  assert.ok(!panelSrc.includes('computeSmartStyle'), 'MapPanel 不再调用分叉的 computeSmartStyle')

  console.log('SMART APPLY UNIT TEST PASSED')
} finally {
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
}
