import { defineConfig, type Plugin } from 'vite'
import path from 'node:path'
import { createHash } from 'node:crypto'
import os from 'node:os'
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))

/**
 * Resolve a stable dev cache-busting version for the ArcGIS vendor bundle.
 *
 * Uses vendor size + mtime instead of a fixed `'dev'` string so rebuilding the
 * vendor bundle updates `?v=...` (avoiding stale browser module caches), while
 * ordinary page refreshes keep the exact same URL. Reading only `stat` avoids
 * hashing 16 MB of JavaScript synchronously on every config evaluation.
 */
function resolveArcgisDevVersion(): string {
  const candidates = [
    path.join(root, 'public/vendor/arcgis.js'),
    path.join(root, 'dist/arcgis.js'),
  ]
  const file = candidates.find(item => existsSync(item))
  if (!file) return 'dev'
  try {
    const stat = statSync(file)
    return createHash('sha256')
      .update(`${stat.size}:${Math.floor(stat.mtimeMs)}`)
      .digest('hex')
      .slice(0, 12)
  } catch {
    return 'dev'
  }
}

/**
 * Watch-ignore patterns for build artifacts and scratch output directories.
 *
 * Regexes (instead of bare relative globs) are used so matching works for both
 * absolute and cwd-relative paths with either `/` or `\` separators on Windows,
 * and matches the ignored directory itself (`.../.temp`) as well as its
 * descendants. This prevents chokidar from descending into `src/demo/.temp/`
 * (hundreds of thousands of files from historical demo builds).
 * Vite merges these with its built-in ignores (`node_modules`, `.git`, cacheDir).
 */
export const watchIgnoredPatterns: RegExp[] = [
  /(^|[\\/])\.git([\\/]|$)/,
  /(^|[\\/])node_modules([\\/]|$)/,
  /(^|[\\/])\.temp([\\/]|$)/,
  /(^|[\\/])dist([\\/]|$)/,
  /(^|[\\/])dist-demo([\\/]|$)/,
  /[\\/]public[\\/]vendor([\\/]|$)/,
]

/**
 * Serve the prebuilt ArcGIS vendor bundle to the dev server.
 *
 * `loadArcgis()` dynamically imports `/vendor/arcgis.js`, and Vite rewrites that
 * call into `__vite__injectQuery(url, 'import')`, so the browser ends up
 * requesting `/vendor/arcgis.js?v=dev&import` (or `/vendor/arcgis.js?import&v=...`).
 * Requests carrying the `import` marker are deliberately skipped by Vite's
 * public-dir middleware and fall through to the transform pipeline, which
 * refuses to import anything under `public/` and answers with "This file is in
 * /public ... should not be imported from source code".
 *
 * Registering a middleware from `configureServer` runs it before Vite installs
 * its internal middlewares, so the bundle is served verbatim and never
 * transformed. Query parameters are ignored on purpose so `?import&v=...`
 * resolves here. Production is unaffected: `build` copies public/ as-is.
 *
 * Caching and stream hygiene: `Cache-Control: no-cache` forces browsers to
 * revalidate on refresh, while `ETag`/`Last-Modified` let unchanged bundles
 * answer `304 Not Modified` without re-sending 16 MB. `HEAD` is answered from
 * headers only, and client disconnects (refresh mid-download) destroy the file
 * stream immediately to avoid leaked handles and backpressure stalls.
 */
