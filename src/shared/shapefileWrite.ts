/**
 * Pure TypeScript GeoJSON -> ESRI Shapefile zip encoder (browser + Node).
 *
 * Only depends on `fflate` (zip) and TextEncoder — no `gdal-async`, no Node `fs`.
 * Outputs WGS84 (EPSG:4326) geometry, dBase III DBF encoded in UTF-8 with a
 * matching `.cpg` sidecar and an ESRI `.prj` WKT.
 */
import { zipSync } from 'fflate'
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import { geoError } from '@shared/errors'

const WGS84_PRJ =
  'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]'

const SHP_POINT = 1
const SHP_POLYLINE = 3
const SHP_POLYGON = 5
const SHP_MULTIPOINT = 8

const MAX_DBF_FIELDS = 50
const SAMPLE_FEATURES = 500
const MAX_FIELD_NAME_BYTES = 10
const MAX_STRING_WIDTH = 254

type BBox4 = [number, number, number, number]

export interface ShapefileZipEncodeResult {
  data: Uint8Array
  name: string
  featureCount: number
  bbox?: BBox4
}

interface DbfFieldPlan {
  source: string
  name: string
  type: 'N' | 'C'
  width: number
  decimals: number
}

interface EncodedRecord {
  feature: Feature
  content: Uint8Array
}

interface PreparedParts {
  parts: Array<Array<[number, number]>>
  bbox: BBox4
}

function utf8SizeOfCodePoint(cp: number): number {
  if (cp <= 0x7f) return 1
  if (cp <= 0x7ff) return 2
  if (cp <= 0xffff) return 3
  return 4
}

function utf8ByteLength(text: string): number {
  let bytes = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    bytes += utf8SizeOfCodePoint(cp)
  }
  return bytes
}

/** Truncate a string to at most `maxBytes` UTF-8 bytes without splitting code points. */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  let bytes = 0
  let out = ''
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    const size = utf8SizeOfCodePoint(cp)
    if (bytes + size > maxBytes) break
    out += ch
    bytes += size
  }
  return out
}

/** Clean control / invisible formatting characters out of DBF field names. */
function cleanFieldKey(key: string): string {
  return key
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060\ufeff]/g, '')
    .trim()
}

function expandExponential(text: string): string {
  const match = /^([+-]?)(\d+)(?:\.(\d*))?[eE]([+-]?\d+)$/.exec(text)
  if (!match) return text
  const sign = match[1] === '-' ? '-' : ''
  const intPart = match[2] ?? '0'
  const fracPart = match[3] ?? ''
  const exponent = Number(match[4] ?? '0')
  const digits = intPart + fracPart
  const pointIndex = intPart.length + exponent
  if (pointIndex <= 0) return `${sign}0.${'0'.repeat(-pointIndex)}${digits}`
  if (pointIndex >= digits.length) return `${sign}${digits}${'0'.repeat(pointIndex - digits.length)}`
  return `${sign}${digits.slice(0, pointIndex)}.${digits.slice(pointIndex)}`
}

const MAX_NUMERIC_WIDTH = 24

/**
 * Format a finite number for a DBF N field (max 24 bytes including sign).
 * Normal-range numbers stay plain decimal; very large values use scientific
 * notation (`toExponential`) so magnitude is preserved — never hard-slice digits.
 */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  let text = expandExponential(String(value))
  if (text.length > MAX_NUMERIC_WIDTH) {
    for (let precision = 15; precision >= 0; precision--) {
      const scientific = value.toExponential(precision)
      if (scientific.length <= MAX_NUMERIC_WIDTH && Number.isFinite(Number(scientific))) {
        text = scientific
        break
      }
    }
  }
  return text === '-0' ? '0' : text
}

