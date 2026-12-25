/**
 * QA 独立测试：真实 host apply(ctx) 下 geo_smart_style 的 schema、description 与 execute 边界校验。
 * 先运行 `npm run build:host`（npm test 已内置），或直接跑本文件前确保 lib/host 为最新。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const stamp = Date.now()
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-qa-host-${stamp}-`))
process.env.DSH_GEO_CONFIG = path.join(tmpRoot, 'config.json')

const { apply } = await import('../lib/host/index.js')

let handler = null
const tools = {}
const ctx = {
  connection: { requestRejection: () => undefined },
  webServer: {
    register: ({ handler: h }) => {
      handler = h
      return () => {}
    },
  },
  tools: {
    register: def => {
      tools[def.name] = def
    },
  },
  effect: fn => fn(),
  get: () => undefined,
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}

apply(ctx)
assert.ok(tools.geo_smart_style, 'geo_smart_style 工具已注册')

const server = http.createServer((req, res) => handler(req, res))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const execCtx = { agent: { session: { id: 'qa-host-session' } } }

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

let layerSeq = 0
async function runValid(args, expectedCommandPatch) {
  const layerId = `qa-layer-${++layerSeq}`
  const callArgs = { ...args, id: layerId }
  const p = tools.geo_smart_style.execute(callArgs, execCtx).then(v => JSON.parse(v))
  let found = null
  for (let i = 0; i < 60; i++) {
    const list = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
    found = (list.items ?? []).find(item => item.action === 'command' && item.command?.layerId === layerId)
    if (found) break
    await new Promise(r => setTimeout(r, 20))
  }
  assert.ok(found, `有效入参必须产生入队命令: ${JSON.stringify(callArgs)}`)
  const cmd = found.command
  assert.equal(cmd.kind, 'smart-style')
  if (expectedCommandPatch) {
    for (const [k, v] of Object.entries(expectedCommandPatch)) {
      if (v === undefined) assert.equal(cmd[k], undefined, `command.${k} 应为 undefined`)
      else assert.deepEqual(cmd[k], v, `command.${k} 不匹配`)
    }
  }
  const postRes = await fetch(`${base}/dsh-geo/api/command-result`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seq: found.seq, ok: true, data: { renderer: { type: 'simple' }, stats: { sampled: 0 } } }),
  })
  assert.ok(postRes.ok, `回执 POST 成功: ${postRes.status}`)
  const receipt = await p
  assert.equal(receipt.ok, true)
  assert.equal(receipt.state, 'applied')
  assert.equal(receipt.attempt, found.seq)
  return { command: cmd, receipt }
}

async function runInvalid(args, label) {
  const layerId = `qa-bad-${++layerSeq}`
  const finalArgs = args && 'id' in args ? args : { ...args, id: layerId }
  const res = JSON.parse(await tools.geo_smart_style.execute(finalArgs, execCtx))
  assert.equal(res.ok, false, `${label} 必须拒绝，实际返回 ${JSON.stringify(res)}`)
  assert.equal(res.error?.code, 'INVALID_REF', `${label} 错误码应为 INVALID_REF，实际 ${res.error?.code}`)
  const list = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
  const targetLayerId = finalArgs.id ?? layerId
  const enqueued = targetLayerId ? (list.items ?? []).some(item => item.command?.layerId === targetLayerId) : false
  assert.equal(enqueued, false, `${label} 拒绝时不得向队列写入命令`)
}

try {
  await check('geo_smart_style schema required/enum/description 与实现一致', () => {
    const schema = tools.geo_smart_style.parameters
    assert.deepEqual(schema.required, ['id'])
    assert.deepEqual(schema.properties.method.enum, ['auto', 'unique', 'class-breaks', 'natural-breaks', 'equal-interval', 'quantile', 'std-dev', 'manual'])
    assert.deepEqual(schema.properties.template.enum, ['location', 'color', 'size', 'unique', 'heatmap', 'dot-density', 'color-size', 'unique-size'])
    assert.ok(schema.properties.classes.description.includes('1..10'))
    assert.ok(tools.geo_smart_style.description.includes('1..10') && !tools.geo_smart_style.description.includes('2..7') && tools.geo_smart_style.description.includes('10000'))
  })

  await check('classes 边界（P1 1..10）：0/11/99/NaN/Infinity/abc/null 拒绝，1/10/2/7/2.5 行为核验', async () => {
    for (const c of [0, 11, 99, NaN, Infinity, 'abc', null]) {
      await runInvalid({ id: 'x', field: 'pop', classes: c }, `classes=${String(c)}`)
    }
    const c1 = await runValid({ field: 'pop', classes: 1 }, { classes: 1 })
    const c10 = await runValid({ field: 'pop', classes: 10 }, { classes: 10 })
    assert.equal(c1.command.classes, 1)
    assert.equal(c10.command.classes, 10)
    const c2 = await runValid({ field: 'pop', classes: 2 }, { classes: 2 })
    const c7 = await runValid({ field: 'pop', classes: 7 }, { classes: 7 })
    assert.equal(c2.receipt.state, 'applied')
    assert.equal(c7.command.classes, 7)
    const c25 = await runValid({ field: 'pop', classes: 2.5 }, { classes: 3 })
    assert.ok(Number.isInteger(c25.command.classes))
  })

  await check('field 缺失矩阵：location/heatmap 通过，color/size/unique/无 template 拒绝，缺 id 拒绝', async () => {
    await runInvalid({ id: 'x' }, '无 field 无 template')
    await runInvalid({ id: 'x', template: 'color' }, 'template=color 无 field')
    await runInvalid({ id: 'x', template: 'size' }, 'template=size 无 field')
    await runInvalid({ id: 'x', template: 'unique' }, 'template=unique 无 field')
    await runInvalid({ id: undefined, field: 'pop' }, '缺 id')

    const loc = await runValid({ template: 'location' }, { template: 'location', field: undefined })
    assert.equal(loc.receipt.field, undefined, 'location 无 field 回执不伪造 field 字段')
    await runValid({ template: 'heatmap' }, { template: 'heatmap', field: undefined })
    await runValid({ template: 'heatmap', field: 'pop', rampId: 'viridis' }, { template: 'heatmap', field: 'pop', rampId: 'viridis' })
    await runInvalid({ field: 'a', template: 'bogus' }, '非法 template')
  })

  await check('旧 method 三值与 5 种分级 method 全部兼容透传，P1 新参数透传，未知 method/非法 manualBreaks 拒绝', async () => {
    for (const m of ['auto', 'unique', 'class-breaks', 'natural-breaks', 'equal-interval', 'quantile', 'std-dev']) {
      await runValid({ field: 'pop', method: m }, { method: m })
    }
    await runValid({ field: 'pop', method: 'manual', manualBreaks: [10, 20, 30] }, { method: 'manual', manualBreaks: [10, 20, 30] })
    for (const m of ['bogus']) {
      await runInvalid({ field: 'name', method: m }, `method=${m}`)
    }
    for (const mb of [[20, 10], [10, 10], [Number.NaN], [], ['10']]) {
      await runInvalid({ field: 'pop', method: 'manual', manualBreaks: mb }, `manualBreaks=${JSON.stringify(mb)}`)
    }
    await runInvalid({ field: 'pop', roundClasses: -1 }, 'roundClasses=-1')
    await runValid(
      { field: 'pop', template: 'color', method: 'std-dev', classes: 6, stdDevMultiplier: 0.5, reverseRamp: true, normalizationField: 'area', roundClasses: 10, theme: 'above-below', themeAnchor: 50 },
      { field: 'pop', template: 'color', method: 'std-dev', classes: 6, stdDevMultiplier: 0.5, reverseRamp: true, normalizationField: 'area', roundClasses: 10, theme: 'above-below', themeAnchor: 50 },
    )
    await runValid(
      {
        field: 'name',
        template: 'unique',
        method: 'quantile',
        classes: 4,
        rampId: 'blue',
        paletteId: 'earth',
        theme: 'diverging',
        uniqueLimit: 50,
      },
      { field: 'name', template: 'unique', method: 'quantile', classes: 4, rampId: 'blue', paletteId: 'earth', theme: 'diverging', uniqueLimit: 50 },
    )
  })
} finally {
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA HOST SMART STYLE SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length > 0) {
  process.exitCode = 1
} else {
  console.log('QA P0 HOST SMART STYLE TEST PASSED')
}
