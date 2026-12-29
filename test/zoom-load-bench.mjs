/**
 * 缩放时「数据 / 标注加载慢」压测（真实 MapPanel + ArcGIS WebGL + 模拟远程 FeatureServer / MapServer）。
 *
 * 场景：
 * - local-geojson：6 万个中文名幼儿园点（本地 URL GeoJSON，带 labeling），模拟缩放时标注恢复与抽样；
 * - remote-feature：8 万个远程 FeatureServer 点（每次响应模拟 80ms 网络延迟），同时模拟动态 MapServer 底图 export；
 * - 记录缩放停止后的：labelsVisible 恢复时间、抽样 where 稳定时间、数据/视图空闲时间、
 *   视觉标注像素达到稳定值 85% 的时间、mock 服务请求数/字节数/outFields、maxLongTask 与 maxFrameGap。
 *
 * 用法（独立手动压测，不进 npm test）：
 *   node test/zoom-load-bench.mjs
 *   BENCH_OUT=.temp/zoom-bench/before.json node test/zoom-load-bench.mjs
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { startQaServer } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOCAL_COUNT = Number(process.env.BENCH_LOCAL_COUNT || 60000)
const REMOTE_COUNT = Number(process.env.BENCH_REMOTE_COUNT || 80000)
const MOCK_DELAY_MS = Number(process.env.MOCK_DELAY_MS || 80)
const LABEL = process.env.BENCH_LABEL || 'baseline'
const TIMEOUT = 60000

/** 围绕西安生成幼儿园式中文点要素（均匀网格 + 确定性抖动，保证各缩放级别都有密集分布）。 */
function makePoints(count) {
  const features = new Array(count)
  let seed = 20241229
  const rand = () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const prefixes = ['西围', '周宋', '高新', '雁塔', '曲江', '未央', '长安', '莲湖']
  for (let i = 0; i < count; i++) {
    const urban = i % 10 < 6
    const spreadX = urban ? 0.11 : 1.3
    const spreadY = urban ? 0.09 : 0.9
    const lon = 108.94 + (rand() - 0.5) * 2 * spreadX
    const lat = 34.34 + (rand() - 0.5) * 2 * spreadY
    features[i] = {
      type: 'Feature',
      properties: {
        name: `${prefixes[i % prefixes.length]}幼儿园${i % 1000}`,
        kind: '幼儿园',
        value: (i % 500) + 1,
        note: `备注${i % 50}`,
      },
      geometry: { type: 'Point', coordinates: [Number(lon.toFixed(6)), Number(lat.toFixed(6))] },
    }
  }
  return { type: 'FeatureCollection', features }
}

function toMercator(lon, lat) {
  const x = (lon / 180) * 20037508.342789244
  const latRad = (lat * Math.PI) / 180
  const y = (Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / Math.PI) * 20037508.342789244
  return [x, y]
}

