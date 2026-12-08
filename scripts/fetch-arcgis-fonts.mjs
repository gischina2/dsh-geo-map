/**
 * Optional: download the ArcGIS 3D label fonts (woff2) into public/fonts/woff2.
 *
 * The @arcgis/core npm package does not ship these fonts; the SDK normally
 * fetches them from https://static.arcgis.com/fonts at runtime. To keep a
 * deployment fully offline, run this once while online, then ship public/fonts.
 *
 * Font usage is governed by Esri's font license; review it before redistribution.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const outDir = path.join(root, 'public/fonts/woff2')
const names = [
  'arial-unicode-ms-regular',
  'arial-unicode-ms-bold',
  'noto-serif-regular',
  'ubuntu-mono-regular',
  'cabin-sketch-regular',
  'redressed-regular',
]

await mkdir(outDir, { recursive: true })

for (const name of names) {
  const target = path.join(outDir, `${name}.woff2`)
  if (existsSync(target)) {
    console.log(`[fetch:fonts] 已存在 ${name}.woff2`)
    continue
  }
  const url = `https://static.arcgis.com/fonts/woff2/${name}.woff2`
  const response = await fetch(url)
  if (!response.ok) {
    console.warn(`[fetch:fonts] 跳过 ${name}: HTTP ${response.status}`)
    continue
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  await writeFile(target, buffer)
  console.log(`[fetch:fonts] ${name}.woff2 (${(buffer.byteLength / 1024 / 1024).toFixed(1)} MB)`)
}

console.log('[fetch:fonts] 完成。部署时把 public/fonts/woff2 一起打包。')
