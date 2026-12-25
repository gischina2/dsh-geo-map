/**
 * FileGDB GDAL worker process for the Vite dev server.
 *
 * Usage: node scripts/filegdb-dev-worker.mjs <repoRoot>
 *
 * Why a separate process: the dev server may run under a Node version for which
 * gdal-async has no prebuilt native binding (e.g. Node 26 while only the Node 22
 * ABI binary is installed). Vite spawns this worker with a Node executable that
 * matches an installed `gdal-async/lib/binding/node-v<abi>-<platform>-<arch>`
 * build, and communicates over newline-delimited JSON on stdout/stdin.
 *
 * Requests (one JSON object per line):  { id, method: 'layers' | 'convert', ... }
 * Responses (one JSON object per line): { id, ok: true, result } | { id, ok: false, error }
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(process.argv[2] || process.cwd())
const bundleDir = path.join(root, '.temp')
fs.mkdirSync(bundleDir, { recursive: true })
const bundleFile = path.join(bundleDir, `filegdb-worker-${process.pid}-${Date.now()}.mjs`)

// Keep stdout strictly for protocol frames; route any diagnostic logs to stderr.
const logToStderr = (...args) => {
  process.stderr.write(`${args.map(a => (a instanceof Error ? a.stack || a.message : String(a))).join(' ')}\n`)
}
console.log = logToStderr
console.warn = logToStderr

function cleanupBundle() {
  try {
    fs.unlinkSync(bundleFile)
  } catch {
    // already removed
  }
}
process.once('exit', cleanupBundle)

async function main() {
  await build({
    entryPoints: [path.join(root, 'src/host/convert/filegdb.ts')],
    outfile: bundleFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node18'],
    packages: 'external',
    alias: { '@shared': path.join(root, 'src/shared') },
    logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(bundleFile).href)
  // Bundle code is now in memory; remove the file so no scratch files accumulate.
  cleanupBundle()

  const handlers = {
    layers: params => mod.listFileGdbLayers(params.gdbPath),
    layerDetails: params => mod.listFileGdbLayerDetails(params.gdbPath),
    convert: params => mod.convertFileGdb(params.gdbPath, params.layerName || undefined, params.maxFeatures),
  }

  const send = payload => {
    process.stdout.write(`${JSON.stringify(payload)}\n`)
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  // Serialize GDAL operations inside one worker for native library thread safety.
  let queue = Promise.resolve()
  rl.on('line', line => {
    const trimmed = line.trim()
    if (!trimmed) return
    queue = queue.then(async () => {
      let msg
      try {
        msg = JSON.parse(trimmed)
      } catch {
        return
      }
      try {
        const handler = handlers[msg.method]
        if (!handler) throw new Error(`未知 worker 方法: ${msg.method}`)
        const result = await handler(msg.params ?? {})
        send({ id: msg.id, ok: true, result })
      } catch (error) {
        send({
          id: msg.id,
          ok: false,
          error: {
            code: typeof error?.code === 'string' && error.code ? error.code : 'CONVERT_FAILED',
            message: error?.message || String(error),
            ...(error?.hint ? { hint: error.hint } : {}),
          },
        })
      }
    })
  })
  rl.on('close', () => {
    queue.then(() => process.exit(0))
  })
}

main().catch(error => {
  logToStderr('[filegdb-dev-worker] startup failed:', error)
  cleanupBundle()
  process.exit(1)
})
