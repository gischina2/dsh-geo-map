import type { GeoLayerDescriptor, LayerGroupMeta } from '@shared/types'

/**
 * 用户自定义图层组的纯逻辑内核（与 React / DOM 解耦，便于单测）：
 * - GeoLayerDescriptor 数组顺序约定为「底层在前」，列表展示时使用其 reverse（上层在前）。
 * - 组的成员通过 descriptor.groupId 关联；同一组的成员始终作为连续块参与叠放。
 * - 单层级分组（不支持组套组）；空分组统一显示在列表顶部，便于拖入图层。
 */

export type LayerGroupBlock =
  | { type: 'layer'; item: GeoLayerDescriptor }
  | { type: 'group'; group: LayerGroupMeta; items: GeoLayerDescriptor[] }

export type LayerDropTarget =
  | { kind: 'row'; id: string; place: 'before' | 'after' }
  | { kind: 'group'; id: string }
  | { kind: 'edge'; id: string; place: 'before' | 'after' }

export function groupIdOf(descriptor: GeoLayerDescriptor, groups: LayerGroupMeta[]): string | undefined {
  const gid = descriptor.groupId
  return gid && groups.some(group => group.id === gid) ? gid : undefined
}

export function sameDropTarget(a: LayerDropTarget | null, b: LayerDropTarget | null): boolean {
  if (a === b) return true
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'row' && b.kind === 'row') return a.id === b.id && a.place === b.place
  if (a.kind === 'edge' && b.kind === 'edge') return a.id === b.id && a.place === b.place
  if (a.kind === 'group' && b.kind === 'group') return a.id === b.id
  return false
}

/** 组显隐聚合状态：all=全部显示，none=全部隐藏，mixed=部分显示。 */
export function groupVisibilityState(
  items: GeoLayerDescriptor[],
  hiddenIds: ReadonlySet<string>,
): 'all' | 'mixed' | 'none' {
  if (items.length === 0) return 'all'
  let visibleCount = 0
  for (const item of items) {
    if (!hiddenIds.has(item.id)) visibleCount += 1
  }
  if (visibleCount === 0) return 'none'
  if (visibleCount === items.length) return 'all'
  return 'mixed'
}

/**
 * 把 display（上层在前）中同一分组的成员归拢为连续段：
 * 保留组首成员（最靠上）的位置，其余成员按原相对顺序紧跟其后。
 */
export function contiguousDisplay(
  display: GeoLayerDescriptor[],
  groups: LayerGroupMeta[],
): GeoLayerDescriptor[] {
  const groupMap = new Map(groups.map(group => [group.id, group]))
  const result: GeoLayerDescriptor[] = []
  const emitted = new Set<string>()
  for (const item of display) {
    const gid = item.groupId && groupMap.has(item.groupId) ? item.groupId : undefined
    if (!gid) {
      result.push(item)
      continue
    }
    if (emitted.has(gid)) continue
    emitted.add(gid)
    for (const candidate of display) {
      if (groupIdOf(candidate, groups) === gid) result.push(candidate)
    }
  }
  return result
}

/** 构造图层列表展示块（上层在前）；非空组落在其最靠上成员的位置，空组放在列表顶部。 */
export function buildLayerGroupBlocks(
  descriptors: GeoLayerDescriptor[],
  groups: LayerGroupMeta[],
): LayerGroupBlock[] {
  const groupMap = new Map(groups.map(group => [group.id, group]))
  const display = contiguousDisplay([...descriptors].reverse(), groups)
  const emitted = new Set<string>()
  const blocks: LayerGroupBlock[] = []
  for (const item of display) {
    const gid = item.groupId && groupMap.has(item.groupId) ? item.groupId : undefined
    if (!gid) {
      blocks.push({ type: 'layer', item })
      continue
    }
    if (emitted.has(gid)) continue
    emitted.add(gid)
    blocks.push({
      type: 'group',
      group: groupMap.get(gid)!,
      items: display.filter(candidate => groupIdOf(candidate, groups) === gid),
    })
  }
  const emptyBlocks: LayerGroupBlock[] = []
  for (const group of groups) {
    if (!emitted.has(group.id)) emptyBlocks.push({ type: 'group', group, items: [] })
  }
  return [...emptyBlocks, ...blocks]
}