function serveArcgisVendor(): Plugin {
  return {
    name: 'dsh-geo-serve-arcgis-vendor',
    apply: 'serve',
    configureServer(server) {
      // 字形页等二进制静态资源缺失时必须返回 404，而不是 Vite 默认的
      // index.html 回退（200 text/html）。SDK 会把 HTML 当 PBF 解析失败，
      // 判定整个字体不可用；回退字体也失败时整个图层都不会绘制。
      const fontRoot = path.join(root, 'public/fonts')
      server.middlewares.use((req, res, next) => {
        let pathname = ''
        try {
          pathname = decodeURIComponent((req.url ?? '').split('?')[0] ?? '')
        } catch {
          return next()
        }
        if (!pathname.startsWith('/fonts/')) return next()
        const file = path.resolve(fontRoot, pathname.slice('/fonts/'.length))
        if (!file.startsWith(fontRoot + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end('Not Found')
          return
        }
        next()
      })
      const candidates = [
        path.join(root, 'public/vendor/arcgis.js'),
        path.join(root, 'dist/arcgis.js'),
      ]
      server.middlewares.use((req, res, next) => {
        // Query is ignored on purpose: `?import&v=...` must resolve here too.
        if ((req.url ?? '').split('?')[0] !== '/vendor/arcgis.js') return next()
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405
          res.setHeader('Allow', 'GET, HEAD')
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end('Method Not Allowed')
          return
        }
        const file = candidates.find(item => existsSync(item))
        if (!file) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end('[dsh-geo-map] 缺少 ArcGIS vendor bundle，请先执行 npm run build:arcgis')
          return
        }

        const stat = statSync(file)
        const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`
        const ifNoneMatch = req.headers['if-none-match']
        const normalizeTag = (tag: string) => tag.trim().replace(/^W\//, '')
        const notModified = typeof ifNoneMatch === 'string' && ifNoneMatch
          .split(',')
          .some(tag => {
            const trimmed = tag.trim()
            return trimmed === '*' || normalizeTag(trimmed) === etag
          })

        res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        res.setHeader('Cache-Control', 'no-cache')
        res.setHeader('ETag', etag)
        res.setHeader('Last-Modified', stat.mtime.toUTCString())

        if (notModified) {
          res.statusCode = 304
          res.removeHeader('Content-Length')
          res.end()
          return
        }

        res.statusCode = 200
        res.setHeader('Content-Length', stat.size)
        if (req.method === 'HEAD') {
          res.end()
          return
        }

        const stream = createReadStream(file)
        stream.on('error', err => {
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'text/plain; charset=utf-8')
            res.end('Internal Server Error')
          } else if (!res.writableEnded) {
            res.destroy(err)
          }
        })
        res.on('close', () => {
          if (!res.writableEnded) stream.destroy()
        })
        stream.pipe(res)
      })
    },
  }
}

const GDB_DEV_MAX_ZIP_BYTES = 512 * 1024 * 1024
const GDB_DEV_MAX_JSON_BYTES = 2 * 1024 * 1024
const GDB_DEV_MAX_CACHE_ENTRIES = 6
const GDB_DEV_DEFAULT_MAX_FEATURES = 200000
const GDB_DEV_WORKER_DEFAULT_TIMEOUT_MS = 90000

interface FileGdbLayerDetailInfo {
  name: string
  featureCount: number
}

interface FileGdbDevCacheEntry {
  gdbPath: string
  rootDir: string
  layers: string[]
  layerDetails?: FileGdbLayerDetailInfo[]
  activeConverts: number
  lastUsed: number
}

interface FileGdbDevHostModule {
  listFileGdbLayers(gdbPath: string): Promise<string[]>
  listFileGdbLayerDetails?(gdbPath: string): Promise<FileGdbLayerDetailInfo[]>
  convertFileGdb(gdbPath: string, layerName: string | undefined, maxFeatures: number): Promise<unknown>
}

export interface FileGdbDevOptions {
  /** Force the Node child worker even when the current Node ABI has a binding (testing / isolation). */
  forceWorker?: boolean
  workerTimeoutMs?: number
}

export interface FileGdbWorkerClientOptions {
  timeoutMs?: number
  spawnFile?: string
  spawnArgs?: string[]
  stderrMode?: 'inherit' | 'pipe' | 'ignore'
}

function sendGdbJson(res: ServerResponse, status: number, payload: unknown, closeConnection = false): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (closeConnection) res.setHeader('Connection', 'close')
  res.end(JSON.stringify(payload))
}

function readGdbBody(req: IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const onData = (chunk: Buffer | string) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buffer.length
      if (total > maxBytes) {
        settled = true
        req.removeListener('data', onData)
        req.on('error', () => {})
        req.resume()
        resolve(null)
        return
      }
      chunks.push(buffer)
    }
    req.on('data', onData)
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks))
    })
    req.on('error', error => {
      if (settled) return
      settled = true
      reject(error)
    })
  })
}

function normalizeGdbEntryName(name: string): string {
  return name.replace(/\\/g, '/')
}

/** Zip Slip filter: relative paths only, no NUL bytes, no drive letters, no '..' segments, files only. */
function isSafeGdbEntryPath(name: string): boolean {
  if (!name || name.includes('\0') || name.startsWith('/') || name.endsWith('/')) return false
  const segments = name.split('/')
  if (segments.some(segment => segment === '..' || /^[A-Za-z]:/.test(segment))) return false
  return true
}

function findGdbRelativePath(entries: Record<string, Uint8Array>): string | null {
  for (const rawName of Object.keys(entries)) {
    const name = normalizeGdbEntryName(rawName)
    if (name.includes('\0')) continue
    const segments = name.split('/')
    const gdbIndex = segments.findIndex(segment => /\.gdb$/i.test(segment))
    if (gdbIndex >= 0 && gdbIndex < segments.length - 1) {
      return segments.slice(0, gdbIndex + 1).join('/')
    }
  }
  return null
}

function gdbErrorPayload(error: unknown): { code: string; message: string; hint?: string } {
  const err = error as { code?: unknown; message?: unknown; hint?: unknown } | null | undefined
  const code = typeof err?.code === 'string' && err.code ? err.code : 'CONVERT_FAILED'
  const message = typeof err?.message === 'string' && err.message ? err.message : String(error)
  const hint = typeof err?.hint === 'string' && err.hint ? err.hint : undefined
  return hint ? { code, message, hint } : { code, message }
}

function forceKillChildTree(child: ChildProcess): void {
  const pid = child.pid
  const scheduleFallback = (): void => {
    const timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return
      try {
        if (process.platform === 'win32' && pid) {
          execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => {})
        } else if (pid) {
          try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
        }
      } catch {
        // best effort fallback
      }
    }, 1500)
    timer.unref?.()
    child.once('exit', () => clearTimeout(timer))
  }
  try {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  } catch {
    // process may already be exiting
  }
  scheduleFallback()
}

interface GdbWorkerResponse {
  id: number
  ok: boolean
  result?: unknown
  error?: { code?: string; message?: string; hint?: string }
}

function gdalPackageDir(): string {
  try {
    const req = createRequire(import.meta.url)
    return path.dirname(req.resolve('gdal-async/package.json'))
  } catch {
    return path.join(root, 'node_modules', 'gdal-async')
  }
}

function hasGdalBindingForNodeVersion(nodeAbi: string): boolean {
  const dir = path.join(gdalPackageDir(), 'lib', 'binding', 'node-v' + nodeAbi + '-' + process.platform + '-' + process.arch)
  try {
    return existsSync(dir) && readdirSync(dir).some(file => file.endsWith('.node'))
  } catch {
    return false
  }
}

/**
 * Locate a Node executable whose ABI matches an installed gdal-async native
 * prebuild (e.g. Vite running under Node 26 while gdal-async is built for Node 22).
 */
function findGdalCompatibleNode(): string {
  const bindingRoot = path.join(gdalPackageDir(), 'lib', 'binding')
  const installedAbis = new Set<string>()
  try {
    for (const entry of readdirSync(bindingRoot)) {
      const match = /^node-v(\d+)-/.exec(entry)
      if (match && entry.includes('-' + process.platform + '-' + process.arch)) installedAbis.add(match[1]!)
    }
  } catch {
    // No local binding dir; fallback below still tries candidates.
  }

  const candidates: string[] = [process.execPath]
  try {
    const pathLookup = process.platform === 'win32'
      ? execFileSync('where', ['node'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
      : execFileSync('sh', ['-c', 'which -a node'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
    for (const line of pathLookup.split(/\r?\n/)) if (line.trim()) candidates.push(line.trim())
  } catch {
    // ignore PATH lookup failure
  }
  const nvmRoots = [process.env.NVM_HOME, process.env.APPDATA ? path.join(process.env.APPDATA, 'nvm') : ''].filter((item): item is string => Boolean(item))
  for (const nvmRoot of nvmRoots) {
    try {
      for (const dir of readdirSync(nvmRoot)) {
        if (!/^v\d+/.test(dir)) continue
        candidates.push(process.platform === 'win32' ? path.join(nvmRoot, dir, 'node.exe') : path.join(nvmRoot, dir, 'bin', 'node'))
      }
    } catch {
      // ignore missing nvm dir
    }
  }

  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (seen.has(candidate) || !existsSync(candidate)) continue
    seen.add(candidate)
    try {
      const abi = execFileSync(candidate, ['-p', 'process.versions.modules'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (installedAbis.has(abi) && hasGdalBindingForNodeVersion(abi)) return candidate
    } catch {
      // candidate cannot execute; try next
    }
  }
  return 'node'
}

/**
 * Persistent JSON-lines worker for GDAL calls when Vite's own Node ABI lacks a
 * binding. A per-request timeout kills the stuck child and fails queued requests
 * immediately so the serial GDAL queue never stays wedged behind a hung task.
 */
export class FileGdbWorkerClient {
  private child: ChildProcess | null = null
  private seq = 0
  private readonly scriptPath = path.join(root, 'scripts', 'filegdb-dev-worker.mjs')
  private readonly timeoutMs: number
  private readonly options: FileGdbWorkerClientOptions
  private disposed = false
  private pending = new Map<number, {
    child: ChildProcess
    timer: ReturnType<typeof setTimeout>
    resolve: (value: unknown) => void
    reject: (reason: unknown) => void
  }>()

  constructor(options: FileGdbWorkerClientOptions = {}) {
    this.options = options
    this.timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : GDB_DEV_WORKER_DEFAULT_TIMEOUT_MS
  }

  get childPid(): number | null {
    return this.child && this.child.exitCode === null ? (this.child.pid ?? null) : null
  }

  private rejectPendingForChild(child: ChildProcess, reason: unknown): void {
    const ids: number[] = []
    for (const [id, entry] of this.pending) if (entry.child === child) ids.push(id)
    for (const id of ids) {
      const entry = this.pending.get(id)
      if (!entry) continue
      this.pending.delete(id)
      clearTimeout(entry.timer)
      entry.reject(reason)
    }
  }

  private ensureChild(): ChildProcess {
    if (this.disposed) throw { code: 'GDAL_UNAVAILABLE', message: 'FileGDB worker 已关闭' }
    if (this.child && this.child.exitCode === null && this.child.signalCode === null && !this.child.killed) {
      return this.child
    }
    const exe = this.options.spawnFile ?? findGdalCompatibleNode()
    const args = this.options.spawnArgs ?? [this.scriptPath, root]
    const stderrMode = this.options.stderrMode ?? 'inherit'
    const child = spawn(exe, args, {
      cwd: root,
      stdio: ['pipe', 'pipe', stderrMode],
      windowsHide: true,
    })
    this.child = child
    if (stderrMode === 'pipe') child.stderr?.resume()
    child.stdin?.on('error', () => {})

    createInterface({ input: child.stdout!, crlfDelay: Infinity }).on('line', line => {
      let msg: GdbWorkerResponse
      try {
        msg = JSON.parse(line) as GdbWorkerResponse
      } catch {
        return
      }
      const entry = this.pending.get(msg.id)
      if (!entry || entry.child !== child) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.ok) entry.resolve(msg.result)
      else entry.reject(msg.error ?? { code: 'CONVERT_FAILED', message: 'FileGDB worker 转换失败' })
    })
    let goneHandled = false
    const onChildGone = (message: string) => {
      if (goneHandled) return
      goneHandled = true
      if (this.child === child) this.child = null
      this.rejectPendingForChild(child, { code: 'GDAL_UNAVAILABLE', message })
    }
    child.once('exit', code => onChildGone('FileGDB worker 意外退出（code=' + String(code) + '）'))
    child.once('close', code => onChildGone('FileGDB worker 连接已关闭（code=' + String(code) + '）'))
    child.on('error', error => onChildGone('FileGDB worker 启动失败: ' + error.message))
    return child
  }

  request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    let child: ChildProcess
    try {
      child = this.ensureChild()
    } catch (error) {
      return Promise.reject(error)
    }
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id)
        if (!entry || entry.child !== child) return
        this.pending.delete(id)
        clearTimeout(timer)
        entry.reject({ code: 'CONVERT_TIMEOUT', message: 'FileGDB GDAL 转换超时（' + String(this.timeoutMs) + 'ms）' })
        // Kill the wedged process and fail queued requests on the same child now,
        // rather than letting each queued request wait out its own full timeout.
        if (this.child === child) this.child = null
        this.rejectPendingForChild(child, {
          code: 'CONVERT_FAILED',
          message: 'FileGDB 转换进程因前序请求超时被终止，请重试',
        })
        forceKillChildTree(child)
      }, this.timeoutMs)
      this.pending.set(id, {
        child,
        timer,
        resolve: value => {
          clearTimeout(timer)
          resolve(value as T)
        },
        reject: reason => {
          clearTimeout(timer)
          reject(reason)
        },
      })
      child.stdin?.write(JSON.stringify({ id, method, params }) + '\n', error => {
        if (!error) return
        const entry = this.pending.get(id)
        if (!entry || entry.child !== child) return
        this.pending.delete(id)
        clearTimeout(timer)
        entry.reject({ code: 'CONVERT_FAILED', message: error.message })
      })
    })
  }

  dispose(): void {
    this.disposed = true
    const child = this.child
    this.child = null
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject({ code: 'GDAL_UNAVAILABLE', message: 'FileGDB worker 已关闭' })
    }
    this.pending.clear()
    if (child) forceKillChildTree(child)
  }
}

/**
 * Local FileGDB conversion middleware for the Vite dev server (127.0.0.1 demo page).
 * GDAL runs in the Node host process via src/host/convert/filegdb.ts (ssrLoadModule)
 * or in a compatible Node child worker, so the browser only exchanges zip/GeoJSON.
 */
export function serveFileGdbDev(options: FileGdbDevOptions = {}): Plugin {
  return {
    name: 'dsh-geo-filegdb-dev',
    apply: 'serve',
    configureServer(server) {
      const cache = new Map<string, FileGdbDevCacheEntry>()
      const pendingExtract = new Map<string, Promise<FileGdbDevCacheEntry>>()
      let disposed = false
      let hostModulePromise: Promise<FileGdbDevHostModule> | null = null
      const loadHostModule = (): Promise<FileGdbDevHostModule> => {
        if (!hostModulePromise) {
          const modulePath = path.resolve(root, 'src/host/convert/filegdb.ts').replace(/\\/g, '/')
          hostModulePromise = server.ssrLoadModule(modulePath) as Promise<FileGdbDevHostModule>
        }
        return hostModulePromise
      }
      const worker = new FileGdbWorkerClient(
        typeof options.workerTimeoutMs === 'number' ? { timeoutMs: options.workerTimeoutMs } : {},
      )
      const useInProcess = !options.forceWorker && hasGdalBindingForNodeVersion(process.versions.modules)
      const listLayerDetails = async (gdbPath: string): Promise<FileGdbLayerDetailInfo[]> => {
        if (useInProcess) {
          const host = await loadHostModule()
          if (typeof host.listFileGdbLayerDetails === 'function') return host.listFileGdbLayerDetails(gdbPath)
          const names = await host.listFileGdbLayers(gdbPath)
          return names.map(name => ({ name, featureCount: -1 }))
        }
        return worker.request<FileGdbLayerDetailInfo[]>('layerDetails', { gdbPath })
      }
      const convertLayer = (gdbPath: string, layerName: string | undefined, maxFeatures: number): Promise<unknown> =>
        useInProcess
          ? loadHostModule().then(host => host.convertFileGdb(gdbPath, layerName, maxFeatures))
          : worker.request<unknown>('convert', { gdbPath, ...(layerName ? { layerName } : {}), maxFeatures })
      const removeDir = (dir: string): void => {
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
        } catch {
          // Windows file handles can briefly outlive GDAL close; cleanup is best effort.
        }
      }
      const evictOverflow = (): void => {
        while (cache.size > GDB_DEV_MAX_CACHE_ENTRIES) {
          // Map iteration order is LRU order (refreshed via delete + set on access).
          let oldestKey: string | undefined
          for (const [key, entry] of cache) {
            if (entry.activeConverts > 0) continue
            oldestKey = key
            break
          }
          if (oldestKey === undefined) break // all idle slots exhausted by in-flight converts
          const entry = cache.get(oldestKey)
          cache.delete(oldestKey)
          if (entry) removeDir(entry.rootDir)
        }
      }

      const getOrExtract = (token: string, body: Buffer): Promise<FileGdbDevCacheEntry> => {
        const cached = cache.get(token)
        if (cached && existsSync(cached.gdbPath)) {
          cache.delete(token)
          cache.set(token, cached)
          cached.lastUsed = Date.now()
          return Promise.resolve(cached)
        }
        if (cached && cached.activeConverts === 0) cache.delete(token)
        const inflight = pendingExtract.get(token)
        if (inflight) return inflight

        const promise = (async (): Promise<FileGdbDevCacheEntry> => {
          let entries: Record<string, Uint8Array>
          try {
            entries = unzipSync(new Uint8Array(body))
          } catch (error) {
            throw { code: 'INVALID_REF', message: 'zip 解压失败: ' + (error instanceof Error ? error.message : String(error)) }
          }
          const gdbRelative = findGdbRelativePath(entries)
          if (!gdbRelative) {
            throw { code: 'INVALID_REF', message: 'zip 内未找到 .gdb 目录', hint: '请上传包含 .gdb 文件夹的 zip，或直接把 .gdb 文件夹拖入上传框' }
          }
          const rootDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-gdb-' + token.slice(0, 8) + '-'))
          try {
            const resolvedRoot = path.resolve(rootDir)
            const gdbPath = path.resolve(resolvedRoot, ...gdbRelative.split('/'))
            if (!gdbPath.startsWith(resolvedRoot + path.sep)) throw { code: 'INVALID_REF', message: '非法的 .gdb 路径' }
            for (const [rawName, data] of Object.entries(entries)) {
              const name = normalizeGdbEntryName(rawName)
              if (!isSafeGdbEntryPath(name)) continue
              const target = path.resolve(resolvedRoot, ...name.split('/'))
              if (!target.startsWith(resolvedRoot + path.sep)) continue
              mkdirSync(path.dirname(target), { recursive: true })
              writeFileSync(target, data)
            }
            const layerDetails = await listLayerDetails(gdbPath)
            const layers = layerDetails.map(item => item.name)
            if (layers.length === 0) throw { code: 'CONVERT_FAILED', message: 'FileGDB 内没有可读取的图层' }
            if (disposed) throw { code: 'CONVERT_FAILED', message: 'FileGDB 服务已关闭' }
            const entry: FileGdbDevCacheEntry = {
              gdbPath,
              rootDir,
              layers,
              layerDetails,
              activeConverts: 0,
              lastUsed: Date.now(),
            }
            cache.set(token, entry)
            evictOverflow()
            return entry
          } catch (error) {
            // Only ever remove this task's own freshly created temp dir; never a published entry's dir.
            removeDir(rootDir)
            throw error
          }
        })()
        pendingExtract.set(token, promise)
        const clearPending = (): void => {
          if (pendingExtract.get(token) === promise) pendingExtract.delete(token)
        }
        void promise.then(clearPending, clearPending)
        return promise
      }

      // Capture this generation's httpServer reference: Vite restart() Object.assign()es a new
      // httpServer onto the same server object after closing the old one.
      const httpServerRef = server.httpServer
      const cleanup = (): void => {
        if (disposed) return
        disposed = true
        process.removeListener('exit', onExit)
        httpServerRef?.removeListener('close', cleanup)
        worker.dispose()
        for (const entry of cache.values()) removeDir(entry.rootDir)
        cache.clear()
        // In-flight single-flight tasks own their rootDir and delete it on completion when disposed.
        pendingExtract.clear()
      }
      const onExit = (): void => {
        cleanup()
      }

      process.on('exit', onExit)
      httpServerRef?.once('close', cleanup)
      // MiddlewareMode (httpServer === null) and programmatic close() coverage. Wrapping is
      // chained safely when configureServer runs multiple times on the same server instance.
      const originalClose = server.close.bind(server)
      server.close = async () => {
        cleanup()
        return originalClose()
      }

      server.middlewares.use(async (req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0] ?? ''
        if (pathname !== '/__dsh-gdb/layers' && pathname !== '/__dsh-gdb/convert') return next()
        if (disposed) {
          sendGdbJson(res, 503, { ok: false, error: { code: 'CONVERT_FAILED', message: 'FileGDB 服务已关闭' } })
          return
        }

        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST')
          sendGdbJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST 请求' } })
          return
        }

        try {
          if (pathname === '/__dsh-gdb/layers') {
            const body = await readGdbBody(req, GDB_DEV_MAX_ZIP_BYTES)
            if (body === null) {
              sendGdbJson(
                res,
                413,
                { ok: false, error: { code: 'LIMIT_EXCEEDED', message: 'zip 请求体超过 512MB 上限' } },
                true,
              )
              return
            }
            const token = createHash('sha256').update(body).digest('hex')
            try {
              const entry = await getOrExtract(token, body)
              if (disposed) {
                sendGdbJson(res, 503, { ok: false, error: { code: 'CONVERT_FAILED', message: 'FileGDB 服务已关闭' } })
                return
              }
              sendGdbJson(res, 200, { ok: true, token, layers: entry.layers, layerDetails: entry.layerDetails })
            } catch (error) {
              sendGdbJson(res, 400, { ok: false, error: gdbErrorPayload(error) })
            }
            return
          }

          const body = await readGdbBody(req, GDB_DEV_MAX_JSON_BYTES)
          if (body === null) {
            sendGdbJson(
              res,
              413,
              { ok: false, error: { code: 'LIMIT_EXCEEDED', message: 'JSON 请求体超过 2MB 上限' } },
              true,
            )
            return
          }
          let payload: { token?: unknown; layerName?: unknown; maxFeatures?: unknown }
          try {
            payload = JSON.parse(body.toString('utf8')) as typeof payload
          } catch {
            sendGdbJson(res, 400, { ok: false, error: { code: 'INVALID_REF', message: '请求 JSON 解析失败' } })
            return
          }
          const token = typeof payload?.token === 'string' ? payload.token : ''
          const entry = cache.get(token)
          if (!entry) {
            sendGdbJson(res, 404, {
              ok: false,
              error: { code: 'GDB_CACHE_MISS', message: 'GDB 解压缓存已失效，请重新提取' },
            })
            return
          }
          cache.delete(token)
          cache.set(token, entry)
          entry.lastUsed = Date.now()
          entry.activeConverts += 1
          const rawMax = typeof payload.maxFeatures === 'number' ? payload.maxFeatures : Number(payload.maxFeatures)
          const maxFeatures = Number.isFinite(rawMax) && rawMax > 0
            ? Math.min(GDB_DEV_DEFAULT_MAX_FEATURES, Math.floor(rawMax))
            : GDB_DEV_DEFAULT_MAX_FEATURES
          const layerName = typeof payload.layerName === 'string' && payload.layerName ? payload.layerName : undefined
          try {
            const collection = await convertLayer(entry.gdbPath, layerName, maxFeatures)
            sendGdbJson(res, 200, { ok: true, collection })
          } catch (error) {
            sendGdbJson(res, 400, { ok: false, error: gdbErrorPayload(error) })
          } finally {
            entry.activeConverts = Math.max(0, entry.activeConverts - 1)
            entry.lastUsed = Date.now()
            evictOverflow()
          }
        } catch (error) {
          if (!res.writableEnded) {
            sendGdbJson(res, 400, { ok: false, error: gdbErrorPayload(error) })
          }
        }
      })
    },

  }
}

export default defineConfig({
  root: path.join(root, 'src/demo'),
  publicDir: path.join(root, 'public'),
  plugins: [serveArcgisVendor(), serveFileGdbDev()],
  define: {
    __DSH_GEO_ARCGIS_VERSION__: JSON.stringify(resolveArcgisDevVersion()),
  },
  resolve: {
    alias: {
      '@shared': path.join(root, 'src/shared'),
      '@client': path.join(root, 'src/client'),
    },
  },
  optimizeDeps: {
    // ArcGIS is served as a prebuilt ESM vendor bundle, never pre-bundled by Vite.
    exclude: ['@arcgis/core'],
    // Only scan the real demo entry, never HTML files inside historical
    // `src/demo/.temp/` builds (which pull in multi-megabyte bundles).
    entries: ['index.html'],
  },
  build: {
    outDir: path.join(root, 'dist-demo'),
    emptyOutDir: true,
    target: 'es2022',
    // ArcGIS assets must stay as real files: inlining breaks worker/font URLs.
    assetsInlineLimit: 0,
    sourcemap: true,
    chunkSizeWarningLimit: 5000,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    fs: { allow: [root] },
    watch: {
      ignored: watchIgnoredPatterns,
    },
  },
})
