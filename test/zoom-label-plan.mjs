/**
 * 缩放加载与标注收敛改动的纯逻辑单元测试（Node，无浏览器 / ArcGIS 运行时依赖）。
 * 覆盖：2×2 抽样分格参数、每格候选拉取数上限计算、抽样分格无缝覆盖、
 * GeoJSON 共享解析后的纯函数字段推断与 crs 读取。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outFile = path.join(os.tmpdir(), `dsh-zoom-label-plan-${process.pid}-${Date.now()}.mjs`)

await build({
  stdin: {
    contents: [
      "export * from './src/client/map/labelPerf'",
      "export { geoJsonCrsOf, inferGeoJsonFieldsFromData } from './src/client/map/buildLayer'",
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
    EXTENT_SAMPLE_GRID,
    POLYGON_SAMPLE_GRID,
    VIEW_SAMPLE_GRID,
    POINT_VIEW_LABEL_BUDGET,
    POLYGON_MAX_SAMPLE_FEATURES,
    computeTileExtents,
    resolveTileSampleCount,
    roundRobinSampleOids,
    geoJsonCrsOf,
    inferGeoJsonFieldsFromData,
  } = mod

  // 1. 分格常量：点/线与面视野重抽样均收敛为 2×2=4 格；默认 3×3 参数保留兼容
  assert.equal(EXTENT_SAMPLE_GRID, 2)
  assert.equal(POLYGON_SAMPLE_GRID, 2)
  assert.equal(VIEW_SAMPLE_GRID, 3)

  // 2. 每格候选拉取数：总候选 >= 预算且规模受控（4 格 × perTile，超采 3 倍后远小于预算上限约束）
  const pointNum = resolveTileSampleCount(POINT_VIEW_LABEL_BUDGET, 4, 3)
  assert.equal(pointNum, 120)
  assert.ok(pointNum * 4 >= POINT_VIEW_LABEL_BUDGET)
  const polyNum = resolveTileSampleCount(POLYGON_MAX_SAMPLE_FEATURES, 4, 1)
  assert.equal(polyNum, Math.ceil(POLYGON_MAX_SAMPLE_FEATURES / 4))

  // 边界与异常输入：下限 8、非法值安全回退、不超采
  assert.equal(resolveTileSampleCount(4, 4, 3), 8)
  assert.equal(resolveTileSampleCount(0, 4), 8)
  assert.equal(resolveTileSampleCount(-10, 4), 8)
  assert.equal(resolveTileSampleCount(Number.NaN, 4), 8)
  assert.equal(resolveTileSampleCount(Infinity, 4), 8)
  assert.equal(resolveTileSampleCount(160, 0), 480)
  assert.equal(resolveTileSampleCount(160, -3), 480)
  assert.equal(resolveTileSampleCount(160, 4, 0), 120) // 非正超采系数回退默认 3
  assert.equal(resolveTileSampleCount(160, 4, Number.NaN), 120)
  assert.equal(resolveTileSampleCount(160, 4, 1), 40)

  // 3. 2×2 分格几何：带 type:'extent'、严格无缝覆盖父范围、面积守恒
  const extent = { xmin: 100, ymin: 200, xmax: 500, ymax: 600, spatialReference: { wkid: 3857 } }
  const tiles = computeTileExtents(extent, EXTENT_SAMPLE_GRID)
  assert.equal(tiles.length, 4)
  let areaSum = 0
  for (const t of tiles) {
    assert.equal(t.type, 'extent')
    assert.equal(t.spatialReference.wkid, 3857)
    assert.ok(t.xmin >= extent.xmin && t.xmax <= extent.xmax)
    assert.ok(t.ymin >= extent.ymin && t.ymax <= extent.ymax)
    areaSum += (t.xmax - t.xmin) * (t.ymax - t.ymin)
  }
  assert.ok(Math.abs(areaSum - 400 * 400) < 1e-6)

  // 4. 4 格轮询抽样：跨格交错、无重复、不超预算（模拟 4 格各拉取 pointNum 个连续 OID）
  const tileLists = [0, 1, 2, 3].map(g => Array.from({ length: pointNum }, (_, i) => g * 1000 + i + 1))
  const sampled = roundRobinSampleOids(tileLists, POINT_VIEW_LABEL_BUDGET)
  assert.equal(sampled.length, POINT_VIEW_LABEL_BUDGET)
  assert.equal(new Set(sampled).size, POINT_VIEW_LABEL_BUDGET)
  // 前 4 个分别来自 4 个不同子格
  assert.equal(new Set(sampled.slice(0, 4).map(id => Math.floor((id - 1) / 1000))).size, 4)

  // 5. GeoJSON 纯函数：crs 读取兼容多种写法
  assert.equal(geoJsonCrsOf({ crs: { type: 'name', properties: { name: 'EPSG:4326' } } }), 'EPSG:4326')
  assert.equal(geoJsonCrsOf({ crs: { type: 'name', properties: { name: '  urn:ogc:def:crs:EPSG::3857 ' } } }), 'urn:ogc:def:crs:EPSG::3857')
  assert.equal(geoJsonCrsOf({ crs: 'EPSG:4490' }), 'EPSG:4490')
  assert.equal(geoJsonCrsOf({}), undefined)
  assert.equal(geoJsonCrsOf(null), undefined)
  assert.equal(geoJsonCrsOf({ crs: { properties: { name: '   ' } } }), undefined)

  // 6. GeoJSON 字段推断：只看前 50 个要素即可推断常用类型，且对畸形输入安全返回 undefined
  const features = Array.from({ length: 200 }, (_, i) => ({
    type: 'Feature',
    properties: {
      name: `幼儿园${i}`,
      count: i % 10,
      ratio: i + 0.5,
      flag: i % 2 === 0,
      ...(i === 80 ? { lateOnly: '不应因 50 个以后才出现的键而阻断基础字段' } : {}),
    },
    geometry: { type: 'Point', coordinates: [108 + i * 0.001, 34] },
  }))
  const fields = inferGeoJsonFieldsFromData({ type: 'FeatureCollection', features })
  assert.ok(Array.isArray(fields) && fields.length > 0)
  const byName = Object.fromEntries(fields.map(f => [f.name, f]))
  assert.equal(byName.name.type, 'string')
  assert.equal(byName.count.type, 'double')
  assert.equal(byName.ratio.type, 'double')
  assert.equal(byName.flag.type, 'boolean')
  assert.ok(!byName.lateOnly, '字段推断只采样前 50 个要素，不应为全量扫描')
  assert.ok(fields.length <= 50)
  assert.deepEqual(inferGeoJsonFieldsFromData({ type: 'FeatureCollection', features: [] }), [])
  assert.equal(inferGeoJsonFieldsFromData(null), undefined)
  assert.deepEqual(inferGeoJsonFieldsFromData({ features: [{}] }), [])

  console.log('zoom-label-plan.mjs: all assertions passed')
} finally {
  await fs.rm(outFile, { force: true }).catch(() => {})
}
