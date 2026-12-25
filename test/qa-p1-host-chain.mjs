/**
 * QA P1 独立验收：geo_smart_style 工具 HTTP 队列 → ClientCommand → MapPanel 参数映射 → 共享内核 全链透传与一致性。
 * 需 lib/host 为最新（npm test 链先执行 build:host；单独运行前可执行 npm run build:host）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const stamp = `${Date.now()}-${process.pid}`
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-qa-p1-chain-${stamp}-`))
const tmpBuild = path.join(root, 'test', `.tmp-qa-p1-chain-${stamp}`)
fs.mkdirSync(tmpBuild, { recursive: true })
process.env.DSH_GEO_CONFIG = path.join(tmpRoot, 'config.json')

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
const execCtx = { agent: { session: { id: 'qa-p1-chain-session' } } }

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

async function pollCommand(layerId, maxTries = 80) {
  for (let i = 0; i < maxTries; i++) {
    const list = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
    const found = (list.items ?? []).find(item => item.action === 'command' && item.command?.layerId === layerId)
    if (found) return found
    await new Promise(r => setTimeout(r, 25))
  }
  return null
}

function extractClientCommandOptionsKeys() {
  const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
  const sf = ts.createSourceFile('MapPanel.tsx', mp, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let keys = null
  const visit = node => {
    if (keys) return
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'computeSmartSpecForLayer') {
      const obj = node.arguments[1]
      if (obj && ts.isObjectLiteralExpression(obj)) {
        keys = obj.properties.map(p => p.name && p.name.text).filter(Boolean)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  assert.ok(keys, 'MapPanel runClientCommand 调用 computeSmartSpecForLayer 的对象参数可解析')
  return keys
}

function buildRatioSample(pop, area) {
  const raw = []
  for (let i = 0; i < pop.length; i++) {
    const v = pop[i]
    const n = area?.[i]
    if (typeof v !== 'number' || !Number.isFinite(v)) continue
    if (area === undefined) raw.push(v)
    else if (typeof n === 'number' && Number.isFinite(n) && n !== 0) raw.push(v / n)
  }
  return raw
}

try {
  const entry = path.join(tmpBuild, 'entry.ts')
  const out = path.join(tmpBuild, 'smart.mjs')
  fs.writeFileSync(entry, [
    `export * from '${posix(path.join(root, 'src/client/map/lineSmartStyle.ts'))}'`,
    `export * as sa from '${posix(path.join(root, 'src/client/map/smartApply.ts'))}'`,
  ].join('\n'))
  await build({
    entryPoints: [entry], outfile: out, bundle: true, format: 'esm', platform: 'node', target: ['node22'],
    alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(out).href)
  const optionKeys = extractClientCommandOptionsKeys()

  await check('host 拒绝非递增/重复/空/非数值 manualBreaks 与非法 P1 参数且不入队', async () => {
    const badCases = [
      { field: 'pop', method: 'manual', manualBreaks: [20, 10] },
      { field: 'pop', method: 'manual', manualBreaks: [10, 10] },
      { field: 'pop', method: 'manual', manualBreaks: [NaN] },
      { field: 'pop', method: 'manual', manualBreaks: [] },
      { field: 'pop', method: 'manual', manualBreaks: ['10'] },
      { field: 'pop', roundClasses: -1 },
      { field: 'pop', stdDevMultiplier: 0.7 },
      { field: 'pop', classes: 0 },
      { field: 'pop', classes: 11 },
      { field: 'pop', normalizationField: '   ' },
    ]
    for (const [idx, args] of badCases.entries()) {
      const id = `qa-p1-bad-${idx}-${Date.now()}`
      const execPromise = tools.geo_smart_style.execute({ ...args, id }, execCtx).then(v => JSON.parse(v))
      // 若被错误入队，立即回执避免测试空等 15s
      const enqueuedItem = await pollCommand(id, 20)
      let res
      if (enqueuedItem) {
        await fetch(`${base}/dsh-geo/api/command-result`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seq: enqueuedItem.seq, ok: true, data: { renderer: { type: 'simple' } } }),
        })
        res = await execPromise
      } else {
        res = await execPromise
      }
      assert.equal(enqueuedItem, null, `非法入参不得入队 ${JSON.stringify(args)}`)
      assert.equal(res.ok, false, `应拒绝 ${JSON.stringify(args)}`)
      assert.equal(res.error?.code, 'INVALID_REF', `错误码应为 INVALID_REF，实际 ${JSON.stringify(res.error)}`)
    }
  })

  await check('host 运行时拒绝 schema enum 之外的非法 theme 且不入队', async () => {
    const id = `qa-p1-bad-theme-${Date.now()}`
    const execPromise = tools.geo_smart_style.execute({ id, field: 'pop', theme: 'bogus-theme' }, execCtx).then(v => JSON.parse(v))
    const enqueuedItem = await pollCommand(id, 20)
    let res
    if (enqueuedItem) {
      await fetch(`${base}/dsh-geo/api/command-result`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seq: enqueuedItem.seq, ok: true, data: { renderer: { type: 'simple' } } }),
      })
      res = await execPromise
    } else {
      res = await execPromise
    }
    assert.equal(enqueuedItem, null, '非法 theme 不得入队')
    assert.equal(res.ok, false)
    assert.equal(res.error?.code, 'INVALID_REF')
  })

  await check('geo_smart_style 全参数 schema→入队→MapPanel options→内核 deepEqual→回执 端到端透传', async () => {
    const cases = [
      {
        field: 'pop', template: 'color', method: 'std-dev', stdDevMultiplier: 0.5, classes: 7,
        rampId: 'rdbu', paletteId: 'earth', reverseRamp: true, theme: 'above-below', themeAnchor: 4, themeBandWidth: 2,
        roundClasses: 0.5, normalizationField: 'area',
      },
      {
        field: 'pop', template: 'color', method: 'manual', manualBreaks: [2, 5, 8],
        theme: 'above-below', themeAnchor: 5, reverseRamp: true, roundClasses: 0,
      },
      { field: 'pop', template: 'color', method: 'quantile', classes: 1, theme: 'center', themeBandWidth: 3 },
      { field: 'pop', template: 'size', method: 'equal-interval', classes: 10, reverseRamp: true, theme: 'high-to-low' },
      { field: 'name', template: 'unique', paletteId: 'earth', uniqueLimit: 50 },
    ]
    for (const [i, specArgs] of cases.entries()) {
      const id = `qa-p1-e2e-${i}-${Date.now()}`
      const p = tools.geo_smart_style.execute({ id, ...specArgs }, execCtx).then(v => JSON.parse(v))
      const found = await pollCommand(id)
      assert.ok(found, `命令入队: ${id}`)
      const cmd = found.command
      assert.equal(cmd.kind, 'smart-style')
      assert.equal(cmd.layerId, id)
      for (const [k, v] of Object.entries(specArgs)) {
        if (k === 'normalizationField' && cmd.normalizationField !== v) assert.equal(cmd.normalizationField, v.trim())
        else assert.deepEqual(cmd[k], v, `command.${k} 透传不匹配`)
      }

      const pop = specArgs.normalizationField ? [10, 20, 40, 80, 120, 160, 200] : [0, 2, 4, 6, 8, 10, 12, 15, 20]
      const area = [5, 5, 8, 10, 10, 20, 40] // ratios: 2,4,5,8,12,8,5
      const layer = {
        geometryType: 'polyline',
        fields: [{ name: 'pop', type: 'double' }, { name: 'area', type: 'double' }, { name: 'name', type: 'string' }],
        load: async () => {},
        queries: [],
        async queryFeatures(q) {
          this.queries.push(q)
          const vals = specArgs.template === 'unique' ? ['甲', '乙', '丙', '甲', '乙'] : pop
          const fieldKey = specArgs.field
          return { features: vals.map((v, idx) => ({ attributes: { [fieldKey]: v, pop: v, area: area[idx] } })) }
        },
      }

      // 按 MapPanel runClientCommand AST 提取的 options 构造实际参数
      const clientOptions = {}
      for (const k of optionKeys) clientOptions[k] = cmd[k]
      const result = await mod.sa.computeSmartSpecForLayer(layer, clientOptions, undefined)
      assert.ok(layer.queries.length >= 1, '客户端内核执行了字段查询')
      for (const q of layer.queries) assert.ok(q.outFields.includes(specArgs.field), `查询 outFields 含主字段`)

      // 期望：与面板直接 builder / computeSmartSpecFromSample 在相同样本和完整参数下 deepEqual
      const rawSample = specArgs.template === 'unique'
        ? ['甲', '乙', '丙', '甲', '乙']
        : buildRatioSample(pop, specArgs.normalizationField ? area : undefined)
      const expectedSpec = mod.sa.computeSmartSpecFromSample({
        geometryType: 'polyline', field: specArgs.field, rawValues: rawSample,
        params: { ...clientOptions },
      })
      assert.deepEqual(result.renderer, expectedSpec, `工具客户端结果与共享内核直接构建不一致（case ${i}）`)

      const postRes = await fetch(`${base}/dsh-geo/api/command-result`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seq: found.seq, ok: true, data: { renderer: result.renderer, stats: result.stats } }),
      })
      assert.ok(postRes.ok)
      const receipt = await p
      assert.equal(receipt.ok, true)
      assert.equal(receipt.state, 'applied')
      assert.deepEqual(receipt.renderer, expectedSpec)
      if (specArgs.normalizationField) {
        assert.ok(layer.queries[0].outFields.includes('area'), '查询 outFields 同时含 normalizationField=area')
        assert.equal(receipt.renderer.normalizationField, 'area')
      }
      if (specArgs.method === 'manual') {
        const cuts = receipt.renderer.classBreakInfos.slice(0, -1).map(b => b.max)
        assert.deepEqual(cuts, specArgs.manualBreaks, 'manual 断点精确保留')
      }
    }
  })

  await check('manualBreaks 越界三方口径一致：面板判非法时工具链不得静默回退等间距并覆盖当前 renderer', async () => {
    const samplePop = [0, 20, 40, 60, 80, 100] // min=0 max=100
    const originalRenderer = {
      type: 'class-breaks', field: 'pop',
      classBreakInfos: [{ min: 0, max: 100, color: '#123456', label: '原有样式' }], symbol: { width: 2 },
    }
    for (const [idx, mb] of [[-5, 20], [10, 500]].entries()) {
      const errText = mod.validateManualBreaks(mb, 0, 100)
      assert.ok(errText !== null, `前置确认：validateManualBreaks 判 ${JSON.stringify(mb)} 非法`)
      const id = `qa-p1-oob-${idx}-${Date.now()}`
      const toolPromise = tools.geo_smart_style.execute({ id, field: 'pop', method: 'manual', manualBreaks: mb }, execCtx).then(v => JSON.parse(v))
      const found = await pollCommand(id, 30)
      let currentRenderer = originalRenderer
      if (found) {
        // 模拟 MapPanel runClientCommand smart-style 分支：成功才 setDescriptors，失败保留原 renderer 并回执 ok:false
        const clientOptions = {}
        for (const k of optionKeys) clientOptions[k] = found.command[k]
        let clientPayload
        try {
          const r = await mod.sa.computeSmartSpecForLayer({
            geometryType: 'polyline', fields: [{ name: 'pop', type: 'double' }], load: async () => {},
            queryFeatures: async () => ({ features: samplePop.map(v => ({ attributes: { pop: v } })) }),
          }, clientOptions, originalRenderer)
          currentRenderer = r.renderer // MapPanel setDescriptors 覆盖 renderer
          clientPayload = { seq: found.seq, ok: true, data: { renderer: r.renderer, stats: r.stats } }
        } catch (cause) {
          clientPayload = { seq: found.seq, ok: false, error: { code: 'COMMAND_FAILED', message: String(cause?.message ?? cause) } }
        }
        await fetch(`${base}/dsh-geo/api/command-result`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(clientPayload),
        })
      }
      const toolRes = await toolPromise
      assert.equal(toolRes.ok, false,
        `越界 manualBreaks=${JSON.stringify(mb)} 不应成功应用（面板同输入非法红字不生效，工具链却返回 ok:true 并把原样式改成 ${JSON.stringify(currentRenderer.classBreakInfos?.map(b => [b.min, b.max]))}）`)
      assert.deepEqual(currentRenderer, originalRenderer, '非法 manualBreaks 不得覆盖当前生效 renderer')
    }
  })
} finally {
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
  fs.rmSync(tmpBuild, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA P1 HOST CHAIN SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) {
  process.exitCode = 1
} else {
  console.log('QA P1 HOST CHAIN TEST PASSED')
}
