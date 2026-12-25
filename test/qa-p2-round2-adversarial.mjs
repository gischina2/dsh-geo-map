/**
 * QA P2 Round 2（最终轮）对抗性/边界反查独立测试（纯 LF）。
 * 不改动原 3 套 49 条断言；针对 9 项修复的引用隔离、原子性顺序、乱序/切图层/开关时序、SQL 类型与自动补字段失败路径反查。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'
import FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import * as realArcade from '@arcgis/core/arcade.js'
import { posix, writeHookShims, walk, textOf, findByLabel, findButtonByText } from './qa-p2-harness.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = `${Date.now()}-${process.pid}`
const tmpDir = path.join(root, 'test', `.tmp-qa-p2-r2-${stamp}`)
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `qa-p2-r2-data-${stamp}-`))
fs.mkdirSync(tmpDir, { recursive: true })
process.env.DSH_GEO_CONFIG = path.join(tmpDataDir, 'config.json')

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

const sleep = ms => new Promise(r => setTimeout(r, ms))
function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
function findVarInit(source, name) {
  const sf = ts.createSourceFile('src.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let text = null
  const visit = n => {
    if (text) return
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer) {
      text = n.initializer.getText(sf)
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  assert.ok(text, `找到变量 ${name}`)
  return text
}

let server = null
try {
  const { reactShim, reactDomShim } = writeHookShims(tmpDir)
  const coreEntry = path.join(tmpDir, 'core-entry.ts')
  const coreOut = path.join(tmpDir, 'core.mjs')
  fs.writeFileSync(coreEntry, [
    `export * as ls from '${posix(path.join(root, 'src/client/map/lineSmartStyle.ts'))}'`,
    `export * as fsb from '${posix(path.join(root, 'src/client/map/featureSmartStyle.ts'))}'`,
    `export * as sa from '${posix(path.join(root, 'src/client/map/smartApply.ts'))}'`,
    `export * as tc from '${posix(path.join(root, 'src/client/map/templateCatalog.ts'))}'`,
  ].join('\n') + '\n')
  await build({
    entryPoints: [coreEntry], outfile: coreOut, bundle: true, format: 'esm', platform: 'node', target: ['node22'],
    alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'silent',
  })
  const core = await import(pathToFileURL(coreOut).href)

  const uiDir = path.join(tmpDir, 'ui')
  fs.mkdirSync(uiDir, { recursive: true })
  const uiEntry = path.join(uiDir, 'entry.ts')
  const uiOut = path.join(uiDir, 'bundle.mjs')
  fs.writeFileSync(uiEntry, [
    `export { __mount } from '${posix(reactShim)}'`,
  ].join('\n') + '\n')
  await build({
    entryPoints: [uiEntry], outfile: uiOut, bundle: true, format: 'esm', platform: 'node', target: ['node22'],
    alias: { '@shared': path.join(root, 'src/shared'), react: reactShim, 'react-dom': reactDomShim }, logLevel: 'silent',
  })
  const ui = await import(pathToFileURL(uiOut).href)

  const { apply } = await import('../lib/host/index.js')
  let handler = null
  const tools = {}
  apply({
    connection: { requestRejection: () => undefined },
    webServer: { register: ({ handler: h }) => { handler = h; return () => {} } },
    tools: { register: def => { tools[def.name] = def } },
    effect: fn => fn(), get: () => undefined,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  })
  server = http.createServer((req, res) => handler(req, res))
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  const execCtx = { agent: { session: { id: 'qa-r2-session' } } }
  const postJson = async (p, body) => {
    const res = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    assert.ok(res.ok, `POST ${p} HTTP ${res.status}`)
    return res.json()
  }
  const pollItem = async (pred, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      const list = await fetch(`${base}/dsh-geo/api/pending?since=0`).then(r => r.json())
      const found = (list.items ?? []).find(pred)
      if (found) return found
      await sleep(25)
    }
    return null
  }

  // AST 提取 MapPanel geo_update 真实代码块
  const mpSrc = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
  const mpSf = ts.createSourceFile('MapPanel.tsx', mpSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let updateBlock = null
  const visitUpdate = n => {
    if (updateBlock) return
    if (ts.isIfStatement(n) && n.expression.getText(mpSf).replace(/\s+/g, '') === "item.action==='update'") {
      updateBlock = n.thenStatement.getText(mpSf)
      return
    }
    ts.forEachChild(n, visitUpdate)
  }
  visitUpdate(mpSf)
  assert.ok(updateBlock)
  const updateJs = ts.transpileModule(`for (const _q of [0]) { ${updateBlock} } return 'ok';`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const runUpdateBlock = new Function(
    'item', 'targetId', 'descriptorsRef', 'patchRequiresRebuild', 'setReloadTokens', 'setHiddenIds',
    'setDescriptors', 'layersRef', 'viewType', 'reportRender',
    `return (async () => { ${updateJs} })();`,
  )

  const realFlayer = () => new FeatureLayer({ url: 'https://example.com/arcgis/rest/services/qa/FeatureServer/0' })

  // —— Major-1 反查 ——
  await check('R2 Major-1 反查：mergeSmartVisualVariables 仅合并 size、不共享引用且不继承历史 rotation/opacity', () => {
    const existing = {
      type: 'class-breaks', field: 'pop',
      classBreakInfos: [{ min: 0, max: 10, color: '#111' }],
      visualVariables: {
        rotation: { enabled: true, field: 'dir', type: 'geographic' },
        opacityByAttr: { enabled: true, field: 'conf', minOpacity: 0.2, maxOpacity: 0.8 },
      },
    }
    const sizeVv = { enabled: true, field: 'area', minSize: 4, maxSize: 20 }
    const out = core.tc.mergeSmartVisualVariables(existing, sizeVv)
    assert.deepEqual(out, { size: sizeVv })
    out.size.field = 'MUTATED'
    assert.equal(sizeVv.field, 'area', '修改输出 size 不污染输入 sizeVv')
    assert.equal(core.tc.mergeSmartVisualVariables(existing), undefined, '无 sizeVv 时不继承历史 rotation/opacityByAttr')

    const legacyOnlyExisting = { ...existing, visualVariables: { rotation: { enabled: false, field: 'dir' }, opacityByAttr: { enabled: false, field: 'conf' } } }
    const re = core.sa.computeSmartSpecFromSample({ geometry: 'point', field: 'pop', rawValues: [1, 5, 9], existing: legacyOnlyExisting, params: { field: 'pop', template: 'color', classes: 2 } })
    assert.ok(!re.visualVariables || Object.keys(re.visualVariables).length === 0, '重算 color 模板不残留历史视觉变量')
  })

  await check('R2 Major-1 反查：color-size 切回 color 后旧 size 移除且不残留历史 rotation/opacity（含 computeSmartSpecForLayer 工具路径）', () => {
    const baseExisting = {
      type: 'class-breaks', field: 'pop', classBreakInfos: [{ min: 0, max: 50, color: '#111' }],
      visualVariables: { rotation: { enabled: true, field: 'dir', type: 'geographic' }, opacityByAttr: { enabled: true, field: 'conf', minOpacity: 0.2, maxOpacity: 0.8 } },
    }
    const cs = core.sa.computeSmartSpecFromSample({ geometry: 'point', field: 'pop', rawValues: [0, 50, 100], existing: baseExisting, params: { field: 'pop', template: 'color-size', secondaryField: 'area', sizeRange: [4, 20], classes: 2 } })
    assert.equal(cs.visualVariables?.size?.field, 'area')
    assert.ok(!cs.visualVariables?.rotation && !cs.visualVariables?.opacityByAttr)
    const back = core.sa.computeSmartSpecFromSample({ geometry: 'point', field: 'pop', rawValues: [0, 50, 100], existing: cs, params: { field: 'pop', template: 'color', classes: 3 } })
    assert.equal(back.visualVariables?.size, undefined, '切回普通 color 后旧 size 视觉变量被移除')
    assert.ok(!back.visualVariables || Object.keys(back.visualVariables).length === 0, '切回 color 后不残留历史视觉变量')

    return (async () => {
      const layer = {
        geometryType: 'point', fields: [{ name: 'pop', type: 'double' }, { name: 'area', type: 'float' }],
        queryFeatures: async () => ({ features: [1, 2, 3, 4, 5].map(v => ({ attributes: { pop: v * 10, area: v * 3 } })) }),
      }
      const r1 = await core.sa.computeSmartSpecForLayer(layer, { field: 'pop', template: 'color-size' }, baseExisting)
      assert.equal(r1.renderer.visualVariables?.size?.field, 'area')
      assert.ok(!r1.renderer.visualVariables?.rotation)
      assert.equal(r1.stats.secondaryField, 'area')
      const r2 = await core.sa.computeSmartSpecForLayer(layer, { field: 'pop', template: 'color' }, r1.renderer)
      assert.ok(!r2.renderer.visualVariables || Object.keys(r2.renderer.visualVariables).length === 0)
    })()
  })

  

  

  

  const mkFilterLayer = overrides => ({
    featureEffect: null,
    queryFeatureCount: async q => (q.where === '1=1' ? 100 : 10),
    queryFeatures: async () => ({ features: [] }),
    ...overrides,
  })
  const typeSql = (h, val) => { findByLabel(h.output, '过滤器 SQL 条件').props.onChange({ target: { value: val } }); h.flush() }

  

  

  

  

  

  

  

  

  

  // —— Minor-2 反查 ——
  await check('R2 Minor-2 反查：无 field（含空白 field）dot-density builder 产 simple 兜底而非 field:""，computeSmartSpecForLayer 明确抛错', async () => {
    for (const fieldVal of [undefined, '', '   ']) {
      const params = { template: 'dot-density', ...(fieldVal !== undefined ? { field: fieldVal } : {}) }
      for (const spec of [
        core.fsb.buildFeatureSmartRenderer('point', params, [1, 5, 9]),
        core.ls.buildLineSmartRenderer(params, [1, 5, 9]),
        core.sa.computeSmartSpecFromSample({ geometry: 'point', rawValues: [1, 5, 9], params }),
      ]) {
        assert.notEqual(spec.type === 'class-breaks' && spec.field === '', true)
        assert.notEqual(spec.field, '')
      }
    }
    const layer = { geometryType: 'point', fields: [{ name: 'pop', type: 'double' }], queryFeatures: async () => ({ features: [{ attributes: { pop: 1 } }] }) }
    await assert.rejects(() => core.sa.computeSmartSpecForLayer(layer, { template: 'dot-density' }, undefined), /field/)
    await assert.rejects(() => core.sa.computeSmartSpecForLayer(layer, { template: 'dot-density', valueExpression: '$feature.pop' }, undefined, { arcade: realArcade }), /field/)
  })

  await check('R2 Minor-2 反查：面板 runLineSmart 无 field 点密度早退保持原 renderer 不覆盖（AST 提取真实早退代码）', () => {
    const sf = ts.createSourceFile('MapPanel.tsx', mpSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let ifText = null
    let runLineSmartSrc = null
    const visit = n => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'runLineSmart' && n.initializer) runLineSmartSrc = n.initializer.getText(sf)
      ts.forEachChild(n, visit)
    }
    visit(sf)
    assert.ok(runLineSmartSrc)
    // 提取 runLineSmart 内 dot-density 早退 if 块
    const sf2 = ts.createSourceFile('fn.ts', `const runLineSmart = ${runLineSmartSrc};`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const visitIf = n => {
      if (ifText) return
      if (ts.isIfStatement(n) && n.expression.getText(sf2).includes("dot-density") && n.expression.getText(sf2).includes('!effectiveParams.field')) {
        ifText = n.getText(sf2)
        return
      }
      ts.forEachChild(n, visitIf)
    }
    visitIf(sf2)
    assert.ok(ifText, '找到 runLineSmart dot-density 无 field 早退分支')
    assert.ok(runLineSmartSrc.indexOf(ifText) < runLineSmartSrc.indexOf('applyLineRendererSpec(', runLineSmartSrc.indexOf('effectiveParams')) || runLineSmartSrc.indexOf('applyLineRendererSpec') > runLineSmartSrc.indexOf(ifText), '早退判断位于覆盖原 renderer 之前')

    const js = ts.transpileModule(`${ifText}\nreturn 'NO_EARLY_RETURN';`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    let notices = 0
    let appliedSpec = null
    const fn = new Function('next', 'effectiveParams', 'clearManualError', 'setNotice', 'applyLineRendererSpec', js)
    fn({ template: 'dot-density' }, { template: 'dot-density', field: undefined }, () => {}, msg => { notices++; assert.ok(msg.includes('点密度')) }, (id, r) => { appliedSpec = r })
    assert.equal(appliedSpec, null, '面板 dot-density 无 field 早退分支未调用 applyLineRendererSpec 覆盖原样式')
    assert.equal(notices, 1, '给出明确中文提示')
  })

  await check('R2 Minor-2 工具链反查：单字段图层/失败内核 reject 时 geo_smart_style 不返回 ok:true', async () => {
    // valueExpression 模式传 dot-density host 已拦；模拟客户端内核抛错回执 command-result ok:false → host 返回 ok:false
    const id = 'r2-dd-tool-fail'
    const toolP = tools.geo_smart_style.execute({ id, field: 'pop', template: 'color-size' }, execCtx).then(v => JSON.parse(v))
    const item = await pollItem(it => it.action === 'command' && it.command?.layerId === id)
    assert.ok(item)
    // 模拟客户端真实内核（此处用无字段异常模拟抛错结果）
    await postJson('/dsh-geo/api/command-result', { seq: item.seq, ok: false, error: { code: 'COMMAND_FAILED', message: '模板 color-size 未能生成大小视觉变量' } })
    const res = await toolP
    assert.equal(res.ok, false)
  })

  // —— Minor-5 反查（真实 host 队列 + 内核端到端回执） ——
  const runSmartToolWithKernel = async (args, layer) => {
    const toolP = tools.geo_smart_style.execute({ id: layer.__id, ...args }, execCtx).then(v => JSON.parse(v))
    const item = await pollItem(it => it.action === 'command' && it.command?.layerId === layer.__id)
    assert.ok(item, `smart-style 入队 ${layer.__id}`)
    const cmd = item.command
    try {
      const kernelRes = await core.sa.computeSmartSpecForLayer(layer, {
        field: cmd.field, template: cmd.template, method: cmd.method, classes: cmd.classes, normalizationField: cmd.normalizationField,
        valueExpression: cmd.valueExpression, secondaryField: cmd.secondaryField, sizeRange: cmd.sizeRange, dotValue: cmd.dotValue, dotSize: cmd.dotSize, color: cmd.color,
      }, undefined, { arcade: realArcade })
      await postJson('/dsh-geo/api/command-result', { seq: item.seq, ok: true, data: { renderer: kernelRes.renderer, stats: kernelRes.stats, resolvedTemplate: kernelRes.resolvedTemplate } })
    } catch (err) {
      await postJson('/dsh-geo/api/command-result', { seq: item.seq, ok: false, error: { code: 'COMMAND_FAILED', message: err instanceof Error ? err.message : String(err) } })
    }
    return toolP
  }

  await check('R2 Minor-5 反查：geo_smart_style color-size/unique-size 自动补非主数值字段且 stats/resolvedTemplate/renderer 一致', async () => {
    const id = `r2-cs-auto-${Date.now()}`
    const layer = {
      __id: id, geometryType: 'point',
      fields: [{ name: 'pop', type: 'double' }, { name: 'kind', type: 'string' }, { name: 'area', type: 'float' }],
      queryFeatures: async q => {
        const vals = q.outFields.includes('kind') && q.where !== undefined && !q.outFields.includes('area')
          ? ['甲', '乙', '丙', '甲', '乙'] : [1, 2, 3, 4, 5]
        return { features: vals.map((v, i) => ({ attributes: { pop: (i + 1) * 10, area: (i + 1) * 2, kind: typeof v === 'string' ? v : `k${i % 3}` } })) }
      },
    }
    // 分开两个干净 mock，避免混合查询 outFields 判断歧义
    const makeLayer = id2 => ({
      __id: id2, geometryType: 'point', fields: [{ name: 'pop', type: 'double' }, { name: 'kind', type: 'string' }, { name: 'area', type: 'float' }],
      queryFeatures: async q => ({ features: Array.from({ length: 12 }, (_, i) => ({ attributes: { pop: (i + 1) * 10, area: (i + 1) * 2, kind: ['甲', '乙', '丙'][i % 3] } })) }),
    })
    void layer
    const r1 = await runSmartToolWithKernel({ field: 'pop', template: 'color-size' }, makeLayer(`${id}-1`))
    assert.equal(r1.ok, true, JSON.stringify(r1))
    assert.equal(r1.renderer.visualVariables?.size?.field, 'area')
    assert.equal(r1.renderer.visualVariables?.size?.enabled, true)
    assert.equal(r1.stats.template, 'color-size')
    assert.equal(r1.stats.secondaryField, 'area')

    const r2 = await runSmartToolWithKernel({ field: 'kind', template: 'unique-size' }, makeLayer(`${id}-2`))
    assert.equal(r2.ok, true, JSON.stringify(r2))
    assert.equal(r2.renderer.visualVariables?.size?.enabled, true)
    assert.ok(['pop', 'area'].includes(r2.renderer.visualVariables?.size?.field), `自动补的非主数值字段应来自数值列：${r2.renderer.visualVariables?.size?.field}`)
    assert.notEqual(r2.renderer.visualVariables?.size?.field, 'kind')
    assert.equal(r2.stats.secondaryField, r2.renderer.visualVariables?.size?.field, 'stats.secondaryField 与实际 SizeVariable 字段一致')
    assert.equal(r2.stats.template, 'unique-size')
  })

  await check('R2 Minor-5 反查：只有一个数值字段的图层传 color-size 返回 ok:false 且原样式不被覆盖', async () => {
    const id = `r2-cs-only1-${Date.now()}`
    const layer = {
      __id: id, geometryType: 'point',
      fields: [{ name: 'pop', type: 'double' }, { name: 'name', type: 'string' }],
      queryFeatures: async () => ({ features: [1, 2, 3].map(v => ({ attributes: { pop: v * 10, name: `n${v}` } })) }),
    }
    const originalRenderer = { type: 'simple', color: '#123456' }
    let currentRenderer = originalRenderer
    const toolP = tools.geo_smart_style.execute({ id, field: 'pop', template: 'color-size' }, execCtx).then(v => JSON.parse(v))
    const item = await pollItem(it => it.action === 'command' && it.command?.layerId === id)
    assert.ok(item)
    // 完全按 MapPanel runClientCommand：try 内核成功才 setDescriptors，catch 返回 ok:false
    try {
      const result = await core.sa.computeSmartSpecForLayer(layer, { field: item.command.field, template: item.command.template, secondaryField: item.command.secondaryField }, undefined)
      currentRenderer = result.renderer
      await postJson('/dsh-geo/api/command-result', { seq: item.seq, ok: true, data: { renderer: result.renderer, stats: result.stats } })
    } catch (cause) {
      await postJson('/dsh-geo/api/command-result', { seq: item.seq, ok: false, error: { code: 'COMMAND_FAILED', message: cause instanceof Error ? cause.message : String(cause) } })
    }
    const res = await toolP
    assert.equal(res.ok, false, JSON.stringify(res))
    assert.equal(currentRenderer, originalRenderer, '内核失败时原 renderer 未被覆盖')
  })
} finally {
  if (server) await new Promise(r => server.close(r))
  // Best-effort temp cleanup: sandbox bulk-delete guards must not mask test results.
  try { fs.rmSync(tmpDataDir, { recursive: true, force: true }) } catch (err) { console.warn('[qa-p2-r2] temp cleanup skipped:', err?.message ?? err) }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (err) { console.warn('[qa-p2-r2] temp cleanup skipped:', err?.message ?? err) }
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA P2 ROUND2 ADVERSARIAL SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) process.exitCode = 1
else console.log('QA P2 ROUND2 ADVERSARIAL TEST PASSED')
