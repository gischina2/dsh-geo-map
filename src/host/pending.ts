import type { GeoLayerDescriptor } from '@shared/types'
import type { RenderStatusRequest } from '@shared/protocol'

export interface PendingItem {
  ts: number
  descriptor: GeoLayerDescriptor
  /** Calling session; the sidebar only consumes items for its own session. */
  sessionId?: string
}

export type RenderStatusEntry = RenderStatusRequest & { at: number }

type StatusWaiter = (entry: RenderStatusEntry) => void

/** In-memory queue between the geo_render tool and the sidebar watcher. */
export class PendingQueue {
  private items: PendingItem[] = []
  private statuses = new Map<string, RenderStatusEntry>()
  private waiters = new Map<string, StatusWaiter[]>()

  push(descriptor: GeoLayerDescriptor, sessionId?: string): number {
    const ts = Date.now()
    this.items.push({ ts, descriptor, ...(sessionId ? { sessionId } : {}) })
    if (this.items.length > 100) this.items.shift()
    return ts
  }

  since(ts: number, sessionId?: string): PendingItem[] {
    return this.items.filter(item => {
      if (item.ts <= ts) return false
      // Untagged items stay visible everywhere for backward compatibility.
      return !sessionId || !item.sessionId || item.sessionId === sessionId
    })
  }

  /** Record the browser's render receipt and wake any waiter for this id. */
  setStatus(id: string, status: RenderStatusRequest): void {
    const entry: RenderStatusEntry = { ...status, at: Date.now() }
    this.statuses.set(id, entry)
    if (this.statuses.size > 200) {
      const oldest = this.statuses.keys().next()
      if (!oldest.done) this.statuses.delete(oldest.value)
    }
    const waiters = this.waiters.get(id)
    if (waiters) {
      this.waiters.delete(id)
      for (const resolve of waiters) resolve(entry)
    }
  }

  getStatus(id: string): RenderStatusEntry | undefined {
    return this.statuses.get(id)
  }

  /** Resolves with the receipt, or null when the panel did not answer in time. */
  waitForStatus(id: string, timeoutMs: number): Promise<RenderStatusEntry | null> {
    const existing = this.statuses.get(id)
    if (existing) return Promise.resolve(existing)
    return new Promise<RenderStatusEntry | null>(resolve => {
      const waiter: StatusWaiter = entry => {
        clearTimeout(timer)
        resolve(entry)
      }
      const timer = setTimeout(() => {
        const current = this.waiters.get(id)
        if (current) {
          const rest = current.filter(item => item !== waiter)
          if (rest.length > 0) this.waiters.set(id, rest)
          else this.waiters.delete(id)
        }
        resolve(null)
      }, timeoutMs)
      const list = this.waiters.get(id) ?? []
      list.push(waiter)
      this.waiters.set(id, list)
    })
  }
}
