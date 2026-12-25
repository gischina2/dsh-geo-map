/**
 * P2 双入口（Host 工具 geo_smart_style / geo_update / geo_layers）与 LayerStore 持久化验收测试：
 *  - geo_smart_style schema 8 模板 enum 与新参数、旧参数兼容；
 *  - valueExpression 与 field 互斥、新模板参数透传与越界/未知枚举严格 INVALID_REF 不入队；
 *  - geo_update 非外观 patch 入队与回执 loaded；
 *  - geo_layers 摘要补 valueExpression/normalizationField/secondaryField/dot-density 摘要，完整 descriptor 全量 JSON 持久化读回。
 * 前置：npm test 链先执行 npm run build:host（单独运行本文件前请先 npm run build:host）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-p2-host-'))
process.env.DSH_GEO_CONFIG = path.join(tmpRoot, 'config.json')

// build:host 仅打包 lib/host/index.js，单独测试用 esbuild 编译同一源码 layers.ts 到系统 Temp 目录
const layersEntry = path.join(tmpRoot, 'layers-entry.ts')
const layersOut = path.join(tmpRoot, 'layers.mjs')
fs.writeFileSync(layersEntry, `export { LayerStore } from '${posix(path.join(root, 'src/host/layers.ts'))}'\n`)
await build({
  entryPoints: [layersEntry],
  outfile: layersOut,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

const { apply } = await import('../lib/host/index.js')
const { LayerStore } = await import(pathToFileURL(layersOut).href)

let handler = null
const tools = {}
const ctx = {
  connection: { requestRejection: () => undefined },
  webServer: { register: ({ handler: h }) => { handler = h; return () => {} } },
  tools: { register: def => { tools[def.name] = def } },
  effect: fn => fn(),
  get: () => undefined,
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}
apply(ctx)

const server = http.createServer((req, res) => handler(req, res))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const sessionId = 'p2-host-session'
const execCtx = { agent: { session: { id: sessionId } } }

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

async function findPending(predicate, maxTries = 80) {
  for (let i = 0; i < maxTries; i++) {
    const list = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
    const found = (list.items ?? []).find(predicate)
    if (found) return found
    await new Promise(r => setTimeout(r, 20))
  }
  return null
}

async function runSmartOk(args, expectedCmdKeys) {
  const layerId = `p2-ok-${Math.random().toString(36).slice(2, 9)}`
  const call = tools.geo_smart_style.execute({ ...args, id: layerId }, execCtx).then(v => JSON.parse(v))
  const item = await findPending(i => i.action === 'command' && i.command?.layerId === layerId)
  assert.ok(item, `合法参数应入队: ${JSON.stringify(args)}`)
  const cmd = item.command
  assert.equal(cmd.kind, 'smart-style')
  for (const [k, v] of Object.entries(expectedCmdKeys ?? {})) {
    assert.deepEqual(cmd[k], v, `command.${k} 不匹配`)
  }
  if (!('field' in (expectedCmdKeys ?? {}))) {
    // 仅当调用方未断言 field 时检查调用约束
  }
  const res = await fetch(`${base}/dsh-geo/api/command-result`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      seq: item.seq,
      ok: true,
      data: {
        id: layerId,
        renderer: { type: 'class-breaks', valueExpression: args.valueExpression ?? undefined, field: args.field ?? undefined, classBreakInfos: [{ min: 0, max: 1, color: '#111' }] },
        stats: { template: args.template ?? 'color', breakCount: 1, field: args.field ?? '', sampled: 10, valid: 10, kind: 'numeric', method: 'class-breaks' },
      },
    }),
  })
  assert.ok(res.ok)
  const receipt = await call
  assert.equal(receipt.ok, true)
  assert.equal(receipt.state, 'applied')
  assert.equal(receipt.stats?.breakCount, 1, '回执透传 stats（含 breakCount）')
  return { cmd, receipt }
}

async function runSmartInvalid(args, label) {
  const before = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
  const beforeCount = (before.items ?? []).filter(i => i.action === 'command').length
  const raw = await tools.geo_smart_style.execute({ id: `p2-bad-${label}`, ...args }, execCtx)
  const parsed = JSON.parse(raw)
  assert.equal(parsed.ok, false, `${label} 应返回 ok:false`)
  assert.equal(parsed.error?.code, 'INVALID_REF', `${label} 错误码 INVALID_REF`)
  await new Promise(r => setTimeout(r, 40))
  const after = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
  const afterCount = (after.items ?? []).filter(i => i.action === 'command').length
  assert.equal(afterCount, beforeCount, `${label} 非法参数绝不入队`)
}

try {
  await check('geo_smart_style schema：8 模板 enum 与 P2 新参数声明、description 含表达式与点密度说明', () => {
    const tool = tools.geo_smart_style
    assert.ok(tool, 'geo_smart_style 已注册')
    assert.deepEqual(tool.parameters.properties.template.enum, [
      'location', 'color', 'size', 'unique', 'heatmap', 'dot-density', 'color-size', 'unique-size',
    ])
    for (const key of ['valueExpression', 'valueExpressionTitle', 'secondaryField', 'dotValue', 'dotSize', 'sizeRange', 'color', 'sizeMinValue', 'sizeMaxValue']) {
      assert.ok(tool.parameters.properties[key], `schema 包含 ${key}`)
    }
    assert.ok(tool.description.includes('valueExpression') && tool.description.includes('dot-density') && tool.description.includes('breakCount'))
  })

  await check('geo_smart_style 新参数透传：valueExpression、dot-density、color-size/unique-size 与旧参数兼容', async () => {
    const expr = '$feature.pop / $feature.area'
    const { cmd } = await runSmartOk(
      { valueExpression: expr, valueExpressionTitle: '人口密度比', template: 'color', method: 'quantile', classes: 6 },
      { valueExpression: expr, valueExpressionTitle: '人口密度比', template: 'color', method: 'quantile', classes: 6 },
    )
    assert.ok(!('field' in cmd), '表达式命令不携带 field 键')

    await runSmartOk(
      { field: 'pop', template: 'dot-density', dotValue: 1000, dotSize: 3, color: '#ff0000' },
      { field: 'pop', template: 'dot-density', dotValue: 1000, dotSize: 3, color: '#ff0000' },
    )
    await runSmartOk(
      { field: 'pop', secondaryField: 'area', template: 'color-size', sizeRange: [4, 24], sizeMinValue: 10, sizeMaxValue: 500 },
      { field: 'pop', secondaryField: 'area', template: 'color-size', sizeRange: [4, 24], sizeMinValue: 10, sizeMaxValue: 500 },
    )
    await runSmartOk(
      { field: 'kind', secondaryField: 'pop', template: 'unique-size', sizeRange: [6, 30] },
      { field: 'kind', secondaryField: 'pop', template: 'unique-size' },
    )
    await runSmartOk(
      { field: 'created', template: 'unique' },
      { field: 'created', template: 'unique' },
    )
    // 旧参数路径保持兼容
    await runSmartOk({ field: 'pop', method: 'class-breaks', classes: 5 }, { field: 'pop', method: 'class-breaks', classes: 5 })
  })

  await check('geo_smart_style 严格拒绝：互斥冲突、未知模板/枚举、dotValue/dotSize/sizeRange 越界与缺目标字段', async () => {
    await runSmartInvalid({ field: 'pop', valueExpression: '$feature.pop', template: 'color' }, 'both-field-expr')
    await runSmartInvalid({ template: 'pie' }, 'unknown-tpl')
    await runSmartInvalid({ template: 'dot-density' }, 'dd-no-field')
    await runSmartInvalid({ field: 'pop', template: 'dot-density', dotValue: 0 }, 'dotValue0')
    await runSmartInvalid({ field: 'pop', template: 'dot-density', dotValue: -3 }, 'dotValueNeg')
    await runSmartInvalid({ field: 'pop', template: 'dot-density', dotSize: 0.5 }, 'dotSizeSmall')
    await runSmartInvalid({ field: 'pop', template: 'dot-density', dotSize: 11 }, 'dotSizeBig')
    await runSmartInvalid({ field: 'pop', template: 'color-size', secondaryField: 'area', sizeRange: [20, 10] }, 'sizeRangeInverted')
    await runSmartInvalid({ field: 'pop', template: 'color-size', secondaryField: 'area', sizeRange: [10] }, 'sizeRangeLen')
    await runSmartInvalid({ valueExpression: '   ', template: 'color' }, 'blankExpr')
    await runSmartInvalid({ template: 'unique' }, 'uniqueNoTarget')
    await runSmartInvalid({ field: 'pop', theme: 'neon-pink' }, 'badTheme')
    await runSmartInvalid({ field: 'pop', method: 'weird-method' }, 'badMethod')
  })

    await check('geo_update：description 不含已移除外观字段、保留新 renderer 示例，合法非外观 patch 入队并可回执 loaded', async () => {
    const upd = tools.geo_update
    assert.ok(upd.description.includes('dot-density') && upd.description.includes('valueExpression'))
    assert.ok(!upd.description.includes('blendMode') && !upd.description.includes('definitionExpression'))

    const badCases = [
      { id: 'layer-bad' },
      { patch: { opacity: 0.5 } },
    ]
    for (const [idx, args] of badCases.entries()) {
      const res = JSON.parse(await upd.execute(args, execCtx))
      assert.equal(res.ok, false, `非法 geo_update 参数 #${idx} 拒绝`)
      assert.equal(res.error?.code, 'INVALID_REF')
    }

    const targetId = 'p2-update-layer-1'
    const validPatch = {
      opacity: 0.85,
      title: '更新标题',
      renderer: { type: 'dot-density', field: 'pop', dotValue: 100, dotSize: 2 },
    }
    const call = upd.execute({ id: targetId, patch: validPatch }, execCtx).then(v => JSON.parse(v))
    const item = await findPending(i => i.action === 'update' && i.id === targetId)
    assert.ok(item, '合法 geo_update patch 入队')
    assert.equal(item.patch.opacity, 0.85)
    assert.deepEqual(item.patch.renderer, validPatch.renderer)
    const post = await fetch(`${base}/dsh-geo/api/render-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: targetId, role: 'layer', attempt: item.seq, state: 'loaded', note: '样式参数已原地生效' }),
    })
    assert.ok(post.ok)
    const receipt = await call
    assert.equal(receipt.ok, true)
    assert.equal(receipt.state, 'loaded')
    assert.equal(receipt.note, '样式参数已原地生效')
  })

  await check('LayerStore 全量 JSON 持久化 P2 renderer 字段，geo_layers 摘要与完整 descriptor 一致', async () => {
    const descriptors = [
      {
        id: 'L-expr',
        title: '表达式分级',
        sourceType: 'geojson',
        ref: { kind: 'dataUri', dataUri: 'data:application/geo+json;base64,eyJ0eXBlIjoiRmVhdHVyZUNvbGxlY3Rpb24iLCJmZWF0dXJlcyI6W119' },
        visible: true,
        opacity: 0.9,
        showInLegend: true,
        renderer: {
          type: 'class-breaks',
          valueExpression: '$feature.pop / $feature.area',
          classBreakInfos: [{ min: 0, max: 1, color: '#dbeafe' }, { min: 1, max: 5, color: '#2563eb' }],
          visualVariables: { size: { enabled: true, field: 'conf', minSize: 4, maxSize: 24, minValue: 0, maxValue: 100 } },
        },
      },
      {
        id: 'L-cs',
        title: '颜色和大小',
        sourceType: 'geojson',
        ref: { kind: 'dataUri', dataUri: 'data:application/geo+json;base64,eyJ0eXBlIjoiRmVhdHVyZUNvbGxlY3Rpb24iLCJmZWF0dXJlcyI6W119' },
        renderer: {
          type: 'class-breaks',
          field: 'pop',
          normalizationField: 'area',
          secondaryField: 'gdp',
          sizeRange: [4, 30],
          classBreakInfos: [{ min: 0, max: 10, color: '#eee' }],
        },
      },
      {
        id: 'L-dd',
        title: '点密度',
        sourceType: 'geojson',
        ref: { kind: 'dataUri', dataUri: 'data:application/geo+json;base64,eyJ0eXBlIjoiRmVhdHVyZUNvbGxlY3Rpb24iLCJmZWF0dXJlcyI6W119' },
        renderer: { type: 'dot-density', field: 'pop', color: '#ff0000', dotValue: 100, dotSize: 2 },
      },
      {
        id: 'L-pic',
        title: '图片符号',
        sourceType: 'geojson',
        ref: { kind: 'dataUri', dataUri: 'data:application/geo+json;base64,eyJ0eXBlIjoiRmVhdHVyZUNvbGxlY3Rpb24iLCJmZWF0dXJlcyI6W119' },
        renderer: { type: 'simple', color: '#123456', symbol: { url: 'data:image/png;base64,AAAA', size: 24, angle: 30, outlineStyle: 'dash' } },
      },
    ]

    const store = new LayerStore()
    await store.save(descriptors, sessionId)
    const freshStore = new LayerStore()
    const reloaded = await freshStore.read(sessionId)
    assert.deepEqual(reloaded, descriptors, 'LayerStore 无白名单全量 JSON 持久化 round-trip 完全相等')

    // geo_layers 内部 store 首次读取该 scope 时从磁盘加载刚保存的数据
    const sumRes = JSON.parse(await tools.geo_layers.execute({}, execCtx))
    assert.equal(sumRes.ok, true)
    const s0 = sumRes.layers.find(l => l.id === 'L-expr')
    assert.equal(s0.renderer.valueExpression, '$feature.pop / $feature.area')
    const s1 = sumRes.layers.find(l => l.id === 'L-cs')
    assert.equal(s1.renderer.normalizationField, 'area')
    assert.equal(s1.renderer.secondaryField, 'gdp')
    const s2 = sumRes.layers.find(l => l.id === 'L-dd')
    assert.deepEqual(s2.renderer.fields, ['pop'])
    assert.equal(s2.renderer.dotValue, 100)
    assert.equal(s2.renderer.dotSize, 2)

    const oneRes = JSON.parse(await tools.geo_layers.execute({ id: 'L-pic' }, execCtx))
    assert.equal(oneRes.ok, true)
    assert.equal(oneRes.layer.renderer.symbol.url, 'data:image/png;base64,AAAA')
    assert.equal(oneRes.layer.renderer.symbol.angle, 30)
    assert.equal(oneRes.layer.renderer.symbol.outlineStyle, 'dash')
  })
  await check('图层外观已彻底移除：源码无残留导入/组件/descriptor 字段，原文件已删除', () => {
    for (const rel of ['src/client/map/layerAppearance.ts', 'src/client/panel/LayerEffectsPanel.tsx', 'src/client/panel/LayerFilterEditor.tsx']) {
      assert.equal(fs.existsSync(path.join(root, rel)), false, rel + ' 应已删除')
    }
    const typesSrc = fs.readFileSync(path.join(root, 'src/shared/types.ts'), 'utf8')
    assert.ok(!typesSrc.includes('GeoEffectSpec') && !typesSrc.includes('blendMode?:') && !typesSrc.includes('definitionExpression?:'), 'types.ts 不含外观字段')
    const mpSrc = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    assert.ok(!mpSrc.includes('renderLayerAppearanceSection') && !mpSrc.includes('layerAppearance') && !mpSrc.includes('图层外观'), 'MapPanel 无图层外观残留')
    const blSrc = fs.readFileSync(path.join(root, 'src/client/map/buildLayer.ts'), 'utf8')
    assert.ok(!blSrc.includes('applyLayerAppearanceToLayer'), 'buildLayer 无外观调用')
  })

} finally {
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nP2 HOST CHAIN SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) process.exitCode = 1
else console.log('P2 HOST CHAIN TEST PASSED')
