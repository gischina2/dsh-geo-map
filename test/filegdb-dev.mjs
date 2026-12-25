/**
 * FileGDB loading tests:
 * - OpenFileGDB dataset generation (multi-layer, Chinese attributes, EPSG:3857 reprojection);
 * - direct host conversion functions (listFileGdbLayers / convertFileGdb);
 * - Vite dev middleware HTTP endpoints (/__dsh-gdb/layers and /__dsh-gdb/convert):
 *   root-level and wrapper-folder .gdb zips, Zip Slip filtering, error codes,
 *   405/400/404/413 status codes, cache reuse and LRU eviction.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { createServer } from 'vite'
import { zipSync } from 'fflate'

function isPidAlive(pid) {
  if (!pid || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

async function waitPidExit(pid, timeoutMs = 10000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (!isPidAlive(pid)) return true
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return !isPidAlive(pid)
}

/** Find filegdb worker child processes belonging to this test process. */
function findOurWorkerPids() {
  if (process.platform !== 'win32') {
    return []
  }
  const script = `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${process.pid}" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  if (!out) return []
  const parsed = JSON.parse(out)
  const list = Array.isArray(parsed) ? parsed : [parsed]
  return list
    .filter(item => String(item.CommandLine ?? '').includes('filegdb-dev-worker'))
    .map(item => Number(item.ProcessId))
    .filter(Boolean)
}

function gdbTempDirsForToken(token) {
  const prefix = `dsh-gdb-${token.slice(0, 8)}-`
  return fs.readdirSync(os.tmpdir(), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
    .map(entry => path.join(os.tmpdir(), entry.name))
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-filegdb-test-'))
// Bundles live under gitignored .temp/ so bare imports (wellknown, vite, ...) resolve from root/node_modules.
fs.mkdirSync(path.join(root, '.temp'), { recursive: true })
const bundleDir = fs.mkdtempSync(path.join(root, '.temp', 'filegdb-test-'))
const outFile = path.join(bundleDir, 'filegdb-host-bundle.mjs')
const entryFile = path.join(bundleDir, 'filegdb-entry.ts')
const configOutFile = path.join(bundleDir, 'vite-config-bundle.mjs')
const workDir = path.join(tempDir, 'work')
fs.mkdirSync(workDir, { recursive: true })

fs.writeFileSync(
  entryFile,
  [
    `export { listFileGdbLayers, listFileGdbLayerDetails, convertFileGdb } from '${posix(path.join(root, 'src/host/convert/filegdb.ts'))}'`,
    `export { loadGdal } from '${posix(path.join(root, 'src/host/convert/gdal.ts'))}'`,
    '',
  ].join('\n'),
)

function readDirFiles(dir, baseRel = '') {
  const result = {}
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = baseRel ? `${baseRel}/${item.name}` : item.name
    const full = path.join(dir, item.name)
    if (item.isDirectory()) Object.assign(result, readDirFiles(full, rel))
    else if (item.isFile()) result[rel] = new Uint8Array(fs.readFileSync(full))
  }
  return result
}

async function loadViteConfig() {
  await build({
    entryPoints: [path.join(root, 'vite.config.ts')],
    outfile: configOutFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node22'],
    packages: 'external',
    define: { 'import.meta.url': JSON.stringify(pathToFileURL(path.join(root, 'vite.config.ts')).href) },
    logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(configOutFile).href)
  const raw = mod.default ?? mod
  const resolved = typeof raw === 'function' ? raw({ command: 'serve', mode: 'development' }) : raw
  return { config: await resolved, mod }
}

async function postJson(baseUrl, route, body, signalMs = 120000) {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(signalMs),
  })
  const ct = res.headers.get('content-type') ?? ''
  assert.ok(ct.includes('application/json'), `${route} Content-Type must be JSON, got ${ct}`)
  const json = await res.json()
  return { status: res.status, json }
}

async function postZip(baseUrl, bytes, name = 'sample.gdb.zip') {
  const res = await fetch(`${baseUrl}/__dsh-gdb/layers?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: bytes,
    signal: AbortSignal.timeout(120000),
  })
  const ct = res.headers.get('content-type') ?? ''
  assert.ok(ct.includes('application/json'), `/layers Content-Type must be JSON, got ${ct}`)
  const json = await res.json()
  return { status: res.status, json }
}

