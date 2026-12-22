import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { GeoError, GeoLayerDescriptor } from '@shared/types'
import { geoError, toGeoError } from '@shared/errors'
import { ConfigStore, defaultConfig } from './config'
import { LayerStore } from './layers'
import { PendingQueue } from './pending'
import { createGeoHandler } from './routes'
// 纯函数导出，供宿主冒烟测试直接断言“网络问题 / tk 问题”的分类逻辑。
export { classifyTiandituUpstream } from './routes'
import type { RasterJobInternal } from './tiles/geotiff-tiles'
import { cleanupOldJobs, ensureTemp, TEMP_ROOT } from './temp'
import { listGdbLayers } from './convert'
import { assertSafeHttpUrl, allowedHosts } from './security/url-guard'
import { geoProbe } from '../client/probe/geoProbe'

/* eslint-disable @typescript-eslint/no-explicit-any */

export const inject = ['webServer', 'connection', 'tools']

function packageRoot(): string {
  return fileURLToPath(new URL('../..', import.meta.url))
}

/**
 * Workspace picker root. The session header `cwd` is authoritative (same rule
 * dsh workspaceFiles uses); sandbox policy and launch cwd are only fallbacks.
 */
async function resolveWorkspaceRoot(ctx: any, sessionId?: string): Promise<string> {
  const candidates: string[] = []
  if (sessionId) {
    try {
      const header = ctx.get?.('sessions')?.get?.(sessionId)?.header
      const cwd = header?.cwd
      if (typeof cwd === 'string' && cwd.trim()) candidates.push(path.resolve(cwd))
    } catch {
      // 会话服务不可用或会话已关闭，继续使用回退路径。
    }
  }
  const fromEnv = process.env.DSH_GEO_WORKSPACE?.trim()
  if (fromEnv) candidates.push(path.resolve(fromEnv))
  try {
    const root = ctx.get?.('sandboxPolicy')?.workspaceRoot
    if (typeof root === 'string' && root.trim()) candidates.push(path.resolve(root))
  } catch {
    // sandboxPolicy 可能尚未注册，忽略即可。
  }
  candidates.push(process.cwd())
  for (const candidate of candidates) {
    try {
      if ((await fs.stat(candidate)).isDirectory()) return candidate
    } catch {
      // 尝试下一个候选路径。
    }
  }
  return process.cwd()
}