function toPair(pos: Position | undefined): [number, number] | null {
  if (!pos || pos.length < 2) return null
  const x = Number(pos[0])
  const y = Number(pos[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return [x, y]
}

function computePointsBBox(points: Array<[number, number]>): BBox4 | null {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null
}

function bboxOfPointsList(pointsList: Array<[number, number][]>): BBox4 {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const points of pointsList) {
    for (const [x, y] of points) {
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : [0, 0, 0, 0]
}

/** Signed shoelace area: positive for CCW, negative for CW in standard XY coordinates. */
function signedRingArea(ring: Array<[number, number]>): number {
  let sum = 0
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i]!
    const b = ring[i + 1]!
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum / 2
}

/**
 * Close ring and orient it per ESRI spec: outer rings CW, inner rings (holes) CCW.
 * Returns null when the ring has fewer than 3 distinct-ish vertices.
 */
function normalizeRing(raw: Position[] | undefined, wantClockwise: boolean): Array<[number, number]> | null {
  if (!Array.isArray(raw)) return null
  const points: Array<[number, number]> = []
  for (const item of raw) {
    const pair = toPair(item)
    if (pair) points.push(pair)
  }
  if (points.length < 3) return null
  const first = points[0]!
  const last = points[points.length - 1]!
  if (first[0] !== last[0] || first[1] !== last[1]) {
    points.push([first[0], first[1]])
  }
  if (points.length < 4) return null
  const area = signedRingArea(points)
  // CW has negative shoelace area; CCW has positive area.
  const isClockwise = area < 0
  if (area !== 0 && isClockwise !== wantClockwise) {
    points.reverse()
  }
  return points
}

function prepareParts(geometry: Geometry, shapeType: number): PreparedParts | null {
  if (shapeType === SHP_MULTIPOINT) {
    const coords = (geometry as { coordinates?: Position[] }).coordinates
    if (!Array.isArray(coords)) return null
    const points: Array<[number, number]> = []
    for (const item of coords) {
      const pair = toPair(item)
      if (pair) points.push(pair)
    }
    if (points.length === 0) return null
    const bbox = computePointsBBox(points)
    return bbox ? { parts: [points], bbox } : null
  }

  if (shapeType === SHP_POLYLINE) {
    const rawCoords = (geometry as { coordinates?: unknown }).coordinates
    const rawLines: Position[][] =
      geometry.type === 'LineString'
        ? Array.isArray(rawCoords)
          ? [rawCoords as Position[]]
          : []
        : Array.isArray(rawCoords)
          ? (rawCoords as Position[][]).filter(Array.isArray)
          : []
    const lines: Array<Array<[number, number]>> = []
    for (const line of rawLines) {
      const points: Array<[number, number]> = []
      for (const item of line) {
        const pair = toPair(item)
        if (pair) points.push(pair)
      }
      if (points.length >= 2) lines.push(points)
    }
    if (lines.length === 0) return null
    return { parts: lines, bbox: bboxOfPointsList(lines) }
  }

  if (shapeType === SHP_POLYGON) {
    const rawCoords = (geometry as { coordinates?: unknown }).coordinates
    const rawPolygons: Position[][][] =
      geometry.type === 'Polygon'
        ? Array.isArray(rawCoords)
          ? [rawCoords as Position[][]]
          : []
        : Array.isArray(rawCoords)
          ? (rawCoords as Position[][][]).filter(Array.isArray)
          : []
    const rings: Array<Array<[number, number]>> = []
    for (const polygon of rawPolygons) {
      if (!Array.isArray(polygon) || polygon.length === 0) continue
      const outer = normalizeRing(polygon[0], true)
      if (!outer) continue
      rings.push(outer)
      for (let h = 1; h < polygon.length; h++) {
        const hole = normalizeRing(polygon[h], false)
        if (hole) rings.push(hole)
      }
    }
    if (rings.length === 0) return null
    return { parts: rings, bbox: bboxOfPointsList(rings) }
  }

  return null
}

function writeBox(view: DataView, offset: number, bbox: BBox4): void {
  view.setFloat64(offset, bbox[0], true)
  view.setFloat64(offset + 8, bbox[1], true)
  view.setFloat64(offset + 16, bbox[2], true)
  view.setFloat64(offset + 24, bbox[3], true)
}

/** Encode a single geometry record content (excluding the 8-byte record header). */
function encodeGeometryContent(geometry: Geometry): Uint8Array | null {
  const shapeType = shapeTypeForGeometry(geometry)
  if (shapeType === SHP_POINT) {
    const pair = toPair((geometry as { coordinates?: Position }).coordinates)
    if (!pair) return null
    const bytes = new Uint8Array(20)
    const view = new DataView(bytes.buffer)
    view.setInt32(0, SHP_POINT, true)
    view.setFloat64(4, pair[0], true)
    view.setFloat64(12, pair[1], true)
    return bytes
  }

  const prepared = prepareParts(geometry, shapeType)
  if (!prepared) return null
  const { parts, bbox } = prepared

  if (shapeType === SHP_MULTIPOINT) {
    const flat = parts[0]!
    const contentLength = 40 + flat.length * 16
    const bytes = new Uint8Array(contentLength)
    const view = new DataView(bytes.buffer)
    view.setInt32(0, SHP_MULTIPOINT, true)
    writeBox(view, 4, bbox)
    view.setUint32(36, flat.length, true)
    let offset = 40
    for (const [x, y] of flat) {
      view.setFloat64(offset, x, true)
      view.setFloat64(offset + 8, y, true)
      offset += 16
    }
    return bytes
  }

  let numPoints = 0
  for (const part of parts) numPoints += part.length
  const contentLength = 44 + parts.length * 4 + numPoints * 16
  const bytes = new Uint8Array(contentLength)
  const view = new DataView(bytes.buffer)
  view.setInt32(0, shapeType, true)
  writeBox(view, 4, bbox)
  view.setUint32(36, parts.length, true)
  view.setUint32(40, numPoints, true)
  let pointOffset = 0
  for (let i = 0; i < parts.length; i++) {
    view.setInt32(44 + i * 4, pointOffset, true)
    pointOffset += parts[i]!.length
  }
  let offset = 44 + parts.length * 4
  for (const part of parts) {
    for (const [x, y] of part) {
      view.setFloat64(offset, x, true)
      view.setFloat64(offset + 8, y, true)
      offset += 16
    }
  }
  return bytes
}

function shapeTypeForGeometry(geometry: Geometry): number {
  switch (geometry.type) {
    case 'Point':
      return SHP_POINT
    case 'MultiPoint':
      return SHP_MULTIPOINT
    case 'LineString':
    case 'MultiLineString':
      return SHP_POLYLINE
    case 'Polygon':
    case 'MultiPolygon':
      return SHP_POLYGON
    default:
      throw geoError('UNSUPPORTED_FORMAT', `Shapefile 不支持 ${geometry.type} 几何类型`)
  }
}

function stringifyStringValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'boolean') return raw ? 'true' : 'false'
  if (typeof raw === 'object') {
    try {
      return JSON.stringify(raw) ?? String(raw)
    } catch {
      return String(raw)
    }
  }
  return String(raw)
}