function withGroupId(item: GeoLayerDescriptor, gid: string | undefined): GeoLayerDescriptor {
  return { ...item, groupId: gid }
}

function clampIndex(value: number, length: number): number {
  return Math.max(0, Math.min(value, length))
}

/** 拖拽单个图层落点计算（返回底层在前的 descriptors）。 */
export function applyLayerDrop(
  descriptors: GeoLayerDescriptor[],
  groups: LayerGroupMeta[],
  draggedLayerId: string,
  target: LayerDropTarget,
): GeoLayerDescriptor[] {
  if (target.kind === 'row' && target.id === draggedLayerId) return descriptors
  const display = contiguousDisplay([...descriptors].reverse(), groups)
  const from = display.findIndex(item => item.id === draggedLayerId)
  if (from < 0) return descriptors
  let moved = display[from]!
  const order = display.filter(item => item.id !== draggedLayerId)
  let insertIdx = 0

  if (target.kind === 'row') {
    const targetItem = order.find(item => item.id === target.id)
    if (!targetItem) return descriptors
    moved = withGroupId(moved, groupIdOf(targetItem, groups))
    const idx = order.indexOf(targetItem)
    insertIdx = target.place === 'before' ? idx : idx + 1
  } else if (target.kind === 'group') {
    if (!groups.some(group => group.id === target.id)) return descriptors
    moved = withGroupId(moved, target.id)
    const memberIdxs = order
      .map((item, idx) => (groupIdOf(item, groups) === target.id ? idx : -1))
      .filter(idx => idx >= 0)
    insertIdx = memberIdxs.length > 0 ? Math.max(...memberIdxs) + 1 : 0
  } else {
    // edge：落在分组上/下边界外侧，成为顶层未分组图层
    moved = withGroupId(moved, undefined)
    const memberIdxs = order
      .map((item, idx) => (groupIdOf(item, groups) === target.id ? idx : -1))
      .filter(idx => idx >= 0)
    if (memberIdxs.length > 0) {
      insertIdx = target.place === 'before' ? Math.min(...memberIdxs) : Math.max(...memberIdxs) + 1
    } else {
      insertIdx = 0
    }
  }

  order.splice(clampIndex(insertIdx, order.length), 0, moved)
  return contiguousDisplay(order, groups).reverse()
}

/**
 * 拖拽整个图层组标题落点计算（组成员作为整体移动，不改变成员 groupId 与内部相对顺序）：
 * - 落在行/分组边缘：移动到其他组块或顶层图层之前/之后；
 * - 落在另一分组标题中部：作为同级组排在该组之后（不支持组嵌套）；
 * - 落在自身或自身成员上：不移动。
 */
export function applyGroupDrop(
  descriptors: GeoLayerDescriptor[],
  groups: LayerGroupMeta[],
  draggedGroupId: string,
  target: LayerDropTarget,
): GeoLayerDescriptor[] {
  if (!groups.some(group => group.id === draggedGroupId)) return descriptors
  const display = contiguousDisplay([...descriptors].reverse(), groups)
  const members = display.filter(item => groupIdOf(item, groups) === draggedGroupId)
  if (members.length === 0) return descriptors
  const memberIds = new Set(members.map(item => item.id))
  const rest = display.filter(item => !memberIds.has(item.id))
  let insertIdx = 0

  if (target.kind === 'row') {
    const targetItem = rest.find(item => item.id === target.id)
    if (!targetItem) return descriptors
    const targetGid = groupIdOf(targetItem, groups)
    const idxs = rest
      .map((item, idx) => (!targetGid ? (item.id === targetItem.id ? idx : -1) : groupIdOf(item, groups) === targetGid ? idx : -1))
      .filter(idx => idx >= 0)
    insertIdx = target.place === 'before' ? Math.min(...idxs) : Math.max(...idxs) + 1
  } else {
    if (target.id === draggedGroupId) return descriptors
    const idxs = rest
      .map((item, idx) => (groupIdOf(item, groups) === target.id ? idx : -1))
      .filter(idx => idx >= 0)
    if (idxs.length === 0) {
      insertIdx = 0
    } else {
      insertIdx = target.kind === 'edge' && target.place === 'before' ? Math.min(...idxs) : Math.max(...idxs) + 1
    }
  }

  rest.splice(clampIndex(insertIdx, rest.length), 0, ...members)
  return contiguousDisplay(rest, groups).reverse()
}