function isInsidePath(child: string, parent: string): boolean {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/**
 * Resolve symlinks before containment checks. Missing targets fall back to the
 * real parent directory + basename so `..` still works for not-yet-created paths.
 */
async function canonicalPath(input: string): Promise<string> {
  const resolved = path.resolve(input)
  try {
    return await fs.realpath(resolved)
  } catch {
    const parent = await fs.realpath(path.dirname(resolved)).catch(() => path.dirname(resolved))
    return path.join(parent, path.basename(resolved))
  }
}

/**
 * Resolve a tool-provided path against the calling session workspace and keep
 * it inside that workspace (host conversions in TEMP_ROOT are also allowed).
 */
async function resolveSessionTarget(
  ctx: any,
  sessionId: string | undefined,
  input: string,
): Promise<{ path?: string; error?: GeoError }> {
  const cwd = await resolveWorkspaceRoot(ctx, sessionId)
  const target = path.isAbsolute(input) ? path.resolve(input) : path.resolve(cwd, input)
  // 符号链接可能指向工作区之外：先用 realpath 归一化再判断包含关系。
  const [realTarget, realCwd, realTemp] = await Promise.all([
    canonicalPath(target),
    canonicalPath(cwd),
    canonicalPath(TEMP_ROOT),
  ])
  if (!isInsidePath(realTarget, realCwd) && !isInsidePath(realTarget, realTemp)) {
    return {
      error: geoError('INVALID_REF', '路径超出当前会话工作区', '请使用会话工作区内的相对路径或绝对路径'),
    }
  }
  return { path: target }
}

/** Resolve a dsh attachment id to its host file, when a provider supports it. */
async function resolveAttachmentTarget(
  ctx: any,
  attachmentId: string,
): Promise<{ path?: string; error?: GeoError }> {
  if (path.isAbsolute(attachmentId)) return { path: attachmentId }
  try {
    const store = ctx.get?.('attachments')
    const hostPath = await store?.fileHostPath?.({ attachmentId, name: 'attachment', bytes: 0 })
    if (typeof hostPath === 'string' && hostPath) return { path: hostPath }
  } catch {
    // Provider rejected the reference; report a clear error below.
  }
  return {
    error: geoError(
      'INVALID_REF',
      `无法解析对话附件 ${attachmentId}`,
      '可以先把附件保存到会话工作区（或拖入地图面板），再使用 workspacePath',
    ),
  }
}

const WGS84_CRS = /(^|[^0-9])(4326|4490|4214)([^0-9]|$)|crs:?84/i
const WEB_MERCATOR_CRS = /(^|[^0-9])(3857|102100|102113|900913)([^0-9]|$)|mercator/i

/**
 * Lightweight contract check before queueing. Catches descriptor mistakes the
 * panel cannot repair, so the tool reports a clear error instead of a timeout.
 */
function validateDescriptor(descriptor: GeoLayerDescriptor): GeoError | undefined {
  const ref = descriptor.ref
  if (ref.kind === 'url' && !/^https?:\/\//i.test(ref.url)) {
    return geoError('INVALID_REF', 'url 引用必须是完整的 http(s) 地址')
  }
  if (ref.kind === 'hostAsset' && !/^https?:\/\//i.test(ref.url) && !/^\/dsh-geo\//.test(ref.url)) {
    return geoError('INVALID_REF', 'hostAsset 必须是 http(s) 地址或 /dsh-geo/ 内部路径')
  }
  if ((ref.kind === 'url' || ref.kind === 'hostAsset') && /^https?:\/\//i.test(ref.url)) {
    try {
      assertSafeHttpUrl(ref.url, allowedHosts)
    } catch (error) {
      return toGeoError(error)
    }
  }

  if (descriptor.sourceType === 'wms') {
    const wms = descriptor.wms
    if (!wms || !Array.isArray(wms.layers) || wms.layers.length === 0 || wms.layers.some(name => typeof name !== 'string' || !name.trim())) {
      return geoError('INVALID_REF', 'WMS 需要至少一个有效图层名称', '请先调用 geo_probe 选择服务中的图层')
    }
    if (wms.styles && (!Array.isArray(wms.styles) || wms.styles.length !== wms.layers.length)) {
      return geoError('INVALID_REF', 'WMS styles 数量必须与 layers 一致，默认样式可用空字符串占位')
    }
  }
  if (descriptor.sourceType === 'wmts' && !descriptor.wmts?.layer?.trim()) {
    return geoError('INVALID_REF', 'WMTS 缺少 layer', '请先调用 geo_probe 选择 TileMatrixSet 与图层')
  }
  if (descriptor.sourceType === 'xyz' && descriptor.crs && WGS84_CRS.test(descriptor.crs) && !WEB_MERCATOR_CRS.test(descriptor.crs)) {
    return geoError(
      'UNSUPPORTED_FORMAT',
      `XYZ / TMS 只支持 Web Mercator（EPSG:3857），不支持 ${descriptor.crs}`,
      '请改用 EPSG:3857 的瓦片服务，或通过 WMS / WMTS 加载该数据',
    )
  }
  if (descriptor.xyz) {
    const { minZoom, maxZoom, tileSize } = descriptor.xyz
    for (const [label, value] of [['minZoom', minZoom], ['maxZoom', maxZoom]] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 30)) {
        return geoError('INVALID_REF', `XYZ 的 ${label} 必须是 0..30 的整数`)
      }
    }
    if (minZoom !== undefined && maxZoom !== undefined && minZoom > maxZoom) {
      return geoError('INVALID_REF', 'XYZ 的 minZoom 不能大于 maxZoom')
    }
    if (tileSize !== undefined && (!Number.isInteger(tileSize) || tileSize <= 0 || tileSize > 4096)) {
      return geoError('INVALID_REF', 'XYZ 的 tileSize 必须是 1..4096 的整数')
    }
  }
  if (descriptor.csv) {
    if (!['coordinates', 'wkt'].includes(descriptor.csv.geometryKind)) {
      return geoError('INVALID_REF', 'csv.geometryKind 必须是 coordinates 或 wkt')
    }
    if (descriptor.csv.delimiter !== undefined && descriptor.csv.delimiter.length !== 1) {
      return geoError('INVALID_REF', 'csv.delimiter 必须是单个字符')
    }
  }
  if (descriptor.arcgis?.layerId !== undefined && (!Number.isInteger(descriptor.arcgis.layerId) || descriptor.arcgis.layerId < 0)) {
    return geoError('INVALID_REF', 'arcgis.layerId 必须是非负整数')
  }
  if (descriptor.arcgis?.sublayers?.some(id => !Number.isInteger(id) || id < 0)) {
    return geoError('INVALID_REF', 'arcgis.sublayers 必须是非负整数数组')
  }
  if (descriptor.geotiff?.bands?.some(band => !Number.isInteger(band) || band < 1)) {
    return geoError('INVALID_REF', 'geotiff.bands 必须是正整数数组')
  }
  if (descriptor.terrainEnabled) {
    const supported = descriptor.sourceType === 'geotiff' || descriptor.sourceType === 'imageserver'
    const roleOk = descriptor.rasterRole === undefined || descriptor.rasterRole === 'elevation'
    if (!supported || !roleOk) {
      return geoError(
        'INVALID_REF',
        'terrainEnabled 只适用于 rasterRole=elevation 的 geotiff / imageserver 图层',
        '请先把数据用途设为高程数据，或移除 terrainEnabled',
      )
    }
  }
  return undefined
}