function numericTextValue(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return formatNumber(value)
}

function planDbfFields(features: Feature[]): DbfFieldPlan[] {
  const states = new Map<string, { numeric: boolean; seen: boolean }>()
  for (const feature of features.slice(0, SAMPLE_FEATURES)) {
    const props = (feature.properties ?? {}) as Record<string, unknown>
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined) continue
      const state = states.get(key) ?? { numeric: true, seen: false }
      state.seen = true
      if (!(typeof value === 'number' && Number.isFinite(value))) state.numeric = false
      states.set(key, state)
    }
  }

  const used = new Set<string>()
  const candidates: Array<{ source: string; name: string; numeric: boolean }> = []
  for (const [key, state] of states) {
    if (candidates.length >= MAX_DBF_FIELDS) break
    if (!state.seen) continue
    const cleaned = cleanFieldKey(key) || 'field'
    const base = truncateUtf8(cleaned, MAX_FIELD_NAME_BYTES) || 'field'
    let name = base
    let suffixIndex = 1
    while (used.has(name.toLowerCase())) {
      const suffix = `_${suffixIndex++}`
      name = `${truncateUtf8(base, MAX_FIELD_NAME_BYTES - utf8ByteLength(suffix))}${suffix}`
    }
    used.add(name.toLowerCase())
    candidates.push({ source: key, name, numeric: state.numeric })
  }

  const encoder = new TextEncoder()
  const plan: DbfFieldPlan[] = []
  for (const item of candidates) {
    if (item.numeric) {
      let maxLen = 0
      let decimals = 0
      for (const feature of features) {
        const text = numericTextValue((feature.properties ?? {})[item.source])
        if (text === null) continue
        maxLen = Math.max(maxLen, encoder.encode(text).length)
        const dot = text.indexOf('.')
        if (dot >= 0 && !text.includes('e')) decimals = Math.max(decimals, text.length - dot - 1)
      }
      const width = Math.max(18, Math.min(24, maxLen))
      plan.push({ source: item.source, name: item.name, type: 'N', width, decimals: Math.min(15, decimals) })
    } else {
      let maxLen = 0
      for (const feature of features) {
        const value = stringifyStringValue((feature.properties ?? {})[item.source])
        if (value === null) continue
        const truncated = truncateUtf8(value, MAX_STRING_WIDTH)
        maxLen = Math.max(maxLen, utf8ByteLength(truncated))
      }
      const width = Math.max(1, Math.min(MAX_STRING_WIDTH, maxLen))
      plan.push({ source: item.source, name: item.name, type: 'C', width, decimals: 0 })
    }
  }
  return plan
}

