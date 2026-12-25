/**
 * QA P1 独立验收：真实 @arcgis/core 5.2.13 Renderer/Symbol 与离线真实 CIM JSON 下
 * normalizationField、showDefault:false（CIM 与普通符号填充+轮廓 alpha）、hiddenValues 隔离验证。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import CIMSymbol from '@arcgis/core/symbols/CIMSymbol.js'
import SimpleRenderer from '@arcgis/core/renderers/SimpleRenderer.js'
import UniqueValueRenderer from '@arcgis/core/renderers/UniqueValueRenderer.js'
import ClassBreaksRenderer from '@arcgis/core/renderers/ClassBreaksRenderer.js'
import HeatmapRenderer from '@arcgis/core/renderers/HeatmapRenderer.js'
import SimpleMarkerSymbol from '@arcgis/core/symbols/SimpleMarkerSymbol.js'
import SimpleLineSymbol from '@arcgis/core/symbols/SimpleLineSymbol.js'
import SimpleFillSymbol from '@arcgis/core/symbols/SimpleFillSymbol.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const tmpDir = path.join(root, 'test', `.tmp-qa-p1-renderer-${Date.now()}-${process.pid}`)
fs.mkdirSync(tmpDir, { recursive: true })

const arcgis = {
  CIMSymbol, SimpleRenderer, UniqueValueRenderer, ClassBreaksRenderer, HeatmapRenderer,
  SimpleMarkerSymbol, SimpleLineSymbol, SimpleFillSymbol,
}

function collectAlphaColors(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if ((node.type === 'CIMSolidFill' || node.type === 'CIMSolidStroke') && Array.isArray(node.color)) {
    out.push(node.color[3])
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') collectAlphaColors(v, out)
  }
  return out
}

function symbolAlpha(color) {
  if (Array.isArray(color)) return color[3]
  if (color && typeof color.a === 'number') return color.a
  return undefined
}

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

const entry = path.join(tmpDir, 'entry.ts')
const out = path.join(tmpDir, 'renderers.mjs')
fs.writeFileSync(entry, `export { applyRenderer } from '${posix(path.join(root, 'src/client/map/renderers.ts'))}'\n`)
await build({
  entryPoints: [entry],
  outfile: out,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

const originalFetch = globalThis.fetch
try {
  const { applyRenderer } = await import(pathToFileURL(out).href)

  globalThis.fetch = async url => {
    const u = String(url)
    const marker = '/symbols/'
    const idx = u.indexOf(marker)
    if (u.startsWith('http://offline.local/') && idx >= 0) {
      const p = path.join(root, 'public/assets/symbols', u.slice(idx + marker.length))
      if (fs.existsSync(p)) {
        const json = JSON.parse(fs.readFileSync(p, 'utf8'))
        return { ok: true, json: async () => json }
      }
    }
    return { ok: false, json: async () => ({}) }
  }

  await check('真实 ClassBreaksRenderer normalizationField 构造与 toJSON 持久化、清除后不残留', async () => {
    const layer = { geometryType: 'polyline', load: async () => {} }
    await applyRenderer(arcgis, layer, {
      type: 'class-breaks', field: 'pop', normalizationField: 'area',
      classBreakInfos: [{ min: 1, max: 5, color: '#111111', label: '1 – 5' }],
      symbol: { width: 2 }, showDefault: false,
    }, 'http://offline.local/assets')
    assert.ok(layer.renderer instanceof ClassBreaksRenderer)
    assert.equal(layer.renderer.normalizationField, 'area')
    assert.equal(layer.renderer.toJSON().normalizationField, 'area')

    await applyRenderer(arcgis, layer, {
      type: 'class-breaks', field: 'pop',
      classBreakInfos: [{ min: 1, max: 50, color: '#222222', label: '1 – 50' }],
      symbol: { width: 2 },
    }, 'http://offline.local/assets')
    assert.ok(layer.renderer.normalizationField === undefined || layer.renderer.normalizationField === null)
    assert.equal(layer.renderer.toJSON().normalizationField ?? undefined, undefined)
  })

  await check('普通符号 showDefault:false 点/线/面主体与轮廓 alpha 全为 0，无非法颜色', async () => {
    const symbol = { marker: 'circle', size: 10, outlineColor: '#123456', outlineWidth: 2, fill: 'solid', width: 2 }
    for (const geometryType of ['point', 'polyline', 'polygon']) {
      for (const type of ['unique-value', 'class-breaks']) {
        const spec = type === 'unique-value'
          ? { type, field: 'k', values: [{ value: 'a', color: '#ff0000', label: 'A' }], symbol, opacity: 1, showDefault: false }
          : { type, field: 'v', classBreakInfos: [{ min: 0, max: 10, color: '#ff0000', label: '0 – 10' }], symbol, opacity: 1, showDefault: false }
        const layer = { geometryType, load: async () => {} }
        await applyRenderer(arcgis, layer, spec, 'http://offline.local/assets')
        const ds = layer.renderer.defaultSymbol
        assert.ok(ds, `${geometryType}/${type} defaultSymbol 存在`)
        assert.equal(symbolAlpha(ds.color), 0, `${geometryType}/${type} 主体 alpha=0，实际 ${JSON.stringify(ds.color)}`)
        if (ds.outline) assert.equal(symbolAlpha(ds.outline.color), 0, `${geometryType}/${type} 轮廓 alpha=0`)
        const j = ds.toJSON()
        assert.ok(j.color && j.color.every(n => Number.isFinite(n)), '颜色通道有限')
      }
    }
  })

  await check('真实离线 CIM 符号 showDefault:false 在填充/描边/标记嵌套层 alpha 全为 0（不被 cimColors 覆盖回弹）', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/assets/symbols/manifest.json'), 'utf8'))
    for (const [geomKey, geomType] of [['point', 'point'], ['line', 'polyline'], ['polygon', 'polygon']]) {
      const entries = manifest.geometries[geomKey].categories.flatMap(c => c.symbols).slice(0, 3)
      for (const symEntry of entries) {
        for (const kind of ['unique-value', 'class-breaks']) {
          const baseSymbol = {
            cimRef: { type: 'cim', src: symEntry.src },
            cimColors: { color: '#22aa66', fillTransparency: 0, strokeTransparency: 0, markerTransparency: 0 },
          }
          const spec = kind === 'unique-value'
            ? { type: 'unique-value', field: 'k', values: [{ value: 'a', color: '#ff0000', label: 'A' }], symbol: baseSymbol, showDefault: false, defaultColor: '#94a3b8' }
            : { type: 'class-breaks', field: 'v', classBreakInfos: [{ min: 0, max: 10, color: '#ff0000', label: '0 – 10' }], symbol: baseSymbol, showDefault: false, defaultColor: '#94a3b8' }
          const layer = { geometryType: geomType, load: async () => {} }
          await applyRenderer(arcgis, layer, spec, 'http://offline.local/assets')
          assert.equal(layer.renderer.defaultSymbol?.type, 'cim', `${symEntry.src} 应构造 CIM defaultSymbol`)
          const alphas = collectAlphaColors(layer.renderer.defaultSymbol.toJSON())
          assert.ok(alphas.length > 0, `${symEntry.src} 应包含 CIMSolidFill/Stroke 颜色层`)
          assert.ok(alphas.every(a => a === 0), `${symEntry.src} ${kind} 所有 CIM 填充/描边 alpha 应为 0，实际 ${JSON.stringify(alphas)}`)
        }
      }
    }
  })

  await check('CIM 普通类符号未被连带透明（仅 defaultSymbol 透明）', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/assets/symbols/manifest.json'), 'utf8'))
    const entrySym = manifest.geometries.polygon.categories[0].symbols[0]
    const layer = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, layer, {
      type: 'class-breaks', field: 'v',
      classBreakInfos: [{ min: 0, max: 10, color: '#ff0000', label: '0 – 10' }],
      symbol: { cimRef: { type: 'cim', src: entrySym.src } }, showDefault: false,
    }, 'http://offline.local/assets')
    const defAlphas = collectAlphaColors(layer.renderer.defaultSymbol.toJSON())
    assert.ok(defAlphas.every(a => a === 0))
    const classSym = layer.renderer.classBreakInfos[0].symbol
    const clsAlphas = collectAlphaColors(classSym.toJSON())
    assert.ok(clsAlphas.length > 0 && clsAlphas.some(a => a > 0), '类符号保持可见不透明度')
  })

  await check('defaultColor/defaultLabel/defaultOpacity/showDefault:true 在真实 Renderer 生效', async () => {
    const layer = { geometryType: 'polyline', load: async () => {} }
    await applyRenderer(arcgis, layer, {
      type: 'unique-value', field: 'k', values: [{ value: 'a', color: '#ff0000', label: 'A' }],
      symbol: { width: 3 }, showDefault: true, defaultColor: '#123456', defaultLabel: '无数据', defaultOpacity: 0.5,
    }, 'http://offline.local/assets')
    assert.equal(layer.renderer.defaultLabel, '无数据')
    assert.equal(symbolAlpha(layer.renderer.defaultSymbol.color), 0.5)
  })

  await check('真实 UniqueValueRenderer hiddenValues 不误伤字符串 "1"（数值 1 隐藏时字符串 "1" 保留）', async () => {
    const layer = { geometryType: 'point', load: async () => {} }
    await applyRenderer(arcgis, layer, {
      type: 'unique-value', field: 'mixed',
      values: [
        { value: 1, color: '#111111', label: '数值一' },
        { value: '1', color: '#222222', label: '字符串一' },
      ],
      symbol: { marker: 'circle' },
      hiddenValues: { '1': true }, // uniqueValueKey(1) === '1'
      showDefault: true,
    }, 'http://offline.local/assets')
    assert.ok(layer.renderer instanceof UniqueValueRenderer)
    const remaining = layer.renderer.uniqueValueInfos.map(i => i.value)
    assert.deepEqual(remaining, ['1'], `数值 1 的隐藏 key 不应同时剔除字符串 '1'，实际剩余 ${JSON.stringify(remaining)}`)
  })
} finally {
  globalThis.fetch = originalFetch
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA P1 RENDERERS SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) {
  process.exitCode = 1
} else {
  console.log('QA P1 RENDERERS TEST PASSED')
}
