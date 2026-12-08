/**
 * Host smoke test: exercises the plugin's HTTP routes and tools without a
 * browser. Build the host first (`npm run build:host`); `npm test` does it.
 *
 * Covers: pending queue + render receipts, GeoJSON/Shapefile export,
 * workspace browsing + containment, uploads into the session workspace,
 * relative/attachment refs, and per-session layer persistence.
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { unzipSync } from 'fflate'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-geo-smoke-'))
// Isolate the persisted config/layer store so the test never touches ~/.dsh.
process.env.DSH_GEO_CONFIG = path.join(root, 'config.json')
const { apply } = await import('../lib/host/index.js')

const workspaceRoot = path.join(root, 'workspace')
const sessionCwd = path.join(root, 'session')
const dataDir = path.join(workspaceRoot, 'data')
const gdbDir = path.join(workspaceRoot, 'old.gdb')

await fs.mkdir(dataDir, { recursive: true })
await fs.mkdir(gdbDir, { recursive: true })
await fs.mkdir(sessionCwd, { recursive: true })

const points = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { name: '北京' }, geometry: { type: 'Point', coordinates: [116.4, 39.9] } },
    { type: 'Feature', properties: { name: '上海' }, geometry: { type: 'Point', coordinates: [121.47, 31.23] } },
    { type: 'Feature', properties: { name: '广州' }, geometry: { type: 'Point', coordinates: [113.26, 23.13] } },
  ],
}
const pointsText = JSON.stringify(points)
await fs.writeFile(path.join(workspaceRoot, 'points.geojson'), pointsText)
await fs.writeFile(path.join(workspaceRoot, 'note.md'), '# note\n')
await fs.writeFile(path.join(sessionCwd, 'session-only.geojson'), pointsText)

let handler = null
const tools = {}
const fakeSessions = new Map([['session-a', { header: { cwd: sessionCwd } }]])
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
  get: name => {
    if (name === 'sessions') return { get: id => fakeSessions.get(id) }
    if (name === 'sandboxPolicy') return { workspaceRoot }
    if (name === 'attachments') {
      return {
        fileHostPath: ref =>
          ref?.attachmentId === 'sha256:test' ? path.join(sessionCwd, 'session-only.geojson') : undefined,
      }
    }
    return undefined
  },
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}

apply(ctx)
if (!handler || !tools.geo_render || !tools.geo_probe) {
  console.error('FAIL: apply 未注册路由或工具')
  process.exit(1)
}

const server = http.createServer((req, res) => handler(req, res))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const post = (p, b) =>
  fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
const get = p => fetch(base + p).then(r => r.json())

let failed = false
const check = (ok, message, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${message}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`)
  if (!ok) failed = true
}

const collection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { name: '北京' }, geometry: { type: 'Point', coordinates: [116.4, 39.9] } },
    { type: 'Feature', properties: { name: '上海' }, geometry: { type: 'Point', coordinates: [121.47, 31.23] } },
    { type: 'Feature', properties: { name: '广州' }, geometry: { type: 'Point', coordinates: [113.26, 23.13] } },
  ],
}
const descriptor = {
  id: 'smoke-test',
  sourceType: 'geojson',
  ref: {
    kind: 'dataUri',
    dataUri: 'data:application/geo+json;base64,' + Buffer.from(JSON.stringify(collection)).toString('base64'),
  },
  title: '冒烟测试',
}
const execCtx = { agent: { session: { id: 'session-a' } } }

// 1. pending queue + receipts
const renderCall = tools.geo_render.execute({ descriptor }, execCtx).then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 800))
const pending = await get('/dsh-geo/api/pending?since=0')
const pendingOther = await get('/dsh-geo/api/pending?since=0&session=session-b')
check(pending.items.length === 1 && pending.items[0]?.descriptor?.id === 'smoke-test', 'pending 队列', pending.items.length)
check(pendingOther.items.length === 0, 'pending 会话过滤', pendingOther.items.length)

await post('/dsh-geo/api/render-status', {
  id: 'smoke-test',
  state: 'loaded',
  featureCount: 3,
  extent: [116.4, 23.13, 121.47, 39.9],
  wkid: 4326,
})
const receipt = await renderCall
check(
  receipt.ok && receipt.state === 'loaded' && receipt.featureCount === 3 && receipt.wkid === 4326,
  'geo_render 成功回执',
  receipt,
)

const failCall = tools.geo_render.execute({ descriptor: { ...descriptor, id: 'smoke-fail' } }, execCtx).then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 800))
await post('/dsh-geo/api/render-status', {
  id: 'smoke-fail',
  state: 'failed',
  error: { code: 'NETWORK_ERROR', message: '服务不可达' },
})
const failedReceipt = await failCall
check(
  failedReceipt.ok === false && failedReceipt.state === 'failed' && failedReceipt.error?.code === 'NETWORK_ERROR',
  'geo_render 失败回执',
  failedReceipt,
)

// 2. export
const exported = await post('/dsh-geo/api/export', { descriptor }).then(r => r.json())
check(exported.ok && Boolean(exported.url) && exported.featureCount === 3, 'GeoJSON 导出', exported)
if (exported.ok && exported.url) {
  const parsed = await (await fetch(base + exported.url)).json()
  check(parsed.features?.length === 3, '导出内容要素数', parsed.features?.length)
}
const shp = await post('/dsh-geo/api/export', { descriptor, format: 'shapefile' }).then(r => r.json())
check(shp.ok && /\.zip$/i.test(shp.name ?? ''), 'Shapefile 导出', shp)
if (shp.ok) {
  const entries = Object.keys(unzipSync(new Uint8Array(await (await fetch(base + shp.url)).arrayBuffer())))
  check(
    entries.some(n => n.endsWith('.shp')) && entries.some(n => n.endsWith('.dbf')) && entries.some(n => n.endsWith('.prj')),
    'Shapefile 包含 shp/dbf/prj',
    entries,
  )
}
const unsupported = await post('/dsh-geo/api/export', {
  descriptor: { id: 'x', sourceType: 'wms', ref: { kind: 'url', url: 'https://example.com/wms' }, wms: { layers: ['a'] } },
}).then(r => r.json())
check(unsupported.ok === false && unsupported.error?.code === 'UNSUPPORTED_FORMAT', '不支持类型拒绝导出', unsupported)

// 3. workspace browsing + containment
const wsRoot = await get('/dsh-geo/api/workspace?path=')
const wsSub = await get('/dsh-geo/api/workspace?path=' + encodeURIComponent('data'))
const wsEscape = await get('/dsh-geo/api/workspace?path=' + encodeURIComponent('../..'))
const wsSession = await get('/dsh-geo/api/workspace?path=&session=session-a')
check(
  wsRoot.ok &&
    wsRoot.entries?.some(e => e.name === 'points.geojson' && e.spatial) &&
    wsRoot.entries?.some(e => e.name === 'old.gdb' && e.spatial) &&
    wsRoot.entries?.some(e => e.name === 'note.md' && !e.spatial) &&
    wsSub.ok,
  '工作区浏览与空间类型识别',
)
check(wsEscape.ok === false, '工作区越界拒绝', wsEscape)
check(
  wsSession.ok && wsSession.root === sessionCwd && wsSession.entries?.some(e => e.name === 'session-only.geojson'),
  '按会话 cwd 解析工作区',
  wsSession,
)

// 4. uploads land in the session workspace
const geojsonBody = Buffer.from(pointsText).toString('base64')
const upload1 = await post('/dsh-geo/api/upload', { name: 'up.geojson', base64: geojsonBody, session: 'session-a' }).then(r => r.json())
const upload2 = await post('/dsh-geo/api/upload', { name: 'up.geojson', base64: geojsonBody, session: 'session-a' }).then(r => r.json())
const uploadSize = upload1.ref?.path ? await fs.stat(upload1.ref.path).then(s => s.size).catch(() => -1) : -1
check(
  upload1.ref?.kind === 'workspacePath' &&
    upload1.ref.path.startsWith(sessionCwd) &&
    upload1.ref.path === upload2.ref?.path &&
    uploadSize > 0,
  '上传落入会话工作区并去重',
  { ref: upload1.ref?.kind, size: uploadSize },
)

// 5. tool refs: relative path, escape, attachment
const relProbe = JSON.parse(await tools.geo_probe.execute({ path: 'session-only.geojson' }, execCtx))
const escapeProbe = JSON.parse(await tools.geo_probe.execute({ path: '../outside.geojson' }, execCtx))
const attachProbe = JSON.parse(await tools.geo_probe.execute({ attachmentId: 'sha256:test' }, execCtx))
const badAttach = JSON.parse(await tools.geo_probe.execute({ attachmentId: 'sha256:nope' }, execCtx))
const renderOutside = JSON.parse(
  await tools.geo_render.execute(
    { descriptor: { id: 'confine', sourceType: 'geojson', ref: { kind: 'workspacePath', path: '../outside.geojson' } } },
    execCtx,
  ),
)
check(relProbe.ok && relProbe.descriptor?.ref?.path === path.join(sessionCwd, 'session-only.geojson'), '相对路径探测', relProbe)
check(escapeProbe.error?.code === 'INVALID_REF' && renderOutside.error?.code === 'INVALID_REF', '越界路径拒绝')
check(attachProbe.ok && attachProbe.descriptor?.ref?.kind === 'attachment', '附件探测', attachProbe)
check(badAttach.error?.code === 'INVALID_REF', '无效附件拒绝', badAttach)

// 6. layer persistence + session isolation
const emptyLayers = await get('/dsh-geo/api/layers')
const saved = await post('/dsh-geo/api/layers', { layers: [descriptor] }).then(r => r.json())
const reloaded = await get('/dsh-geo/api/layers')
const scoped = await post('/dsh-geo/api/layers', { layers: [descriptor], session: 'session-a' }).then(r => r.json())
const scopeA = await get('/dsh-geo/api/layers?session=session-a')
const scopeB = await get('/dsh-geo/api/layers?session=session-b')
check(emptyLayers.layers?.length === 0, '初始图层存储为空', emptyLayers.layers?.length)
check(saved.ok && reloaded.layers?.length === 1 && reloaded.layers[0].id === 'smoke-test', '图层持久化读回')
check(scoped.ok && scopeA.layers?.length === 1 && scopeB.layers?.length === 0, '图层会话隔离')

server.close()
await fs.rm(root, { recursive: true, force: true })
console.log(failed ? 'HOST SMOKE TEST FAILED' : 'HOST SMOKE TEST PASSED')
process.exit(failed ? 1 : 0)