function fromMercator(x, y) {
  const lon = (x / 20037508.342789244) * 180
  const lat = ((2 * Math.atan(Math.exp((y / 20037508.342789244) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
  return [lon, lat]
}

async function startMockServer(localFc, remoteFc, delayMs) {
  const reqLog = []
  const state = { active: 0, lastFinishedAt: 0 }

  // 预计算 Web Mercator 坐标，减少每次查询转换开销
  const localMerc = localFc.features.map(f => toMercator(f.geometry.coordinates[0], f.geometry.coordinates[1]))
  const remoteMerc = remoteFc.features.map(f => toMercator(f.geometry.coordinates[0], f.geometry.coordinates[1]))

  const extraFields = Array.from({ length: 30 }, (_, i) => ({
    name: `extra_${i}`,
    type: 'esriFieldTypeString',
    alias: `extra_${i}`,
    length: 256,
  }))
  const fields = [
    { name: 'OBJECTID', type: 'esriFieldTypeOID', alias: 'OBJECTID' },
    { name: 'name', type: 'esriFieldTypeString', alias: 'name', length: 128 },
    { name: 'kind', type: 'esriFieldTypeString', alias: 'kind', length: 32 },
    { name: 'value', type: 'esriFieldTypeDouble', alias: 'value' },
    { name: 'note', type: 'esriFieldTypeString', alias: 'note', length: 128 },
    ...extraFields,
  ]

  // 256x256 淡黄底色底图 PNG
  const basePng = new PNG({ width: 256, height: 256 })
  for (let i = 0; i < basePng.data.length; i += 4) {
    basePng.data[i] = 245
    basePng.data[i + 1] = 242
    basePng.data[i + 2] = 204
    basePng.data[i + 3] = 255
  }
  const basePngBuf = PNG.sync.write(basePng)

  const parseEnvelope = (params) => {
    if (!params.geometry) return null
    try {
      const g = JSON.parse(params.geometry)
      const sr = g.spatialReference?.wkid ?? Number(params.inSR) ?? 4326
      if (g.xmin !== undefined) {
        const isMerc = sr === 3857 || sr === 102100 || sr === 102113
        const [xmin, ymin] = isMerc ? fromMercator(g.xmin, g.ymin) : [g.xmin, g.ymin]
        const [xmax, ymax] = isMerc ? fromMercator(g.xmax, g.ymax) : [g.xmax, g.ymax]
        return { xmin, ymin, xmax, ymax }
      }
    } catch {}
    return null
  }

  const server = http.createServer((req, res) => {
    const startedAt = Date.now()
    state.active += 1
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const params = Object.fromEntries(url.searchParams.entries())
      if (req.method === 'POST') {
        const body = Buffer.concat(chunks).toString('utf8')
        for (const [k, v] of new URLSearchParams(body).entries()) if (!(k in params)) params[k] = v
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
          'Access-Control-Allow-Headers': '*',
        })
        state.active -= 1
        state.lastFinishedAt = Date.now()
        res.end()
        return
      }

      const pathname = url.pathname
      let bodyBuf = null
      let contentType = 'application/json; charset=utf-8'
      let kind = 'other'
      const finish = () => {
        const bytes = bodyBuf ? bodyBuf.length : 0
        reqLog.push({
          t: startedAt,
          pathname,
          kind,
          outFields: params.outFields ?? null,
          returnGeometry: params.returnGeometry ?? null,
          num: params.num ?? params.resultRecordCount ?? null,
          hasGeometry: Boolean(params.geometry),
          returnIdsOnly: params.returnIdsOnly === 'true',
          returnCountOnly: params.returnCountOnly === 'true',
          f: params.f ?? null,
          resultType: params.resultType ?? null,
          objectIdsCount: params.objectIds ? String(params.objectIds).split(',').length : 0,
          paramsSummary: Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'geometry').map(([k, v]) => [k, String(v).slice(0, 60)])),
          bytes,
          durationMs: Date.now() - startedAt,
        })
        state.active -= 1
        state.lastFinishedAt = Date.now()
        if (res.writableEnded) return
        res.writeHead(200, {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        })
        res.end(bodyBuf ?? Buffer.from('{}'))
      }

      setTimeout(() => {
        try {
          if (pathname === '/data/kindergarten.geojson') {
            kind = 'geojson-download'
            contentType = 'application/geo+json; charset=utf-8'
            bodyBuf = Buffer.from(JSON.stringify(localFc))
            finish()
            return
          }
          if (pathname.endsWith('/FeatureServer') || pathname.endsWith('/FeatureServer/')) {
            kind = 'fs-root-meta'
            bodyBuf = Buffer.from(JSON.stringify({
              id: 0, name: 'RemoteKindergarten', layers: [{ id: 0, name: 'RemoteKindergarten' }], tables: [],
            }))
            finish()
            return
          }
          if (pathname.endsWith('/FeatureServer/0/query') || pathname.endsWith('/FeatureServer/0/query/')) {
            kind = 'fs-query'
            const isMercOut = params.outSR === '3857' || params.outSR === '102100' || params.outSR === '102113'
            let quant = null
            if (params.quantizationParameters) {
              try {
                const q = JSON.parse(params.quantizationParameters)
                const tol = Number(q.tolerance) || 1
                const gEnv = params.geometry ? JSON.parse(params.geometry) : { xmin: 0, ymin: 0, xmax: 0, ymax: 0 }
                quant = {
                  tol,
                  originPosition: q.originPosition || 'upperLeft',
                  originX: Number(gEnv.xmin) || 0,
                  originY: (q.originPosition === 'lowerLeft') ? (Number(gEnv.ymin) || 0) : (Number(gEnv.ymax) || 0),
                }
              } catch {}
            }
            const oidList = params.objectIds ? String(params.objectIds).split(',').map(Number).filter(Number.isFinite) : null
            const env = parseEnvelope(params)
            const matched = []
            if (params.returnCountOnly === 'true') {
              let c = 0
              for (let i = 0; i < REMOTE_COUNT; i++) {
                const f = remoteFc.features[i]
                const [lon, lat] = f.geometry.coordinates
                const inEnv = !env || (lon >= env.xmin && lon <= env.xmax && lat >= env.ymin && lat <= env.ymax)
                if (inEnv && (!oidList || oidList.includes(i + 1))) c++
              }
              bodyBuf = Buffer.from(JSON.stringify({ count: c }))
              finish()
              return
            }
            if (params.returnIdsOnly === 'true') {
              const ids = []
              for (let i = 0; i < REMOTE_COUNT; i++) {
                const [lon, lat] = remoteFc.features[i].geometry.coordinates
                if (!env || (lon >= env.xmin && lon <= env.xmax && lat >= env.ymin && lat <= env.ymax)) ids.push(i + 1)
              }
              bodyBuf = Buffer.from(JSON.stringify({ objectIdFieldName: 'OBJECTID', objectIds: ids }))
              finish()
              return
            }
            const limit = Number(params.resultRecordCount || params.num || 2000)
            const offset = Math.max(0, Number(params.resultOffset || 0))
            const baseIndices = oidList
              ? oidList.map(id => Math.floor(id) - 1).filter(idx => idx >= 0 && idx < REMOTE_COUNT)
              : Array.from({ length: REMOTE_COUNT }, (_, i) => i)
            // 先按空间范围过滤全部候选，再按 offset/limit 分页（否则只检查前 limit 个全局 OID 导致空间过滤失真）
            const inEnvIndices = baseIndices.filter(idx => {
              const [lon, lat] = remoteFc.features[idx].geometry.coordinates
              return !env || (lon >= env.xmin && lon <= env.xmax && lat >= env.ymin && lat <= env.ymax)
            })
            const totalMatched = inEnvIndices.length
            const pageIndices = inEnvIndices.slice(offset, offset + limit)
            for (const idx of pageIndices) {
              const oid = idx + 1
              const [mx, my] = remoteMerc[idx]
              const [lon, lat] = remoteFc.features[idx].geometry.coordinates
              const outFields = String(params.outFields || '*')
              const attributes = {}
              if (outFields === '*') {
                attributes.OBJECTID = oid
                attributes.name = remoteFc.features[idx].properties.name
                attributes.kind = '幼儿园'
                attributes.value = idx % 500
                attributes.note = `备注${idx % 50}`
                for (let k = 0; k < 30; k++) attributes[`extra_${k}`] = 'X'.repeat(120) + '_' + k
              } else {
                for (const field of outFields.split(',').map(s => s.trim())) {
                  if (field === 'OBJECTID') attributes.OBJECTID = oid
                  else if (field === 'name') attributes.name = remoteFc.features[idx].properties.name
                  else if (field === 'kind') attributes.kind = '幼儿园'
                  else if (field === 'value') attributes.value = idx % 500
                  else if (field === 'note') attributes.note = `备注${idx % 50}`
                }
              }
              const feat = { attributes }
              if (params.returnGeometry !== 'false') {
                if (quant && isMercOut) {
                  const qx = Math.round((mx - quant.originX) / quant.tol)
                  const qy = quant.originPosition === 'lowerLeft'
                    ? Math.round((my - quant.originY) / quant.tol)
                    : Math.round((quant.originY - my) / quant.tol)
                  feat.geometry = { x: qx, y: qy }
                } else {
                  feat.geometry = isMercOut ? { x: mx, y: my } : { x: lon, y: lat }
                }
              }
              matched.push(feat)
            }
            const outFieldsParam = String(params.outFields || '*')
            const respFields = outFieldsParam === '*'
              ? fields
              : fields.filter(f => outFieldsParam.split(',').map(s => s.trim()).includes(f.name))
            const respObj = {
              objectIdFieldName: 'OBJECTID',
              geometryType: 'esriGeometryPoint',
              spatialReference: { wkid: isMercOut ? 3857 : 4326 },
              fields: respFields,
              features: matched,
              exceededTransferLimit: offset + matched.length < totalMatched,
            }
            if (quant && isMercOut) {
              respObj.transform = {
                originPosition: quant.originPosition,
                scale: [quant.tol, quant.tol],
                translate: [quant.originX, quant.originY],
              }
            }
            bodyBuf = Buffer.from(JSON.stringify(respObj))
            finish()
            return
          }
          if (pathname.endsWith('/FeatureServer/0')) {
            kind = 'fs-meta'
            bodyBuf = Buffer.from(JSON.stringify({
              currentVersion: 10.81,
              id: 0,
              name: 'RemoteKindergarten',
              type: 'Feature Layer',
              geometryType: 'esriGeometryPoint',
              objectIdField: 'OBJECTID',
              uniqueIdField: { name: 'OBJECTID', isSystemMaintained: true },
              globalIdField: null,
              displayField: 'name',
              description: 'mock kindergarten points',
              copyrightText: '',
              defaultVisibility: true,
              relationshipRules: [],
              isDataVersioned: false,
              supportsAppend: false,
              supportsCalculate: false,
              supportsASyncCalculate: false,
              supportsTruncate: false,
              supportsAttachmentsByUploadId: false,
              supportsAttachmentsResizing: false,
              supportsRollbackOnFailureParameter: true,
              supportsStatistics: true,
              supportsExceedsLimitStatistics: true,
              supportsAdvancedQueries: true,
              supportedQueryFormats: 'JSON,geoJSON',
              supportedExportFormats: 'csv,shapefile,sqlite,geoPackage,filegdb,featureCollection',
              supportsLayerOverrides: false,
              supportsTilesAndBasicQueries: true,
              supportsFieldDescription: false,
              supportsFullExtentQuery: true,
              supportsDatumTransformation: true,
              advancedQueryCapabilities: {
                supportsPagination: process.env.BENCH_PAGINATION === '0' ? false : true,
                supportsPaginationOnAggregatedQueries: true,
                supportsQueryRelatedPagination: true,
                supportsQueryWithDistance: true,
                supportsReturningQueryExtent: true,
                supportsQueryWithResultType: true,
                supportsQueryWithCacheHint: true,
                supportsSqlExpression: true,
                supportsTopFeaturesQuery: true,
              },
              useStandardizedQueries: true,
              extent: {
                xmin: 107.74, ymin: 33.44, xmax: 110.14, ymax: 35.24,
                spatialReference: { wkid: 4326 },
              },
              drawingInfo: {
                renderer: {
                  type: 'simple',
                  symbol: {
                    type: 'esriSMS', style: 'esriSMSCircle', color: [34, 197, 94, 255], size: 7,
                    outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [255, 255, 255, 255], width: 1 },
                  },
                },
                labelingInfo: [],
              },
              hasM: false,
              hasZ: false,
              allowGeometryUpdates: true,
              hasAttachments: false,
              htmlPopupType: 'esriServerHTMLPopupTypeNone',
              hasType2: false,
              types: [],
              templates: [],
              fields,
              capabilities: 'Query',
              maxRecordCount: 2000,
              supportsStatistics: true,
              minScale: 0,
              maxScale: 0,
              spatialReference: { wkid: 4326 },
            }))
            finish()
            return
          }
          if (pathname.endsWith('/MapServer/export')) {
            kind = 'map-export'
            contentType = 'image/png'
            const mSize = String(params.size || '256,256').match(/^(\d+),(\d+)$/)
            const w = mSize ? Math.min(2400, Number(mSize[1])) : 256
            const h = mSize ? Math.min(2400, Number(mSize[2])) : 256
            const key = `${w}x${h}`
            if (!globalThis.__mockPngCache) globalThis.__mockPngCache = new Map()
            let cached = globalThis.__mockPngCache.get(key)
            if (!cached) {
              const p = new PNG({ width: w, height: h })
              for (let i = 0; i < p.data.length; i += 4) {
                p.data[i] = 245; p.data[i + 1] = 242; p.data[i + 2] = 204; p.data[i + 3] = 255
              }
              cached = PNG.sync.write(p)
              globalThis.__mockPngCache.set(key, cached)
            }
            bodyBuf = cached
            finish()
            return
          }
          if (pathname.endsWith('/MapServer') || pathname.endsWith('/MapServer/')) {
            kind = 'map-meta'
            bodyBuf = Buffer.from(JSON.stringify({
              currentVersion: 10.81,
              mapName: 'mock-base',
              spatialReference: { wkid: 3857 },
              singleFusedMapCache: false,
              tileInfo: null,
              initialExtent: { xmin: 108, ymin: 33, xmax: 110, ymax: 35, spatialReference: { wkid: 4326 } },
              fullExtent: { xmin: 108, ymin: 33, xmax: 110, ymax: 35, spatialReference: { wkid: 4326 } },
              units: 'esriDecimalDegrees',
              capabilities: 'Map,Query,Data',
              supportedImageFormatTypes: 'PNG32,PNG24,PNG,JPG,DIB,TIFF,EMF,PS,PDF,GIF,SVG,SVGZ,BMP',
              documentInfo: {},
              layers: [{ id: 0, name: 'base', parentLayerId: -1, defaultVisibility: true, subLayerIds: null, minScale: 0, maxScale: 0 }],
              tables: [],
            }))
            finish()
            return
          }
          if (pathname.endsWith('/MapServer/0') || pathname.endsWith('/MapServer/0/query')) {
            kind = 'map-sublayer'
            bodyBuf = Buffer.from(JSON.stringify({ id: 0, name: 'base', type: 'Feature Layer', geometryType: 'esriGeometryPolygon', objectIdField: 'OBJECTID', fields: [], capabilities: 'Query', features: [] }))
            finish()
            return
          }
          bodyBuf = Buffer.from(JSON.stringify({}))
          finish()
        } catch (err) {
          bodyBuf = Buffer.from(JSON.stringify({ error: { code: 500, message: String(err?.message || err) } }))
          finish()
        }
      }, delayMs)
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    base,
    reqLog,
    state,
    isIdle: () => state.active === 0 && Date.now() - state.lastFinishedAt > 140,
    resetLog: () => { reqLog.length = 0 },
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}

async function viewEval(page, fn, arg) {
  return page.evaluate(
    ({ fnStr, a }) => {
      const runner = new Function('arg', `return (${fnStr})(arg)`)
      const el = document.querySelector('.esri-view') || document.querySelector('.dsh-geo-map')
      if (!el) return { error: 'no .esri-view' }
      const k = Object.keys(el).find(x => x.startsWith('__reactFiber'))
      let f = el[k]
      while (f && !(f.type && f.type.name === 'MapPanel')) f = f.return
      if (!f) return { error: 'MapPanel fiber not found' }
      let h = f.memoizedState
      let sess = null
      while (h) {
        if (h.memoizedState && h.memoizedState.current && h.memoizedState.current.view) {
          sess = h.memoizedState.current
          break
        }
        h = h.next
      }
      return runner({ view: sess?.view ?? null, session: sess, arg: a })
    },
    { fnStr: fn.toString(), a: arg },
  )
}

async function closeAllDialogs(page) {
  for (let i = 0; i < 5; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if ((await mask.count()) === 0) break
    const closeBtn = mask.last().locator('.dsh-geo-dialog-close:visible, .dsh-geo-basemap-dialog-close:visible').first()
    if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {})
    else await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(250)
  }
  const errClose = page.locator('.dsh-geo-error-close:visible')
  while ((await errClose.count()) > 0) {
    await errClose.first().click({ timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(150)
  }
}

async function addDescriptor(page, serverBase, desc) {
  await closeAllDialogs(page)
  await page.locator('.dsh-geo-tool-add-json').click()
  const dlg = page.locator('.dsh-geo-dialog').last()
  await dlg.locator('textarea').waitFor({ state: 'visible' })
  await dlg.locator('textarea').fill(JSON.stringify(desc))
  await dlg.locator('button.dsh-geo-btn-primary').last().click()
  await page.waitForTimeout(800)
  await closeAllDialogs(page)
  void serverBase
}

function countDarkPixels(buf) {
  const png = PNG.sync.read(buf)
  let dark = 0
  for (let i = 0; i < png.data.length; i += 4) {
    const r = png.data[i], g = png.data[i + 1], b = png.data[i + 2], a = png.data[i + 3]
    if (a > 200 && r < 75 && g < 75 && b < 95) dark++
  }
  return dark
}

/** 在页面内启动高频状态采样（rAF/16ms），记录 scale 最后变化时刻、interacting/labelsVisible 切换等。 */
async function startMonitor(page, layerTitle) {
  await viewEval(
    page,
    ({ view, arg }) => {
      const layer = view.map.layers.toArray().find(x => x.title === arg.title)
      let lvRef = null
      view.whenLayerView?.(layer)?.then(v => { lvRef = v }).catch(() => {})
      const m = {
        title: arg.title,
        t0: performance.now(),
        scale: view.scale,
        centerX: view.center?.x,
        centerY: view.center?.y,
        lastScaleChangeT: performance.now(),
        lastBusyT: performance.now(),
        lastViewUpdatingT: performance.now(),
        lastLayerUpdatingT: performance.now(),
        busyIntervals: [],
        interactingSamples: 0,
        samples: 0,
        labelsFalseWhileStartedVisible: 0,
        labelsVisibleTransitions: [],
        whereChanges: [],
        lastLabelsVisible: layer?.labelsVisible ?? null,
        lastWhere: layer?.labelingInfo?.[0]?.where ?? '',
        stationaryFalseCount: 0,
        maxLongTask: 0,
        longTasks: [],
        maxFrameGap: 0,
        lastFrame: performance.now(),
        stopped: false,
      }
      window.__zoomBenchMon = m
      try {
        m.obs = new PerformanceObserver(list => {
          for (const e of list.getEntries()) {
            m.longTasks.push({ start: e.startTime, duration: e.duration })
            if (e.duration > m.maxLongTask) m.maxLongTask = e.duration
          }
        })
        m.obs.observe({ entryTypes: ['longtask'] })
      } catch {}
      const loop = ts => {
        if (m.stopped) return
        m.samples++
        if (ts - m.lastFrame > m.maxFrameGap) m.maxFrameGap = ts - m.lastFrame
        m.lastFrame = ts
        if (view.interacting || view.animation) m.interactingSamples++
        if (!view.stationary) m.stationaryFalseCount++
        if (view.interacting || view.animation || !view.stationary) m.lastBusyT = ts
        if (view.updating) m.lastViewUpdatingT = ts
        if (lvRef && (lvRef.updating || lvRef.dataUpdating)) m.lastLayerUpdatingT = ts
        if (view.interacting && !m._wasInteracting) m.busyIntervals.push({ type: 'interact-start', t: ts - m.t0 })
        if (!view.interacting && m._wasInteracting) m.busyIntervals.push({ type: 'interact-end', t: ts - m.t0 })
        if (view.animation && !m._hadAnim) m.busyIntervals.push({ type: 'anim-start', t: ts - m.t0 })
        if (!view.animation && m._hadAnim) m.busyIntervals.push({ type: 'anim-end', t: ts - m.t0 })
        m._wasInteracting = Boolean(view.interacting)
        m._hadAnim = Boolean(view.animation)
        if (Math.abs(view.scale - m.scale) > Math.max(1, view.scale * 0.0002)) {
          m.lastScaleChangeT = ts
          m.scale = view.scale
        }
        const lv = layer?.labelsVisible ?? null
        if (lv !== m.lastLabelsVisible) {
          m.labelsVisibleTransitions.push({ t: ts - m.t0, value: lv })
          m.lastLabelsVisible = lv
        }
        const where = layer?.labelingInfo?.[0]?.where ?? ''
        if (where !== m.lastWhere) {
          m.whereChanges.push({ t: ts - m.t0, len: where.length, oidCount: (where.match(/\bIN\s*\(/i) ? (where.split('IN (')[1]?.split(')')[0]?.split(',').length ?? 0) : 0) })
          m.lastWhere = where
        }
        m.timer = setTimeout(() => loop(performance.now()), 16)
      }
      loop(performance.now())
    },
    { title: layerTitle },
  )
}

async function stopMonitor(page) {
  return page.evaluate(() => {
    const m = window.__zoomBenchMon
    if (!m) return null
    m.stopped = true
    clearTimeout(m.timer)
    try { m.obs?.disconnect() } catch {}
    const now = performance.now()
    return {
      maxLongTaskMs: Math.round(m.maxLongTask),
      longTaskCount: m.longTasks.length,
      longTaskTotalMs: Math.round(m.longTasks.reduce((a, b) => a + b.duration, 0)),
      maxFrameGapMs: Math.round(m.maxFrameGap),
      interactingSamples: m.interactingSamples,
      samples: m.samples,
      labelsVisibleTransitions: m.labelsVisibleTransitions.map(x => ({ ms: Math.round(x.t), value: x.value })),
      whereChanges: m.whereChanges.map(x => ({ ms: Math.round(x.t), len: x.len, oidCount: x.oidCount })),
      lastScaleChangeMs: Math.round(m.lastScaleChangeT - m.t0),
      lastBusyMs: Math.round((m.lastBusyT || m.lastScaleChangeT) - m.t0),
      busyIntervals: m.busyIntervals.map(x => ({ t: Math.round(x.t), type: x.type })),
      nowMs: Math.round(now - m.t0),
      finalScale: Math.round(m.scale),
    }
  })
}

/** 等待某次手势的 scale 停止变化 220ms 且 stationary && !interacting && !animation，返回 zoomStopT（页面 performance.now 基准）。 */
async function waitZoomStopped(page) {
  return page.evaluate(async () => {
    const m = window.__zoomBenchMon
    const start = performance.now()
    while (performance.now() - start < 15000) {
      const elapsed = performance.now() - m.t0
      const sinceScale = performance.now() - m.lastScaleChangeT
      const el = document.querySelector('.esri-view')
      void el
      if (elapsed - m.lastScaleChangeT > 220 && sinceScale > 220) {
        // 检查 stationary / interacting / animation
        const check = window.__zoomBenchView
        if (!check || (check.stationary && !check.interacting && !check.animation)) {
          return m.lastScaleChangeT
        }
      }
      await new Promise(r => setTimeout(r, 20))
    }
    return performance.now() - 220
  })
}

async function runScenario(page, mock, serverBase, kind) {
  const isLocal = kind === 'local'
  const title = isLocal ? 'Bench-Local-GeoJSON' : 'Bench-Remote-Feature'
  // 隐藏另一图层避免相互干扰；第一个场景直接先跑
  if (kind === 'remote') {
    await viewEval(page, ({ view }) => {
      const l = view.map.layers.toArray().find(x => x.title === 'Bench-Local-GeoJSON')
      if (l) l.visible = false
    })
  }

  const desc = isLocal
    ? {
        id: 'bench-local-geojson',
        title,
        sourceType: 'geojson',
        ref: { kind: 'url', url: `${mock.base}/data/kindergarten.geojson` },
        renderer: { type: 'simple', color: '#22c55e' },
        labeling: { enabled: true, classes: [{ id: 'lc-name', field: 'name', style: { fontSize: 12 } }] },
      }
    : {
        id: 'bench-remote-feature',
        title,
        sourceType: 'featureserver',
        ref: { kind: 'url', url: `${mock.base}/arcgis/rest/services/mock/FeatureServer` },
        arcgis: { layerId: 0 },
        renderer: { type: 'simple', color: '#22c55e' },
        labeling: { enabled: true, classes: [{ id: 'lc-name', field: 'name', style: { fontSize: 12 } }] },
      }

  mock.resetLog()
  const loadT0 = Date.now()
  await addDescriptor(page, serverBase, desc)
  const loadInfo = await (async () => {
    while (Date.now() - loadT0 < TIMEOUT) {
      const info = await viewEval(page, async ({ view, arg }) => {
        const l = view.map.layers.toArray().find(x => x.title === arg)
        if (!l?.loaded) return { loaded: false }
        if (view.map.layers.toArray().includes(l)) {
          try { await view.whenLayerView(l) } catch {}
        }
        return {
          loaded: true,
          labelsVisible: l.labelsVisible,
          where: l.labelingInfo?.[0]?.where ?? '',
          count: typeof l.queryFeatureCount === 'function' ? await l.queryFeatureCount().catch(() => -1) : -1,
        }
      }, title)
      if (info.loaded && info.labelsVisible && info.where.includes('IN (')) break
      await page.waitForTimeout(300)
    }
    return {
      loadAndInitialSampleMs: Date.now() - loadT0,
      geojsonDownloadsDuringLoad: mock.reqLog.filter(r => r.kind === 'geojson-download').length,
      geojsonBytesDuringLoad: mock.reqLog.filter(r => r.kind === 'geojson-download').reduce((a, b) => a + b.bytes, 0),
      mockRequestsDuringLoad: mock.reqLog.filter(r => r.kind.startsWith('fs-')).length,
      mockBytesDuringLoad: mock.reqLog.filter(r => r.kind.startsWith('fs-')).reduce((a, b) => a + b.bytes, 0),
    }
  })()

  // 初始定位 scale=1,000,000 西安中心，等首次标注与数据稳定
  await viewEval(page, ({ view }) => {
    window.__zoomBenchView = view
    return view.goTo({ center: [108.94, 34.34], scale: 1000000 }, { duration: 0 }).catch(() => {})
  })
  // 等待初始 snapshot/分页/初始抽样彻底空闲（最多 25s），避免把首次加载尾部的分页算进缩放开销
  await (async () => {
    const tEnd = Date.now() + 25000
    let idleSince = 0
    while (Date.now() < tEnd) {
      if (mock.isIdle()) {
        if (!idleSince) idleSince = Date.now()
        if (Date.now() - idleSince > 900) break
      } else idleSince = 0
      await page.waitForTimeout(200)
    }
  })()
  await page.waitForTimeout(800)

  const box = await page.locator('.esri-view').first().boundingBox()
  const cx = box.x + box.width * 0.5
  const cy = box.y + box.height * 0.5
  await page.mouse.move(cx, cy)
  await page.waitForTimeout(300)

  mock.resetLog()
  await startMonitor(page, title)
  await page.evaluate(() => {
    const m = window.__zoomBenchMon
    m.t0 = performance.now()
    m.lastScaleChangeT = performance.now()
    m.labelsVisibleTransitions.length = 0
    m.whereChanges.length = 0
  })

  const zoomStartScale = await viewEval(page, ({ view }) => view.scale)
  // 确定性连续缩放动画：1,000,000 -> 500,000 -> 200,000 -> 80,000 -> 50,000（模拟滚轮/goTo 链）
  await viewEval(page, async ({ view }) => {
    for (const targetScale of [500000, 200000, 80000, 50000]) {
      await view.goTo({ center: [108.94, 34.34], scale: targetScale }, { duration: 240 }).catch(() => {})
    }
  })
  const chainDoneT = await page.evaluate(() => performance.now())
  // 等待手势彻底停止
  await page.waitForFunction(() => {
    const m = window.__zoomBenchMon
    return performance.now() - m.lastScaleChangeT > 220
  }, null, { timeout: 15000, polling: 20 })
  const zoomStopPageT = await page.evaluate(() => window.__zoomBenchMon.lastScaleChangeT)

  // 干净计时阶段（不截图）：保持高频 monitor 运行，直到标签恢复、where 稳定、视图/layerView 非 updating 且 mock 空闲
  let dataIdleMs = null
  const pollStartWall = Date.now()
  let lastIdleCheckT = Date.now()
  while (Date.now() - pollStartWall < 15000) {
    const st = await viewEval(page, ({ view }) => {
      const m = window.__zoomBenchMon
      const now = performance.now()
      return {
        t: now,
        lastScaleChangeT: m.lastScaleChangeT,
        lastWhereChangeRelT: m.whereChanges.length ? m.whereChanges[m.whereChanges.length - 1].t : -1,
        labelsTrueNow: (view.map.layers.toArray().find(x => x.title === m.title))?.labelsVisible === true,
        busy: !view.stationary || view.interacting || Boolean(view.animation) || view.updating || now - m.lastViewUpdatingT < 150 || now - m.lastLayerUpdatingT < 150,
      }
    })
    const nowWall = Date.now()
    const idle = !st.busy && mock.isIdle()
    if (!idle) lastIdleCheckT = nowWall
    if (st.labelsTrueNow && st.lastWhereChangeRelT >= 0 && idle && nowWall - lastIdleCheckT > 150) {
      dataIdleMs = Math.round((st.t - st.lastScaleChangeT))
      break
    }
    await page.waitForTimeout(50)
  }

  const cleanMon = await stopMonitor(page)
  // labelsVisible 最后从 false 恢复为 true 的准确时刻（相对 scale 停止时刻）
  const lastTrueTrans = [...(cleanMon?.labelsVisibleTransitions || [])].reverse().find(x => x.value === true)
  const lastFalseTrans = [...(cleanMon?.labelsVisibleTransitions || [])].reverse().find(x => x.value === false)
  const labelsRestoreRelMs = lastTrueTrans
    ? Math.max(0, Math.round(lastTrueTrans.ms - (cleanMon?.lastScaleChangeMs ?? 0)))
    : (lastFalseTrans ? null : 0)
  const whereLastRelMs = cleanMon?.whereChanges?.length
    ? Math.round(cleanMon.whereChanges[cleanMon.whereChanges.length - 1].ms - (cleanMon?.lastScaleChangeMs ?? 0))
    : 0
  const afterCleanState = await viewEval(page, async ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    let lv = null
    for (const v of view.allLayerViews?.toArray?.() ?? []) if (v.layer === l) lv = v
    const where = l?.labelingInfo?.[0]?.where ?? ''
    const m = where.match(/IN\s*\(([^)]*)\)/i)
    const oids = m && m[1] ? m[1].split(',').map(s => Number(s.trim())).filter(Number.isFinite) : []
    return {
      scale: Math.round(view.scale),
      labelsVisible: l?.labelsVisible ?? null,
      whereLen: where.length,
      oidInClauseCount: oids.length,
      layerUpdating: lv ? Boolean(lv.updating || lv.dataUpdating) : false,
      layerViewCount: lv?.queryFeatureCount ? await lv.queryFeatureCount({ where: '1=1' }).catch(() => -1) : -1,
      layerFullExtent: l?.fullExtent ? [l.fullExtent.xmin, l.fullExtent.ymin, l.fullExtent.xmax, l.fullExtent.ymax] : null,
      oidField: l?.objectIdField ?? null,
    }
  }, title)
  // 验证抽样 OID 确实在当前视野内（抽查前 40 个 OID 对应坐标）
  const sampleVisibility = await viewEval(page, async ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg)
    const where = l?.labelingInfo?.[0]?.where ?? ''
    const m = where.match(/IN\s*\(([^)]*)\)/i)
    if (!m || !m[1]) return { checked: 0, insideRatio: null }
    const ids = m[1].split(',').slice(0, 40).map(s => Number(s.trim())).filter(Number.isFinite)
    const res = await l.queryFeatures({ objectIds: ids, outFields: [l.objectIdField || 'OBJECTID'], returnGeometry: true }).catch(e => ({ __err: String(e?.message || e), features: [] })).catch(e => ({ __err: String(e?.message || e), features: [] }))
    const feats = res?.features ?? []
    const ext = view.extent
    let inside = 0
    for (const f of feats) {
      const x = f.geometry.x, y = f.geometry.y
      const wkid = f.geometry.spatialReference?.wkid ?? ext.spatialReference?.wkid
      let px = x, py = y
      if ((wkid === 4326 || wkid === 4490) && (ext.xmax > 1000)) {
        const r = 20037508.342789244 / 180
        px = x * r
        py = Math.log(Math.tan(Math.PI / 4 + (y * Math.PI) / 360)) * 180 / Math.PI * r
      } else if ((wkid === 3857 || wkid === 102100) && ext.xmax < 1000) {
        px = (x / 20037508.342789244) * 180
        py = ((2 * Math.atan(Math.exp((y / 20037508.342789244) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
      }
      if (px >= ext.xmin && px <= ext.xmax && py >= ext.ymin && py <= ext.ymax) inside++
    }
    return { err: res?.__err || null, checked: feats.length, insideRatio: feats.length ? Number((inside / feats.length).toFixed(3)) : null }
  }, title)

  const cleanReqs = [...mock.reqLog]
  mock.resetLog()
  await page.screenshot({ path: path.join(root, '.temp', `zoom-bench-${LABEL}-${kind}-clean.png`) })
  const cleanShot = await page.screenshot()
  const cleanDarkPixels = countDarkPixels(cleanShot)

  // Pass 2：视觉标注出现时间线（滚轮缩出再缩入，连续截图统计黑色文字像素）
  await page.evaluate(() => {
    window.__zoomBenchMon = null
  })
  await startMonitor(page, title)
  await viewEval(page, async ({ view }) => {
    await view.goTo({ center: [108.94, 34.34], scale: 450000 }, { duration: 220 }).catch(() => {})
    await view.goTo({ center: [108.94, 34.34], scale: 50000 }, { duration: 260 }).catch(() => {})
  })
  await page.waitForFunction(() => performance.now() - window.__zoomBenchMon.lastScaleChangeT > 220, null, { timeout: 15000, polling: 20 })
  const zoom2StopPageT = await page.evaluate(() => window.__zoomBenchMon.lastScaleChangeT)
  const timeline = []
  const clip = { x: Math.max(0, Math.round(cx - 280)), y: Math.max(0, Math.round(cy - 200)), width: 560, height: 400 }
  let stableSince = null
  let prevDark = -1
  const visStart = Date.now()
  while (Date.now() - visStart < 12000) {
    const shot = await page.screenshot({ clip })
    const tAfter = await page.evaluate(() => performance.now())
    const dark = countDarkPixels(shot)
    timeline.push({ ms: Math.round(tAfter - zoom2StopPageT), dark })
    if (dark > 80 && Math.abs(dark - prevDark) <= Math.max(12, prevDark * 0.03)) {
      if (stableSince === null) stableSince = Date.now()
      if (Date.now() - stableSince > 350) break
    } else {
      stableSince = null
    }
    prevDark = dark
    await page.waitForTimeout(40)
  }
  await stopMonitor(page)
  const lastFew = timeline.slice(-3).map(x => x.dark).sort((a, b) => a - b)
  const steadyDark = lastFew[Math.floor(lastFew.length / 2)] ?? 0
  const reached85 = timeline.find(x => x.dark >= steadyDark * 0.85 && x.dark > 60)
  const visMon = await viewEval(page, () => {
    const m = window.__zoomBenchMon
    return { labelsVisibleTransitions: m.labelsVisibleTransitions.map(x => ({ ms: Math.round(x.t), value: x.value })) }
  })

  const summarizeReqs = reqs => {
    const byKind = {}
    for (const r of reqs) {
      const k = r.kind + (r.returnCountOnly ? ':count' : '') + (r.returnIdsOnly ? ':ids' : '') + (r.resultType ? ':' + r.resultType : '') + (r.hasGeometry ? ':geom' : '')
      byKind[k] = (byKind[k] ?? 0) + 1
    }
    const queries = reqs.filter(r => r.kind === 'fs-query')
    return {
      totalRequests: reqs.length,
      totalBytes: reqs.reduce((a, b) => a + b.bytes, 0),
      byKind,
      queryBytes: queries.reduce((a, b) => a + b.bytes, 0),
      queryOutFields: [...new Set(queries.map(q => q.outFields))].slice(0, 10),
      sampleParams: reqs.filter(r => r.kind === 'fs-query').slice(0, 12).map(r => ({ ...r.paramsSummary, bytes: r.bytes })),
    }
  }

  // Pass 3：单次缩放（50k -> 800k，duration 300ms），干净计时 3.5s 观察标注闪烁/查询次数
  mock.resetLog()
  await startMonitor(page, title)
  const singleT0 = Date.now()
  await viewEval(page, ({ view }) => view.goTo({ center: [108.94, 34.34], scale: 800000 }, { duration: 300 }).catch(() => {}))
  const goToWallMs = Date.now() - singleT0
  await page.waitForTimeout(3500)
  const singleMon = await stopMonitor(page)
  const singleReqs = [...mock.reqLog]
  mock.resetLog()

  return {
    kind,
    title,
    loadInfo,
    zoomPass1: {
      fromScale: Math.round(zoomStartScale),
      toScale: afterCleanState.scale,
      chainToLastScaleChangeMs: Math.round(zoomStopPageT - chainDoneT),
      labelsVisibleRestoreMs: labelsRestoreRelMs,
      whereSettledMs: whereLastRelMs,
      dataIdleMs,
      cleanDarkPixels,
      afterCleanState,
      sampleVisibility,
      monitor: cleanMon,
      network: summarizeReqs(cleanReqs),
    },
    singleZoom: { goToWallMs, monitor: singleMon, network: summarizeReqs(singleReqs) },
    zoomPass2Visual: {
      steadyDark,
      timeTo85PctDarkMs: reached85 ? reached85.ms : null,
      timeline: timeline.filter((_, idx) => idx % 2 === 0 || idx === timeline.length - 1),
      labelsVisibleTransitions: visMon.labelsVisibleTransitions,
    },
  }
}

async function main() {
  let qa = null, mock = null, browser = null
  const report = { label: LABEL, mockDelayMs: MOCK_DELAY_MS, localCount: LOCAL_COUNT, remoteCount: REMOTE_COUNT }
  try {
    qa = await startQaServer(0)
    const localFc = makePoints(LOCAL_COUNT)
    const remoteFc = makePoints(REMOTE_COUNT)
    mock = await startMockServer(localFc, remoteFc, MOCK_DELAY_MS)
    report.mockBase = mock.base

    browser = await chromium.launch({
      headless: true,
      executablePath: 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe',
      args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    })
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(TIMEOUT)
    page.on('pageerror', err => console.error('[pageerror]', String(err?.message ?? err).slice(0, 300)))

    let fontPbfCount = 0
    page.on('requestfinished', req => {
      if (req.url().includes('.pbf')) fontPbfCount++
    })
    report.fontPbfCount = () => fontPbfCount

    await page.goto(qa.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(4000)
    await closeAllDialogs(page)

    // 加入一个模拟动态 MapServer 底图（模拟截图中的淡黄底图，记录 export 请求）
    await addDescriptor(page, qa.base, {
      id: 'bench-base-mapserver',
      title: 'Bench-MapServer-Base',
      sourceType: 'mapserver',
      ref: { kind: 'url', url: `${mock.base}/arcgis/rest/services/mock/MapServer` },
      opacity: 1,
      visible: true,
    })
    await page.waitForTimeout(1500)
    await closeAllDialogs(page)

    report.localGeoJson = await runScenario(page, mock, qa.base, 'local')
    report.localGeoJson.fontPbfDuringScenario = fontPbfCount
    mock.resetLog()
    report.remoteFeature = await runScenario(page, mock, qa.base, 'remote')

    // 小规模 / 手动关闭标注正确性检查
    report.manualOffCheck = await viewEval(page, async ({ view }) => {
      const l = view.map.layers.toArray().find(x => x.title === 'Bench-Remote-Feature')
      if (!l) return { ok: false, reason: 'no layer' }
      l.labelsVisible = false
      l.__dshLabelSpecEnabled = false
      await view.goTo({ scale: view.scale * 0.7 }, { duration: 300 }).catch(() => {})
      await new Promise(r => setTimeout(r, 1200))
      return { ok: l.labelsVisible === false, labelsVisibleAfterZoom: l.labelsVisible }
    })
    await page.screenshot({ path: path.join(root, '.temp', `zoom-bench-${LABEL}-manual-off.png`) })
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (mock) await mock.close().catch(() => {})
    if (qa) {
      await qa.close().catch(() => {})
      await fs.rm(qa.root, { recursive: true, force: true }).catch(() => {})
    }
  }
  const outDir = path.join(root, '.temp')
  await fs.mkdir(outDir, { recursive: true })
  const outFile = process.env.BENCH_OUT || path.join(outDir, `zoom-bench-${LABEL}.json`)
  await fs.writeFile(outFile, JSON.stringify(report, null, 2))
  console.log('ZOOM_BENCH_SAVED', outFile)
  const brief = r => ({
    loadInfo: r.loadInfo,
    pass1: {
      fromScale: r.zoomPass1.fromScale,
      toScale: r.zoomPass1.toScale,
      labelsVisibleRestoreMs: r.zoomPass1.labelsVisibleRestoreMs,
      whereSettledMs: r.zoomPass1.whereSettledMs,
      dataIdleMs: r.zoomPass1.dataIdleMs,
      cleanDarkPixels: r.zoomPass1.cleanDarkPixels,
      sampleVisibility: r.zoomPass1.sampleVisibility,
      maxLongTaskMs: r.zoomPass1.monitor?.maxLongTaskMs,
      maxFrameGapMs: r.zoomPass1.monitor?.maxFrameGapMs,
      longTaskCount: r.zoomPass1.monitor?.longTaskCount,
      labelsVisibleTransitions: r.zoomPass1.monitor?.labelsVisibleTransitions,
      whereChangesCount: r.zoomPass1.monitor?.whereChanges.length,
      network: r.zoomPass1.network,
    },
    singleZoom: {
      goToWallMs: r.singleZoom.goToWallMs,
      labelsVisibleTransitions: r.singleZoom.monitor.labelsVisibleTransitions,
      whereChanges: r.singleZoom.monitor.whereChanges.length,
      maxLongTaskMs: r.singleZoom.monitor.maxLongTaskMs,
      network: r.singleZoom.network,
    },
    pass2: {
      steadyDark: r.zoomPass2Visual.steadyDark,
      timeTo85PctDarkMs: r.zoomPass2Visual.timeTo85PctDarkMs,
      timelineHead: r.zoomPass2Visual.timeline.slice(0, 8),
    },
  })
  console.log('BRIEF', JSON.stringify({ local: brief(report.localGeoJson), remote: brief(report.remoteFeature), manualOffCheck: report.manualOffCheck }, null, 2))
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
