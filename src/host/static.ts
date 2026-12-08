import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.pbf': 'application/x-protobuf',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
  '.geojson': 'application/geo+json',
  '.csv': 'text/csv; charset=utf-8',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.xml': 'application/xml; charset=utf-8',
}

export function contentType(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

export async function serveFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  cache: 'immutable' | 'short' = 'short',
): Promise<void> {
  let stat
  try {
    stat = await fs.stat(filePath)
  } catch {
    res.statusCode = 404
    res.end('Not Found')
    return
  }
  if (!stat.isFile()) {
    res.statusCode = 404
    res.end('Not Found')
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Type', contentType(filePath))
  res.setHeader('Content-Length', String(stat.size))
  res.setHeader(
    'Cache-Control',
    cache === 'immutable' ? 'public, max-age=31536000, immutable' : 'private, max-age=60',
  )

  if (req.method === 'HEAD') {
    res.end()
    return
  }

  createReadStream(filePath)
    .on('error', () => {
      if (!res.headersSent) res.statusCode = 500
      res.end()
    })
    .pipe(res)
}