/** Compact layer view for geo_layers, enough for the model to see UI-side edits. */
function summarizeLayer(descriptor: GeoLayerDescriptor) {
  const renderer = descriptor.renderer
  const labeling = descriptor.labeling
  return {
    id: descriptor.id,
    title: descriptor.title ?? descriptor.id,
    sourceType: descriptor.sourceType,
    visible: descriptor.visible !== false,
    opacity: descriptor.opacity ?? 1,
    ...(renderer
      ? {
          renderer: {
            type: renderer.type,
            ...('field' in renderer && renderer.field ? { field: renderer.field } : {}),
            ...(renderer.type === 'class-breaks'
              ? { classes: renderer.classBreakInfos?.length ?? renderer.colors?.length ?? 0 }
              : {}),
            ...(renderer.type === 'unique-value' ? { values: renderer.values?.length ?? 0 } : {}),
          },
        }
      : {}),
    ...(labeling
      ? {
          labeling: {
            enabled: labeling.enabled === true,
            ...(Array.isArray(labeling.classes) ? { classes: labeling.classes.length } : {}),
          },
        }
      : {}),
    ...(descriptor.popup || descriptor.popupEnabled !== undefined
      ? { popup: descriptor.popup ?? null, popupEnabled: descriptor.popupEnabled !== false }
      : {}),
  }
}

