/**
 * Host smoke test: exercises the plugin's HTTP routes and tools without a
 * browser. Build the host first (`npm run build:host`); `npm test` does it.
 *
 * Covers: pending queue + render receipts, GeoJSON/Shapefile export,
 * local/URL GeoJSON and coordinate CSV reprojection, DEM numeric/color-ramp
 * tiles, workspace browsing + containment, uploads into the session workspace,
 * relative/attachment refs, and per-session layer persistence.
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { unzipSync } from 'fflate'
import { writeArrayBuffer } from 'geotiff'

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
const mercatorOrigin = 20037508.342789244
const mercatorPoint = [
  (116.4 / 180) * mercatorOrigin,
  (Math.log(Math.tan(Math.PI / 4 + (39.9 * Math.PI) / 360)) / Math.PI) * mercatorOrigin,
]
const projectedGeoJson = {
  type: 'FeatureCollection',
  crs: { type: 'name', properties: { name: 'EPSG:3857' } },
  features: [
    { type: 'Feature', properties: { name: '北京' }, geometry: { type: 'Point', coordinates: mercatorPoint } },
  ],
}
const projectedGeoJsonText = JSON.stringify(projectedGeoJson)
await fs.writeFile(path.join(workspaceRoot, 'points.geojson'), pointsText)
await fs.writeFile(path.join(workspaceRoot, 'projected.geojson'), projectedGeoJsonText)
await fs.writeFile(path.join(workspaceRoot, 'projected.csv'), `name,x,y\n北京,${mercatorPoint[0]},${mercatorPoint[1]}\n`)
const demBuffer = await writeArrayBuffer(new Uint8Array([100, 200, 250, 0]), {
  width: 2,
  height: 2,
  GeographicTypeGeoKey: 4326,
  GTModelTypeGeoKey: 2,
  GTRasterTypeGeoKey: 2,
  ModelPixelScale: [90, 90, 0],
  ModelTiepoint: [0, 0, 0, -135, 45, 0],
  GDAL_NODATA: '0',
})
await fs.writeFile(path.join(workspaceRoot, 'dem.tif'), Buffer.from(demBuffer))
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

const server = http.createServer((req, res) => {
  if (req.url === '/remote-projected.geojson') {
    res.setHeader('Content-Type', 'application/geo+json')
    res.end(projectedGeoJsonText)
    return
  }
  handler(req, res)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const post = (p, b) =>
  fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
const get = p => fetch(base + p).then(r => r.json())
/** Queue attempt (seq) of a descriptor id; receipts must echo it back. */
async function attemptOf(id) {
  const list = await get('/dsh-geo/api/pending?since=0')
  return list.items.find(item => (item.descriptor?.id ?? item.id) === id)?.seq
}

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

// P0-2: 轻量 head 探测 + ack 消费，刷新后不再重放。
const headA = await get('/dsh-geo/api/pending/head?session=session-a')
const headB = await get('/dsh-geo/api/pending/head?session=session-b')
check(headA.ok && headA.count === 1 && headA.latestSeq > 0, 'pending head 会话 A 有新项', headA)
check(headB.ok && headB.count === 0, 'pending head 会话 B 为空', headB)
const acked = await post('/dsh-geo/api/pending/ack', { session: 'session-a', upTo: headA.latestSeq }).then(r => r.json())
check(acked.ok && acked.removed === 1, 'pending ack 消费', acked)
const afterAck = await get('/dsh-geo/api/pending?since=0&session=session-a')
check(afterAck.items.length === 0, 'ack 后刷新不重放', afterAck.items.length)

await post('/dsh-geo/api/render-status', {
  id: 'smoke-test',
  attempt: pending.items[0].seq,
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
  attempt: await attemptOf('smoke-fail'),
  state: 'failed',
  error: { code: 'NETWORK_ERROR', message: '服务不可达' },
})
const failedReceipt = await failCall
check(
  failedReceipt.ok === false && failedReceipt.state === 'failed' && failedReceipt.error?.code === 'NETWORK_ERROR',
  'geo_render 失败回执',
  failedReceipt,
)

// 1b. P0-1: 图层与地形回执分离。地形失败必须让工具返回 ok:false。
const terrainDescriptor = {
  id: 'smoke-terrain',
  sourceType: 'imageserver',
  ref: { kind: 'url', url: 'https://example.com/arcgis/rest/services/dem/ImageServer' },
  rasterRole: 'elevation',
  terrainEnabled: true,
}
const terrainCall = tools.geo_render.execute({ descriptor: terrainDescriptor }, execCtx).then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 300))
const terrainAttempt = await attemptOf('smoke-terrain')
await post('/dsh-geo/api/render-status', {
  id: 'smoke-terrain',
  attempt: terrainAttempt,
  role: 'layer',
  state: 'loaded',
})
const layerOnly = await Promise.race([terrainCall, new Promise(r => setTimeout(() => r('waiting'), 500))])
check(layerOnly === 'waiting', '只有图层回执时仍在等待地形', layerOnly)
await post('/dsh-geo/api/render-status', {
  id: 'smoke-terrain',
  attempt: terrainAttempt,
  role: 'terrain',
  state: 'failed',
  error: { code: 'NETWORK_ERROR', message: '地形服务不可达' },
})

