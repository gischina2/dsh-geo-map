import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = Date.now()
const outFile = path.join(os.tmpdir(), `dsh-cim-selection-${stamp}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-cim-selection-entry-${stamp}.ts`)
const toPosix = p => p.replace(/\\/g, '/')
fs.writeFileSync(
  entryFile,
  [
    `export * from '${toPosix(path.join(root, 'src/client/map/cimSymbolSelection'))}'`,
    `export { applyRenderer } from '${toPosix(path.join(root, 'src/client/map/renderers'))}'`,
    `export { buildFeatureSmartRenderer, inferFeatureSmartParams } from '${toPosix(path.join(root, 'src/client/map/featureSmartStyle'))}'`,
    `export { inferLineSmartParams } from '${toPosix(path.join(root, 'src/client/map/lineSmartStyle'))}'`,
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

// 模拟真实多色 POI 图标：橙色圆底 + 白色餐具描边（白描边不能被 flatColor 或轮廓色覆盖掉）
const pointCimJson = {
  type: 'CIMPointSymbol',
  symbolLayers: [
    {
      type: 'CIMVectorMarker',
      enable: true,
      size: 18,
      markerGraphics: [
        {
          type: 'CIMMarkerGraphic',
          symbol: {
            type: 'CIMPolygonSymbol',
            symbolLayers: [{ type: 'CIMSolidFill', enable: true, color: [230, 81, 0, 255] }],
          },
        },
        {
          type: 'CIMMarkerGraphic',
          symbol: {
            type: 'CIMLineSymbol',
            symbolLayers: [{ type: 'CIMSolidStroke', enable: true, width: 0.85, color: [255, 255, 255, 255] }],
          },
        },
      ],
    },
  ],
}
const lineCimJson = {
  type: 'CIMLineSymbol',
  symbolLayers: [{ type: 'CIMSolidStroke', enable: true, width: 3, color: [29, 78, 216, 255] }],
}

const jsonByUrl = {
  'https://assets.local/symbols/cim/point/food.json': pointCimJson,
  'https://assets.local/symbols/cim/line/arrow.json': lineCimJson,
}
const originalFetch = globalThis.fetch
globalThis.fetch = async url => {
  const body = jsonByUrl[String(url)]
  return {
    ok: Boolean(body),
    json: async () => JSON.parse(JSON.stringify(body ?? {})),
  }
}

function findColorLayers(node, type, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.type === type && Array.isArray(node.color)) out.push(node)
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') findColorLayers(value, type, out)
  }
  return out
}

