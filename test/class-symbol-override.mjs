/**
 * 分类渲染器「单个类别修改样式不影响其他类别」回归测试：
 *  - buildRendererWithCimSelection 带 target：只给目标类别写专属 CIM 引用，共用 symbol 与其他类别不变；
 *  - updateClassSymbol：不可变地写入/清除类别覆盖（唯一值按取值、分级按下标）；
 *  - applyRenderer：类别专属内置符号（填充样式/轮廓颜色/宽度）只作用于该类，其他类继续用共用 symbol；
 *  - legendModel：图例每项跟随类别生效符号。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-class-symbol-'))
const entryFile = path.join(tmpDir, 'entry.ts')
const outFile = path.join(tmpDir, 'mod.mjs')

fs.writeFileSync(entryFile, [
  `export * as cs from '${posix(path.join(root, 'src/client/map/classSymbols.ts'))}'`,
  `export * as lm from '${posix(path.join(root, 'src/client/map/legendModel.ts'))}'`,
  `export { applyRenderer } from '${posix(path.join(root, 'src/client/map/renderers.ts'))}'`,
  `export { buildRendererWithCimSelection } from '${posix(path.join(root, 'src/client/map/cimSymbolSelection.ts'))}'`,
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
  const { cs, lm, applyRenderer, buildRendererWithCimSelection } = mod
  const [
    { default: UniqueValueRenderer },
    { default: ClassBreaksRenderer },
    { default: SimpleFillSymbol },
    { default: SimpleLineSymbol },
    { default: SimpleMarkerSymbol },
  ] = await Promise.all([
    import('@arcgis/core/renderers/UniqueValueRenderer.js'),
    import('@arcgis/core/renderers/ClassBreaksRenderer.js'),
    import('@arcgis/core/symbols/SimpleFillSymbol.js'),
    import('@arcgis/core/symbols/SimpleLineSymbol.js'),
    import('@arcgis/core/symbols/SimpleMarkerSymbol.js'),
  ])
  const arcgis = { UniqueValueRenderer, ClassBreaksRenderer, SimpleFillSymbol, SimpleLineSymbol, SimpleMarkerSymbol }

  const hatchEntry = {
    id: 'poly-hatch-1',
    src: 'cim/polygon/hatch-1.json',
    title: '斜线填充',
    geometry: 'polygon',
    fillColor: '#123456',
    strokeColor: '#654321',
    outlineWidth: 1,
  }

  await check('unique-value：带 target 更换 CIM 符号只写目标类别，共用 symbol 与其他类别不变', () => {
    const sharedSymbol = { fill: 'solid', outlineColor: '#64748b', outlineWidth: 1 }
    const uv = {
      type: 'unique-value',
      field: '省',
      symbol: sharedSymbol,
      values: [
        { value: '山西省', color: '#0f766e' },
        { value: '河北省', color: '#f97316' },
      ],
    }
    const next = buildRendererWithCimSelection(hatchEntry, uv, 'polygon', { kind: 'unique', value: '山西省' })
    assert.deepEqual(next.symbol, sharedSymbol, '图层共用 symbol 必须保持不变')
    assert.deepEqual(next.values[0].symbol, {
      cimRef: { src: 'cim/polygon/hatch-1.json', id: 'poly-hatch-1', title: '斜线填充', geometry: 'polygon' },
    })
    assert.equal(next.values[1].symbol, undefined, '其他类别不得被写入专属符号')
    assert.deepEqual(next.values.map(v => v.color), ['#0f766e', '#f97316'], '各类别颜色保持不变')
    assert.equal(next.field, '省')
    assert.equal(uv.values[0].symbol, undefined, '原对象不可被修改')
    // 再次给另一个类别换符号，只影响该类别，前一个类别的覆盖仍在
    const next2 = buildRendererWithCimSelection(hatchEntry, next, 'polygon', { kind: 'unique', value: '河北省' })
    assert.equal(next2.values[0].symbol.cimRef.id, 'poly-hatch-1')
    assert.equal(next2.values[1].symbol.cimRef.id, 'poly-hatch-1')
    assert.deepEqual(next2.symbol, sharedSymbol)
    // 目标类别不存在（如值列表已重算）时保持原样，绝不回退替换共用 symbol
    const stale = buildRendererWithCimSelection(hatchEntry, uv, 'polygon', { kind: 'unique', value: '已不存在的省' })
    assert.deepEqual(stale.symbol, sharedSymbol)
    assert.equal(stale.values[0].symbol, undefined)
    assert.equal(stale.values[1].symbol, undefined)
  })

  await check('class-breaks：带 target 更换 CIM 符号只写目标分级，共用 symbol 与其他分级不变', () => {
    const sharedSymbol = { fill: 'solid', outlineColor: '#94a3b8', outlineWidth: 0.5 }
    const cb = {
      type: 'class-breaks',
      field: 'value',
      symbol: sharedSymbol,
      classBreakInfos: [
        { min: 0, max: 10, color: '#fee2e2', label: '低' },
        { min: 10, max: 20, color: '#ef4444', label: '高' },
      ],
    }
    const next = buildRendererWithCimSelection(hatchEntry, cb, 'polygon', { kind: 'break', index: 1 })
    assert.deepEqual(next.symbol, sharedSymbol)
    assert.equal(next.classBreakInfos[0].symbol, undefined)
    assert.equal(next.classBreakInfos[1].symbol.cimRef.src, 'cim/polygon/hatch-1.json')
    assert.equal(cb.classBreakInfos[1].symbol, undefined)
  })

  await check('updateClassSymbol：写入/清除类别覆盖均为不可变更新', () => {
    const uv = {
      type: 'unique-value',
      field: '省',
      symbol: { fill: 'solid' },
      values: [
        { value: '山西省', color: '#0f766e' },
        { value: '河北省', color: '#f97316' },
      ],
    }
    const withOverride = cs.updateClassSymbol(uv, { kind: 'unique', value: '山西省' }, (override, shared) => ({
      ...(override ?? shared),
      fill: 'diagonal',
    }))
    assert.deepEqual(withOverride.values[0].symbol, { fill: 'diagonal' })
    assert.equal(withOverride.values[1].symbol, undefined)
    assert.deepEqual(withOverride.symbol, { fill: 'solid' })
    assert.equal(uv.values[0].symbol, undefined)
    const cleared = cs.updateClassSymbol(withOverride, { kind: 'unique', value: '山西省' }, () => undefined)
    assert.equal('symbol' in cleared.values[0], false, '清除覆盖后不再保留 symbol 字段')
    assert.equal(cs.classSymbolOf(cleared, { kind: 'unique', value: '山西省' }).fill, 'solid')
    assert.equal(cs.updateClassSymbol(uv, { kind: 'unique', value: '不存在' }, () => ({ fill: 'cross' })), null)
    assert.equal(cs.updateClassSymbol(uv, { kind: 'break', index: 0 }, () => ({ fill: 'cross' })), null)

    const cb = {
      type: 'class-breaks',
      field: 'v',
      symbol: { fill: 'solid' },
      classBreakInfos: [
        { min: 0, max: 1, color: '#111111' },
        { min: 1, max: 2, color: '#222222' },
      ],
    }
    const cbNext = cs.updateClassSymbol(cb, { kind: 'break', index: 0 }, (o, s) => ({ ...(o ?? s), outlineWidth: 4 }))
    assert.deepEqual(cbNext.classBreakInfos[0].symbol, { fill: 'solid', outlineWidth: 4 })
    assert.equal(cbNext.classBreakInfos[1].symbol, undefined)
    assert.equal(cb.classBreakInfos[0].symbol, undefined)
  })

  await check('applyRenderer：唯一值面图层只让目标类别使用专属填充/轮廓，其余类别沿用共用符号', async () => {
    const layer = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, layer, {
      type: 'unique-value',
      field: '省',
      symbol: { fill: 'solid', outlineColor: '#64748b', outlineWidth: 1 },
      values: [
        { value: '山西省', color: '#0f766e', symbol: { fill: 'diagonal', outlineColor: '#dc2626', outlineWidth: 3 } },
        { value: '河北省', color: '#f97316' },
      ],
    })
    const infos = layer.renderer.uniqueValueInfos
    assert.equal(infos.length, 2)
    assert.equal(infos[0].symbol.style, 'forward-diagonal', '山西省使用自己的斜线填充')
    assert.equal(infos[0].symbol.outline.color.toHex?.() ?? infos[0].symbol.outline.color, '#dc2626')
    assert.equal(infos[0].symbol.outline.width, 3)
    assert.equal(infos[1].symbol.style, 'solid', '河北省仍使用共用实心填充')
    assert.equal(infos[1].symbol.outline.color.toHex?.() ?? infos[1].symbol.outline.color, '#64748b')
    assert.equal(infos[1].symbol.outline.width, 1)
    assert.equal(layer.renderer.defaultSymbol.style, 'solid')
  })

  await check('applyRenderer：分级面图层只让目标分级使用专属符号', async () => {
    const layer = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, layer, {
      type: 'class-breaks',
      field: 'v',
      symbol: { fill: 'solid', outlineWidth: 1, outlineColor: '#64748b' },
      classBreakInfos: [
        { min: 0, max: 1, color: '#fee2e2', label: '低' },
        { min: 1, max: 2, color: '#ef4444', label: '高' },
      ],
    })
    // 重新应用带覆盖的配置，验证单分级覆盖不影响另一分级
    const layer2 = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, layer2, {
      type: 'class-breaks',
      field: 'v',
      symbol: { fill: 'solid', outlineWidth: 1, outlineColor: '#64748b' },
      classBreakInfos: [
        { min: 0, max: 1, color: '#fee2e2', label: '低', symbol: { fill: 'cross', outlineWidth: 4, outlineColor: '#111827' } },
        { min: 1, max: 2, color: '#ef4444', label: '高' },
      ],
    })
    const infos = layer2.renderer.classBreakInfos
    assert.equal(infos[0].symbol.style, 'cross')
    assert.equal(infos[0].symbol.outline.width, 4)
    assert.equal(infos[1].symbol.style, 'solid')
    assert.equal(infos[1].symbol.outline.width, 1)
  })

  await check('legendModel：图例每项跟随类别生效符号的轮廓/大小', () => {
    const uv = {
      type: 'unique-value',
      field: '省',
      symbol: { outlineColor: '#64748b', outlineWidth: 1 },
      values: [
        { value: '山西省', color: '#0f766e', symbol: { outlineColor: '#dc2626', outlineWidth: 3 } },
        { value: '河北省', color: '#f97316' },
      ],
    }
    const items = lm.legendItemsForRenderer(uv)
    assert.equal(items[0].outlineColor, '#dc2626')
    assert.equal(items[1].outlineColor, '#64748b')
    const pointItems = lm.legendItemsForRenderer({
      type: 'unique-value',
      field: '省',
      symbol: { size: 10 },
      values: [
        { value: '山西省', color: '#0f766e', symbol: { size: 28 } },
        { value: '河北省', color: '#f97316' },
      ],
    })
    assert.equal(pointItems[0].size, 28)
    assert.equal(pointItems[1].size, 10)
  })

  const failed = results.filter(r => !r.ok)
  if (failed.length) {
    console.error(`\n${failed.length} check(s) failed`)
    process.exitCode = 1
  } else {
    console.log('CLASS SYMBOL OVERRIDE TESTS PASSED')
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
