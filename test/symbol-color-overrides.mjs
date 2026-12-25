import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = `${Date.now()}-${process.pid}`
const outFile = path.join(os.tmpdir(), `dsh-symbol-color-${stamp}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-symbol-color-entry-${stamp}.ts`)
const toPosix = p => p.replace(/\\/g, '/')

fs.writeFileSync(
  entryFile,
  [
    `export { recolorCim, loadCimSymbol, hasCimStyleOverrides, symbolRootOf } from '${toPosix(path.join(root, 'src/client/map/symbols'))}'`,
    `export { applyRenderer } from '${toPosix(path.join(root, 'src/client/map/renderers'))}'`,
    `export { buildRendererWithCimSelection, simpleCimOverridesOf } from '${toPosix(path.join(root, 'src/client/map/cimSymbolSelection'))}'`,
    `export { buildLineSmartRenderer, inferLineSmartParams } from '${toPosix(path.join(root, 'src/client/map/lineSmartStyle'))}'`,
    `export { buildFeatureSmartRenderer, inferFeatureSmartParams } from '${toPosix(path.join(root, 'src/client/map/featureSmartStyle'))}'`,
    `export { recommendTemplates, ALL_SMART_TEMPLATES } from '${toPosix(path.join(root, 'src/client/map/templateCatalog'))}'`,
  ].join('\n') + '\n',
  'utf8',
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

const mod = await import(pathToFileURL(outFile).href)

// ---- Mock ArcGIS 模块与本地 fetch（读取 public/assets/symbols 真实文件） ----
class MockSymbolCtor {
  constructor(props = {}) {
    Object.assign(this, props)
  }
}
const mockArcgis = {
  CIMSymbol: {
    fromJSON: wrapper => ({ __cimSymbol: true, symbol: wrapper?.symbol }),
  },
  SimpleRenderer: MockSymbolCtor,
  UniqueValueRenderer: MockSymbolCtor,
  ClassBreaksRenderer: MockSymbolCtor,
  DotDensityRenderer: MockSymbolCtor,
  HeatmapRenderer: MockSymbolCtor,
  SimpleLineSymbol: MockSymbolCtor,
  SimpleFillSymbol: MockSymbolCtor,
  SimpleMarkerSymbol: MockSymbolCtor,
  PictureMarkerSymbol: MockSymbolCtor,
}

const symbolsDir = path.join(root, 'public/assets/symbols')
const prevFetch = globalThis.fetch
globalThis.fetch = async url => {
  const s = String(url)
  const marker = '/assets/symbols/'
  const idx = s.indexOf(marker)
  if (idx < 0) return { ok: false, json: async () => null }
  const rel = decodeURIComponent(s.slice(idx + marker.length))
  try {
    const data = JSON.parse(fs.readFileSync(path.join(symbolsDir, rel), 'utf8'))
    return { ok: true, json: async () => data }
  } catch {
    return { ok: false, json: async () => null }
  }
}

// ---- 读取 manifest 全量符号 ----
const manifest = JSON.parse(fs.readFileSync(path.join(symbolsDir, 'manifest.json'), 'utf8'))
const allEntries = []
for (const geometry of ['point', 'line', 'polygon']) {
  for (const cat of manifest.geometries[geometry].categories) {
    for (const sym of cat.symbols) allEntries.push({ ...sym, geometry })
  }
}
assert.equal(allEntries.length, 225, `预期 225 个符号，实际 ${allEntries.length}`)

const expectedCimType = { point: 'CIMPointSymbol', line: 'CIMLineSymbol', polygon: 'CIMPolygonSymbol' }
const geometryTypeOf = { point: 'point', line: 'polyline', polygon: 'polygon' }

function walkNodes(node, visit, inMarker = false, seen = new Set()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return
  seen.add(node)
  visit(node, inMarker)
  const childInMarker = inMarker || node.type === 'CIMVectorMarker'
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) v.forEach(item => walkNodes(item, visit, childInMarker, seen))
    else if (v && typeof v === 'object') walkNodes(v, visit, childInMarker, seen)
  }
}

function colorLayersOf(rootNode) {
  const out = []
  walkNodes(rootNode, (n, inMarker) => {
    if ((n.type === 'CIMSolidFill' || n.type === 'CIMSolidStroke') && Array.isArray(n.color)) {
      out.push({ layer: n, kind: n.type === 'CIMSolidFill' ? 'fill' : 'stroke', inMarker })
    }
  })
  return out
}

function markersOf(rootNode) {
  const out = []
  walkNodes(rootNode, n => { if (n.type === 'CIMVectorMarker') out.push(n) })
  return out
}

