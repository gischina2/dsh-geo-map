import wellknown from 'wellknown'
import proj4 from 'proj4'
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import type { CsvOptions } from '@shared/types'
import { geoError } from '@shared/errors'

function detectDelimiter(line: string): string {
  const candidates = [',', ';', '\t', '|']
  return candidates.sort((a, b) => line.split(b).length - line.split(a).length)[0] ?? ','
}

/** Minimal RFC4180-ish parser with quoted fields and escaped quotes. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }

    if (char === '"') {
      quoted = true
      continue
    }
    if (char === delimiter) {
      row.push(field)
      field = ''
      continue
    }
    if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      continue
    }
    if (char === '\r') continue
    field += char
  }

  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter(item => item.length > 0 && !(item.length === 1 && item[0] === ''))
}

function toValue(raw: string): string | number | boolean | null {
  const value = raw.trim()
  if (value === '') return null
  if (value === 'true') return true
  if (value === 'false') return false
  const num = Number(value)
  return Number.isFinite(num) && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value) ? num : value
}

function projectGeometry(geometry: Geometry, sourceCrs: string): Geometry {
  if (!sourceCrs || sourceCrs.toUpperCase() === 'EPSG:4326') return geometry
  const project = (coordinate: number[]): number[] => {
    const [x, y] = coordinate
    if (typeof x !== 'number' || typeof y !== 'number') return coordinate
    const [lon, lat] = proj4(sourceCrs, 'EPSG:4326', [x, y])
    return [lon!, lat!]
  }

  const walk = (input: any): any => {
    if (!Array.isArray(input)) return input
    if (typeof input[0] === 'number') return project(input)
    return input.map(walk)
  }

  return { ...geometry, coordinates: walk((geometry as any).coordinates) } as Geometry
}

export function convertCsvToGeoJson(
  rawText: string,
  options: CsvOptions,
  maxFeatures: number,
  sourceCrs = 'EPSG:4326',
): FeatureCollection {
  const text = rawText.replace(/^\uFEFF/, '')
  const firstLine = text.split(/\r?\n/).find(line => line.trim() !== '') ?? ''
  const delimiter = options.delimiter ?? detectDelimiter(firstLine)
  const rows = parseDelimited(text, delimiter)
  if (rows.length === 0) throw geoError('INVALID_CSV', 'CSV 为空')

  const hasHeader = options.hasHeader !== false
  const header = hasHeader ? rows[0]!.map(item => item.trim()) : rows[0]!.map((_, index) => `col${index}`)
  const body = hasHeader ? rows.slice(1) : rows

  const lower = header.map(item => item.toLowerCase())
  const findIndex = (names: string[]) => lower.findIndex(item => names.includes(item))
  // 探测阶段保存的列名是小写（如 y），而源表头可能是 Y；优先精确匹配，再按小写匹配。
  const indexOfField = (name: string | undefined) => {
    if (!name) return -1
    const direct = header.indexOf(name)
    if (direct >= 0) return direct
    const target = name.trim().toLowerCase()
    return lower.findIndex(item => item === target)
  }

  const wktField = options.wktField ?? header[findIndex(['wkt', 'geometry', 'geom', 'the_geom', 'shape'])]
  const longitudeIndex = options.longitudeField
    ? indexOfField(options.longitudeField)
    : findIndex(['lon', 'lng', 'long', 'longitude', 'x'])
  const latitudeIndex = options.latitudeField
    ? indexOfField(options.latitudeField)
    : findIndex(['lat', 'latitude', 'y'])

  const geometryKind = options.geometryKind ?? (wktField ? 'wkt' : 'coordinates')
  if (geometryKind === 'wkt' && !wktField) throw geoError('INVALID_CSV', 'CSV 未找到 WKT 列')
  if (geometryKind === 'coordinates' && (longitudeIndex < 0 || latitudeIndex < 0)) {
    throw geoError('INVALID_CSV', 'CSV 未找到经纬度列')
  }

  const features: Feature[] = []
  for (const row of body) {
    if (features.length >= maxFeatures) break
    let geometry: Geometry | null = null

    if (geometryKind === 'wkt') {
      const wktIndex = indexOfField(wktField)
      const wkt = row[wktIndex]
      if (wkt) {
        try {
          geometry = wellknown.parse(wkt) as Geometry | null
        } catch {
          geometry = null
        }
      }
    } else {
      const lon = Number(row[longitudeIndex])
      const lat = Number(row[latitudeIndex])
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        geometry = { type: 'Point', coordinates: [lon, lat] }
      }
    }

    if (!geometry) continue
    geometry = projectGeometry(geometry, sourceCrs)

    const properties: Record<string, unknown> = {}
    header.forEach((name, index) => {
      if (name === wktField) return
      if (geometryKind === 'coordinates' && (index === longitudeIndex || index === latitudeIndex)) return
      properties[name] = toValue(row[index] ?? '')
    })

    features.push({ type: 'Feature', geometry, properties })
  }

  if (features.length === 0) throw geoError('INVALID_CSV', 'CSV 没有解析出有效要素')
  return { type: 'FeatureCollection', features }
}
