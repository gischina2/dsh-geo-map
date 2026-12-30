/**
 * QA 独立回归验证：地图缩放时数据/标注加载慢修复（不修改业务源码）。
 *
 * 运行：node test/zoom-load.qa.mjs
 * 产物：test/.qa-artifacts/zoom-load/report.json + 各关键节点截图
 *
 * Round 2（QA 自修测试脚本问题，业务源码未改）：
 * - 标签文字统一纯红 #ff0000，像素指标改为统计红色像素，排除点符号描边/底图干扰；
 * - 数据分布范围与比例尺匹配（避免点挤在一小块或超出底图 fullExtent）；
 * - 修正 where 数组误用 .includes('IN (')、面源监控绑定错图层、移除后返回对象缺 companionsCount 等断言笔误；
 * - 多段滚轮按 >150ms 间隔聚类批次，验证每批 ≤4 而非把多批次累计当单次手势；
 * - 客户端抽样平移使用 ArcGIS Point 实例并校验 extent 实际移动、重试空闲 layerView 窗口；
 * - C 直接调用真实 buildArcGisLayer（测试内 esbuild 打包注入 window，经 page.route 同源加载），
 *   避免 MapPanel fingerprintOf 按 URL 去重跳过同 URL 不同 header 建层、以及失败图层被 UI 自动移除；
 *   同时保留真实 UI 添加图层验证初次加载 2 次 GET。
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { build as esbuild } from 'esbuild'
import { startQaServer } from './qa-fullstack-server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('C:/Users/Administrator/.workbuddy/skills/qianchuan-doudian-daily-report/node_modules/playwright')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'test/.qa-artifacts/zoom-load')
await fs.mkdir(outDir, { recursive: true })

const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1228/chrome-win64/chrome.exe'
const MOCK_DELAY = 60
const RED_LABEL_STYLE = { fontSize: 12, color: '#ff0000' }
const results = { round: 2, startedAt: new Date().toISOString(), checks: [], metrics: {}, pageErrors: [] }

function record(id, pass, detail) {
  results.checks.push({ id, pass: Boolean(pass), detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}`)
}

async function saveReport() {
  results.finishedAt = new Date().toISOString()
  await fs.writeFile(path.join(outDir, 'report.json'), JSON.stringify(results, null, 2))
}

function makePointDataset(count, cx = 108.94, cy = 34.34, spreadX = 1.8, spreadY = 1.3) {
  const features = new Array(count)
  const merc = new Float64Array(count * 2)
  let seed = 1234567 + count
  const rand = () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const prefixes = ['西围', '周宋', '高新', '雁塔', '曲江', '未央']
  for (let i = 0; i < count; i++) {
    const lon = Number((cx + (rand() - 0.5) * 2 * spreadX).toFixed(6))
    const lat = Number((cy + (rand() - 0.5) * 2 * spreadY).toFixed(6))
    const m = toMerc(lon, lat)
    merc[i * 2] = m[0]
    merc[i * 2 + 1] = m[1]
    features[i] = {
      type: 'Feature',
      properties: { name: `${prefixes[i % prefixes.length]}${i % 1000}`, kind: i % 5 === 0 ? '学校' : '幼儿园', value: (i % 500) + 1 },
      geometry: { type: 'Point', coordinates: [lon, lat] },
    }
  }
  return { fc: { type: 'FeatureCollection', features }, merc, count }
}

function makeSparseDataset(count) {
  const features = []
  for (let i = 0; i < count; i++) {
    const lon = Number((108.94 + (((i * 37) % 100) / 100 - 0.5) * 0.6).toFixed(6))
    const lat = Number((34.34 + (((i * 53) % 100) / 100 - 0.5) * 0.45).toFixed(6))
    features.push({ type: 'Feature', properties: { name: `稀${i}`, kind: '稀疏点', value: i + 1 }, geometry: { type: 'Point', coordinates: [lon, lat] } })
  }
  return { type: 'FeatureCollection', features }
}

function makeLineDataset(count) {
  const features = []
  for (let i = 0; i < count; i++) {
    const x0 = 108.94 - 1.5 + ((i * 13) % 3000) / 1000
    const y0 = 34.34 - 1.0 + ((i * 29) % 2000) / 1000
    features.push({
      type: 'Feature',
      properties: { name: `路${i}`, kind: '道路', value: (i % 300) + 1 },
      geometry: { type: 'LineString', coordinates: [[Number(x0.toFixed(5)), Number(y0.toFixed(5))], [Number((x0 + 0.03).toFixed(5)), Number((y0 + 0.015).toFixed(5))]] },
    })
  }
  return { type: 'FeatureCollection', features }
}

function makePolyDataset(cols = 55, rows = 42) {
  const features = []
  let id = 0
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      id++
      const x = 108.94 - 1.6 + c * 0.06
      const y = 34.34 - 1.15 + r * 0.056
      features.push({
        type: 'Feature',
        properties: { name: `块${id}`, kind: '小区', gdp: 100 + (id % 900) },
        geometry: { type: 'Polygon', coordinates: [[[x, y], [x + 0.044, y], [x + 0.044, y + 0.04], [x, y + 0.04], [x, y]]] },
      })
    }
  }
  return { type: 'FeatureCollection', features }
}

function toMerc(lon, lat) {
  const x = (lon / 180) * 20037508.342789244
  const latRad = (lat * Math.PI) / 180
  const y = (Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / Math.PI) * 20037508.342789244
  return [x, y]
}

function fromMerc(x, y) {
  const lon = (x / 20037508.342789244) * 180
  const lat = ((2 * Math.atan(Math.exp((y / 20037508.342789244) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
  return [lon, lat]
}

/** 纯红标签像素（#ff0000）：排除点符号、白/深色描边与底图干扰。 */
function countLabelPixels(buf) {
  const png = PNG.sync.read(buf)
  let red = 0
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i + 3] > 200 && png.data[i] > 150 && png.data[i + 1] < 80 && png.data[i + 2] < 90) red++
  }
  return red
}

