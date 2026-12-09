import type { GeoError, GeoErrorCode } from './types'

export function geoError(code: GeoErrorCode, message: string, hint?: string): GeoError {
  return hint === undefined ? { code, message } : { code, message, hint }
}

export function isGeoError(value: unknown): value is GeoError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as GeoError).code === 'string' &&
    typeof (value as GeoError).message === 'string'
  )
}

export function toGeoError(value: unknown, fallbackCode: GeoErrorCode = 'CONVERT_FAILED'): GeoError {
  if (isGeoError(value)) return value
  if (value instanceof Error) return geoError(fallbackCode, value.message)
  return geoError(fallbackCode, String(value))
}
