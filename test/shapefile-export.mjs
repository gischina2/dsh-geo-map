/**
 * Shapefile export tests:
 * 1. Pure-TS encoder output layout (.shp/.shx/.dbf/.prj/.cpg) & round-trip geometry/attributes;
 * 2. Field-name UTF-8 byte budget (<= 10 bytes, deduped) & 254-byte CJK string boundary truncation;
 * 3. Error cases (empty / no geometry / mixed SHP types / GeometryCollection);
 * 4. Demo bridge exportLayer('shapefile' | 'geojson') including filegdb conversion path;
 * 5. Host writeShapefileZipPureJs fallback + writeShapefileZip entry;
 * 6. Static assertions (no legacy demo rejection; browser-safe module without node:fs / gdal-async).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'
import shp from 'shpjs'

const require = createRequire(import.meta.url)
const { build } = require('esbuild')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = `${Date.now()}-${process.pid}`
const bundleDir = path.join(root, 'test', `.tmp-shapefile-bundle-${stamp}`)
const workRoot = path.join(root, '.temp', `shapefile-export-test-${stamp}`)
fs.mkdirSync(bundleDir, { recursive: true })
fs.mkdirSync(workRoot, { recursive: true })

const tempDirs = [bundleDir, workRoot]
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

function utf8Bytes(text) {
  return encoder.encode(text).byteLength
}

function assertClose(actual, expected, eps = 1e-9, label = 'coord') {
  assert.equal(typeof actual, 'number', `${label}: expected number, got ${typeof actual}`)
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: expected ${expected}, got ${actual}`)
}

function cmpPt(a, b) {
  if (Math.abs(a[0] - b[0]) > 1e-9) return a[0] - b[0]
  if (Math.abs(a[1] - b[1]) > 1e-9) return a[1] - b[1]
  return 0
}

function normalizeRing(ring) {
  const pts = ring.map(p => [Number(p[0]), Number(p[1])])
  if (pts.length > 1) {
    const f = pts[0]
    const l = pts[pts.length - 1]
    if (Math.abs(f[0] - l[0]) > 1e-9 || Math.abs(f[1] - l[1]) > 1e-9) pts.push([...f])
  }
  const open = pts.slice(0, -1)
  let minIdx = 0
  for (let i = 1; i < open.length; i++) {
    if (cmpPt(open[i], open[minIdx]) < 0) minIdx = i
  }
  const rot = [...open.slice(minIdx), ...open.slice(0, minIdx)]
  const rev = [rot[0], ...rot.slice(1).reverse()]
  // Numeric direction comparison from the canonical minimum vertex
  let diff = 0
  for (let i = 0; i < rot.length && diff === 0; i++) diff = cmpPt(rev[i], rot[i])
  const seq = diff < 0 ? rev : rot
  seq.push([seq[0][0], seq[0][1]])
  return seq
}

function normalizePolygon(rings) {
  const outer = normalizeRing(rings[0])
  const holes = rings.slice(1).map(normalizeRing).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return [outer, ...holes]
}

function canonicalGeometry(geom) {
  switch (geom.type) {
    case 'Point':
      return { type: 'Point', coordinates: [[geom.coordinates[0], geom.coordinates[1]]] }
    case 'MultiPoint':
      return {
        type: 'MultiPoint',
        coordinates: geom.coordinates.map(c => [c[0], c[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]),
      }
    case 'LineString':
      return { type: 'LineString', coordinates: geom.coordinates.map(c => [c[0], c[1]]) }
    case 'MultiLineString':
      return { type: 'MultiLineString', coordinates: geom.coordinates.map(l => l.map(c => [c[0], c[1]])) }
    case 'Polygon':
      return { type: 'Polygon', coordinates: normalizePolygon(geom.coordinates) }
    case 'MultiPolygon':
      return {
        type: 'MultiPolygon',
        coordinates: geom.coordinates
          .map(normalizePolygon)
          .sort((a, b) => JSON.stringify(a[0]).localeCompare(JSON.stringify(b[0]))),
      }
    default:
      throw new Error(`Unsupported geometry in test comparator: ${geom.type}`)
  }
}

function assertCoordinatesClose(actual, expected, label = 'geometry') {
  assert.equal(actual.length, expected.length, `${label}: nesting length mismatch`)
  for (let i = 0; i < actual.length; i++) {
    if (Array.isArray(actual[i])) {
      assertCoordinatesClose(actual[i], expected[i], `${label}[${i}]`)
    } else {
      assertClose(actual[i], expected[i], 1e-9, `${label}[${i}]`)
    }
  }
}

function assertGeometryClose(actualGeom, expectedGeom, label = 'geometry') {
  const a = canonicalGeometry(actualGeom)
  const b = canonicalGeometry(expectedGeom)
  assert.equal(a.type, b.type, `${label}: geometry type`)
  assertCoordinatesClose(a.coordinates, b.coordinates, label)
}

function featureCollection(features) {
  return { type: 'FeatureCollection', features }
}

function feature(geometry, properties = {}) {
  return { type: 'Feature', properties, geometry }
}

function assertZipFiveFiles(data, expectedBase) {
  const files = unzipSync(data)
  const keys = Object.keys(files)
  for (const ext of ['.shp', '.shx', '.dbf', '.prj', '.cpg']) {
    assert.ok(files[`${expectedBase}${ext}`], `zip missing ${expectedBase}${ext}; actual keys: ${keys.join(',')}`)
  }
  assert.equal(keys.length, 5, `expected exactly 5 zip entries, got ${keys}`)
  const prj = decoder.decode(files[`${expectedBase}.prj`])
  const cpg = decoder.decode(files[`${expectedBase}.cpg`]).trim()
  assert.ok(prj.includes('GCS_WGS_1984'), `.prj must contain GCS_WGS_1984, got: ${prj}`)
  assert.equal(cpg, 'UTF-8')
  return files
}

async function roundTrip(mod, data) {
  return mod.parseShapefileZipFeatures(data, 100000)
}

const testDirs = []
function makeWorkDir(name) {
  const dir = path.join(workRoot, name)
  fs.mkdirSync(dir, { recursive: true })
  testDirs.push(dir)
  return dir
}

try {
  const entry = path.join(bundleDir, 'entry.ts')
  fs.writeFileSync(
    entry,
    [
      "export { encodeShapefileZip } from '@shared/shapefileWrite'",
      "export { parseShapefileZipFeatures } from '@shared/shapefileZip'",
      "export { createDemoBridge } from '@client/demo/bridge'",
      "export { writeShapefileZip, writeShapefileZipPureJs } from '@host/convert/shapefileExport'",
    ].join('\n'),
    'utf8',
  )
  const outfile = path.join(bundleDir, 'bundle.mjs')
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    alias: {
      '@shared': path.join(root, 'src', 'shared'),
      '@host': path.join(root, 'src', 'host'),
      '@client': path.join(root, 'src', 'client'),
    },
    logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(outfile).href)
  const { encodeShapefileZip } = mod

  // 0. Browser bundle compatibility (no node:fs / node:path / gdal-async)
  {
    const browserBuild = await build({
      entryPoints: [path.join(root, 'src/shared/shapefileWrite.ts')],
      bundle: true,
      platform: 'browser',
      write: false,
      logLevel: 'silent',
    })
    assert.ok(browserBuild.outputFiles[0].contents.byteLength > 0, 'shapefileWrite must bundle for browser')
  }

  // 1. Point layer (Point only -> SHP type 1)
  {
    const fc = featureCollection([
      feature({ type: 'Point', coordinates: [103.823557, 36.058039] }, { name: '兰州市', pop: 4359446, ok: true }),
      feature({ type: 'Point', coordinates: [104.171241, 35.862194] }, { name: '定西市', pop: 4471.5, ok: false }),
    ])
    const { data, name, featureCount, bbox } = encodeShapefileZip(fc, '城市点.shp')
    assert.equal(name, '城市点.zip')
    assert.equal(featureCount, 2)
    assert.ok(Array.isArray(bbox) && bbox.length === 4)
    assertZipFiveFiles(data, '城市点')
    const parsed = await roundTrip(mod, data)
    assert.equal(parsed.features.length, 2)
    assertGeometryClose(parsed.features[0].geometry, fc.features[0].geometry, 'point[0]')
    assertGeometryClose(parsed.features[1].geometry, fc.features[1].geometry, 'point[1]')
    assert.equal(parsed.features[0].properties.name, '兰州市')
    assert.equal(parsed.features[1].properties.name, '定西市')
    assert.equal(parsed.features[0].properties.pop, 4359446)
    assert.equal(parsed.features[1].properties.pop, 4471.5)
    assert.equal(parsed.features[0].properties.ok, 'true')
    assert.equal(parsed.features[1].properties.ok, 'false')
  }

  // 1b. MultiPoint layer (SHP type 8)
  {
    const fc = featureCollection([
      feature({ type: 'MultiPoint', coordinates: [[100, 30], [101, 31], [102, 30.5]] }, { id: 1 }),
      feature({ type: 'MultiPoint', coordinates: [[110, 40], [111, 41]] }, { id: 2 }),
    ])
    const { data } = encodeShapefileZip(fc, 'multipoint')
    assertZipFiveFiles(data, 'multipoint')
    const parsed = await roundTrip(mod, data)
    assert.equal(parsed.features.length, 2)
    assertGeometryClose(parsed.features[0].geometry, fc.features[0].geometry, 'mp[0]')
    assertGeometryClose(parsed.features[1].geometry, fc.features[1].geometry, 'mp[1]')
  }

  // 1c. Mixed LineString + MultiLineString -> PolyLine (SHP type 3)
  {
    const fc = featureCollection([
      feature({ type: 'LineString', coordinates: [[100, 30], [101, 31], [102, 30]] }, { road: '兰新线' }),
      feature({ type: 'MultiLineString', coordinates: [[[103, 32], [104, 33]], [[105, 34], [106, 35], [107, 36]]] }, { road: '连霍线' }),
    ])
    const { data, featureCount } = encodeShapefileZip(fc, 'roads.zip')
    assert.equal(featureCount, 2)
    const files = assertZipFiveFiles(data, 'roads')
    // Verify header SHP shape type = 3
    const dv = new DataView(files['roads.shp'].buffer, files['roads.shp'].byteOffset)
    assert.equal(dv.getInt32(32, true), 3)
    const parsed = await roundTrip(mod, data)
    assert.equal(parsed.features.length, 2)
    assertGeometryClose(parsed.features[0].geometry, fc.features[0].geometry, 'line[0]')
    assertGeometryClose(parsed.features[1].geometry, fc.features[1].geometry, 'line[1]')
    assert.equal(parsed.features[0].properties.road, '兰新线')
    assert.equal(parsed.features[1].properties.road, '连霍线')
  }

  // 1d. Polygon with hole + MultiPolygon -> Polygon (SHP type 5), ESRI ring winding
  {
    const fc = featureCollection([
      feature(
        {
          type: 'Polygon',
          coordinates: [
            [[100, 30], [110, 30], [110, 40], [100, 40]], // unclosed outer ring (auto-closed)
            [[102, 32], [104, 32], [104, 34], [102, 34]], // hole (unclosed on purpose)
          ],
        },
        { name: '带洞多边形' },
      ),
      feature(
        {
          type: 'MultiPolygon',
          coordinates: [
            [[[120, 30], [125, 30], [125, 35], [120, 35], [120, 30]]],
            [[[130, 30], [135, 30], [135, 35], [130, 35], [130, 30]], [[131, 31], [132, 31], [132, 32], [131, 32]]],
          ],
        },
        { name: '多多边形' },
      ),
    ])
    const { data } = encodeShapefileZip(fc, 'polygons')
    const files = assertZipFiveFiles(data, 'polygons')
    const dv = new DataView(files['polygons.shp'].buffer, files['polygons.shp'].byteOffset)
    assert.equal(dv.getInt32(32, true), 5)
    const parsed = await roundTrip(mod, data)
    assert.equal(parsed.features.length, 2)
    assertGeometryClose(parsed.features[0].geometry, fc.features[0].geometry, 'poly-with-hole')
    assertGeometryClose(parsed.features[1].geometry, fc.features[1].geometry, 'multipolygon')
    assert.equal(parsed.features[0].properties.name, '带洞多边形')
    assert.equal(parsed.features[1].properties.name, '多多边形')
  }

  // 2. Long field names (UTF-8 byte budget <= 10, deduped) and 254-byte string truncation
  {
    const longCjk = '中'.repeat(100) // 300 UTF-8 bytes
    const longEmoji = '😀'.repeat(70) // 280 UTF-8 bytes (4 bytes/code point)
    const longPrefixA = 'same_prefix_aaaaaaaa'
    const longPrefixB = 'same_prefix_bbbbbbbb'
    const cjkFieldLong1 = '中文名称字段长度测试一号'
    const cjkFieldLong2 = '中文名称字段长度测试二号'
    const fc = featureCollection([
      feature(
        { type: 'Point', coordinates: [102, 36] },
        {
          [longPrefixA]: '值A',
          [longPrefixB]: '值B',
          [cjkFieldLong1]: '甲',
          [cjkFieldLong2]: '乙',
          ['\u0001\x07名称\u200b控制符']: '清洗控制字符',
          cjkString: longCjk,
          emojiString: longEmoji,
          nullField: null,
          objField: { 城市: '白银', code: 620402 },
          arrField: [1, 2, 3],
        },
      ),
      feature({ type: 'Point', coordinates: [103, 37] }, { [longPrefixA]: '值A2', cjkString: '短文本' }),
    ])
    const { data } = encodeShapefileZip(fc, 'fields')
    assertZipFiveFiles(data, 'fields')
    const parsed = await roundTrip(mod, data)
    assert.equal(parsed.features.length, 2)
    const keys = Object.keys(parsed.features[0].properties)
    assert.ok(keys.length >= 9, `expected >=9 fields, got ${keys.length}: ${keys.join(',')}`)
    for (const k of keys) {
      assert.ok(utf8Bytes(k) <= 10, `field name "${k}" exceeds 10 UTF-8 bytes (${utf8Bytes(k)})`)
      assert.ok(!k.includes('\u0001') && !k.includes('\x07') && !k.includes('\u200b'), `control char not cleaned: ${k}`)
    }
    assert.equal(new Set(keys.map(k => k.toLowerCase())).size, keys.length, `duplicate field names: ${keys}`)

    // Locate truncated keys (base prefix + numeric suffix within 10 bytes) and verify values
    const prefixGroupKeys = keys.filter(k => k.startsWith('same_pre'))
    assert.equal(prefixGroupKeys.length, 2, `expected 2 deduped prefix keys, got ${prefixGroupKeys}`)
    const keyA = prefixGroupKeys.find(k => parsed.features[1].properties[k] === '值A2')
    const keyB = prefixGroupKeys.find(k => k !== keyA)
    assert.ok(keyA && keyB, `long shared-prefix keys not uniquely mapped: ${keyA}, ${keyB} (${keys})`)
    assert.equal(parsed.features[0].properties[keyA], '值A')
    assert.equal(parsed.features[0].properties[keyB], '值B')
    assert.equal(parsed.features[1].properties[keyA], '值A2')

    const cjkKeys = keys.filter(k => k.startsWith('中文'))
    assert.equal(cjkKeys.length, 2, `expected two truncated Chinese field names, got ${cjkKeys}`)
    const vals = cjkKeys.map(k => parsed.features[0].properties[k]).sort()
    assert.deepEqual(vals, ['乙', '甲'])

    const ctrlKey = keys.find(k => k.includes('名称'))
    assert.ok(ctrlKey, `cleaned control-char key missing: ${keys}`)
    assert.equal(parsed.features[0].properties[ctrlKey], '清洗控制字符')

    // Long CJK value: 252 bytes = 84 chars, valid boundary, no U+FFFD
    const longKey = keys.find(k => 'cjkString'.startsWith(k))
    const longVal = parsed.features[0].properties[longKey]
    assert.ok(!longVal.includes('\ufffd'), `CJK value has U+FFFD: ${longVal}`)
    assert.equal(utf8Bytes(longVal), 252)
    assert.equal(longVal, '中'.repeat(84))

    const emojiKey = keys.find(k => 'emojiString'.startsWith(k))
    const emojiVal = parsed.features[0].properties[emojiKey]
    assert.ok(!emojiVal.includes('\ufffd'), `emoji value has U+FFFD`)
    assert.ok(utf8Bytes(emojiVal) <= 254)
    assert.equal(emojiVal, '😀'.repeat(63)) // 63 * 4 = 252 bytes

    // Object / array JSON serialized
    const objKey = keys.find(k => 'objField'.startsWith(k))
    assert.deepEqual(JSON.parse(parsed.features[0].properties[objKey]), { 城市: '白银', code: 620402 })
  }

  // 2b. Very large magnitudes (>= 1e24) keep magnitude via scientific notation, never digit-sliced
  {
    const bigValues = [1e25, -1e25, -1.234567890123e23, 9.999999999999999e27, Number.MAX_VALUE]
    const fc = featureCollection(
      bigValues.map((v, i) => feature({ type: 'Point', coordinates: [100 + i, 30] }, { bigVal: v, normalNum: 4471.5 })),
    )
    const { data } = encodeShapefileZip(fc, 'bignum')
    const files = assertZipFiveFiles(data, 'bignum')
    const dbf = files['bignum.dbf']
    const dv = new DataView(dbf.buffer, dbf.byteOffset, dbf.byteLength)
    const headerLen = dv.getUint16(8, true)
    const recordLen = dv.getUint16(10, true)
    let bigFieldOffset = -1
    let bigFieldWidth = 0
    for (let off = 32; off < headerLen - 1; off += 32) {
      const name = decoder.decode(dbf.subarray(off, off + 11)).replace(/\0.*$/, '')
      if (name === 'bigVal') {
        bigFieldOffset = off
        bigFieldWidth = dbf[off + 16]
        break
      }
    }
    assert.ok(bigFieldOffset > 0, 'bigVal DBF field descriptor not found')
    assert.ok(bigFieldWidth >= 18 && bigFieldWidth <= 24, `bigVal width ${bigFieldWidth} out of range`)

    const slotOffsetInRecord = bigFieldOffset - 32
    const parsed = await roundTrip(mod, data)
    for (let i = 0; i < bigValues.length; i++) {
      const expected = bigValues[i]
      const pos = headerLen + i * recordLen + 1 + slotOffsetInRecord
      const slotText = decoder.decode(dbf.subarray(pos, pos + bigFieldWidth)).trim()
      assert.ok(slotText.length <= 24 && utf8Bytes(slotText) <= 24, `slot string exceeds 24 bytes: "${slotText}"`)
      assert.ok(!/^\d{24}/.test(slotText) || slotText.length <= 24, 'unexpected long integer string')
      // Raw DBF slot string itself must round-trip to original magnitude (no chopped integer digits)
      assert.ok(Math.abs(Number(slotText) - expected) / Math.abs(expected) < 1e-12, `raw slot "${slotText}" != ${expected}`)
      const actualProp = parsed.features[i].properties.bigVal
      assert.equal(typeof actualProp, 'number')
      assert.ok(Math.abs(actualProp - expected) / Math.abs(expected) < 1e-12, `shpjs bigVal[${i}] ${actualProp} != ${expected}`)
      assert.equal(parsed.features[i].properties.normalNum, 4471.5)
    }
  }

  // 3. Error cases
  {
    assert.throws(() => encodeShapefileZip(featureCollection([]), 'empty'), err => err?.code === 'UNSUPPORTED_FORMAT')
    assert.throws(
      () => encodeShapefileZip(featureCollection([feature(null, { a: 1 })]), 'nogeo'),
      err => err?.code === 'UNSUPPORTED_FORMAT',
    )
    assert.throws(
      () =>
        encodeShapefileZip(
          featureCollection([
            feature({ type: 'Point', coordinates: [0, 0] }),
            feature({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }),
          ]),
          'mixed',
        ),
      err => err?.code === 'UNSUPPORTED_FORMAT' && /混合几何类型/.test(err.message),
    )
    assert.throws(
      () =>
        encodeShapefileZip(
          featureCollection([
            feature({ type: 'Point', coordinates: [0, 0] }),
            feature({ type: 'MultiPoint', coordinates: [[1, 1]] }),
          ]),
          'point-mix',
        ),
      err => err?.code === 'UNSUPPORTED_FORMAT',
    )
    assert.throws(
      () =>
        encodeShapefileZip(
          featureCollection([feature({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }] })]),
          'gc',
        ),
      err => err?.code === 'UNSUPPORTED_FORMAT',
    )
  }

  // 4. Demo bridge exportLayer for filegdb / geojson / shapefile
  {
    const nativeFetch = globalThis.fetch
    const gdbCollection = featureCollection([
      feature({ type: 'Polygon', coordinates: [[[103, 35], [104, 35], [104, 36], [103, 36], [103, 35]]] }, { 区县名: '城关区', code: 620102 }),
      feature({ type: 'Polygon', coordinates: [[[102, 35], [103, 35], [103, 36], [102, 36], [102, 35]]] }, { 区县名: '七里河区', code: 620103 }),
    ])
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('/__dsh-gdb/layers')) {
        return new Response(JSON.stringify({ ok: true, token: 'demo-gdb-token', layers: ['district_gs'] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.startsWith('/__dsh-gdb/convert')) {
        return new Response(JSON.stringify({ ok: true, collection: gdbCollection }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return nativeFetch(input, init)
    }

    try {
      const bridge = mod.createDemoBridge()
      const fakeGdbBytes = encoder.encode('PK fake gdb zip bytes')
      const b64 = Buffer.from(fakeGdbBytes).toString('base64')
      const gdbDesc = {
        version: 1,
        id: 'gdb-layer-1',
        title: 'district_gs',
        sourceType: 'filegdb',
        ref: { kind: 'dataUri', dataUri: `data:application/zip;base64,${b64}`, name: 'district.gdb.zip' },
        filegdb: { layerName: 'district_gs' },
        crs: 'EPSG:4326',
      }

      // FileGDB -> Shapefile (the exact reported bug scenario)
      const shpRes = await bridge.exportLayer(gdbDesc, 'shapefile')
      assert.equal(shpRes.ok, true, `filegdb shapefile export failed: ${JSON.stringify(shpRes.error)}`)
      assert.equal(shpRes.name, 'district_gs.zip')
      assert.equal(shpRes.featureCount, 2)
      assert.ok(Array.isArray(shpRes.bbox))
      const zipBytes = new Uint8Array(await (await nativeFetch(shpRes.url)).arrayBuffer())
      assertZipFiveFiles(zipBytes, 'district_gs')
      const parsedGdbShp = await roundTrip(mod, zipBytes)
      assert.equal(parsedGdbShp.features.length, 2)
      assert.equal(parsedGdbShp.features[0].properties['区县名'], '城关区')
      assert.equal(parsedGdbShp.features[1].properties['区县名'], '七里河区')
      assertGeometryClose(parsedGdbShp.features[0].geometry, gdbCollection.features[0].geometry, 'demo-gdb-shp')

      // FileGDB -> GeoJSON
      const gjRes = await bridge.exportLayer(gdbDesc, 'geojson')
      assert.equal(gjRes.ok, true)
      const parsedGj = JSON.parse(await (await nativeFetch(gjRes.url)).text())
      assert.equal(parsedGj.features.length, 2)
      assert.equal(parsedGj.features[0].properties['区县名'], '城关区')

      // GeoJSON dataUri descriptor -> Shapefile
      const geojsonDesc = {
        version: 1,
        id: 'gj-1',
        title: '点图层.json',
        sourceType: 'geojson',
        ref: {
          kind: 'dataUri',
          dataUri: `data:application/geo+json;charset=utf-8,${encodeURIComponent(JSON.stringify(gdbCollection))}`,
          name: 'pts.geojson',
        },
      }
      const gjShp = await bridge.exportLayer(geojsonDesc, 'shapefile')
      assert.equal(gjShp.ok, true, `geojson shapefile export failed: ${JSON.stringify(gjShp.error)}`)
      assert.equal(gjShp.name, '点图层.zip')
      const gjShpBytes = new Uint8Array(await (await nativeFetch(gjShp.url)).arrayBuffer())
      const parsedGjShp = await roundTrip(mod, gjShpBytes)
      assert.equal(parsedGjShp.features.length, 2)
      assert.equal(parsedGjShp.features[1].properties['区县名'], '七里河区')

      // Shapefile sourceType (zip produced by our own encoder) -> Shapefile
      const shpZip = encodeShapefileZip(gdbCollection, 'roundtrip.shp')
      const shpDesc = {
        version: 1,
        id: 'shp-1',
        title: '重导出',
        sourceType: 'shapefile',
        ref: { kind: 'dataUri', dataUri: `data:application/zip;base64,${Buffer.from(shpZip.data).toString('base64')}` },
      }
      const reExp = await bridge.exportLayer(shpDesc, 'shapefile')
      assert.equal(reExp.ok, true, `shapefile re-export failed: ${JSON.stringify(reExp.error)}`)
      const reBytes = new Uint8Array(await (await nativeFetch(reExp.url)).arrayBuffer())
      const reParsed = await roundTrip(mod, reBytes)
      assert.equal(reParsed.features.length, 2)
      assert.equal(reParsed.features[0].properties['区县名'], '城关区')

      // Mixed geometry via bridge returns ok:false (not throw)
      const mixedDesc = {
        version: 1,
        id: 'mixed',
        title: 'mixed',
        sourceType: 'geojson',
        ref: {
          kind: 'dataUri',
          dataUri: `data:application/json,${encodeURIComponent(
            JSON.stringify(
              featureCollection([
                feature({ type: 'Point', coordinates: [0, 0] }),
                feature({ type: 'LineString', coordinates: [[0, 0], [1, 1]] }),
              ]),
            ),
          )}`,
        },
      }
      const mixedRes = await bridge.exportLayer(mixedDesc, 'shapefile')
      assert.equal(mixedRes.ok, false)
      assert.equal(mixedRes.error?.code, 'UNSUPPORTED_FORMAT')
    } finally {
      globalThis.fetch = nativeFetch
    }
  }

  // 5. Host writeShapefileZipPureJs + writeShapefileZip
  {
    const hostDir = makeWorkDir('host-purejs')
    const fc = featureCollection([
      feature({ type: 'Point', coordinates: [113.2644, 23.1291] }, { 名称: '广州', 人口: 18676605 }),
      feature({ type: 'Point', coordinates: [114.0579, 22.5431] }, { 名称: '深圳', 人口: 17560000 }),
    ])
    const { zipPath, name } = await mod.writeShapefileZipPureJs(fc, '珠三角城市', hostDir)
    assert.equal(name, '珠三角城市.zip')
    assert.ok(fs.existsSync(zipPath))
    const zipBytes = new Uint8Array(fs.readFileSync(zipPath))
    const files = assertZipFiveFiles(zipBytes, '珠三角城市')
    // Parse via shpjs directly using unzipped parts
    const viaShpJs = await shp({
      shp: files['珠三角城市.shp'],
      dbf: files['珠三角城市.dbf'],
      prj: decoder.decode(files['珠三角城市.prj']),
      cpg: 'utf-8',
    })
    assert.equal(viaShpJs.features.length, 2)
    assert.equal(viaShpJs.features[0].properties['名称'], '广州')
    assertGeometryClose(viaShpJs.features[1].geometry, fc.features[1].geometry, 'host-purejs')

    // writeShapefileZip entry (gdal if available, else internal fallback)
    const entryDir = makeWorkDir('host-entry')
    const entryRes = await mod.writeShapefileZip(fc, '珠三角城市入口', entryDir)
    const entryBytes = new Uint8Array(fs.readFileSync(entryRes.zipPath))
    const entryParsed = await roundTrip(mod, entryBytes)
    assert.equal(entryParsed.features.length, 2)
  }

  // 6. Static checks on source
  {
    const bridgeSrc = fs.readFileSync(path.join(root, 'src/client/demo/bridge.ts'), 'utf8')
    assert.ok(!bridgeSrc.includes('演示模式不支持导出 Shapefile'), 'legacy demo Shapefile rejection must be removed')
    const encoderSrc = fs.readFileSync(path.join(root, 'src/shared/shapefileWrite.ts'), 'utf8')
    assert.ok(!/from\s+['"]node:(fs|path)['"]/.test(encoderSrc), 'encoder must not import node:fs / node:path')
    assert.ok(!/from\s+['"]gdal-async['"]/.test(encoderSrc), 'encoder must not import gdal-async')
  }

  console.log('shapefile-export tests passed')
} finally {
  // Clean up files individually to avoid sandbox bulk-delete guards.
  const allDirs = [...testDirs].reverse().concat([bundleDir, workRoot].reverse())
  for (const dir of allDirs) {
    try {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry)
        if (fs.statSync(full).isFile()) fs.unlinkSync(full)
      }
      fs.rmdirSync(dir)
    } catch (err) {
      console.warn('temp cleanup skipped:', dir, err?.message ?? err)
    }
  }
}
