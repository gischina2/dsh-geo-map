import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GeoError, GeoLayerDescriptor } from '@shared/types'
import type { CommandResultRequest, LimitConfig, RenderStatusRequest, SaveConfigRequest, SaveLayersRequest } from '@shared/protocol'
import { geoError, toGeoError } from '@shared/errors'
import type { ConfigStore } from './config'
import type { LayerStore } from './layers'
import type { PendingQueue } from './pending'
import { prepareDescriptor, exportDescriptor, listGdbLayers, readDescriptorAttributes } from './convert'
import { listWorkspace } from './workspace'
import {
  emptyElevationTile,
  renderElevationTile,
  renderRasterTile,
  transparentPng,
  type RasterJobInternal,
} from './tiles/geotiff-tiles'
import { serveFile } from './static'
import { configPath } from './config'
import { TEMP_ROOT, ensureJobDir, newJobId, safeJoin, sanitizeFileName } from './temp'

/** Durable plugin-managed uploads; survives restarts and temp cleanup. */
const UPLOAD_ROOT = path.join(path.dirname(configPath()), 'uploads')

/** 天地图失败结果的负缓存：上游 429 / 不可达时，避免 ArcGIS 瓦片重试把限流打得更严重。 */
const TD_FAILURE_TTL_MS = 60 * 1000
const tdFailureCache = new Map<string, { at: number; status: number; body: Record<string, unknown> }>()

function cacheTdFailure(cacheKey: string, status: number, body: Record<string, unknown>): void {
  if (tdFailureCache.size > 500) {
    const oldest = tdFailureCache.keys().next().value
    if (oldest !== undefined) tdFailureCache.delete(oldest)
  }
  tdFailureCache.set(cacheKey, { at: Date.now(), status, body })
}
import { geoProbe } from '../client/probe/geoProbe'

export interface GeoRouteDeps {
  packageRoot: string
  configStore: ConfigStore
  layerStore: LayerStore
  pending: PendingQueue
  jobs: Map<string, RasterJobInternal>
  limits: LimitConfig
  resolveWorkspaceRoot: (sessionId?: string) => Promise<string>
  /** /api/probe 的工作区包含校验，与 geo_probe 工具共用同一套规则。 */
  resolveProbeTarget: (input: string, sessionId?: string) => Promise<{ path?: string; error?: GeoError }>
  reject?: (req: IncomingMessage) => number | undefined
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', Buffer.byteLength(body))
  res.end(body)
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > maxBytes) throw geoError('LIMIT_EXCEEDED', `请求体超过限制: ${size} > ${maxBytes}`)
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

async function readJson<T>(req: IncomingMessage, maxBytes: number): Promise<T> {
  const body = await readBody(req, maxBytes)
  return JSON.parse(body.toString('utf8')) as T
}

/**
 * 分类天地图上游响应：区分“密钥问题 / 限流 / 上游异常”，返回 null 表示正常图片瓦片。
 * HTTP 200 但 Content-Type 是 JSON/XML/文本时，天地图实际返回的是错误说明（常见于 tk 无效或过期），
 * 若只看状态码就会把“tk 失效”误判为“服务正常”。
 */
export function classifyTiandituUpstream(
  status: number,
  contentType: string,
): 'TIANDITU_KEY_INVALID' | 'TIANDITU_RATE_LIMITED' | 'TIANDITU_UPSTREAM' | null {
  if (status === 429) return 'TIANDITU_RATE_LIMITED'
  // 实测：天地图对无效/受限 tk 会返回 401、403，乃至 418。瓦片接口的 4xx 基本都是“请求/密钥被拒绝”，
  // 与 5xx（上游或网络服务异常）必须分开，否则用户分不清该换 tk 还是该修网络。
  if (status >= 400 && status < 500) return 'TIANDITU_KEY_INVALID'
  if (status < 200 || status >= 300) return 'TIANDITU_UPSTREAM'
  return /json|xml|text/i.test(contentType) ? 'TIANDITU_KEY_INVALID' : null
}

/**
 * 转换软超时：超时后给调用方明确错误，而不是无限等待（limits.conversionTimeoutMs 由此真正生效）。
 * 注意这是“软”超时——底层转换不会被强制中断，只结束本次请求的等待。
 */
