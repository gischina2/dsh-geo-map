/**
 * QA 独立验收测试（严过关 / software-qa-engineer）——不修改任何 src/ 源码。
 * 覆盖：
 *  - P0-1 面板/工具共享内核一致性（偏态分布、空值/字符串混入、多几何类型、>10000 抽样上限）、
 *    点图层 unique/class-breaks 经 applyRenderer 后符号颜色真实分色、显式 unifiedColor 仍可用；
 *  - P0-2 真实 SDK HeatmapRenderer 实例映射、blurRadius setter 与 radius 关系、离线 bundle 导出；
 *  - P0-4 非 STYLEABLE_COLOR 图层分区门控、descriptor.opacity → layer.opacity 链路与双 opacity 独立持久化。
 *
 * 本文件采用「收集所有失败再统一退出码 1」策略，确保单轮内暴露全部源码问题。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = Date.now()
const outFile = path.join(os.tmpdir(), `dsh-qa-p0-ind-${stamp}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-qa-p0-ind-entry-${stamp}.ts`)
const posix = p => p.replace(/\\/g, '/')
fs.writeFileSync(
  entryFile,
  [
    `export * from '${posix(path.join(root, 'src/client/map/smartApply'))}'`,
    `export { buildLineSmartRenderer } from '${posix(path.join(root, 'src/client/map/lineSmartStyle'))}'`,
    `export { buildFeatureSmartRenderer, inferFeatureSmartParams } from '${posix(path.join(root, 'src/client/map/featureSmartStyle'))}'`,
    `export * from '${posix(path.join(root, 'src/client/map/heatmapSpec'))}'`,
    `export { applyRenderer } from '${posix(path.join(root, 'src/client/map/renderers'))}'`,
    `export { computeSmartStyle, buildSmartRenderer } from '${posix(path.join(root, 'src/client/map/smartStyle'))}'`,
    `export { LayerStore } from '${posix(path.join(root, 'src/host/layers'))}'`,
    `export { SOURCE_TYPES } from '${posix(path.join(root, 'src/shared/types.ts'))}'`,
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

const colorKey = c => JSON.stringify(c)
const rgbaAlpha = color => {
  const m = String(color).match(/rgba?\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)/)
  assert.ok(m, `expected rgba color string, got ${color}`)
  return Number(m[1])
}

try {
  const mod = await import(pathToFileURL(outFile).href)
  const {
    computeSmartSpecFromSample,
    computeSmartSpecForLayer,
    buildLineSmartRenderer,
    buildFeatureSmartRenderer,
    inferFeatureSmartParams,
    buildHeatmapSpec,
    HEATMAP_COLOR_RAMPS,
    applyRenderer,
    computeSmartStyle,
    SOURCE_TYPES,
    LayerStore,
  } = mod

  const { default: RealHeatmapRenderer } = await import('@arcgis/core/renderers/HeatmapRenderer.js')
  const { default: RealTileLayer } = await import('@arcgis/core/layers/TileLayer.js')

  class MockSymbol {
    constructor(props = {}) {
      Object.assign(this, props)
    }
  }
  class MockRenderer {
    constructor(props = {}) {
      Object.assign(this, props)
    }
  }
  const mockArcgis = {
    HeatmapRenderer: RealHeatmapRenderer,
    SimpleRenderer: class extends MockRenderer {
      constructor(p) { super(p); this.type = 'simple' }
    },
    UniqueValueRenderer: class extends MockRenderer {
      constructor(p) { super(p); this.type = 'unique-value' }
    },
    ClassBreaksRenderer: class extends MockRenderer {
      constructor(p) { super(p); this.type = 'class-breaks' }
    },
    SimpleMarkerSymbol: class extends MockSymbol {},
    SimpleLineSymbol: class extends MockSymbol {},
    SimpleFillSymbol: class extends MockSymbol {},
  }

  const panelSrc = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
  const hostSrc = fs.readFileSync(path.join(root, 'src/host/index.ts'), 'utf8')

  // ---------- P0-1 ----------
  await check('P0-1 偏态数值(含 null/undefined/空串) 线图层内核与面板 builder 深度一致', () => {
    const skewed = Array.from({ length: 1500 }, (_, i) => Number((Math.pow(i + 1, 2.6) / 1000).toFixed(3)))
    const dirty = [...skewed, null, undefined, '', NaN]
    const existingSimple = { type: 'simple', color: '#112233', opacity: 0.9 }
    const cases = [
      { template: 'location', field: undefined },
      { template: 'color', field: 'pop', method: 'natural-breaks', classes: 2, rampId: 'teal' },
      { template: 'color', field: 'pop', method: 'equal-interval', classes: 7, rampId: 'purple', theme: 'diverging' },
      { template: 'color', field: 'pop', method: 'quantile', classes: 5, rampId: 'blue', theme: 'low-to-high' },
      { template: 'size', field: 'pop', method: 'quantile', classes: 4, minWidth: 1, maxWidth: 12, color: '#f00' },
      { template: 'unique', field: 'pop', paletteId: 'earth', uniqueLimit: 30 },
    ]
    for (const params of cases) {
      const viaMapPanel = computeSmartSpecFromSample({
        geometry: 'line',
        field: params.field,
        rawValues: dirty,
        params,
        existing: existingSimple,
      })
      const direct = buildLineSmartRenderer(params, dirty, existingSimple)
      assert.deepEqual(viaMapPanel, direct, `polyline ${params.template}/${params.method} 不一致`)
    }
    // geometryType: 'polyline' 同样归一化为 line
    assert.deepEqual(
      computeSmartSpecFromSample({ geometryType: 'polyline', field: 'pop', rawValues: dirty, params: cases[1], existing: existingSimple }),
      buildLineSmartRenderer(cases[1], dirty, existingSimple),
    )
  })

  await check('P0-1 点/面多类别与脏数据下共享内核与 feature builder 深度一致（含 uniqueLimit/500 上限）', () => {
    const manyCats = Array.from({ length: 620 }, (_, i) => (i % 7 === 0 ? null : `类-${i % 130}`))
    const mixedCatNum = ['商业', 10, '住宅', 25, null, '', '工业', 3.14, '商业', undefined, '公园']
    const skewNum = Array.from({ length: 800 }, (_, i) => (i % 19 === 0 ? null : Math.round(Math.exp(i / 180) * 100) / 10))
    const cases = [
      { geometry: 'point', field: 'kind', raw: manyCats, params: { template: 'unique', field: 'kind', paletteId: 'soft', uniqueLimit: 500 } },
      { geometry: 'point', field: 'kind', raw: manyCats, params: { template: 'unique', field: 'kind', paletteId: 'smart', uniqueLimit: 20 } },
      { geometry: 'point', field: 'mix', raw: mixedCatNum, params: { template: 'unique', field: 'mix', valueColors: { 商业: '#ff0000' } } },
      { geometry: 'point', field: 'pop', raw: skewNum, params: { template: 'color', field: 'pop', method: 'quantile', classes: 6, rampId: 'green', opacity: 0.7 } },
      { geometry: 'point', field: 'pop', raw: skewNum, params: { template: 'size', field: 'pop', method: 'equal-interval', classes: 5, minSize: 4, maxSize: 22, marker: 'diamond' } },
      { geometry: 'point', field: 'kind', raw: manyCats, params: { template: 'color', field: 'kind', classes: 4 } },
      { geometry: 'polygon', field: 'pop', raw: skewNum, params: { template: 'color', field: 'pop', method: 'natural-breaks', classes: 3, fill: 'diagonal' } },
      { geometry: 'polygon', field: 'pop', raw: skewNum, params: { template: 'size', field: 'pop', classes: 5 } },
      { geometry: 'polygon', field: 'kind', raw: manyCats, params: { template: 'unique', field: 'kind', uniqueLimit: 0 } },
    ]
    for (const c of cases) {
      const kernel = computeSmartSpecFromSample({ geometry: c.geometry, field: c.field, rawValues: c.raw, params: c.params })
      const direct = buildFeatureSmartRenderer(c.geometry, c.params, c.raw)
      assert.deepEqual(kernel, direct, `${c.geometry} ${c.template ?? c.params.template} 不一致`)
    }
    const capped = computeSmartSpecFromSample({ geometry: 'point', field: 'kind', rawValues: manyCats, params: cases[0].params })
    assert.ok(capped.values.length <= 500, '唯一值安全上限不超过 500')
  })

  await check('P0-1 工具图层入口抽样 10000 且与面板同语义参数产出 renderer 深度一致', async () => {
    const total = 12000
    const values = Array.from({ length: total }, (_, i) => Number((Math.pow(i + 1, 1.9) / 50).toFixed(2)))
    const queries = []
    const layer = {
      geometryType: 'point',
      fields: [
        { name: 'pop', alias: '人口', type: 'double' },
        { name: 'kind', alias: '类型', type: 'string' },
      ],
      load: async () => {},
      queryFeatures: async q => {
        queries.push(q)
        return { features: values.slice(0, q.num).map(v => ({ attributes: { pop: v } })) }
      },
    }
    const toolBreaks = await computeSmartSpecForLayer(layer, { field: 'pop', method: 'class-breaks', classes: 6 })
    assert.equal(queries[0].num, 10000)
    assert.equal(queries[0].returnGeometry, false)
    assert.deepEqual(queries[0].outFields, ['pop'])
    assert.equal(toolBreaks.rawValues.length, 10000)
    assert.equal(toolBreaks.renderer.type, 'class-breaks')
    assert.equal(toolBreaks.renderer.classBreakInfos.length, 6)
    const panelEquivalent = buildFeatureSmartRenderer(
      'point',
      { field: 'pop', template: 'color', classes: 6 },
      toolBreaks.rawValues,
    )
    assert.deepEqual(toolBreaks.renderer, panelEquivalent, '工具 class-breaks 必须与面板 color 模板同算法同抽样')

    const toolQuantile = await computeSmartSpecForLayer(layer, { field: 'pop', template: 'color', method: 'quantile', classes: 4, rampId: 'yor' })
    assert.deepEqual(
      toolQuantile.renderer,
      buildFeatureSmartRenderer('point', { field: 'pop', template: 'color', method: 'quantile', classes: 4, rampId: 'yor' }, toolQuantile.rawValues),
    )
  })

  await check('P0-1 点图层工具 unique/class-breaks 经 applyRenderer 后各类符号颜色真实不同，显式统一色仍有效', async () => {
    const cats = ['甲', '乙', '丙', '丁', '戊']
    const nums = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    const layer = {
      geometryType: 'point',
      fields: [
        { name: 'kind', type: 'string' },
        { name: 'pop', type: 'integer' },
      ],
      load: async () => {},
      queryFeatures: async q => {
        const vals = q.outFields[0] === 'kind' ? cats : nums
        return { features: vals.map(v => ({ attributes: { [q.outFields[0]]: v } })) }
      },
    }
    const uniqueRes = await computeSmartSpecForLayer(layer, { field: 'kind', method: 'unique' })
    assert.ok(!('unifiedColor' in uniqueRes.renderer))
    const uLayer = { geometryType: 'point', load: async () => {} }
    await applyRenderer(mockArcgis, uLayer, uniqueRes.renderer)
    assert.equal(uLayer.renderer.type, 'unique-value')
    const uColors = uLayer.renderer.uniqueValueInfos.map(i => colorKey(i.symbol.color))
    assert.equal(new Set(uColors).size, cats.length, `唯一值各类符号颜色必须全部不同，实际 ${uColors.join(',')}`)

    const breaksRes = await computeSmartSpecForLayer(layer, { field: 'pop', method: 'class-breaks', classes: 5 })
    assert.ok(!('unifiedColor' in breaksRes.renderer))
    const bLayer = { geometryType: 'point', load: async () => {} }
    await applyRenderer(mockArcgis, bLayer, breaksRes.renderer)
    assert.equal(bLayer.renderer.type, 'class-breaks')
    const bColors = bLayer.renderer.classBreakInfos.map(i => colorKey(i.symbol.color))
    assert.equal(new Set(bColors).size, 5, `分级各级符号颜色必须不同，实际 ${bColors.join(',')}`)

    // 用户显式开启统一颜色时，applyRenderer 尊重 unifiedColor
    const explicitUnified = { ...uniqueRes.renderer, unifiedColor: '#0f766e' }
    const sLayer = { geometryType: 'point', load: async () => {} }
    await applyRenderer(mockArcgis, sLayer, explicitUnified)
    const sColors = new Set(sLayer.renderer.uniqueValueInfos.map(i => colorKey(i.symbol.color)))
    assert.equal(sColors.size, 1, '显式设置 unifiedColor 后所有类别必须同色')

    // smartStyle.ts 薄封装委托同一内核
    const compat = await computeSmartStyle(layer, 'kind', { method: 'unique' })
    assert.ok(!('unifiedColor' in compat.renderer))

    // MapPanel 无 unifyPointRenderer / computeSmartStyle 残留，且用户 UI 统一颜色开关保留
    assert.ok(!panelSrc.includes('unifyPointRenderer'), 'MapPanel 不得残留 unifyPointRenderer')
    assert.ok(!panelSrc.includes('computeSmartStyle'), 'MapPanel 不得残留 computeSmartStyle')
    assert.ok(panelSrc.includes('function setUnifiedColor(') && panelSrc.includes('checked: Boolean(unifiedColor)'), 'UI 统一颜色开关必须保留')
  })

  // ---------- P0-2 ----------
  await check('P0-2 离线 vendor 打包产物与接口均包含真实 HeatmapRenderer 导出', () => {
    for (const rel of ['dist/arcgis.js', 'public/vendor/arcgis.js']) {
      const code = fs.readFileSync(path.join(root, rel), 'utf8')
      const lastExport = code.lastIndexOf('export{') >= 0 ? code.lastIndexOf('export{') : code.lastIndexOf('export {')
      assert.ok(lastExport > 0, `${rel} 必须含 ESM export 语句`)
      const exportBlock = code.slice(lastExport)
      assert.ok(/\bas HeatmapRenderer\b|,\s*HeatmapRenderer\s*[,}]/.test(exportBlock), `${rel} 导出键必须包含 HeatmapRenderer`)
      assert.ok(code.includes('esri.renderers.HeatmapRenderer'), `${rel} 必须打包 HeatmapRenderer 实现而非空引用`)
    }
  })

  await check('P0-2 applyRenderer 最小 legacy heatmap spec 不报错且用真实 SDK 默认值', async () => {
    const layer = { geometryType: 'point', load: async () => {} }
    await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, { type: 'heatmap' })
    const r = layer.renderer
    assert.ok(r instanceof RealHeatmapRenderer)
    assert.equal(r.field, null)
    assert.equal(r.radius, 18)
    assert.ok(Math.abs(r.blurRadius - 10) < 1e-6)
    assert.equal(r.minDensity, 0)
    assert.ok(Math.abs(r.maxDensity - 0.04) < 1e-6)
    assert.equal(r.referenceScale, 0)
    assert.equal(r.colorStops[0].color.a, 0, '默认色带首色标透明')
    assert.ok(!('opacity' in r), '不得向 SDK HeatmapRenderer 写入不存在的 opacity 属性')
  })

  await check('P0-2 applyRenderer 完整 heatmap 字段、legendOptions 与两种 colorStops 透明度映射正确', async () => {
    const layer = { geometryType: 'point', load: async () => {} }
    const spec = buildHeatmapSpec({
      field: 'pop',
      rampId: 'plasma',
      radius: 28,
      blurRadius: 15.56,
      minDensity: 0.001,
      maxDensity: 0.09,
      referenceScale: 50000,
      opacity: 0.4,
      legendOptions: { title: '热度', minLabel: '低', maxLabel: '高' },
    })
    await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, spec)
    const r = layer.renderer
    assert.equal(r.field, 'pop')
    assert.ok(Math.abs(r.radius - 28) < 0.01, `radius 期望 28，实际 ${r.radius}`)
    assert.ok(Math.abs(r.blurRadius - 15.56) < 0.02)
    assert.ok(Math.abs(r.minDensity - 0.001) < 1e-6)
    assert.ok(Math.abs(r.maxDensity - 0.09) < 1e-6)
    assert.equal(r.referenceScale, 50000)
    assert.equal(r.legendOptions.title, '热度')
    assert.equal(r.legendOptions.minLabel, '低')
    assert.equal(r.legendOptions.maxLabel, '高')
    assert.equal(r.colorStops[0].color.a, 0)
    for (const s of r.colorStops.slice(1)) {
      assert.ok(Math.abs(s.color.a - 0.4) < 0.01, `rgba 色标 alpha 不应被重复乘算（期望≈0.4，实际 ${s.color.a}）`)
    }

    // 外部 hex 色标按 spec.opacity 补 alpha
    await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, {
      type: 'heatmap',
      opacity: 0.5,
      colorStops: [
        { ratio: 0, color: '#ffffff' },
        { ratio: 1, color: '#ff0000' },
      ],
    })
    assert.equal(layer.renderer.colorStops[0].color.a, 0)
    assert.ok(Math.abs(layer.renderer.colorStops[1].color.a - 0.5) < 1e-6)
  })

  await check('P0-2 高风险：blurRadius setter 会改写 radius，验证 radius:30 + blurRadius:20 时最终 radius 保持 30', async () => {
    // 先证明真实 SDK setter 的物理行为
    const probe = new RealHeatmapRenderer({ radius: 30 })
    probe.blurRadius = 20
    assert.ok(Math.abs(probe.radius - 36) < 0.01, `SDK blurRadius setter 会把 radius 改为 36（实测 ${probe.radius}）`)

    // 一致配对（UI 联动产生）：radius 36 / blur 20 → radius 必须仍是 36
    const layer = { geometryType: 'point', load: async () => {} }
    await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, { type: 'heatmap', radius: 36, blurRadius: 20 })
    assert.ok(Math.abs(layer.renderer.radius - 36) < 0.01)

    // 非一致配对：调用方显式指定 radius=30、blurRadius=20（经 buildHeatmapSpec 与直接 spec 两条路径）
    const built = buildHeatmapSpec({ radius: 30, blurRadius: 20 })
    await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, built)
    assert.ok(
      Math.abs(layer.renderer.radius - 30) < 0.01,
      `经 buildHeatmapSpec 传入 radius:30, blurRadius:20 后 renderer.radius 应保持 30，实际被 blurRadius setter 改写为 ${layer.renderer.radius}`,
    )

    await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, { type: 'heatmap', radius: 30, blurRadius: 20 })
    assert.ok(
      Math.abs(layer.renderer.radius - 30) < 0.01,
      `直接 heatmap spec 传入 radius:30, blurRadius:20 后 renderer.radius 应保持 30，实际被改写为 ${layer.renderer.radius}`,
    )
  })

  await check('P0-2 MapPanel 热力图卡片/样式选项范围合法、提示文案无误导，带 field 热力图 activeTemplate 回退检查', () => {
    assert.ok(panelSrc.includes('data-smart-template') && panelSrc.includes('热点图'), '含热点图卡片')
    assert.ok(panelSrc.includes("activeTemplate === 'heatmap' && item.renderer?.type === 'heatmap'"), '热力图样式选项分支存在')
    assert.ok(!panelSrc.includes('当前为热力图等不支持 CIM 符号的渲染方式'), '旧误导提示已删除')
    // 样式选项滑块范围：radius 4..40、blur 2..60（SDK 实测均合法）
    const radiusRow = panelSrc.slice(panelSrc.indexOf("'hm-radius'"), panelSrc.indexOf("'hm-blur'"))
    const blurRow = panelSrc.slice(panelSrc.indexOf("'hm-blur'"), panelSrc.indexOf("'hm-opacity'"))
    assert.ok(radiusRow.includes('min: 4') && radiusRow.includes('max: 40'), 'radius 滑块范围 4–40')
    assert.ok(blurRow.includes('min: 2') && blurRow.includes('max: 60'), 'blur 滑块范围 2–60')
    assert.ok(panelSrc.includes('HEATMAP_RADIUS_PER_BLUR'), 'radius/blur 联动使用 1.8 系数')

    // 工具支持 template=heatmap + field=pop 生成带权热力图；验证此时 MapPanel 模板列表与 activeTemplate 不会把热力图误判成 location
    const weightedSpec = buildHeatmapSpec({ field: 'pop' })
    const inferred = inferFeatureSmartParams('point', weightedSpec)
    assert.equal(inferred.template, 'heatmap')
    assert.equal(inferred.field, 'pop')
    // 按 MapPanel 当前源码 4131-4143 行规则推演：
    const fieldSelected = Boolean(inferred.field)
    const heatmapLine = panelSrc.split('\n').find(line => line.includes("{ id: 'heatmap' as const")) ?? ''
    const activeTemplateBlock = panelSrc.slice(panelSrc.indexOf('const activeTemplate: FeatureSmartTemplate ='), panelSrc.indexOf('const activeTitle'))
    const guardsActiveHeatmap =
      (heatmapLine.includes("renderer") && heatmapLine.includes("'heatmap'")) ||
      (activeTemplateBlock.includes("renderer?.type === 'heatmap'") || activeTemplateBlock.includes("params.template === 'heatmap'"))
    assert.ok(
      guardsActiveHeatmap || !fieldSelected,
      `带 field 的热力图（params.field='pop'）下 fieldSelected=true 导致热点图卡片不进 templates，activeTemplate 从 'heatmap' 回退为 'location'，` +
        `进而「位置(单一符号)」卡片被误高亮且 onClick 因 t.id===activeTemplate 提前 return 无法点击切回，热力图「样式选项」也被隐藏`,
    )

    // 无字段 UI 路径模板条件：点图层且无字段选中时展示 heatmap
    assert.ok(/geometry === 'point'/.test(heatmapLine), '点图层才展示热点图卡片')
  })

  // ---------- P0-4 ----------
  await check('P0-4 非 STYLEABLE_COLOR 图层不显示符号/CIM/标注分区，图层外观分区已移除，卡片 opacity 链路与持久化真实生效', async () => {
    const styleableMatch = panelSrc.match(/const STYLEABLE_COLOR = new Set\(\[([^\]]*)\]\)/)
    assert.ok(styleableMatch, 'STYLEABLE_COLOR 定义存在')
    const styleable = new Set([...styleableMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]))
    for (const s of styleable) assert.ok(SOURCE_TYPES.includes(s), `${s} 必须在 SOURCE_TYPES 内`)
    const nonStyleable = SOURCE_TYPES.filter(t => !styleable.has(t))
    for (const expected of ['xyz', 'wms', 'wmts', 'mapserver', 'vectortileserver', 'geotiff', 'imageserver', 'tiles3d', 'sceneserver']) {
      assert.ok(nonStyleable.includes(expected), `${expected} 属于非 STYLEABLE_COLOR`)
    }

    const panelFnStart = panelSrc.indexOf('const renderStylePanel = () => {')
    const panelFnEnd = panelSrc.indexOf('const renderBasemapMenu', panelFnStart)
    const panelFn = panelSrc.slice(panelFnStart, panelFnEnd)
    // 「符号与颜色」分区受 STYLEABLE_COLOR 门控；「标注要素」labelable 也含 STYLEABLE_COLOR；图层外观分区已按用户要求移除
    assert.ok(panelFn.includes('STYLEABLE_COLOR.has(item.sourceType)') && panelFn.includes('符号与颜色'))
    const labelableLine = panelSrc.split('\n').find(l => l.includes('const labelable =')) ?? ''
    assert.ok(labelableLine.includes('STYLEABLE_COLOR.has(item.sourceType)'), 'labelable 仅限 STYLEABLE_COLOR，非样式图层不渲染标注分区')
    assert.ok(!panelFn.includes('renderLayerAppearanceSection') && !panelSrc.includes('const renderLayerAppearanceSection ='), '图层外观分区已从样式面板移除')
    const propsPanelSrc = fs.readFileSync(path.join(root, 'src/client/panel/LayerPropertiesPanel.tsx'), 'utf8')
    assert.ok(!panelSrc.includes("className: 'dsh-geo-layer-opacity'") && !panelSrc.includes("className: 'dsh-geo-layer-actions'"), '图层列表卡片不再展示不透明度滑条与功能按钮')
    assert.ok(propsPanelSrc.includes('dsh-geo-opacity-slider') && panelSrc.includes('onOpacityChange: value => updateLayerStyle(item.id, { opacity: value })'), '图层整体不透明度由图层属性面板复用 updateLayerStyle 控制')
    // CSS 中通用范围滑块 .dsh-geo-cim-range 不依赖未定义变量（固定 accent-color，--glb-accent 在局部作用域定义）
    const stylesSrc = fs.readFileSync(path.join(root, 'src/client/panel/styles.ts'), 'utf8')
    const rangeRule = stylesSrc.match(/\.dsh-geo-cim-range\{[^}]*\}/)?.[0] ?? ''
    assert.ok(rangeRule && !rangeRule.includes('var(--glb-accent)'), `.dsh-geo-cim-range 无 --glb-accent 依赖: ${rangeRule}`)

    // 已加载图层 opacity 同步 useEffect 与 buildLayer 构造参数
    assert.ok(panelSrc.includes('entry.layer.opacity = target') && panelSrc.includes('const target = descriptor.opacity ?? 1'), '已加载图层同步 layer.opacity')
    const buildLayerSrc = fs.readFileSync(path.join(root, 'src/client/map/buildLayer.ts'), 'utf8')
    assert.ok(/opacity:\s*d\.opacity/.test(buildLayerSrc) || /opacity:\s*descriptor\.opacity/.test(buildLayerSrc), 'buildLayer 消费 descriptor.opacity')

    // 用真实 ArcGIS TileLayer 验证 opacity 可构造且可动态赋值（非 STYLEABLE_COLOR 代表类型 xyz/tile）
    const tileLayer = new RealTileLayer({ url: 'https://example.invalid/tile/{z}/{y}/{x}', opacity: 0.6 })
    assert.equal(tileLayer.opacity, 0.6)
    tileLayer.opacity = 0.35
    assert.equal(tileLayer.opacity, 0.35)

    // LayerStore 持久化：descriptor.opacity 与 heatmap spec.opacity 互不覆盖且刷新完整恢复
    const storeFile = path.join(os.tmpdir(), `dsh-qa-p0-opacity-${stamp}.json`)
    const hmSpec = buildHeatmapSpec({ opacity: 0.8, radius: 22 })
    try {
      const store = new LayerStore(storeFile)
      await store.save(
        [
          {
            id: 'xyz-hm',
            sourceType: 'xyz',
            ref: { kind: 'url', url: 'https://example.invalid/{z}/{x}/{y}.png' },
            opacity: 0.35,
            renderer: hmSpec,
          },
        ],
        'qa-session-opacity',
      )
      const loaded = await new LayerStore(storeFile).read('qa-session-opacity')
      assert.equal(loaded.length, 1)
      assert.equal(loaded[0].opacity, 0.35)
      assert.equal(loaded[0].renderer.opacity, 0.8)
      assert.deepEqual(loaded[0].renderer, hmSpec)
    } finally {
      fs.rmSync(storeFile, { force: true })
    }
  })

  await check('协议、README 与 host 描述无过时 2..9 / 前 8 类 / rendererJSON 残留', () => {
    const typesSrc = fs.readFileSync(path.join(root, 'src/shared/types.ts'), 'utf8')
    assert.ok(!typesSrc.includes('rendererJSON'))
    for (const f of ['README.md', 'README.zh-CN.md']) {
      const txt = fs.readFileSync(path.join(root, f), 'utf8')
      const line = txt.split('\n').find(l => l.startsWith('| `geo_smart_style`')) ?? ''
      assert.ok(!line.includes('2..9') && !line.includes('前 8') && !line.includes('top-8') && !line.includes('等间距分级，类别字段默认按频次'), `${f} 智能制图说明已更新: ${line}`)
    }
    const descStart = hostSrc.indexOf("name: 'geo_smart_style'")
    const descBlock = hostSrc.slice(descStart, descStart + 3500)
    assert.ok(!descBlock.includes('2..9') && !descBlock.includes('前 8 类'), 'host description 不含旧 2..9 / 前 8 描述')
    assert.ok(descBlock.includes('10000') && descBlock.includes('1..10') && !descBlock.includes('2..7'))
  })
} finally {
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA INDEPENDENT CORE SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length > 0) {
  process.exitCode = 1
} else {
  console.log('QA P0 INDEPENDENT CORE TEST PASSED')
}
