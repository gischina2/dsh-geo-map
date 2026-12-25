import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { build } from 'esbuild'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = `${process.pid}-${Date.now()}`
const outFile = path.join(root, `.vite-vendor-config-${stamp}.mjs`)

const startedAt = performance.now()

function matchesPattern(pattern, target) {
  if (pattern instanceof RegExp) {
    pattern.lastIndex = 0
    return pattern.test(target)
  }
  if (typeof pattern === 'function') {
    return Boolean(pattern(target))
  }
  if (typeof pattern === 'string') {
    const escaped = pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/\\\\]*')
    return new RegExp(escaped).test(target)
  }
  return false
}

function isIgnored(patterns, target) {
  return patterns.some(pattern => matchesPattern(pattern, target))
}

async function loadViteConfig() {
  await build({
    entryPoints: [path.join(root, 'vite.config.ts')],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node22'],
    packages: 'external',
    logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(outFile).href)
  const raw = mod.default ?? mod
  const resolved = typeof raw === 'function' ? raw({ command: 'serve', mode: 'development' }) : raw
  return await resolved
}

let server = null
try {
  const config = await loadViteConfig()

  // 1) Static configuration assertions
  const watchIgnored = config.server?.watch?.ignored ?? []
  const ignoredList = Array.isArray(watchIgnored) ? watchIgnored : [watchIgnored]
  assert.ok(ignoredList.length > 0, 'server.watch.ignored must be non-empty')

  assert.ok(
    isIgnored(ignoredList, 'D:\\codes\\ai\\dsh\\dsh-geo-map\\src\\demo\\.temp\\ddemo11\\index.html'),
    'Windows absolute .temp path must be ignored',
  )
  assert.ok(isIgnored(ignoredList, '/src/demo/.temp/xxx'), 'POSIX .temp path must be ignored')
  assert.ok(
    isIgnored(ignoredList, 'D:\\codes\\ai\\dsh\\dsh-geo-map\\src\\demo\\.temp'),
    'The .temp directory itself must be ignored so chokidar never descends into it',
  )
  assert.ok(
    !isIgnored(ignoredList, 'D:\\codes\\ai\\dsh\\dsh-geo-map\\src\\client\\panel\\MapPanel.tsx'),
    'MapPanel.tsx must NOT be ignored',
  )
  assert.ok(!isIgnored(ignoredList, 'src/demo/main.ts'), 'src/demo/main.ts must NOT be ignored')

  const nodeModulesTarget = 'D:\\codes\\ai\\dsh\\dsh-geo-map\\node_modules\\vite\\package.json'
  assert.ok(isIgnored(ignoredList, nodeModulesTarget), 'node_modules must be ignored by watch rules')

  const entries = config.optimizeDeps?.entries ?? []
  assert.ok(Array.isArray(entries) && entries.includes('index.html'), 'optimizeDeps.entries must include index.html')
  assert.ok(
    entries.every(entry => !String(entry).includes('.temp')),
    'optimizeDeps.entries must not reference .temp',
  )
  assert.ok(config.optimizeDeps?.exclude?.includes('@arcgis/core'), 'optimizeDeps.exclude must keep @arcgis/core')

  const definedVersion = config.define?.__DSH_GEO_ARCGIS_VERSION__
  assert.ok(typeof definedVersion === 'string' && definedVersion.length > 0, 'define version must be non-empty')
  const parsedVersion = JSON.parse(definedVersion)
  assert.ok(typeof parsedVersion === 'string' && parsedVersion.length > 0 && parsedVersion !== 'dev',
    `define version should be a non-dev content version, got ${parsedVersion}`)

  // 2) Real Vite dev server integration test on an ephemeral port
  const vendorCandidates = [
    path.join(root, 'public/vendor/arcgis.js'),
    path.join(root, 'dist/arcgis.js'),
  ]
  const vendorFile = vendorCandidates.find(file => fs.existsSync(file))
  assert.ok(vendorFile, 'vendor bundle must exist for integration test')
  const vendorStat = fs.statSync(vendorFile)

  server = await createServer({
    ...config,
    configFile: false,
    logLevel: 'silent',
    // Isolated cacheDir so this test never invalidates/deletes the running dev server's
    // shared node_modules/.vite cache (which also trips bulk-delete guards).
    cacheDir: path.join(root, '.temp', 'vite-vendor-test-cache', stamp),
    server: {
      ...config.server,
      port: 0,
      strictPort: false,
      watch: {
        ...config.server?.watch,
        ignored: config.server?.watch?.ignored,
      },
    },
  })
  await server.listen()

  // Wait for chokidar's initial scan of public assets (15k+ files) to settle
  // before timing HTTP requests. Chokidar runs with `ignoreInitial: true` and
  // does not reliably emit `ready` to late listeners, so poll watched counts.
  const sumWatchedItems = () => {
    const current = server.watcher.getWatched()
    let total = Object.keys(current).length
    for (const items of Object.values(current)) total += items.length
    return total
  }
  let previousCount = sumWatchedItems()
  let stablePolls = 0
  for (let i = 0; i < 40 && stablePolls < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 500))
    const count = sumWatchedItems()
    stablePolls = count === previousCount ? stablePolls + 1 : 0
    previousCount = count
  }

  const watched = server.watcher.getWatched()
  const watchedPaths = []
  for (const [dir, items] of Object.entries(watched)) {
    watchedPaths.push(dir)
    for (const item of items) watchedPaths.push(path.join(dir, item))
  }
  const leakedTempPaths = watchedPaths.filter(p => /(^|[\\/])\.temp([\\/]|$)/.test(p))
  assert.equal(leakedTempPaths.length, 0, `watcher must not watch .temp, found: ${leakedTempPaths.slice(0, 5).join(', ')}`)
  assert.ok(watchedPaths.length > 0, 'watcher should still be watching normal project files')

  // Merged watcher options must still include node_modules protection (default or user rule).
  const resolvedIgnored = server.config.server.watch.ignored ?? []
  const resolvedList = Array.isArray(resolvedIgnored) ? resolvedIgnored : [resolvedIgnored]
  assert.ok(isIgnored(resolvedList, nodeModulesTarget), 'resolved Vite watch options must still ignore node_modules')

  const address = server.httpServer.address()
  const port = typeof address === 'object' && address ? address.port : 0
  assert.ok(port > 0, 'dev server must listen on an ephemeral port')
  const baseUrl = `http://127.0.0.1:${port}`

  // Full GET with Vite's `import` query + version query
  const getStart = performance.now()
  const getRes = await fetch(`${baseUrl}/vendor/arcgis.js?import&v=dev`, {
    signal: AbortSignal.timeout(10000),
  })
  assert.equal(getRes.status, 200, 'GET vendor bundle status')
  const contentType = getRes.headers.get('content-type') ?? ''
  assert.ok(contentType.includes('javascript'), `Content-Type should be JS, got ${contentType}`)
  assert.equal(getRes.headers.get('cache-control'), 'no-cache')
  const etag = getRes.headers.get('etag')
  assert.ok(etag && etag.length > 0, 'ETag header must be present')
  assert.ok(getRes.headers.get('last-modified'), 'Last-Modified header must be present')

  const body = Buffer.from(await getRes.arrayBuffer())
  const downloadMs = performance.now() - getStart
  assert.equal(body.length, vendorStat.size, 'downloaded byte length must equal vendor file size')
  const prefix = Buffer.alloc(4096)
  const fd = fs.openSync(vendorFile, 'r')
  try {
    fs.readSync(fd, prefix, 0, prefix.length, 0)
  } finally {
    fs.closeSync(fd)
  }
  assert.ok(body.subarray(0, 4096).equals(prefix), 'response body must start with raw bundle bytes (no Vite transform)')
  assert.ok(downloadMs < 5000, `full vendor download must take < 5000ms, took ${downloadMs.toFixed(1)}ms`)

  // Conditional GET -> 304 with empty body
  const inmRes = await fetch(`${baseUrl}/vendor/arcgis.js?import&v=dev`, {
    headers: { 'If-None-Match': etag },
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(inmRes.status, 304, 'If-None-Match matching ETag must return 304')
  const inmBody = await inmRes.arrayBuffer()
  assert.equal(inmBody.byteLength, 0, '304 response body must be empty')

  // Weak ETag comparison
  const weakRes = await fetch(`${baseUrl}/vendor/arcgis.js?import&v=dev`, {
    headers: { 'If-None-Match': `W/${etag}` },
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(weakRes.status, 304, 'Weak If-None-Match should also return 304')
  await weakRes.arrayBuffer()

  // HEAD -> headers only, no body
  const headRes = await fetch(`${baseUrl}/vendor/arcgis.js?import&v=dev`, {
    method: 'HEAD',
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(headRes.status, 200, 'HEAD status')
  assert.equal(Number(headRes.headers.get('content-length')), vendorStat.size, 'HEAD Content-Length must equal file size')
  const headBody = await headRes.arrayBuffer()
  assert.equal(headBody.byteLength, 0, 'HEAD body must be empty')

  // Font fallback protection: missing font -> 404, not SPA index.html 200
  const fontRes = await fetch(`${baseUrl}/fonts/nonexistent-test/123.pbf`, {
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(fontRes.status, 404, 'missing font must return 404')
  await fontRes.arrayBuffer()

  console.log(
    `[vite-vendor-dev] PASS: watcher watched ${watchedPaths.length} paths (0 in .temp), ` +
    `GET ${body.length} bytes in ${downloadMs.toFixed(1)}ms, 304/weak-304/HEAD ok, missing font 404 ok ` +
    `(total ${(performance.now() - startedAt).toFixed(0)}ms)`,
  )
} finally {
  if (server) await server.close()
  try {
    fs.unlinkSync(outFile)
  } catch {
    // temp bundle already removed or never created
  }
}