const terrainReceipt = await terrainCall
check(
  terrainReceipt.ok === false &&
    terrainReceipt.state === 'loaded' &&
    terrainReceipt.terrain?.state === 'failed' &&
    terrainReceipt.error?.code === 'NETWORK_ERROR',
  '地形失败回执',
  terrainReceipt,
)

// 1c. P0-1: 同一 descriptor 重试不能命中上一条旧回执。
await post('/dsh-geo/api/render-status', { id: 'smoke-retry', state: 'loaded', featureCount: 9 })
const retryCall = tools.geo_render.execute(
  { descriptor: { ...descriptor, id: 'smoke-retry' } },
  execCtx,
).then(v => JSON.parse(v))
const stale = await Promise.race([retryCall, new Promise(r => setTimeout(() => r('waiting'), 500))])
check(stale === 'waiting', '重试不命中旧回执', stale)
await post('/dsh-geo/api/render-status', {
  id: 'smoke-retry',
  attempt: await attemptOf('smoke-retry'),
  state: 'loaded',
  featureCount: 2,
})
const retryReceipt = await retryCall
check(retryReceipt.state === 'loaded' && retryReceipt.featureCount === 2, '重试接受新回执', retryReceipt)

// 1d. 迟到的错误 attempt 回执不能唤醒新的等待。
const attemptCall = tools.geo_render.execute(
  { descriptor: { ...descriptor, id: 'smoke-attempt' } },
  execCtx,
).then(v => JSON.parse(v))
const attemptSeq = await attemptOf('smoke-attempt')
await post('/dsh-geo/api/render-status', {
  id: 'smoke-attempt',
  attempt: attemptSeq + 1000,
  state: 'loaded',
  featureCount: 7,
})
const wrongAttempt = await Promise.race([attemptCall, new Promise(r => setTimeout(() => r('waiting'), 400))])
check(wrongAttempt === 'waiting', '错误 attempt 回执被忽略', wrongAttempt)
await post('/dsh-geo/api/render-status', {
  id: 'smoke-attempt',
  attempt: attemptSeq,
  state: 'loaded',
  featureCount: 4,
})
const attemptReceipt = await attemptCall
check(
  attemptReceipt.state === 'loaded' && attemptReceipt.featureCount === 4,
  '正确 attempt 回执生效',
  attemptReceipt,
)

// 1d-2. geo_status / geo_update / geo_remove 协议。
const statusCall = JSON.parse(await tools.geo_status.execute({ id: 'smoke-attempt' }, execCtx))
check(
  statusCall.ok === true && statusCall.statuses.some(item => item.id === 'smoke-attempt' && item.state === 'loaded'),
  'geo_status 查询回执',
  statusCall.statuses.length,
)
const updateCall = tools.geo_update.execute({ id: 'smoke-attempt', patch: { title: '改名后' } }, execCtx).then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 300))
const updateSeq = (await get('/dsh-geo/api/pending?since=0&session=session-a')).items.find(
  item => item.action === 'update' && item.id === 'smoke-attempt',
)?.seq
check(typeof updateSeq === 'number', 'geo_update 入队 update 动作', updateSeq)
await post('/dsh-geo/api/render-status', { id: 'smoke-attempt', attempt: updateSeq, state: 'loaded' })
const updateReceipt = await updateCall
check(updateReceipt.ok === true && updateReceipt.state === 'loaded', 'geo_update 回执', updateReceipt)

const removeCall = tools.geo_remove.execute({ id: 'smoke-attempt' }, execCtx).then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 300))
const removeSeq = (await get('/dsh-geo/api/pending?since=0&session=session-a')).items.find(
  item => item.action === 'remove' && item.id === 'smoke-attempt',
)?.seq
check(typeof removeSeq === 'number', 'geo_remove 入队 remove 动作', removeSeq)
await post('/dsh-geo/api/render-status', { id: 'smoke-attempt', attempt: removeSeq, state: 'skipped', note: '图层不存在' })
const removeReceipt = await removeCall
check(removeReceipt.state === 'skipped', 'geo_remove 回执', removeReceipt)

