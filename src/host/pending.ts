import type { GeoLayerDescriptor } from '@shared/types'
import type { PendingAction, PendingItem, RenderStatusRequest } from '@shared/protocol'

/** Queue hard cap: newest wins, oldest items are dropped and reported. */
const MAX_ITEMS = 200
/** Items nobody consumed within this window are expired instead of replayed later. */
const TTL_MS = 10 * 60 * 1000

export type RenderRole = 'layer' | 'terrain'

export type RenderStatusEntry = RenderStatusRequest & { at: number }

interface StatusWaiter {
  attempt?: number
  resolve: (entry: RenderStatusEntry) => void
}

/**
 * Layer/terrain receipts of the same attempt share a descriptor id, so key by
 * id + role + attempt. A receipt from an older attempt lands under a different
 * key and can never resolve a newer wait.
 */
function statusKey(id: string, role: RenderRole, attempt?: number): string {
  return `${id}\u0000${role}\u0000${attempt ?? ''}`
}

/** In-memory queue between the geo_* tools and the sidebar watcher. */
export class PendingQueue {
  private items: PendingItem[] = []
  private statuses = new Map<string, RenderStatusEntry>()
  private waiters = new Map<string, StatusWaiter[]>()
  /** When the tool last queued this id; guards legacy receipts without attempt. */
  private pushedAt = new Map<string, number>()
  private nextSeq = 0
  private dropped = 0
  private expired = 0

  private enqueue(
    action: PendingAction,
    payload: { descriptor?: GeoLayerDescriptor; id?: string; patch?: Partial<GeoLayerDescriptor> },
    sessionId?: string,
  ): { ts: number; attempt: number } {
    this.prune()
    const ts = Date.now()
    const attempt = (this.nextSeq += 1)
    this.items.push({
      seq: attempt,
      ts,
      action,
      ...(payload.descriptor ? { descriptor: payload.descriptor } : {}),
      ...(payload.id ? { id: payload.id } : {}),
      ...(payload.patch ? { patch: payload.patch } : {}),
      ...(sessionId ? { sessionId } : {}),
    })
    while (this.items.length > MAX_ITEMS) {
      this.items.shift()
      this.dropped += 1
    }
    const id = payload.descriptor?.id ?? payload.id
    if (id) {
      // 不带 attempt 的旧回执不能唤醒本次等待；带 attempt 的旧回执由 key 隔离。
      this.statuses.delete(statusKey(id, 'layer'))
      this.statuses.delete(statusKey(id, 'terrain'))
      this.pushedAt.set(id, ts)
    }
    return { ts, attempt }
  }

  /** geo_render: append/register one descriptor. */
  push(descriptor: GeoLayerDescriptor, sessionId?: string): { ts: number; attempt: number } {
    return this.enqueue('add', { descriptor }, sessionId)
  }

  /** geo_update / geo_remove: patch or drop an existing descriptor by id. */
  pushAction(
    action: 'update' | 'remove',
    id: string,
    sessionId?: string,
    patch?: Partial<GeoLayerDescriptor>,
  ): { ts: number; attempt: number } {
    return this.enqueue(action, { id, ...(patch ? { patch } : {}) }, sessionId)
  }

  since(seq: number, sessionId?: string): PendingItem[] {
    this.prune()
    return this.items.filter(item => {
      if (item.seq <= seq) return false
      // 会话面板只消费本会话任务；未打标签的任务不再跨会话泄漏。
      if (sessionId) return item.sessionId === sessionId
      return true
    })
  }

  /**
   * Drop items the panel has handled. `upTo` is the highest sequence the panel
   * consumed; newer arrivals (including a concurrent push) are kept.
   */
  ack(upTo: number, sessionId?: string): number {
    const before = this.items.length
    this.items = this.items.filter(item => {
      if (item.seq > upTo) return true
      // 只删除本会话的任务；未打标签的任务留给无会话调用清理。
      if (sessionId) return item.sessionId !== sessionId
      return Boolean(item.sessionId)
    })
    return before - this.items.length
  }

