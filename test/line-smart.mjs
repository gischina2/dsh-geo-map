import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outFile = path.join(os.tmpdir(), `dsh-line-smart-${Date.now()}.mjs`)
await build({
  entryPoints: [path.join(root, 'src/client/map/lineSmartStyle.ts')],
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
    computeLineBreaks,
    sampleColorRamp,
    buildLineSmartRenderer,
    inferLineSmartParams,
    clampClasses,
    listLineMappingFields,
    fieldKindOf,
  } = mod

  // 1. 分级方法：等间隔、分位数、自然间断点均覆盖 [min,max] 且区间严格递增
  const vals = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 50, 51, 52, 53]
  for (const method of ['equal-interval', 'quantile', 'natural-breaks']) {
    const breaks = computeLineBreaks(vals, 4, method)
    assert.ok(breaks.length >= 2 && breaks.length <= 4, `${method} class count`)
    assert.equal(breaks[0].min, 0, `${method} min`)
    assert.equal(breaks[breaks.length - 1].max, 53, `${method} max`)
    for (let i = 1; i < breaks.length; i++) {
      assert.ok(breaks[i - 1].max <= breaks[i].min, `${method} non-overlapping`)
      assert.ok(breaks[i - 1].max < breaks[i].max, `${method} strictly increasing`)
    }
  }
  assert.equal(clampClasses(0), 1)
  assert.equal(clampClasses(99), 10)
  assert.equal(computeLineBreaks([], 5, 'natural-breaks').length, 0)
  assert.equal(computeLineBreaks([5, 5, 5], 4, 'equal-interval').length, 1)

  // 2. 色带采样
  const colors = sampleColorRamp(['#000000', '#ffffff'], 5)
  assert.deepEqual(colors, ['#000000', '#404040', '#808080', '#bfbfbf', '#ffffff'])

  const baseSym = { width: 2, line: 'dash' }

  // 3. 位置（单一符号）
  const loc = buildLineSmartRenderer(
    { template: 'location', baseWidth: 3, lineStyle: 'long-dash', color: '#112233', opacity: 0.8 },
    [],
  )
  assert.equal(loc.type, 'simple')
  assert.equal(loc.color, '#112233')
  assert.equal(loc.symbol.line, 'long-dash')
  assert.equal(loc.symbol.width, 3)
  assert.equal(loc.opacity, 0.8)

  // 4. 类型（唯一值符号）：按频数排序、上限 8、valueColors 覆盖与换色板重置
  const uvVals = ['a', 'b', 'a', 'c', 'a', 'b', 'd', 'e', 'f', 'g', 'h', 'i', 'j', null, '']
  const uv = buildLineSmartRenderer(
    { template: 'unique', field: 'fclass', baseWidth: 2.5, paletteId: 'smart', opacity: 0.75 },
    uvVals,
    undefined,
    baseSym,
  )
  assert.equal(uv.type, 'unique-value')
  assert.equal(uv.field, 'fclass')
  assert.equal(uv.values[0].value, 'a')
  assert.equal(uv.values[0].color, '#ef4444')
  assert.ok(uv.values.length <= 500)
  const uvTop8 = buildLineSmartRenderer({ template: 'unique', field: 'fclass', uniqueLimit: 8 }, Array.from({ length: 30 }, (_, i) => `路${i}`))
  assert.equal(uvTop8.values.length, 8)
  assert.equal(uv.opacity, 0.75)
  assert.equal(uv.symbol.width, 2.5)
  assert.equal(uv.symbol.line, 'dash', 'baseSymbol line preserved when params.lineStyle omitted')
  const uvCustom = buildLineSmartRenderer(
    { template: 'unique', field: 'fclass', paletteId: 'smart', valueColors: { a: '#123456' } },
    uvVals,
  )
  assert.equal(uvCustom.values[0].color, '#123456')

  // 5. 计数和数量（颜色）：各级不同色、共用线宽与模式
  const colorSpec = buildLineSmartRenderer(
    { template: 'color', field: 'len', rampId: 'teal', theme: 'high-to-low', classes: 4, method: 'equal-interval', baseWidth: 2, lineStyle: 'solid' },
    [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
  )
  assert.equal(colorSpec.type, 'class-breaks')
  assert.equal(colorSpec.classBreakInfos.length, 4)
  assert.equal(colorSpec.classBreakInfos[0].color.toLowerCase(), '#f0fdfa')
  assert.notEqual(colorSpec.classBreakInfos[0].color, colorSpec.classBreakInfos[3].color)
  assert.ok(colorSpec.classBreakInfos.every(i => i.width === undefined))

  // 6. 计数和数量（大小）：线宽随级单调递增/反转，颜色统一
  const sizeUp = buildLineSmartRenderer(
    { template: 'size', field: 'len', minWidth: 1, maxWidth: 9, classes: 5, method: 'equal-interval', theme: 'high-to-low', color: '#0f766e' },
    [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
  )
  assert.equal(sizeUp.type, 'class-breaks')
  assert.equal(sizeUp.classBreakInfos.length, 5)
  assert.equal(sizeUp.classBreakInfos[0].width, 1)
  assert.equal(sizeUp.classBreakInfos[4].width, 9)
  for (let i = 1; i < sizeUp.classBreakInfos.length; i++) {
    assert.ok(sizeUp.classBreakInfos[i].width > sizeUp.classBreakInfos[i - 1].width)
    assert.equal(sizeUp.classBreakInfos[i].color, '#0f766e')
  }
  const sizeDown = buildLineSmartRenderer(
    { template: 'size', field: 'len', minWidth: 1, maxWidth: 9, classes: 3, method: 'equal-interval', theme: 'low-to-high' },
    [0, 50, 100],
  )
  assert.ok(sizeDown.classBreakInfos[0].width > sizeDown.classBreakInfos[2].width)

  // 7. 回退与回显
  const fallback = buildLineSmartRenderer({ template: 'color', field: 'x', classes: 5 }, ['bad', null])
  assert.equal(fallback.type, 'simple')
  const inferredSize = inferLineSmartParams(sizeUp)
  assert.equal(inferredSize.template, 'size')
  assert.equal(inferredSize.minWidth, 1)
  assert.equal(inferredSize.maxWidth, 9)
  const inferredUv = inferLineSmartParams(uv)
  assert.equal(inferredUv.template, 'unique')
  assert.equal(inferredUv.field, 'fclass')

  const fakeLayer = {
    fields: [
      { name: 'objectid', type: 'oid' },
      { name: 'shape_len', type: 'double', alias: '长度' },
      { name: 'fclass', type: 'string', alias: '类型' },
      { name: 'created', type: 'date' },
    ],
  }
  assert.deepEqual(listLineMappingFields(fakeLayer).map(f => f.name), ['shape_len', 'fclass', 'created'])
  assert.equal(listLineMappingFields(fakeLayer)[2].kind, 'date')
  assert.deepEqual(listLineMappingFields(fakeLayer).map(f => f.type), ['double', 'string', 'date'])
  assert.equal(fieldKindOf(fakeLayer, 'shape_len'), 'numeric')
  assert.equal(fieldKindOf(fakeLayer, 'fclass'), 'categorical')

  console.log('LINE SMART STYLE UNIT TEST PASSED')
} finally {
  fs.rmSync(outFile, { force: true })
}