try {
  const mod = await import(pathToFileURL(outFile).href)
  const {
    buildRendererWithCimSelection,
    patchCimLocationRenderer,
    applyRenderer,
    buildFeatureSmartRenderer,
    inferFeatureSmartParams,
    inferLineSmartParams,
  } = mod

  const pointEntry = {
    id: 'poi-restaurant',
    title: '餐饮',
    group: 'point-poi',
    geometry: 'point',
    src: 'cim/point/food.json',
    fillColor: '#e65100',
    strokeColor: '#ffffff',
    markerSize: 18,
  }
  const lineEntry = {
    id: 'line-arrow',
    title: '箭头线',
    group: 'line-arrows',
    geometry: 'line',
    src: 'cim/line/arrow.json',
    strokeColor: '#1d4ed8',
    outlineWidth: 3,
  }

  // 1. 从智能制图 location（默认 size=10、outline=#0f172a、color=#0f766e）切换到符号库新符号
  const locSpec = buildFeatureSmartRenderer(
    'point',
    { template: 'location', color: '#0f766e', baseSize: 10, marker: 'circle', outlineColor: '#0f172a', outlineWidth: 1 },
    [],
  )
  const chosenPoint = buildRendererWithCimSelection(pointEntry, locSpec, 'point')
  assert.equal(chosenPoint.type, 'simple')
  assert.equal(chosenPoint.symbol?.cimRef?.src, 'cim/point/food.json')
  assert.equal(chosenPoint.symbol?.cimColors, undefined, '新选 CIM 不应残留旧颜色覆盖')
  assert.equal(chosenPoint.symbol?.outlineColor, undefined, '新选 CIM 不应携带旧内置轮廓色')
  assert.equal(chosenPoint.symbol?.size, 18, '回显尺寸应取符号自身 markerSize 而非旧 10px')

  class SimpleLineSymbol { constructor(p) { Object.assign(this, p); this.type = 'simple-line' } }
  class SimpleFillSymbol { constructor(p) { Object.assign(this, p); this.type = 'simple-fill' } }
  class SimpleMarkerSymbol { constructor(p) { Object.assign(this, p); this.type = 'simple-marker' } }
  class SimpleRenderer { constructor(p) { Object.assign(this, p); this.type = 'simple' } }
  class UniqueValueRenderer { constructor(p) { Object.assign(this, p); this.type = 'unique-value' } }
  class ClassBreaksRenderer { constructor(p) { Object.assign(this, p); this.type = 'class-breaks' } }
  const mockArcgis = {
    SimpleLineSymbol,
    SimpleFillSymbol,
    SimpleMarkerSymbol,
    SimpleRenderer,
    UniqueValueRenderer,
    ClassBreaksRenderer,
    CIMSymbol: { fromJSON: json => ({ type: 'cim', data: json.symbol }) },
  }

  // 2. 地图实际 applyRenderer：应用所选 CIM 且保持原生配色/尺寸（不变成单色圆点，也不回退成内置圆点）
  const pointLayer = { geometryType: 'point', load: async () => {} }
  await applyRenderer(mockArcgis, pointLayer, chosenPoint, 'https://assets.local')
  assert.equal(pointLayer.renderer.type, 'simple')
  assert.equal(pointLayer.renderer.symbol.type, 'cim', '地图必须使用 CIM 符号而非内置圆点')
  let cimBare = pointLayer.renderer.symbol.data
  assert.equal(cimBare.symbolLayers[0].size, 18)
  assert.deepEqual(findColorLayers(cimBare, 'CIMSolidFill')[0].color, [230, 81, 0, 255], '橙色圆底保持原生色')
  assert.deepEqual(findColorLayers(cimBare, 'CIMSolidStroke')[0].color, [255, 255, 255, 255], '白色餐具细节不被覆盖')

  // 3. 选完 CIM 后只调样式选项「透明度」：透明度写入各颜色层 alpha（RGB 不变），不依赖 SimpleRenderer.opacity / layer.opacity
  const afterOpacity = patchCimLocationRenderer(chosenPoint, { opacity: 0.6 }, 'point')
  assert.equal(afterOpacity.type, 'simple')
  assert.equal(afterOpacity.opacity, 0.6)
  assert.equal(afterOpacity.symbol?.cimColors, undefined, '透明度不得写入或污染 symbol.cimColors')
  await applyRenderer(mockArcgis, pointLayer, afterOpacity, 'https://assets.local')
  assert.equal('opacity' in pointLayer.renderer, false, 'SimpleRenderer 不再设置无效的 opacity 属性')
  assert.equal(pointLayer.opacity, undefined, '不通过覆盖 layer.opacity 实现符号透明度')
  cimBare = pointLayer.renderer.symbol.data
  assert.equal(cimBare.symbolLayers[0].size, 18, '调透明度不应改符号尺寸')
  assert.deepEqual(findColorLayers(cimBare, 'CIMSolidFill')[0].color, [230, 81, 0, 153], '橙色圆底 RGB 不变、alpha 变为 60% (153)')
  assert.deepEqual(findColorLayers(cimBare, 'CIMSolidStroke')[0].color, [255, 255, 255, 153], '白色餐具 RGB 不变、alpha 同步 60%')

  // 4. 样式选项「颜色」与 CIM 细调面板参数互通：颜色主色重着色保留白描边与 alpha；大小写 cimColors.markerSize
  const afterColor = patchCimLocationRenderer(afterOpacity, { color: '#2563eb' }, 'point')
  assert.equal(afterColor.symbol?.cimColors?.color, '#2563eb')
  assert.equal(afterColor.symbol?.cimColors?.alphaScale, undefined, 'alphaScale 只由渲染器内部派生，不写入 cimColors')
  const afterSize = patchCimLocationRenderer(afterColor, { baseSize: 24 }, 'point')
  assert.equal(afterSize.symbol?.cimColors?.markerSize, 24)
  assert.equal(afterSize.symbol?.size, 24)
  await applyRenderer(mockArcgis, pointLayer, afterSize, 'https://assets.local')
  cimBare = pointLayer.renderer.symbol.data
  assert.equal(cimBare.symbolLayers[0].size, 24, '样式选项大小同步到 CIM markerSize')
  assert.deepEqual(findColorLayers(cimBare, 'CIMSolidStroke')[0].color, [255, 255, 255, 153], '主色重着色后白餐具 RGB 不变且透明度保留')
  assert.notDeepEqual(findColorLayers(cimBare, 'CIMSolidFill')[0].color, [230, 81, 0, 255], '主色已更新')
  assert.equal(findColorLayers(cimBare, 'CIMSolidFill')[0].color[3], 153, '改颜色后透明度仍为 0.6')

  // 4b. 透明度恢复 100%（opacity=1）：只把 alpha 还原，不清掉已有 cimColors 颜色/尺寸覆盖
  const opacityReset = patchCimLocationRenderer(afterSize, { opacity: 1 }, 'point')
  await applyRenderer(mockArcgis, pointLayer, opacityReset, 'https://assets.local')
  cimBare = pointLayer.renderer.symbol.data
  assert.equal(cimBare.symbolLayers[0].size, 24, '恢复不透明不应重置 CIM 大小覆盖')
  assert.deepEqual(findColorLayers(cimBare, 'CIMSolidStroke')[0].color, [255, 255, 255, 255], '恢复不透明后白描边 alpha 还原 255')
  assert.notDeepEqual(findColorLayers(cimBare, 'CIMSolidFill')[0].color.slice(0, 3), [230, 81, 0], '恢复不透明后颜色覆盖仍保留')

  // 4c. 与 CIM 细调面板 fillTransparency/strokeTransparency 相乘叠加，而非互相覆盖
  const withPanelTrans = patchCimLocationRenderer(opacityReset, { opacity: 0.8 }, 'point')
  withPanelTrans.symbol.cimColors = { ...withPanelTrans.symbol.cimColors, fillTransparency: 25, strokeTransparency: 50 }
  await applyRenderer(mockArcgis, pointLayer, withPanelTrans, 'https://assets.local')
  const cimPanelT = pointLayer.renderer.symbol.data
  assert.deepEqual(findColorLayers(cimPanelT, 'CIMSolidFill')[0].color.slice(3), [Math.round((255 * 0.75) * 0.8)], '填充透明度 25% 与整体透明度 20% 相乘')
  assert.deepEqual(findColorLayers(cimPanelT, 'CIMSolidStroke')[0].color.slice(3), [Math.round((255 * 0.5) * 0.8)], '描边透明度 50% 与整体透明度 20% 相乘')

  const inferredP = inferFeatureSmartParams('point', afterSize)
  assert.equal(inferredP.template, 'location')
  assert.equal(inferredP.baseSize, 24)
  assert.equal(inferredP.color, '#2563eb')

  // 5. 显式改内置「形状」切回非 CIM 内置符号（不静默无反应，也不残留 cimRef）
  const afterShape = patchCimLocationRenderer(afterSize, { marker: 'diamond' }, 'point')
  assert.equal(afterShape.type, 'simple')
  assert.equal(afterShape.symbol?.cimRef, undefined)
  assert.equal(afterShape.symbol?.marker, 'diamond')
  await applyRenderer(mockArcgis, pointLayer, afterShape, 'https://assets.local')
  assert.equal(pointLayer.renderer.symbol.type, 'simple-marker')
  assert.equal(pointLayer.renderer.symbol.style, 'diamond')

  // 5b. 内置 simple marker / line / polygon 的透明度同样直接作用到颜色 alpha
  await applyRenderer(mockArcgis, pointLayer, { type: 'simple', color: '#ff0000', opacity: 0.5, symbol: { marker: 'circle' } }, 'https://assets.local')
  assert.deepEqual(pointLayer.renderer.symbol.color, [255, 0, 0, 0.5], '内置点符号颜色 alpha 为 0..1 归一化 0.5（非 0..255）')
  assert.ok(pointLayer.renderer.symbol.color[3] >= 0 && pointLayer.renderer.symbol.color[3] <= 1, 'Color 数组第 4 项必须落在 0..1 值域')
  assert.deepEqual(pointLayer.renderer.symbol.outline.color, [15, 23, 42, 0.5], '内置点默认轮廓颜色 alpha 同步为 0.5')
  await applyRenderer(mockArcgis, pointLayer, { type: 'simple', color: '#ff0000', opacity: 0.5, symbol: { marker: 'circle', outlineColor: '#222222' } }, 'https://assets.local')
  assert.deepEqual(pointLayer.renderer.symbol.outline.color, [34, 34, 34, 0.5], '内置点轮廓颜色 alpha 同样为 0..1')
  const polyLayer = { geometryType: 'polygon', load: async () => {} }
  await applyRenderer(mockArcgis, polyLayer, { type: 'simple', color: '#22c55e', opacity: 0.5, symbol: { fill: 'solid', outlineColor: '#111111' } }, 'https://assets.local')
  assert.deepEqual(polyLayer.renderer.symbol.color, [34, 197, 94, 0.425], '内置面填充 alpha 按基准 0.85*opacity 缩放')
  assert.deepEqual(polyLayer.renderer.symbol.outline.color, [17, 17, 17, 0.5], '内置面轮廓颜色 alpha 为 0..1 的 0.5')

  // 6. 线符号：fillColor 为空时仍应用所选 CIM 线符号，原生笔划色保留，线宽同步 strokeWidth
  const lineInit = { type: 'simple', color: '#0f766e', symbol: { width: 2, line: 'solid' } }
  const chosenLine = buildRendererWithCimSelection(lineEntry, lineInit, 'line')
  assert.equal(chosenLine.symbol?.cimRef?.src, 'cim/line/arrow.json')
  assert.equal(chosenLine.symbol?.width, 3)
  const lineLayer = { geometryType: 'polyline', load: async () => {} }
  await applyRenderer(mockArcgis, lineLayer, chosenLine, 'https://assets.local')
  assert.equal(lineLayer.renderer.symbol.type, 'cim', '线图层选符号后地图为 CIMLineSymbol')
  assert.deepEqual(findColorLayers(lineLayer.renderer.symbol.data, 'CIMSolidStroke')[0].color, [29, 78, 216, 255])
  const lineAfterWidth = patchCimLocationRenderer(chosenLine, { baseWidth: 6, opacity: 0.8 }, 'line')
  await applyRenderer(mockArcgis, lineLayer, lineAfterWidth, 'https://assets.local')
  assert.equal(lineLayer.renderer.symbol.data.symbolLayers[0].width, 6)
  assert.deepEqual(findColorLayers(lineLayer.renderer.symbol.data, 'CIMSolidStroke')[0].color, [29, 78, 216, 204], 'CIM 线透明度写入笔划 alpha')
  assert.equal('opacity' in lineLayer.renderer, false)
  await applyRenderer(mockArcgis, lineLayer, { type: 'simple', color: '#0f766e', opacity: 0.8, symbol: { width: 4 } }, 'https://assets.local')
  assert.deepEqual(lineLayer.renderer.symbol.color, [15, 118, 110, 0.8], '内置线符号透明度写入颜色 alpha（0..1 量纲）')
  assert.equal(inferLineSmartParams(lineAfterWidth).baseWidth, 6)

  // 7. 分类/分级模式：替换基础 CIM 符号但保留字段配色与 unifiedColor（不强制把各类改成图标单色）
  const uvRenderer = {
    type: 'unique-value',
    field: 'type',
    values: [{ value: 'A', color: '#111111' }, { value: 'B', color: '#222222' }],
    unifiedColor: undefined,
    symbol: { size: 12, cimColors: { color: '#999999' } },
  }
  const chosenUv = buildRendererWithCimSelection(pointEntry, uvRenderer, 'point')
  assert.equal(chosenUv.type, 'unique-value')
  assert.equal(chosenUv.field, 'type')
  assert.equal(chosenUv.unifiedColor, undefined, '分类模式换符号不应强制开启统一颜色')
  assert.equal(chosenUv.symbol?.cimRef?.src, 'cim/point/food.json')
  assert.equal(chosenUv.symbol?.cimColors, undefined)

  console.log('CIM SYMBOL SELECTION UNIT TEST PASSED')
} finally {
  globalThis.fetch = originalFetch
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
}
