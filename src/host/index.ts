import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { GeoError, GeoLayerDescriptor } from '@shared/types'
import { geoError } from '@shared/errors'
import { ConfigStore, defaultConfig } from './config'
import { LayerStore } from './layers'
import { PendingQueue } from './pending'
import { createGeoHandler } from './routes'
import type { RasterJobInternal } from './tiles/geotiff-tiles'
import { cleanupOldJobs, ensureTemp, TEMP_ROOT } from './temp'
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
 * Resolve a tool-provided path against the calling session workspace and keep
 * it inside that workspace (host conversions in TEMP_ROOT are also allowed).
 */
async function resolveSessionTarget(
  ctx: any,
  exec: any,
  input: string,
): Promise<{ path?: string; error?: GeoError }> {
  const cwd = await resolveWorkspaceRoot(ctx, exec?.agent?.session?.id)
  const target = path.isAbsolute(input) ? path.resolve(input) : path.resolve(cwd, input)
  if (!isInsidePath(target, cwd) && !isInsidePath(target, TEMP_ROOT)) {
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

export function apply(ctx: any): void {
  const configStore = new ConfigStore()
  const layerStore = new LayerStore()
  const pending = new PendingQueue()
  const jobs = new Map<string, RasterJobInternal>()
  const limits = defaultConfig().limits

  void ensureTemp().then(() => cleanupOldJobs()).catch(() => undefined)

  const handler = createGeoHandler({
    packageRoot: packageRoot(),
    configStore,
    layerStore,
    pending,
    jobs,
    limits,
    resolveWorkspaceRoot: (sessionId?: string) => resolveWorkspaceRoot(ctx, sessionId),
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
            const resolved = await resolveSessionTarget(ctx, exec, args.path)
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
            const resolved = await resolveSessionTarget(ctx, exec, descriptor.ref.path)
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
          const sessionId: string | undefined = exec?.agent?.session?.id
          const ts = pending.push(descriptor, sessionId)
          // 等待浏览器回执：只有图层真的加载成功/失败才算渲染完成。
          const receipt = await pending.waitForStatus(descriptor.id, 12000)
          if (!receipt) {
            return JSON.stringify({
              ok: true,
              queued: true,
              ts,
              id: descriptor.id,
              state: 'pending',
              note: '已加入渲染队列，但 12 秒内未收到地图面板回执（面板可能尚未打开或数据仍在加载）。可打开“空间数据可视化”面板查看。',
            })
          }
          return JSON.stringify({
            ok: receipt.state !== 'failed',
            id: descriptor.id,
            ts,
            state: receipt.state,
            featureCount: receipt.featureCount,
            extent: receipt.extent,
            wkid: receipt.wkid,
            error: receipt.error,
            note: receipt.note,
          })
        },
      })
    } catch (error) {
      console.warn('[dsh-geo-map] 工具注册失败（地图页签仍可用）', error)
    }
  }

  ctx.effect(
    () => () => {
      jobs.clear()
    },
    'dsh-geo-map-teardown',
  )
}