/** 通过菜单/下拉设置图层所属分组（groupId 为 undefined 表示移出分组回到顶层）。 */
export function moveLayerToGroupOrder(
  descriptors: GeoLayerDescriptor[],
  groups: LayerGroupMeta[],
  layerId: string,
  targetGroupId: string | undefined,
): GeoLayerDescriptor[] {
  const item = descriptors.find(candidate => candidate.id === layerId)
  if (!item) return descriptors
  const nextGid = targetGroupId && groups.some(group => group.id === targetGroupId) ? targetGroupId : undefined
  const currentGid = groupIdOf(item, groups)
  if (currentGid === nextGid) return descriptors
  if (nextGid) return applyLayerDrop(descriptors, groups, layerId, { kind: 'group', id: nextGid })
  if (currentGid) return applyLayerDrop(descriptors, groups, layerId, { kind: 'edge', id: currentGid, place: 'after' })
  return descriptors
}

export function dissolveGroupOrder(
  descriptors: GeoLayerDescriptor[],
  groupId: string,
): GeoLayerDescriptor[] {
  return descriptors.map(item => (item.groupId === groupId ? withGroupId(item, undefined) : item))
}

/** 计算不与现有图层组重名的组标题（重名时依次追加 ` 2`、` 3`…）。 */
export function uniqueLayerGroupTitle(base: string, groups: LayerGroupMeta[]): string {
  const used = new Set(groups.map(group => group.title))
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base} ${index}`)) index += 1
  return `${base} ${index}`
}

export interface ServiceGroupBatchOptions {
  /** 已加载图层（底层在前），用于指纹去重与计算剩余容量。 */
  existing: GeoLayerDescriptor[]
  /** 已有图层组，用于新组标题去重。 */
  existingGroups: LayerGroupMeta[]
  /** 新组基础标题（为空时回退「服务图层组」）。 */
  baseTitle: string
  /** 生成新图层组 id。 */
  createGroupId: () => string
  /** 图层去重指纹函数（避免 layerGroups 反向依赖指纹模块）。 */
  fingerprintOf: (item: GeoLayerDescriptor) => string
  /** 图层总数硬上限，默认 200。 */
  maxLayers?: number
}

export interface ServiceGroupBatch {
  /** 实际新增 ≥ 2 个图层时为新服务组元信息；否则为 null（不建单人组/空组）。 */
  group: LayerGroupMeta | null
  /** 去重且受容量截断后实际可追加的图层；建组时已写入新组 groupId，不建组时 groupId 为 undefined。 */
  items: GeoLayerDescriptor[]
}

/**
 * 为多图层服务（FeatureServer 根地址、WMS/WMTS 多选、FileGDB 多选等）准备追加批次：
 * - 先按 fingerprintOf 与 existing 去重并做批内去重，再按 maxLayers 剩余容量截断；
 * - 实际新增 ≥ 2 个时构造新组 meta（expanded: true，组名唯一）并给每个成员打上 groupId；
 * - 实际新增 0 或 1 个时不建组，原样返回可追加项。
 */
export function prepareServiceGroupBatch(
  incoming: GeoLayerDescriptor[],
  options: ServiceGroupBatchOptions,
): ServiceGroupBatch {
  const maxLayers = options.maxLayers ?? 200
  const room = Math.max(0, maxLayers - options.existing.length)
  const seen = new Set(options.existing.map(options.fingerprintOf))
  const accepted: GeoLayerDescriptor[] = []
  for (const item of incoming) {
    if (accepted.length >= room) break
    const key = options.fingerprintOf(item)
    if (seen.has(key)) continue
    seen.add(key)
    accepted.push(item)
  }

  if (accepted.length < 2) {
    return { group: null, items: accepted.map(item => withGroupId(item, undefined)) }
  }

  const baseTitle = options.baseTitle.trim() || '服务图层组'
  const group: LayerGroupMeta = {
    id: options.createGroupId(),
    title: uniqueLayerGroupTitle(baseTitle, options.existingGroups),
    expanded: true,
  }
  return {
    group,
    items: accepted.map(item => withGroupId(item, group.id)),
  }
}