async function startMockServer() {
  const ptDs = makePointDataset(80000)
  const geoPointDs = makePointDataset(60000)
  const sparseFc = makeSparseDataset(200)
  const lineFc = makeLineDataset(8000)
  const polyFc = makePolyDataset()

  const fields = [
    { name: 'OBJECTID', type: 'esriFieldTypeOID', alias: 'OBJECTID' },
    { name: 'name', type: 'esriFieldTypeString', alias: 'name', length: 64 },
    { name: 'kind', type: 'esriFieldTypeString', alias: 'kind', length: 32 },
    { name: 'value', type: 'esriFieldTypeDouble', alias: 'value' },
  ]

  const state = { geojsonErrors: {}, geojsonFailCounts: {} }
  const reqLog = []
  const geoGets = []
  const stateActive = { active: 0, lastFinished: 0 }
  const pngCache = new Map()

  const getBasePng = (w, h) => {
    const key = `${w}x${h}`
    if (!pngCache.has(key)) {
      const p = new PNG({ width: w, height: h })
      for (let i = 0; i < p.data.length; i += 4) {
        p.data[i] = 245
        p.data[i + 1] = 242
        p.data[i + 2] = 204
        p.data[i + 3] = 255
      }
      pngCache.set(key, PNG.sync.write(p))
    }
    return pngCache.get(key)
  }

  const parseEnv = params => {
    if (!params.geometry) return null
    try {
      const g = JSON.parse(params.geometry)
      const sr = g.spatialReference?.wkid ?? Number(params.inSR) ?? 4326
      if (g.xmin === undefined) return null
      if (sr === 3857 || sr === 102100 || sr === 102113) {
        const [xmin, ymin] = fromMerc(g.xmin, g.ymin)
        const [xmax, ymax] = fromMerc(g.xmax, g.ymax)
        return { xmin, ymin, xmax, ymax }
      }
      return { xmin: g.xmin, ymin: g.ymin, xmax: g.xmax, ymax: g.ymax }
    } catch {
      return null
    }
  }

  const server = http.createServer((req, res) => {
    const startedAt = Date.now()
    stateActive.active += 1
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const pathname = url.pathname
      const params = Object.fromEntries(url.searchParams.entries())
      if (req.method === 'POST') {
        for (const [k, v] of new URLSearchParams(Buffer.concat(chunks).toString('utf8')).entries()) {
          if (!(k in params)) params[k] = v
        }
      }
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': '*' }
      if (req.method === 'OPTIONS') {
        stateActive.active -= 1
        res.writeHead(204, cors)
        res.end()
        return
      }

      let status = 200
      let contentType = 'application/json; charset=utf-8'
      let outBuf = null
      const respond = () => {
        stateActive.active -= 1
        stateActive.lastFinished = Date.now()
        if (res.writableEnded) return
        res.writeHead(status, { ...cors, 'Content-Type': contentType, 'Cache-Control': 'no-store' })
        res.end(outBuf ?? Buffer.from('{}'))
      }
      const jsonRes = obj => {
        outBuf = Buffer.from(JSON.stringify(obj))
        respond()
      }

      if (pathname.startsWith('/gj/')) {
        geoGets.push({ urlPath: pathname, t: startedAt, headers: { ...req.headers } })
        setTimeout(() => {
          const errMode = state.geojsonErrors[pathname]
          const key = pathname + '|' + (req.headers['x-tenant'] || '')
          if (errMode === '500') {
            status = 500
            return jsonRes({ error: 'injected 500' })
          }
          if (errMode === 'fail-first2') {
            state.geojsonFailCounts[key] = (state.geojsonFailCounts[key] || 0) + 1
            if (state.geojsonFailCounts[key] <= 2) {
              status = 500
              return jsonRes({ error: 'injected transient 500' })
            }
          }
          if (errMode === 'bad-json') {
            status = 200
            contentType = 'application/geo+json'
            outBuf = Buffer.from('{"type":"FeatureCollection","features":[ BROKEN_JSON ')
            return respond()
          }
          contentType = 'application/geo+json; charset=utf-8'
          if (pathname.startsWith('/gj/cache') || pathname.startsWith('/gj/errcase-') || pathname === '/gj/flaky.geojson') {
            const ds = makePointDataset(20000)
            return jsonRes({ ...ds.fc, crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::4326' } } })
          }
          if (pathname === '/gj/dense-points.geojson') return jsonRes(geoPointDs.fc)
          if (pathname === '/gj/sparse.geojson') return jsonRes(sparseFc)
          if (pathname === '/gj/lines.geojson') return jsonRes(lineFc)
          if (pathname === '/gj/polys.geojson') return jsonRes(polyFc)
          status = 404
          return jsonRes({ error: 'not found' })
        }, 25)
        return
      }

      const isPg = pathname.startsWith('/arcgis/rest/services/mockPg/FeatureServer')
      const isNoPg = pathname.startsWith('/arcgis/rest/services/mockNoPg/FeatureServer')
      const svcRoot = isPg ? '/arcgis/rest/services/mockPg/FeatureServer' : isNoPg ? '/arcgis/rest/services/mockNoPg/FeatureServer' : null
      const isBaseMap = pathname.startsWith('/arcgis/rest/services/base/MapServer')

      setTimeout(() => {
        if (svcRoot) {
          if (pathname === svcRoot || pathname === svcRoot + '/') {
            return jsonRes({ id: 0, name: 'MockSvc', layers: [{ id: 0, name: 'MockPoints' }], tables: [] })
          }
          if (pathname === `${svcRoot}/0`) {
            return jsonRes({
              currentVersion: 10.81,
              id: 0,
              name: 'MockPoints',
              type: 'Feature Layer',
              geometryType: 'esriGeometryPoint',
              objectIdField: 'OBJECTID',
              uniqueIdField: { name: 'OBJECTID', isSystemMaintained: true },
              globalIdField: null,
              displayField: 'name',
              description: 'mock points',
              copyrightText: '',
              defaultVisibility: true,
              relationshipRules: [],
              isDataVersioned: false,
              supportsStatistics: true,
              supportsExceedsLimitStatistics: true,
              supportsAdvancedQueries: true,
              supportedQueryFormats: 'JSON,geoJSON',
              advancedQueryCapabilities: {
                supportsPagination: isPg,
                supportsPaginationOnAggregatedQueries: true,
                supportsQueryWithDistance: true,
                supportsReturningQueryExtent: true,
                supportsQueryWithResultType: true,
                supportsSqlExpression: true,
              },
              useStandardizedQueries: true,
              extent: { xmin: 106.9, ymin: 32.8, xmax: 111.1, ymax: 35.9, spatialReference: { wkid: 4326 } },
              drawingInfo: {
                renderer: { type: 'simple', symbol: { type: 'esriSMS', style: 'esriSMSCircle', color: [34, 197, 94, 255], size: 6, outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [255, 255, 255, 255], width: 1 } } },
                labelingInfo: [],
              },
              hasM: false,
              hasZ: false,
              htmlPopupType: 'esriServerHTMLPopupTypeNone',
              types: [],
              templates: [],
              fields,
              capabilities: 'Query',
              maxRecordCount: isPg ? 2000 : 1000,
              minScale: 0,
              maxScale: 0,
              spatialReference: { wkid: 4326 },
            })
          }
          if (pathname === `${svcRoot}/0/query`) {
            const isMercOut = params.outSR === '3857' || params.outSR === '102100' || params.outSR === '102113'
            let quant = null
            if (params.quantizationParameters) {
              try {
                const q = JSON.parse(params.quantizationParameters)
                const tol = Number(q.tolerance) || 1
                const gEnv = params.geometry ? JSON.parse(params.geometry) : { xmin: 0, ymin: 0, xmax: 0, ymax: 0 }
                quant = { tol, originPosition: q.originPosition || 'upperLeft', originX: Number(gEnv.xmin) || 0, originY: q.originPosition === 'lowerLeft' ? Number(gEnv.ymin) || 0 : Number(gEnv.ymax) || 0 }
              } catch {}
            }
            const oidList = params.objectIds ? String(params.objectIds).split(',').map(Number).filter(Number.isFinite) : null
            const env = parseEnv(params)
            const logItem = {
              t: startedAt,
              svc: isPg ? 'pg' : 'noPg',
              outFields: params.outFields ?? null,
              returnGeometry: params.returnGeometry ?? null,
              num: params.num ?? params.resultRecordCount ?? null,
              hasGeometry: Boolean(params.geometry),
              returnIdsOnly: params.returnIdsOnly === 'true',
              returnCountOnly: params.returnCountOnly === 'true',
              objectIdsCount: oidList ? oidList.length : 0,
              resultOffset: Number(params.resultOffset || 0),
            }

            if (params.returnCountOnly === 'true') {
              logItem.queryKind = 'count'
              reqLog.push(logItem)
              return jsonRes({ count: env || oidList ? Math.min(oidList ? oidList.length : 50000, 50000) : ptDs.count })
            }
            if (params.returnIdsOnly === 'true') {
              logItem.queryKind = 'ids'
              const ids = []
              for (let i = 0; i < ptDs.count; i++) {
                const [lon, lat] = ptDs.fc.features[i].geometry.coordinates
                if (!env || (lon >= env.xmin && lon <= env.xmax && lat >= env.ymin && lat <= env.ymax)) ids.push(i + 1)
              }
              reqLog.push(logItem)
              return jsonRes({ objectIdFieldName: 'OBJECTID', objectIds: ids })
            }

            const isSampleQuery =
              params.returnGeometry === 'false' && !oidList && Boolean(env) && String(params.outFields || '') === 'OBJECTID' && (params.num !== undefined || params.resultRecordCount !== undefined)
            logItem.queryKind = isSampleQuery ? 'sample' : 'data'
            reqLog.push(logItem)

            const limit = Number(params.resultRecordCount || params.num || 2000)
            const offset = Math.max(0, Number(params.resultOffset || 0))
            const baseIndices = oidList ? oidList.map(id => Math.floor(id) - 1).filter(idx => idx >= 0 && idx < ptDs.count) : Array.from({ length: ptDs.count }, (_, i) => i)
            const inEnvIndices = env
              ? baseIndices.filter(idx => {
                  const [lon, lat] = ptDs.fc.features[idx].geometry.coordinates
                  return lon >= env.xmin && lon <= env.xmax && lat >= env.ymin && lat <= env.ymax
                })
              : baseIndices
            const pageIndices = inEnvIndices.slice(offset, offset + limit)
            const outFieldList = String(params.outFields || '*').split(',').map(s => s.trim())
            const features = pageIndices.map(idx => {
              const oid = idx + 1
              const mx = ptDs.merc[idx * 2]
              const my = ptDs.merc[idx * 2 + 1]
              const [lon, lat] = ptDs.fc.features[idx].geometry.coordinates
              const attributes = {}
              if (outFieldList.includes('*') || outFieldList.includes('OBJECTID')) attributes.OBJECTID = oid
              for (const f of outFieldList) {
                if (f === 'name' || f === 'kind' || f === 'value') attributes[f] = ptDs.fc.features[idx].properties[f]
              }
              const feat = { attributes }
              if (params.returnGeometry !== 'false') {
                if (quant && isMercOut) {
                  feat.geometry = {
                    x: Math.round((mx - quant.originX) / quant.tol),
                    y: quant.originPosition === 'lowerLeft' ? Math.round((my - quant.originY) / quant.tol) : Math.round((quant.originY - my) / quant.tol),
                  }
                } else {
                  feat.geometry = isMercOut ? { x: mx, y: my } : { x: lon, y: lat }
                }
              }
              return feat
            })
            const respObj = {
              objectIdFieldName: 'OBJECTID',
              geometryType: 'esriGeometryPoint',
              spatialReference: { wkid: isMercOut ? 3857 : 4326 },
              fields: outFieldList.includes('*') ? fields : fields.filter(f => outFieldList.includes(f.name)),
              features,
              exceededTransferLimit: offset + features.length < inEnvIndices.length,
            }
            if (quant && isMercOut && params.returnGeometry !== 'false') {
              respObj.transform = { originPosition: quant.originPosition, scale: [quant.tol, quant.tol], translate: [quant.originX, quant.originY] }
            }
            return jsonRes(respObj)
          }
        }
        if (isBaseMap) {
          if (pathname.endsWith('/export')) {
            contentType = 'image/png'
            const m = String(params.size || '1024,768').match(/^(\d+),(\d+)$/)
            const w = m ? Math.min(2400, Number(m[1])) : 1024
            const h = m ? Math.min(1600, Number(m[2])) : 768
            outBuf = getBasePng(w, h)
            return respond()
          }
          if (pathname.endsWith('/MapServer') || pathname.endsWith('/MapServer/')) {
            return jsonRes({
              currentVersion: 10.81,
              mapName: 'light-base',
              spatialReference: { wkid: 3857 },
              singleFusedMapCache: false,
              initialExtent: { xmin: 104, ymin: 30, xmax: 114, ymax: 38, spatialReference: { wkid: 4326 } },
              fullExtent: { xmin: 104, ymin: 30, xmax: 114, ymax: 38, spatialReference: { wkid: 4326 } },
              units: 'esriDecimalDegrees',
              capabilities: 'Map,Query',
              supportedImageFormatTypes: 'PNG32',
              documentInfo: {},
              layers: [{ id: 0, name: 'base', parentLayerId: -1, defaultVisibility: true, subLayerIds: null, minScale: 0, maxScale: 0 }],
              tables: [],
            })
          }
          if (pathname.endsWith('/MapServer/0') || pathname.endsWith('/MapServer/0/query')) {
            return jsonRes({ id: 0, name: 'base', type: 'Feature Layer', geometryType: 'esriGeometryPolygon', objectIdField: 'OBJECTID', fields: [], capabilities: 'Query', features: [] })
          }
        }
        status = 404
        return jsonRes({})
      }, MOCK_DELAY)
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    base,
    state,
    reqLog,
    geoGets,
    clearLogs() {
      reqLog.length = 0
      geoGets.length = 0
    },
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}

async function viewEval(page, fn, arg) {
  return page.evaluate(
    async ({ fnStr, a }) => {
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
  for (let i = 0; i < 6; i++) {
    const mask = page.locator('.dsh-geo-mask:visible')
    if ((await mask.count()) === 0) break
    const closeBtn = mask.last().locator('.dsh-geo-dialog-close:visible, .dsh-geo-basemap-dialog-close:visible').first()
    if (await closeBtn.count()) await closeBtn.click({ timeout: 3000 }).catch(() => {})
    else await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(150)
  }
  const errClose = page.locator('.dsh-geo-error-close:visible')
  for (let i = 0; i < 8 && (await errClose.count()) > 0; i++) {
    await errClose.first().click({ timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(100)
  }
}

async function addDescriptor(page, desc, settleMs = 700) {
  await closeAllDialogs(page)
  await page.locator('.dsh-geo-tool-add-json').first().click({ timeout: 10000 })
  const dlg = page.locator('.dsh-geo-dialog:visible').last()
  await dlg.locator('textarea').waitFor({ state: 'visible', timeout: 10000 })
  await dlg.locator('textarea').fill(JSON.stringify(desc))
  await dlg.locator('button.dsh-geo-btn-primary').last().click()
  await page.waitForTimeout(settleMs)
}

async function getLayerState(page, title) {
  return viewEval(
    page,
    ({ view, arg }) => {
      const layer = view.map.layers.toArray().find(x => x.title === arg.title)
      const companions = view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__')
      const toArr = raw => (!raw ? [] : Array.isArray(raw) ? raw : raw.toArray ? raw.toArray() : Array.from(raw))
      if (!layer) return { found: false, companionsCount: companions.length }
      return {
        found: true,
        loaded: Boolean(layer.loaded),
        visible: layer.visible,
        labelsVisible: layer.labelsVisible,
        where: toArr(layer.labelingInfo).map(lc => lc?.where ?? ''),
        definitionExpression: layer.definitionExpression ?? null,
        companionsCount: companions.length,
        companions: companions.map(c => ({ labelsVisible: c.labelsVisible, visible: c.visible })),
        scale: Math.round(view.scale),
      }
    },
    { title },
  )
}

async function waitLayerCondition(page, title, predicate, timeoutMs = 30000) {
  const start = Date.now()
  let last = null
  while (Date.now() - start < timeoutMs) {
    last = await viewEval(page, async ({ view, arg }) => {
      const layer = view.map.layers.toArray().find(x => x.title === arg.title)
      if (!layer) return { found: false }
      return {
        found: true,
        loaded: Boolean(layer.loaded),
        labelsVisible: layer.labelsVisible,
        where: layer.labelingInfo?.[0]?.where ?? '',
        companionCount: view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').length,
      }
    }, { title })
    if (predicate(last)) return { ok: true, state: last, elapsedMs: Date.now() - start }
    await page.waitForTimeout(250)
  }
  return { ok: false, state: last, elapsedMs: Date.now() - start }
}

async function shotLabelPixels(page, clip, name) {
  const buf = await page.screenshot({ path: name ? path.join(outDir, name) : undefined, clip })
  return countLabelPixels(buf)
}

async function viewClip(page) {
  const box = await page.locator('.esri-view').first().boundingBox()
  const w = Math.min(900, Math.round(box.width - 120))
  const h = Math.min(620, Math.round(box.height - 90))
  return { x: Math.round(box.x + (box.width - w) / 2), y: Math.round(box.y + (box.height - h) / 2), width: w, height: h }
}

async function startMonitor(page, title, extra = {}) {
  const key = extra.key || 'main'
  await viewEval(
    page,
    ({ view, arg }) => {
      const layer = view.map.layers.toArray().find(x => x.title === arg.title)
      const m = {
        t0: performance.now(),
        samples: 0,
        labelsFalseCount: 0,
        labelsFalseWhileBusyCount: 0,
        labelsTransitions: [],
        maxFalseStreakMs: 0,
        curFalseStart: null,
        companionMissingWhileActive: 0,
        companionLabelsFalseWhileActive: 0,
        sourceUnmutedCount: 0,
        sourceNotMutedWhereCount: 0,
      }
      const toArr = raw => (!raw ? [] : Array.isArray(raw) ? raw : raw.toArray ? raw.toArray() : Array.from(raw))
      m.timer = setInterval(() => {
        const now = performance.now()
        m.samples++
        const busy = Boolean(view.interacting || view.animation || !view.stationary)
        const lv = layer?.labelsVisible ?? null
        if (lv !== false) m.curFalseStart = null
        else if (m.curFalseStart === null) m.curFalseStart = now
        if (m.curFalseStart !== null && now - m.curFalseStart > m.maxFalseStreakMs) m.maxFalseStreakMs = now - m.curFalseStart
        if (lv === false) {
          m.labelsFalseCount++
          if (busy) m.labelsFalseWhileBusyCount++
        }
        if (lv !== m._lastLv) {
          m.labelsTransitions.push({ t: Math.round(now - m.t0), v: lv, busy })
          m._lastLv = lv
        }
        if (arg.trackPolygon) {
          const cs = view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__')
          if (layer?.__dshLabelSpecEnabled !== false && cs.length === 0) m.companionMissingWhileActive++
          for (const c of cs) {
            if (c.labelsVisible !== true) m.companionLabelsFalseWhileActive++
          }
          if (layer && layer.labelsVisible !== false) m.sourceUnmutedCount++
          if (layer && toArr(layer.labelingInfo).some(lc => String(lc?.where ?? '').trim() !== '1=2')) m.sourceNotMutedWhereCount++
        }
      }, 16)
      window['__qaMon_' + arg.key] = m
    },
    { title, key, trackPolygon: Boolean(extra.trackPolygon) },
  )
}

async function stopMonitor(page, key = 'main') {
  return page.evaluate(k => {
    const m = window['__qaMon_' + k]
    if (!m) return null
    clearInterval(m.timer)
    return {
      durationMs: Math.round(performance.now() - m.t0),
      samples: m.samples,
      labelsFalseCount: m.labelsFalseCount,
      labelsFalseWhileBusyCount: m.labelsFalseWhileBusyCount,
      maxFalseStreakMs: Math.round(m.maxFalseStreakMs),
      labelsTransitions: m.labelsTransitions,
      companionMissingWhileActive: m.companionMissingWhileActive,
      companionLabelsFalseWhileActive: m.companionLabelsFalseWhileActive,
      sourceUnmutedCount: m.sourceUnmutedCount,
      sourceNotMutedWhereCount: m.sourceNotMutedWhereCount,
    }
  }, key)
}

async function checkSampleOidsInView(page, title, maxCheck = 120) {
  return viewEval(
    page,
    async ({ view, arg }) => {
      const layer = view.map.layers.toArray().find(x => x.title === arg.title)
      const where = layer?.labelingInfo?.[0]?.where ?? ''
      const m = where.match(/IN\s*\(([^)]*)\)/i)
      if (!m || !m[1]) return { oidCount: 0, checked: 0, insideRatio: null, where }
      const ids = m[1].split(',').map(s => Number(s.trim())).filter(Number.isFinite)
      const slice = ids.slice(0, arg.maxCheck)
      const res = await layer.queryFeatures({ objectIds: slice, outFields: [layer.objectIdField || 'OBJECTID'], returnGeometry: true })
      const feats = res?.features ?? []
      const ext = view.extent
      const extMerc = ext.xmax > 1000
      let inside = 0
      for (const f of feats) {
        let x = f.geometry.x
        let y = f.geometry.y
        const wkid = f.geometry.spatialReference?.wkid ?? ext.spatialReference?.wkid
        if (wkid === 4326 && extMerc) {
          x = (x / 180) * 20037508.342789244
          y = (Math.log(Math.tan(Math.PI / 4 + (f.geometry.y * Math.PI) / 360)) / Math.PI) * 20037508.342789244
        } else if (wkid === 3857 && !extMerc) {
          const lon = (x / 20037508.342789244) * 180
          const lat = ((2 * Math.atan(Math.exp((y / 20037508.342789244) * Math.PI)) - Math.PI / 2) * 180) / Math.PI
          x = lon
          y = lat
        }
        if (x >= ext.xmin && x <= ext.xmax && y >= ext.ymin && y <= ext.ymax) inside++
      }
      return { oidCount: ids.length, checked: feats.length, insideRatio: feats.length ? Number((inside / feats.length).toFixed(4)) : null }
    },
    { title, maxCheck },
  )
}

async function installQuerySpy(page, title) {
  await viewEval(
    page,
    async ({ view, arg }) => {
      const layer = view.map.layers.toArray().find(x => x.title === arg.title)
      if (!layer) return false
      if (!window.__qSpy) window.__qSpy = { qfSample: [], lvoSample: 0 }
      if (!layer.__qaQfWrapped) {
        const orig = layer.queryFeatures.bind(layer)
        layer.queryFeatures = q => {
          if (window.__qSpy && q && q.returnGeometry === false && !q.objectIds && q.num) {
            window.__qSpy.qfSample.push({ t: performance.now(), num: q.num })
          }
          return orig(q)
        }
        layer.__qaQfWrapped = true
      }
      try {
        const lv = await view.whenLayerView(layer)
        if (lv && !lv.__qaLvWrapped) {
          const origIds = lv.queryObjectIds.bind(lv)
          lv.queryObjectIds = q => {
            if (window.__qSpy && q && q.geometry) window.__qSpy.lvoSample++
            return origIds(q)
          }
          lv.__qaLvWrapped = true
        }
      } catch {}
      return true
    },
    { title },
  )
}

async function resetQuerySpy(page) {
  await page.evaluate(() => {
    window.__qSpy = { qfSample: [], lvoSample: 0 }
  })
}

async function readQuerySpy(page) {
  return page.evaluate(() => {
    const s = window.__qSpy
    return s ? { qfSampleCount: s.qfSample.length, lvoSample: s.lvoSample } : null
  })
}

function groupBursts(reqs, gapMs = 150) {
  const bursts = []
  for (const r of reqs) {
    const cur = bursts[bursts.length - 1]
    if (!cur || r.t - cur.endT > gapMs) bursts.push({ startT: r.t, endT: r.t, count: 1 })
    else {
      cur.endT = r.t
      cur.count++
    }
  }
  return bursts.map(b => b.count)
}

async function toggleLabelViaUi(page, title, targetEnabled) {
  await closeAllDialogs(page)
  const closeStyle = page.locator('[aria-label="关闭样式面板"]:visible')
  if (await closeStyle.count()) await closeStyle.first().click().catch(() => {})
  await page.waitForTimeout(150)

  const findAndClickStyle = async () =>
    page.evaluate(layerTitle => {
      const rowEl = [...document.querySelectorAll('.dsh-geo-layer-item')].find(el =>
        el.querySelector('.dsh-geo-layer-title')?.textContent?.trim() === layerTitle,
      )
      const more = rowEl?.querySelector('.dsh-geo-more')
      if (!more) return false
      more.click()
      const item = [...document.querySelectorAll('.dsh-geo-layer-menu .dsh-geo-layer-menu-item')]
        .find(b => b.textContent?.trim() === '图层样式')
      if (!item) return false
      item.click()
      return true
    }, title)

  let clicked = await findAndClickStyle()
  if (!clicked) {
    const layersBtn = page.locator('button.dsh-geo-tool-layers').first()
    if (await layersBtn.count()) await layersBtn.click().catch(() => {})
    await page.waitForTimeout(400)
    clicked = await findAndClickStyle()
  }
  if (!clicked) throw new Error(`找不到图层「${title}」的样式按钮`)
  await page.waitForTimeout(350)

  for (let attempt = 0; attempt < 5; attempt++) {
    const sw = page.locator('button[role="switch"][aria-label="启用标注"]:visible')
    if (await sw.count()) break
    const headClicked = await page.evaluate(() => {
      for (const h of document.querySelectorAll('.dsh-geo-style-section-head')) {
        if (h.textContent?.includes('标注要素')) { h.click(); return true }
      }
      return false
    })
    if (!headClicked) break
    await page.waitForTimeout(250)
  }
  const sw = page.locator('button[role="switch"][aria-label="启用标注"]:visible').first()
  await sw.waitFor({ state: 'visible', timeout: 10000 })
  for (let i = 0; i < 4; i++) {
    const checked = (await sw.getAttribute('aria-checked')) === 'true'
    if (checked === targetEnabled) break
    await sw.click()
    await page.waitForTimeout(650)
  }
  await closeAllDialogs(page)
  const closeStyleAfter = page.locator('[aria-label="关闭样式面板"]:visible')
  if (await closeStyleAfter.count()) await closeStyleAfter.first().click().catch(() => {})
  await page.waitForTimeout(250)
}

async function setView(page, centerLngLat, scale, duration = 0) {
  return viewEval(
    page,
    async ({ view, session, arg }) => {
      try {
        const pt = window.__qaMercPt(view, arg.center[0], arg.center[1])
        await view.goTo({ center: pt, scale: arg.scale }, { duration: arg.duration })
        return { ok: true, scale: view.scale, cx: view.center.x, cy: view.center.y }
      } catch (e) {
        return { ok: false, err: String(e?.message || e), scale: view.scale }
      }
    },
    { center: centerLngLat, scale, duration },
  )
}

/** 把点符号缩成 3px 无描边小点，降低 SwiftShader 光栅化负担，避免符号描边遮住标签视觉判读。 */
async function shrinkPointSymbols(page, title) {
  await viewEval(
    page,
    ({ view, session, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg.title)
      if (l && session.arcgis.SimpleRenderer && session.arcgis.SimpleMarkerSymbol) {
        l.renderer = new session.arcgis.SimpleRenderer({
          symbol: new session.arcgis.SimpleMarkerSymbol({ size: 3, color: [34, 197, 94, 255], outline: { color: [0, 0, 0, 0], width: 0 } }),
        })
      }
    },
    { title },
  )
}

async function runWheelZoom(page, deltas, intervalMs = 90) {
  const clip = await viewClip(page)
  const cx = clip.x + clip.width / 2
  const cy = clip.y + clip.height / 2
  await page.mouse.move(cx, cy)
  for (const dy of deltas) {
    await page.mouse.wheel(0, dy)
    await page.waitForTimeout(intervalMs)
  }
}

async function waitViewIdle(page, quietMs = 400, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const st = await viewEval(page, ({ view }) => ({ stationary: view.stationary, interacting: view.interacting, anim: Boolean(view.animation), updating: view.updating }))
    if (st.stationary && !st.interacting && !st.anim && !st.updating) {
      await page.waitForTimeout(quietMs)
      return
    }
    await page.waitForTimeout(120)
  }
}

/** 独立测量：连续缩放到目标 scale 后红色标签像素首次达到稳态 85% 的耗时（相对 scale 最后变化时刻）。 */
async function measurePixelRecovery(page, title, startScale, targetScale, center) {
  const clip = await viewClip(page)
  await setView(page, center, targetScale, 0)
  await waitViewIdle(page, 1000)
  // 等像素本身稳定（连续两帧差异 <3%）
  let steadyDark = await shotLabelPixels(page, clip, `pixel-ref-${title}.png`)
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(500)
    const next = await shotLabelPixels(page, clip)
    if (Math.abs(next - steadyDark) <= Math.max(20, steadyDark * 0.03)) {
      steadyDark = next
      break
    }
    steadyDark = next
  }

  await setView(page, center, startScale, 0)
  await waitViewIdle(page, 800)
  await page.waitForTimeout(800)

  await viewEval(page, async ({ view, session, arg }) => {
    const pt = window.__qaMercPt(view, arg.center[0], arg.center[1])
    window.__qaPixelStopT = performance.now()
    const h = view.watch('scale', () => { window.__qaPixelStopT = performance.now() })
    for (const s of arg.scales) {
      await view.goTo({ center: pt, scale: s }, { duration: 240 }).catch(() => {})
    }
    h.remove()
  }, { center, scales: [startScale * 0.72, startScale * 0.45, targetScale] })

  const tStopPage = await page.evaluate(() => window.__qaPixelStopT || performance.now())
  const timeline = []
  const tEnd = Date.now() + 8000
  while (Date.now() < tEnd) {
    const tBefore = await page.evaluate(() => performance.now())
    const buf = await page.screenshot({ clip })
    const tAfter = await page.evaluate(() => performance.now())
    const dark = countLabelPixels(buf)
    const midRel = Math.round((tBefore + tAfter) / 2 - tStopPage)
    timeline.push({ relMs: midRel, costMs: Math.round(tAfter - tBefore), dark })
    if (timeline.length >= 2 && dark >= steadyDark * 0.85 && timeline[timeline.length - 2].dark >= steadyDark * 0.85) break
  }
  const reached = timeline.find(x => x.dark >= steadyDark * 0.85 && steadyDark > 0)
  return { steadyDark, timeTo85PctMs: reached ? reached.relMs : null, timeline }
}

async function scenarioRemotePoint(page, mock, label, svcPath) {
  console.log(`\n=== Remote FeatureServer scenario: ${label} ===`)
  const title = `QA-${label}`
  const desc = {
    id: `qa-${label}`,
    title,
    sourceType: 'featureserver',
    ref: { kind: 'url', url: `${mock.base}${svcPath}/FeatureServer` },
    arcgis: { layerId: 0 },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: true, classes: [{ id: 'lc1', field: 'name', style: RED_LABEL_STYLE }] },
  }
  await setView(page, [108.94, 34.34], 1500000, 0)
  await addDescriptor(page, desc, 1000)
  await closeAllDialogs(page)
  const initWait = await waitLayerCondition(page, title, s => s.labelsVisible === true && s.where.includes('IN ('), 45000)
  await waitViewIdle(page, 1200)
  await setView(page, [108.94, 34.34], 1500000, 0)
  await waitViewIdle(page, 1200)
  await page.waitForTimeout(1200)

  await shrinkPointSymbols(page, title)
  await page.waitForTimeout(1200)
  const initState = await getLayerState(page, title)
  const initDark = await shotLabelPixels(page, await viewClip(page), `A-${label}-initial.png`)
  record(`A/${label}/initial-labeled`, initWait.ok && initState.labelsVisible && initDark > 200, {
    initialSampleMs: initWait.elapsedMs,
    labelsVisible: initState.labelsVisible,
    redLabelPixels: initDark,
    scale: initState.scale,
  })

  await installQuerySpy(page, title)

  // A1: 连续 goTo 动画缩放全程 labelsVisible 不翻 false
  await resetQuerySpy(page)
  await startMonitor(page, title)
  await viewEval(page, async ({ view, session }) => {
    const pt = window.__qaMercPt(view, 108.94, 34.34)
    for (const s of [1200000, 850000, 600000, 900000, 1400000]) {
      await view.goTo({ center: pt, scale: s }, { duration: 240 }).catch(() => {})
    }
  })
  await page.waitForTimeout(1500)
  const mon1 = await stopMonitor(page)
  record(`A/${label}/continuous-goTo-labels-stay-visible`, mon1.labelsFalseCount === 0, {
    samples: mon1.samples,
    labelsFalseCount: mon1.labelsFalseCount,
    labelsFalseWhileBusyCount: mon1.labelsFalseWhileBusyCount,
    maxFalseStreakMs: mon1.maxFalseStreakMs,
    transitions: mon1.labelsTransitions,
  })

  // A2 + B: 多段滚轮缩放，标注全程可见，抽样按批次（>150ms 间隔）聚类每批 ≤4（无 9 或 18）
  await page.waitForTimeout(800)
  await installQuerySpy(page, title)
  await resetQuerySpy(page)
  mock.clearLogs()
  await startMonitor(page, title)
  await runWheelZoom(page, [-240, -240, -120, -240, 120, 240, -120, 120, -180, 180], 85)
  await page.waitForTimeout(2500)
  const monWheel = await stopMonitor(page)
  const wheelSpy = await readQuerySpy(page)
  const wheelSampleHttp = mock.reqLog.filter(r => r.queryKind === 'sample')
  const bursts = groupBursts(wheelSampleHttp)
  record(
    `B/${label}/wheel-sample-batches-max-4`,
    wheelSampleHttp.length > 0 && bursts.every(c => c <= 4) && monWheel.labelsFalseCount === 0,
    { qfSampleCount: wheelSpy.qfSampleCount, httpSampleCount: wheelSampleHttp.length, burstSizes: bursts, labelsFalseCount: monWheel.labelsFalseCount },
  )

  // 严格单次滚轮缩放：单独一发
  await page.waitForTimeout(1500)
  await resetQuerySpy(page)
  mock.clearLogs()
  await runWheelZoom(page, [-240], 10)
  await page.waitForTimeout(3000)
  const singleSpy = await readQuerySpy(page)
  const singleHttpSample = mock.reqLog.filter(r => r.queryKind === 'sample')
  const sampleConvergence = await checkSampleOidsInView(page, title)
  record(
    `B/${label}/strict-one-wheel-le-4-and-oid-converged`,
    singleSpy.qfSampleCount <= 4 && singleHttpSample.length <= 4 && (sampleConvergence.insideRatio ?? 0) >= 0.85,
    {
      qfSampleCount: singleSpy.qfSampleCount,
      httpSampleRequests: singleHttpSample.length,
      lvoSampleClientQueries: singleSpy.lvoSample,
      numParams: singleHttpSample.map(r => r.num),
      oidConvergence: sampleConvergence,
    },
  )

  // B 客户端 layerView 抽样：空闲窗口内微小平移（Point 实例 + 校验 extent 移动），最多尝试 4 次
  let clientBest = null
  for (let attempt = 0; attempt < 4; attempt++) {
    // 先等 layerView 已完成当前视野加载（满足「对已加载完成的 layerView 区域」前提）
    await viewEval(page, async ({ view, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg.title)
      const tEnd = performance.now() + 5000
      while (performance.now() < tEnd) {
        const lv = l && view.allLayerViews?.toArray?.().find(v => v.layer === l)
        if (lv && !lv.updating && !lv.dataUpdating && view.stationary && !view.animation) return true
        await new Promise(r => setTimeout(r, 100))
      }
      return false
    }, { title })
    await installQuerySpy(page, title)
    await resetQuerySpy(page)
    mock.clearLogs()
    const pan = await viewEval(page, async ({ view, arg }) => {
      const beforeX = view.center.x
      const c = view.center.clone()
      c.x += view.extent.width * (0.006 + arg.attempt * 0.001)
      try {
        await view.goTo({ center: c, scale: view.scale }, { duration: 0 })
        return { beforeX, afterX: view.center.x, moved: Math.abs(view.center.x - beforeX) > 0 }
      } catch (e) {
        return { beforeX, afterX: view.center.x, moved: false, err: String(e?.message || e) }
      }
    }, { title, attempt })
    await page.waitForTimeout(2200)
    const spy = await readQuerySpy(page)
    const httpSample = mock.reqLog.filter(r => r.queryKind === 'sample').length
    const st = await getLayerState(page, title)
    clientBest = { attempt: attempt + 1, ...spy, httpSampleRequests: httpSample, ...pan, labelsVisible: st.labelsVisible }
    if (pan.moved && spy.lvoSample > 0 && httpSample === 0 && spy.qfSampleCount === 0) break
  }
  const clientRedPixels = await shotLabelPixels(page, await viewClip(page), `B-${label}-after-client-sampling.png`)
  record(
    `B/${label}/layerView-client-sampling-zero-network`,
    clientBest && clientBest.lvoSample > 0 && clientBest.httpSampleRequests === 0 && clientBest.qfSampleCount === 0 && clientBest.labelsVisible === true && clientRedPixels > 200,
    { ...clientBest, redLabelPixels: clientRedPixels },
  )

  // D: layer.visible = false 不发抽样；恢复 true 后补采且 where 含 IN
  await viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    l.visible = false
  }, { title })
  await page.waitForTimeout(300)
  await resetQuerySpy(page)
  mock.clearLogs()
  await runWheelZoom(page, [240, 240], 100)
  await page.waitForTimeout(1200)
  const hiddenSpy = await readQuerySpy(page)
  const hiddenHttpSample = mock.reqLog.filter(r => r.queryKind === 'sample').length
  await viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    l.visible = true
  }, { title })
  await page.waitForTimeout(2500)
  const shownSpy = await readQuerySpy(page)
  const shownState = await getLayerState(page, title)
  record(
    `D/${label}/layer-visible-false-skips-sampling-and-resumes`,
    hiddenSpy.qfSampleCount === 0 && hiddenHttpSample === 0 && shownSpy.qfSampleCount > 0 && shownState.labelsVisible === true && (shownState.where[0] || '').includes('IN ('),
    {
      whileHidden: { qfSample: hiddenSpy.qfSampleCount, httpSample: hiddenHttpSample },
      afterShow: { qfSample: shownSpy.qfSampleCount, labelsVisible: shownState.labelsVisible, whereHasIn: (shownState.where[0] || '').includes('IN (') },
    },
  )

  // D: 过滤条件括号与 definitionExpression（先写入带 OR 的用户过滤基准，再多次抽样/刷新/缩放）
  await viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    const lc = l.labelingInfo[0].clone()
    lc.where = "kind = '幼儿园' OR value > 450"
    l.labelingInfo = [lc]
    l.__dshLabelSpecEnabled = true
    l.labelsVisible = true
    l.definitionExpression = 'value >= 3'
  }, { title })
  for (let i = 0; i < 3; i++) {
    await viewEval(page, ({ view, session, arg }) => {
      const l = view.map.layers.toArray().find(x => x.title === arg.title)
      session.syncPolygonLabelOverlay(l)
    }, { title })
    await runWheelZoom(page, [i % 2 === 0 ? -200 : 200], 10)
    await page.waitForTimeout(800)
  }
  const filterState = await getLayerState(page, title)
  const w = filterState.where[0] || ''
  const inCount = (w.match(/IN\s*\(/gi) || []).length
  record(
    `D/${label}/filter-parens-and-definitionExpression-clean`,
    inCount === 1 && w.startsWith("(kind = '幼儿园' OR value > 450) AND (") && filterState.definitionExpression === 'value >= 3',
    { whereSample: w.slice(0, 80), inCount, definitionExpression: filterState.definitionExpression },
  )
  await viewEval(page, ({ view, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    l.definitionExpression = ''
  }, { title })
  await page.waitForTimeout(1000)

  // A3: 红色标签像素恢复 85% 耗时
  const pixelRecovery = await measurePixelRecovery(page, title, 1500000, 900000, [108.94, 34.34])
  record(`A/${label}/pixel-recovery-85pct`, pixelRecovery.timeTo85PctMs !== null && pixelRecovery.steadyDark > 200, pixelRecovery)

  // D: UI 手动关闭标注后缩放保持关闭且无标签像素恢复
  await toggleLabelViaUi(page, title, false)
  await page.waitForTimeout(1200)
  const offClip = await viewClip(page)
  const offDarkBeforeZoom = await shotLabelPixels(page, offClip, `D-${label}-ui-off-before.png`)
  await startMonitor(page, title)
  await runWheelZoom(page, [-200, -200, 200, -150], 85)
  await viewEval(page, async ({ view, session }) => {
    const pt = window.__qaMercPt(view, 109.1, 34.45)
    await view.goTo({ center: pt, scale: 700000 }, { duration: 300 }).catch(() => {})
  })
  await page.waitForTimeout(2000)
  const offMon = await stopMonitor(page)
  const offAfterState = await getLayerState(page, title)
  const offDarkAfterZoom = await shotLabelPixels(page, offClip, `D-${label}-ui-off-after.png`)
  record(
    `D/${label}/ui-label-off-stays-off-during-zoom`,
    offAfterState.labelsVisible === false && offMon.labelsFalseCount === offMon.samples && offDarkAfterZoom < 100,
    {
      labelsVisibleAfter: offAfterState.labelsVisible,
      labelsTrueSamples: offMon.samples - offMon.labelsFalseCount,
      redPixelsBeforeZoom: offDarkBeforeZoom,
      redPixelsAfterZoom: offDarkAfterZoom,
    },
  )
  // 关闭后移除图层（通过 UI 或 session 清理，remote 下一组用不同 URL 不受影响）
  await viewEval(page, ({ view, session, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    if (l) session.removeLayer(l)
  }, { title })
  await page.waitForTimeout(500)
  results.metrics[`remote-${label}`] = { initDark, mon1, pixelRecovery }
}

async function scenarioLocalGeoJsonAndPolygons(page, mock) {
  console.log('\n=== Local GeoJSON 60k points + Polygon companion scenarios ===')
  const ptTitle = 'QA-Local-60k-Points'
  const polyTitle = 'QA-Local-Polys'

  await setView(page, [108.94, 34.34], 1500000, 0)
  await addDescriptor(page, {
    id: 'qa-local-60k-pts',
    title: ptTitle,
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/dense-points.geojson` },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: true, classes: [{ id: 'lc1', field: 'name', style: RED_LABEL_STYLE }] },
  }, 1000)
  await addDescriptor(page, {
    id: 'qa-local-polys',
    title: polyTitle,
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/polys.geojson` },
    renderer: { type: 'simple', symbol: { type: 'simple-fill', color: '#e0f2fe', outline: { color: '#94a3b8', width: 1 } } },
    labeling: { enabled: true, classes: [{ id: 'lc1', field: 'name', style: RED_LABEL_STYLE }] },
  }, 1000)
  await closeAllDialogs(page)
  await waitLayerCondition(page, ptTitle, s => s.labelsVisible === true && s.where.includes('IN ('), 45000)
  await waitLayerCondition(page, polyTitle, s => s.companionCount === 1, 30000)
  await waitViewIdle(page, 1200)
  await setView(page, [108.94, 34.34], 1500000, 0)
  await shrinkPointSymbols(page, ptTitle)
  await waitViewIdle(page, 1000)
  await page.waitForTimeout(2000)

  // 双监控：点 labelsVisible 与面源静音/伴随层 labelsVisible
  await startMonitor(page, ptTitle, { key: 'pt' })
  await startMonitor(page, polyTitle, { key: 'poly', trackPolygon: true })
  await viewEval(page, async ({ view, session }) => {
    const pt = window.__qaMercPt(view, 108.94, 34.34)
    for (const s of [1200000, 850000, 1600000, 1000000, 1350000]) {
      await view.goTo({ center: pt, scale: s }, { duration: 220 }).catch(() => {})
    }
  })
  await page.waitForTimeout(2500)
  const monPt = await stopMonitor(page, 'pt')
  const monPoly = await stopMonitor(page, 'poly')
  const bothStatePt = await getLayerState(page, ptTitle)
  const bothStatePoly = await getLayerState(page, polyTitle)

  const polyCheck = await viewEval(page, async ({ view }) => {
    const comp = view.map.layers.toArray().find(x => x.title === '__dsh_polygon_labels__')
    if (!comp) return { found: false }
    const res = await comp.queryFeatures({ where: '1=1', returnGeometry: true, num: 1000 })
    const ext = view.extent
    const feats = res?.features ?? []
    let inside = 0
    for (const f of feats) {
      const x = f.geometry.x, y = f.geometry.y
      if (x >= ext.xmin && x <= ext.xmax && y >= ext.ymin && y <= ext.ymax) inside++
    }
    return { found: true, count: feats.length, insideRatio: feats.length ? Number((inside / feats.length).toFixed(3)) : null }
  }, {})

  record('A/local-geojson/continuous-zoom-point-stays-visible', monPt.labelsFalseCount === 0 && bothStatePt.labelsVisible === true, {
    samples: monPt.samples,
    labelsFalseCount: monPt.labelsFalseCount,
    transitions: monPt.labelsTransitions,
  })
  record(
    'D/poly+point/polygon-muted-companion-unique-and-updated',
    bothStatePoly.labelsVisible === false &&
      bothStatePoly.where.every(x => x === '1=2') &&
      bothStatePoly.companionsCount === 1 &&
      bothStatePoly.companions.every(c => c.labelsVisible === true) &&
      monPoly.sourceUnmutedCount === 0 &&
      monPoly.sourceNotMutedWhereCount === 0 &&
      monPoly.companionMissingWhileActive === 0 &&
      monPoly.companionLabelsFalseWhileActive === 0 &&
      polyCheck.found &&
      polyCheck.count > 20 &&
      polyCheck.insideRatio >= 0.8 &&
      bothStatePt.labelsVisible === true &&
      (bothStatePt.where[0] || '').includes('IN (') &&
      !(bothStatePt.where[0] || '').includes('1=2'),
    {
      polyLabelsVisible: bothStatePoly.labelsVisible,
      polyWhere: bothStatePoly.where,
      companionsCount: bothStatePoly.companionsCount,
      companionLabelsVisible: bothStatePoly.companions.map(c => c.labelsVisible),
      monPoly: { sourceUnmutedCount: monPoly.sourceUnmutedCount, sourceNotMutedWhereCount: monPoly.sourceNotMutedWhereCount, companionMissing: monPoly.companionMissingWhileActive, companionLabelsFalse: monPoly.companionLabelsFalseWhileActive },
      companionPoints: polyCheck,
      pointWherePrefix: bothStatePt.where[0]?.slice(0, 30),
    },
  )
  await page.screenshot({ path: path.join(outDir, 'D-poly-and-point-after-zoom.png') })

  // D UI 关闭面+点标注
  await toggleLabelViaUi(page, polyTitle, false)
  await toggleLabelViaUi(page, ptTitle, false)
  await page.waitForTimeout(1200)
  const offClip = await viewClip(page)
  const offDark = await shotLabelPixels(page, offClip, 'D-poly-and-point-ui-off.png')
  await runWheelZoom(page, [-240, -240, 200], 90)
  await page.waitForTimeout(1800)
  const polyOffAfter = await getLayerState(page, polyTitle)
  const ptOffAfter = await getLayerState(page, ptTitle)
  const offDarkAfter = await shotLabelPixels(page, offClip, 'D-poly-and-point-ui-off-after-zoom.png')
  record(
    'D/ui-off-polygon-companion-removed-and-point-off',
    polyOffAfter.companionsCount === 0 && ptOffAfter.labelsVisible === false && offDarkAfter < 100,
    { polyCompanionsAfterZoom: polyOffAfter.companionsCount, pointLabelsVisible: ptOffAfter.labelsVisible, redBeforeZoom: offDark, redAfterZoom: offDarkAfter },
  )

  // 面重新开启标注 -> 确认伴随层重新创建（1 个），再通过 session.removeLayer 验证连带清理伴随层
  await toggleLabelViaUi(page, polyTitle, true)
  await waitLayerCondition(page, polyTitle, s => s.companionCount === 1, 20000)
  const beforeRemoveComp = await viewEval(page, ({ view }) => view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').length)
  await viewEval(page, ({ view, session, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    if (l) session.removeLayer(l)
  }, { title: polyTitle })
  await page.waitForTimeout(1200)
  const afterRemoveComp = await viewEval(page, ({ view }) => view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').length)
  const polyFoundAfterRemove = await getLayerState(page, polyTitle)
  record('D/remove-polygon-cleans-companion', beforeRemoveComp === 1 && afterRemoveComp === 0 && !polyFoundAfterRemove.found, { beforeRemoveComp, afterRemoveComp, layerFoundAfter: polyFoundAfterRemove.found })

  // 点重新开启测本地 GeoJSON 红色像素恢复时间
  await toggleLabelViaUi(page, ptTitle, true)
  await waitLayerCondition(page, ptTitle, s => s.labelsVisible === true && s.where.includes('IN ('), 20000)
  const localPixel = await measurePixelRecovery(page, ptTitle, 1500000, 900000, [108.94, 34.34])
  record('A/local-geojson/pixel-recovery-85pct', localPixel.timeTo85PctMs !== null && localPixel.steadyDark > 200, localPixel)

  // 小数据 200 点原生全量
  const sparseTitle = 'QA-Sparse-200'
  await addDescriptor(page, {
    id: 'qa-sparse-200',
    title: sparseTitle,
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/sparse.geojson` },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: true, classes: [{ id: 'lc1', field: 'name', style: RED_LABEL_STYLE }] },
  }, 1500)
  await setView(page, [108.94, 34.34], 600000, 0)
  await page.waitForTimeout(2000)
  const spBefore = await getLayerState(page, sparseTitle)
  await runWheelZoom(page, [-200, -200], 90)
  await page.waitForTimeout(1800)
  const spAfter = await getLayerState(page, sparseTitle)
  const spWhere = (spAfter.where[0] || '').trim()
  record(
    'D/small-200-points/native-full-labeling-no-IN',
    spAfter.labelsVisible === true && !/IN\s*\(/i.test(spWhere) && spWhere !== '1=2' && (spBefore.where[0] || '') === (spAfter.where[0] || ''),
    { beforeWhere: spBefore.where, afterWhere: spAfter.where, labelsVisible: spAfter.labelsVisible },
  )
  await viewEval(page, ({ view, session, arg }) => {
    const l = view.map.layers.toArray().find(x => x.title === arg.title)
    if (l) session.removeLayer(l)
  }, { title: sparseTitle })

  // 8k 线预算 <=200
  const lineTitle = 'QA-Dense-Lines'
  await addDescriptor(page, {
    id: 'qa-dense-lines',
    title: lineTitle,
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/lines.geojson` },
    renderer: { type: 'simple', color: '#38bdf8' },
    labeling: { enabled: true, classes: [{ id: 'lc1', field: 'name', style: { fontSize: 11, color: '#ff0000' } }] },
  }, 1500)
  await waitLayerCondition(page, lineTitle, s => s.labelsVisible === true && s.where.includes('IN ('), 30000)
  const lineState = await getLayerState(page, lineTitle)
  const lineIdsMatch = lineState.where[0]?.match(/IN\s*\(([^)]*)\)/)
  const lineIdCount = lineIdsMatch ? lineIdsMatch[1].split(',').filter(Boolean).length : 0
  record('D/dense-lines/budget-le-200', lineState.labelsVisible === true && lineIdCount > 0 && lineIdCount <= 200, { lineIdCount, labelsVisible: lineState.labelsVisible })

  // 快速开关标注 + 移除图层无孤儿定时器/伴随层/抽样请求
  await viewEval(page, async ({ view, session, arg }) => {
    const layer = view.map.layers.toArray().find(x => x.title === arg.title)
    for (let i = 0; i < 8; i++) {
      layer.__dshLabelSpecEnabled = i % 2 === 1
      layer.labelsVisible = i % 2 === 1
      session.syncPolygonLabelOverlay(layer)
      await new Promise(r => setTimeout(r, 35))
    }
    layer.__dshLabelSpecEnabled = false
    layer.labelsVisible = false
    session.syncPolygonLabelOverlay(layer)
  }, { title: lineTitle })
  await page.waitForTimeout(600)

  await toggleLabelViaUi(page, ptTitle, true)
  await waitLayerCondition(page, ptTitle, s => s.labelsVisible === true, 15000)
  await installQuerySpy(page, ptTitle)
  await viewEval(page, ({ view, session, arg }) => {
    for (const t of [arg.lineTitle, arg.ptTitle]) {
      const l = view.map.layers.toArray().find(x => x.title === t)
      if (l) session.removeLayer(l)
    }
  }, { lineTitle, ptTitle })
  await resetQuerySpy(page)
  await runWheelZoom(page, [-200, 200, -200], 80)
  await page.waitForTimeout(1800)
  const postRemoveSpy = await readQuerySpy(page)
  const postRemoveView = await viewEval(page, ({ view }) => ({
    layers: view.map.layers.map(l => l.title).toArray(),
    companionCount: view.map.layers.toArray().filter(x => x.title === '__dsh_polygon_labels__').length,
  }))
  record(
    'D/rapid-toggle-and-remove-no-orphan-queries-or-companions',
    postRemoveSpy.qfSampleCount === 0 && postRemoveView.companionCount === 0 && !postRemoveView.layers.includes(lineTitle) && !postRemoveView.layers.includes(ptTitle),
    { postRemoveSpy, remainingTitles: postRemoveView.layers, companionCount: postRemoveView.companionCount },
  )
  results.metrics.localPixel = localPixel
}

/** 注入真实 buildArcGisLayer 到页面（测试辅助，不改业务源码）。 */
async function installBuildLayerHelper(page, qaBase) {
  const built = await esbuild({
    stdin: {
      contents: "import { buildArcGisLayer } from './src/client/map/buildLayer'; window.__qaBuildArcGisLayer = buildArcGisLayer;",
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    alias: { '@shared': path.join(root, 'src/shared'), '@client': path.join(root, 'src/client') },
    define: { 'process.env.NODE_ENV': '"production"', __DSH_GEO_ARCGIS_VERSION__: '"qa-fullstack"' },
    logLevel: 'error',
  })
  const code = built.outputFiles[0].text
  await page.route(`${qaBase}/__qa-buildlayer-helper.js`, route =>
    route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: code }),
  )
  await page.addScriptTag({ url: `${qaBase}/__qa-buildlayer-helper.js` })
  const ok = await page.evaluate(() => typeof window.__qaBuildArcGisLayer === 'function')
  if (!ok) throw new Error('buildArcGisLayer helper injection failed')
}

async function buildAndLoadDirect(page, desc, addToMap = true) {
  return viewEval(
    page,
    async ({ view, session, arg }) => {
      window.__qaDirectLayers = window.__qaDirectLayers || {}
      try {
        const layer = await window.__qaBuildArcGisLayer(arg.desc, {
          arcgis: session.arcgis,
          bridge: null,
          viewType: '2d',
          assetsBase: '/dsh-geo/assets',
        })
        window.__qaDirectLayers[arg.key] = layer
        let loadErr = null
        if (arg.load !== false) {
          try {
            await Promise.race([
              layer.load(),
              new Promise((_, rej) => setTimeout(() => rej(new Error('layer.load timeout 15s')), 15000)),
            ])
            if (arg.addToMap) view.map.add(layer)
          } catch (e) {
            loadErr = String(e?.message || e)
          }
        }
        return {
          built: true,
          layerType: layer.type,
          loaded: Boolean(layer.loaded),
          loadErr,
          featureCount: layer.loaded && typeof layer.queryFeatureCount === 'function' ? await layer.queryFeatureCount().catch(() => -1) : null,
          fields: layer.fields ? layer.fields.map(f => f.name) : [],
          urlPreserved: layer.url === arg.desc.ref.url,
        }
      } catch (e) {
        return { built: false, error: String(e?.message || e) }
      }
    },
    { desc, key: desc.title, addToMap },
  )
}

async function scenarioGeoJsonCache(page, mock, qaBase) {
  console.log('\n=== GeoJSON fetch cache & fallback scenarios (C) ===')
  await installBuildLayerHelper(page, qaBase)
  await page.evaluate(() => {
    if (!window.__jsonParseHooked) {
      window.__jsonParseHooked = true
      window.__bigParses = []
      const orig = JSON.parse
      JSON.parse = function (text, ...rest) {
        if (typeof text === 'string' && text.length > 500000) window.__bigParses.push({ t: performance.now(), len: text.length })
        return orig.call(this, text, ...rest)
      }
    }
  })

  // 0. 真实 UI 添加 GeoJSON 描述符端到端 GET 次数校验
  await addDescriptor(page, {
    id: 'qa-cache-ui',
    title: 'QA-Cache-UI',
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/cache-ui.geojson` },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: false },
  }, 1500)
  await viewEval(page, async ({ view }) => {
    const l = view.map.layers.toArray().find(x => x.title === 'QA-Cache-UI')
    if (l) { await l.load().catch(() => {}); try { view.map.remove(l) } catch {} l.destroy?.() }
  }, {})
  await page.waitForTimeout(500)
  const uiGets = mock.geoGets.filter(g => g.urlPath === '/gj/cache-ui.geojson').length
  record('C/ui-add-json-geojson-http-get-le-2', uiGets <= 2 && uiGets >= 1, { uiHttpGetCount: uiGets })
  await viewEval(page, ({ view, session }) => {
    const l = view.map.layers.toArray().find(x => x.title === 'QA-Cache-UI')
    if (l) session.removeLayer(l)
  }, {})

  // 1. 初次加载去重：真实 buildArcGisLayer 完整链路（crs 读取 + 字段推断 + GeoJSONLayer worker）
  const url1 = `${mock.base}/gj/cache-main.geojson`
  const baseGets1 = mock.geoGets.filter(g => g.urlPath === '/gj/cache-main.geojson').length
  const baseBigParses1 = await page.evaluate(() => window.__bigParses.length)
  const b1 = await buildAndLoadDirect(page, {
    id: 'direct-cache-1',
    title: 'Direct-Cache-1',
    sourceType: 'geojson',
    ref: { kind: 'url', url: url1 },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: false },
  })
  await page.waitForTimeout(1500)
  const allGets1 = mock.geoGets.filter(g => g.urlPath === '/gj/cache-main.geojson')
  const bigParses1 = await page.evaluate(() => window.__bigParses.length)
  record(
    'C/buildArcGisLayer-load-get-2-and-one-parse',
    b1.built && b1.loaded && b1.urlPreserved && allGets1.length - baseGets1 <= 2 && allGets1.length - baseGets1 >= 1 && bigParses1 - baseBigParses1 === 1 && b1.fields.includes('name'),
    {
      httpGetCount: allGets1.length - baseGets1,
      mainThreadBigJsonParsesDelta: bigParses1 - baseBigParses1,
      layerLoaded: b1.loaded,
      featureCount: b1.featureCount,
      fields: b1.fields,
      urlPreserved: b1.urlPreserved,
      error: b1.error || b1.loadErr,
    },
  )

  // 2. 60s 内同 URL 再次 buildArcGisLayer：只新增 worker 1 次 GET（prefetch 命中缓存），主线程不重复 JSON.parse
  const baseBigParses2 = await page.evaluate(() => window.__bigParses.length)
  const b2 = await buildAndLoadDirect(page, {
    id: 'direct-cache-2',
    title: 'Direct-Cache-2',
    sourceType: 'geojson',
    ref: { kind: 'url', url: url1 },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: false },
  })
  await page.waitForTimeout(1000)
  const allGets1After2 = mock.geoGets.filter(g => g.urlPath === '/gj/cache-main.geojson')
  const bigParses2 = await page.evaluate(() => window.__bigParses.length)
  record(
    'C/geojson-60s-cache-reuse',
    b2.built && b2.loaded && allGets1After2.length - allGets1.length === 1 && bigParses2 - baseBigParses2 === 0,
    {
      deltaHttpGetsForSecondLayer: allGets1After2.length - allGets1.length,
      totalHttpGets: allGets1After2.length,
      mainThreadBigParsesDelta: bigParses2 - baseBigParses2,
      secondLayerLoaded: b2.loaded,
      error: b2.loadErr,
    },
  )

  // 3. headers 不同 key 不串缓存（prefetch 请求带 X-Tenant，worker 不带 -> 直接数带 X-Tenant 的 GET）
  const urlHdr = `${mock.base}/gj/cache-headers.geojson`
  const mkHdrDesc = (id, tenant) => ({
    id,
    title: id,
    sourceType: 'geojson',
    ref: { kind: 'url', url: urlHdr, headers: { 'X-Tenant': tenant } },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: false },
  })
  await buildAndLoadDirect(page, mkHdrDesc('HdrA-1', 'tenant-A'))
  await buildAndLoadDirect(page, mkHdrDesc('HdrA-2', 'tenant-A'))
  await buildAndLoadDirect(page, mkHdrDesc('HdrB-1', 'tenant-B'))
  await page.waitForTimeout(800)
  const hdrGets = mock.geoGets.filter(g => g.urlPath === '/gj/cache-headers.geojson')
  const tenantAGets = hdrGets.filter(g => g.headers['x-tenant'] === 'tenant-A').length
  const tenantBGets = hdrGets.filter(g => g.headers['x-tenant'] === 'tenant-B').length
  const builtHdr = await viewEval(page, () => {
    const m = window.__qaDirectLayers || {}
    return ['HdrA-1', 'HdrA-2', 'HdrB-1'].map(k => ({ k, loaded: Boolean(m[k]?.loaded) }))
  })
  record(
    'C/geojson-cache-key-distinguishes-headers',
    tenantAGets === 1 && tenantBGets === 1 && builtHdr.every(x => x.loaded),
    { tenantAPrefetchGets: tenantAGets, tenantBPrefetchGets: tenantBGets, totalGetsIncludingWorker: hdrGets.length, layers: builtHdr },
  )

  // 4. 前 2 次 prefetch 500（crs 读取 + 字段推断各失败一次并清缓存），worker 第 3 次请求 200：回退正常图层加载成功
  mock.state.geojsonErrors['/gj/flaky.geojson'] = 'fail-first2'
  const bFlaky = await buildAndLoadDirect(page, {
    id: 'direct-flaky',
    title: 'Direct-Flaky',
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/flaky.geojson` },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: false },
  })
  await page.waitForTimeout(800)
  const flakyGetCount = mock.geoGets.filter(g => g.urlPath === '/gj/flaky.geojson').length
  record(
    'C/geojson-prefetch-transient-500-fallback-loads',
    bFlaky.built && bFlaky.loaded && (bFlaky.featureCount ?? 0) > 0 && flakyGetCount === 3,
    { ...bFlaky, httpGetsTotal: flakyGetCount },
  )

  // 5. 持续 500 / 非法 JSON：buildArcGisLayer 本身不崩溃（回退 fields=undefined），layer.load() 抛原始 SDK 错误；
  //    失败缓存清除不污染后续重试（把 500 恢复为正常后同 URL 立刻能加载成功）。
  mock.state.geojsonErrors['/gj/errcase-500.geojson'] = '500'
  mock.state.geojsonErrors['/gj/errcase-badjson.geojson'] = 'bad-json'
  const b500Again = await buildAndLoadDirect(page, {
    id: 'direct-500-b',
    title: 'Direct-500-B',
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/errcase-500.geojson` },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: false },
  })
  const bBadJson2 = await buildAndLoadDirect(page, {
    id: 'direct-badjson-b',
    title: 'Direct-BadJson-B',
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/errcase-badjson.geojson` },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: false },
  })
  record(
    'C/geojson-500-and-bad-json-original-sdk-error-no-crash',
    b500Again.built && b500Again.loaded === false && Boolean(b500Again.loadErr) && bBadJson2.built && bBadJson2.loaded === false && Boolean(bBadJson2.loadErr),
    {
      http500: { built: b500Again.built, loaded: b500Again.loaded, loadErr: (b500Again.loadErr || '').slice(0, 160) },
      badJson: { built: bBadJson2.built, loaded: bBadJson2.loaded, loadErr: (bBadJson2.loadErr || '').slice(0, 160) },
    },
  )

  // 失败缓存未污染后续同 URL 重试
  delete mock.state.geojsonErrors['/gj/errcase-500.geojson']
  const retryOk = await buildAndLoadDirect(page, {
    id: 'direct-500-retry',
    title: 'Direct-500-Retry',
    sourceType: 'geojson',
    ref: { kind: 'url', url: `${mock.base}/gj/errcase-500.geojson` },
    renderer: { type: 'simple', color: '#22c55e' },
    labeling: { enabled: false },
  })
  record('C/geojson-failed-promise-evicted-retry-succeeds', retryOk.built && retryOk.loaded && (retryOk.featureCount ?? 0) > 0, retryOk)

  // 清理所有直接建层
  await viewEval(page, ({ view }) => {
    for (const l of Object.values(window.__qaDirectLayers || {})) {
      try { if (view.map.layers.includes(l)) view.map.remove(l) } catch {}
      try { l.destroy?.() } catch {}
    }
  })

  const unhandled = await page.evaluate(() => (window.__unhandledRejections || []).slice())
  record('C/no-unhandled-promise-rejections', unhandled.length === 0, unhandled)
}