function encodeDbf(features: Feature[], plan: DbfFieldPlan[]): Uint8Array {
  const encoder = new TextEncoder()
  const fieldCount = plan.length
  const headerLength = 32 + fieldCount * 32 + 1
  let recordLength = 1
  for (const field of plan) recordLength += field.width
  const totalLength = headerLength + features.length * recordLength + 1
  const bytes = new Uint8Array(totalLength)
  const view = new DataView(bytes.buffer)

  const now = new Date()
  bytes[0] = 0x03
  bytes[1] = now.getFullYear() - 1900
  bytes[2] = now.getMonth() + 1
  bytes[3] = now.getDate()
  view.setUint32(4, features.length, true)
  view.setUint16(8, headerLength, true)
  view.setUint16(10, recordLength, true)

  for (let i = 0; i < fieldCount; i++) {
    const field = plan[i]!
    const offset = 32 + i * 32
    const nameBytes = encoder.encode(field.name)
    bytes.set(nameBytes.subarray(0, MAX_FIELD_NAME_BYTES), offset)
    // Remaining bytes of the 11-byte name slot stay 0x00 (NUL terminator + padding).
    bytes[offset + 11] = field.type === 'N' ? 0x4e : 0x43
    bytes[offset + 16] = field.width
    bytes[offset + 17] = field.decimals
  }
  bytes[headerLength - 1] = 0x0d

  // Space-fill all record slots (default padding for C fields and blank values).
  bytes.fill(0x20, headerLength, headerLength + features.length * recordLength)

  for (let r = 0; r < features.length; r++) {
    const props = (features[r]!.properties ?? {}) as Record<string, unknown>
    let pos = headerLength + r * recordLength
    bytes[pos] = 0x20 // deletion flag: active record
    pos += 1
    for (const field of plan) {
      const raw = props[field.source]
      if (field.type === 'N') {
        const text = numericTextValue(raw)
        if (text !== null) {
          const rawBytes = encoder.encode(text)
          const slice = rawBytes.length > field.width ? rawBytes.subarray(0, field.width) : rawBytes
          bytes.set(slice, pos + field.width - slice.length)
        }
      } else {
        const value = stringifyStringValue(raw)
        if (value !== null) {
          const truncated = truncateUtf8(value, field.width)
          bytes.set(encoder.encode(truncated), pos)
        }
      }
      pos += field.width
    }
  }

  bytes[totalLength - 1] = 0x1a
  return bytes
}

function writeFileHeader(
  bytes: Uint8Array,
  shapeType: number,
  fileLengthBytes: number,
  bbox: BBox4,
): DataView {
  const view = new DataView(bytes.buffer)
  view.setInt32(0, 9994, false) // magic, big-endian
  // offsets 4..20: 5 unused uint32 big-endian values remain 0
  view.setInt32(24, Math.floor(fileLengthBytes / 2), false) // file length in 16-bit words, BE
  view.setInt32(28, 1000, true) // version, little-endian
  view.setInt32(32, shapeType, true) // shape type, little-endian
  writeBox(view, 36, bbox) // Xmin, Ymin, Xmax, Ymax
  return view
}

function encodeShpAndShx(records: EncodedRecord[], shapeType: number, bbox: BBox4): { shp: Uint8Array; shx: Uint8Array } {
  let shpLength = 100
  for (const record of records) shpLength += 8 + record.content.byteLength
  const shxLength = 100 + records.length * 8
  const shp = new Uint8Array(shpLength)
  const shx = new Uint8Array(shxLength)
  writeFileHeader(shp, shapeType, shpLength, bbox)
  const shxView = writeFileHeader(shx, shapeType, shxLength, bbox)

  const shpView = new DataView(shp.buffer)
  let offset = 100
  for (let i = 0; i < records.length; i++) {
    const content = records[i]!.content
    const contentBytes = content.byteLength
    shpView.setInt32(offset, i + 1, false) // record number starts at 1, BE
    shpView.setInt32(offset + 4, contentBytes / 2, false) // content length in 16-bit words, BE
    shp.set(content, offset + 8)

    shxView.setInt32(100 + i * 8, offset / 2, false) // record offset in 16-bit words, BE
    shxView.setInt32(100 + i * 8 + 4, contentBytes / 2, false) // content length in 16-bit words, BE
    offset += 8 + contentBytes
  }

  return { shp, shx }
}

