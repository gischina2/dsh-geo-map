/**
 * Download the ArcGIS label fonts into public/fonts for fully offline labeling.
 *
 * The @arcgis/core npm package ships neither the 3D label fonts (woff2) nor the
 * 2D label glyph pages (Mapbox-style glyph PBFs). At runtime the SDK loads:
 *   3D: https://static.arcgis.com/fonts/woff2/<font>.woff2
 *   2D: https://static.arcgis.com/fonts/<fontstack>/<start>-<end>.pbf
 * Run this once while online, then ship public/fonts so deployments never
 * request the CDN.
 *
 * Font usage is governed by Esri's font license; review it before redistribution.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const woff2Dir = path.join(root, 'public/fonts/woff2')
const woff2Names = [
  'arial-unicode-ms-regular',
  'arial-unicode-ms-bold',
  'noto-serif-regular',
  'ubuntu-mono-regular',
  'cabin-sketch-regular',
  'redressed-regular',
]

await mkdir(woff2Dir, { recursive: true })

for (const name of woff2Names) {
  const target = path.join(woff2Dir, `${name}.woff2`)
  if (existsSync(target)) {
    console.log(`[fetch:fonts] 已存在 ${name}.woff2`)
    continue
  }
  const url = `https://static.arcgis.com/fonts/woff2/${name}.woff2`
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) })
    if (!response.ok) {
      console.warn(`[fetch:fonts] 跳过 ${name}: HTTP ${response.status}`)
      continue
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    await writeFile(target, buffer)
    console.log(`[fetch:fonts] ${name}.woff2 (${(buffer.byteLength / 1024 / 1024).toFixed(1)} MB)`)
  } catch (error) {
    // 离线安装不应失败：3D 标注字体可稍后补下。
    console.warn(`[fetch:fonts] 跳过 ${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/*
 * 2D 标注字形：SDK 的二维标注引擎按 256 个码点一页请求
 * `${fontsUrl}/<fontstack>/<start>-<end>.pbf`。中文标注只有 Arial Unicode MS
 * （常规 / 粗体）包含 CJK 字形，其余字体只有拉丁字形，因此仅同步这两套。
 * 跳过谚文音节区（0xAC00–0xD7AF，约 16 MB），中文、英文、标点全量覆盖。
 */
const pbfFonts = ['arial-unicode-ms-regular', 'arial-unicode-ms-bold']
const HANGUL_START = 0xac00
const HANGUL_END = 0xd7af
const pbfRanges = []
for (let start = 0; start <= 0xffff; start += 256) {
  const end = start + 255
  pbfRanges.push({
    range: `${start}-${end}`,
    hangul: start >= HANGUL_START && end <= HANGUL_END,
  })
}

/*
 * 关键：SDK 的字体探测/回退会请求任意码位段的字形页；只要某个 URL
 * 返回非 PBF（例如开发服务器把未知路径回退成 index.html）或 404，
 * 整个字体就会被判为不可用，回退字体也失败时图层会整体不绘制。
 * 因此每套字体的 256 个码位段都必须有文件：
 *   - 有真实字形：写入下载到的 PBF（极小的真实页也保留）；
 *   - 谚文音节区（约 16 MB/套）与下载失败/离线：写入 0 字节空 PBF，
 *     SDK 可正常解析为空字形集，不报错、不拖垮图层（仅该字符无字形）。
 */
const PBF_EMPTY = Buffer.alloc(0)
let downloaded = 0
let kept = 0
let placeholders = 0
let bytes = 0
for (const font of pbfFonts) {
  const dir = path.join(root, 'public/fonts', font)
  await mkdir(dir, { recursive: true })
  let next = 0
  const worker = async () => {
    while (true) {
      const index = next++
      if (index >= pbfRanges.length) return
      const { range, hangul } = pbfRanges[index]
      const target = path.join(dir, `${range}.pbf`)
      if (existsSync(target) && statSync(target).size > 0) {
        kept++
        bytes += statSync(target).size
        continue
      }
      if (hangul) {
        await writeFile(target, PBF_EMPTY)
        placeholders++
        continue
      }
      const url = `https://static.arcgis.com/fonts/${font}/${range}.pbf`
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(30000) })
        if (!response.ok) {
          await writeFile(target, PBF_EMPTY)
          placeholders++
          continue
        }
        const buffer = Buffer.from(await response.arrayBuffer())
        await writeFile(target, buffer)
        downloaded++
        bytes += buffer.byteLength
      } catch (error) {
        console.warn(`[fetch:fonts] 占位 ${font}/${range}: ${error instanceof Error ? error.message : String(error)}`)
        await writeFile(target, PBF_EMPTY)
        placeholders++
      }
    }
  }
  await Promise.all(Array.from({ length: 10 }, worker))
}

console.log(
  `[fetch:fonts] 2D 字形页：新下载 ${downloaded} 个，已有 ${kept} 个，空占位 ${placeholders} 个，有效字节 ${(bytes / 1024 / 1024).toFixed(1)} MB（每套 256 段齐备）。`,
)
console.log('[fetch:fonts] 完成。离线标注请确保 public/fonts 已随包分发。')
