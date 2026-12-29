import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { GeoError, GeoLayerDescriptor } from '@shared/types'
import { geoError, toGeoError } from '@shared/errors'
import { MIN_CLASSES, MAX_CLASSES, DEFAULT_CLASSES } from '@shared/smartStyleLimits'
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
            ...('valueExpression' in renderer && renderer.valueExpression ? { valueExpression: renderer.valueExpression } : {}),
            ...(renderer.type === 'class-breaks' && renderer.normalizationField ? { normalizationField: renderer.normalizationField } : {}),
            ...(renderer.type === 'unique-value' || renderer.type === 'class-breaks'
              ? {
                  ...(renderer.secondaryField ? { secondaryField: renderer.secondaryField } : {}),
                }
              : {}),
            ...(renderer.type === 'dot-density'
              ? {
                  dotValue: renderer.dotValue ?? 1,
                  dotSize: renderer.dotSize ?? 2,
                  fields: renderer.fields ? renderer.fields.map(f => f.field) : renderer.field ? [renderer.field] : [],
                }
              : {}),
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
          '样式与常用属性（opacity、visible、title、renderer、labeling、popup 等）原地生效不重建图层。',
          '示例 1（分级+归一化）：{"renderer":{"type":"class-breaks","field":"pop","normalizationField":"area","classBreakInfos":[{"min":0,"max":10,"color":"#dbeafe"},{"min":10,"max":100,"color":"#2563eb"}]},"opacity":0.85}。',
          '示例 2（Arcade 表达式分级）：{"renderer":{"type":"class-breaks","valueExpression":"$feature.pop / $feature.area","classBreakInfos":[{"min":0,"max":1,"color":"#fee2e2"},{"min":1,"max":5,"color":"#dc2626"}]}}（field 与 valueExpression 互斥）。',
          '示例 3（点密度/图片符号）：{"renderer":{"type":"dot-density","field":"pop","color":"#2563eb","dotValue":1000,"dotSize":2}} 或 {"renderer":{"type":"simple","symbol":{"url":"https://example/icon.png","size":24}}}。',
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
        execute: async (
          args: {
            id?: string
            patch?: Partial<GeoLayerDescriptor>
          },
          exec: any,
        ) => {
          if (!args.id || !args.patch) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'geo_update 需要 id 与 patch') })
          }
          const sessionId: string | undefined = exec?.agent?.session?.id
          const { ts, attempt } = pending.pushAction('update', args.id, sessionId, args.patch as Partial<GeoLayerDescriptor>)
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
          '智能制图：让地图面板按指定字段取值分布生成样式并原地应用，与面板「样式 → 智能制图」共用同一算法（自然间断点/等间隔/分位数/标准差/手动 5 种方法、30+ 色带、点线面参数构建器、抽样上限 10000）。',
          '兼容旧参数：method=auto 按字段类型选模板（数值→颜色分级 color，类别→唯一值 unique），method=unique 对应唯一值，method=class-breaks 对应颜色分级；也可直接传 template=location/color/size/unique/heatmap（点图层 template=heatmap 时 field 可省略，field 不传且无字段模板默认单色）。',
          '分级默认方法为自然间断点（natural-breaks），也可用 method=natural-breaks/equal-interval/quantile/std-dev/manual 指定分级方法；分级数 classes 范围 1..10、默认 5（与面板一致，超出范围返回校验错误）；method=manual 建议同时传 manualBreaks（严格递增有限数值数组）。唯一值默认全部类别（最多 500，可用 uniqueLimit 调整），点图层不再强制统一颜色。',
          '可选样式参数：theme 支持 high-to-low/above-below/above/below/center/extreme（并兼容旧 low-to-high/diverging），themeAnchor/themeBandWidth 控制主题参考值与半宽；reverseRamp 翻转色带；roundClasses 中间断点取整步长（默认 0 不取整）；normalizationField 指定划分依据数值字段（按 v/norm 比值抽样与分级）。',
          'P2 新增：template 扩展支持 dot-density（点密度，需 field，可配 dotValue>0、dotSize 1..10、color）、color-size（颜色和大小，field 为主字段，secondaryField 为大小字段）与 unique-size（类型和大小）；支持 valueExpression（Arcade 源码，与 field 互斥）替代 field 做数值分级或唯一值，支持日期字段做 unique。手动断点 manual 同样按样本极值校验。',
          '返回 ok、state(applied/failed/pending)、renderer（实际应用的样式）与 stats（抽样数、有效值数、数值极值/均值、断点数 breakCount、模板名 template 或不同取值数/高频取值）。',
          '图层 id 来自 geo_render 的返回或 geo_layers；面板未打开或 15 秒内未执行时返回 state=pending。',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '目标图层 descriptor id' },
            field: { type: 'string', description: '用于制图的字段名（源字段名，不是别名）；template 为 location/heatmap 时可省略' },
            template: {
              type: 'string',
              enum: ['location', 'color', 'size', 'unique', 'heatmap', 'dot-density', 'color-size', 'unique-size'],
              description: '可选，面板智能制图模板：location 单一符号、color 颜色分级、size 大小分级、unique 唯一值、heatmap 热点图（仅点图层）、dot-density 点密度、color-size 颜色和大小、unique-size 类型和大小；显式传入时优先于旧 method 映射',
            },
            valueExpression: { type: 'string', description: '可选，Arcade 表达式源码（如 $feature.A / $feature.B），与 field 互斥，二选一非空' },
            valueExpressionTitle: { type: 'string', description: '可选，表达式显示名称' },
            secondaryField: { type: 'string', description: '可选，第二数值字段名（color-size / unique-size 模板中映射大小）' },
            dotValue: { type: 'number', description: '可选，点密度模板每个点代表的数值（>0，默认 1）' },
            dotSize: { type: 'number', description: '可选，点密度模板点大小（1..10 px，默认 2）' },
            sizeRange: { type: 'array', items: { type: 'number' }, description: '可选，双变量大小范围 [minPx, maxPx]（min < max）' },
            sizeMinValue: { type: 'number', description: '可选，第二属性 SizeVariable 数据下限 minDataValue（默认取采样最小值）' },
            sizeMaxValue: { type: 'number', description: '可选，第二属性 SizeVariable 数据上限 maxDataValue（默认取采样最大值）' },
            color: { type: 'string', description: '可选，点密度/大小模板的基础颜色（#rrggbb）' },
            method: {
              type: 'string',
              enum: ['auto', 'unique', 'class-breaks', 'natural-breaks', 'equal-interval', 'quantile', 'std-dev', 'manual'],
              description: '可选，旧值 auto/unique/class-breaks 分别映射到推荐模板/唯一值/颜色分级；natural-breaks/equal-interval/quantile/std-dev/manual 指定分级方法（默认 natural-breaks）',
            },
            classes: { type: 'number', description: '可选，分级数 1..10，默认 5（与面板一致）；超出 1..10 返回 INVALID_REF 校验错误' },
            manualBreaks: { type: 'array', items: { type: 'number' }, description: '可选，method=manual 时的手动内部断点数组（有限数值、严格递增）' },
            stdDevMultiplier: { type: 'number', enum: [0.5, 1, 2], description: '可选，method=std-dev 时的标准差倍数（0.5 / 1 / 2，默认 1）' },
            rampId: { type: 'string', description: '可选，颜色模板色带 id（如 blue、teal、green、yor、orange、purple、grays 或色带图库 id）' },
            paletteId: { type: 'string', description: '可选，唯一值色板 id（如 smart、classic、soft、earth，或连续色带 id）' },
            paletteMode: { type: 'string', enum: ['continuous', 'discrete'], description: '可选，唯一值配色方案类型：discrete 固定色块循环复用（默认）/ continuous 连续色带等距插值' },
            theme: {
              type: 'string',
              enum: ['high-to-low', 'low-to-high', 'diverging', 'above-below', 'above', 'below', 'center', 'extreme'],
              description: '可选，主题：high-to-low（默认）/above-below/above/below/center/extreme，并兼容旧 low-to-high/diverging',
            },
            reverseRamp: { type: 'boolean', description: '可选，翻转色带颜色（默认 false）' },
            themeAnchor: { type: 'number', description: '可选，主题参考值（默认样本均值）' },
            themeBandWidth: { type: 'number', description: '可选，center 主题半宽（默认 0.5*stdDev）' },
            roundClasses: { type: 'number', description: '可选，中间断点取整步长（非负数，默认 0 表示不取整）' },
            normalizationField: { type: 'string', description: '可选，划分依据数值字段名（按 v/norm 比值分级，分母为 0 或无效值不参与断点计算）' },
            uniqueLimit: { type: 'number', description: '可选，唯一值类别数上限（1..500；0 表示全部、最多 500）' },
          },
          required: ['id'],
        },
        output: { schema: { type: 'string' }, render: (_a: unknown, value: string) => [{ type: 'text', text: value }] },
        execute: async (
          args: {
            id?: string
            field?: string
            valueExpression?: string
            valueExpressionTitle?: string
            secondaryField?: string
            dotValue?: number
            dotSize?: number
            sizeRange?: number[]
            sizeMinValue?: number
            sizeMaxValue?: number
            color?: string
            template?: 'location' | 'color' | 'size' | 'unique' | 'heatmap' | 'dot-density' | 'color-size' | 'unique-size'
            method?: 'auto' | 'unique' | 'class-breaks' | 'natural-breaks' | 'equal-interval' | 'quantile' | 'std-dev' | 'manual'
            classes?: number
            manualBreaks?: number[]
            stdDevMultiplier?: number
            rampId?: string
            paletteId?: string
            paletteMode?: 'continuous' | 'discrete'
            theme?: 'high-to-low' | 'low-to-high' | 'diverging' | 'above-below' | 'above' | 'below' | 'center' | 'extreme'
            reverseRamp?: boolean
            themeAnchor?: number
            themeBandWidth?: number
            roundClasses?: number
            normalizationField?: string
            uniqueLimit?: number
          },
          exec: any,
        ) => {
          if (!args.id) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'geo_smart_style 需要 id') })
          }
          const SMART_TEMPLATE_VALUES = ['location', 'color', 'size', 'unique', 'heatmap', 'dot-density', 'color-size', 'unique-size']
          if (args.template !== undefined && (typeof args.template !== 'string' || !SMART_TEMPLATE_VALUES.includes(args.template))) {
            return JSON.stringify({
              ok: false,
              error: geoError('INVALID_REF', 'template 只能是 location / color / size / unique / heatmap / dot-density / color-size / unique-size'),
            })
          }
          if (args.valueExpression !== undefined && (typeof args.valueExpression !== 'string' || !args.valueExpression.trim())) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'valueExpression 必须是非空 Arcade 表达式字符串') })
          }
          if (args.field !== undefined && (typeof args.field !== 'string' || !args.field.trim())) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'field 必须是非空字段名字符串') })
          }
          if (args.field && args.valueExpression) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'field 与 valueExpression 互斥，请只传其中一个') })
          }
          if (args.secondaryField !== undefined && (typeof args.secondaryField !== 'string' || !args.secondaryField.trim())) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'secondaryField 必须是非空字段名字符串') })
          }
          if (args.valueExpressionTitle !== undefined && typeof args.valueExpressionTitle !== 'string') {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'valueExpressionTitle 必须是字符串') })
          }
          if (args.dotValue !== undefined && (typeof args.dotValue !== 'number' || !Number.isFinite(args.dotValue) || args.dotValue <= 0)) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'dotValue 必须是大于 0 的有限数值') })
          }
          if (args.dotSize !== undefined && (typeof args.dotSize !== 'number' || !Number.isFinite(args.dotSize) || args.dotSize < 1 || args.dotSize > 10)) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'dotSize 必须是 1..10 的数值') })
          }
          if (args.sizeRange !== undefined && (!Array.isArray(args.sizeRange) || args.sizeRange.length !== 2 || !args.sizeRange.every(v => typeof v === 'number' && Number.isFinite(v)) || Number(args.sizeRange[0]) >= Number(args.sizeRange[1]))) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'sizeRange 必须是 [minPx, maxPx] 两个有限数值且 minPx < maxPx') })
          }
          if (args.color !== undefined && (typeof args.color !== 'string' || !args.color.trim())) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'color 必须是非空颜色字符串') })
          }
          if (args.method !== undefined && !['auto', 'unique', 'class-breaks', 'natural-breaks', 'equal-interval', 'quantile', 'std-dev', 'manual'].includes(args.method)) {
            return JSON.stringify({
              ok: false,
              error: geoError('INVALID_REF', 'method 只能是 auto / unique / class-breaks / natural-breaks / equal-interval / quantile / std-dev / manual'),
            })
          }
          if (
            args.theme !== undefined &&
            !['high-to-low', 'low-to-high', 'diverging', 'above-below', 'above', 'below', 'center', 'extreme'].includes(args.theme)
          ) {
            return JSON.stringify({
              ok: false,
              error: geoError('INVALID_REF', 'theme 只能是 high-to-low / low-to-high / diverging / above-below / above / below / center / extreme'),
            })
          }
          if (args.classes !== undefined && (!Number.isFinite(Number(args.classes)) || Number(args.classes) < MIN_CLASSES || Number(args.classes) > MAX_CLASSES)) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', `classes 必须是 ${MIN_CLASSES}..${MAX_CLASSES} 的数字（与面板分级范围一致，默认 ${DEFAULT_CLASSES}）`) })
          }
          if (args.manualBreaks !== undefined) {
            const list: unknown = args.manualBreaks
            const validList = Array.isArray(list) && list.length > 0 && list.every((v, i, arr) => typeof v === 'number' && Number.isFinite(v) && (i === 0 || v > (arr[i - 1] as number)))
            if (!validList) {
              return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'manualBreaks 必须是非空有限数值数组且严格递增') })
            }
          }
          if (args.stdDevMultiplier !== undefined && ![0.5, 1, 2].includes(Number(args.stdDevMultiplier))) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'stdDevMultiplier 只能是 0.5 / 1 / 2') })
          }
          if (args.roundClasses !== undefined && (!Number.isFinite(Number(args.roundClasses)) || Number(args.roundClasses) < 0)) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'roundClasses 必须是非负有限数值（0 表示不取整）') })
          }
          if (args.themeAnchor !== undefined && !Number.isFinite(Number(args.themeAnchor))) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'themeAnchor 必须是有限数值') })
          }
          if (args.themeBandWidth !== undefined && (!Number.isFinite(Number(args.themeBandWidth)) || Number(args.themeBandWidth) < 0)) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'themeBandWidth 必须是非负有限数值') })
          }
          if (args.normalizationField !== undefined && (typeof args.normalizationField !== 'string' || !args.normalizationField.trim())) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'normalizationField 必须是非空字段名字符串') })
          }
          if (!args.field && !args.valueExpression && args.template !== 'location' && args.template !== 'heatmap') {
            return JSON.stringify({
              ok: false,
              error: geoError('INVALID_REF', 'geo_smart_style 除 template=location/heatmap 外需要 field 或 valueExpression'),
            })
          }
          if (args.template === 'dot-density' && !args.field) {
            return JSON.stringify({ ok: false, error: geoError('INVALID_REF', 'template=dot-density 需要 field 字段') })
          }
          const sessionId: string | undefined = exec?.agent?.session?.id
          const { ts, attempt } = pending.pushCommand(
            {
              kind: 'smart-style',
              layerId: args.id,
              ...(args.field ? { field: args.field.trim() } : {}),
              ...(args.valueExpression ? { valueExpression: args.valueExpression.trim() } : {}),
              ...(args.valueExpressionTitle ? { valueExpressionTitle: args.valueExpressionTitle } : {}),
              ...(args.secondaryField ? { secondaryField: args.secondaryField.trim() } : {}),
              ...(args.template ? { template: args.template } : {}),
              ...(args.dotValue !== undefined ? { dotValue: args.dotValue } : {}),
              ...(args.dotSize !== undefined ? { dotSize: args.dotSize } : {}),
              ...(args.sizeRange ? { sizeRange: [args.sizeRange[0], args.sizeRange[1]] as [number, number] } : {}),
              ...(args.sizeMinValue !== undefined && Number.isFinite(Number(args.sizeMinValue)) ? { sizeMinValue: Number(args.sizeMinValue) } : {}),
              ...(args.sizeMaxValue !== undefined && Number.isFinite(Number(args.sizeMaxValue)) ? { sizeMaxValue: Number(args.sizeMaxValue) } : {}),
              ...(args.color ? { color: args.color.trim() } : {}),
              ...(args.method ? { method: args.method } : {}),
              ...(args.classes !== undefined ? { classes: Math.round(Number(args.classes)) } : {}),
              ...(args.rampId ? { rampId: args.rampId } : {}),
              ...(args.paletteId ? { paletteId: args.paletteId } : {}),
              ...(args.paletteMode ? { paletteMode: args.paletteMode } : {}),
              ...(args.theme ? { theme: args.theme } : {}),
              ...(args.reverseRamp !== undefined ? { reverseRamp: args.reverseRamp } : {}),
              ...(args.stdDevMultiplier !== undefined ? { stdDevMultiplier: Number(args.stdDevMultiplier) } : {}),
              ...(args.manualBreaks !== undefined ? { manualBreaks: args.manualBreaks } : {}),
              ...(args.themeAnchor !== undefined ? { themeAnchor: Number(args.themeAnchor) } : {}),
              ...(args.themeBandWidth !== undefined ? { themeBandWidth: Number(args.themeBandWidth) } : {}),
              ...(args.roundClasses !== undefined ? { roundClasses: Number(args.roundClasses) } : {}),
              ...(args.normalizationField ? { normalizationField: args.normalizationField.trim() } : {}),
              ...(args.uniqueLimit !== undefined ? { uniqueLimit: args.uniqueLimit } : {}),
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
