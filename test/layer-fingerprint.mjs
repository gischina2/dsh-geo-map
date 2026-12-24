import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = Date.now()
const outFile = path.join(os.tmpdir(), `dsh-layer-fingerprint-${stamp}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-layer-fingerprint-entry-${stamp}.ts`)
fs.writeFileSync(
  entryFile,
  `export { fingerprintOf, withSource } from '${path.join(root, 'src/client/panel/layerFingerprint').replace(/\\/g, '/')}'\n`,
)
await build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node18'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

try {
  const { fingerprintOf, withSource } = await import(pathToFileURL(outFile).href)
  const gdbPath = '/workspace/roadtrip.zip'

  // a) 同一 workspacePath FileGDB 两个不同 layerName，即使预写相同 metadata.sourceFingerprint，指纹也不同
  const preFingerprint = `path:${gdbPath}`
  const mkGdb = layerName => ({
    version: 1,
    id: `id-${layerName}`,
    sourceType: 'filegdb',
    ref: { kind: 'workspacePath', path: gdbPath },
    title: layerName,
    filegdb: { layerName },
    metadata: { sourceName: 'roadtrip.zip', sourceFingerprint: preFingerprint },
  })
  const d1 = mkGdb('G228_1')
  const d2 = mkGdb('G228_2')
  assert.notEqual(fingerprintOf(d1), fingerprintOf(d2), '不同 filegdb.layerName 指纹必须不同')
  assert.notEqual(fingerprintOf(d1), preFingerprint, 'FileGDB 指纹不能退化为纯路径预写指纹')

  // b) withSource 后 metadata.sourceFingerprint 带 |layer: 后缀且幂等，且不修改原对象
  const w1 = withSource(d1)
  assert.ok(w1.metadata.sourceFingerprint.includes('|layer:G228_1'), 'withSource 后指纹应包含 |layer: 后缀')
  assert.equal(w1.metadata.sourceName, 'roadtrip.zip')
  assert.equal(d1.metadata.sourceFingerprint, preFingerprint, 'withSource 不应原地修改传入 descriptor')
  assert.equal(fingerprintOf(withSource(d1)), fingerprintOf(d1), 'fingerprintOf 幂等性')
  assert.equal(fingerprintOf(w1), fingerprintOf(d1), 'withSource 后 fingerprintOf 不变')

  // attachment ref 下 filegdb 多图层同样区分
  const attBase = {
    sourceType: 'filegdb',
    ref: { kind: 'attachment', attachmentId: 'att-1' },
  }
  assert.notEqual(
    fingerprintOf({ ...attBase, id: 'a', filegdb: { layerName: 'L1' } }),
    fingerprintOf({ ...attBase, id: 'b', filegdb: { layerName: 'L2' } }),
    'attachment FileGDB 子图层指纹区分',
  )

  // c) 同一 url / workspacePath / hostAsset 下不同 arcgis.layerId 的 featureserver 指纹不同
  for (const ref of [
    { kind: 'url', url: 'https://example.com/arcgis/rest/services/Road/FeatureServer' },
    { kind: 'workspacePath', path: gdbPath },
    { kind: 'hostAsset', url: 'http://localhost:8080/assets/road/FeatureServer' },
  ]) {
    const f0 = { id: 'f0', sourceType: 'featureserver', ref, arcgis: { layerId: 0 }, metadata: { sourceFingerprint: preFingerprint } }
    const f2 = { id: 'f2', sourceType: 'featureserver', ref, arcgis: { layerId: 2 }, metadata: { sourceFingerprint: preFingerprint } }
    assert.notEqual(fingerprintOf(f0), fingerprintOf(f2), `featureserver layerId 区分 (${ref.kind})`)
    assert.equal(fingerprintOf(withSource(f2)), fingerprintOf(f2), `featureserver 幂等 (${ref.kind})`)
  }
  const subA = { id: 's1', sourceType: 'mapserver', ref: { kind: 'url', url: 'https://example.com/MapServer' }, arcgis: { sublayers: [1, 2] } }
  const subB = { id: 's2', sourceType: 'mapserver', ref: { kind: 'url', url: 'https://example.com/MapServer' }, arcgis: { sublayers: [3] } }
  assert.notEqual(fingerprintOf(subA), fingerprintOf(subB), 'mapserver sublayers 区分')

  // shapefile / wms / wmts 子图层维度
  assert.notEqual(
    fingerprintOf({ id: 'sh1', sourceType: 'shapefile', ref: { kind: 'workspacePath', path: '/a.zip' }, shapefile: { layerName: 'S1' }, metadata: { sourceFingerprint: 'path:/a.zip' } }),
    fingerprintOf({ id: 'sh2', sourceType: 'shapefile', ref: { kind: 'workspacePath', path: '/a.zip' }, shapefile: { layerName: 'S2' }, metadata: { sourceFingerprint: 'path:/a.zip' } }),
  )
  assert.notEqual(
    fingerprintOf({ id: 'w1', sourceType: 'wms', ref: { kind: 'url', url: 'https://example.com/wms' }, wms: { layers: ['A'] } }),
    fingerprintOf({ id: 'w2', sourceType: 'wms', ref: { kind: 'url', url: 'https://example.com/wms' }, wms: { layers: ['B'] } }),
  )
  assert.notEqual(
    fingerprintOf({ id: 'wt1', sourceType: 'wmts', ref: { kind: 'url', url: 'https://example.com/wmts' }, wmts: { layer: 'L1', tileMatrixSet: 'm' } }),
    fingerprintOf({ id: 'wt2', sourceType: 'wmts', ref: { kind: 'url', url: 'https://example.com/wmts' }, wmts: { layer: 'L2', tileMatrixSet: 'm' } }),
  )

  // d) 无子图层细分的普通 GeoJSON 尊重自定义 metadata.sourceFingerprint，重命名/改样式不改变指纹
  const geo = {
    id: 'geo-1',
    sourceType: 'geojson',
    ref: { kind: 'workspacePath', path: '/workspace/points.geojson' },
    title: '原始名称',
    metadata: { sourceFingerprint: 'custom:source-1', sourceName: 'points.geojson' },
  }
  assert.equal(fingerprintOf(geo), 'custom:source-1')
  const renamedStyled = withSource({
    ...geo,
    title: '改名后',
    renderer: { type: 'simple', color: '#ff0000' },
  })
  assert.equal(renamedStyled.metadata.sourceFingerprint, 'custom:source-1')
  assert.equal(fingerprintOf(renamedStyled), fingerprintOf(geo))

  // 无自定义 fingerprint 的普通 GeoJSON 回退 path 前缀，不同路径不同指纹
  const plain1 = { id: 'g1', sourceType: 'geojson', ref: { kind: 'workspacePath', path: '/a/1.geojson' } }
  const plain2 = { id: 'g2', sourceType: 'geojson', ref: { kind: 'workspacePath', path: '/a/2.geojson' } }
  assert.equal(fingerprintOf(plain1), 'path:/a/1.geojson')
  assert.notEqual(fingerprintOf(plain1), fingerprintOf(plain2))

  console.log('LAYER FINGERPRINT UNIT TEST PASSED')
} finally {
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
}