async function withConversionTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              geoError(
                'CONVERT_TIMEOUT',
                `数据转换超过 ${timeoutMs}ms，已停止等待`,
                '请改用更小的数据，或调整 config.json 的 limits.conversionTimeoutMs',
              ),
            ),
          timeoutMs,
        )
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function isPublicAsset(pathname: string): boolean {
  return (
    pathname.startsWith('/dsh-geo/assets/') ||
    pathname.startsWith('/dsh-geo/fonts/') ||
    pathname.startsWith('/dsh-geo/vendor/') ||
    // Map tile binaries are loaded directly by the ArcGIS tile loader, which
    // does not carry the dsh session cookie. The Tianditu key is injected on
    // the host, and raster job ids are unguessable, so these stay public.
    pathname.startsWith('/dsh-geo/tianditu/') ||
    pathname.startsWith('/dsh-geo/tiles/') ||
    pathname.startsWith('/dsh-geo/elevation/')
  )
}

function encodeRelative(relative: string): string {
  return relative
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/')
}

export function createGeoHandler(deps: GeoRouteDeps) {
  return async function handleGeoRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let pathname: string
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
      pathname = decodeURIComponent(url.pathname)
    } catch {
      sendJson(res, 400, { ok: false, error: '非法 URL' })
      return
    }

    if (!isPublicAsset(pathname) && deps.reject) {
      const rejection = deps.reject(req)
      if (rejection !== undefined) {
        sendJson(res, rejection, {
          ok: false,
          error: rejection === 401 ? 'unauthorized: browser authentication required' : 'forbidden: untrusted request',
        })
        return
      }
    }

    try {
      // Static ArcGIS assets, fonts and the vendor bundle.
      if (pathname.startsWith('/dsh-geo/assets/')) {
        const relative = pathname.slice('/dsh-geo/assets/'.length)
        await serveFile(req, res, safeJoin(path.join(deps.packageRoot, 'public/assets'), relative), 'immutable')
        return
      }
      if (pathname.startsWith('/dsh-geo/fonts/')) {
        const relative = pathname.slice('/dsh-geo/fonts/'.length)
        await serveFile(req, res, safeJoin(path.join(deps.packageRoot, 'public/fonts'), relative), 'immutable')
        return
      }
      if (pathname.startsWith('/dsh-geo/vendor/')) {
        const relative = pathname.slice('/dsh-geo/vendor/'.length)
        // 不要用 immutable：插件升级后 URL 不变，长期缓存会让浏览器继续用旧 SDK。
        await serveFile(req, res, safeJoin(path.join(deps.packageRoot, 'dist'), relative), 'short')
        return
      }

      // Uploaded / converted user files.
      if (pathname.startsWith('/dsh-geo/files/')) {
        const relative = pathname.slice('/dsh-geo/files/'.length)
        await serveFile(req, res, safeJoin(TEMP_ROOT, relative), 'short')
        return
      }

      // Durable uploaded files (fallback when the workspace is read-only).
      if (pathname.startsWith('/dsh-geo/uploads/')) {
        try {
          const relative = decodeURIComponent(pathname.slice('/dsh-geo/uploads/'.length))
          await serveFile(req, res, safeJoin(UPLOAD_ROOT, relative), 'short')
        } catch {
          res.statusCode = 404
          res.end()
        }
        return
      }

      // GeoTIFF XYZ tiles. 路径段顺序 {level}/{col}/{row} 与 host 生成的 tileTemplate 一致，
      // 用命名分组固定含义，避免与高程路由的 {level}/{row}/{col} 顺序混淆。
      const tileMatch = /^\/dsh-geo\/tiles\/(?<jobId>[^/]+)\/(?<level>\d+)\/(?<col>\d+)\/(?<row>\d+)\.png$/.exec(pathname)
      if (tileMatch?.groups) {
        const { jobId, level, col, row } = tileMatch.groups
        const job = deps.jobs.get(jobId!)
        if (!job) {
          // job 不存在（可能被用户移除了或 Host 重启了）——返回透明 PNG，
          // ArcGIS WebTileLayer 收到透明瓦片会静默忽略，而不是显示红色破损图标。
          res.statusCode = 200
          res.setHeader('Content-Type', 'image/png')
          res.end(await transparentPng(256))
          return
        }
        const png = await renderRasterTile(job, Number(level), Number(col), Number(row))
        res.statusCode = 200
        res.setHeader('Content-Type', 'image/png')
        res.setHeader('Cache-Control', 'public, max-age=3600')
        res.end(png)
        return
      }

      // 本地 DEM 数值高程瓦片：路径顺序为 level/row/col，与 BaseElevationLayer.fetchTile 对齐。
      const elevationMatch =
        /^\/dsh-geo\/elevation\/(?<jobId>[^/]+)\/(?<level>\d+)\/(?<row>\d+)\/(?<col>\d+)\.bin$/.exec(pathname)
      if (elevationMatch?.groups) {
        const { jobId, level, row, col } = elevationMatch.groups
        const job = deps.jobs.get(jobId!)
        const data = job
          ? await renderElevationTile(job, Number(level), Number(col), Number(row))
          : emptyElevationTile()
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Cache-Control', 'public, max-age=3600')
        res.end(data)
        return
      }

      // Tianditu proxy: injects the key on the host, never exposes it to the browser.
      const tdMatch = /^\/dsh-geo\/tianditu\/(vec|cva|img|cia|ter|cta)\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(pathname)
      if (tdMatch) {
        const config = await deps.configStore.read()
        const key = config.tianditu.key?.trim()
        if (!key) {
          // 未配置 tk：返回明确错误码，前端据此提示“去填 tk”，而不是误报为断网。
          sendJson(res, 404, {
            ok: false,
            code: 'TIANDITU_NO_KEY',
            error: '未配置天地图 tk，请在「底图配置」中填写自己的天地图密钥',
          })
          return
        }
        const layer = tdMatch[1]!
        const level = tdMatch[2]!
        const col = tdMatch[3]!
        const row = tdMatch[4]!
        const subdomains = config.tianditu.subdomains.length > 0 ? config.tianditu.subdomains : ['t0']
        const subdomain = subdomains[Math.floor(Math.random() * subdomains.length)] ?? 't0'
        const upstreamUrl = new URL(`${config.tianditu.protocol}://${subdomain}.tianditu.gov.cn/${layer}_w/wmts`)
        upstreamUrl.searchParams.set('SERVICE', 'WMTS')
        upstreamUrl.searchParams.set('REQUEST', 'GetTile')
        upstreamUrl.searchParams.set('VERSION', '1.0.0')
        upstreamUrl.searchParams.set('LAYER', layer)
        upstreamUrl.searchParams.set('STYLE', 'default')
        upstreamUrl.searchParams.set('TILEMATRIXSET', 'w')
        upstreamUrl.searchParams.set('FORMAT', 'tiles')
        upstreamUrl.searchParams.set('TILEMATRIX', level)
        upstreamUrl.searchParams.set('TILEROW', row)
        upstreamUrl.searchParams.set('TILECOL', col)
        upstreamUrl.searchParams.set('tk', key)

        // Tianditu rejects requests without a browser-like UA (403).
        const headers: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/png,image/*,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        }
        if (config.tianditu.referer) headers.Referer = config.tianditu.referer

        // cacheKey 带上 tk：用户更换密钥后不会命中旧密钥的失败缓存。
        const cacheKey = `${key}|${layer}/${level}/${row}/${col}`
        const cachedFailure = tdFailureCache.get(cacheKey)
        if (cachedFailure && Date.now() - cachedFailure.at < TD_FAILURE_TTL_MS) {
          sendJson(res, cachedFailure.status, cachedFailure.body)
          return
        }

        let upstream: Response
        try {
          // 上游挂起时必须有超时，否则每个瓦片请求都会在宿主侧一直挂着。
          upstream = await fetch(upstreamUrl, { headers, signal: AbortSignal.timeout(8000) })
        } catch (error) {
          // 宿主自己连不上天地图：这是网络问题，与 tk 是否有效无关。
          const body = {
            ok: false,
            code: 'TIANDITU_UNREACHABLE',
            error: `无法连接天地图服务器（无互联网或网络受限）：${error instanceof Error ? error.message : String(error)}`,
          }
          cacheTdFailure(cacheKey, 502, body)
          sendJson(res, 502, body)
          return
        }
        const contentType = upstream.headers.get('content-type') ?? ''
        const failure = classifyTiandituUpstream(upstream.status, contentType)
        if (failure) {
          const detail = upstream.ok ? (await upstream.text()).slice(0, 200) : ''
          const body = {
            ok: false,
            code: failure,
            error: upstream.ok
              ? `天地图未返回瓦片图片（tk 无效或已过期）：${detail}`
              : `天地图上游返回 HTTP ${upstream.status}`,
          }
          cacheTdFailure(cacheKey, 502, body)
          sendJson(res, 502, body)
          return
        }
        const buffer = Buffer.from(await upstream.arrayBuffer())
        tdFailureCache.delete(cacheKey)
        res.statusCode = 200
        res.setHeader('Content-Type', contentType || 'image/png')
        res.setHeader('Cache-Control', 'public, max-age=86400')
        res.end(buffer)
        return
      }

      if (pathname === '/dsh-geo/api/config' && req.method === 'GET') {
        const config = await deps.configStore.read()
        sendJson(res, 200, {
          ok: true,
          config: deps.configStore.publicConfig(config),
          keyMasked: deps.configStore.mask(config.tianditu.key),
        })
        return
      }

      if (pathname === '/dsh-geo/api/config' && req.method === 'POST') {
        const patch = await readJson<SaveConfigRequest>(req, 1024 * 1024)
        const config = await deps.configStore.save(patch)
        // limits 真正生效：保存后同步到运行中的限额对象（路由与转换共用同一引用）。
        Object.assign(deps.limits, config.limits)
        sendJson(res, 200, {
          ok: true,
          config: deps.configStore.publicConfig(config),
          keyMasked: deps.configStore.mask(config.tianditu.key),
        })
        return
      }

      if (pathname === '/dsh-geo/api/prepare' && req.method === 'POST') {
        const body = await readJson<{ descriptor?: GeoLayerDescriptor }>(req, 4 * 1024 * 1024)
        if (!body.descriptor) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 descriptor') })
          return
        }
        const result = await withConversionTimeout(
          prepareDescriptor(body.descriptor, {
            limits: deps.limits,
            jobs: deps.jobs,
            maxUploadBytes: deps.limits.maxUploadBytes,
          }),
          deps.limits.conversionTimeoutMs,
        )
        sendJson(res, result.ok ? 200 : 400, result)
        return
      }

      if (pathname === '/dsh-geo/api/upload' && req.method === 'POST') {
        // base64 expands the payload by ~4/3; allow that before decoding.
        const maxBody = Math.ceil((deps.limits.maxUploadBytes * 4) / 3) + 1024 * 1024
        const body = await readJson<{ name?: string; base64?: string; session?: string }>(req, maxBody)
        if (!body.base64) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 base64 内容') })
          return
        }
        const payload = body.base64.includes(',') ? body.base64.split(',').pop()! : body.base64
        const buffer = Buffer.from(payload, 'base64')
        if (buffer.byteLength > deps.limits.maxUploadBytes) {
          sendJson(res, 413, { ok: false, error: geoError('LIMIT_EXCEEDED', '上传文件超过限制') })
          return
        }
        const fileName = sanitizeFileName(body.name ?? 'upload.bin')

        // Prefer the session workspace so the layer survives temp cleanup.
        try {
          const workspace = await deps.resolveWorkspaceRoot(body.session)
          const uploadDir = path.join(workspace, '.dsh-geo', 'uploads')
          await fs.mkdir(uploadDir, { recursive: true })
          const digest = createHash('sha256').update(buffer).digest('hex').slice(0, 10)
          const ext = path.extname(fileName)
          const base = path.basename(fileName, ext) || 'upload'
          const target = path.join(uploadDir, `${base}-${digest}${ext}`)
          const exists = await fs.access(target).then(() => true).catch(() => false)
          if (!exists) await fs.writeFile(target, buffer)
          sendJson(res, 200, { ok: true, ref: { kind: 'workspacePath', path: target } })
          return
        } catch (error) {
          // 工作区不可写时，回退到插件配置旁的持久化上传目录。
          console.warn('[dsh-geo-map] 上传写入会话工作区失败，回退插件持久化目录', error)
        }

        const sessionKey = (body.session ?? '_shared').replace(/[^\w-]/g, '_')
        const dir = path.join(UPLOAD_ROOT, sessionKey)
        await fs.mkdir(dir, { recursive: true })
        const digest = createHash('sha256').update(buffer).digest('hex').slice(0, 10)
        const ext = path.extname(fileName)
        const base = path.basename(fileName, ext) || 'upload'
        const storedName = `${base}-${digest}${ext}`
        const target = path.join(dir, storedName)
        const exists = await fs.access(target).then(() => true).catch(() => false)
        if (!exists) await fs.writeFile(target, buffer)
        sendJson(res, 200, {
          ok: true,
          ref: {
            kind: 'hostAsset',
            url: `/dsh-geo/uploads/${encodeURIComponent(sessionKey)}/${encodeURIComponent(storedName)}`,
            name: fileName,
          },
        })
        return
      }

      if (pathname === '/dsh-geo/api/probe' && req.method === 'POST') {
        const body = await readJson<{ path?: string; session?: string }>(req, 1024 * 1024)
        if (!body.path) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 path') })
          return
        }
        // 与 geo_probe 工具同一套工作区包含校验：面板不能借此读取工作区外的任意本地文件。
        const resolved = await deps.resolveProbeTarget(body.path, body.session)
        if (resolved.error || !resolved.path) {
          sendJson(res, 400, {
            ok: false,
            confidence: 0,
            warnings: [],
            error: resolved.error ?? geoError('INVALID_REF', '路径无效'),
          })
          return
        }
        const stat = await fs.stat(resolved.path)
        const bytes =
          stat.isFile() && stat.size <= 64 * 1024 * 1024
            ? new Uint8Array(await fs.readFile(resolved.path))
            : undefined
        const result = await geoProbe({
          ref: { kind: 'workspacePath', path: resolved.path },
          fileName: path.basename(resolved.path),
          bytes,
        })
        sendJson(res, result.ok ? 200 : 400, result)
        return
      }

      if (pathname === '/dsh-geo/api/gdb-layers' && req.method === 'POST') {
        const body = await readJson<{ descriptor?: GeoLayerDescriptor }>(req, 4 * 1024 * 1024)
        if (!body.descriptor) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 descriptor') })
          return
        }
        try {
          const layers = await listGdbLayers(body.descriptor, deps.limits.maxUploadBytes)
          sendJson(res, 200, { ok: true, layers })
        } catch (error) {
          sendJson(res, 400, { ok: false, error: toGeoError(error) })
        }
        return
      }

      if (pathname === '/dsh-geo/api/workspace' && req.method === 'GET') {
        const relative = url.searchParams.get('path') ?? ''
        const root = await deps.resolveWorkspaceRoot(url.searchParams.get('session') ?? undefined)
        sendJson(res, 200, await listWorkspace(root, relative))
        return
      }

      if (pathname === '/dsh-geo/api/layers' && req.method === 'GET') {
        const scope = url.searchParams.get('session') ?? undefined
        sendJson(res, 200, {
          ok: true,
          layers: await deps.layerStore.read(scope),
          groups: await deps.layerStore.readGroups(scope),
        })
        return
      }

      if (pathname === '/dsh-geo/api/layers' && req.method === 'POST') {
        const body = await readJson<SaveLayersRequest>(req, 8 * 1024 * 1024)
        if (!Array.isArray(body.layers)) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', 'layers 必须是数组') })
          return
        }
        if (body.groups !== undefined && !Array.isArray(body.groups)) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', 'groups 必须是数组') })
          return
        }
        const layers = await deps.layerStore.save(body.layers, body.session, body.groups)
        sendJson(res, 200, {
          ok: true,
          layers,
          ...(body.groups !== undefined ? { groups: await deps.layerStore.readGroups(body.session) } : {}),
        })
        return
      }

      if (pathname === '/dsh-geo/api/export' && req.method === 'POST') {
        const body = await readJson<{ descriptor?: GeoLayerDescriptor; format?: string }>(req, 4 * 1024 * 1024)
        if (!body.descriptor) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 descriptor') })
          return
        }
        const format = body.format === 'shapefile' ? 'shapefile' : 'geojson'
        const result = await exportDescriptor(
          body.descriptor,
          {
            limits: deps.limits,
            maxUploadBytes: deps.limits.maxUploadBytes,
          },
          format,
        )
        sendJson(res, result.ok ? 200 : 400, result)
        return
      }

      if (pathname === '/dsh-geo/api/attributes' && req.method === 'POST') {
        const body = await readJson<{ descriptor?: GeoLayerDescriptor; limit?: number; keyword?: string }>(req, 4 * 1024 * 1024)
        if (!body.descriptor) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 descriptor') })
          return
        }
        // limit 省略或非正数表示全量加载（由 readDescriptorAttributes 处理）。
        const limit =
          typeof body.limit === 'number' && Number.isFinite(body.limit) && body.limit > 0
            ? Math.floor(body.limit)
            : 0
        const result = await readDescriptorAttributes(
          body.descriptor,
          {
            limits: deps.limits,
            maxUploadBytes: deps.limits.maxUploadBytes,
          },
          limit,
          typeof body.keyword === 'string' ? body.keyword : undefined,
        )
        sendJson(res, result.ok ? 200 : 400, result)
        return
      }

      if (pathname === '/dsh-geo/api/render-status' && req.method === 'POST') {
        const body = await readJson<RenderStatusRequest>(req, 1024 * 1024)
        if (!body.id || !body.state) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 id 或 state') })
          return
        }
        deps.pending.setStatus(body.id, body)
        sendJson(res, 200, { ok: true })
        return
      }

      // 命令回执：面板执行完 geo_smart_style / geo_attribute_table 下发的命令后回传结果。
      if (pathname === '/dsh-geo/api/command-result' && req.method === 'POST') {
        const body = await readJson<CommandResultRequest>(req, 1024 * 1024)
        if (!Number.isFinite(body.seq) || typeof body.ok !== 'boolean') {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 seq 或 ok') })
          return
        }
        deps.pending.setCommandResult(body)
        sendJson(res, 200, { ok: true })
        return
      }

      if (pathname === '/dsh-geo/api/jobs/clean' && req.method === 'POST') {
        // 移除图层时，前端告知 Host 释放对应的 GeoTIFF 渲染任务。
        // jobId 来自 prepare 后 descriptor.ref.url 中的路径段（如 /dsh-geo/tiles/{jobId}/...）。
        const body = await readJson<{ jobIds?: string[] }>(req, 1024 * 1024)
        const ids = Array.isArray(body.jobIds) ? body.jobIds : []
        let cleaned = 0
        for (const id of ids) {
          const job = deps.jobs.get(id)
          if (!job) continue
          try {
            await job.tiff?.close?.()
          } catch (error) {
            console.warn(`[dsh-geo-map] GeoTIFF 关闭失败 ${id}:`, error)
          }
          deps.jobs.delete(id)
          cleaned++
        }
        sendJson(res, 200, { ok: true, cleaned })
        return
      }

      if (pathname === '/dsh-geo/api/pending' && req.method === 'GET') {
        const since = Number(url.searchParams.get('since') ?? '0')
        const session = url.searchParams.get('session') ?? undefined
        sendJson(res, 200, { ok: true, items: deps.pending.since(Number.isFinite(since) ? since : 0, session) })
        return
      }

      // 轻量探测：自动开页签的 watcher 只关心“当前会话有没有新任务”，不消费内容。
      if (pathname === '/dsh-geo/api/pending/head' && req.method === 'GET') {
        const session = url.searchParams.get('session') ?? undefined
        sendJson(res, 200, { ok: true, ...deps.pending.head(session) })
        return
      }

      // 面板处理完 pending 后回执，避免刷新页面时重放历史任务。
      if (pathname === '/dsh-geo/api/pending/ack' && req.method === 'POST') {
        const body = await readJson<{ session?: string; upTo?: number }>(req, 1024 * 1024)
        const upTo = Number(body.upTo)
        if (!Number.isFinite(upTo)) {
          sendJson(res, 400, { ok: false, error: geoError('INVALID_REF', '缺少 upTo') })
          return
        }
        const removed = deps.pending.ack(upTo, body.session)
        sendJson(res, 200, { ok: true, removed })
        return
      }

      res.statusCode = 404
      res.end('Not Found')
    } catch (error) {
      const geo = toGeoError(error)
      // 超限 / 参数错误不应一律报 500，否则前端只看到“Host 500”，看不出真实原因。
      const status = geo.code === 'LIMIT_EXCEEDED' ? 413 : geo.code === 'INVALID_REF' ? 400 : 500
      sendJson(res, status, { ok: false, error: geo })
    }
  }
}