// 1d-3. 入队前校验：错误地形类型与 XYZ 4326 必须直接报错，而不是排队后超时。
const badTerrain = JSON.parse(
  await tools.geo_render.execute(
    {
      descriptor: {
        id: 'bad-terrain',
        sourceType: 'wms',
        ref: { kind: 'url', url: 'https://example.com/geoserver/wms' },
        wms: { layers: ['a'] },
        terrainEnabled: true,
      },
    },
    execCtx,
  ),
)
check(badTerrain.ok === false && badTerrain.error?.code === 'INVALID_REF', '错误地形类型拒绝入队', badTerrain)
const badXyz = JSON.parse(
  await tools.geo_render.execute(
    {
      descriptor: {
        id: 'bad-xyz',
        sourceType: 'xyz',
        crs: 'EPSG:4326',
        ref: { kind: 'url', url: 'https://example.com/{z}/{x}/{y}.png' },
        xyz: { tileScheme: 'xyz' },
      },
    },
    execCtx,
  ),
)
check(badXyz.ok === false && badXyz.error?.code === 'UNSUPPORTED_FORMAT', 'XYZ 4326 拒绝入队', badXyz)
const invalidParameterDescriptors = [
  {
    id: 'bad-xyz-negative',
    sourceType: 'xyz',
    ref: { kind: 'url', url: 'https://example.com/{z}/{x}/{y}.png' },
    xyz: { tileScheme: 'xyz', minZoom: -1 },
  },
  {
    id: 'bad-xyz-range',
    sourceType: 'xyz',
    ref: { kind: 'url', url: 'https://example.com/{z}/{x}/{y}.png' },
    xyz: { tileScheme: 'xyz', minZoom: 12, maxZoom: 8 },
  },
  {
    id: 'bad-xyz-tile-size',
    sourceType: 'xyz',
    ref: { kind: 'url', url: 'https://example.com/{z}/{x}/{y}.png' },
    xyz: { tileScheme: 'xyz', tileSize: 0 },
  },
  {
    id: 'bad-wms-styles',
    sourceType: 'wms',
    ref: { kind: 'url', url: 'https://example.com/wms' },
    wms: { layers: ['a', 'b'], styles: ['default'] },
  },
  {
    id: 'bad-arcgis-layer',
    sourceType: 'featureserver',
    ref: { kind: 'url', url: 'https://example.com/FeatureServer' },
    arcgis: { layerId: -1 },
  },
  {
    id: 'bad-csv-delimiter',
    sourceType: 'csv',
    ref: { kind: 'url', url: 'https://example.com/points.csv' },
    csv: { geometryKind: 'coordinates', delimiter: '||' },
  },
]
for (const invalidDescriptor of invalidParameterDescriptors) {
  const result = JSON.parse(await tools.geo_render.execute({ descriptor: invalidDescriptor }, execCtx))
  check(result.ok === false && result.error?.code === 'INVALID_REF', `非法参数拒绝入队：${invalidDescriptor.id}`, result)
}

// 1e. 未打会话标签的任务不进入会话队列，只能由无会话调用看到。
void tools.geo_render
  .execute({ descriptor: { ...descriptor, id: 'smoke-untagged' } }, {})
  .then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 200))
