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

  console.log('label-perf.mjs: all assertions passed')
} finally {
  await fs.rm(outFile, { force: true }).catch(() => {})
}
