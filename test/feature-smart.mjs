import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outFile = path.join(os.tmpdir(), `dsh-feature-smart-${Date.now()}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-feature-smart-entry-${Date.now()}.ts`)
fs.writeFileSync(entryFile, `export * from '${path.join(root, 'src/client/map/featureSmartStyle').replace(/\\/g, '/')}'\nexport * as cr from '${path.join(root, 'src/client/map/colorRamps').replace(/\\/g, '/')}'\nexport { applyRenderer } from '${path.join(root, 'src/client/map/renderers').replace(/\\/g, '/')}'\n`)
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
  const { buildFeatureSmartRenderer, inferFeatureSmartParams } = mod
  const vals = Array.from({ length: 60 }, (_, i) => i)

  // 点：位置模板
  const pLoc = buildFeatureSmartRenderer('point', { template: 'location', baseSize: 14, marker: 'diamond', color: '#112233', outlineColor: '#ffffff', outlineWidth: 2, opacity: 0.7 }, [])
  assert.equal(pLoc.type, 'simple')
  assert.equal(pLoc.color, '#112233')
  assert.equal(pLoc.symbol?.size, 14)
  assert.equal(pLoc.symbol?.marker, 'diamond')
  assert.equal(pLoc.symbol?.outlineColor, '#ffffff')
  assert.equal(pLoc.opacity, 0.7)

  // 点：颜色分级模板
  const pColor = buildFeatureSmartRenderer('point', { template: 'color', field: 'pop', classes: 4, method: 'equal-interval', rampId: 'teal', baseSize: 12 }, vals)
  assert.equal(pColor.type, 'class-breaks')
  assert.equal(pColor.field, 'pop')
  assert.equal(pColor.classBreakInfos.length, 4)
  assert.equal(pColor.classBreakInfos[0].min, 0)
  assert.equal(pColor.classBreakInfos[3].max, 59)
  assert.equal(pColor.symbol?.size, 12)
  assert.ok(pColor.classBreakInfos[0].size === undefined, '颜色分级不应写入 size')

  // 点：大小分级模板（低值小、高值大；theme 反转后相反）
  const pSize = buildFeatureSmartRenderer('point', { template: 'size', field: 'pop', classes: 5, method: 'equal-interval', minSize: 5, maxSize: 30, color: '#ff0000' }, vals)
  assert.equal(pSize.type, 'class-breaks')
  const sizes = pSize.classBreakInfos.map(i => i.size)
  assert.equal(sizes[0], 5)
  assert.equal(sizes[sizes.length - 1], 30)
  assert.ok(sizes.every((s, i) => i === 0 || s > sizes[i - 1]), 'size strictly increasing')
  assert.ok(pSize.classBreakInfos.every(i => i.color === '#ff0000'))
  const pSizeRev = buildFeatureSmartRenderer('point', { template: 'size', field: 'pop', classes: 5, method: 'equal-interval', minSize: 5, maxSize: 30, theme: 'low-to-high' }, vals)
  const sizesRev = pSizeRev.classBreakInfos.map(i => i.size)
  assert.ok(sizesRev[0] > sizesRev[sizesRev.length - 1], 'reversed size direction')

  // 点：唯一值模板（保留基础符号形状，取前 8 高频类）
  const cats = ['A', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']
  const pUniq = buildFeatureSmartRenderer('point', { template: 'unique', field: 'type', paletteId: 'smart', marker: 'triangle', baseSize: 15 }, cats)
  assert.equal(pUniq.type, 'unique-value')
  assert.equal(pUniq.values.length, 9)
  assert.equal(pUniq.values[0].value, 'A')
  assert.equal(pUniq.symbol?.marker, 'triangle')
  assert.equal(pUniq.symbol?.size, 15)
  // 高基数分类字段（如每类仅 1 个要素的行政区划编码）：默认全部着色，不再截断为 8 导致大片灰色
  const pacValues = Array.from({ length: 64 }, (_, i) => String(640104001 + i))
  const gPacAll = buildFeatureSmartRenderer('polygon', { template: 'unique', field: 'PAC' }, pacValues)
  assert.equal(gPacAll.values.length, 64)
  assert.ok(gPacAll.values.every(v => /^#[0-9a-f]{6}$/i.test(v.color)))
  const gPacTop8 = buildFeatureSmartRenderer('polygon', { template: 'unique', field: 'PAC', uniqueLimit: 8 }, pacValues)
  assert.equal(gPacTop8.values.length, 8)
  // 数值型编码保留 number 类型，确保 UniqueValueRenderer 能匹配数值属性
  const gNumCode = buildFeatureSmartRenderer('polygon', { template: 'unique', field: 'code' }, [101, 102, 101])
  assert.equal(gNumCode.values[0].value, 101)
  assert.equal(typeof gNumCode.values[0].value, 'number')

  // 面：location / color / unique，且 size 模板对面回退为 simple
  const gLoc = buildFeatureSmartRenderer('polygon', { template: 'location', color: '#22c55e', fill: 'diagonal', outlineColor: '#111827', outlineWidth: 1.5 }, [])
  assert.equal(gLoc.type, 'simple')
  assert.equal(gLoc.color, '#22c55e')
  assert.equal(gLoc.symbol?.fill, 'diagonal')
  assert.equal(gLoc.symbol?.outlineColor, '#111827')
  assert.equal(gLoc.symbol?.outlineWidth, 1.5)

  const gColor = buildFeatureSmartRenderer('polygon', { template: 'color', field: 'gdp', classes: 6, method: 'quantile', rampId: 'blue', outlineWidth: 1.2 }, vals)
  assert.equal(gColor.type, 'class-breaks')
  assert.equal(gColor.symbol?.outlineWidth, 1.2)
  assert.ok(gColor.classBreakInfos.every(i => i.width === undefined && i.size === undefined))

  const gSizeFallback = buildFeatureSmartRenderer('polygon', { template: 'size', field: 'gdp', color: '#123456' }, vals)
  assert.equal(gSizeFallback.type, 'simple')
  assert.equal(gSizeFallback.color, '#123456')

  const gUniq = buildFeatureSmartRenderer('polygon', { template: 'unique', field: 'landuse', paletteId: 'classic', outlineColor: '#000000' }, ['林地', '草地', '林地', '水域'])
  assert.equal(gUniq.type, 'unique-value')
  assert.equal(gUniq.values.length, 3)
  assert.equal(gUniq.values[0].value, '林地')
  assert.equal(gUniq.symbol?.outlineColor, '#000000')

  // 空样本回退 simple
  assert.equal(buildFeatureSmartRenderer('polygon', { template: 'color', field: 'x' }, []).type, 'simple')
  assert.equal(buildFeatureSmartRenderer('point', { template: 'unique', field: 't' }, [null, '', undefined]).values.length, 0)

  // 参数推断往返
  const inferPSize = inferFeatureSmartParams('point', pSize)
  assert.equal(inferPSize.template, 'size')
  assert.equal(inferPSize.field, 'pop')
  assert.equal(inferPSize.minSize, 5)
  assert.equal(inferPSize.maxSize, 30)
  const inferPColor = inferFeatureSmartParams('point', pColor)
  assert.equal(inferPColor.template, 'color')
  assert.equal(inferPColor.rampId, 'teal')
  const inferGUniq = inferFeatureSmartParams('polygon', gUniq)
  assert.equal(inferGUniq.template, 'unique')
  assert.equal(inferGUniq.field, 'landuse')
  const inferGSizeNotForPolygon = inferFeatureSmartParams('polygon', { type: 'class-breaks', field: 'x', classBreakInfos: [{ min: 0, max: 1, color: '#000000', size: 3 }, { min: 1, max: 2, color: '#ffffff', size: 20 }] })
  assert.equal(inferGSizeNotForPolygon.template, 'color')

  // 用 mock ArcGIS 类验证 applyRenderer 把 GeoRendererSpec 转成正确的 ArcGIS 符号
  const { applyRenderer } = mod
  class SimpleLineSymbol { constructor(p) { Object.assign(this, p); this.type = 'simple-line' } }
  class SimpleFillSymbol { constructor(p) { Object.assign(this, p); this.type = 'simple-fill' } }
  class SimpleMarkerSymbol { constructor(p) { Object.assign(this, p); this.type = 'simple-marker' } }
  class SimpleRenderer { constructor(p) { Object.assign(this, p); this.type = 'simple' } }
  class UniqueValueRenderer { constructor(p) { Object.assign(this, p); this.type = 'unique-value' } }
  class ClassBreaksRenderer { constructor(p) { Object.assign(this, p); this.type = 'class-breaks' } }
  const mockArcgis = { SimpleLineSymbol, SimpleFillSymbol, SimpleMarkerSymbol, SimpleRenderer, UniqueValueRenderer, ClassBreaksRenderer }

  const pointLayer = { geometryType: 'point', load: async () => {} }
  await applyRenderer(mockArcgis, pointLayer, pSize)
  assert.equal(pointLayer.renderer.type, 'class-breaks')
  assert.equal(pointLayer.renderer.field, 'pop')
  assert.deepEqual(pointLayer.renderer.classBreakInfos.map(i => i.symbol.size), pSize.classBreakInfos.map(i => i.size))
  assert.ok(pointLayer.renderer.classBreakInfos.every(i => i.symbol.type === 'simple-marker'))
  assert.deepEqual(
    pointLayer.renderer.classBreakInfos.map(i => [i.minValue, i.maxValue]),
    pSize.classBreakInfos.map(i => [i.min, i.max]),
    'ClassBreakInfoProperties 必须使用 minValue/maxValue',
  )
  assert.ok(!('minValue' in pointLayer.renderer), 'ClassBreaksRenderer 构造参数不应包含只读顶层 minValue')

  const polyLayer = { geometryType: 'polygon', load: async () => {} }
  await applyRenderer(mockArcgis, polyLayer, gLoc)
  assert.equal(polyLayer.renderer.type, 'simple')
  assert.equal(polyLayer.renderer.symbol.type, 'simple-fill')
  assert.deepEqual(polyLayer.renderer.symbol.color, [34, 197, 94, 0.85])
  assert.equal(polyLayer.renderer.symbol.style, 'forward-diagonal')
  assert.equal(polyLayer.renderer.symbol.outline.color, '#111827')
  assert.equal(polyLayer.renderer.symbol.outline.width, 1.5)

  await applyRenderer(mockArcgis, polyLayer, gUniq)
  assert.equal(polyLayer.renderer.type, 'unique-value')
  assert.equal(polyLayer.renderer.uniqueValueInfos.length, 3)
  assert.ok(polyLayer.renderer.uniqueValueInfos.every(i => i.symbol.type === 'simple-fill'))

  // 唯一值配色方案：离散（固定色块循环复用）vs 连续（按类别数等距插值）
  const { uniqueValuePaletteColors } = mod.cr
  const anchors = ['#000000', '#ffffff']
  assert.deepEqual(
    uniqueValuePaletteColors(anchors, 5, 'discrete'),
    ['#000000', '#ffffff', '#000000', '#ffffff', '#000000'],
    '离散方案类别多于色块时从头循环复用',
  )
  const cont = uniqueValuePaletteColors(anchors, 5, 'continuous')
  assert.equal(cont.length, 5)
  assert.equal(cont[0], '#000000')
  assert.equal(cont[4], '#ffffff')
  assert.equal(new Set(cont).size, 5, '连续方案按类别数插值生成不同颜色')
  assert.equal(cont[2], '#808080')
  assert.deepEqual(uniqueValuePaletteColors(anchors, 3, 'continuous', true), ['#ffffff', '#808080', '#000000'], '连续方案支持翻转')

  const manyCats = Array.from({ length: 11 }, (_, i) => `cat-${i}`)
  const discreteRenderer = buildFeatureSmartRenderer(
    'polygon',
    { template: 'unique', field: 'kind', paletteId: 'smart', paletteMode: 'discrete' },
    manyCats,
  )
  assert.equal(discreteRenderer.type, 'unique-value')
  assert.equal(new Set(discreteRenderer.values.map(v => v.color)).size, 8, '离散方案 11 类配 8 色块时产生复用')
  const continuousRenderer = buildFeatureSmartRenderer(
    'polygon',
    { template: 'unique', field: 'kind', paletteId: 'blue', paletteMode: 'continuous' },
    manyCats,
  )
  assert.equal(continuousRenderer.type, 'unique-value')
  assert.equal(new Set(continuousRenderer.values.map(v => v.color)).size, 11, '连续方案 11 类生成 11 个不同颜色')
  assert.equal(continuousRenderer.values[0].color, '#eff6ff')
  assert.equal(continuousRenderer.values[10].color, '#1e3a8a')
  const continuousFallback = buildFeatureSmartRenderer(
    'polygon',
    { template: 'unique', field: 'kind', paletteMode: 'continuous' },
    manyCats,
  )
  assert.equal(continuousFallback.values[0].color, '#eff6ff', '连续模式无 paletteColors 时回退默认顺序色带')

  console.log('FEATURE SMART STYLE UNIT TEST PASSED')
} finally {
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
}