const scopedPending = await get('/dsh-geo/api/pending?since=0&session=session-a')
const allPending = await get('/dsh-geo/api/pending?since=0')
check(
  !scopedPending.items.some(item => (item.descriptor?.id ?? item.id) === 'smoke-untagged') &&
    allPending.items.some(item => (item.descriptor?.id ?? item.id) === 'smoke-untagged'),
  '未打标签任务不跨会话',
  { scoped: scopedPending.items.length, all: allPending.items.length },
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

// 2a. attributes
const attributes = await post('/dsh-geo/api/attributes', { descriptor }).then(r => r.json())
check(
  attributes.ok &&
    Array.isArray(attributes.columns) &&
    attributes.columns.includes('name') &&
    attributes.rows?.length === 3 &&
    attributes.rows[0]?.name === '北京' &&
    attributes.total === 3 &&
    attributes.truncated === false,
  '读取图层属性表',
  attributes,
)
const attributesLimited = await post('/dsh-geo/api/attributes', { descriptor, limit: 1 }).then(r => r.json())
check(
  attributesLimited.ok && attributesLimited.rows?.length === 1 && attributesLimited.total === 3 && attributesLimited.truncated === true,
  '属性表行数上限与截断标记',
  attributesLimited,
)
const attributesUnsupported = await post('/dsh-geo/api/attributes', {
  descriptor: { id: 'x', sourceType: 'wms', ref: { kind: 'url', url: 'https://example.com/wms' }, wms: { layers: ['a'] } },
}).then(r => r.json())
check(attributesUnsupported.ok === false && attributesUnsupported.error?.code === 'UNSUPPORTED_FORMAT', '不支持类型拒绝属性表', attributesUnsupported)

// 2b. CRS normalisation: local/remote GeoJSON and ordinary coordinate CSV.
const preparedLocalGeoJson = await post('/dsh-geo/api/prepare', {
  descriptor: {
    id: 'projected-local',
    sourceType: 'geojson',
    ref: { kind: 'workspacePath', path: path.join(workspaceRoot, 'projected.geojson') },
  },
}).then(r => r.json())
const preparedRemoteGeoJson = await post('/dsh-geo/api/prepare', {
  descriptor: {
    id: 'projected-remote',
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${base}/remote-projected.geojson` },
  },
}).then(r => r.json())
const preparedCsv = await post('/dsh-geo/api/prepare', {
  descriptor: {
    id: 'projected-csv',
    sourceType: 'csv',
    crs: 'EPSG:3857',
    csv: { geometryKind: 'coordinates', longitudeField: 'x', latitudeField: 'y' },
    ref: { kind: 'workspacePath', path: path.join(workspaceRoot, 'projected.csv') },
  },
}).then(r => r.json())

async function projectedCoordinates(prepared) {
  if (!prepared.ok || !prepared.descriptor?.ref?.url) return null
  const collection = await (await fetch(base + prepared.descriptor.ref.url)).json()
  return collection.features?.[0]?.geometry?.coordinates ?? null
}
const localCoordinates = await projectedCoordinates(preparedLocalGeoJson)
const remoteCoordinates = await projectedCoordinates(preparedRemoteGeoJson)
const csvCoordinates = await projectedCoordinates(preparedCsv)
const nearBeijing = value =>
  Array.isArray(value) && Math.abs(value[0] - 116.4) < 0.000001 && Math.abs(value[1] - 39.9) < 0.000001
check(nearBeijing(localCoordinates), '本地 GeoJSON 旧版 crs 转 WGS84', localCoordinates)
check(nearBeijing(remoteCoordinates), 'URL GeoJSON 旧版 crs 转 WGS84', remoteCoordinates)
check(
  preparedCsv.descriptor?.sourceType === 'geojson' && nearBeijing(csvCoordinates),
  '普通坐标 CSV 按声明 crs 转 WGS84',
  csvCoordinates,
)

// 2c. DEM: numeric elevation tiles, NoData and foot-to-metre conversion.
async function readDemTile(verticalUnit) {
  const prepared = await post('/dsh-geo/api/prepare', {
    descriptor: {
      id: `dem-${verticalUnit}`,
      sourceType: 'geotiff',
      rasterRole: 'elevation',
      verticalUnit,
      ref: { kind: 'workspacePath', path: path.join(workspaceRoot, 'dem.tif') },
    },
  }).then(r => r.json())
  const jobId = prepared.descriptor?.metadata?.jobId
  if (!jobId) return { prepared }
  const response = await fetch(`${base}/dsh-geo/elevation/${jobId}/0/0/0.bin`)
  const pngResponse = await fetch(`${base}/dsh-geo/tiles/${jobId}/0/0/0.png`)
  const png = Buffer.from(await pngResponse.arrayBuffer())
  const buffer = Buffer.from(await response.arrayBuffer())
  const width = buffer.readUInt32LE(0)
  const height = buffer.readUInt32LE(4)
  const noDataValue = buffer.readDoubleLE(8)
  const values = []
  for (let index = 0; index < width * height; index += 1) values.push(buffer.readFloatLE(16 + index * 4))
  return { prepared, response, pngResponse, png, buffer, width, height, noDataValue, values }
}
const demMeters = await readDemTile('meter')
const demFeet = await readDemTile('foot')
const validMeters = demMeters.values?.filter(value => value !== demMeters.noDataValue && Number.isFinite(value)) ?? []
const hasDemNoData = demMeters.values?.some(value => value === demMeters.noDataValue)
check(
  demMeters.response?.status === 200 &&
    demMeters.width === 256 &&
    demMeters.height === 256 &&
    validMeters.some(value => value >= 99.9 && value <= 100.1) &&
    validMeters.some(value => value >= 249.9 && value <= 250.1) &&
    hasDemNoData,
  'DEM 输出 Float32 高程与 NoData',
  { min: Math.min(...validMeters), max: Math.max(...validMeters), noData: hasDemNoData },
)
check(
  demMeters.pngResponse?.status === 200 &&
    demMeters.png?.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'DEM 高程色带 PNG 可渲染',
  { status: demMeters.pngResponse?.status, bytes: demMeters.png?.length },
)
const conversionIndex = demMeters.values?.findIndex(
  (value, index) =>
    value !== demMeters.noDataValue &&
    demFeet.values?.[index] !== demFeet.noDataValue &&
    Math.abs(value - 100) < 0.1,
)
check(
  conversionIndex >= 0 && Math.abs(demFeet.values[conversionIndex] - 30.48) < 0.001,
  'DEM 英尺高程转换为米',
  conversionIndex >= 0 ? demFeet.values[conversionIndex] : null,
)

// 3. workspace browsing + containment
const wsRoot = await get('/dsh-geo/api/workspace?path=')
const wsSub = await get('/dsh-geo/api/workspace?path=' + encodeURIComponent('data'))
const wsEscape = await get('/dsh-geo/api/workspace?path=' + encodeURIComponent('../..'))
const wsSession = await get('/dsh-geo/api/workspace?path=&session=session-a')
check(
  wsRoot.ok &&
    wsRoot.entries?.some(e => e.name === 'points.geojson' && e.spatial) &&
    wsRoot.entries?.some(e => e.name === 'old.gdb' && e.spatial) &&
    !wsRoot.entries?.some(e => e.name === 'note.md') &&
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

// 用户图层组：随 /layers 按会话持久化、孤儿 groupId 自动清理、空分组定义可恢复、参数校验
const grpPost = await post('/dsh-geo/api/layers', {
  session: 'session-grp',
  groups: [
    { id: 'g-1', title: '专题图层组', expanded: true },
    { id: 'g-empty', title: '空分组', expanded: false },
    { id: 'g-1', title: '重复 id 被忽略', expanded: true },
  ],
  layers: [
    { ...descriptor, id: 'grp-layer-1', groupId: 'g-1' },
    { ...descriptor, id: 'grp-layer-orphan', groupId: 'g-missing' },
  ],
}).then(r => r.json())
const grpGet = await get('/dsh-geo/api/layers?session=session-grp')
const grpOther = await get('/dsh-geo/api/layers?session=session-grp-other')
const grpBad = await post('/dsh-geo/api/layers', { session: 'session-grp', layers: [], groups: 'not-array' })
const grpSavedIds = (grpGet.layers ?? []).map(l => l.id)
check(
  grpPost.ok &&
    grpGet.groups?.length === 2 &&
    grpGet.groups[0].title === '专题图层组' &&
    grpGet.groups[1].title === '空分组' &&
    grpGet.groups[1].expanded === false,
  '图层组元信息持久化与去重/默认值规范化',
  grpGet.groups,
)
check(
  grpGet.layers?.find(l => l.id === 'grp-layer-1')?.groupId === 'g-1' &&
    grpGet.layers?.find(l => l.id === 'grp-layer-orphan')?.groupId === undefined &&
    grpSavedIds.length === 2,
  'groupId 持久化与孤儿分组引用清理',
  grpGet.layers?.map(l => [l.id, l.groupId]),
)
check(
  grpOther.groups?.length === 0 && grpOther.layers?.length === 0,
  '图层组按会话隔离',
)
// 空图层列表时仍保留分组定义（空分组刷新不丢）
await post('/dsh-geo/api/layers', { session: 'session-grp', layers: [], groups: [{ id: 'g-empty', title: '空分组', expanded: false }] })
const grpEmptyKeep = await get('/dsh-geo/api/layers?session=session-grp')
check(grpEmptyKeep.layers?.length === 0 && grpEmptyKeep.groups?.length === 1, '空分组在零图层时仍持久化')
check(grpBad.status === 400, '非数组 groups 返回 400', grpBad.status)

const demJobId = demFeet.prepared?.descriptor?.metadata?.jobId
check(
  demJobId && demJobId === demMeters.prepared?.descriptor?.metadata?.jobId,
  '同一 DEM reload 复用稳定 jobId',
  demJobId,
)
if (demJobId) await post('/dsh-geo/api/jobs/clean', { jobIds: [demJobId] }).then(r => r.json())

// 7. 自定义底图配置持久化：imageserver 等类型不得被宿主 sanitize 丢弃（修复前会丢失）
const bmSave = await post('/dsh-geo/api/config', {
  basemaps: [
    { id: 'bm-img', name: '内网影像', type: 'imageserver', url: 'http://10.0.0.5/arcgis/rest/services/Ortho/ImageServer' },
    { id: 'bm-ms', name: '内网矢量', type: 'mapserver', url: 'http://10.0.0.5/arcgis/rest/services/Vectors/MapServer' },
    { id: 'bm-xyz', name: '内网瓦片', type: 'xyz', url: 'https://tiles.intranet/{z}/{x}/{y}.png' },
    { id: 'bm-bad-type', name: '坏类型', type: 'not-a-type', url: 'http://x' },
    { id: 'bm-bad-url', name: '坏地址', type: 'xyz', url: 'ftp://bad' },
  ],
}).then(r => r.json())
const bmConfig = await get('/dsh-geo/api/config')
const savedBasemaps = bmSave?.config?.basemaps ?? []
check(bmSave?.ok === true && Array.isArray(savedBasemaps), '底图配置保存返回 ok', bmSave?.ok)
check(savedBasemaps.some(b => b.id === 'bm-img' && b.type === 'imageserver'), 'imageserver 底图持久化未丢失', savedBasemaps)
check(savedBasemaps.some(b => b.id === 'bm-ms' && b.type === 'mapserver'), 'mapserver 底图持久化', savedBasemaps)
check(savedBasemaps.some(b => b.id === 'bm-xyz' && b.type === 'xyz'), 'xyz 底图持久化', savedBasemaps)
check(!savedBasemaps.some(b => b.id === 'bm-bad-type'), '非法类型底图被 sanitize 丢弃', savedBasemaps)
check(!savedBasemaps.some(b => b.id === 'bm-bad-url'), '非 http 底图 URL 被拒绝', savedBasemaps)
check(
  (bmConfig?.config?.basemaps ?? []).some(b => b.id === 'bm-img' && b.type === 'imageserver'),
  '读回配置保留 imageserver 底图',
  bmConfig?.config?.basemaps,
)

// 8. 默认不内置天地图 tk；代理把“无 tk / tk 无效 / 限流 / 上游异常”区分开
const { classifyTiandituUpstream } = await import('../lib/host/index.js')
const defaultTd = await get('/dsh-geo/api/config')
check(defaultTd.config?.tianditu?.hasKey === false, '默认配置不内置天地图 tk', defaultTd.config?.tianditu)
check(
  !('fallbackBasemap' in (defaultTd.config?.offline ?? {})),
  'offline 不再声明未实现的 fallbackBasemap',
  defaultTd.config?.offline,
)
const noKeyTile = await fetch(`${base}/dsh-geo/tianditu/vec/0/0/0.png`)
const noKeyBody = await noKeyTile.json().catch(() => ({}))
check(noKeyTile.status === 404 && noKeyBody.code === 'TIANDITU_NO_KEY', '未配置 tk 时代理返回明确错误码', noKeyBody)
check(classifyTiandituUpstream(200, 'image/png') === null, '正常图片瓦片不误判')
check(classifyTiandituUpstream(200, 'application/json') === 'TIANDITU_KEY_INVALID', '200 + JSON 错误体识别为 tk 问题')
check(classifyTiandituUpstream(200, 'text/xml; charset=utf-8') === 'TIANDITU_KEY_INVALID', '200 + XML 错误体识别为 tk 问题')
check(classifyTiandituUpstream(401, '') === 'TIANDITU_KEY_INVALID', '401 识别为 tk 问题')
check(classifyTiandituUpstream(403, '') === 'TIANDITU_KEY_INVALID', '403 识别为 tk 问题')
check(classifyTiandituUpstream(418, '') === 'TIANDITU_KEY_INVALID', '418 识别为 tk 问题（天地图无效 tk 实测返回 418）')
check(classifyTiandituUpstream(429, '') === 'TIANDITU_RATE_LIMITED', '429 识别为限流（优先于通用 4xx）')
check(classifyTiandituUpstream(500, '') === 'TIANDITU_UPSTREAM', '5xx 识别为上游异常（网络/服务问题）')

// 9. /api/probe 工作区包含校验（修复前可读取任意本地路径）
await fs.writeFile(path.join(root, 'outside.geojson'), pointsText)
const probeOutside = await post('/dsh-geo/api/probe', {
  path: path.join(root, 'outside.geojson'),
  session: 'session-a',
})
const probeOutsideBody = await probeOutside.json()
check(
  probeOutside.status === 400 && probeOutsideBody.error?.code === 'INVALID_REF',
  'probe 拒绝工作区外路径',
  probeOutsideBody.error,
)
const probeInside = await post('/dsh-geo/api/probe', {
  path: 'session-only.geojson',
  session: 'session-a',
}).then(r => r.json())
check(probeInside.ok === true, 'probe 允许会话工作区内相对路径', probeInside.ok)

// 10. limits 配置真正生效：conversionTimeoutMs 软超时
await post('/dsh-geo/api/config', { limits: { conversionTimeoutMs: 1 } }).then(r => r.json())
const timeoutDescriptor = {
  id: 'timeout-check',
  sourceType: 'geojson',
  ref: { kind: 'workspacePath', path: path.join(workspaceRoot, 'points.geojson') },
}
const timedOut = await post('/dsh-geo/api/prepare', { descriptor: timeoutDescriptor }).then(r => r.json())
check(timedOut.ok === false && timedOut.error?.code === 'CONVERT_TIMEOUT', 'conversionTimeoutMs 软超时生效', timedOut.error)
await post('/dsh-geo/api/config', { limits: { conversionTimeoutMs: 300000 } }).then(r => r.json())
const restoredPrepare = await post('/dsh-geo/api/prepare', { descriptor: timeoutDescriptor }).then(r => r.json())
check(restoredPrepare.ok === true, '恢复超时配置后 prepare 正常', restoredPrepare.ok)

// 12. 自定义底图数量上限（host 与弹窗同为 30 条）
const manyBasemaps = Array.from({ length: 35 }, (_, index) => ({
  id: `cap-${index}`,
  name: `底图${index}`,
  type: 'xyz',
  url: 'https://tiles.intranet/{z}/{x}/{y}.png',
}))
const capped = await post('/dsh-geo/api/config', { basemaps: manyBasemaps }).then(r => r.json())
check(capped.config?.basemaps?.length === 30, '自定义底图超过 30 条按上限截断', capped.config?.basemaps?.length)

// 13. T07 双入口一致性：对话专用工具（geo_smart_style / geo_attribute_table / geo_layers）
check(
  Boolean(tools.geo_smart_style && tools.geo_attribute_table && tools.geo_layers),
  '注册 T07 对话专用工具',
  Object.keys(tools),
)
const lastCommand = async () => {
  const list = await get('/dsh-geo/api/pending?since=0&session=session-a')
  return list.items.filter(item => item.action === 'command').pop()
}

// 13a. geo_smart_style：入队 command → 面板回执 renderer/stats
const badClasses = JSON.parse(
  await tools.geo_smart_style.execute({ id: 'smoke-test', field: 'name', classes: 99 }, execCtx),
)
check(badClasses.ok === false && badClasses.error?.code === 'INVALID_REF', 'geo_smart_style 拒绝越界 classes', badClasses.error)
const badMethod = JSON.parse(
  await tools.geo_smart_style.execute({ id: 'smoke-test', field: 'name', method: 'nope' }, execCtx),
)
check(badMethod.ok === false && badMethod.error?.code === 'INVALID_REF', 'geo_smart_style 拒绝未知 method', badMethod.error)
const styleCall = tools.geo_smart_style
  .execute({ id: 'smoke-test', field: 'name' }, execCtx)
  .then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 300))
const styleCmd = await lastCommand()
check(
  styleCmd?.command?.kind === 'smart-style' &&
    styleCmd.command.layerId === 'smoke-test' &&
    styleCmd.command.field === 'name' &&
    styleCmd.command.method === undefined,
  'geo_smart_style 入队 smart-style command',
  styleCmd?.command,
)
const styleHead = await get('/dsh-geo/api/pending/head?session=session-a')
check(styleHead.ok && styleHead.count >= 1, 'command 项对页签 watcher 可见', styleHead)
// 错误 seq 的回执不能唤醒本次等待。
await post('/dsh-geo/api/command-result', { seq: styleCmd.seq + 1000, ok: true, data: { renderer: { type: 'simple' } } })
const styleStale = await Promise.race([styleCall, new Promise(r => setTimeout(() => r('waiting'), 300))])
check(styleStale === 'waiting', '错误 seq 的 command 回执被忽略', styleStale)
const smartData = {
  id: 'smoke-test',
  field: 'name',
  renderer: {
    type: 'unique-value',
    field: 'name',
    values: [{ value: '北京', color: '#2dd4bf', label: '北京' }],
  },
  stats: {
    field: 'name',
    kind: 'categorical',
    sampled: 3,
    valid: 3,
    method: 'unique-value',
    categorical: { distinct: 3, limit: 8, top: [{ value: '北京', count: 1 }] },
  },
}
await post('/dsh-geo/api/command-result', { seq: styleCmd.seq, ok: true, data: smartData })
const styleReceipt = await styleCall
check(
  styleReceipt.ok === true &&
    styleReceipt.state === 'applied' &&
    styleReceipt.renderer?.type === 'unique-value' &&
    styleReceipt.stats?.categorical?.distinct === 3 &&
    styleReceipt.seq === undefined &&
    styleReceipt.attempt === styleCmd.seq,
  'geo_smart_style 回执包含 renderer 与 stats',
  styleReceipt,
)

// 13b. 面板拒绝命令（字段不存在）时工具返回 failed + 错误
const failStyleCall = tools.geo_smart_style
  .execute({ id: 'smoke-test', field: 'nope', method: 'class-breaks', classes: 6 }, execCtx)
  .then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 300))
const failStyleCmd = await lastCommand()
check(
  failStyleCmd.command?.method === 'class-breaks' && failStyleCmd.command?.classes === 6,
  'geo_smart_style 透传 method 与 classes',
  failStyleCmd.command,
)
await post('/dsh-geo/api/command-result', {
  seq: failStyleCmd.seq,
  ok: false,
  error: { code: 'COMMAND_FAILED', message: '字段「nope」没有可用取值，无法生成样式' },
})
const failStyleReceipt = await failStyleCall
check(
  failStyleReceipt.ok === false &&
    failStyleReceipt.state === 'failed' &&
    failStyleReceipt.error?.code === 'COMMAND_FAILED',
  'geo_smart_style 失败回执',
  failStyleReceipt,
)

// 13c. geo_attribute_table：打开（带关键词）与关闭
const tableCall = tools.geo_attribute_table
  .execute({ id: 'smoke-test', keyword: '北京' }, execCtx)
  .then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 300))
const tableCmd = await lastCommand()
check(
  tableCmd?.command?.kind === 'attribute-table' &&
    tableCmd.command.layerId === 'smoke-test' &&
    tableCmd.command.open === true &&
    tableCmd.command.keyword === '北京',
  'geo_attribute_table 入队 attribute-table command',
  tableCmd?.command,
)
await post('/dsh-geo/api/command-result', {
  seq: tableCmd.seq,
  ok: true,
  data: { id: 'smoke-test', open: true, keyword: '北京', title: '冒烟测试' },
})
const tableReceipt = await tableCall
check(
  tableReceipt.ok === true &&
    tableReceipt.state === 'opened' &&
    tableReceipt.keyword === '北京' &&
    tableReceipt.title === '冒烟测试',
  'geo_attribute_table 打开回执',
  tableReceipt,
)
const closeCall = tools.geo_attribute_table
  .execute({ id: 'smoke-test', visible: false }, execCtx)
  .then(v => JSON.parse(v))
await new Promise(r => setTimeout(r, 300))
const closeCmd = await lastCommand()
check(closeCmd?.command?.open === false && closeCmd.command?.keyword === undefined, 'geo_attribute_table 关闭命令', closeCmd?.command)
await post('/dsh-geo/api/command-result', { seq: closeCmd.seq, ok: true, data: { id: 'smoke-test', open: false } })
const closeReceipt = await closeCall
check(closeReceipt.ok === true && closeReceipt.state === 'closed', 'geo_attribute_table 关闭回执', closeReceipt)

// 13d. geo_layers：读取面板持久化状态（UI 端改动经 saveLayers 落盘后对对话可见）
const t07Layer = {
  ...descriptor,
  title: 'UI 改名后',
  renderer: smartData.renderer,
  popup: { title: '详情', fields: [{ name: 'name', label: '名称' }] },
  popupEnabled: true,
}
await post('/dsh-geo/api/layers', { session: 'session-a', layers: [t07Layer] })
const listed = JSON.parse(await tools.geo_layers.execute({}, execCtx))
check(
  listed.ok === true &&
    listed.layers?.length === 1 &&
    listed.layers[0].title === 'UI 改名后' &&
    listed.layers[0].renderer?.type === 'unique-value' &&
    listed.layers[0].renderer?.values === 1 &&
    listed.layers[0].popup?.title === '详情',
  'geo_layers 读到 UI 持久化的图层状态',
  listed.layers?.[0],
)
const one = JSON.parse(await tools.geo_layers.execute({ id: 'smoke-test' }, execCtx))
check(one.ok === true && one.layer?.id === 'smoke-test' && one.layer?.renderer?.type === 'unique-value', 'geo_layers 按 id 返回完整 descriptor', one.ok)
const missingLayer = JSON.parse(await tools.geo_layers.execute({ id: 'no-such-layer' }, execCtx))
check(missingLayer.ok === false && missingLayer.error?.code === 'INVALID_REF', 'geo_layers 不存在图层报错', missingLayer.error)

// 12. 超限请求体返回 413（修复前一律 500，前端看不出真实原因）。
// 放在最后：9MB 请求被中断后宿主会重置该 keep-alive 连接，避免影响后续用例。
const oversized = await post('/dsh-geo/api/layers', { layers: [], padding: 'x'.repeat(9 * 1024 * 1024) })
check(oversized.status === 413, '超限请求体返回 413 而非 500', oversized.status)

server.closeAllConnections?.()
await new Promise(resolve => server.close(resolve))
await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
console.log(failed ? 'HOST SMOKE TEST FAILED' : 'HOST SMOKE TEST PASSED')
process.exit(failed ? 1 : 0)
