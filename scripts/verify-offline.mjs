/**
 * Offline verification.
 *
 * This is a static gate, not a replacement for a real network-interception test.
 * It fails if the built artifacts contain hard references to the ArcGIS CDN, and
 * warns about other arcgis.com defaults that may be triggered at runtime.
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const checks = []

function check(file, label) {
  const full = path.join(root, file)
  checks.push({ file, label, exists: existsSync(full) })
  return full
}

const client = check('dist/client.js', 'DSH client bundle')
const arcgis = check('dist/arcgis.js', 'ArcGIS vendor bundle')
const theme = check('public/assets/esri/themes/light/main.css', 'ArcGIS light theme')
const font = check('public/fonts/woff2/arial-unicode-ms-regular.woff2', 'ArcGIS 3D label font (arial-unicode-ms)')
// 每套字体的全部 256 个码位段（0–65535）都必须有文件：SDK 的字体探测会按任意
// 码位请求字形页，缺一段（或返回 HTML/404）就会把整层标注连同要素一起拖垮。
for (const fontStack of ['arial-unicode-ms-regular', 'arial-unicode-ms-bold']) {
  for (let start = 0; start <= 0xffff; start += 256) {
    check(`public/fonts/${fontStack}/${start}-${start + 255}.pbf`, `ArcGIS 2D label glyphs (${fontStack} ${start}-${start + 255})`)
  }
}
const demoHtml = check('src/demo/index.html', 'Demo HTML')

let fatal = false
const warn = []

for (const c of checks) {
  if (!c.exists) {
    fatal = true
    console.error(`[FAIL] 缺少 ${c.label}: ${c.file}`)
  }
}

const fatalPatterns = [
  'https://js.arcgis.com',
  'http://js.arcgis.com',
  'https://static.arcgis.com',
  'http://static.arcgis.com',
]
const warnPatterns = [
  'https://www.arcgis.com',
  'https://services.arcgis.com',
  'https://basemaps.arcgis.com',
  'https://elevation3d.arcgis.com',
  'https://tiles.arcgis.com',
]

async function scan(file, label) {
  if (!existsSync(file)) return
  const text = await readFile(file, 'utf8')
  for (const p of fatalPatterns) {
    if (text.includes(p)) {
      fatal = true
      console.error(`[FAIL] ${label} 仍包含硬编码 CDN 引用: ${p}`)
    }
  }
  for (const p of warnPatterns) {
    if (text.includes(p)) warn.push(`${label}: ${p}`)
  }
}

await scan(client, 'dist/client.js')
await scan(arcgis, 'dist/arcgis.js')
await scan(theme, 'public/assets/esri/themes/light/main.css')
if (existsSync(demoHtml)) await scan(demoHtml, 'src/demo/index.html')

for (const item of [...new Set(warn)]) {
  console.warn(`[WARN] 默认 URL（需确认运行期不会请求）: ${item}`)
}

if (fatal) {
  console.error('\n离线校验失败。')
  process.exit(1)
}

console.log('\n离线静态校验通过：无 js.arcgis.com / static.arcgis.com 硬引用。')
console.log('仍需在断网环境用浏览器 Network 面板确认以下域名零请求：')
console.log('  *.arcgis.com, *.arcgisonline.com, elevation3d.arcgis.com, basemaps.arcgis.com')