function topSolidStrokes(bare) {
  return (bare.symbolLayers ?? []).filter(l => l.type === 'CIMSolidStroke' && Array.isArray(l.color))
}

function assertValidRgba(color, label) {
  assert.ok(Array.isArray(color) && color.length >= 3, `${label} color 必须是数组`)
  for (const v of color.slice(0, 3)) assert.ok(Number.isFinite(v) && v >= 0 && v <= 255, `${label} RGB 分量越界: ${v}`)
  if (color.length > 3) assert.ok(Number.isFinite(color[3]) && color[3] >= 0 && color[3] <= 255, `${label} alpha 越界: ${color[3]}`)
}

function pairCorrespondingLayers(orig, next) {
  const pairs = []
  const visit = (a, b) => {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return
    if ((a.type === 'CIMSolidFill' || a.type === 'CIMSolidStroke') && Array.isArray(a.color) && Array.isArray(b.color)) {
      pairs.push([a, b])
    }
    for (const k of Object.keys(a)) visit(a[k], b[k])
  }
  visit(orig, next)
  return pairs
}

const hexToRgb = hex => {
  const n = Number.parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
const sameRgb = (color, rgb) => color[0] === rgb[0] && color[1] === rgb[1] && color[2] === rgb[2]
const approx = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}（实际 ${a} vs 期望 ${b}）`)

let passed = 0
const check = async (name, fn) => {
  try {
    await fn()
    passed++
    console.log(`PASS: ${name}`)
  } catch (err) {
    console.error(`FAIL: ${name}\n${err?.stack || err}`)
    process.exitCode = 1
  }
}

try {
  await check('全库 225 个真实 CIM 符号：组合覆盖改色不破坏类型/层结构/颜色合法性且不污染原 JSON', () => {
    const overrides = { color: '#d61f69', fill: '#22c55e', stroke: '#112233', strokeWidth: 4, markerSize: 20, markerRotation: 45 }
    for (const entry of allEntries) {
      const bare = JSON.parse(fs.readFileSync(path.join(symbolsDir, entry.src), 'utf8'))
      const snapshot = JSON.stringify(bare)
      assert.equal(bare.type, expectedCimType[entry.geometry], `${entry.src} CIM 类型与目录几何一致`)
      const out = mod.recolorCim(bare, overrides)
      assert.equal(JSON.stringify(bare), snapshot, `${entry.src} recolorCim 不得修改传入原对象`)
      assert.equal(out.type, bare.type)
      assert.equal(out.symbolLayers.length, bare.symbolLayers.length, `${entry.src} 顶层 symbolLayers 数量不变`)
      assert.equal(markersOf(out).length, markersOf(bare).length, `${entry.src} VectorMarker 数量不变`)
      for (const c of colorLayersOf(out)) assertValidRgba(c.layer.color, entry.src)
      for (const m of markersOf(out)) assert.equal(m.size, 20, `${entry.src} markerSize 覆盖生效`)
    }
  })

  await check('全库 225 个符号：color 与 flatColor 保持纯白/纯黑中性细节与明度对比，不压平成纯一块色', () => {
    for (const entry of allEntries) {
      const bare = JSON.parse(fs.readFileSync(path.join(symbolsDir, entry.src), 'utf8'))
      for (const ov of [{ color: '#ff0000' }, { flatColor: '#00aa88' }]) {
        const out = mod.recolorCim(bare, ov)
        for (const [orig, styled] of pairCorrespondingLayers(bare, out)) {
          const [r, g, b] = orig.color
          const isPureWhite = r >= 252 && g >= 252 && b >= 252
          const isPureBlack = r <= 3 && g <= 3 && b <= 3
          if (isPureWhite) assert.ok(sameRgb(styled.color, [255, 255, 255]) || (styled.color[0] >= 250 && styled.color[1] >= 250 && styled.color[2] >= 250), `${entry.src} 纯白层不应被染色成 ${styled.color}`)
          if (isPureBlack) assert.ok(styled.color[0] <= 5 && styled.color[1] <= 5 && styled.color[2] <= 5, `${entry.src} 纯黑层应保持黑色，实际 ${styled.color}`)
          if (!isPureWhite && !isPureBlack) assert.equal(styled.color[3] ?? 255, orig.color[3] ?? 255, `${entry.src} 颜色覆盖不应改变原 alpha`)
        }
      }
    }
  })

  await check('13 个多描边线符号：strokeWidth 等比保持套管/平行线宽度比例且不缩放标记内路径描边', () => {
    const multi = allEntries.filter(e => topSolidStrokes(JSON.parse(fs.readFileSync(path.join(symbolsDir, e.src), 'utf8'))).length >= 2)
    assert.equal(multi.length, 13, `多描边线符号应为 13 个，实际 ${multi.length}`)
    for (const entry of multi) {
      const bare = JSON.parse(fs.readFileSync(path.join(symbolsDir, entry.src), 'utf8'))
      const origTop = topSolidStrokes(bare)
      const origMarkerStrokeWidths = colorLayersOf(bare).filter(c => c.kind === 'stroke' && c.inMarker).map(c => c.layer.width)
      const out = mod.recolorCim(bare, { strokeWidth: 6 })
      const nextTop = topSolidStrokes(out)
      assert.equal(nextTop.length, origTop.length)
      for (let i = 1; i < origTop.length; i++) {
        approx(
          nextTop[i].width / nextTop[0].width,
          origTop[i].width / origTop[0].width,
          0.06,
          `${entry.title} 第 ${i} 层与第 0 层宽度比应保持`,
        )
      }
      const nextMarkerStrokeWidths = colorLayersOf(out).filter(c => c.kind === 'stroke' && c.inMarker).map(c => c.layer.width)
      assert.deepEqual(nextMarkerStrokeWidths, origMarkerStrokeWidths, `${entry.title} 顶层线宽调整不得改动标记内路径描边宽度`)
    }
  })

  await check('多描边改色语义：高速公路等套管只改内芯；轨枕铁路保留白色枕木虚线；平行偏移组合线整组改色', () => {
    const magenta = hexToRgb('#cc22aa')
    // 高速公路：层0 黄芯、层1 棕色宽套管
    const highway = JSON.parse(fs.readFileSync(path.join(symbolsDir, 'cim/line/lt-highway.json'), 'utf8'))
    const hwOut = mod.recolorCim(highway, { stroke: '#cc22aa' })
    assert.ok(sameRgb(topSolidStrokes(hwOut)[0].color, magenta), '高速公路内芯应变为指定颜色')
    assert.ok(!sameRgb(topSolidStrokes(hwOut)[1].color, magenta), '高速公路外圈套管不应被内芯色覆盖')
    // 白芯道路改 flatColor 分类色：明度差保留（内芯亮、套管暗）
    const whiteCased = JSON.parse(fs.readFileSync(path.join(symbolsDir, 'cim/line/lt-cased-white.json'), 'utf8'))
    const wcOut = mod.recolorCim(whiteCased, { flatColor: '#2563eb' })
    assert.notDeepEqual(topSolidStrokes(wcOut)[0].color.slice(0, 3), topSolidStrokes(wcOut)[1].color.slice(0, 3), '白芯道路分类着色后套管与内芯仍保持明暗层次')

    // 轨枕铁路：白色虚线枕木不被染成铁轨色
    const railway = JSON.parse(fs.readFileSync(path.join(symbolsDir, 'cim/line/lt-railway.json'), 'utf8'))
    const railOut = mod.recolorCim(railway, { stroke: '#cc22aa' })
    assert.ok(sameRgb(topSolidStrokes(railOut)[0].color, [255, 255, 255]), '轨枕铁路白色枕木虚线保持白色')
    assert.ok(sameRgb(topSolidStrokes(railOut)[1].color, magenta), '轨枕铁路铁轨实线变为指定颜色')

    // 桥梁 / 三线铁路（平行偏移组合线）：所有非虚线笔划一起改色，不出现只改中间一根
    for (const src of ['cim/line/lt-bridge.json', 'cim/line/lt-triple-rail.json', 'cim/line/ld-accent-dash.json']) {
      const b = JSON.parse(fs.readFileSync(path.join(symbolsDir, src), 'utf8'))
      const bOut = mod.recolorCim(b, { stroke: '#cc22aa' })
      for (const st of topSolidStrokes(bOut)) assert.ok(sameRgb(st.color, magenta), `${src} 平行组合线所有笔划统一改色`)
    }

    // 点符号无顶层描边时，stroke 改标记内部轮廓描边
    const circle = JSON.parse(fs.readFileSync(path.join(symbolsDir, 'cim/point/circle.json'), 'utf8'))
    const cOut = mod.recolorCim(circle, { stroke: '#123456' })
    const markerStrokes = colorLayersOf(cOut).filter(c => c.kind === 'stroke' && c.inMarker)
    assert.ok(markerStrokes.length > 0 && markerStrokes.every(c => sameRgb(c.layer.color, [0x12, 0x34, 0x56])), '点符号 stroke 应改标记内轮廓色')
  })

  await check('loadCimSymbol 全库 225 个符号带覆盖加载返回匹配几何类型的 CIMSymbol，几何不匹配返回 null', async () => {
    for (const entry of allEntries) {
      const ref = { src: entry.src, id: entry.id, title: entry.title, geometry: entry.geometry }
      const sym = await mod.loadCimSymbol(mockArcgis, '/assets', ref, entry.geometry, { color: '#e11d48', strokeWidth: 3, markerSize: 14 })
      assert.ok(sym && sym.__cimSymbol, `${entry.src} 加载非空`)
      assert.equal(sym.symbol.type, expectedCimType[entry.geometry], `${entry.src} 几何类型匹配`)
      const otherGeo = entry.geometry === 'point' ? 'line' : 'point'
      const mismatch = await mod.loadCimSymbol(mockArcgis, '/assets', ref, otherGeo, { color: '#e11d48' })
      assert.equal(mismatch, null, `${entry.src} 几何不匹配时应返回 null`)
    }
  })

  await check('applyRenderer 全库 225 个符号在 simple / unique-value / class-breaks 下全部生成正确 CIM 渲染符号', async () => {
    for (const entry of allEntries) {
      const cimRef = { src: entry.src, id: entry.id, title: entry.title, geometry: entry.geometry }
      const layer = { geometryType: geometryTypeOf[entry.geometry], load: async () => {} }

      await mod.applyRenderer(mockArcgis, layer, {
        type: 'simple',
        symbol: { cimRef, cimColors: { stroke: '#334455', fill: '#eecc11', markerSize: 16 } },
        opacity: 0.85,
      }, '/assets')
      assert.ok(layer.renderer?.symbol?.__cimSymbol, `${entry.src} simple 使用 CIM 符号`)
      assert.equal(layer.renderer.symbol.symbol.type, expectedCimType[entry.geometry])

      await mod.applyRenderer(mockArcgis, layer, {
        type: 'unique-value',
        field: 'type',
        values: [{ value: 'A', color: '#ff0000' }, { value: 'B', color: '#0000ff' }],
        symbol: { cimRef, cimColors: { stroke: '#123123' } },
      }, '/assets')
      assert.equal(layer.renderer.uniqueValueInfos.length, 2)
      for (const info of layer.renderer.uniqueValueInfos) {
        assert.ok(info.symbol?.__cimSymbol)
        assert.equal(info.symbol.symbol.type, expectedCimType[entry.geometry])
      }
      assert.ok(layer.renderer.defaultSymbol?.__cimSymbol)

      await mod.applyRenderer(mockArcgis, layer, {
        type: 'class-breaks',
        field: 'pop',
        classBreakInfos: [
          { min: 0, max: 10, color: '#ef4444', width: 2, size: 8 },
          { min: 10, max: 20, color: '#22c55e', width: 4, size: 16 },
          { min: 20, max: 30, color: '#3b82f6', width: 6, size: 24 },
        ],
        symbol: { cimRef, cimColors: { stroke: '#112233' } },
      }, '/assets')
      assert.equal(layer.renderer.classBreakInfos.length, 3)
      for (const info of layer.renderer.classBreakInfos) {
        assert.ok(info.symbol?.__cimSymbol)
        assert.equal(info.symbol.symbol.type, expectedCimType[entry.geometry])
      }
    }
  })

  await check('分类/分级下各类颜色不被残留 cimColors/unifiedColor 吞掉；尺寸比例与面轮廓覆盖保留', async () => {
    // 高速公路 class-breaks：即使残留 cimColors.stroke，各级仍按 classBreakInfos.color 着色（线颜色修改立即生效）
    const hwBare = JSON.parse(fs.readFileSync(path.join(symbolsDir, 'cim/line/lt-highway.json'), 'utf8'))
    const [origCoreW, origCaseW] = topSolidStrokes(hwBare).map(s => s.width)
    const hwRef = { src: 'cim/line/lt-highway.json', id: 'lt-highway', title: '高速公路', geometry: 'line' }
    const layer = { geometryType: 'polyline', load: async () => {} }
    await mod.applyRenderer(mockArcgis, layer, {
      type: 'class-breaks',
      field: 'traffic',
      classBreakInfos: [
        { min: 0, max: 10, color: '#ef4444', width: 2 },
        { min: 10, max: 20, color: '#22c55e', width: 4 },
      ],
      symbol: { cimRef: hwRef, cimColors: { stroke: '#cc22aa' } },
    }, '/assets')
    const [s1, s2] = layer.renderer.classBreakInfos.map(i => topSolidStrokes(i.symbol.symbol))
    assert.ok(s1[0].color[0] > s1[0].color[1] + 60 && s2[0].color[1] > s2[0].color[0] + 60, `红/绿分级主色应各自生效: ${s1[0].color} vs ${s2[0].color}`)
    assert.ok(!sameRgb(s1[0].color, s2[0].color), '两个分级颜色互不相同')
    assert.notDeepEqual(s1[1].color.slice(0, 3), s1[0].color.slice(0, 3), '外圈套管与内芯仍保持明暗层次')
    approx(s1[1].width / s1[0].width, origCaseW / origCoreW, 0.03, '分级线宽覆盖后内外宽度比保持原套管比例')

    // 面唯一值：fill 跟随各类 color，而显式 cimColors.stroke 保留为面轮廓颜色
    const polyRef = { src: 'cim/polygon/fill-white.json', id: 'fill-white', title: '深青_白边', geometry: 'polygon' }
    const polyLayer = { geometryType: 'polygon', load: async () => {} }
    await mod.applyRenderer(mockArcgis, polyLayer, {
      type: 'unique-value',
      field: 'kind',
      values: [
        { value: 'A', color: '#ff0000' },
        { value: 'B', color: '#0000ff' },
      ],
      symbol: { cimRef: polyRef, cimColors: { stroke: '#334455' } },
    }, '/assets')
    const [u1, u2] = polyLayer.renderer.uniqueValueInfos.map(i => i.symbol.symbol.symbolLayers)
    const fill1 = u1.find(l => l.type === 'CIMSolidFill')
    const fill2 = u2.find(l => l.type === 'CIMSolidFill')
    const stroke1 = u1.find(l => l.type === 'CIMSolidStroke')
    assert.ok(fill1.color[0] > 200 && fill1.color[1] < 60 && fill2.color[2] > 200 && fill2.color[0] < 60, `唯一值 A 红 B 蓝各自生效: ${fill1.color} / ${fill2.color}`)
    assert.deepEqual(stroke1.color.slice(0, 3), [51, 68, 85], '面轮廓保留用户显式 stroke 色而不影响分类填充色')

    // 分类切换 CIM 符号：不残留旧符号 size/outlineWidth/cimColors
    const clean = mod.buildRendererWithCimSelection(
      { src: hwRef.src, id: hwRef.id, title: '高速公路', geometry: 'line' },
      { type: 'class-breaks', field: 'traffic', classBreakInfos: [], symbol: { cimRef: hwRef, size: 24, outlineWidth: 5, cimColors: { stroke: '#ff0000' } } },
      'line',
    )
    assert.deepEqual(clean.symbol, { cimRef: { src: hwRef.src, id: hwRef.id, title: '高速公路', geometry: 'line' } }, '换 CIM 符号后清理旧符号参数残留')
    void simpleCimOverridesOfCheck()
  })

  await check('数值模板回归：分类大小与点密度均不在推荐与模板目录中；单色大小分级构建与回推正常', () => {
    const values = [3, 9, 17, 26, 41, 58, 77, 105, 150, 220]
    const lineBase = { field: 'pop', classes: 4, method: 'equal-interval', rampId: 'blue', color: '#0f766e', minWidth: 1, maxWidth: 11, baseWidth: 2 }
    const lineSizeOnly = mod.buildLineSmartRenderer({ ...lineBase, template: 'size' }, values)
    assert.equal(lineSizeOnly.type, 'class-breaks')
    assert.equal(mod.inferLineSmartParams(lineSizeOnly).template, 'size', '单色 size 回推保持 size')
    for (const g of ['point', 'line', 'polygon']) {
      for (const attrs of [['numeric'], ['numeric', 'numeric']]) {
        const ids = mod.recommendTemplates(g, attrs).map(t => t.id)
        assert.ok(!ids.includes('dot-density') && !ids.includes('class-size'), `${g} 数值推荐不含点密度与分类大小: ${ids}`)
      }
    }
    assert.ok(!mod.ALL_SMART_TEMPLATES.includes('class-size'))
    assert.ok(!mod.recommendTemplates('point', ['numeric']).some(t => t.title === '分类大小' || t.label === '分类大小'))
  })
} finally {
  globalThis.fetch = prevFetch
  for (const f of [entryFile, outFile]) {
    try { fs.unlinkSync(f) } catch { /* ignore cleanup */ }
  }
}

function simpleCimOverridesOfCheck() {
  const out = mod.simpleCimOverridesOf({ cimColors: { color: '#123456' } }, 0.5)
  assert.equal(out.alphaScale, 0.5)
  assert.equal(out.color, '#123456')
}

console.log(`\nSYMBOL COLOR OVERRIDES SUMMARY: ${passed} checks, exitCode=${process.exitCode ?? 0}`)
if (process.exitCode) process.exit(1)
