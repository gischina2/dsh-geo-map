/**
 * 用户图层组单元测试：
 * 1) layerGroups.ts 纯逻辑：分块构建（绘制顺序、空组置顶、孤儿 groupId 回退未分组、成员连续块）、
 *    图层拖入/拖出/跨组落点、整组拖拽块重排（无嵌套、不破坏内部顺序）、菜单移动、解散分组与组显隐聚合；
 * 2) MapPanel / styles.ts 静态接线契约。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = `${Date.now()}-${process.pid}`
const tmpDir = path.join(root, 'test', `.tmp-layer-groups-${stamp}`)
fs.mkdirSync(tmpDir, { recursive: true })

function layer(id, groupId, visible = true) {
  return {
    version: 1,
    id,
    title: id,
    sourceType: 'geojson',
    ref: { kind: 'dataUri', dataUri: `data:text/plain,${id}` },
    visible,
    ...(groupId ? { groupId } : {}),
  }
}

try {
  const outfile = path.join(tmpDir, 'layerGroups.cjs')
  await build({
    entryPoints: [path.join(root, 'src/client/panel/layerGroups.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'silent',
  })
  const fingerprintOutfile = path.join(tmpDir, 'layerFingerprint.cjs')
  await build({
    entryPoints: [path.join(root, 'src/client/panel/layerFingerprint.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: fingerprintOutfile,
    logLevel: 'silent',
  })
  const { fingerprintOf, withSource } = require(fingerprintOutfile)
  const mod = require(outfile)
  const {
    groupIdOf,
    sameDropTarget,
    groupVisibilityState,
    contiguousDisplay,
    buildLayerGroupBlocks,
    applyLayerDrop,
    applyGroupDrop,
    moveLayerToGroupOrder,
    dissolveGroupOrder,
    uniqueLayerGroupTitle,
    prepareServiceGroupBatch,
  } = mod

  // ---------- 1. 分块构建与显隐聚合 ----------
  {
    const groups = [
      { id: 'g1', title: '道路组', expanded: true },
      { id: 'gEmpty', title: '空组', expanded: true },
      { id: 'g2', title: '折叠组', expanded: false },
    ]
    // descriptors 底层在前：[L0, B(g1), U1, A(g1), C(g2)] → 绘制显示（上层在前）预期：
    // 空组置顶 → g1(A,B 连续) → C(g2) → U1 → L0（L0 位于 g1 原位置之上? 按首见顺序）
    const descriptors = [
      layer('L0'),
      layer('B', 'g1'),
      layer('U1'),
      layer('A', 'g1'),
      layer('C', 'g2'),
      layer('O', 'g-missing'), // 孤儿 groupId → 视为未分组
    ]
    const blocks = buildLayerGroupBlocks(descriptors, groups)
    const summary = blocks.map(b =>
      b.type === 'layer' ? `L:${b.item.id}` : `G:${b.group.id}(${b.items.map(i => i.id).join(',')})`,
    )
    // display = reverse = [O, C(g2), A(g1), U1, B(g1), L0]；空组置顶；O 未分组 → C → g1(A,B 连续) → U1 → L0
    assert.deepEqual(summary, ['G:gEmpty()', 'L:O', 'G:g2(C)', 'G:g1(A,B)', 'L:U1', 'L:L0'], `分块结构异常: ${summary.join(' | ')}`)

    // 所有 groupId 合法的成员在各组块中连续且不重复
    const inGroups = blocks.filter(b => b.type === 'group').flatMap(b => b.items.map(i => i.id))
    assert.equal(new Set(inGroups).size, inGroups.length)
    assert.ok(groupIdOf(descriptors[5], groups) === undefined)
    assert.ok(groupIdOf(descriptors[1], groups) === 'g1')

    // contiguousDisplay：保留组首位置，其余成员按序紧跟
    const contig = contiguousDisplay([layer('A', 'g1'), layer('X'), layer('B', 'g1')], groups).map(i => i.id)
    assert.deepEqual(contig, ['A', 'B', 'X'])

    // 显隐状态聚合
    assert.equal(groupVisibilityState([], new Set()), 'all')
    assert.equal(groupVisibilityState([layer('a'), layer('b')], new Set()), 'all')
    assert.equal(groupVisibilityState([layer('a'), layer('b')], new Set(['a'])), 'mixed')
    assert.equal(groupVisibilityState([layer('a'), layer('b')], new Set(['a', 'b'])), 'none')

    // 落点相等比较（避免拖拽时重复 setState）
    assert.ok(sameDropTarget({ kind: 'row', id: 'a', place: 'before' }, { kind: 'row', id: 'a', place: 'before' }))
    assert.ok(!sameDropTarget({ kind: 'row', id: 'a', place: 'before' }, { kind: 'row', id: 'a', place: 'after' }))
    assert.ok(!sameDropTarget({ kind: 'group', id: 'a' }, { kind: 'edge', id: 'a', place: 'after' }))
    console.log('PASS: 图层组分块构建、孤儿 groupId 回退、空组置顶与显隐状态聚合正确')
  }

  // ---------- 2. 单个图层拖拽落点 ----------
  {
    const groups = [
      { id: 'g1', title: 'G1', expanded: true },
      { id: 'g2', title: 'G2', expanded: true },
    ]
    // 底层在前：[u0, a(g1), b(g1), u1] → 上层在前 display = [u1, b(g1), a(g1), u0]
    const base = [layer('u0'), layer('a', 'g1'), layer('b', 'g1'), layer('u1')]

    // 拖 u1 到已有成员 c 的组 G2 → u1 追加到组内显示末尾（紧跟 c 之后），且组块连续
    const intoG2 = applyLayerDrop([...base, layer('c', 'g2')], groups, 'u1', { kind: 'group', id: 'g2' })
    const intoG2Display = [...intoG2].reverse()
    assert.equal(intoG2Display[0].id, 'c')
    assert.equal(intoG2Display[0].groupId, 'g2')
    assert.equal(intoG2Display[1].id, 'u1')
    assert.equal(intoG2Display[1].groupId, 'g2')

    // 拖入空组 G3（注意 base 中 G2 本身也是空组，会排在顶部空组区）→ G3 块含唯一成员 u1 且位置不变
    const groupsWithEmpty = [...groups, { id: 'g3', title: 'G3', expanded: true }]
    const intoRealEmpty = applyLayerDrop(base, groupsWithEmpty, 'u1', { kind: 'group', id: 'g3' })
    const blocksEmpty = buildLayerGroupBlocks(intoRealEmpty, groupsWithEmpty)
    const g3Block = blocksEmpty.find(b => b.type === 'group' && b.group.id === 'g3')
    assert.ok(g3Block && g3Block.type === 'group')
    assert.deepEqual(g3Block.items.map(i => i.id), ['u1'])
    assert.equal(g3Block.items[0].groupId, 'g3')

    // 拖 u1 落到组内成员 b 的 row-after（下 25%）→ 继承 g1，紧跟 b 之后
    const rowAfter = applyLayerDrop(base, groups, 'u1', { kind: 'row', id: 'b', place: 'after' })
    const rowAfterDisplay = [...rowAfter].reverse().map(d => `${d.id}:${d.groupId ?? '-'}`)
    assert.deepEqual(rowAfterDisplay, ['b:g1', 'u1:g1', 'a:g1', 'u0:-'])

    // 拖 g1 内成员 a 到组外边缘 edge-after g1 → 移出分组并落在 g1 成员块下方（display 中 maxIdx+1）
    const edgeOut = applyLayerDrop(base, groups, 'a', { kind: 'edge', id: 'g1', place: 'after' })
    const edgeOutDisplay = [...edgeOut].reverse().map(d => `${d.id}:${d.groupId ?? '-'}`)
    assert.deepEqual(edgeOutDisplay, ['u1:-', 'b:g1', 'a:-', 'u0:-'])

    // 拖 g1 内成员 b 到未分组 u0 的 row-before → 变为未分组并紧邻 u0 上方（display 中 u0 之前）
    const toRootRow = applyLayerDrop(base, groups, 'b', { kind: 'row', id: 'u0', place: 'before' })
    const toRootDisplay = [...toRootRow].reverse().map(d => `${d.id}:${d.groupId ?? '-'}`)
    assert.deepEqual(toRootDisplay, ['u1:-', 'a:g1', 'b:-', 'u0:-'])

    // 自拖自放 / 不存在图层 → 原引用返回
    assert.equal(applyLayerDrop(base, groups, 'a', { kind: 'row', id: 'a', place: 'before' }), base)
    assert.equal(applyLayerDrop(base, groups, 'not-exist', { kind: 'group', id: 'g1' }), base)
    assert.equal(applyLayerDrop(base, groups, 'u1', { kind: 'group', id: 'no-group' }), base)
    console.log('PASS: 单个图层跨组/入组/移出分组拖拽排序与成员连续块保持正确')
  }

  // ---------- 3. 整组拖拽重排（组块整体移动、不嵌套） ----------
  {
    const groups = [
      { id: 'g1', title: 'G1', expanded: true },
      { id: 'g2', title: 'G2', expanded: true },
    ]
    // 底层在前：[u0, g1a(g1), g1b(g1), u1, g2a(g2)] → display = [g2a, u1, g1b, g1a, u0]
    const base = [layer('u0'), layer('g1a', 'g1'), layer('g1b', 'g1'), layer('u1'), layer('g2a', 'g2')]

    // 把 G2 移到 G1 前面（edge-before g1）→ 原顺序 [g2a, u1, g1] 变为 [u1, g2a, g1]
    const moved = applyGroupDrop(base, groups, 'g2', { kind: 'edge', id: 'g1', place: 'before' })
    const disp = [...moved].reverse().map(d => `${d.id}:${d.groupId ?? '-'}`)
    assert.deepEqual(disp, ['u1:-', 'g2a:g2', 'g1b:g1', 'g1a:g1', 'u0:-'])

    // G1 拖到未分组行 u1 之前（row-before u1）→ G1 整块放到 u1 所在位置之前，且内部顺序 b 仍在 a 之上
    const beforeRow = applyGroupDrop(base, groups, 'g1', { kind: 'row', id: 'u1', place: 'before' })
    const disp2 = [...beforeRow].reverse().map(d => `${d.id}:${d.groupId ?? '-'}`)
    assert.deepEqual(disp2, ['g2a:g2', 'g1b:g1', 'g1a:g1', 'u1:-', 'u0:-'])

    // 组拖到另一组标题中部（kind: group）→ 同级放在目标组之后，不嵌套
    const sibling = applyGroupDrop(base, groups, 'g1', { kind: 'group', id: 'g2' })
    assert.ok(sibling.filter(d => d.groupId === 'g2').every(d => d.id === 'g2a'))
    assert.ok(sibling.filter(d => d.groupId === 'g1').length === 2)
    const disp3 = [...sibling].reverse().map(d => `${d.id}:${d.groupId ?? '-'}`)
    assert.deepEqual(disp3, ['g2a:g2', 'g1b:g1', 'g1a:g1', 'u1:-', 'u0:-'])

    // 拖到自身 / 自身成员行 → 原引用不移动
    assert.equal(applyGroupDrop(base, groups, 'g1', { kind: 'group', id: 'g1' }), base)
    assert.equal(applyGroupDrop(base, groups, 'g1', { kind: 'row', id: 'g1a', place: 'after' }), base)
    console.log('PASS: 整组拖拽块移动、成员顺序保持与禁止自嵌套正确')
  }

  // ---------- 4. 菜单移动与解散分组 ----------
  {
    const groups = [{ id: 'g1', title: 'G1', expanded: true }]
    const base = [layer('u0'), layer('a', 'g1'), layer('b', 'g1')]
    assert.equal(moveLayerToGroupOrder(base, groups, 'a', 'g1'), base, '目标组与当前组一致时不触发重排')
    const out = moveLayerToGroupOrder(base, groups, 'a', undefined)
    assert.ok(out.every(d => d.groupId === undefined || d.id === 'b'))
    assert.equal(out.find(d => d.id === 'a').groupId, undefined)
    const into = moveLayerToGroupOrder(base, groups, 'u0', 'g1')
    assert.equal(into.find(d => d.id === 'u0').groupId, 'g1')
    const dissolved = dissolveGroupOrder(base, 'g1')
    assert.ok(dissolved.every(d => d.groupId === undefined))
    console.log('PASS: 菜单移动图层入组/出组与解散分组正确')
  }

  // ---------- 5. MapPanel / CSS / 持久化接线契约 ----------
  {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const css = fs.readFileSync(path.join(root, 'src/client/panel/styles.ts'), 'utf8')
    for (const marker of [
      'createLayerGroup',
      "'aria-label': '新建图层组'",
      'renderLayerGroupBlock',
      'renderGroupMenu()',
      "'解散分组'",
      "'重命名分组'",
      "'删除分组及图层'",
      'buildLayerGroupBlocks(descriptors, layerGroups)',
      'applyLayerDrop(current, layerGroupsRef.current, layerId, target)',
      'applyGroupDrop(current, layerGroupsRef.current, groupId, target)',
      "setGroupMembersVisible(group.id, vis !== 'all')",
      '.saveLayers(descriptors, currentSessionId(), layerGroups)',
    ]) {
      assert.ok(mp.includes(marker), `MapPanel 缺少图层组接线: ${marker}`)
    }
    for (const rule of [
      '.dsh-geo-group-block{',
      '.dsh-geo-group-row{',
      '.dsh-geo-group-chevron.is-expanded{transform:rotate(90deg)}',
      '.dsh-geo-group-row:hover .dsh-geo-eye',
      '.dsh-geo-eye.is-mixed{',
      '.dsh-geo-group-add-btn{',
    ]) {
      assert.ok(css.includes(rule), `styles.ts 缺少样式规则: ${rule}`)
    }
    // 图层 ··· 菜单不再提供图层组分配控件，入组/出组仅通过拖拽（applyLayerDrop）完成
    const groupMenuStart = mp.indexOf('const renderGroupMenu = ')
    const groupMenuEnd = mp.indexOf('const renderLayerPanel = ', groupMenuStart)
    const groupMenuSrc = mp.slice(groupMenuStart, groupMenuEnd)
    for (const removedItem of ["entry('全部显示'", "entry('全部隐藏'"]) {
      assert.ok(!groupMenuSrc.includes(removedItem), `组 ··· 菜单不应再包含显隐项: ${removedItem}`)
    }
    assert.equal((groupMenuSrc.match(/entry\(/g) || []).length, 3, '组 ··· 菜单应只剩 3 个菜单项（含 createElement 外 entry 调用）')
    for (const removed of [
      "'aria-label': '所属图层组'",
      "'移出分组'",
      '新建图层组并移入',
      'dsh-geo-menu-group-row',
      'reloadLayer',
    ]) {
      assert.ok(!mp.includes(removed), `图层菜单不应再包含分配/刷新控件: ${removed}`)
    }
    assert.ok(
      mp.includes('applyLayerDrop(current, layerGroupsRef.current, layerId, target)'),
      '拖拽入组/出组代码路径 applyLayerDrop 应保留',
    )
    for (const removedRule of [
      '.dsh-geo-menu-group-row{',
      '.dsh-geo-menu-group-label{',
      '.dsh-geo-menu-group-select{',
      '.dsh-geo-menu-group-new{',
    ]) {
      assert.ok(!css.includes(removedRule), `styles.ts 不应残留菜单分组样式: ${removedRule}`)
    }
    // 持久化类型与 host 端点已支持 groups 字段
    const hostRoutes = fs.readFileSync(path.join(root, 'src/host/routes.ts'), 'utf8')
    assert.ok(hostRoutes.includes('deps.layerStore.readGroups') && hostRoutes.includes('deps.layerStore.save(body.layers, body.session, body.groups)'))
    // 自动服务建组接线：走统一批次入口且不触发重命名输入态
    for (const marker of [
      'prepareServiceGroupBatch',
      'appendServiceGroupBatch(',
      'createGroupId: newGroupId',
      'appendServiceGroupBatch(expandFeatureServerDescriptors(descriptor, layers), baseTitle)',
      'serviceGroupName(descriptor).trim()',
    ]) {
      assert.ok(mp.includes(marker), `MapPanel 缺少服务自动建组接线: ${marker}`)
    }
    const helperMatch = mp.match(/function appendServiceGroupBatch\([\s\S]*?\n  \}\r?\n/)
    assert.ok(helperMatch, '应定义 appendServiceGroupBatch 辅助函数')
    assert.ok(!helperMatch[0].includes('setRenamingGroup'), '自动建组不得进入重命名态')
    console.log('PASS: MapPanel / styles.ts / host 图层组接线契约完整')
  }

  // ---------- 6. 多图层服务自动建组纯逻辑（prepareServiceGroupBatch） ----------
  {
    const fsUrl = 'https://www.geosceneonline.cn/server/rest/services/Hosted/%E5%85%A8%E5%9B%BD%E8%8C%83%E5%9B%B42019%E5%B9%B4%E5%AD%A6%E6%A0%A1POI%E6%95%B0%E6%8D%AE/FeatureServer'
    const segments = new URL(fsUrl).pathname.split('/').filter(Boolean)
    const serviceIdx = segments.findIndex(s => s.toLowerCase() === 'featureserver')
    const extractedServiceName = decodeURIComponent(segments[serviceIdx - 1])
    assert.equal(extractedServiceName, '全国范围2019年学校POI数据')

    let idSeq = 0
    const nextGid = () => `auto-g-${++idSeq}`
    const featureChild = (url, layerId, name, extra = {}) => ({
      ...layer(`${url}#${layerId}`, undefined),
      sourceType: 'featureserver',
      ref: { kind: 'url', url },
      title: name,
      arcgis: { layerId },
      ...extra,
    })

    // 6.1 中文 FeatureServer 根地址多子图层：建组、全部 groupId 正确、底层顺序连续、组块展示正确
    const incoming = [
      featureChild(fsUrl, 0, '小学'),
      featureChild(fsUrl, 1, '中学'),
      featureChild(fsUrl, 2, '高校'),
    ]
    const batch = prepareServiceGroupBatch(incoming, {
      existing: [layer('top-u0'), layer('bottom-b0')],
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.ok(batch.group, '3 个子图层应自动建组')
    assert.equal(batch.group.title, '全国范围2019年学校POI数据')
    assert.equal(batch.group.expanded, true)
    assert.equal(batch.items.length, 3)
    assert.ok(batch.items.every(item => item.groupId === batch.group.id), '所有成员 groupId 应指向新组')
    assert.deepEqual(batch.items.map(i => i.arcgis.layerId), [0, 1, 2], '保持传入子图层顺序')

    // 模拟 appendDescriptors 底层在前 push 追加：组成员在 descriptors 中连续相邻
    const existingBefore = [layer('top-u0'), layer('bottom-b0')]
    const merged = [...existingBefore, ...batch.items]
    const groupIdxs = merged.map((d, i) => (d.groupId === batch.group.id ? i : -1)).filter(i => i >= 0)
    assert.deepEqual(groupIdxs, [2, 3, 4], '成员在 descriptors 中连续相邻')
    const groups = [batch.group]
    const blocks = buildLayerGroupBlocks(merged, groups)
    assert.equal(blocks.length, 3, '未分组两项 + 一个组块')
    const gBlock = blocks.find(b => b.type === 'group' && b.group.id === batch.group.id)
    assert.ok(gBlock && gBlock.type === 'group')
    assert.deepEqual(gBlock.items.map(i => i.title), ['高校', '中学', '小学'], '展示块上层在前且仅一个组块')
    assert.ok(contiguousDisplay([...merged].reverse(), groups).length === merged.length)
    console.log('PASS: 中文 FeatureServer 根地址子图层自动建组、连续相邻与组块展示正确')

    // 6.2 去重后仅剩 1 个不建组；0 个（全部已加载）不建组也不报错
    const partialExisting = [featureChild(fsUrl, 0, '小学')]
    const onlyOne = prepareServiceGroupBatch(incoming, {
      existing: partialExisting,
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    // incoming 有 3 个不同 layerId，existing 排除 1 个后仍剩 2 个 → 建组
    assert.ok(onlyOne.group !== null, '剩余 2 个新子图层应建组')

    const oneNewOnly = prepareServiceGroupBatch([incoming[0], incoming[1]], {
      existing: partialExisting,
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.equal(oneNewOnly.group, null, '实际仅新增 1 个图层时不建组')
    assert.equal(oneNewOnly.items.length, 1)
    assert.equal(oneNewOnly.items[0].arcgis.layerId, 1)
    assert.equal(oneNewOnly.items[0].groupId, undefined, '不建组时成员不带 groupId')

    const zeroNew = prepareServiceGroupBatch(incoming, {
      existing: incoming.map(d => ({ ...d, groupId: undefined })),
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.equal(zeroNew.group, null, '全部重复时不建空组')
    assert.deepEqual(zeroNew.items, [], '0 个新增时返回空数组')

    const singlePick = prepareServiceGroupBatch([incoming[2]], {
      existing: [],
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.equal(singlePick.group, null, '单选 1 个图层不建组')
    assert.equal(singlePick.items.length, 1)
    console.log('PASS: 去重后仅 1 个 / 0 个 / 单选场景均不建组且不误报')

    // 6.3 批内重复：指纹相同的重复项只算一次，不建多余组也不重复入组
    const withBatchDup = prepareServiceGroupBatch([incoming[0], incoming[0], incoming[1]], {
      existing: [],
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.ok(withBatchDup.group !== null, '去重后 2 个不同子图层仍应建组')
    assert.equal(withBatchDup.items.length, 2, '批内重复项被剔除')
    const dupToOne = prepareServiceGroupBatch([incoming[0], incoming[0], incoming[0]], {
      existing: [],
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.equal(dupToOne.group, null, '批内全是重复项去重后仅 1 个，不建组')
    assert.equal(dupToOne.items.length, 1)
    console.log('PASS: 批内重复去重正确，不建多余组')

    // 6.4 多组并存时组名唯一（依次追加 2、3）
    const existingGroups = [
      { id: 'g-old-1', title: '全国范围2019年学校POI数据', expanded: true },
      { id: 'g-old-2', title: '全国范围2019年学校POI数据 2', expanded: false },
    ]
    assert.equal(uniqueLayerGroupTitle('全国范围2019年学校POI数据', existingGroups), '全国范围2019年学校POI数据 3')
    const secondBatch = prepareServiceGroupBatch(incoming, {
      existing: [],
      existingGroups,
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.equal(secondBatch.group.title, '全国范围2019年学校POI数据 3')
    assert.notEqual(secondBatch.group.id, 'g-old-1')
    assert.notEqual(secondBatch.group.id, 'g-old-2')
    console.log('PASS: 多组并存时自动组名唯一')

    // 6.5 200 上限截断与 FileGDB / WMS 子图层指纹区分
    const nearCap199 = Array.from({ length: 199 }, (_, i) => layer(`cap-${i}`))
    const cappedOne = prepareServiceGroupBatch(incoming, {
      existing: nearCap199,
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.equal(cappedOne.group, null, '199 上限余量仅 1 个，截断后不建组')
    assert.equal(cappedOne.items.length, 1)
    const nearCap198 = Array.from({ length: 198 }, (_, i) => layer(`cap-${i}`))
    const cappedTwo = prepareServiceGroupBatch(incoming, {
      existing: nearCap198,
      existingGroups: [],
      baseTitle: extractedServiceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.ok(cappedTwo.group !== null && cappedTwo.items.length === 2, '198 余量截断为 2 个时建组')

    const gdbBase = {
      ...layer('gdb-base'),
      sourceType: 'filegdb',
      ref: { kind: 'workspacePath', path: 'D:/data/示例.gdb' },
      metadata: { sourceName: '示例.gdb' },
    }
    const gdbItems = ['道路', '水系', '建筑'].map(name => ({
      ...gdbBase,
      title: name,
      filegdb: { layerName: name },
    }))
    const gdbBatch = prepareServiceGroupBatch(gdbItems, {
      existing: [],
      existingGroups: [],
      baseTitle: gdbBase.metadata.sourceName,
      createGroupId: nextGid,
      fingerprintOf,
    })
    assert.ok(gdbBatch.group !== null, 'FileGDB 同库不同 layerName 不被指纹误杀')
    assert.equal(gdbBatch.items.length, 3)
    assert.equal(gdbBatch.group.title, '示例.gdb')
    console.log('PASS: 200 上限截断与 FileGDB 多图层指纹去重正确')
  }

  // ---------- 7. QA 独立边界补充：与 appendDescriptors 内层语义一致性、脏 groupId 清洗、标题回退 ----------
  {
    const fsUrl = 'https://www.geosceneonline.cn/server/rest/services/Hosted/%E5%85%A8%E5%9B%BD%E8%8C%83%E5%9B%B42019%E5%B9%B4%E5%AD%A6%E6%A0%A1POI%E6%95%B0%E6%8D%AE/FeatureServer'
    const featureChild = (url, layerId, name, extra = {}) => ({
      ...layer(`${url}#${layerId}`, undefined),
      sourceType: 'featureserver',
      ref: { kind: 'url', url },
      title: name,
      arcgis: { layerId },
      ...extra,
    })
    const incoming = [featureChild(fsUrl, 0, 'POI_高等院校'), featureChild(fsUrl, 1, 'POI_中学'), featureChild(fsUrl, 2, 'POI_小学')]

    // 7.1 withSource 幂等性：内层重写 metadata.sourceFingerprint 后指纹不得改变
    const fpCases = [
      featureChild(fsUrl, 0, '小学', { metadata: { sourceFingerprint: 'stale-fp' } }),
      { ...layer('wms-a'), sourceType: 'wms', ref: { kind: 'url', url: 'https://example.com/wms' }, wms: { layers: ['a'] } },
      { ...layer('wmts-a'), sourceType: 'wmts', ref: { kind: 'url', url: 'https://example.com/wmts' }, wmts: { layer: 'L', tileMatrixSet: 'm' } },
      { ...layer('gdb-a'), sourceType: 'filegdb', ref: { kind: 'workspacePath', path: 'D:/data/a.gdb' }, filegdb: { layerName: '道路' } },
      { ...layer('gj-a'), metadata: { sourceFingerprint: 'custom-fp' } },
      { ...layer('xyz-a'), sourceType: 'xyz', ref: { kind: 'url', url: 'https://example.com/{z}/{x}/{y}' }, xyz: { tileScheme: 'tms' } },
    ]
    for (const raw of fpCases) {
      assert.equal(fingerprintOf(withSource(raw)), fingerprintOf(raw), `withSource 改变了指纹: ${raw.sourceType}`)
    }

    // 模拟 MapPanel.appendDescriptors 内层 setDescriptors 更新（与源码 2748-2788 行同语义）
    const innerAppend = (previous, incoming) => {
      const room = Math.max(0, 200 - previous.length)
      const limited = room > 0 ? incoming.slice(0, room) : []
      const seen = new Set(previous.map(fingerprintOf))
      const next = [...previous]
      for (const raw of limited) {
        const descriptor = withSource(raw)
        const fingerprint = fingerprintOf(descriptor)
        if (seen.has(fingerprint)) continue
        seen.add(fingerprint)
        next.push(descriptor)
      }
      return next
    }

    // 7.2 真实示例服务 4 子图层：顺序加载两次，第二次不建空组；部分已加载交叉去重正确
    const realKids = [
      [0, 'POI_高等院校'],
      [1, 'POI_中学'],
      [2, 'POI_小学'],
      [3, 'POI_幼儿园/托儿所'],
    ].map(([id, name]) => featureChild(fsUrl, id, name))
    let gidCounter = 0
    const mkId = () => `qa-g-${++gidCounter}`
    const opts = (existing, existingGroups = [], extra = {}) => ({
      existing,
      existingGroups,
      baseTitle: ' 全国范围2019年学校POI数据 ',
      createGroupId: mkId,
      fingerprintOf,
      ...extra,
    })

    const first = prepareServiceGroupBatch(realKids, opts([]))
    assert.ok(first.group && first.items.length === 4)
    assert.equal(first.group.title, '全国范围2019年学校POI数据')
    let current = innerAppend([], first.items)
    const groups1 = [first.group]
    assert.deepEqual(
      buildLayerGroupBlocks(current, groups1).filter(b => b.type === 'group').map(b => b.items.length),
      [4],
    )

    // 重复添加同一服务第二次：0 新增、无新组、无空组块
    const second = prepareServiceGroupBatch(realKids, opts(current, groups1))
    assert.equal(second.group, null)
    assert.equal(second.items.length, 0)
    const afterSecond = innerAppend(current, second.items)
    assert.equal(afterSecond.length, 4)
    assert.equal(buildLayerGroupBlocks(afterSecond, groups1).length, 1)

    // 已有 2 个分散成员时补加整服务：仅追加剩余 2 个并归入新组，不与旧成员混排
    const partial = prepareServiceGroupBatch(realKids, opts(current.slice(0, 2), groups1))
    assert.ok(partial.group && partial.items.length === 2)
    assert.deepEqual(partial.items.map(i => i.arcgis.layerId), [2, 3])
    assert.ok(partial.items.every(i => i.groupId === partial.group.id))

    // 7.3 incoming 自带脏 groupId：建组时强制替换为新组 id，不建组时清洗为 undefined
    const dirtyIncoming = incoming.map(d => ({ ...d, groupId: 'foreign-group-id' }))
    const dirtySolo = prepareServiceGroupBatch([dirtyIncoming[0], dirtyIncoming[0]], opts([], [], { baseTitle: '  ' }))
    assert.equal(dirtySolo.group, null, '批内去重后仅 1 个不建组')
    assert.equal(dirtySolo.items[0].groupId, undefined, '不建组时必须洗掉外来 groupId')
    const dirtyGroup = prepareServiceGroupBatch(dirtyIncoming, opts([], [], { baseTitle: '   ' }))
    assert.ok(dirtyGroup.group)
    assert.equal(dirtyGroup.group.title, '服务图层组', '纯空白 baseTitle 回退默认组名')
    assert.ok(dirtyGroup.items.every(i => i.groupId === dirtyGroup.group.id))

    // 7.4 容量与组名边界：room=0 不调用 createGroupId；maxLayers 自定义生效；组名空位复用
    let calledId = false
    const fullBatch = prepareServiceGroupBatch(incoming, opts(Array.from({ length: 5 }, (_, i) => layer(`u${i}`)), [], {
      maxLayers: 5,
      createGroupId: () => { calledId = true; return 'never' },
    }))
    assert.deepEqual(fullBatch, { group: null, items: [] })
    assert.equal(calledId, false, '容量已满时不应生成组 id')
    assert.equal(uniqueLayerGroupTitle('组A', [{ id: '1', title: '组A 2', expanded: true }]), '组A')

    // 7.5 多类型多批次顺序追加模拟：每次预判 items 数与实际内层追加数一致，不产生空组/单人自动组
    let simLayers = []
    let simGroups = []
    const serviceBatches = [
      { items: realKids, title: '学校POI' },
      { items: [incoming[0], incoming[2]], title: '学校POI补选' },
      {
        title: 'WMS服务',
        items: ['a', 'b', 'c'].map(n => ({
          ...layer('wms-' + n), sourceType: 'wms', ref: { kind: 'url', url: 'https://example.com/wms' }, wms: { layers: [n] },
        })),
      },
    ]
    for (const item of serviceBatches) {
      const beforeCount = simLayers.length
      const batch = prepareServiceGroupBatch(item.items, opts(simLayers, simGroups, { baseTitle: item.title }))
      const next = innerAppend(simLayers, batch.items)
      const appended = next.length - beforeCount
      assert.equal(appended, batch.items.length, '预判追加数与内层实际追加数必须一致')
      if (batch.group) {
        assert.ok(appended >= 2)
        simGroups = [batch.group, ...simGroups]
      } else {
        assert.ok(batch.items.every(i => i.groupId === undefined))
      }
      simLayers = next
      for (const block of buildLayerGroupBlocks(simLayers, simGroups)) {
        if (block.type === 'group') assert.ok(block.items.length >= 2, `出现空组或单人组: ${block.group.title}`)
      }
    }
    console.log('PASS: QA 独立补充边界（withSource 幂等、二次添加、脏 groupId 清洗、容量与多类型内层一致性）正确')
  }

  // ---------- 8. 边界修复回归：同 tick 连续调用 ref 同步、容量截断提示、host MAX_GROUPS=200 ----------
  {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const layersSrc = fs.readFileSync(path.join(root, 'src/host/layers.ts'), 'utf8')
    assert.ok(mp.includes('descriptorsRef.current = result'), 'setDescriptors updater 内应同步回写 descriptorsRef.current')
    assert.ok(mp.includes('descriptorsRef.current = mirrored'), 'appendDescriptors 后应同步推进 descriptorsRef 镜像')
    assert.ok(mp.includes('layerGroupsRef.current = nextGroups'), 'appendServiceGroupBatch 内应同步回写 layerGroupsRef.current')
    assert.ok(mp.includes('if (freshCount > room)'), '容量截断提示应以未截断去重新增数 freshCount > room 判断')
    assert.ok(layersSrc.includes('const MAX_GROUPS = 200'), 'host MAX_GROUPS 应调整为 200')

    // 8.1 纯函数 + 同步 ref 镜像模拟同一 tick 内连续两次调用（不触发 useEffect）
    const fsUrl = 'https://www.geosceneonline.cn/server/rest/services/Hosted/%E5%85%A8%E5%9B%BD/FeatureServer'
    const kids = [0, 1, 2, 3].map(id => ({
      ...layer(`fs-${id}`),
      sourceType: 'featureserver',
      ref: { kind: 'url', url: fsUrl },
      title: `子图层${id}`,
      arcgis: { layerId: id },
    }))
    let refLayers = []
    let refGroups = []
    let seq = 0
    const simAppendDescriptors = (incoming) => {
      const room = Math.max(0, 200 - refLayers.length)
      const limited = room > 0 ? incoming.slice(0, room) : []
      if (limited.length === 0) return
      const mirrored = [...refLayers]
      const keys = new Set(mirrored.map(fingerprintOf))
      for (const item of limited) {
        const k = fingerprintOf(item)
        if (keys.has(k)) continue
        keys.add(k)
        mirrored.push(item)
      }
      refLayers = mirrored
    }
    const simAppendServiceGroupBatch = (incoming, baseTitle) => {
      const batch = prepareServiceGroupBatch(incoming, {
        existing: refLayers,
        existingGroups: refGroups,
        baseTitle,
        createGroupId: () => `sync-g-${++seq}`,
        fingerprintOf,
      })
      simAppendDescriptors(batch.items)
      if (batch.group) refGroups = [batch.group, ...refGroups]
      return batch
    }
    const firstSync = simAppendServiceGroupBatch(kids, '全国范围2019年学校POI数据')
    const secondSync = simAppendServiceGroupBatch(kids, '全国范围2019年学校POI数据')
    assert.ok(firstSync.group && firstSync.items.length === 4)
    assert.equal(secondSync.group, null, '同一 tick 第二次调用同一服务不得再建组')
    assert.equal(secondSync.items.length, 0, '同一 tick 第二次调用同一服务 0 新增')
    assert.equal(refLayers.length, 4)
    assert.equal(refGroups.length, 1, '只产生 1 个图层组，无同名重复组/空组')
    // 第三次调用另一批不同子图层：组名因 layerGroupsRef 已同步而不冲突（不同服务名场景亦验证连续）
    const kidsB = [4, 5].map(id => ({
      ...kids[0], id: `fs-${id}`, title: `子图层${id}`, arcgis: { layerId: id },
    }))
    const thirdSync = simAppendServiceGroupBatch(kidsB, '全国范围2019年学校POI数据')
    assert.ok(thirdSync.group && thirdSync.group.title === '全国范围2019年学校POI数据 2')
    assert.equal(refGroups.length, 2)
    console.log('PASS: 同一 tick 连续同步调用批次 ref 即时同步（第二次 0 新增 0 新组）')

    // 8.2 容量截断与去重减少的区分：仅容量截断时满足 freshCount > room
    const nearCap = Array.from({ length: 198 }, (_, i) => layer(`capx-${i}`))
    const four = kids.slice(0, 4)
    const room = 200 - nearCap.length
    const seen = new Set(nearCap.map(fingerprintOf))
    let freshCount = 0
    for (const item of four) {
      const k = fingerprintOf(item)
      if (!seen.has(k)) { seen.add(k); freshCount += 1 }
    }
    const cappedBatch = prepareServiceGroupBatch(four, {
      existing: nearCap, existingGroups: [], baseTitle: '服务', createGroupId: () => 'cap-g', fingerprintOf,
    })
    assert.equal(freshCount, 4)
    assert.equal(cappedBatch.items.length, 2)
    assert.ok(freshCount > room, 'freshCount(4) > room(2) 应触发上限提示')
    // 仅去重导致 incoming.length > items.length 时，freshCount 不超过 room，不应误报上限
    const existingDup = [kids[0], layer('other-1')]
    const roomDup = 200 - existingDup.length
    const dedupBatch = prepareServiceGroupBatch(kids, {
      existing: existingDup, existingGroups: [], baseTitle: '服务', createGroupId: () => 'dedup-g', fingerprintOf,
    })
    assert.equal(dedupBatch.items.length, 3)
    assert.ok(!(dedupBatch.items.length + 1 > roomDup), '纯去重减少不触发容量超限提示')
    console.log('PASS: 容量截断提示条件区分（容量超限触发 / 纯去重不误报）')

    // 8.3 host LayerStore 实测：超过旧上限 50 的 120 个组可完整保存并读回，250 个组裁剪到 200
    const layersOutfile = path.join(tmpDir, 'layers.cjs')
    await build({
      entryPoints: [path.join(root, 'src/host/layers.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: layersOutfile,
      logLevel: 'silent',
    })
    const { LayerStore } = require(layersOutfile)
    const store = new LayerStore(path.join(tmpDir, 'host-layers.json'))
    const mkGroups = n => Array.from({ length: n }, (_, i) => ({ id: `hg-${i}`, title: `组${i}`, expanded: true }))
    await store.save([], 'max-groups-check', mkGroups(120))
    const saved120 = await store.readGroups('max-groups-check')
    assert.equal(saved120.length, 120, `120 个组不应被 50 上限截断（实际 ${saved120.length}）`)
    await store.save([], 'max-groups-cap', mkGroups(250))
    const saved250 = await store.readGroups('max-groups-cap')
    assert.equal(saved250.length, 200, '组上限 200 生效（250 裁剪为 200）')
    console.log('PASS: host LayerStore MAX_GROUPS=200（120 全保留、250 裁剪到 200）')
  }

  console.log('LAYER GROUPS TEST PASSED')
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