/**
 * Encode a GeoJSON FeatureCollection into a zipped ESRI Shapefile (EPSG:4326).
 *
 * - LineString + MultiLineString may share one export (PolyLine, SHP type 3);
 * - Polygon + MultiPolygon may share one export (Polygon, SHP type 5);
 * - Point (1) and MultiPoint (8) are distinct SHP shape types and cannot mix;
 * - GeometryCollection and mixed SHP shape types throw `UNSUPPORTED_FORMAT`.
 */
export function encodeShapefileZip(
  collection: FeatureCollection,
  baseName: string,
): ShapefileZipEncodeResult {
  const candidates = (collection?.features ?? []).filter(feature => Boolean(feature && feature.geometry))
  if (candidates.length === 0) {
    throw geoError('UNSUPPORTED_FORMAT', '没有可导出的要素（缺少几何）')
  }

  const shpTypes = new Set<number>()
  const geometryKinds: string[] = []
  for (const feature of candidates) {
    const geometry = feature.geometry!
    const shpType = shapeTypeForGeometry(geometry)
    shpTypes.add(shpType)
    if (!geometryKinds.includes(geometry.type)) geometryKinds.push(geometry.type)
  }
  if (shpTypes.size > 1) {
    throw geoError(
      'UNSUPPORTED_FORMAT',
      `混合几何类型（${geometryKinds.join(' / ')}）无法写入单个 Shapefile`,
      '请按几何类型拆分为多个图层后再导出',
    )
  }

  const shapeType = [...shpTypes][0]!
  const records: EncodedRecord[] = []
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const feature of candidates) {
    const content = encodeGeometryContent(feature.geometry!)
    if (!content) continue
    records.push({ feature, content })
    // Scan every coordinate in content to accumulate a robust global bbox.
    const view = new DataView(content.buffer, content.byteOffset, content.byteLength)
    if (shapeType === SHP_POINT) {
      const x = view.getFloat64(4, true)
      const y = view.getFloat64(12, true)
      if (Number.isFinite(x) && Number.isFinite(y)) {
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
    } else {
      const numPoints = shapeType === SHP_MULTIPOINT ? view.getUint32(36, true) : view.getUint32(40, true)
      const numParts = shapeType === SHP_MULTIPOINT ? 0 : view.getUint32(36, true)
      let offset = 44 + numParts * 4
      if (shapeType === SHP_MULTIPOINT) offset = 40
      for (let i = 0; i < numPoints; i++) {
        const x = view.getFloat64(offset, true)
        const y = view.getFloat64(offset + 8, true)
        if (Number.isFinite(x) && Number.isFinite(y)) {
          minX = Math.min(minX, x)
          minY = Math.min(minY, y)
          maxX = Math.max(maxX, x)
          maxY = Math.max(maxY, y)
        }
        offset += 16
      }
    }
  }

  if (records.length === 0) {
    throw geoError('UNSUPPORTED_FORMAT', '没有可导出的要素（缺少几何）')
  }

  const bbox: BBox4 = [minX, minY, maxX, maxY]
  const { shp, shx } = encodeShpAndShx(records, shapeType, bbox)
  const keptFeatures = records.map(record => record.feature)
  const dbf = encodeDbf(keptFeatures, planDbfFields(keptFeatures))
  const prjBytes = new TextEncoder().encode(WGS84_PRJ)
  const cpgBytes = new TextEncoder().encode('UTF-8')

  const safeBase =
    baseName
      .replace(/\.(shp|zip|geojson|json)$/i, '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .trim() || 'export'

  const data = zipSync(
    {
      [`${safeBase}.shp`]: shp,
      [`${safeBase}.shx`]: shx,
      [`${safeBase}.dbf`]: dbf,
      [`${safeBase}.prj`]: prjBytes,
      [`${safeBase}.cpg`]: cpgBytes,
    },
    { level: 6 },
  )

  return {
    data,
    name: `${safeBase}.zip`,
    featureCount: keptFeatures.length,
    bbox,
  }
}