let server = null
let exitCode = 0
try {
  await build({
    entryPoints: [entryFile],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node22'],
    packages: 'external',
    alias: { '@shared': path.join(root, 'src/shared') },
    logLevel: 'silent',
  })
  const hostMod = await import(pathToFileURL(outFile).href)
  const gdal = await hostMod.loadGdal()

  // 1) Create sample.gdb with roads (EPSG:4326, 3 lines, Chinese field values) and poi_3857 (EPSG:3857, 2 points).
  const gdbPath = path.join(workDir, 'sample.gdb')
  const ds = gdal.drivers.get('OpenFileGDB').create(gdbPath, 0, 0, 0, gdal.GDT_Unknown, [])
  try {
    const roads = ds.layers.create('roads', gdal.SpatialReference.fromEPSG(4326), gdal.wkbLineString, [])
    roads.fields.add(new gdal.FieldDefn('name', gdal.OFTString))
    const lineWkts = [
      'LINESTRING(116.30 39.90, 116.31 39.91)',
      'LINESTRING(116.32 39.92, 116.33 39.93)',
      'LINESTRING(116.34 39.94, 116.35 39.95)',
    ]
    lineWkts.forEach((wkt, index) => {
      const feature = new gdal.Feature(roads)
      feature.fields.set('name', `测试道路-${index + 1}`)
      feature.setGeometry(gdal.Geometry.fromWKT(wkt))
      roads.features.add(feature)
    })

    const pois = ds.layers.create('poi_3857', gdal.SpatialReference.fromEPSG(3857), gdal.wkbPoint, [])
    pois.fields.add(new gdal.FieldDefn('label', gdal.OFTString))
    for (const [label, x, y] of [['兴趣点甲', 12950000, 4860000], ['兴趣点乙', 12951000, 4860100]]) {
      const feature = new gdal.Feature(pois)
      feature.fields.set('label', label)
      feature.setGeometry(gdal.Geometry.fromWKT(`POINT(${x} ${y})`))
      pois.features.add(feature)
    }
  } finally {
    ds.close()
  }

  // 2) Direct host conversion assertions.
  const directLayers = await hostMod.listFileGdbLayers(gdbPath)
  assert.ok(directLayers.includes('roads') && directLayers.includes('poi_3857'), `layers: ${directLayers}`)
  const directDetails = await hostMod.listFileGdbLayerDetails(gdbPath)
  assert.deepEqual(directDetails, [
    { name: 'roads', featureCount: 3 },
    { name: 'poi_3857', featureCount: 2 },
  ], `directDetails: ${JSON.stringify(directDetails)}`)
  const directPoi = await hostMod.convertFileGdb(gdbPath, 'poi_3857', 100)
  assert.equal(directPoi.features.length, 2)
  const [px, py] = directPoi.features[0].geometry.coordinates
  assert.ok(Math.abs(px - 116.33) < 0.1 && Math.abs(py - 39.95) < 0.2, `3857->4326 projection failed: ${px}, ${py}`)
  const directRoads = await hostMod.convertFileGdb(gdbPath, 'roads', 100)
  assert.equal(directRoads.features.length, 3)
  assert.ok(String(directRoads.features[0].properties.name).includes('测试道路'), 'Chinese attribute must round-trip')

  // 3) Build zip variants (root .gdb, wrapper dir, Zip Slip entries, no-gdb zip).
  const gdbFiles = readDirFiles(gdbPath)
  const rootEntries = {}
  const wrapEntries = { '../evil-slip.txt': new TextEncoder().encode('evil') }
  for (const [rel, data] of Object.entries(gdbFiles)) {
    rootEntries[`sample.gdb/${rel}`] = data
    wrapEntries[`wrap/sample.gdb/${rel}`] = data
  }
  const rootZip = zipSync(rootEntries)
  const wrapZip = zipSync(wrapEntries)
  const noGdbZip = zipSync({ 'roads/roads.shp': new Uint8Array([1, 2, 3]) })

  // 4) Real Vite dev server on ephemeral port 0 (never touches 5173).
  const { config, mod: viteConfigModule } = await loadViteConfig()
  server = await createServer({
    ...config,
    configFile: false,
    logLevel: 'silent',
    // Isolated cacheDir so test Vite instances never invalidate the running dev server's shared .vite cache.
    cacheDir: path.join(root, '.temp', 'filegdb-test-vite-cache', String(process.pid)),
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      fs: { allow: [root] },
      watch: null,
    },
  })
  await server.listen()
  const address = server.httpServer.address()
  const port = typeof address === 'object' && address ? address.port : 0
  assert.ok(port > 0, 'ephemeral server must listen')
  const baseUrl = `http://127.0.0.1:${port}`

  // Non-POST -> 405 JSON
  const getRes = await fetch(`${baseUrl}/__dsh-gdb/layers`)
  assert.equal(getRes.status, 405)
  assert.ok((getRes.headers.get('content-type') ?? '').includes('application/json'))
  assert.equal((await getRes.json()).ok, false)

  // Root zip upload + cache hit returns same token
  const rootRes = await postZip(baseUrl, rootZip)
  assert.equal(rootRes.status, 200, JSON.stringify(rootRes.json))
  assert.equal(rootRes.json.ok, true)
  assert.equal(rootRes.json.layers.length, 2)
  assert.deepEqual(rootRes.json.layerDetails, [
    { name: 'roads', featureCount: 3 },
    { name: 'poi_3857', featureCount: 2 },
  ], 'layerDetails must report per-layer feature counts')
  assert.ok(rootRes.json.token.length === 64)
  const rootToken = rootRes.json.token
  const repeatRes = await postZip(baseUrl, rootZip)
  assert.equal(repeatRes.status, 200)
  assert.equal(repeatRes.json.token, rootToken, 'identical zip sha256 must reuse cache token')

  // Convert poi_3857 via HTTP: coordinates projected to WGS84
  const convPoi = await postJson(baseUrl, '/__dsh-gdb/convert', { token: rootToken, layerName: 'poi_3857' })
  assert.equal(convPoi.status, 200, JSON.stringify(convPoi.json))
  assert.equal(convPoi.json.collection.features.length, 2)
  const [cx, cy] = convPoi.json.collection.features[0].geometry.coordinates
  assert.ok(Math.abs(cx - 116.33) < 0.1 && Math.abs(cy - 39.95) < 0.2, `HTTP projected coord wrong: ${cx}, ${cy}`)
  assert.ok(Math.abs(cx) < 180, 'coordinates must not be raw Web Mercator')

  // Convert roads with maxFeatures limit + Chinese attributes
  const convRoads = await postJson(baseUrl, '/__dsh-gdb/convert', {
    token: rootToken,
    layerName: 'roads',
    maxFeatures: 2,
  })
  assert.equal(convRoads.status, 200)
  assert.equal(convRoads.json.collection.features.length, 2, 'maxFeatures must limit features')
  assert.ok(String(convRoads.json.collection.features[0].properties.name).includes('测试道路'))

  // Default layer (no layerName) converts layer 0
  const convDefault = await postJson(baseUrl, '/__dsh-gdb/convert', { token: rootToken })
  assert.equal(convDefault.status, 200)
  assert.ok(convDefault.json.collection.features.length > 0)

  // Unknown layer name -> 400
  const badLayer = await postJson(baseUrl, '/__dsh-gdb/convert', { token: rootToken, layerName: 'missing_layer_xyz' })
  assert.equal(badLayer.status, 400)
  assert.equal(badLayer.json.ok, false)
  assert.ok(badLayer.json.error?.message)

  // Unknown token -> 404 GDB_CACHE_MISS
  const miss = await postJson(baseUrl, '/__dsh-gdb/convert', { token: 'f'.repeat(64), layerName: 'roads' })
  assert.equal(miss.status, 404)
  assert.equal(miss.json.error?.code, 'GDB_CACHE_MISS')

  // Zip without .gdb -> 400
  const noGdb = await postZip(baseUrl, noGdbZip)
  assert.equal(noGdb.status, 400)
  assert.equal(noGdb.json.ok, false)
  assert.match(noGdb.json.error?.message ?? '', /\.gdb/)

  // Fake/corrupted .gdb directory: native GDAL errors (with temp abs path) must be wrapped in friendly Chinese message.
  const fakeGdbDir = path.join(workDir, 'fake.gdb')
  fs.mkdirSync(fakeGdbDir, { recursive: true })
  fs.writeFileSync(path.join(fakeGdbDir, 'dummy.gdbtable'), Buffer.from([0, 1, 2, 3]))
  const assertCleanGdbError = err => {
    assert.equal(err?.code ?? err?.error?.code, 'CONVERT_FAILED', JSON.stringify(err))
    const msg = err?.message ?? err?.error?.message ?? ''
    assert.ok(msg.includes('无法打开 FileGDB'), `expected friendly Chinese message, got ${msg}`)
    assert.ok(!msg.includes(os.tmpdir()) && !/[A-Za-z]:[\\/]/.test(msg) && !msg.includes('Temp\\dsh-gdb'), `must not leak server temp path: ${msg}`)
    return true
  }
  await assert.rejects(hostMod.listFileGdbLayers(fakeGdbDir), assertCleanGdbError)
  await assert.rejects(hostMod.convertFileGdb(fakeGdbDir, undefined, 10), assertCleanGdbError)
  const fakeZip = zipSync({ 'fake.gdb/dummy.gdbtable': new Uint8Array([0, 1, 2, 3]) })
  const fakeHttp = await postZip(baseUrl, fakeZip, 'fake.gdb.zip')
  assert.equal(fakeHttp.status, 400)
  assertCleanGdbError(fakeHttp.json)

  // Wrapper directory zip + Zip Slip entry skipped safely
  const wrapRes = await postZip(baseUrl, wrapZip, 'wrap.gdb.zip')
  assert.equal(wrapRes.status, 200, JSON.stringify(wrapRes.json))
  assert.equal(wrapRes.json.layers.length, 2)
  const wrapConv = await postJson(baseUrl, '/__dsh-gdb/convert', { token: wrapRes.json.token, layerName: 'roads' })
  assert.equal(wrapConv.status, 200)
  assert.equal(wrapConv.json.collection.features.length, 3)
  assert.equal(fs.existsSync(path.join(os.tmpdir(), 'evil-slip.txt')), false, 'Zip Slip entry must not be written outside root')

  // Oversized JSON body (> 2MB) -> 413 JSON (not connection reset)
  const bigBody = JSON.stringify({ token: rootToken, pad: 'x'.repeat(2 * 1024 * 1024 + 64) })
  const bigRes = await fetch(`${baseUrl}/__dsh-gdb/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: bigBody,
    signal: AbortSignal.timeout(15000),
  })
  assert.equal(bigRes.status, 413, `oversized body must return 413, got ${bigRes.status}`)
  assert.equal((await bigRes.json()).ok, false)

  // Major 2 regression: single-flight extraction for concurrent identical-zip cache misses.
  // 12 concurrent /layers chains immediately issuing /convert on completion (old bug: rootDir deleted mid-convert).
  const concZip = zipSync({ ...rootEntries, 'conc-marker.txt': new TextEncoder().encode('conc-test') })
  const concResults = await Promise.all(
    Array.from({ length: 12 }, async () => {
      const listed = await postZip(baseUrl, concZip)
      assert.equal(listed.status, 200, JSON.stringify(listed.json))
      const conv = await postJson(baseUrl, '/__dsh-gdb/convert', { token: listed.json.token, layerName: 'roads' })
      assert.equal(conv.status, 200, `concurrent /convert failed: ${JSON.stringify(conv.json)}`)
      assert.equal(conv.json.collection.features.length, 3)
      return listed.json.token
    }),
  )
  assert.ok(concResults.every(token => token === concResults[0]), 'all concurrent /layers must share one token')
  assert.equal(gdbTempDirsForToken(concResults[0]).length, 1, 'only one extracted temp dir should exist for token')

  // Minor 2: NUL byte entry names skipped without ERR_INVALID_ARG_VALUE leaking server paths.
  const nulZip = zipSync({ ...rootEntries, 'sample.gdb/nul\0name.txt': new Uint8Array([1, 2]) })
  const nulRes = await postZip(baseUrl, nulZip)
  assert.equal(nulRes.status, 200, `NUL entry must be skipped safely: ${JSON.stringify(nulRes.json)}`)
  assert.equal(gdbTempDirsForToken(nulRes.json.token).length, 1)

  // LRU eviction: cache max is 6; add 6 more distinct zips -> oldest token evicted -> 404.
  for (let i = 0; i < 6; i++) {
    const extraEntries = { ...rootEntries, [`extra-${i}.txt`]: new TextEncoder().encode(`unique-${i}`) }
    const res = await postZip(baseUrl, zipSync(extraEntries), `variant-${i}.zip`)
    assert.equal(res.status, 200, `variant ${i} upload failed: ${JSON.stringify(res.json)}`)
  }
  const evicted = await postJson(baseUrl, '/__dsh-gdb/convert', { token: rootToken, layerName: 'roads' })
  assert.equal(evicted.status, 404, `evicted LRU token must return 404, got ${evicted.status}`)
  assert.equal(evicted.json.error?.code, 'GDB_CACHE_MISS')

  // Worker process protocol test (fallback path used when Vite runs under a Node ABI without gdal binding).
  {
    const { spawn } = await import('node:child_process')
    const { createInterface } = await import('node:readline')
    const worker = spawn(process.execPath, [path.join(root, 'scripts', 'filegdb-dev-worker.mjs'), root], {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    try {
      const replies = new Map()
      const waiters = new Map()
      createInterface({ input: worker.stdout, crlfDelay: Infinity }).on('line', line => {
        const msg = JSON.parse(line)
        replies.set(msg.id, msg)
        const waiter = waiters.get(msg.id)
        if (waiter) {
          waiters.delete(msg.id)
          clearTimeout(waiter.timer)
          waiter.resolve(msg)
        }
      })
      const callWorker = (id, method, params) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`worker ${method} timed out`)), 60000)
        waiters.set(id, { resolve, timer })
        worker.stdin.write(JSON.stringify({ id, method, params }) + '\n')
      })
      const wl = await callWorker(1, 'layers', { gdbPath })
      assert.equal(wl.ok, true, JSON.stringify(wl))
      assert.deepEqual(wl.result, ['roads', 'poi_3857'])
      const wc = await callWorker(2, 'convert', { gdbPath, layerName: 'roads', maxFeatures: 3 })
      assert.equal(wc.ok, true, JSON.stringify(wc))
      assert.equal(wc.result.features.length, 3)
      assert.equal(wc.result.features[0].properties.name, '测试道路-1')
      const we = await callWorker(3, 'convert', { gdbPath, layerName: 'absent_layer' })
      assert.equal(we.ok, false)
      assert.ok(we.error?.message)
      worker.stdin.end()
      const exitCodeWorker = await new Promise(resolve => {
        worker.on('exit', code => resolve(code))
        setTimeout(() => { worker.kill(); resolve(-1) }, 15000)
      })
      assert.equal(exitCodeWorker, 0, 'worker must exit cleanly after stdin closes')
      assert.equal(replies.size, 3)
    } finally {
      if (worker.exitCode === null) worker.kill()
    }
  }

  // Major 1 regression: server.close() / restart / middlewareMode cleanup (worker killed, exit listeners removed, dirs deleted).
  {
    const exitBaseline = process.listenerCount('exit')
    const makeServerOptions = pluginOpts => ({
      configFile: false,
      root: config.root,
      resolve: config.resolve,
      cacheDir: path.join(root, '.temp', 'filegdb-test-vite-cache', `${process.pid}-${pluginOpts.forceWorker ? 'w' : 'i'}`),
      logLevel: 'silent',
      plugins: [viteConfigModule.serveFileGdbDev(pluginOpts)],
      server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, fs: { allow: [root] } },
    })

    const s1 = await createServer(makeServerOptions({ forceWorker: true }))
    let s1Closed = false
    try {
      await s1.listen()
      assert.equal(process.listenerCount('exit'), exitBaseline + 1, 'configureServer must add exactly one exit listener')
      const addr1 = s1.httpServer.address().port
      const l1 = await postZip(`http://127.0.0.1:${addr1}`, rootZip)
      assert.equal(l1.status, 200, JSON.stringify(l1.json))
      const dirsBefore = gdbTempDirsForToken(l1.json.token)
      assert.equal(dirsBefore.length, 1)
      const workerPids = findOurWorkerPids()
      assert.equal(workerPids.length, 1, `expected 1 worker child, got ${JSON.stringify(workerPids)}`)
      await s1.close()
      s1Closed = true
      assert.equal(process.listenerCount('exit'), exitBaseline, 'server.close() must remove exit listener')
      assert.ok(await waitPidExit(workerPids[0]), `worker pid ${workerPids[0]} must exit after server.close()`)
      assert.equal(fs.existsSync(dirsBefore[0]), false, 'extracted cache dir must be removed after server.close()')
    } finally {
      if (!s1Closed) await s1.close()
    }

    // Repeated create/close cycles never grow exit listeners (MaxListeners regression).
    for (let i = 0; i < 4; i++) {
      const sCycle = await createServer(makeServerOptions({}))
      try {
        await sCycle.listen()
        assert.equal(process.listenerCount('exit'), exitBaseline + 1, `cycle ${i} listener leak`)
      } finally {
        await sCycle.close()
      }
      assert.equal(process.listenerCount('exit'), exitBaseline)
    }

    // Vite server.restart() closes old server and opens a new one without accumulating listeners or workers.
    const sRestart = await createServer(makeServerOptions({ forceWorker: true }))
    let sRestartClosed = false
    try {
      await sRestart.listen()
      await postZip(`http://127.0.0.1:${sRestart.httpServer.address().port}`, rootZip)
      const pidsBeforeRestart = findOurWorkerPids()
      assert.equal(pidsBeforeRestart.length, 1)
      await sRestart.restart()
      assert.equal(process.listenerCount('exit'), exitBaseline + 1, 'restart must not accumulate exit listeners')
      await postZip(`http://127.0.0.1:${sRestart.httpServer.address().port}`, rootZip)
      const pidsAfterRestart = findOurWorkerPids()
      assert.equal(pidsAfterRestart.length, 1, `restart must not leak old workers: ${JSON.stringify(pidsAfterRestart)}`)
      assert.notEqual(pidsAfterRestart[0], pidsBeforeRestart[0], 'restart must spawn a fresh worker client')
      await sRestart.close()
      sRestartClosed = true
      assert.equal(process.listenerCount('exit'), exitBaseline)
      assert.ok(await waitPidExit(pidsAfterRestart[0]), 'worker after restart must exit on close')
    } finally {
      if (!sRestartClosed) await sRestart.close()
    }

    // middlewareMode (httpServer === null) fallback via closeBundle hook on server.close().
    const sMw = await createServer({ ...makeServerOptions({}), server: { middlewareMode: true, watch: null } })
    try {
      assert.equal(sMw.httpServer, null)
      assert.equal(process.listenerCount('exit'), exitBaseline + 1)
      await sMw.close()
      assert.equal(process.listenerCount('exit'), exitBaseline, 'middlewareMode server.close() must remove exit listener')
    } catch (err) {
      await sMw.close()
      throw err
    }
  }

  // Major 3 regression: worker timeout kills stuck child, fails queued requests immediately, next request auto-spawns.
  {
    const fakeWorkerFile = path.join(workDir, 'fake-worker.mjs')
    fs.writeFileSync(fakeWorkerFile, [
      'import readline from "node:readline"',
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })',
      'let busy = false',
      'const queue = []',
      'function pump() {',
      '  if (busy) return',
      '  const line = queue.shift()',
      '  if (line === undefined) return',
      '  const msg = JSON.parse(line)',
      '  if (msg.method === "hang") {',
      '    busy = true',
      '    setTimeout(() => { busy = false; pump() }, 60000).unref()',
      '    return',
      '  }',
      '  process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { pid: process.pid, value: msg.params?.value } }) + "\\n")',
      '  pump()',
      '}',
      'rl.on("line", line => { queue.push(line); pump() })',
      'rl.on("close", () => process.exit(0))',
      '',
    ].join('\n'), 'utf8')

    const client = new viteConfigModule.FileGdbWorkerClient({
      timeoutMs: 500,
      spawnFile: process.execPath,
      spawnArgs: [fakeWorkerFile],
      stderrMode: 'ignore',
    })
    try {
      const warm = await client.request('echo', { value: 'warm' })
      const stuckPid = warm.pid
      assert.ok(stuckPid > 0)
      const start = Date.now()
      const p1 = client.request('hang', {}).catch(err => err)
      const p2 = client.request('echo', { value: 2 }).catch(err => err)
      const p3 = client.request('echo', { value: 3 }).catch(err => err)
      const r1 = await p1
      const [r2, r3] = await Promise.all([p2, p3])
      const elapsed = Date.now() - start
      assert.equal(r1.code, 'CONVERT_TIMEOUT', `stuck request must get CONVERT_TIMEOUT: ${JSON.stringify(r1)}`)
      assert.equal(r2.code, 'CONVERT_FAILED', `queued request must be rejected immediately by failAll, got ${JSON.stringify(r2)}`)
      assert.equal(r3.code, 'CONVERT_FAILED', `queued request must be rejected immediately by failAll, got ${JSON.stringify(r3)}`)
      assert.ok(elapsed < 1200, `queued rejections must not wait out sequential timeouts (elapsed ${elapsed}ms)`)
      assert.ok(await waitPidExit(stuckPid), `stuck child pid ${stuckPid} must be killed on timeout`)

      const recovered = await client.request('echo', { value: 42 })
      assert.equal(recovered.value, 42)
      assert.notEqual(recovered.pid, stuckPid, 'next request must spawn a fresh worker PID')
      client.dispose()
      assert.ok(await waitPidExit(recovered.pid), 'client.dispose() must kill replacement worker')
    } finally {
      client.dispose()
    }
  }

  console.log('[filegdb-dev] PASS: host + Vite HTTP + worker protocol + Major1 lifecycle cleanup + Major2 single-flight + Major3 timeout kill/restart all OK')
} catch (error) {
  console.error('[filegdb-dev] FAIL:', error)
  exitCode = 1
} finally {
  if (server) {
    try {
      await server.close()
    } catch {
      // ignore close errors during teardown
    }
  }
  try {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    fs.rmSync(bundleDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (cleanupError) {
    console.warn('[filegdb-dev] temp cleanup warning:', cleanupError?.message ?? cleanupError)
  }
  process.exit(exitCode)
}
