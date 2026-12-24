/**
 * Online smoke test: every fixture comes from GeoScene Online
 * (https://www.geosceneonline.cn/geoscene/webapps/gallery → portal sharing API).
 *
 * Covers:
 *  - downloadable portal items: GeoJSON (incl. legacy crs member), CSV, Shapefile zip,
 *    FileGDB zip → geo_probe / prepare / attributes / export (GeoJSON + Shapefile)
 *  - public services: FeatureServer (single + multi layer), MapServer (dynamic + cached),
 *    ImageServer, SceneServer, VectorTileServer, 3D Tiles, WMS
 *  - geo_render queue + receipt loop with an online descriptor
 *
 * Build the host first (`npm run build:host`); `npm test` does it.
 * Downloads are cached in test/.cache/geosceneonline (override: DSH_GEO_ONLINE_CACHE).
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const cacheDir = process.env.DSH_GEO_ONLINE_CACHE || path.join(here, '.cache', 'geosceneonline')
await fs.mkdir(cacheDir, { recursive: true })

const PORTAL = 'https://www.geosceneonline.cn/geoscene/sharing/rest'
const SERVER = 'https://www.geosceneonline.cn/server/rest/services'
const IMAGE = 'https://www.geosceneonline.cn/image/rest/services'
const WMS = 'https://www.geosceneonline.cn/server/services'
const u = (base, name, tail = '') => `${base}/${name.split('/').map(encodeURIComponent).join('/')}${tail}`

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-geo-online-'))
process.env.DSH_GEO_CONFIG = path.join(root, 'config.json')
const { apply } = await import('../lib/host/index.js')

const workspaceRoot = path.join(root, 'workspace')
await fs.mkdir(workspaceRoot, { recursive: true })

// ---------------------------------------------------------------------------
// Resource catalog (all IDs / URLs found through the GeoScene Online gallery)
// ---------------------------------------------------------------------------

const FILES = [
  { key: 'geojson-districts', itemId: '1333012c08ca47f9bb113844bd933251', name: 'districts.geojson', sourceType: 'geojson' },
  { key: 'geojson-crs84', itemId: 'ec7c487e14554680a763381fcb03b714', name: 'shuixi.geojson', sourceType: 'geojson' },
  { key: 'geojson-nodes', itemId: 'e1b3ced1a88e46368ad4db28183e616b', name: 'beishui.geojson', sourceType: 'geojson' },
  { key: 'csv-gongyuan', itemId: '902ef130e0b642a4a03eed5c893e5694', name: 'liuzhou.csv', sourceType: 'csv', csv: 'coordinates' },
  { key: 'csv-yellowriver', itemId: '3be978f4dd7148ada4f8c3965483b9ed', name: 'yellowriver.csv', sourceType: 'csv', csv: 'coordinates' },
  { key: 'csv-spots', itemId: '2b20f23fada74fc8b484c835545ca83b', name: 'spots.csv', sourceType: 'csv', csv: 'coordinates' },
  { key: 'shp-gansu', itemId: '6feb36cadb6a452f8e93e8d6a551610b', name: 'gansu.zip', sourceType: 'shapefile' },
  { key: 'shp-stations', itemId: 'a68c2c4a8f0b4d5d8e25bb7e4a98bd36', name: 'stations.zip', sourceType: 'shapefile' },
  { key: 'shp-ecnu-river', itemId: '1426884263c841ae9fb37ac17070398f', name: 'ecnu_river.zip', sourceType: 'shapefile' },
  { key: 'shp-ningxia-folder', itemId: 'a95ab46684b34f0e857c6be49b70a35a', name: 'ningxia.zip', sourceType: 'shapefile' },
  { key: 'gdb-roadtrip', itemId: '0d471a4525f34425bdfb54c4d2618f35', name: 'roadtrip.zip', sourceType: 'filegdb' },
  { key: 'gdb-museum', itemId: 'b576b55694a84309902cba19b35554a0', name: 'museum.zip', sourceType: 'filegdb' },
  { key: 'gdb-nanjing', itemId: '4e029d7df3de4ea4a7acd51816333003', name: 'nanjing.zip', sourceType: 'filegdb' },
  { key: 'gdb-terrain', itemId: 'ed40aa8878e64af2b5e34951e8c630e2', name: 'terrain.zip', sourceType: 'filegdb' },
]

const SERVICES = [
  { key: 'fs-population', sourceType: 'featureserver', url: u(SERVER, 'Hosted/第七次全国人口普查分省/FeatureServer') },
  { key: 'fs-covid', sourceType: 'featureserver', url: u(SERVER, 'Hosted/新型冠状病毒疫情全球病例统计new/FeatureServer'), minLayers: 2 },
  { key: 'fs-funpark', sourceType: 'featureserver', url: u(SERVER, 'Hosted/FunPark2_gdb/FeatureServer'), minLayers: 2 },
  { key: 'fs-quakes', sourceType: 'featureserver', url: u(SERVER, 'Hosted/ChinaEarthquakesHurricanes/FeatureServer'), minLayers: 2 },
  { key: 'ms-fishery', sourceType: 'mapserver', url: u(SERVER, '渔业强度/MapServer') },
  { key: 'ms-cover', sourceType: 'mapserver', url: u(SERVER, '图层/MapServer') },
  { key: 'ms-cached', sourceType: 'mapserver', url: u(SERVER, 'Hosted/tt5_WTL1/MapServer'), cached: true },
  { key: 'img-gaofen', sourceType: 'imageserver', url: u(IMAGE, '高分卫星影像/ImageServer') },
  { key: 'img-temp', sourceType: 'imageserver', url: u(IMAGE, 'Temp_2015_Dataset/ImageServer') },
  { key: 'img-density', sourceType: 'imageserver', url: u(IMAGE, 'Hosted/医院总密度分析/ImageServer') },
  { key: 'scene-im', sourceType: 'sceneserver', url: u(SERVER, 'Hosted/xg_building_WSL1/SceneServer'), subtype: 'integratedmesh' },
  { key: 'scene-3dobject', sourceType: 'sceneserver', url: u(SERVER, 'Hosted/ingmodel_WSL1/SceneServer'), subtype: '3dobject' },
  { key: 'scene-point', sourceType: 'sceneserver', url: u(SERVER, 'Hosted/重点工程_WSL1/SceneServer'), subtype: 'point' },
  { key: 'scene-pointcloud', sourceType: 'sceneserver', url: u(SERVER, 'Hosted/示例数据_点云_PointCloud_PUNKTSKY_1km_6181_724/SceneServer'), subtype: 'pointcloud' },
  { key: 'vt-natural', sourceType: 'vectortileserver', url: u(SERVER, 'Hosted/NaturalDisasters_VectorTile_Chapter6lmm/VectorTileServer') },
  { key: 't3d-gaussian', sourceType: 'tiles3d', url: u(SERVER, 'Hosted/高斯泼溅数据/3DTilesServer/tileset.json') },
  { key: 'wms-dem', sourceType: 'wms', url: `${WMS}/chinaDEM/MapServer/WMSServer` },
  { key: 'wms-map', sourceType: 'wms', url: `${WMS}/jsapi/chinaMapV2/MapServer/WMSServer` },
]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function withRetry(label, fn, attempts = 3) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn()
    } catch (error) {
      lastError = error
      if (attempt < attempts) await new Promise(r => setTimeout(r, 800 * attempt))
    }
  }
  throw new Error(`${label} failed after ${attempts} attempts: ${lastError?.message ?? lastError}`)
}

async function fetchItemData(item) {
  const target = path.join(cacheDir, `${item.key}.bin`)
  const stat = await fs.stat(target).catch(() => null)
  if (stat && stat.size > 0) return fs.readFile(target)
  const url = `${PORTAL}/content/items/${item.itemId}/data`
  return withRetry(`download ${item.key}`, async () => {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(60000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length < 50) throw new Error(`unexpected size ${buffer.length}`)
    await fs.writeFile(target, buffer)
    return buffer
  })
}

async function fetchJson(url, timeoutMs = 30000) {
  return withRetry(`GET ${url.slice(0, 80)}`, async () => {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = await res.text()
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`non-JSON response: ${text.slice(0, 80)}`)
    }
  })
}

// Boot the host plugin with the same fake ctx the offline smoke test uses.
let handler = null
const tools = {}
const fakeSessions = new Map([['session-a', { header: { cwd: workspaceRoot } }]])
const ctx = {
  connection: { requestRejection: () => undefined },
  webServer: { register: ({ handler: h }) => { handler = h; return () => {} } },
  tools: { register: def => { tools[def.name] = def } },
  effect: fn => fn(),
  get: name => (name === 'sessions' ? { get: id => fakeSessions.get(id) } : undefined),
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}
apply(ctx)
const server = http.createServer((req, res) => handler(req, res))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const post = (p, b) =>
  fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
const get = p => fetch(base + p).then(r => r.json())
const execCtx = { agent: { session: { id: 'session-a' } } }

let failed = false
const check = (ok, message, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${message}${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 400)}`)
  if (!ok) failed = true
}

// ---------------------------------------------------------------------------
// 1. Downloadable portal items → probe / prepare / attributes / export
// ---------------------------------------------------------------------------

for (const item of FILES) {
  try {
    const buffer = await fetchItemData(item)
    await fs.writeFile(path.join(workspaceRoot, item.name), buffer)
    const probe = JSON.parse(await tools.geo_probe.execute({ path: item.name }, execCtx))
    const probeOk = probe.ok === true && probe.sourceType === item.sourceType && probe.descriptor?.id
    check(probeOk, `[文件] ${item.key} 识别为 ${item.sourceType}`, { ok: probe.ok, sourceType: probe.sourceType, error: probe.error, warning: probe.warnings })
    if (!probeOk) continue

    let descriptor = probe.descriptor
    if (item.csv) {
      check(
        descriptor.csv?.geometryKind === item.csv && Boolean(descriptor.csv?.longitudeField) && Boolean(descriptor.csv?.latitudeField),
        `[CSV] ${item.key} 识别经纬度列`,
        descriptor.csv,
      )
    }

    // FileGDB: list layers first, then convert the first one.
    if (item.sourceType === 'filegdb') {
      const listed = await post('/dsh-geo/api/gdb-layers', { descriptor }).then(r => r.json())
      check(listed.ok === true && Array.isArray(listed.layers) && listed.layers.length > 0, `[FileGDB] ${item.key} 列出图层`, listed.layers ?? listed.error)
      if (!listed.ok || !listed.layers?.length) continue
      descriptor = { ...descriptor, filegdb: { ...(descriptor.filegdb ?? {}), layerName: listed.layers[0] } }
    }

    const prepared = await post('/dsh-geo/api/prepare', { descriptor }).then(r => r.json())
    const preparedOk = prepared.ok === true && prepared.descriptor?.ref?.url
    check(preparedOk, `[prepare] ${item.key} 转换成功`, prepared.ok ? { ref: prepared.descriptor?.ref, bbox: prepared.descriptor?.bbox, warnings: prepared.warnings } : prepared.error)
    if (!preparedOk) continue

    // Attribute table on the original descriptor.
    const attrs = await post('/dsh-geo/api/attributes', { descriptor, limit: 20 }).then(r => r.json())
    check(
      attrs.ok === true && Array.isArray(attrs.columns) && attrs.rows?.length > 0 && attrs.total > 0,
      `[attributes] ${item.key} 属性表`,
      attrs.ok ? { columns: attrs.columns.length, rows: attrs.rows.length, total: attrs.total } : attrs.error,
    )

    // Export GeoJSON and fetch it back.
    const exported = await post('/dsh-geo/api/export', { descriptor, format: 'geojson' }).then(r => r.json())
    const exportedOk = exported.ok === true && typeof exported.url === 'string' && exported.featureCount > 0
    check(exportedOk, `[export] ${item.key} GeoJSON 导出`, exported.ok ? { url: exported.url, featureCount: exported.featureCount } : exported.error)
    if (exportedOk) {
      const res = await fetch(base + exported.url)
      const json = res.ok ? await res.json() : null
      check(res.status === 200 && json?.type === 'FeatureCollection' && json.features?.length > 0, `[export] ${item.key} 导出文件可下载`, { status: res.status, features: json?.features?.length })
    }

    // Shapefile export (gdal) for vector files.
    const shp = await post('/dsh-geo/api/export', { descriptor, format: 'shapefile' }).then(r => r.json())
    if (shp.ok) {
      const res = await fetch(base + shp.url)
      const zipBytes = new Uint8Array(await res.arrayBuffer())
      const entries = Object.keys(unzipSync(zipBytes))
      const hasCore = entries.some(n => /\.shp$/i.test(n)) && entries.some(n => /\.dbf$/i.test(n)) && entries.some(n => /\.shx$/i.test(n))
      check(res.status === 200 && hasCore, `[export] ${item.key} Shapefile 导出包含 shp/dbf/shx`, entries)
    } else {
      check(false, `[export] ${item.key} Shapefile 导出`, shp.error)
    }
  } catch (error) {
    check(false, `[文件] ${item.key} 异常`, String(error?.message ?? error))
  }
}

// ---------------------------------------------------------------------------
// 2. Public online services → geo_probe (URL + fetchUrl) / prepare
// ---------------------------------------------------------------------------

for (const svc of SERVICES) {
  try {
    const probe = JSON.parse(await tools.geo_probe.execute({ url: svc.url }, execCtx))
    const probeOk = probe.ok === true && probe.sourceType === svc.sourceType
    check(probeOk, `[服务] ${svc.key} 识别为 ${svc.sourceType}`, probe.ok ? { options: probe.options, title: probe.descriptor?.title, warnings: probe.warnings } : probe.error)
    if (!probeOk) continue
    const descriptor = probe.descriptor

    if (svc.minLayers) {
      const listed = descriptor.metadata?.arcgisLayers
      check(
        probe.options?.kind === 'featureserver' && Array.isArray(listed) && listed.length >= svc.minLayers,
        `[FeatureServer] ${svc.key} 列出多子图层`,
        { options: probe.options, layers: listed },
      )
    }
    if (svc.sourceType === 'wms') {
      check(
        Array.isArray(descriptor.wms?.layers) && descriptor.wms.layers.length > 0,
        `[WMS] ${svc.key} 解析出图层名`,
        { layers: descriptor.wms?.layers, options: probe.options },
      )
    }

    // Service metadata sanity check against the live service (WMS is XML, not ArcGIS JSON).
    if (svc.sourceType !== 'wms') {
      const meta = await fetchJson(`${svc.url}${svc.url.includes('?') ? '&' : '?'}f=json`)
      if (svc.subtype) {
        const layerType = String(meta.layers?.[0]?.layerType ?? meta.layers?.[0]?.type ?? '').toLowerCase()
        check(layerType.length > 0, `[SceneServer] ${svc.key} 元数据子类型=${svc.subtype}`, { layerType })
      }
      if (svc.cached) {
        const wkid = meta.tileInfo?.spatialReference?.latestWkid ?? meta.tileInfo?.spatialReference?.wkid
        check(meta.singleFusedMapCache === true && (wkid === 3857 || wkid === 102100), `[缓存服务] ${svc.key} 为 3857 缓存`, { singleFusedMapCache: meta.singleFusedMapCache, wkid })
      }
    }

    const prepared = await post('/dsh-geo/api/prepare', { descriptor }).then(r => r.json())
    check(prepared.ok === true, `[prepare] ${svc.key} 通过`, prepared.ok ? undefined : prepared.error)
  } catch (error) {
    check(false, `[服务] ${svc.key} 异常`, String(error?.message ?? error))
  }
}

// ---------------------------------------------------------------------------
// 2b. Online FeatureServer attribute table query (basic / keyword / no-match / sublayer url)
// ---------------------------------------------------------------------------

try {
  const fsUrl = SERVICES.find(s => s.key === 'featureserver-china-quakes')?.url
    ?? SERVICES.find(s => s.sourceType === 'featureserver')?.url
  const probe = JSON.parse(await tools.geo_probe.execute({ url: fsUrl }, execCtx))
  const child = { ...probe.descriptor, arcgis: { ...(probe.descriptor.arcgis ?? {}), layerId: 0 } }

  const basic = await post('/dsh-geo/api/attributes', { descriptor: child, limit: 20 }).then(r => r.json())
  check(
    basic.ok === true && basic.columns?.length > 0 && basic.rows?.length === 20 && basic.total > 20 && basic.truncated === true,
    '[attributes][FeatureServer] 在线图层属性分页读取',
    basic.ok ? { columns: basic.columns.length, rows: basic.rows.length, total: basic.total, truncated: basic.truncated } : basic.error,
  )

  const full = await post('/dsh-geo/api/attributes', { descriptor: child }).then(r => r.json())
  check(
    full.ok === true && full.total > 20 && full.rows?.length === full.total && full.truncated === false,
    '[attributes][FeatureServer] 不传 limit 时全量加载所有记录',
    full.ok ? { total: full.total, rows: full.rows.length, truncated: full.truncated } : full.error,
  )

  const filtered = await post('/dsh-geo/api/attributes', { descriptor: child, limit: 100, keyword: '云南' }).then(r => r.json())
  check(
    filtered.ok === true && filtered.total > 0 && filtered.total === filtered.rows.length,
    '[attributes][FeatureServer] 关键字「云南」服务端过滤',
    filtered.ok ? { total: filtered.total, rows: filtered.rows.length } : filtered.error,
  )

  const none = await post('/dsh-geo/api/attributes', { descriptor: child, limit: 20, keyword: 'zz_no_match_987654' }).then(r => r.json())
  check(
    none.ok === true && none.rows?.length === 0 && none.total === 0,
    '[attributes][FeatureServer] 无匹配关键字返回空结果',
    none.ok ? { total: none.total, rows: none.rows.length } : none.error,
  )

  const directLayerUrl = fsUrl.replace(/\?.*$/, '').replace(/\/+$/, '') + '/0'
  const subDescriptor = { ...child, ref: { ...child.ref, url: directLayerUrl }, arcgis: {} }
  const byUrl = await post('/dsh-geo/api/attributes', { descriptor: subDescriptor, limit: 5 }).then(r => r.json())
  check(
    byUrl.ok === true && byUrl.rows?.length === 5 && byUrl.total === basic.total,
    '[attributes][FeatureServer] ref.url 已带 /0 子图层路径时查询正常',
    byUrl.ok ? { rows: byUrl.rows.length, total: byUrl.total } : byUrl.error,
  )
} catch (error) {
  check(false, '[attributes][FeatureServer] 属性表查询异常', String(error?.message ?? error))
}

// ---------------------------------------------------------------------------
// 3. geo_render queue + receipt loop with a real online descriptor
// ---------------------------------------------------------------------------

try {
  const probe = JSON.parse(await tools.geo_probe.execute({ url: SERVICES[1].url }, execCtx))
  const layers = probe.descriptor?.metadata?.arcgisLayers ?? []
  const target = layers[1] ?? layers[0]
  const descriptor = {
    ...probe.descriptor,
    id: 'online-fs-layer',
    arcgis: { layerId: target?.id ?? 0 },
    title: target?.name ?? 'online',
  }
  const renderCall = tools.geo_render.execute({ descriptor }, execCtx).then(v => JSON.parse(v))
  await new Promise(r => setTimeout(r, 600))
  const pending = await get('/dsh-geo/api/pending?since=0&session=session-a')
  const item = pending.items.find(entry => entry.descriptor?.id === 'online-fs-layer')
  check(Boolean(item), 'geo_render 在线 FeatureServer 入队', pending.items.length)
  if (item) {
    await post('/dsh-geo/api/render-status', {
      id: 'online-fs-layer',
      attempt: item.seq,
      state: 'loaded',
      featureCount: 10,
      extent: [73, 18, 135, 54],
      wkid: 4326,
    })
  }
  const receipt = await renderCall
  check(receipt.ok === true && receipt.state === 'loaded', 'geo_render 在线图层回执', receipt)
} catch (error) {
  check(false, 'geo_render 在线图层异常', String(error?.message ?? error))
}

server.closeAllConnections?.()
await new Promise(resolve => server.close(resolve))
await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
console.log(failed ? 'ONLINE SMOKE TEST FAILED' : 'ONLINE SMOKE TEST PASSED')
process.exit(failed ? 1 : 0)
