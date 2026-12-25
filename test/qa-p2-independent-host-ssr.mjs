/**
 * QA P2 Round 1 独立验收测试 —— host HTTP 队列/工具校验与回执、LayerStore 持久化、geo_update 客户端真实代码块与真实 SDK 图层联动、SSR 冒烟。
 * 运行前需 npm run build:host（package.json test 链首命令即 build:host）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { posix } from './qa-p2-harness.mjs'
import FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import * as realArcade from '@arcgis/core/arcade.js'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = `${Date.now()}-${process.pid}`
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `qa-p2-host-data-${stamp}-`))
const tmpBuild = path.join(root, 'test', `.tmp-qa-p2-host-${stamp}`)
fs.mkdirSync(tmpBuild, { recursive: true })
process.env.DSH_GEO_CONFIG = path.join(tmpDataDir, 'config.json')

const { apply } = await import('../lib/host/index.js')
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
const sessionId = 'qa-p2-session-round1'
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

async function postJson(pathname, body) {
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.ok(res.ok, `POST ${pathname} HTTP ${res.status}`)
  return res.json()
}

async function pollItem(match, maxTries = 80) {
  for (let i = 0; i < maxTries; i++) {
    const list = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
    const found = (list.items ?? []).find(match)
    if (found) return found
    await new Promise(r => setTimeout(r, 25))
  }
  return null
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

try {
  // 打包共享内核与外观纯函数（确保与 src 当前代码一致）
  const coreOut = path.join(tmpBuild, 'core.mjs')
  fs.writeFileSync(path.join(tmpBuild, 'core-entry.ts'), [`export * as sa from '${posix(path.join(root, 'src/client/map/smartApply.ts'))}'`].join('\n') + '\n')
  await build({
    entryPoints: [path.join(tmpBuild, 'core-entry.ts')], outfile: coreOut, bundle: true, format: 'esm', platform: 'node', target: ['node22'],
    alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'silent',
  })
  const core = await import(pathToFileURL(coreOut).href)

  // —— geo_smart_style 参数拒绝与透传 ——
  await check('host 拒绝 geo_smart_style 非法参数（互斥/缺字段/dotValue/dotSize/sizeRange/非递增断点）且全部不入队', async () => {
    const badCases = [
      { id: 'L1', field: 'pop', valueExpression: '$feature.pop' },
      { id: 'L1', template: 'dot-density' },
      { id: 'L1', template: 'dot-density', valueExpression: '$feature.pop' },
      { id: 'L1', field: 'pop', dotValue: 0 },
      { id: 'L1', field: 'pop', dotValue: -10 },
      { id: 'L1', field: 'pop', dotSize: 0 },
      { id: 'L1', field: 'pop', dotSize: 11 },
      { id: 'L1', field: 'pop', template: 'color-size', sizeRange: [20, 10] },
      { id: 'L1', field: 'pop', template: 'color-size', sizeRange: [10] },
      { id: 'L1', field: 'pop', valueExpression: '   ' },
      { id: 'L1', field: 'pop', template: 'bogus-template' },
      { id: 'L1', field: 'pop', method: 'manual', manualBreaks: [10, 5] },
      { id: 'L1', field: 'pop', classes: 99 },
    ]
    const before = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
    const baseSeq = (before.items ?? []).reduce((m, it) => Math.max(m, it.seq), 0)
    for (const args of badCases) {
      const res = JSON.parse(await tools.geo_smart_style.execute(args, execCtx))
      assert.equal(res.ok, false, `应拒绝 ${JSON.stringify(args)}`)
      assert.equal(res.error?.code, 'INVALID_REF', JSON.stringify(res))
    }
    await sleep(50)
    const after = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
    assert.ok(!(after.items ?? []).some(it => it.seq > baseSeq), '非法参数绝不进入 pending 队列')
  })

  await check('geo_smart_style dot-density 与 valueExpression 全链透传：入队→共享内核→command-result 回执一致', async () => {
    for (const specArgs of [
      { field: 'pop', template: 'dot-density', dotValue: 500, dotSize: 3, color: '#ff0000' },
      { valueExpression: '$feature.pop / $feature.area', template: 'color', classes: 3, method: 'equal-interval' },
      { field: 'pop', template: 'color-size', secondaryField: 'area', classes: 3, method: 'equal-interval' },
    ]) {
      const id = `layer-dd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const toolP = tools.geo_smart_style.execute({ id, ...specArgs }, execCtx).then(v => JSON.parse(v))
      const found = await pollItem(it => it.action === 'command' && it.command?.layerId === id)
      assert.ok(found, `命令入队 ${id}`)
      const cmd = found.command
      if (specArgs.field) assert.equal(cmd.field, specArgs.field)
      if (specArgs.valueExpression) {
        assert.equal(cmd.valueExpression, specArgs.valueExpression)
        assert.ok(!('field' in cmd), '表达式模式 command 不携带 field')
      }

      const layer = {
        geometryType: specArgs.template === 'dot-density' ? 'polygon' : 'point',
        fields: [{ name: 'pop', type: 'double' }, { name: 'area', type: 'double' }],
        queryFeatures: async () => ({
          features: Array.from({ length: 30 }, (_, i) => ({ attributes: { pop: (i + 1) * 10, area: 5 } })),
        }),
      }
      const kernelRes = await core.sa.computeSmartSpecForLayer(layer, { ...cmd }, undefined, { arcade: realArcade })
      await postJson('/dsh-geo/api/command-result', { seq: found.seq, ok: true, data: { renderer: kernelRes.renderer, stats: kernelRes.stats } })
      const receipt = await toolP
      assert.equal(receipt.ok, true)
      assert.equal(receipt.state, 'applied')
      assert.deepEqual(receipt.renderer, kernelRes.renderer)
      if (specArgs.template === 'dot-density') {
        assert.equal(receipt.renderer.type, 'dot-density')
        assert.equal(receipt.renderer.dotValue, 500)
      }
      if (specArgs.valueExpression) {
        assert.ok(receipt.renderer.valueExpression && !('field' in receipt.renderer))
      }
      if (specArgs.template === 'color-size') {
        assert.equal(receipt.renderer.visualVariables?.size?.field, 'area')
      }
    }
  })

  await check('geo_smart_style template=color-size/unique-size 缺 secondaryField 时不得静默退化为无大小变量的渲染器', async () => {
    const id = 'layer-cs-nosecond'
    const toolP = tools.geo_smart_style.execute({ id, field: 'pop', template: 'color-size' }, execCtx).then(v => JSON.parse(v))
    const found = await pollItem(it => it.action === 'command' && it.command?.layerId === id, 15)
    if (!found) {
      const res = await toolP
      assert.equal(res.ok, false, 'host 缺 secondaryField 应明确拒绝')
      return
    }
    const cmd = found.command
    const layer = {
      geometryType: 'point', fields: [{ name: 'pop', type: 'double' }, { name: 'area', type: 'double' }],
      queryFeatures: async () => ({ features: [1, 2, 3, 4, 5].map(v => ({ attributes: { pop: v * 10, area: v * 2 } })) }),
    }
    const kernelRes = await core.sa.computeSmartSpecForLayer(layer, { ...cmd }, undefined)
    await postJson('/dsh-geo/api/command-result', { seq: found.seq, ok: true, data: { renderer: kernelRes.renderer, stats: kernelRes.stats } })
    const receipt = await toolP
    assert.equal(receipt.ok, true)
    assert.equal(receipt.renderer.visualVariables?.size?.enabled, true, `color-size 无 secondaryField 返回了不含 SizeVariable 的渲染器（stats.template=${receipt.stats?.template}），面板与工具行为不一致`)
  })

  

  

  

  

  // —— LayerStore 持久化与 geo_layers 摘要 ——
  await check('LayerStore 经 HTTP 持久化往返不丢 P2 字段，geo_layers 完整描述符与摘要符合 description 契约', async () => {
    const richDesc = {
      id: 'persist-rich-1',
      title: '丰富外观图层',
      sourceType: 'featureserver',
      ref: { kind: 'url', url: 'https://example.com/arcgis/rest/services/x/FeatureServer/0' },
      renderer: {
        type: 'class-breaks', valueExpression: '$feature.pop / $feature.area',
        classBreakInfos: [{ min: 0, max: 10, color: '#dbeafe' }, { min: 10, max: 50, color: '#1d4ed8' }],
        visualVariables: { size: { enabled: true, field: 'pop', minSize: 4, maxSize: 24, minValue: 0, maxValue: 100 } },
      },
      metadata: { source: 'qa', customNote: 'preserve-me' },
    }
    const dotDesc = {
      id: 'persist-dot-1', title: '点密度', sourceType: 'geojson', ref: { kind: 'inline', data: {} },
      renderer: { type: 'dot-density', field: 'pop', dotValue: 250, dotSize: 4, color: '#22c55e' },
    }
    const normDesc = {
      id: 'persist-norm-1', title: '归一化分级', sourceType: 'geojson', ref: { kind: 'inline', data: {} },
      renderer: { type: 'class-breaks', field: 'pop', normalizationField: 'area', classBreakInfos: [{ min: 0, max: 5, color: '#123456' }] },
    }
    const postRes = await postJson('/dsh-geo/api/layers', { layers: [richDesc, dotDesc, normDesc], session: sessionId })
    assert.equal(postRes.ok, true)
    assert.ok(fs.existsSync(path.join(tmpDataDir, 'layers.json')), 'layers.json 落盘到 DSH_GEO_CONFIG 同目录')

    // 新建独立 HTTP GET 读取（绕过内存缓存校验文件内容）
    const rawOnDisk = JSON.parse(fs.readFileSync(path.join(tmpDataDir, 'layers.json'), 'utf8'))
    assert.equal(rawOnDisk[sessionId].length, 3)
    const httpGet = await fetch(`${base}/dsh-geo/api/layers?session=${encodeURIComponent(sessionId)}`).then(r => r.json())
    assert.deepEqual(httpGet.layers.find(l => l.id === 'persist-rich-1'), richDesc, 'HTTP GET layers 从持久化恢复字段不丢')

    const all = JSON.parse(await tools.geo_layers.execute({}, execCtx))
    assert.equal(all.ok, true)
    const s1 = all.layers.find(l => l.id === 'persist-rich-1')
    assert.ok(s1)
    assert.equal(s1.renderer.valueExpression, '$feature.pop / $feature.area')
    const s2 = all.layers.find(l => l.id === 'persist-dot-1')
    assert.equal(s2.renderer.type, 'dot-density')
    assert.equal(s2.renderer.dotValue, 250)
    assert.deepEqual(s2.renderer.fields, ['pop'])
    const s3 = all.layers.find(l => l.id === 'persist-norm-1')
    assert.equal(s3.renderer.normalizationField, 'area')

    const full = JSON.parse(await tools.geo_layers.execute({ id: 'persist-rich-1' }, execCtx))
    assert.equal(full.ok, true)
    assert.deepEqual(full.layer, richDesc, 'geo_layers 带 id 返回完整 descriptor（含 visualVariables 等 P2 renderer 字段）')

    const missing = JSON.parse(await tools.geo_layers.execute({ id: 'no-such-id' }, execCtx))
    assert.equal(missing.ok, false)
    assert.equal(missing.error?.code, 'INVALID_REF')
  })

  await check('geo_update / geo_smart_style 工具描述与 README（中英文）同步包含 P2 关键参数与原地语义', () => {
    assert.ok(tools.geo_update.description.includes('opacity') && !tools.geo_update.description.includes('blendMode') && !tools.geo_update.description.includes('definitionExpression'))
    assert.ok(tools.geo_update.description.includes('原地'))
    assert.ok(tools.geo_smart_style.description.includes('dot-density') && tools.geo_smart_style.description.includes('valueExpression'))
    assert.ok(tools.geo_smart_style.description.includes('color-size') && tools.geo_smart_style.description.includes('valueExpression'))
    assert.ok(tools.geo_layers.description.includes('完整 descriptor'))

    for (const f of ['README.md', 'README.zh-CN.md']) {
      const txt = fs.readFileSync(path.join(root, f), 'utf8')
      for (const kw of ['dot-density', 'color-size', 'unique-size', 'valueExpression', 'secondaryField', 'geo_update']) {
        assert.ok(txt.includes(kw), `${f} 缺少 ${kw}`)
      }
    }
  })

  // —— 真实 React SSR 冒烟 ——
  await check('真实 React SSR：2 个 P2 相关组件 renderToStaticMarkup（字段弹窗与表达式编辑器已移除） 零崩溃、零 React key/DOM 属性告警', async () => {
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const ssrDir = path.join(tmpBuild, 'ssr')
    fs.mkdirSync(ssrDir, { recursive: true })
    const entry = path.join(ssrDir, 'entry.tsx')
    const out = path.join(ssrDir, 'out.mjs')
    fs.writeFileSync(entry, [
      `export { ColorPickerField } from '${posix(path.join(root, 'src/client/panel/ColorPickerField.tsx'))}'`,
      `export { LegendCard } from '${posix(path.join(root, 'src/client/panel/LegendCard.tsx'))}'`,
    ].join('\n') + '\n')
    await build({
      entryPoints: [entry], outfile: out, bundle: true, format: 'esm', platform: 'node', target: ['node22'],
      alias: { '@shared': path.join(root, 'src/shared') }, external: ['react', 'react-dom'], logLevel: 'silent',
    })
    const ui = await import(pathToFileURL(out).href)
    const { createElement: h } = React
    const noop = () => {}
    const cases = [
      ['ColorPickerField', h(ui.ColorPickerField, { color: '#ff6600', onChange: noop, onAlphaChange: noop })],
      ['LegendCard', h(ui.LegendCard, {
        layers: [{ id: 'dd', title: '人口点密度', legendVisible: true, renderer: { type: 'dot-density', field: 'pop', dotValue: 1000, color: '#2563eb' } }],
      })],
    ]
    const errors = []
    const origError = console.error
    console.error = (...args) => { errors.push(args.map(String).join(' ')) }
    try {
      for (const [name, el] of cases) {
        const html = renderToStaticMarkup(el)
        assert.ok(typeof html === 'string' && html.length > 20, `${name} SSR 输出非空 HTML`)
      }
    } finally {
      console.error = origError
    }
    assert.deepEqual(errors, [], `SSR React 警告：${errors.join(' | ')}`)
  })
} finally {
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmpDataDir, { recursive: true, force: true })
  fs.rmSync(tmpBuild, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA P2 HOST+SSR SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) process.exitCode = 1
else console.log('QA P2 HOST+SSR TEST PASSED')
