import { promises as fs } from 'node:fs'
import path from 'node:path'
import { zipSync } from 'fflate'
import type { Feature, FeatureCollection } from 'geojson'
import { geoError } from '@shared/errors'
import { encodeShapefileZip } from '@shared/shapefileWrite'
import { loadGdal as loadGdalShared } from './gdal'

/* eslint-disable @typescript-eslint/no-explicit-any */

async function loadGdal(): Promise<any> {
  try {
    return await loadGdalShared()
  } catch (error) {
    throw geoError(
      'GDAL_UNAVAILABLE',
      `导出 Shapefile 需要 gdal-async: ${error instanceof Error ? error.message : String(error)}`,
      '在 dsh profile 中安装 gdal-async（dsh plugin --profile <name> add gdal-async）',
    )
  }
}

const WKB_TYPES: Record<string, string> = {
  Point: 'wkbPoint',
  MultiPoint: 'wkbMultiPoint',
  LineString: 'wkbLineString',
  MultiLineString: 'wkbMultiLineString',
  Polygon: 'wkbPolygon',
  MultiPolygon: 'wkbMultiPolygon',
}

interface FieldPlan {
  source: string
  name: string
  type: 'real' | 'integer' | 'string'
}

/** Shapefile/DBF field names are limited to 10 characters and must be unique. */
function planFields(features: Feature[]): FieldPlan[] {
  const states = new Map<string, { numeric: boolean; boolean: boolean }>()
  for (const feature of features.slice(0, 500)) {
    for (const [key, value] of Object.entries(feature.properties ?? {})) {
      if (value === null || value === undefined) continue
      const state = states.get(key) ?? { numeric: true, boolean: true }
      if (typeof value === 'number' && Number.isFinite(value)) state.boolean = false
      else if (typeof value === 'boolean') state.numeric = false
      else {
        state.numeric = false
        state.boolean = false
      }
      states.set(key, state)
    }
  }

  const used = new Set<string>()
  const plan: FieldPlan[] = []
  for (const [key, state] of states) {
    if (plan.length >= 50) break
    const base = key.replace(/[^\w]/g, '_').slice(0, 10) || 'field'
    let name = base
    let index = 1
    while (used.has(name.toLowerCase())) {
      name = `${base.slice(0, 8)}_${index++}`.slice(0, 10)
    }
    used.add(name.toLowerCase())
    plan.push({ source: key, name, type: state.numeric ? 'real' : state.boolean ? 'integer' : 'string' })
  }
  return plan
}

function fieldValue(field: FieldPlan, raw: unknown): unknown {
  if (field.type === 'string') {
    if (raw && typeof raw === 'object') return JSON.stringify(raw)
    return String(raw)
  }
  if (field.type === 'integer') return raw ? 1 : 0
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

/**
 * Pure-JS fallback when gdal-async native bindings are missing or ABI-incompatible.
 * Uses the shared GeoJSON -> Shapefile encoder (fflate zip only, no native deps).
 */
export async function writeShapefileZipPureJs(
  collection: FeatureCollection,
  baseName: string,
  dir: string,
): Promise<{ zipPath: string; name: string }> {
  const { data, name } = encodeShapefileZip(collection, baseName)
  const zipPath = path.join(dir, name)
  await fs.writeFile(zipPath, data)
  return { zipPath, name }
}

/**
 * Write a FeatureCollection to an ESRI Shapefile (EPSG:4326) and zip the
 * sidecar files. Uses gdal-async when available; falls back to a pure-JS
 * encoder automatically when gdal-async cannot be loaded.
 */
export async function writeShapefileZip(
  collection: FeatureCollection,
  baseName: string,
  dir: string,
): Promise<{ zipPath: string; name: string }> {
  let gdal: any
  try {
    gdal = await loadGdal()
  } catch {
    return writeShapefileZipPureJs(collection, baseName, dir)
  }
  const features = collection.features.filter(feature => feature && feature.geometry)
  if (features.length === 0) {
    throw geoError('UNSUPPORTED_FORMAT', '没有可导出的要素（缺少几何）')
  }

  const kinds = new Set(features.map(feature => feature.geometry!.type))
  if (kinds.size > 1) {
    throw geoError(
      'UNSUPPORTED_FORMAT',
      `混合几何类型（${[...kinds].join(' / ')}）无法写入单个 Shapefile`,
      '请按几何类型拆分为多个图层后再导出',
    )
  }
  const wkbName = WKB_TYPES[[...kinds][0]!]
  if (!wkbName) {
    throw geoError('UNSUPPORTED_FORMAT', `Shapefile 不支持 ${[...kinds][0]} 几何类型`)
  }

  const safeBase = baseName.replace(/[\\/:*?"<>|]/g, '_') || 'export'
  const shpPath = path.join(dir, `${safeBase}.shp`)
  // gdal-async 的 openAsync 会把 'w' 误判为栅格创建参数；矢量创建使用同步 open。
  const dataset = gdal.open(shpPath, 'w', 'ESRI Shapefile')
  try {
    const srs = gdal.SpatialReference.fromEPSG(4326)
    const layer = dataset.layers.create(safeBase, srs, gdal[wkbName], ['ENCODING=UTF-8'])
    const plan = planFields(features)
    for (const field of plan) {
      const type = field.type === 'real' ? gdal.OFTReal : field.type === 'integer' ? gdal.OFTInteger : gdal.OFTString
      layer.fields.add(new gdal.FieldDefn(field.name, type))
    }
    for (const feature of features) {
      const out = new gdal.Feature(layer)
      for (const field of plan) {
        const raw = (feature.properties ?? {})[field.source]
        if (raw === null || raw === undefined) continue
        const value = fieldValue(field, raw)
        if (value !== null) out.fields.set(field.name, value)
      }
      out.setGeometry(gdal.Geometry.fromGeoJson(feature.geometry))
      layer.features.add(out)
    }
  } finally {
    dataset.close()
  }

  const entries = await fs.readdir(dir)
  const files: Record<string, Uint8Array> = {}
  for (const entry of entries) {
    if (!entry.startsWith(`${safeBase}.`)) continue
    if (!/\.(shp|shx|dbf|prj|cpg)$/i.test(entry)) continue
    files[entry] = new Uint8Array(await fs.readFile(path.join(dir, entry)))
  }
  if (!files[`${safeBase}.shp`]) {
    throw geoError('CONVERT_FAILED', 'Shapefile 生成失败：缺少 .shp 文件')
  }

  const zipPath = path.join(dir, `${safeBase}.zip`)
  await fs.writeFile(zipPath, zipSync(files, { level: 6 }))
  return { zipPath, name: `${safeBase}.zip` }
}
