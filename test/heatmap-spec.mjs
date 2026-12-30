import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = Date.now()
const outFile = path.join(os.tmpdir(), `dsh-heatmap-spec-${stamp}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-heatmap-spec-entry-${stamp}.ts`)
const posix = p => p.replace(/\\/g, '/')
fs.writeFileSync(
  entryFile,
  [
    `export * from '${posix(path.join(root, 'src/client/map/heatmapSpec'))}'`,
    `export { buildFeatureSmartRenderer } from '${posix(path.join(root, 'src/client/map/featureSmartStyle'))}'`,
    `export { applyRenderer } from '${posix(path.join(root, 'src/client/map/renderers'))}'`,
    `export { LayerStore } from '${posix(path.join(root, 'src/host/layers'))}'`,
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

const parseAlpha = color => {
  const m = String(color).match(/rgba?\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)/)
  assert.ok(m, `expected rgba color string, got ${color}`)
  return Number(m[1])
}

try {
  const mod = await import(pathToFileURL(outFile).href)
  const { buildHeatmapSpec, HEATMAP_COLOR_RAMPS, buildFeatureSmartRenderer, applyRenderer, LayerStore } = mod

  // 1. 默认热力图 spec 包含完整默认参数与热力色带
  const def = buildHeatmapSpec()
  assert.equal(def.type, 'heatmap')
  assert.equal(def.rampId, 'heat')
  assert.equal(def.radius, 18)
  assert.equal(def.blurRadius, 10)
  assert.equal(def.minDensity, 0)
  assert.equal(def.maxDensity, 0.04)
  assert.equal(def.referenceScale, 0)
  assert.equal(def.opacity, 1)
  assert.ok(def.colorStops.length >= 5, '默认热力色带至少 5 个色标')
  assert.equal(parseAlpha(def.colorStops[0].color), 0, '首个色标 alpha 必须为 0 以露出底图')
  assert.ok(parseAlpha(def.colorStops[def.colorStops.length - 1].color) === 1)

  // 2. 指定参数构造与透明度联动色带 alpha
  const half = buildHeatmapSpec({
    rampId: 'viridis',
    radius: 30,
    blurRadius: 16.67,
    opacity: 0.5,
    legendOptions: { title: '人口密度', minLabel: '稀疏', maxLabel: '密集' },
  })
  assert.equal(half.rampId, 'viridis')
  assert.equal(half.radius, 30)
  assert.equal(half.opacity, 0.5)
  assert.deepEqual(half.legendOptions, { title: '人口密度', minLabel: '稀疏', maxLabel: '密集' })
  assert.equal(parseAlpha(half.colorStops[0].color), 0)
  assert.ok(half.colorStops.slice(1).every(s => Math.abs(parseAlpha(s.color) - 0.5) < 1e-4), '色标 alpha 应随 opacity=0.5 变化')

  const low = buildHeatmapSpec({ opacity: 0.2 })
  assert.ok(Math.abs(parseAlpha(low.colorStops[1].color) - 0.2) < 1e-4)
  assert.ok(parseAlpha(low.colorStops[1].color) < parseAlpha(half.colorStops[1].color), '不同 opacity 色带 alpha 必须不同')
  // 仅改 radius 时自动同步 blurRadius（避免 blurRadius setter 覆盖 radius）
  assert.ok(Math.abs(buildHeatmapSpec({ radius: 36 }).blurRadius - 20) < 0.01)

  // 3. 点 builder heatmap 模板
  const viaBuilder = buildFeatureSmartRenderer('point', { template: 'heatmap', rampId: 'plasma', opacity: 0.8 }, [])
  assert.equal(viaBuilder.type, 'heatmap')
  assert.equal(viaBuilder.rampId, 'plasma')
  assert.equal(viaBuilder.opacity, 0.8)

  // 4. applyRenderer 使用真实 SDK HeatmapRenderer 实例并传入正确参数
  const { default: RealHeatmapRenderer } = await import('@arcgis/core/renderers/HeatmapRenderer.js')
  const layer = { geometryType: 'point', load: async () => {} }
  await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, {
    type: 'heatmap',
    opacity: 0.5,
    radius: 24,
    minDensity: 0,
    maxDensity: 0.08,
    referenceScale: 0,
    legendOptions: { minLabel: '少', maxLabel: '多' },
  })
  assert.ok(layer.renderer instanceof RealHeatmapRenderer, 'layer.renderer 必须是真实 HeatmapRenderer 实例')
  assert.equal(layer.renderer.field, null, '无映射字段时不强制写 field')
  assert.equal(layer.renderer.radius, 24)
  assert.ok(Math.abs(layer.renderer.maxDensity - 0.08) < 1e-6)
  assert.equal(layer.renderer.legendOptions.minLabel, '少')
  assert.equal(layer.renderer.legendOptions.maxLabel, '多')
  assert.equal(layer.renderer.colorStops[0].color.a, 0)
  assert.ok(Math.abs(layer.renderer.colorStops[1].color.a - 0.5) < 1e-4, '真实 HeatmapRenderer colorStops alpha 反映 opacity')

  // 带 field 与 blurRadius 时经运行时 setter 正常生效
  await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, {
    type: 'heatmap',
    field: 'pop',
    radius: 36,
    blurRadius: 20,
    opacity: 1,
  })
  assert.equal(layer.renderer.field, 'pop')
  assert.ok(Math.abs(layer.renderer.radius - 36) < 0.01, 'blurRadius=20 对应 radius≈36')

  // 回归（QA Round 1 Bug 1）：同时给非一致 radius/blurRadius 时显式 radius 不被 blurRadius setter 覆盖
  await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, { type: 'heatmap', radius: 30, blurRadius: 20 })
  assert.equal(layer.renderer.radius, 30, '显式 radius=30 优先，不能被 blurRadius=20 setter 改为 36')
  await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, buildHeatmapSpec({ radius: 30, blurRadius: 20 }))
  assert.equal(layer.renderer.radius, 30, '经 buildHeatmapSpec 构造的 radius:30/blurRadius:20 仍保持 radius=30')
  await applyRenderer({ HeatmapRenderer: RealHeatmapRenderer }, layer, { type: 'heatmap', blurRadius: 20 })
  assert.ok(Math.abs(layer.renderer.radius - 36) < 0.01 && Math.abs(layer.renderer.blurRadius - 20) < 0.01, '仅给 blurRadius 时可正常反推应用')

  // 非点图层写 heatmap spec 回退 SimpleRenderer（mock 简化验证不报错）
  class MockSimpleRenderer { constructor(p) { Object.assign(this, p); this.type = 'simple' } }
  class MockSimpleMarkerSymbol { constructor(p) { Object.assign(this, p) } }
  class MockSimpleLineSymbol { constructor(p) { Object.assign(this, p) } }
  const lineLayer = { geometryType: 'polyline', load: async () => {} }
  await applyRenderer(
    { SimpleRenderer: MockSimpleRenderer, SimpleMarkerSymbol: MockSimpleMarkerSymbol, SimpleLineSymbol: MockSimpleLineSymbol },
    lineLayer,
    { type: 'heatmap' },
  )
  assert.equal(lineLayer.renderer.type, 'simple')

  // 5. 持久化：LayerStore 不丢弃 heatmap 新增可选字段与 descriptor.opacity
  const storeFile = path.join(os.tmpdir(), `dsh-heatmap-layers-${stamp}.json`)
  const savedSpec = buildHeatmapSpec({
    rampId: 'ylgnbu',
    radius: 28,
    opacity: 0.65,
    legendOptions: { minLabel: '低密', maxLabel: '高密' },
  })
  try {
    const store = new LayerStore(storeFile)
    await store.save(
      [
        {
          id: 'hm-1',
          sourceType: 'geojson',
          ref: { kind: 'url', url: 'https://example.com/a.geojson' },
          opacity: 0.4,
          renderer: savedSpec,
        },
      ],
      'session-hm',
    )
    const freshStore = new LayerStore(storeFile)
    const loaded = await freshStore.read('session-hm')
    assert.equal(loaded.length, 1)
    assert.deepEqual(loaded[0].renderer, savedSpec, '刷新会话后 heatmap 全部参数与色带完整恢复')
    assert.equal(loaded[0].opacity, 0.4, 'layer.opacity 持久化恢复')
  } finally {
    fs.rmSync(storeFile, { force: true })
  }

  // 6. vendor / ArcgisModule / 死契约清理静态检查
  const vendorSrc = fs.readFileSync(path.join(root, 'src/client/vendor/arcgis.ts'), 'utf8')
  assert.ok(vendorSrc.includes("export { default as HeatmapRenderer } from '@arcgis/core/renderers/HeatmapRenderer.js'"))
  const arcgisInterfaceSrc = fs.readFileSync(path.join(root, 'src/client/arcgis.ts'), 'utf8')
  assert.ok(/HeatmapRenderer:\s*any/.test(arcgisInterfaceSrc), 'ArcgisModule 接口需声明 HeatmapRenderer')
  const typesSrc = fs.readFileSync(path.join(root, 'src/shared/types.ts'), 'utf8')
  assert.ok(!typesSrc.includes('rendererJSON'), 'rendererJSON 死字段必须删除')
  assert.ok(HEATMAP_COLOR_RAMPS.length >= 4, '至少提供 4 套热力色带')

  const panelSrc = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
  assert.ok(panelSrc.includes('热点图'), '点图层模板需包含热点图卡片')
  const propsPanelSrc = fs.readFileSync(path.join(root, 'src/client/panel/LayerPropertiesPanel.tsx'), 'utf8')
  assert.ok(!panelSrc.includes('renderLayerAppearanceSection') && !panelSrc.includes('图层外观') && !panelSrc.includes("className: 'dsh-geo-layer-opacity'") && propsPanelSrc.includes('dsh-geo-opacity-slider') && propsPanelSrc.includes('图层透明度'), '已移除图层外观分区与卡片透明度滑条，图层整体透明度由图层属性面板控制')

  console.log('HEATMAP SPEC UNIT TEST PASSED')
} finally {
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
}
