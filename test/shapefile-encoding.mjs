/**
 * Shapefile zip DBF encoding regression tests:
 * - GBK DBF without .cpg no longer becomes U+FFFD label garbage;
 * - .cpg numeric code page (936) / explicit UTF-8 / wrong .cpg handled;
 * - UTF-8 DBF (with or without .cpg) unaffected;
 * - Chinese GBK field names, multi-layer zip and host convertShapefileZip.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { zipSync } from 'fflate'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(root, '.temp', 'shapefile-enc-test-'))

// Build a GBK encoder from TextDecoder('gbk') reverse lookup (no iconv dependency).
function buildGbkEncoder() {
  const dec = new TextDecoder('gbk')
  const map = new Map()
  for (let hi = 0x81; hi <= 0xfe; hi++) {
    for (let lo = 0x40; lo <= 0xfe; lo++) {
      if (lo === 0x7f) continue
      const ch = dec.decode(Uint8Array.of(hi, lo))
      if (!ch || ch === '\ufffd' || ch.length !== 1) continue
      if (!map.has(ch)) map.set(ch, [hi, lo])
    }
  }
  return text => {
    const bytes = []
    for (const ch of text) {
      const code = ch.codePointAt(0)
      if (code < 0x80) {
        bytes.push(code)
      } else {
        const pair = map.get(ch)
        if (!pair) throw new Error(`No GBK mapping for ${ch}`)
        bytes.push(...pair)
      }
    }
    return Uint8Array.from(bytes)
  }
}

const gbkBytes = buildGbkEncoder()

function buildDbf(rows, fieldDefs, encoding = 'utf-8') {
  const encodeFieldName = name => {
    const out = new Uint8Array(11)
    const raw = encoding === 'gbk' ? gbkBytes(name) : new TextEncoder().encode(name)
    out.set(raw.subarray(0, 10), 0)
    return out
  }
  const fields = fieldDefs.map(f => ({ ...f, byteLen: f.len ?? 20 }))
  const headerLen = 32 + fields.length * 32 + 1
  const recordLen = 1 + fields.reduce((sum, f) => sum + f.byteLen, 0)
  const total = headerLen + rows.length * recordLen + 1
  const buf = new Uint8Array(total)
  const view = new DataView(buf.buffer)
  buf[0] = 3
  buf[1] = 26
  buf[2] = 12
  buf[3] = 25
  view.setUint32(4, rows.length, true)
  view.setUint16(8, headerLen, true)
  view.setUint16(10, recordLen, true)

  fields.forEach((f, i) => {
    const off = 32 + i * 32
    buf.set(encodeFieldName(f.name), off)
    buf[off + 11] = 'C'.charCodeAt(0)
    buf[off + 16] = f.byteLen
  })
  buf[headerLen - 1] = 0x0d

  rows.forEach((row, r) => {
    let pos = headerLen + r * recordLen
    buf[pos++] = 0x20
    for (const f of fields) {
      const value = String(row[f.name] ?? '')
      const raw = encoding === 'gbk' ? gbkBytes(value) : new TextEncoder().encode(value)
      buf.fill(0x20, pos, pos + f.byteLen)
      buf.set(raw.subarray(0, f.byteLen), pos)
      pos += f.byteLen
    }
  })
  buf[total - 1] = 0x1a
  return buf
}

function buildShpPolygons(rings) {
  let totalLen = 100
  const recordSizes = rings.map(ring => 8 + 48 + ring.length * 16)
  const buf = new ArrayBuffer(100 + recordSizes.reduce((a, b) => a + b, 0))
  const view = new DataView(buf)
  view.setInt32(0, 9994, false)
  view.setInt32(28, 1000, true)
  view.setInt32(32, 5, true)
  rings.forEach((ring, idx) => {
    const xs = ring.map(p => p[0])
    const ys = ring.map(p => p[1])
    const bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    const contentLen = 48 + ring.length * 16
    const recOff = totalLen
    view.setInt32(recOff, idx + 1, false)
    view.setInt32(recOff + 4, contentLen / 2, false)
    view.setInt32(recOff + 8, 5, true)
    bbox.forEach((v, i) => view.setFloat64(recOff + 12 + i * 8, v, true))
    view.setInt32(recOff + 44, 1, true)
    view.setInt32(recOff + 48, ring.length, true)
    view.setInt32(recOff + 52, 0, true)
    ring.forEach((pt, i) => {
      view.setFloat64(recOff + 56 + i * 16, pt[0], true)
      view.setFloat64(recOff + 64 + i * 16, pt[1], true)
    })
    totalLen += 8 + contentLen
  })
  view.setFloat64(36, 103, true)
  view.setFloat64(44, 35, true)
  view.setFloat64(52, 105, true)
  view.setFloat64(60, 37, true)
  view.setInt32(24, totalLen / 2, false)
  return new Uint8Array(buf)
}

const WKT_4326 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]'

function makeLayerZip(shpBaseName, rows, fields, dbfEncoding, cpgText, dirPrefix = '') {
  const base = `${dirPrefix}${shpBaseName}`
  const files = {
    [`${base}.shp`]: buildShpPolygons(
      rows.map((_, i) => {
        const dx = i * 0.1
        return [[103 + dx, 35], [105 + dx, 35], [105 + dx, 37], [103 + dx, 37]]
      }),
    ),
    [`${base}.dbf`]: buildDbf(rows, fields, dbfEncoding),
    [`${base}.prj`]: new TextEncoder().encode(WKT_4326),
  }
  if (cpgText !== undefined) files[`${base}.cpg`] = new TextEncoder().encode(cpgText)
  return zipSync(files)
}

function assertNoReplacement(collection, label) {
  assert(collection.features.length > 0, `${label}: expected features`)
  for (const f of collection.features) {
    for (const [k, v] of Object.entries(f.properties ?? {})) {
      assert(!k.includes('\ufffd'), `${label}: key has replacement char: ${k}`)
      if (typeof v === 'string') assert(!v.includes('\ufffd'), `${label}: value has replacement char: ${k}=${v}`)
    }
  }
}

try {
  const entry = path.join(tempDir, 'entry.ts')
  fs.writeFileSync(
    entry,
    [
      "export * from '@shared/shapefileZip'",
      "export { convertShapefileZip } from '@host/convert/shapefile'",
    ].join('\n'),
    'utf8',
  )
  const outfile = path.join(tempDir, 'bundle.mjs')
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
    },
    logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(outfile).href)

  // 1. Pure GBK DBF without .cpg (the reported bug: 行政区划nx.zip)
  const gbkRows = [
    { NAME: '白银市', NOTE: '平川区（试点）' },
    { NAME: '兰州市', NOTE: '城关区' },
  ]
  const fields = [{ name: 'NAME', len: 30 }, { name: 'NOTE', len: 40 }]
  const gbkZip = makeLayerZip('行政区划nx', gbkRows, fields, 'gbk')
  assert.equal(mod.detectDbfEncoding(buildDbf(gbkRows, fields, 'gbk')), 'gb18030')
  const gbkFc = await mod.parseShapefileZipFeatures(gbkZip, 100)
  assertNoReplacement(gbkFc, 'gbk-no-cpg')
  assert.equal(gbkFc.features[0].properties.NAME, '白银市')
  assert.equal(gbkFc.features[1].properties.NOTE, '城关区')
  assert.deepEqual(gbkFc.features[0].geometry.coordinates[0][0], [103, 35])

  // 2. UTF-8 without and with .cpg
  const utf8Rows = [{ NAME: '兰州市', NOTE: '七里河区' }]
  const utf8Zip = makeLayerZip('utf8layer', utf8Rows, fields, 'utf-8')
  const utf8Fc = await mod.parseShapefileZipFeatures(utf8Zip, 100)
  assertNoReplacement(utf8Fc, 'utf8-no-cpg')
  assert.equal(utf8Fc.features[0].properties.NAME, '兰州市')
  const utf8CpgFc = await mod.parseShapefileZipFeatures(makeLayerZip('u', utf8Rows, fields, 'utf-8', 'UTF-8'), 100)
  assert.equal(utf8CpgFc.features[0].properties.NOTE, '七里河区')

  // 3. Numeric .cpg '936' and .cpg 'GBK' on GBK bytes (also avoids shpjs Uint8Array cpg .trim() crash)
  for (const cpg of ['936', 'GBK']) {
    const fc = await mod.parseShapefileZipFeatures(makeLayerZip('gbkcpg', gbkRows, fields, 'gbk', cpg), 100)
    assertNoReplacement(fc, `gbk-cpg-${cpg}`)
    assert.equal(fc.features[0].properties.NAME, '白银市')
  }

  // 4. Wrong .cpg declaring UTF-8 on GBK DBF still falls back to GB18030
  const wrongCpgFc = await mod.parseShapefileZipFeatures(makeLayerZip('wrong', gbkRows, fields, 'gbk', 'UTF-8'), 100)
  assertNoReplacement(wrongCpgFc, 'wrong-cpg')
  assert.equal(wrongCpgFc.features[0].properties.NOTE, '平川区（试点）')

  // 5. Chinese GBK field names
  const cnFieldRows = [{ 名称: '定西市' }]
  const cnFieldFc = await mod.parseShapefileZipFeatures(
    makeLayerZip('cnfield', cnFieldRows, [{ name: '名称', len: 20 }], 'gbk'),
    100,
  )
  assertNoReplacement(cnFieldFc, 'cn-field-name')
  assert.equal(cnFieldFc.features[0].properties['名称'], '定西市')

  // 6. Multi-layer zip mixing UTF-8 and GBK layers in subdirectories
  const utf8Part = makeLayerZip('a', utf8Rows, fields, 'utf-8', undefined, 'sub1/')
  const gbkPart = makeLayerZip('b', gbkRows, fields, 'gbk', undefined, 'sub2/')
  // Merge two zip byte maps manually for a multi-layer archive.
  const { unzipSync } = await import('fflate')
  const multiZip = zipSync({ ...unzipSync(utf8Part), ...unzipSync(gbkPart) })
  const multiFc = await mod.parseShapefileZipFeatures(multiZip, 100)
  assert.equal(multiFc.features.length, 3)
  assertNoReplacement(multiFc, 'multi-layer')

  // 7. Host convertShapefileZip path uses the same logic
  const hostFc = await mod.convertShapefileZip(gbkZip, 100)
  assertNoReplacement(hostFc, 'host-convertShapefileZip')
  assert.equal(hostFc.features[0].properties.NAME, '白银市')

  // 8. Invalid zip rejects cleanly
  await assert.rejects(() => mod.parseShapefileZipFeatures(zipSync({ 'a.txt': new Uint8Array([1]) }), 10))

  console.log('shapefile-encoding tests passed')
} finally {
  // Best-effort cleanup: sandbox bulk-delete guards must not fail passing tests.
  try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch (err) { console.warn('temp cleanup skipped:', err?.message ?? err) }
}
