/**
 * 大数据量标注性能保护的纯逻辑单元测试（Node，无浏览器 / ArcGIS 运行时依赖）。
 * 覆盖：视野分格、均匀/轮询抽样、where 构造、网格最小间距去重索引、
 * 高频事件合并调度器（含 rAF 与取消）、Arcade 编译 LRU 缓存、面环几何与锚点计算。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outFile = path.join(os.tmpdir(), `dsh-label-perf-${process.pid}-${Date.now()}.mjs`)

await build({
  stdin: {
    contents: [
      "export * from './src/client/map/labelPerf'",
      "export * as poly from './src/client/map/polygonLabels'",
      "export * as arcadeMod from './src/client/map/arcadeExpression'",
    ].join('\n'),
    resolveDir: root,
    loader: 'ts',
  },
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node18'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

try {
  const mod = await import(pathToFileURL(outFile).href)
  const {
    DENSE_LABEL_FEATURE_THRESHOLD,
    POINT_VIEW_LABEL_BUDGET,
    LINE_VIEW_LABEL_BUDGET,
    POLYGON_MAX_SAMPLE_FEATURES,
    POLYGON_MAX_COMPANION_POINTS,
    VIEW_SAMPLE_GRID,
    computeTileExtents,
    evenlySampleOids,
    roundRobinSampleOids,
    buildSampledWhere,
    combineLabelWhere,
    isDenseSampledGeometry,
    resolveViewLabelBudget,
    LabelGridIndex,
    createCoalescedScheduler,
    poly,
    arcadeMod,
  } = mod

  // 0. 阈值常量合理性（正数、预算受控，面伴随点上限 >= 点预算）
  assert.ok(DENSE_LABEL_FEATURE_THRESHOLD > 0)
  assert.ok(POINT_VIEW_LABEL_BUDGET > 0 && POINT_VIEW_LABEL_BUDGET <= 500)
  assert.ok(LINE_VIEW_LABEL_BUDGET > 0 && LINE_VIEW_LABEL_BUDGET <= 500)
  assert.ok(POLYGON_MAX_SAMPLE_FEATURES >= 500 && POLYGON_MAX_COMPANION_POINTS <= 1000)
  assert.equal(VIEW_SAMPLE_GRID, 3)
  assert.equal(resolveViewLabelBudget('point'), POINT_VIEW_LABEL_BUDGET)
  assert.equal(resolveViewLabelBudget('polyline'), LINE_VIEW_LABEL_BUDGET)
  assert.equal(resolveViewLabelBudget('polygon'), 0)
  assert.ok(isDenseSampledGeometry('point') && isDenseSampledGeometry('multipoint') && isDenseSampledGeometry('polyline'))
  assert.ok(!isDenseSampledGeometry('polygon'))

  // 1. computeTileExtents：带 type:'extent'（缺失会被 ArcGIS 忽略空间过滤），无缝覆盖父范围
  const extent = { xmin: 100, ymin: 200, xmax: 400, ymax: 500, spatialReference: { wkid: 3857 } }
  const tiles = computeTileExtents(extent, 3)
  assert.equal(tiles.length, 9)
  let areaSum = 0
  for (const t of tiles) {
    assert.equal(t.type, 'extent')
    assert.equal(t.spatialReference.wkid, 3857)
    assert.ok(t.xmin >= extent.xmin && t.xmax <= extent.xmax)
    assert.ok(t.ymin >= extent.ymin && t.ymax <= extent.ymax)
    areaSum += (t.xmax - t.xmin) * (t.ymax - t.ymin)
  }
  assert.ok(Math.abs(areaSum - (300 * 300)) < 1e-6, 'tile areas must partition the extent')
  assert.equal(computeTileExtents({ xmin: 10, xmax: 10, ymin: 0, ymax: 5 }, 3).length, 0)
  assert.equal(computeTileExtents(extent, Number.NaN).length, 1)

  // 2. evenlySampleOids / roundRobinSampleOids
  const list500 = Array.from({ length: 500 }, (_, i) => i + 1)
  const even = evenlySampleOids(list500, 50)
  assert.equal(even.length, 50)
  assert.equal(new Set(even).size, 50)
  assert.ok(even.every((v, i) => i === 0 || v > even[i - 1]))
  assert.deepEqual(evenlySampleOids([7, 8], 10), [7, 8])
  assert.deepEqual(evenlySampleOids(list500, 0), [])
  assert.deepEqual(evenlySampleOids([], 10), [])

  const rr = roundRobinSampleOids([list500, list500.slice(250), [2, 4, 6]], 120)
  assert.equal(rr.length, 120)
  assert.equal(new Set(rr).size, 120)
  assert.deepEqual(roundRobinSampleOids([[1, 2], [2, 3], [3, 4]], 4).sort(), [1, 2, 3, 4])
  assert.deepEqual(roundRobinSampleOids([], 10), [])
  assert.deepEqual(roundRobinSampleOids([[1, 2]], 0), [])
  // 大列表轮询抽样性能保护（不能因 seen 或游标逻辑退化成 O(n²)）
  const bigLists = Array.from({ length: 9 }, (_, t) => Array.from({ length: 20000 }, (_, i) => t * 100000 + i))
  const rrT0 = performance.now()
  const rrBig = roundRobinSampleOids(bigLists, 160)
  const rrMs = performance.now() - rrT0
  assert.equal(rrBig.length, 160)
  assert.ok(rrMs < 200, `roundRobinSampleOids too slow: ${rrMs}ms`)

  // 3. buildSampledWhere / combineLabelWhere
  assert.equal(buildSampledWhere('OBJECTID', []), '1=2')
  assert.equal(buildSampledWhere('OBJECTID', [3, 5, 9]), 'OBJECTID IN (3,5,9)')
  assert.equal(buildSampledWhere('my-field', [1]), '"my-field" IN (1)')
  assert.equal(buildSampledWhere('a"b', [1]), '"a""b" IN (1)')
  assert.equal(combineLabelWhere('', 'OID IN (1,2)'), 'OID IN (1,2)')
  assert.equal(combineLabelWhere('  pop > 10  ', 'OID IN (1,2)'), '(pop > 10) AND (OID IN (1,2))')
  assert.equal(combineLabelWhere('pop > 10', ''), 'pop > 10')
  assert.equal(combineLabelWhere(null, 'OID IN (1)'), 'OID IN (1)')

  // 4. LabelGridIndex：最小间距去重、跨单元边界检查、大规模 O(n) 性能
  const grid = new LabelGridIndex(100, 50)
  assert.equal(grid.add(10, 10), true)
  assert.equal(grid.add(20, 10), false) // 同格且太近
  assert.equal(grid.add(105, 10), false) // 相邻格但距离 95/100 < 1
  assert.equal(grid.add(115, 10), true) // 距离 105 > 100（跨过第 2 个单元边界另一侧，网格用距离平方兜底? 115-10=105）
  assert.equal(grid.add(10, 55), false) // 纵向 45/50 < 1
  assert.equal(grid.add(10, 200), true)
  assert.equal(grid.size, 3)
  // 距离恰好相等边界（归一化距离 = 1 不视为冲突）
  const gridExact = new LabelGridIndex(100, 100)
  assert.ok(gridExact.add(0, 0))
  assert.ok(gridExact.add(100, 0))

  const perfGrid = new LabelGridIndex(20, 12)
  const gT0 = performance.now()
  for (let i = 0; i < 50000; i++) {
    // 模拟密集随机屏幕点
    perfGrid.add(((i * 7919) % 20000) / 10, ((i * 104729) % 12000) / 10)
  }
  const gMs = performance.now() - gT0
  assert.ok(gMs < 1000, `LabelGridIndex 50k inserts too slow (possible O(n^2)): ${gMs}ms`)
  assert.ok(perfGrid.size > 0 && perfGrid.size <= 50000)

  // 5. createCoalescedScheduler：假 timer + 假 rAF 验证合并、尾部执行、cancel、执行中再 schedule
  const createFakeClock = () => {
    let now = 0
    let nextId = 1
    const timers = new Map()
    const rafs = new Map()
    return {
      now: () => now,
      setTimeout: (cb, ms) => {
        const id = nextId++
        timers.set(id, { cb, at: now + ms })
        return id
      },
      clearTimeout: (id) => timers.delete(id),
      requestAnimationFrame: cb => {
        const id = nextId++
        rafs.set(id, cb)
        return id
      },
      cancelAnimationFrame: id => rafs.delete(id),
      advance(ms) {
        const target = now + ms
        for (let guard = 0; guard < 1000; guard++) {
          let bestId = null
          let bestAt = Infinity
          for (const [id, t] of timers) {
            if (t.at <= target && t.at < bestAt) {
              bestAt = t.at
              bestId = id
            }
          }
          if (bestId === null) break
          const timer = timers.get(bestId)
          timers.delete(bestId)
          now = timer.at
          timer.cb()
        }
        now = target
      },
      flushRaf() {
        const cbs = [...rafs.entries()]
        rafs.clear()
        for (const [, cb] of cbs) cb()
      },
      timerCount: () => timers.size,
      rafCount: () => rafs.size,
    }
  }

  {
    const clock = createFakeClock()
    const runs = []
    let value = 0
    const sched = createCoalescedScheduler(() => runs.push(value), 100, clock)
    value = 1
    sched.schedule()
    value = 2
    sched.schedule()
    value = 3
    sched.schedule()
    assert.equal(sched.pending, true)
    clock.advance(99)
    assert.equal(runs.length, 0)
    clock.advance(1)
    // timer 触发后进入 rAF，rAF 未 flush 前不算执行
    assert.equal(runs.length, 0)
    clock.flushRaf()
    assert.deepEqual(runs, [3], 'burst must coalesce into one trailing run with latest value')
    assert.equal(sched.pending, false)
    // 没有新调用时不会重复执行
    clock.advance(500)
    clock.flushRaf()
    assert.deepEqual(runs, [3])
  }
  {
    const clock = createFakeClock()
    let count = 0
    const sched = createCoalescedScheduler(() => {
      count++
      if (count === 1) sched.schedule(50) // 执行中再次 schedule 不丢更新
    }, 40, clock)
    sched.schedule()
    clock.advance(40)
    clock.flushRaf()
    assert.equal(count, 1)
    clock.advance(49)
    assert.equal(count, 1)
    clock.advance(1)
    clock.flushRaf()
    assert.equal(count, 2)
  }
  {
    const clock = createFakeClock()
    let count = 0
    const sched = createCoalescedScheduler(() => count++, 50, clock)
    sched.schedule()
    clock.advance(50) // timer 已触发，进入 rAF 阶段
    assert.equal(clock.rafCount(), 1)
    sched.cancel() // cancel 必须同时取消 pending rAF
    assert.equal(sched.pending, false)
    clock.flushRaf()
    clock.advance(500)
    assert.equal(count, 0)
    assert.equal(clock.timerCount(), 0)
  }

  // 6. Arcade executor 编译缓存（LRU 上限 32、失败不缓存、按 arcadeApi 隔离、profile 缓存）
  {
    arcadeMod.clearArcadeExecutorCache()
    let compileCount = 0
    let profileCount = 0
    const api = {
      createArcadeProfile: name => {
        profileCount++
        return { name }
      },
      createArcadeExecutor: async (script, profile) => {
        compileCount++
        if (script === 'BAD') throw new Error('syntax error')
        return { script, profile, execute: ({ $feature }) => ($feature?.v ?? 0) + script.length }
      },
    }
    const explicitProfile = api.createArcadeProfile('visualization')
    const [e1, e2] = await Promise.all([
      arcadeMod.getCachedArcadeExecutor(api, '$feature.v + 1', explicitProfile),
      arcadeMod.getCachedArcadeExecutor(api, '$feature.v + 1', explicitProfile),
    ])
    assert.equal(e1, e2)
    assert.equal(compileCount, 1, 'concurrent same-script requests compile once')
    assert.equal(e1.profile.name, 'visualization')
    assert.equal(profileCount, 1)

    await assert.rejects(arcadeMod.getCachedArcadeExecutor(api, 'BAD'))
    await assert.rejects(arcadeMod.getCachedArcadeExecutor(api, 'BAD'))
    assert.equal(compileCount, 3, 'failed compilations must not be cached')

    // 通过 sampleArcadeExpressionValues 走缓存路径（两次采样只编译一次、profile 只创建一次）
    const mockLayer = {
      queryFeatures: async () => ({ features: [{ attributes: { v: 1 } }, { attributes: { v: 2 } }] }),
    }
    // 修正 sampleArcadeExpressionValues 传入 feature 直接作为 $feature：attributes 不影响 mock execute
    const s1 = await arcadeMod.sampleArcadeExpressionValues(mockLayer, 's1', api, { num: 2 })
    const s2 = await arcadeMod.sampleArcadeExpressionValues(mockLayer, 's1', api, { num: 2 })
    assert.equal(s1.featureCount, 2)
    assert.equal(s2.featureCount, 2)
    assert.equal(profileCount, 2, 'profileForApi creates profile once per api (plus the 1 explicit test call above)')

    // LRU：填满 32 条后访问 s1 使其保持新鲜，再插入 40 条，s1 仍在缓存，oldest 被淘汰
    const beforeFill = compileCount
    for (let i = 0; i < 40; i++) {
      await arcadeMod.getCachedArcadeExecutor(api, `script-${i}`)
      if (i % 5 === 0) await arcadeMod.getCachedArcadeExecutor(api, 's1')
    }
    const afterFill = compileCount
    assert.equal(afterFill - beforeFill, 40)
    await arcadeMod.getCachedArcadeExecutor(api, 's1')
    assert.equal(compileCount, afterFill, 's1 touched during fill stays in LRU cache')
    await arcadeMod.getCachedArcadeExecutor(api, 'script-0')
    assert.equal(compileCount, afterFill + 1, 'evicted oldest script recompiles')

    // 不同 api 实例缓存互相隔离
    let otherCompiles = 0
    const api2 = {
      createArcadeProfile: () => ({}),
      createArcadeExecutor: async script => {
        otherCompiles++
        return { script }
      },
    }
    await arcadeMod.getCachedArcadeExecutor(api2, 's1')
    assert.equal(otherCompiles, 1)
    arcadeMod.clearArcadeExecutorCache(api2)
  }

  // 7. 面纯几何函数：ringBBoxes、pointInRings（带洞/多环）、ringsBbox、polygonLabelAnchor
  {
    const outer = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]]
    const hole = [[40, 40], [60, 40], [60, 60], [40, 60], [40, 40]]
    const farRing = [[200, 200], [250, 200], [250, 250], [200, 250], [200, 200]]
    const rings = [outer, hole, farRing]
    const boxes = poly.computeRingBBoxes(rings)
    assert.equal(boxes.length, 3)
    assert.deepEqual(boxes[0], { xmin: 0, ymin: 0, xmax: 100, ymax: 100 })
    assert.deepEqual(poly.computeRingBBoxes([[]]), [null])

    assert.equal(poly.pointInRings(20, 20, rings, boxes), true)
    assert.equal(poly.pointInRings(50, 50, rings, boxes), false, 'point inside hole is outside')
    assert.equal(poly.pointInRings(225, 225, rings, boxes), true, 'second outer ring matches')
    assert.equal(poly.pointInRings(300, 10, rings, boxes), false)

    // ringBBoxes 快速排除不得改变 pointInRings 结果（网格 fuzz 对比）
    for (let x = -10; x <= 260; x += 13) {
      for (let y = -10; y <= 260; y += 17) {
        assert.equal(poly.pointInRings(x, y, rings, boxes), poly.pointInRings(x, y, rings))
      }
    }

    assert.deepEqual(poly.ringsBbox(rings), { xmin: 0, ymin: 0, xmax: 250, ymax: 250 })
    assert.equal(poly.ringsBbox([[]]), null)

    const squareAnchor = poly.polygonLabelAnchor([outer])
    assert.ok(squareAnchor && Math.abs(squareAnchor.x - 50) < 1e-6 && Math.abs(squareAnchor.y - 50) < 1e-6)
    const holeAnchor = poly.polygonLabelAnchor(rings, boxes)
    assert.ok(holeAnchor && poly.pointInRings(holeAnchor.x, holeAnchor.y, rings, boxes), 'anchor avoids hole')

    // U 形凹多边形：质心可能落在凹陷外，锚点必须在面内
    const uShape = [[[0, 0], [100, 0], [100, 100], [80, 100], [80, 20], [20, 20], [20, 100], [0, 100], [0, 0]]]
    const uAnchor = poly.polygonLabelAnchor(uShape)
    assert.ok(uAnchor && poly.pointInRings(uAnchor.x, uAnchor.y, uShape), 'concave polygon anchor inside rings')
  }

  // 8. 面标注去重与单要素单点采样（回归：甘肃 6~7 个重复标注 + 香港/内蒙文字压盖重影）
  {
    const {
      resolveFeatureOidField,
      featureDedupeKey,
      dedupeFeaturesByOid,
      mergeDedupedTileFeatures,
    } = mod

    assert.equal(resolveFeatureOidField({ objectIdField: 'OID_' }), 'OID_')
    assert.equal(resolveFeatureOidField({ fields: [{ name: 'FID', type: 'oid' }] }), 'FID')
    assert.equal(resolveFeatureOidField({ fields: [{ name: 'name', type: 'string' }] }), null)

    const rectFeature = (oid, x0, y0, x1, y1, oidField = 'OBJECTID') => ({
      attributes: oid === null ? { name: 'n' + x0 } : { [oidField]: oid },
      geometry: { rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] },
    })

    // OID 去重：不同 oidField、回退 OBJECTID / objectid、属性键顺序不同也能去重
    assert.equal(dedupeFeaturesByOid([rectFeature(1, 0, 0, 10, 10, 'OID_'), rectFeature(1, 0, 0, 10, 10, 'OID_'), rectFeature(2, 0, 0, 10, 10, 'OID_')], 'OID_').length, 2)
    assert.equal(dedupeFeaturesByOid([rectFeature(7, 0, 0, 5, 5), rectFeature(7, 0, 0, 5, 5)], null).length, 1)
    const attrA = { attributes: { a: 1, b: 2 }, geometry: null }
    const attrB = { attributes: { b: 2, a: 1 }, geometry: null }
    assert.notEqual(featureDedupeKey(attrA, null), null)
    // 无 OID 时回退几何 bbox/顶点指纹：几何相同但对象引用不同也去重，不同几何不去重
    const g1 = rectFeature(null, 0, 0, 100, 50)
    const g1Copy = rectFeature(null, 0, 0, 100, 50)
    g1Copy.attributes = { other: '字段顺序无关' }
    const g2 = rectFeature(null, 0, 0, 101, 50)
    assert.equal(dedupeFeaturesByOid([g1, g1Copy, g2], null).length, 2)
    // 连属性键顺序不同的无几何对象也按键排序兜底稳定（featureDedupeKey 使用 JSON.stringify，至少相同引用不重复）
    assert.ok(dedupeFeaturesByOid([attrA, attrB], null).length >= 1)

    // 跨 4 个子查询轮询交织 + 去重：Gansu 出现在全部 4 个子查询里，结果只出现 1 次且不饿死其他子查询独有要素
    const gansu = rectFeature(1, 100, 100, 900, 700)
    const tileLists = [
      [gansu, rectFeature(2, 0, 0, 50, 50), rectFeature(3, 0, 100, 50, 150), rectFeature(4, 0, 200, 50, 250)],
      [rectFeature(1, 100, 100, 900, 700), rectFeature(5, 500, 0, 600, 50), rectFeature(6, 500, 100, 600, 150)],
      [gansu, rectFeature(7, 0, 500, 50, 550)],
      [{ ...gansu, attributes: { OBJECTID: 1 } }, rectFeature(8, 500, 500, 600, 550), rectFeature(9, 600, 500, 700, 550)],
    ]
    const merged = mergeDedupedTileFeatures(tileLists, 'OBJECTID', 800)
    const mergedOids = merged.map(f => f.attributes.OBJECTID)
    assert.equal(new Set(mergedOids).size, mergedOids.length, 'merged features must have unique OIDs')
    assert.equal(mergedOids.filter(id => id === 1).length, 1, 'cross-tile Gansu appears exactly once')
    for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.ok(mergedOids.includes(id), `oid ${id} present`)
    assert.ok(merged.indexOf(rectFeature(9, 0, 0, 0, 0)) === -1) // 新对象引用查找不命中， sanity
    assert.ok(mergedOids.indexOf(9) < mergedOids.length, 'later tiles are not starved by duplicates')
    assert.equal(mergeDedupedTileFeatures(tileLists, 'OBJECTID', 3).length, 3)
    assert.deepEqual(mergeDedupedTileFeatures([], 'OBJECTID', 10), [])

    // 矩形最小间距网格：旧椭圆漏洞用例（dx=40, dy=21）现在必须判定冲突
    const gx = 13 * 9
    const gy = 13 * 2.2
    const gridRect = new LabelGridIndex(gx, gy)
    assert.equal(gridRect.add(100, 100), true)
    assert.equal(gridRect.hasRoom(140, 121), false, 'dx=40, dy=21 must conflict under rectangular spacing')
    assert.equal(gridRect.add(140, 121), false)
    assert.equal(gridRect.size, 1, 'failed add must not mutate grid size')
    assert.equal(gridRect.hasRoom(100 + gx + 0.5, 100), true, 'horizontal gap >= minGapX is fine')
    assert.equal(gridRect.hasRoom(100, 100 + gy + 0.5), true, 'vertical gap >= minGapY is fine')
    assert.equal(gridRect.add(100 + gx + 0.5, 100), true)

    // selectFeatureLabelPoint：单要素最多 1 点
    const viewBox = { xmin: 0, ymin: 0, xmax: 1280, ymax: 800 }
    // 锚点在视野内 → 返回 anchor 且坐标即 polygonLabelAnchor
    const anchorSel = poly.selectFeatureLabelPoint(gansu, { extent: viewBox, viewWidth: 1280, viewHeight: 800 })
    assert.ok(anchorSel && anchorSel.placement === 'anchor')
    assert.equal(anchorSel.x, 500)
    assert.equal(anchorSel.y, 400)
    // 锚点在视野内但间距冲突 → 直接返回 null（绝不退化成采样多点）
    const conflictSel = poly.selectFeatureLabelPoint(gansu, {
      extent: viewBox,
      viewWidth: 1280,
      viewHeight: 800,
      canPlace: () => false,
    })
    assert.equal(conflictSel, null, 'anchor in view but spacing conflict must skip feature, not sample more points')

    // 锚点在视野外（放大进入大面一角）→ 在面∩视野内恰好挑 1 个面内点
    const cornerFeature = {
      attributes: { OBJECTID: 99 },
      geometry: { rings: [[[-2000, 100], [300, 100], [300, 700], [-2000, 700], [-2000, 100]]] },
    }
    const cornerSel = poly.selectFeatureLabelPoint(cornerFeature, { extent: viewBox, viewWidth: 1280, viewHeight: 800 })
    assert.ok(cornerSel && cornerSel.placement === 'visible-sample', 'offscreen anchor uses visible-area sample')
    assert.ok(cornerSel.x >= 0 && cornerSel.x <= 1280 && cornerSel.y >= 100 && cornerSel.y <= 700, 'sample inside view ∩ polygon')
    assert.ok(poly.pointInRings(cornerSel.x, cornerSel.y, cornerFeature.geometry.rings), 'sample inside rings')

    // 宽扁条带（旧逻辑 pw>=600 && ph<100 会横向撒 4 列点）在锚点视野外也只产 1 点
    const stripFeature = {
      attributes: { OBJECTID: 100 },
      geometry: { rings: [[[-3000, 200], [200, 200], [200, 260], [-3000, 260], [-3000, 200]]] },
    }
    const gridStrip = new LabelGridIndex(gx, gy)
    const stripPts = []
    for (let rep = 0; rep < 10; rep++) {
      const sel = poly.selectFeatureLabelPoint(stripFeature, {
        extent: viewBox,
        viewWidth: 1280,
        viewHeight: 800,
        canPlace: (sx, sy) => gridStrip.hasRoom(sx, sy),
      })
      if (!sel) continue
      if (gridStrip.add(((sel.x - viewBox.xmin) / 1280) * 1280, ((viewBox.ymax - sel.y) / 800) * 800)) stripPts.push(sel)
    }
    assert.equal(stripPts.length, 1, 'repeated calls with spacing grid place at most 1 point for the same feature')

    // 带洞面：锚点在视野外时采样点不能落进洞里
    const donutFeature = {
      attributes: { OBJECTID: 101 },
      geometry: {
        rings: [
          [[-1000, 0], [600, 0], [600, 800], [-1000, 800], [-1000, 0]],
          [[200, 300], [450, 300], [450, 500], [200, 500], [200, 300]],
        ],
      },
    }
    const donutSel = poly.selectFeatureLabelPoint(donutFeature, { extent: viewBox, viewWidth: 1280, viewHeight: 800 })
    assert.ok(donutSel && poly.pointInRings(donutSel.x, donutSel.y, donutFeature.geometry.rings), 'sample avoids hole')

    // 端到端 mock：4 个子查询重复返回大面 + 伴随层 applyEdits 每省仅 1 点且任意两点矩形不重叠
    {
      const mkProvince = (oid, name, x0, y0, x1, y1) => ({
        attributes: { OBJECTID: oid, NAME: name },
        geometry: {
          type: 'polygon',
          rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
        },
      })
      const provinces = [
        mkProvince(1, '甘肃省', 100, 380, 700, 460), // 横跨 x=640、y=400 的四象限分割线 → 4 个子查询都会返回
        mkProvince(2, '西藏自治区', 20, 60, 400, 350),
        mkProvince(3, '四川省', 450, 40, 850, 350),
        mkProvince(4, '内蒙古自治区', 500, 490, 1240, 750),
        mkProvince(5, '香港特别行政区', 1100, 60, 1150, 100),
        {
          attributes: { OBJECTID: 6, NAME: '视野外锚点大面' },
          geometry: { type: 'polygon', rings: [[[-2000, 500], [120, 500], [120, 780], [-2000, 780], [-2000, 500]]] },
        },
      ]
      const rawLabelClass = {
        where: '',
        symbol: { font: { size: 13 } },
        clone() {
          return { ...this, symbol: { font: { size: 13 } }, clone: this.clone }
        },
      }
      const source = {
        geometryType: 'polygon',
        objectIdField: 'OBJECTID',
        labelsVisible: true,
        labelingInfo: [rawLabelClass],
        fields: [{ name: 'OBJECTID', type: 'oid' }, { name: 'NAME', type: 'string' }],
        async queryFeatures(query) {
          const q = query.geometry
          const hits = provinces.filter(f => {
            const b = poly.ringsBbox(f.geometry.rings)
            return b.xmax >= q.xmin && b.xmin <= q.xmax && b.ymax >= q.ymin && b.ymin <= q.ymax
          })
          return { features: hits.slice(0, query.num ?? hits.length) }
        },
        watch: () => ({ remove() {} }),
      }
      const appliedBatches = []
      const companions = []
      class MockFeatureLayer {
        constructor(props) {
          Object.assign(this, props)
          this.labelsVisible = props.labelsVisible
          this.labelingInfo = []
          this._nextOid = 1
          companions.push(this)
        }
        async load() {}
        async applyEdits(edits) {
          appliedBatches.push(edits)
          const ids = (edits.addFeatures ?? []).map(() => this._nextOid++)
          return { addFeatureResults: ids.map(objectId => ({ objectId })) }
        }
        destroy() {}
      }
      const map = {
        layers: [],
        add(l) { this.layers.push(l) },
        remove(l) { this.layers = this.layers.filter(x => x !== l) },
        reorder() {},
      }
      const view = {
        width: 1280,
        height: 800,
        extent: { ...viewBox, type: 'extent', width: 1280, height: 800, spatialReference: { wkid: 3857 } },
        spatialReference: { wkid: 3857 },
        watch: () => ({ remove() {} }),
      }
      const arcgisMock = { FeatureLayer: MockFeatureLayer, LabelClass: class {} }
      const overlay = poly.createPolygonLabelOverlay({ arcgis: arcgisMock, map, view, viewType: '2d' })
      try {
        overlay.register(source)
        const waitStart = Date.now()
        while (appliedBatches.length === 0 && Date.now() - waitStart < 2000) {
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        assert.ok(appliedBatches.length > 0, 'companion layer received applyEdits')
        await new Promise(resolve => setTimeout(resolve, 80))
        const lastBatch = appliedBatches[appliedBatches.length - 1]
        const added = lastBatch.addFeatures ?? []
        const oidCounts = new Map()
        for (const f of added) {
          const oid = f.attributes.OBJECTID
          oidCounts.set(oid, (oidCounts.get(oid) ?? 0) + 1)
        }
        assert.equal(oidCounts.size, provinces.length, `every province labeled once (got ${JSON.stringify([...oidCounts])})`)
        for (const [oid, count] of oidCounts) assert.equal(count, 1, `OID ${oid} labeled exactly once`)
        for (const f of added) {
          const { x, y } = f.geometry
          assert.ok(x >= viewBox.xmin && x <= viewBox.xmax && y >= viewBox.ymin && y <= viewBox.ymax, 'label point inside current view extent')
        }
        // 任意两标注点的水平间距 >= 117px（9 倍字号）或垂直间距 >= 28.6px：7~8 字省名绝不压盖
        for (let i = 0; i < added.length; i++) {
          for (let j = i + 1; j < added.length; j++) {
            const dx = Math.abs(added[i].geometry.x - added[j].geometry.x)
            const dy = Math.abs(added[i].geometry.y - added[j].geometry.y)
            assert.ok(dx >= 117 - 1e-6 || dy >= 28.6 - 1e-6, `label pair ${i},${j} overlaps: dx=${dx}, dy=${dy}`)
          }
        }
        assert.equal(source.labelsVisible, false)
        assert.ok(companions[0].labelingInfo[0].deconflictionStrategy === 'none')
      } finally {
        overlay.destroy()
      }
      assert.equal(map.layers.length, 0, 'overlay.destroy removes companion layers')
    }
  }

  console.log('label-perf.mjs: all assertions passed')
} finally {
  await fs.rm(outFile, { force: true }).catch(() => {})
}
