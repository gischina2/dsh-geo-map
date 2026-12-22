import type { GeoLayerDescriptor } from '@shared/types'
import type {
  ClientCommand,
  CommandResultRequest,
  PendingAction,
  PendingItem,
  RenderStatusRequest,
} from '@shared/protocol'

/** Queue hard cap: newest wins, oldest items are dropped and reported. */
const MAX_ITEMS = 200
/** Items nobody consumed within this window are expired instead of replayed later. */
const TTL_MS = 10 * 60 * 1000

export type RenderRole = 'layer' | 'terrain'

export type RenderStatusEntry = RenderStatusRequest & { at: number }

export type CommandResultEntry = CommandResultRequest & { at: number }

interface StatusWaiter {
  attempt?: number
  resolve: (entry: RenderStatusEntry) => void
}

interface CommandWaiter {
  resolve: (entry: CommandResultEntry) => void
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
  private commandResults = new Map<number, CommandResultEntry>()
  private commandWaiters = new Map<number, CommandWaiter[]>()
  private nextSeq = 0
  private dropped = 0
  private expired = 0

  private enqueue(
    action: PendingAction,
    payload: {
      descriptor?: GeoLayerDescriptor
      id?: string
      patch?: Partial<GeoLayerDescriptor>
      command?: ClientCommand
    },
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
      ...(payload.command ? { command: payload.command } : {}),
      ...(sessionId ? { sessionId } : {}),
    })
    while (this.items.length > MAX_ITEMS) {
      this.items.shift()
      this.dropped += 1
    }
    // 回执按 id + role + attempt 隔离：每次入队的 attempt 都是新值，旧回执不可能串到本次等待。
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

  /** geo_smart_style / geo_attribute_table: ask the panel to run a command. */
  pushCommand(command: ClientCommand, sessionId?: string): { ts: number; attempt: number } {
    return this.enqueue('command', { command }, sessionId)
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
  }

  /** Record the panel's command receipt and wake the tool waiting on that seq. */
  setCommandResult(result: CommandResultRequest): void {
    if (!Number.isFinite(result.seq)) return
    const entry: CommandResultEntry = { ...result, at: Date.now() }
    this.commandResults.set(result.seq, entry)
    this.pruneCommandResults()
    const waiters = this.commandWaiters.get(result.seq)
    if (!waiters) return
    this.commandWaiters.delete(result.seq)
    for (const waiter of waiters) waiter.resolve(entry)
  }

  /** Resolves with the command receipt for this seq, or null when it did not answer in time. */
  waitForCommand(seq: number, timeoutMs: number): Promise<CommandResultEntry | null> {
    const existing = this.commandResults.get(seq)
    if (existing) return Promise.resolve(existing)
    return new Promise<CommandResultEntry | null>(resolve => {
      let timer: ReturnType<typeof setTimeout>
      const waiter: CommandWaiter = {
        resolve: entry => {
          clearTimeout(timer)
          resolve(entry)
        },
      }
      timer = setTimeout(() => {
        const current = this.commandWaiters.get(seq)
        if (current) {
          const rest = current.filter(item => item !== waiter)
          if (rest.length > 0) this.commandWaiters.set(seq, rest)
          else this.commandWaiters.delete(seq)
        }
        resolve(null)
      }, timeoutMs)
      const list = this.commandWaiters.get(seq) ?? []
      list.push(waiter)
      this.commandWaiters.set(seq, list)
    })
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
    const key = statusKey(id, role, attempt)
    const exact = this.statuses.get(key)
    if (exact) return Promise.resolve(exact)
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

  private pruneCommandResults(): void {
    if (this.commandResults.size <= 200) return
    const oldest = this.commandResults.keys().next()
    if (!oldest.done) this.commandResults.delete(oldest.value)
  }
}
