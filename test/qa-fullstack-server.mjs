/**
 * QA full-stack server: real Node host plugin (`lib/host` apply(ctx)) serving
 * all /dsh-geo/* routes (prepare/upload/gdb-layers/attributes/export/layers/
 * vendor/assets/fonts/tiles), plus a static shell bundling MapPanel with the
 * production createHostBridge(). No business source files are modified.
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promises as fs, createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build as esbuild } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(here, '..')

async function prepareWorkspace(root) {
  const workspaceDir = path.join(root, 'workspace')
  await fs.mkdir(workspaceDir, { recursive: true })

  // 1. Lines (24 polylines, numeric flow, categorical road)
  const lineFeatures = []
  for (let i = 0; i < 24; i++) {
    const baseX = 116.2 + (i % 6) * 0.12
    const baseY = 39.82 + Math.floor(i / 6) * 0.1
    const coords = []
    for (let k = 0; k < 6; k++) coords.push([Number((baseX + k * 0.02).toFixed(5)), Number((baseY + Math.sin(i + k) * 0.008).toFixed(5))])
    lineFeatures.push({
      type: 'Feature',
      properties: {
        name: `道路${i + 1}`,
        flow: 15 + i * 13 + (i % 3) * 4,
        road: ['高速', '国道', '省道', '县道'][i % 4],
      },
      geometry: { type: 'LineString', coordinates: coords },
    })
  }
  await fs.writeFile(path.join(workspaceDir, 'lines.geojson'), JSON.stringify({ type: 'FeatureCollection', features: lineFeatures }))

  // 2. Points (32 points, numeric pop, categorical kind)
  const pointFeatures = []
  for (let i = 0; i < 32; i++) {
    pointFeatures.push({
      type: 'Feature',
      properties: {
        name: `点位${i + 1}`,
        pop: 100 + i * 97,
        kind: ['商业', '住宅', '工业', '绿地'][i % 4],
      },
      geometry: { type: 'Point', coordinates: [Number((116.25 + (i % 8) * 0.06).toFixed(5)), Number((39.84 + Math.floor(i / 8) * 0.06).toFixed(5))] },
    })
  }
  await fs.writeFile(path.join(workspaceDir, 'points.geojson'), JSON.stringify({ type: 'FeatureCollection', features: pointFeatures }))

  // 3. Polygons (16 rectangles, numeric gdp, categorical cat)
  const polyFeatures = []
  for (let i = 0; i < 16; i++) {
    const x = 116.2 + (i % 4) * 0.14
    const y = 39.82 + Math.floor(i / 4) * 0.1
    polyFeatures.push({
      type: 'Feature',
      properties: {
        name: `区块${i + 1}`,
        gdp: 1000 + i * 850,
        cat: ['林地', '耕地', '水域', '建成区'][i % 4],
      },
      geometry: { type: 'Polygon', coordinates: [[[x, y], [x + 0.11, y], [x + 0.11, y + 0.08], [x, y + 0.08], [x, y]]] },
    })
  }
  await fs.writeFile(path.join(workspaceDir, 'polys.geojson'), JSON.stringify({ type: 'FeatureCollection', features: polyFeatures }))

  // 4. Local CSV with lon/lat columns
  const csvLines = ['name,lon,lat,value']
  for (let i = 0; i < 20; i++) csvLines.push(`测试点${i + 1},${(116.3 + i * 0.02).toFixed(4)},${(39.88 + (i % 5) * 0.03).toFixed(4)},${(i + 1) * 5}`)
  await fs.writeFile(path.join(workspaceDir, 'points.csv'), csvLines.join('\n'), 'utf8')

  // 5. Large local GeoJSON (3500 features) for full-load attribute table
  const bigFeatures = []
  for (let i = 0; i < 3500; i++) {
    bigFeatures.push({
      type: 'Feature',
      properties: { name: `批量要素${i}`, idx: i, city: i % 7 === 0 ? '北京' : `城市${i % 23}` },
      geometry: { type: 'Point', coordinates: [110 + (i % 100) * 0.1, 28 + Math.floor(i / 100) * 0.5] },
    })
  }
  await fs.writeFile(path.join(workspaceDir, 'big.geojson'), JSON.stringify({ type: 'FeatureCollection', features: bigFeatures }))

  // 6. Real gallery cached fixtures: shapefile zip, filegdb zip, CSV
  const cacheDir = path.join(here, '.cache', 'geosceneonline')
  const copies = [
    ['shp-gansu.bin', 'gansu.zip'],
    ['gdb-roadtrip.bin', 'roadtrip.zip'],
    ['csv-gongyuan.bin', 'liuzhou.csv'],
  ]
  for (const [srcName, dstName] of copies) {
    const src = path.join(cacheDir, srcName)
    try {
      await fs.copyFile(src, path.join(workspaceDir, dstName))
    } catch {
      console.warn(`[qa-server] cached fixture missing: ${srcName}`)
    }
  }
  return workspaceDir
}

export async function startQaServer(port = Number(process.env.QA_PORT || 5195)) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-geo-qa-fullstack-'))
  process.env.DSH_GEO_CONFIG = path.join(root, 'config.json')
  const workspaceDir = await prepareWorkspace(root)

  // Bundle browser entry with esbuild
  const bundleFile = path.join(root, 'qa-bundle.js')
  await esbuild({
    entryPoints: [path.join(here, 'qa-e2e-entry.tsx')],
    outfile: bundleFile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    alias: {
      '@shared': path.join(repoRoot, 'src/shared'),
      '@client': path.join(repoRoot, 'src/client'),
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      __DSH_GEO_ARCGIS_VERSION__: '"qa-fullstack"',
    },
    logLevel: 'error',
  })

  const { apply } = await import('../lib/host/index.js')
  let hostHandler = null
  const tools = {}
  const fakeSessions = new Map([['qa-session', { header: { cwd: workspaceDir } }]])
  const hostErrors = []
  const ctx = {
    connection: { requestRejection: () => undefined },
    webServer: {
      register: ({ handler: h }) => {
        hostHandler = h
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
      if (name === 'sandboxPolicy') return { workspaceRoot: workspaceDir }
      return undefined
    },
    logger: {
      info: () => {},
      warn: (...args) => console.warn('[host warn]', ...args),
      error: (...args) => {
        hostErrors.push(args.map(String).join(' '))
        console.error('[host error]', ...args)
      },
    },
  }
  apply(ctx)
  if (!hostHandler) throw new Error('Host apply did not register handler')

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>QA Full Stack - dsh-geo-map</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>html,body,#qa-root{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#f8fafc}</style>
</head>
<body>
  <div id="qa-root"></div>
  <script type="module" src="/qa-bundle.js"></script>
</body>
</html>`

  const mime = {
    '.geojson': 'application/geo+json; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.zip': 'application/zip',
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const pathname = decodeURIComponent(url.pathname)
      if (pathname.startsWith('/dsh-geo/')) {
        await hostHandler(req, res)
        return
      }
      if (pathname === '/favicon.ico') {
        res.statusCode = 204
        res.end()
        return
      }
      if (pathname === '/' || pathname === '/index.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(html)
        return
      }
      if (pathname === '/qa-bundle.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        createReadStream(bundleFile).pipe(res)
        return
      }
      if (pathname.startsWith('/fixtures/')) {
        const file = path.resolve(workspaceDir, pathname.slice('/fixtures/'.length))
        if (!file.startsWith(workspaceDir + path.sep)) {
          res.statusCode = 403
          res.end('forbidden')
          return
        }
        res.setHeader('Content-Type', mime[path.extname(file).toLowerCase()] || 'application/octet-stream')
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Cache-Control', 'no-store')
        createReadStream(file)
          .on('error', () => {
            if (!res.headersSent) res.statusCode = 404
            res.end('not found')
          })
          .pipe(res)
        return
      }
      res.statusCode = 404
      res.end('not found')
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }))
      } else {
        res.end()
      }
    }
  })

  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    base,
    root,
    workspaceDir,
    tools,
    hostErrors,
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startQaServer()
  console.log(`QA_SERVER_READY ${s.base} workspace=${s.workspaceDir}`)
}
