import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = Date.now()
const outFile = path.join(os.tmpdir(), `dsh-p1-fallback-legend-${stamp}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-p1-fallback-legend-entry-${stamp}.ts`)
const posix = p => p.replace(/\\/g, '/')
fs.writeFileSync(entryFile, [
  `export { applyRenderer } from '${posix(path.join(root, 'src/client/map/renderers.ts'))}'`,
  `export * as line from '${posix(path.join(root, 'src/client/map/lineSmartStyle.ts'))}'`,
  `export * as cr from '${posix(path.join(root, 'src/client/map/colorRamps.ts'))}'`,
  `export * as legend from '${posix(path.join(root, 'src/client/map/legendModel.ts'))}'`,
].join('\n') + '\n')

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

function alphaOf(color) {
  return Array.isArray(color) ? color[3] : null
}

try {
  const { applyRenderer, line, cr, legend } = await import(pathToFileURL(outFile).href)

  class MockSymbol { constructor(p) { Object.assign(this, p) } }
  class MockRenderer { constructor(p) { Object.assign(this, p) } }
  const mockArcgis = {
    SimpleRenderer: class extends MockRenderer { constructor(p) { super(p); this.type = 'simple' } },
    UniqueValueRenderer: class extends MockRenderer { constructor(p) { super(p); this.type = 'unique-value' } },
    ClassBreaksRenderer: class extends MockRenderer { constructor(p) { super(p); this.type = 'class-breaks' } },
    SimpleMarkerSymbol: MockSymbol,
    SimpleLineSymbol: MockSymbol,
    SimpleFillSymbol: MockSymbol,
  }

  const values = [
    { value: 'c', color: '#111111', label: '第三类' },
    { value: 'a', color: '#222222', label: '自定义甲' },
    { value: 1, color: '#333333', label: '数值一' },
  ]
  const uvBase = {
    type: 'unique-value',
    field: 'kind',
    values,
    symbol: { marker: 'circle', size: 10, outlineColor: '#000000' },
    opacity: 0.8,
  }

  // 1. unique-value：顺序、label、hiddenValues 过滤、showDefault true/false
  const l1 = { geometryType: 'point', load: async () => {} }
  await applyRenderer(mockArcgis, l1, uvBase)
  assert.deepEqual(l1.renderer.uniqueValueInfos.map(i => i.value), ['c', 'a', 1], 'values 顺序保持 spec 顺序')
  assert.equal(l1.renderer.uniqueValueInfos[1].label, '自定义甲')
  assert.equal(l1.renderer.defaultLabel, '其他')
  assert.ok(l1.renderer.defaultSymbol, '未设置 showDefault 时保留灰色 defaultSymbol')
  assert.equal(alphaOf(l1.renderer.defaultSymbol.color), 0.8, 'defaultOpacity 默认跟随渲染器 opacity')

  const hiddenKey = legend.uniqueValueKey('c')
  const l2 = { geometryType: 'point', load: async () => {} }
  await applyRenderer(mockArcgis, l2, {
    ...uvBase,
    hiddenValues: { [hiddenKey]: true },
    showDefault: true,
    defaultColor: '#123456',
    defaultLabel: '无数据',
    defaultOpacity: 0.5,
    includeDefaultInLegend: false,
  })
  assert.deepEqual(l2.renderer.uniqueValueInfos.map(i => i.value), ['a', 1], 'hiddenValues 项不写入 uniqueValueInfos')
  assert.deepEqual(l2.renderer.defaultSymbol.color, [0x12, 0x34, 0x56, 0.5])
  assert.equal(l2.renderer.defaultLabel, '无数据')

  for (const geometryType of ['point', 'polyline', 'polygon']) {
    const layer = { geometryType, load: async () => {} }
    const spec = geometryType === 'point'
      ? { ...uvBase, showDefault: false }
      : { ...uvBase, symbol: { outlineColor: '#000000' }, showDefault: false }
    await applyRenderer(mockArcgis, layer, spec)
    const sym = layer.renderer.defaultSymbol
    assert.equal(alphaOf(sym.color), 0, `${geometryType} showDefault=false 主体全透明`)
    if (sym.outline) assert.equal(alphaOf(sym.outline.color), 0, `${geometryType} showDefault=false 轮廓全透明`)
  }

  // 2. class-breaks：normalizationField 透传、defaultSymbol / 透明兜底、不伪造 hack 区间
  const cbSpec = {
    type: 'class-breaks',
    field: 'pop',
    normalizationField: 'area',
    classBreakInfos: [
      { min: 0, max: 10, color: '#eeeeee', label: '0–10' },
      { min: 10, max: 20, color: '#333333', label: '10–20' },
    ],
    showDefault: false,
    defaultLabel: '超范围',
  }
  const cbLayer = { geometryType: 'polygon', load: async () => {} }
  await applyRenderer(mockArcgis, cbLayer, cbSpec)
  assert.equal(cbLayer.renderer.normalizationField, 'area')
  assert.equal(cbLayer.renderer.classBreakInfos.length, 2, '不伪造 hack 分级区间')
  assert.equal(cbLayer.renderer.defaultLabel, '超范围')
  assert.equal(alphaOf(cbLayer.renderer.defaultSymbol.color), 0)
  assert.equal(alphaOf(cbLayer.renderer.defaultSymbol.outline.color), 0)

  await applyRenderer(mockArcgis, cbLayer, { ...cbSpec, showDefault: true, defaultColor: '#94a3b8' })
  assert.ok(alphaOf(cbLayer.renderer.defaultSymbol.color) > 0, 'showDefault=true 显示灰色兜底')

  // 3. 真实 ArcGIS SDK 5.2.13 实例验证 Accessor 属性支持
  const { default: RealUVR } = await import('@arcgis/core/renderers/UniqueValueRenderer.js')
  const { default: RealCBR } = await import('@arcgis/core/renderers/ClassBreaksRenderer.js')
  const { default: RealMarker } = await import('@arcgis/core/symbols/SimpleMarkerSymbol.js')
  const { default: RealLine } = await import('@arcgis/core/symbols/SimpleLineSymbol.js')
  const { default: RealFill } = await import('@arcgis/core/symbols/SimpleFillSymbol.js')
  const realArcgis = {
    SimpleRenderer: (await import('@arcgis/core/renderers/SimpleRenderer.js')).default,
    UniqueValueRenderer: RealUVR,
    ClassBreaksRenderer: RealCBR,
    SimpleMarkerSymbol: RealMarker,
    SimpleLineSymbol: RealLine,
    SimpleFillSymbol: RealFill,
  }
  const realLayer = { geometryType: 'point', load: async () => {} }
  await applyRenderer(realArcgis, realLayer, { ...cbSpec, field: 'pop' })
  assert.equal(realLayer.renderer.type, 'class-breaks')
  assert.equal(realLayer.renderer.normalizationField, 'area', '真实 SDK ClassBreaksRenderer.normalizationField 生效')
  assert.equal(realLayer.renderer.defaultLabel, '超范围')
  assert.equal(realLayer.renderer.classBreakInfos.length, 2)
  assert.ok(realLayer.renderer.defaultSymbol, '真实 SDK defaultSymbol 实例存在')
  realLayer.renderer.toJSON?.()

  const realUvLayer = { geometryType: 'point', load: async () => {} }
  await applyRenderer(realArcgis, realUvLayer, { ...uvBase, showDefault: false, hiddenValues: { [hiddenKey]: true } })
  assert.equal(realUvLayer.renderer.uniqueValueInfos.length, 2)
  assert.equal(realUvLayer.renderer.defaultSymbol.color.a, 0, '真实 SDK 透明 defaultSymbol alpha=0')

  // 4. 色带注册表 ≥30、旧 rampId / 色板颜色不变、翻转正确
  assert.ok(cr.COLOR_RAMPS.length >= 30, `色带总数 >=30，实际 ${cr.COLOR_RAMPS.length}`)
  assert.equal(new Set(cr.COLOR_RAMPS.map(r => r.id)).size, cr.COLOR_RAMPS.length, '色带 id 唯一')
  for (const r of cr.COLOR_RAMPS) {
    assert.ok(['sequential', 'diverging', 'qualitative'].includes(r.type))
    assert.ok(Array.isArray(r.tags) && r.colors.length >= 3)
  }
  const legacyExpected = {
    blue: ['#eff6ff', '#93c5fd', '#3b82f6', '#1d4ed8', '#1e3a8a'],
    teal: ['#f0fdfa', '#99f6e4', '#2dd4bf', '#0d9488', '#134e4a'],
    green: ['#f0fdf4', '#bbf7d0', '#4ade80', '#16a34a', '#14532d'],
    yor: ['#fefce8', '#fde047', '#fb923c', '#ef4444', '#7f1d1d'],
    orange: ['#fff7ed', '#fdba74', '#fb923c', '#ea580c', '#7c2d12'],
    purple: ['#faf5ff', '#e9d5ff', '#c084fc', '#9333ea', '#4c1d95'],
    grays: ['#f8fafc', '#cbd5e1', '#94a3b8', '#475569', '#1e293b'],
  }
  for (const [id, colors] of Object.entries(legacyExpected)) assert.deepEqual(cr.getColorRamp(id).colors, colors)
  assert.deepEqual(line.DIVERGING_RAMP_COLORS, ['#2166ac', '#92c5de', '#f7f7f7', '#f4a582', '#b2182b'])
  assert.equal(cr.sampleColorRamp(['#000000', '#ffffff'], 0.5), '#808080')
  assert.deepEqual(cr.sampleRampAtPositions(['#000000', '#ffffff'], [0, 1], true), ['#ffffff', '#000000'])
  assert.ok(cr.listColorRamps({ category: 'colorblind' }).every(r => r.tags.includes('colorblind')))
  assert.ok(cr.listColorRamps({ category: 'dark-bg' }).every(r => r.tags.includes('dark-bg')))
  assert.equal(line.sampleColorRamp(['#000000', '#ffffff'], 5)[2], '#808080', 'lineSmartStyle 旧 sampleColorRamp 签名保持')

  // 5. 图例纯模型：4 类 renderer、hiddenValues、includeDefaultInLegend、标题回退
  assert.equal(legend.legendTitleFor({ legendTitle: '人口分级', title: '图层A' }), '人口分级')
  assert.equal(legend.legendTitleFor({ legendTitle: '  ', title: '图层A' }), '图层A')
  assert.equal(legend.legendTitleFor({ title: '图层A' }), '图层A')
  assert.equal(legend.legendTitleFor({}), '图例')

  const simpleLegend = legend.legendItemsForRenderer({ type: 'simple', color: '#ff0000' }, '道路')
  assert.equal(simpleLegend.length, 1)
  assert.equal(simpleLegend[0].label, '道路')
  assert.equal(simpleLegend[0].color, '#ff0000')

  const uvLegendModel = legend.buildLegendModel({ title: '城市', renderer: { ...uvBase, hiddenValues: { [legend.uniqueValueKey(1)]: true }, defaultLabel: '其它类型' } })
  assert.equal(uvLegendModel.title, '城市')
  assert.deepEqual(uvLegendModel.items.map(i => i.label), ['第三类', '自定义甲', '其它类型'])
  const uvNoDefLegend = legend.legendItemsForRenderer({ ...uvBase, includeDefaultInLegend: false })
  assert.equal(uvNoDefLegend.length, values.length)
  assert.ok(!uvNoDefLegend.some(i => i.isDefault))

  const cbLegend = legend.legendItemsForRenderer({ ...cbSpec, showDefault: true })
  assert.equal(cbLegend.length, 3)
  assert.equal(cbLegend[2].label, '超范围')
  const sizeLegend = legend.legendItemsForRenderer({ type: 'class-breaks', field: 'x', classBreakInfos: [{ min: 0, max: 1, color: '#000', size: 5 }, { min: 1, max: 2, color: '#111', size: 15 }], includeDefaultInLegend: false })
  assert.ok(sizeLegend.every(i => i.shape === 'circle'))

  const hmLegend = legend.buildLegendModel({ legendTitle: '密度', renderer: { type: 'heatmap', colorStops: [{ ratio: 0, color: '#000000' }, { ratio: 1, color: '#ff0000' }] } })
  assert.ok(hmLegend.gradient.includes('linear-gradient'))
  assert.equal(hmLegend.minLabel, '低')
  assert.equal(hmLegend.maxLabel, '高')

  // Round 1 回归：hiddenValues 仅按 uniqueValueKey 精确匹配，数值 1 不影响字符串 '1'，布尔与含引号字符串不误伤
  const typedHidden = { [legend.uniqueValueKey(1)]: true }
  assert.equal(legend.isUniqueValueHidden(typedHidden, 1), true)
  assert.equal(legend.isUniqueValueHidden(typedHidden, '1'), false)
  assert.equal(legend.isUniqueValueHidden(typedHidden, true), false)
  const typedSpec = {
    type: 'unique-value',
    field: 'k',
    values: [
      { value: 1, color: '#111111', label: '数值一' },
      { value: '1', color: '#222222', label: '字符串一' },
      { value: true, color: '#333333', label: '真' },
      { value: 'a"b', color: '#444444', label: '引号' },
    ],
    symbol: { marker: 'circle', size: 8 },
    hiddenValues: typedHidden,
    showDefault: true,
  }
  class R1MockRenderer { constructor(p) { Object.assign(this, p) } }
  class R1MockSym { constructor(p) { Object.assign(this, p) } }
  const typedLayer = { geometryType: 'point', load: async () => {} }
  await applyRenderer({
    SimpleRenderer: R1MockRenderer, UniqueValueRenderer: R1MockRenderer, ClassBreaksRenderer: R1MockRenderer,
    SimpleMarkerSymbol: R1MockSym, SimpleLineSymbol: R1MockSym, SimpleFillSymbol: R1MockSym,
  }, typedLayer, typedSpec)
  assert.deepEqual(typedLayer.renderer.uniqueValueInfos.map(i => i.value), ['1', true, 'a"b'], '渲染器只剔除数值 1，字符串 1/布尔/引号串均保留')
  assert.deepEqual(legend.legendItemsForRenderer(typedSpec).slice(0, -1).map(i => i.label), ['字符串一', '真', '引号'])
  const cbSizeDefLegend = legend.legendItemsForRenderer({ type: 'class-breaks', field: 'x', classBreakInfos: [{ min: 0, max: 1, color: '#000', size: 8 }] })
  assert.equal(cbSizeDefLegend.at(-1).shape, 'circle', '大小分级兜底图例行 shape 与类行一致为 circle')
  const cbWidthDefLegend = legend.legendItemsForRenderer({ type: 'class-breaks', field: 'x', symbol: { width: 3 }, classBreakInfos: [{ min: 0, max: 1, width: 3 }] })
  assert.equal(cbWidthDefLegend.at(-1).shape, 'line', '线宽分级兜底图例行 shape 与类行一致为 line')
  console.log('DEFAULT FALLBACK & LEGEND TEST PASSED')
} finally {
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
}