export function apply(ctx: any): void {
  const configStore = new ConfigStore()
  const layerStore = new LayerStore()
  const pending = new PendingQueue()
  const jobs = new Map<string, RasterJobInternal>()
  // limits 从配置文件读取；保存配置后 routes 会 Object.assign 同一对象实现热更新。
  const limits = { ...defaultConfig().limits }
  void configStore
    .read()
    .then(cfg => Object.assign(limits, cfg.limits ?? {}))
    .catch(() => undefined)

  void ensureTemp().then(() => cleanupOldJobs()).catch(() => undefined)

  const handler = createGeoHandler({
    packageRoot: packageRoot(),
    configStore,
    layerStore,
    pending,
    jobs,
    limits,
    resolveWorkspaceRoot: (sessionId?: string) => resolveWorkspaceRoot(ctx, sessionId),
    resolveProbeTarget: (input: string, sessionId?: string) => resolveSessionTarget(ctx, sessionId, input),
    reject: (req: IncomingMessage) => ctx.connection?.requestRejection?.(req),
  })

  if (ctx.webServer?.register) {
    ctx.effect(() => {
      const result = ctx.webServer.register({
        kind: 'prefix',
        path: '/dsh-geo',
        handler,
      })
      return typeof result === 'function' ? result : () => {}
    }, 'dsh-geo-map-routes')
  } else {
    console.warn('[dsh-geo-map] webServer 不可用，地图静态资源与 API 无法提供服务')
  }

  // Model-facing tools. The UI is optional; the tools make the map reachable
  // from a chat turn without hand-writing a descriptor.
  if (ctx.tools?.register) {
    try {
      ctx.tools.register({
        name: 'geo_probe',
        timeoutMs: 120000,
        description: [
          '探测一个空间数据文件或服务 URL，返回标准 GeoLayerDescriptor，供 geo_render 使用。',
          '适用：GeoJSON、Shapefile(.zip)、FileGDB(.zip)、CSV(经纬度或 WKT)、GeoTIFF/COG、XYZ/TMS、WMS、WMTS、3D Tiles、ArcGIS MapServer/FeatureServer/ImageServer/SceneServer。',
          'path、url 或 attachmentId 至少提供一个。path 可用会话工作区内的相对路径（如 data/a.geojson）或绝对路径，越界会被拒绝；attachmentId 用于对话中上传的附件。',
          '失败时返回 ok:false 与 error.code/error.message。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '会话工作区内文件的相对路径或绝对路径' },
            url: { type: 'string', description: '空间数据或服务 URL' },
            attachmentId: { type: 'string', description: '对话附件的 id（文件已在会话中上传时使用）' },
            name: { type: 'string', description: '附件显示名，用于扩展名判断' },
            fileName: { type: 'string', description: '可选文件名，用于扩展名判断' },
            crs: { type: 'string', description: '可选源坐标系，如 EPSG:4490' },
            sourceType: {
              type: 'string',
              description: '可选格式提示，用于无法自动识别的 URL/zip，如 filegdb、shapefile、geojson',
            },
          },
        },
        output: {
          schema: { type: 'string' },
          render: (_args: unknown, value: string) => [{ type: 'text', text: value }],
        },
        execute: async (
          args: {
            path?: string
            url?: string
            attachmentId?: string
            name?: string
            fileName?: string
            crs?: string
            sourceType?: string
          },
          exec: any,
        ) => {
          if (exec?.signal?.aborted) throw new Error('aborted')
          const hint =
            args.crs || args.sourceType
              ? { ...(args.crs ? { crs: args.crs } : {}), ...(args.sourceType ? { sourceType: args.sourceType as any } : {}) }
              : undefined
          if (args.path) {
            const resolved = await resolveSessionTarget(ctx, exec?.agent?.session?.id, args.path)
            if (resolved.error) {
              return JSON.stringify({ ok: false, confidence: 0, warnings: [], error: resolved.error })
            }
            const target = resolved.path!
            const stat = await fs.stat(target).catch(() => null)
            if (!stat) {
              return JSON.stringify({
                ok: false,
                confidence: 0,
                warnings: [],
                error: { code: 'INVALID_REF', message: `文件不存在: ${args.path}` },
              })
            }
            const bytes =
              stat.isFile() && stat.size <= 64 * 1024 * 1024
                ? new Uint8Array(await fs.readFile(target))
                : undefined
            const result = await geoProbe({
              ref: { kind: 'workspacePath', path: target },
              fileName: args.fileName ?? path.basename(target),
              bytes,
              hint,
            })
            return JSON.stringify(result)
          }
          if (args.attachmentId) {
            const resolved = await resolveAttachmentTarget(ctx, args.attachmentId)
            if (resolved.error) {
              return JSON.stringify({ ok: false, confidence: 0, warnings: [], error: resolved.error })
            }
            const target = resolved.path!
            const stat = await fs.stat(target).catch(() => null)
            if (!stat?.isFile()) {
              return JSON.stringify({
                ok: false,
                confidence: 0,
                warnings: [],
                error: { code: 'INVALID_REF', message: '附件文件不可读' },
              })
            }
            const bytes = stat.size <= 64 * 1024 * 1024 ? new Uint8Array(await fs.readFile(target)) : undefined
            const name = args.name ?? args.fileName ?? path.basename(target)
            const result = await geoProbe({
              ref: { kind: 'attachment', attachmentId: target, name },
              fileName: name,
              bytes,
              hint,
            })
            return JSON.stringify(result)
          }
          if (args.url) {
            try {
              // 模型可构造任意 URL：先过协议 + 可选域名白名单，再做联网探测。
              assertSafeHttpUrl(args.url, allowedHosts)
            } catch (error) {
              return JSON.stringify({ ok: false, confidence: 0, warnings: [], error: toGeoError(error) })
            }
            const result = await geoProbe({
              ref: { kind: 'url', url: args.url },
              fileName: args.fileName,
              fetchUrl: true,
              hint,
            })
            return JSON.stringify(result)
          }
          return JSON.stringify({
            ok: false,
            confidence: 0,
            warnings: [],
            error: { code: 'INVALID_REF', message: 'path、url 或 attachmentId 至少提供一个' },
          })
        },
      })

      ctx.tools.register({
        name: 'geo_render',
        timeoutMs: 30000,
        description: [
          '把 GeoLayerDescriptor 渲染到右侧“空间数据可视化”地图面板，并返回渲染结果。',
          '通常先用 geo_probe 得到 descriptor，再调用本工具；也可以直接构造 descriptor。',
          '工具会入队并等待浏览器回执：返回 ok、state(loaded/failed/skipped/pending)、featureCount、extent/wkid、error。',
          '失败时读取 error.code/error.message，修正 descriptor 后可以重试。',
          'Shapefile / FileGDB / GeoTIFF / WKT CSV 由 Host 在打开面板时转换。',
          'GeoTIFF 可在 descriptor 设置 rasterRole=elevation；terrainEnabled=true 时在三维中作为真实地形，verticalUnit 支持 meter/foot。高程 ImageServer 同样支持这两个字段。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            descriptor: {
              type: 'object',
              description: 'GeoLayerDescriptor，至少包含 sourceType 与 ref',
            },
          },
          required: ['descriptor'],
        },
        output: {
          schema: { type: 'string' },
          render: (_args: unknown, value: string) => [{ type: 'text', text: value }],
        },
        execute: async (args: { descriptor?: GeoLayerDescriptor | string }, exec: any) => {
          let parsed: GeoLayerDescriptor | undefined
          try {
            const raw = args.descriptor
            parsed = typeof raw === 'string' ? (JSON.parse(raw) as GeoLayerDescriptor) : raw
          } catch (cause) {
            return JSON.stringify({
              ok: false,
              error: {
                code: 'INVALID_REF',
                message: `descriptor JSON 解析失败: ${cause instanceof Error ? cause.message : String(cause)}`,
              },
            })
          }
          if (!parsed || !parsed.sourceType || !parsed.ref) {
            return JSON.stringify({
              ok: false,
              error: { code: 'INVALID_REF', message: 'descriptor 需要 sourceType 与 ref' },
            })
          }
          const descriptor: GeoLayerDescriptor = {
            ...parsed,
            version: 1,
            id: parsed.id || randomUUID(),
          }
          if (descriptor.ref.kind === 'workspacePath') {
            const resolved = await resolveSessionTarget(ctx, exec?.agent?.session?.id, descriptor.ref.path)
            if (resolved.error) return JSON.stringify({ ok: false, error: resolved.error })
            const target = resolved.path!
            if (!(await fs.stat(target).catch(() => null))) {
              return JSON.stringify({
                ok: false,
                error: { code: 'INVALID_REF', message: `文件或目录不存在: ${descriptor.ref.path}` },
              })
            }
            descriptor.ref = { ...descriptor.ref, path: target }
          } else if (descriptor.ref.kind === 'attachment') {
            const resolved = await resolveAttachmentTarget(ctx, descriptor.ref.attachmentId)
            if (resolved.error) return JSON.stringify({ ok: false, error: resolved.error })
            descriptor.ref = { ...descriptor.ref, attachmentId: resolved.path! }
          }
          const invalid = validateDescriptor(descriptor)
          if (invalid) return JSON.stringify({ ok: false, error: invalid })
          const sessionId: string | undefined = exec?.agent?.session?.id
          const { ts, attempt } = pending.push(descriptor, sessionId)
          const wantsTerrain =
            descriptor.terrainEnabled === true &&
            (descriptor.sourceType === 'geotiff' || descriptor.sourceType === 'imageserver') &&
            (descriptor.rasterRole === undefined || descriptor.rasterRole === 'elevation')
          const warnings: string[] = []
          // 图层与地形共用同一个 id，但回执互相独立：必须分别等待，否则第一条回执
          // 就会唤醒工具，地形失败可能被忽略。attempt 确保只接受本次入队的回执。
          const [receipt, terrainReceipt] = await Promise.all([
            pending.waitForStatus(descriptor.id, 12000, 'layer', attempt),
            wantsTerrain
              ? pending.waitForStatus(descriptor.id, 12000, 'terrain', attempt)
              : Promise.resolve(null),
          ])
          const terrainInfo = wantsTerrain
            ? {
                state: terrainReceipt?.state ?? ('pending' as const),
                ...(terrainReceipt?.note ? { note: terrainReceipt.note } : {}),
                ...(terrainReceipt?.error ? { error: terrainReceipt.error } : {}),
              }
            : undefined
          const terrainFailed = terrainReceipt?.state === 'failed'
          if (wantsTerrain) {
            if (terrainFailed) {
              warnings.push(`地形加载失败：${terrainReceipt?.error?.message ?? '未知错误'}`)
            } else if (!terrainReceipt) {
              warnings.push('地形回执超时：地图面板未在 12 秒内确认地形加载结果。')
            } else if (terrainReceipt.state === 'skipped') {
              warnings.push(`地形未加载：${terrainReceipt.note ?? '地图面板跳过了该地形'}`)
            }
          }
          // 图层回执缺失但地形已明确失败时，不能报 ok:true 掩盖地形错误。
          if (!receipt) {
            return JSON.stringify({
              // queued 不是成功：只有真正收到 loaded 回执才返回 ok:true。
              ok: false,
              queued: true,
              ts,
              attempt,
              id: descriptor.id,
              state: 'pending',
              error: terrainFailed ? terrainReceipt?.error : undefined,
              ...(terrainInfo ? { terrain: terrainInfo } : {}),
              ...(warnings.length > 0 ? { warnings } : {}),
              note: '已加入渲染队列，但 12 秒内未收到地图面板回执（面板可能尚未打开或数据仍在加载）。可打开“空间数据可视化”面板查看。',
            })
          }
          // ok 只表示“已加载”；skipped 用 state/note 区分，避免调用方把跳过当成成功。
          const ok = receipt.state === 'loaded' && !terrainFailed
          return JSON.stringify({
            ok,
            id: descriptor.id,
            ts,
            attempt,
            state: receipt.state,
            featureCount: receipt.featureCount,
            extent: receipt.extent,
            wkid: receipt.wkid,
            error: receipt.error ?? (terrainFailed ? terrainReceipt?.error : undefined),
            note: receipt.note,
            ...(terrainInfo ? { terrain: terrainInfo } : {}),
            ...(warnings.length > 0 ? { warnings } : {}),
          })
        },
      })

      ctx.tools.register({
        name: 'geo_status',
        timeoutMs: 10000,
        description: [
          '查询地图面板的渲染状态，不会修改图层。',
          '传入 id 可查看该图层最近的图层/地形回执；不传 id 时返回最近的回执与当前会话尚未消费的任务。',
          '用于 geo_render 返回 pending 后确认最终结果，避免重复渲染。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '可选，图层 descriptor id' },
            attempt: { type: 'number', description: '可选，geo_render 返回的 attempt（队列序号）' },
          },
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, value: string) => [{ type: 'text', text: value }] },
        execute: async (args: { id?: string; attempt?: number }, exec: any) => {
          const sessionId: string | undefined = exec?.agent?.session?.id
          const statuses = pending.statusSnapshot(args.id)
          const filtered = args.attempt !== undefined
            ? statuses.filter(item => item.attempt === args.attempt || item.attempt === undefined)
            : statuses
          const queued = pending
            .since(0, sessionId)
            .map(item => ({
              seq: item.seq,
              ts: item.ts,
              action: item.action,
              id: item.descriptor?.id ?? item.id,
              title: item.descriptor?.title,
            }))
          return JSON.stringify({ ok: true, statuses: filtered, queued })
        },
      })

      ctx.tools.register({
        name: 'geo_update',
        timeoutMs: 20000,
        description: [
          '修改地图面板中已存在图层的属性（title、opacity、visible、renderer、viewType 等），不需要重新探测数据。',
          'patch 会浅合并到原 descriptor；返回 ok、state 与回执。图层不存在时 state=skipped。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '要修改的图层 id' },
            patch: { type: 'object', description: '要覆盖的 GeoLayerDescriptor 字段' },
          },
          required: ['id', 'patch'],
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, value: string) => [{ type: 'text', text: value }] },
        execute: async (args: { id?: string; patch?: Partial<GeoLayerDescriptor> }, exec: any) => {
          if (!args.id || !args.patch) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'geo_update 需要 id 与 patch') })
          }
          const sessionId: string | undefined = exec?.agent?.session?.id
          const { ts, attempt } = pending.pushAction('update', args.id, sessionId, args.patch)
          const receipt = await pending.waitForStatus(args.id, 12000, 'layer', attempt)
          return JSON.stringify({
            ok: receipt?.state === 'loaded',
            id: args.id,
            ts,
            attempt,
            state: receipt?.state ?? 'pending',
            ...(receipt?.note ? { note: receipt.note } : {}),
            ...(receipt?.error ? { error: receipt.error } : {}),
          })
        },
      })

      ctx.tools.register({
        name: 'geo_remove',
        timeoutMs: 20000,
        description: [
          '从地图面板与图层列表中移除一个图层。',
          '返回 ok、state；图层不存在时面板回执 skipped，不会报错。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: { id: { type: 'string', description: '要移除的图层 id' } },
          required: ['id'],
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, value: string) => [{ type: 'text', text: value }] },
        execute: async (args: { id?: string }, exec: any) => {
          if (!args.id) return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'geo_remove 需要 id') })
          const sessionId: string | undefined = exec?.agent?.session?.id
          const { ts, attempt } = pending.pushAction('remove', args.id, sessionId)
          const receipt = await pending.waitForStatus(args.id, 12000, 'layer', attempt)
          return JSON.stringify({
            ok: Boolean(receipt),
            id: args.id,
            ts,
            attempt,
            state: receipt?.state ?? 'pending',
            ...(receipt?.note ? { note: receipt.note } : {}),
            ...(receipt?.error ? { error: receipt.error } : {}),
          })
        },
      })

      ctx.tools.register({
        name: 'geo_smart_style',
        timeoutMs: 25000,
        description: [
          '字段驱动智能制图：让地图面板读取指定图层某个字段的取值分布，自动生成样式并原地应用。',
          '与面板「样式 → 智能制图」按钮共用同一套算法：method=auto 时数值字段生成等间距分级（class-breaks，默认 5 级，classes 可调 2..9），类别字段生成唯一值（unique-value，按频次取前 8 类）。',
          '返回 ok、state(applied/failed/pending)、renderer（实际应用的样式）与 stats（抽样数、有效值数、数值极值/均值或不同取值数/高频取值）。',
          '图层 id 来自 geo_render 的返回或 geo_layers；面板未打开或 15 秒内未执行时返回 state=pending。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '目标图层 descriptor id' },
            field: { type: 'string', description: '用于制图的字段名（源字段名，不是别名）' },
            method: {
              type: 'string',
              enum: ['auto', 'unique', 'class-breaks'],
              description: '可选，生成方式；默认 auto（数值分级、类别唯一值）',
            },
            classes: { type: 'number', description: '可选，分级数 2..9；仅 class-breaks 或数值字段 auto 生效，默认 5' },
          },
          required: ['id', 'field'],
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, value: string) => [{ type: 'text', text: value }] },
        execute: async (
          args: { id?: string; field?: string; method?: 'auto' | 'unique' | 'class-breaks'; classes?: number },
          exec: any,
        ) => {
          if (!args.id || !args.field) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'geo_smart_style 需要 id 与 field') })
          }
          if (args.method !== undefined && !['auto', 'unique', 'class-breaks'].includes(args.method)) {
            return JSON.stringify({
              ok: false,
              error: geoError('INVALID_REF', 'method 只能是 auto / unique / class-breaks'),
            })
          }
          if (args.classes !== undefined && (!Number.isFinite(Number(args.classes)) || Number(args.classes) < 2 || Number(args.classes) > 9)) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'classes 必须是 2..9 的数字') })
          }
          const sessionId: string | undefined = exec?.agent?.session?.id
          const { ts, attempt } = pending.pushCommand(
            {
              kind: 'smart-style',
              layerId: args.id,
              field: args.field,
              ...(args.method ? { method: args.method } : {}),
              ...(args.classes !== undefined ? { classes: Math.round(Number(args.classes)) } : {}),
            },
            sessionId,
          )
          const receipt = await pending.waitForCommand(attempt, 15000)
          if (!receipt) {
            return JSON.stringify({
              ok: false,
              id: args.id,
              field: args.field,
              ts,
              attempt,
              state: 'pending',
              note: '已下发制图命令，但 15 秒内未收到地图面板回执（地图面板可能尚未打开）。',
            })
          }
          const data = receipt.data && typeof receipt.data === 'object' ? (receipt.data as Record<string, unknown>) : {}
          return JSON.stringify({
            ...data,
            ok: receipt.ok,
            id: args.id,
            field: args.field,
            ts,
            attempt,
            state: receipt.ok ? 'applied' : 'failed',
            ...(receipt.error ? { error: receipt.error } : {}),
          })
        },
      })

      ctx.tools.register({
        name: 'geo_attribute_table',
        timeoutMs: 15000,
        description: [
          '在地图面板中打开或关闭指定图层的属性表。',
          '打开时可传 keyword 预填搜索过滤词（对所有列做包含匹配），并返回实际打开的 state(opened/closed/failed/pending) 与 title/keyword。',
          '与面板图层菜单「属性表」是同一个视图；已打开时再次调用会切换到指定图层并更新过滤词。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '目标图层 descriptor id' },
            visible: { type: 'boolean', description: '可选，默认 true 打开；false 关闭属性表' },
            keyword: { type: 'string', description: '可选，打开时预填的搜索关键词' },
          },
          required: ['id'],
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, value: string) => [{ type: 'text', text: value }] },
        execute: async (args: { id?: string; visible?: boolean; keyword?: string }, exec: any) => {
          if (!args.id) return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'geo_attribute_table 需要 id') })
          const open = args.visible !== false
          const sessionId: string | undefined = exec?.agent?.session?.id
          const { ts, attempt } = pending.pushCommand(
            {
              kind: 'attribute-table',
              layerId: args.id,
              open,
              ...(open && args.keyword ? { keyword: String(args.keyword) } : {}),
            },
            sessionId,
          )
          const receipt = await pending.waitForCommand(attempt, 10000)
          if (!receipt) {
            return JSON.stringify({
              ok: false,
              id: args.id,
              ts,
              attempt,
              state: 'pending',
              note: '已下发属性表命令，但 10 秒内未收到地图面板回执（地图面板可能尚未打开）。',
            })
          }
          const data = receipt.data && typeof receipt.data === 'object' ? (receipt.data as Record<string, unknown>) : {}
          return JSON.stringify({
            ...data,
            ok: receipt.ok,
            id: args.id,
            ts,
            attempt,
            state: receipt.ok ? (open ? 'opened' : 'closed') : 'failed',
            ...(receipt.error ? { error: receipt.error } : {}),
          })
        },
      })

      ctx.tools.register({
        name: 'geo_layers',
        timeoutMs: 10000,
        description: [
          '读取当前会话已持久化的图层列表（地图面板在每次改动后约 0.6 秒自动保存）。',
          '不传 id 返回摘要数组（id/title/sourceType/visible/opacity/renderer/labeling/popup）；传 id 返回该图层完整 descriptor。',
          '用于在对话中确认地图面板上的实际状态（包括用户在 UI 上改过的名称、样式、标注、弹窗与显隐）。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '可选，图层 descriptor id；传入时返回完整 descriptor' },
          },
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, value: string) => [{ type: 'text', text: value }] },
        execute: async (args: { id?: string }, exec: any) => {
          const sessionId: string | undefined = exec?.agent?.session?.id
          const layers = await layerStore.read(sessionId)
          if (args.id) {
            const found = layers.find(item => item.id === args.id)
            if (!found) {
              return JSON.stringify({
                ok: false,
                error: geoError('INVALID_REF', `当前会话没有图层 ${args.id}`, '可先不传 id 调用 geo_layers 查看全部图层'),
              })
            }
            return JSON.stringify({ ok: true, layer: found })
          }
          return JSON.stringify({ ok: true, layers: layers.map(summarizeLayer) })
        },
      })

      ctx.tools.register({
        name: 'geo_gdb_layers',
        timeoutMs: 120000,
        description: [
          '列出 FileGDB（.gdb 目录或包含 .gdb 的 zip）内部的要素图层名称，供 geo_render 选择 filegdb.layerName。',
          'path、url 或 attachmentId 至少提供一个；返回 layers 数组。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '会话工作区内的 .gdb 路径或 .zip 路径' },
            url: { type: 'string', description: 'FileGDB zip 的下载地址' },
            attachmentId: { type: 'string', description: '对话附件 id（zip）' },
            name: { type: 'string', description: '附件显示名' },
          },
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, value: string) => [{ type: 'text', text: value }] },
        execute: async (args: { path?: string; url?: string; attachmentId?: string; name?: string }, exec: any) => {
          let ref: GeoLayerDescriptor['ref'] | undefined
          if (args.path) {
            const resolved = await resolveSessionTarget(ctx, exec?.agent?.session?.id, args.path)
            if (resolved.error) return JSON.stringify({ ok: false, error: resolved.error })
            ref = { kind: 'workspacePath', path: resolved.path! }
          } else if (args.attachmentId) {
            const resolved = await resolveAttachmentTarget(ctx, args.attachmentId)
            if (resolved.error) return JSON.stringify({ ok: false, error: resolved.error })
            ref = { kind: 'attachment', attachmentId: resolved.path!, name: args.name }
          } else if (args.url) {
            try {
              assertSafeHttpUrl(args.url, allowedHosts)
            } catch (error) {
              return JSON.stringify({ ok: false, error: toGeoError(error) })
            }
            ref = { kind: 'url', url: args.url }
          }
          if (!ref) return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'path、url 或 attachmentId 至少提供一个') })
          try {
            const layers = await listGdbLayers(
              { id: 'gdb-layers', sourceType: 'filegdb', ref },
              limits.maxUploadBytes,
            )
            return JSON.stringify({ ok: true, layers })
          } catch (error) {
            return JSON.stringify({ ok: false, error: toGeoError(error) })
          }
        },
      })
    } catch (error) {
      console.warn('[dsh-geo-map] 工具注册失败（地图页签仍可用）', error)
    }
  }

  ctx.effect(
    () => async () => {
      for (const job of jobs.values()) {
        try {
          await job.tiff?.close?.()
        } catch {
          // 插件卸载时继续释放其余任务。
        }
      }
      jobs.clear()
    },
    'dsh-geo-map-teardown',
  )
}