  /** Cheap "anything new for this session?" probe for the tab watcher. */
  head(sessionId?: string): {
    count: number
    latestSeq: number
    dropped: number
    expired: number
  } {
    this.prune()
    const visible = sessionId ? this.items.filter(item => item.sessionId === sessionId) : this.items
    return {
      count: visible.length,
      latestSeq: visible.length > 0 ? visible[visible.length - 1]!.seq : 0,
      dropped: this.dropped,
      expired: this.expired,
    }
  }

  /** Record the browser's render receipt and wake the matching waiter. */
  setStatus(id: string, status: RenderStatusRequest): void {
    const role: RenderRole = status.role ?? 'layer'
    const entry: RenderStatusEntry = { ...status, at: Date.now() }
    const key = statusKey(id, role, status.attempt)
    this.statuses.set(key, entry)
    this.pruneStatuses()
    this.wake(key, entry)
    // 兼容不带 attempt 的旧面板：唤醒同一 id/role 的所有等待者。
    if (status.attempt === undefined) {
      const prefix = `${id}\u0000${role}\u0000`
      for (const [waiterKey, list] of [...this.waiters]) {
        if (waiterKey === key || !waiterKey.startsWith(prefix)) continue
        this.waiters.delete(waiterKey)
        for (const waiter of list) waiter.resolve(entry)
      }
    }
  }

  getStatus(id: string, role: RenderRole = 'layer', attempt?: number): RenderStatusEntry | undefined {
    const exact = this.statuses.get(statusKey(id, role, attempt))
    if (exact) return exact
    if (attempt !== undefined) return this.statuses.get(statusKey(id, role))
    return undefined
  }

  /** Snapshot of recent receipts for geo_status. */
  statusSnapshot(id?: string): Array<RenderStatusEntry & { id: string; role: RenderRole }> {
    const result: Array<RenderStatusEntry & { id: string; role: RenderRole }> = []
    for (const [key, entry] of this.statuses) {
      const [entryId, role] = key.split('\u0000') as [string, RenderRole]
      if (id && entryId !== id) continue
      result.push({ ...entry, id: entryId, role })
    }
    return result.sort((a, b) => b.at - a.at).slice(0, 50)
  }

  /** Resolves with the receipt for this attempt, or null when it did not answer in time. */
  waitForStatus(
    id: string,
    timeoutMs: number,
    role: RenderRole = 'layer',
    attempt?: number,
  ): Promise<RenderStatusEntry | null> {
    const pushedAt = this.pushedAt.get(id) ?? 0
    const exact = this.statuses.get(statusKey(id, role, attempt))
    if (exact && exact.at >= pushedAt) return Promise.resolve(exact)
    if (attempt !== undefined) {
      // 旧面板回执没有 attempt，作为兼容结果接受；必须晚于本次入队。
      const legacy = this.statuses.get(statusKey(id, role))
      if (legacy && legacy.at >= pushedAt) return Promise.resolve(legacy)
    }
    const key = statusKey(id, role, attempt)
    return new Promise<RenderStatusEntry | null>(resolve => {
      let timer: ReturnType<typeof setTimeout>
      const waiter: StatusWaiter = {
        attempt,
        resolve: entry => {
          clearTimeout(timer)
          resolve(entry)
        },
      }
      timer = setTimeout(() => {
        const current = this.waiters.get(key)
        if (current) {
          const rest = current.filter(item => item !== waiter)
          if (rest.length > 0) this.waiters.set(key, rest)
          else this.waiters.delete(key)
        }
        resolve(null)
      }, timeoutMs)
      const list = this.waiters.get(key) ?? []
      list.push(waiter)
      this.waiters.set(key, list)
    })
  }

  /** Expire unconsumed items so a long-idle panel cannot replay stale tasks. */
  private prune(): void {
    const cutoff = Date.now() - TTL_MS
    const before = this.items.length
    this.items = this.items.filter(item => item.ts >= cutoff)
    this.expired += before - this.items.length
  }

  private wake(key: string, entry: RenderStatusEntry): void {
    const waiters = this.waiters.get(key)
    if (!waiters) return
    this.waiters.delete(key)
    for (const waiter of waiters) waiter.resolve(entry)
  }

  private pruneStatuses(): void {
    if (this.statuses.size <= 200) return
    const oldest = this.statuses.keys().next()
    if (!oldest.done) this.statuses.delete(oldest.value)
  }
}