async function main() {
  let qa = null
  let mock = null
  let browser = null
  try {
    qa = await startQaServer(0)
    mock = await startMockServer()

    browser = await chromium.launch({
      headless: true,
      executablePath: CHROME,
      args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    })
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    await context.addInitScript(() => {
      window.__unhandledRejections = []; window.__qaMercPt = (view, lon, lat) => { const R = 20037508.342789244, p = view.center.clone(); p.x = (lon / 180) * R; p.y = (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) * R; return p; }
      window.addEventListener('unhandledrejection', ev => {
        window.__unhandledRejections.push(String(ev.reason?.message || ev.reason))
      })
    })
    const page = await context.newPage()
    page.setDefaultTimeout(45000)
    page.on('pageerror', err => {
      results.pageErrors.push(String(err?.message ?? err))
      console.log('[pageerror]', String(err?.message ?? err).slice(0, 200))
    })

    await page.goto(qa.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('.esri-view', { timeout: 60000 })
    await page.waitForTimeout(3500)
    await closeAllDialogs(page)

    await addDescriptor(page, {
      id: 'qa-light-base',
      title: 'QA-Light-Base',
      sourceType: 'mapserver',
      ref: { kind: 'url', url: `${mock.base}/arcgis/rest/services/base/MapServer` },
    }, 1200)
    await closeAllDialogs(page)
    await setView(page, [108.94, 34.34], 1500000, 0)
    await page.waitForTimeout(1500)
    await closeAllDialogs(page)
    await page.screenshot({ path: path.join(outDir, '00-basemap-ready.png') })

    await scenarioRemotePoint(page, mock, 'RemotePg', '/arcgis/rest/services/mockPg')
    await saveReport()
    await scenarioRemotePoint(page, mock, 'RemoteNoPg', '/arcgis/rest/services/mockNoPg')
    await saveReport()
    await scenarioLocalGeoJsonAndPolygons(page, mock)
    await saveReport()
    await scenarioGeoJsonCache(page, mock, qa.base)
    await saveReport()

    results.metrics.finalUnhandled = await page.evaluate(() => (window.__unhandledRejections || []).slice())
    await page.screenshot({ path: path.join(outDir, '99-final.png') })
    record('D/overall-pageErrors-zero', results.pageErrors.length === 0 && results.metrics.finalUnhandled.length === 0, {
      pageErrors: results.pageErrors,
      unhandledRejections: results.metrics.finalUnhandled,
    })
  } catch (err) {
    results.fatalError = String(err?.stack || err)
    console.error('FATAL', err)
  } finally {
    await saveReport()
    if (browser) await browser.close().catch(() => {})
    if (mock) await mock.close().catch(() => {})
    if (qa) {
      await qa.close().catch(() => {})
      await fs.rm(qa.root, { recursive: true, force: true }).catch(() => {})
    }
  }
  const total = results.checks.length
  const passed = results.checks.filter(c => c.pass).length
  console.log(`\nQA SUMMARY: ${passed}/${total} checks passed. Report: ${path.join(outDir, 'report.json')}`)
}

export { startMockServer, viewEval, countLabelPixels, viewClip }

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err)
    process.exitCode = 1
  })
}
