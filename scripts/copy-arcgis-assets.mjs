/**
 * Copy ArcGIS runtime assets and label fonts into public/.
 *
 * Source of truth is the installed @arcgis/core, so the assets version always
 * matches the JavaScript modules. cpx is intentionally replaced with fs.cp +
 * robocopy fallback because Windows asset paths frequently exceed MAX_PATH.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const coreDir = path.join(root, 'node_modules/@arcgis/core')
const assetsSrc = path.join(coreDir, 'assets')
const assetsDst = path.join(root, 'public/assets')
const fontsDst = path.join(root, 'public/fonts')
const force = process.argv.includes('--force')

if (!existsSync(coreDir)) {
  console.error('[copy:assets] @arcgis/core 未安装，请先 npm install')
  process.exit(1)
}

const corePkg = JSON.parse(await readFile(path.join(coreDir, 'package.json'), 'utf8'))
const stampFile = path.join(assetsDst, '.dsh-geo-arcgis-version')
const themeCss = path.join(assetsDst, 'esri/themes/light/main.css')

if (!force && existsSync(stampFile) && existsSync(themeCss)) {
  const existing = (await readFile(stampFile, 'utf8')).trim()
  if (existing === corePkg.version) {
    console.log(`[copy:assets] 已是最新版本 ${corePkg.version}，跳过（--force 可强制重拷）`)
    process.exit(0)
  }
}

async function copyDir(src, dst) {
  try {
    await rm(dst, { recursive: true, force: true })
    await mkdir(path.dirname(dst), { recursive: true })
    await cp(src, dst, { recursive: true, force: true, verbatimSymlinks: false })
  } catch (error) {
    if (process.platform !== 'win32') throw error
    console.warn('[copy:assets] fs.cp 失败，回退 robocopy:', error.message)
    const result = spawnSync('robocopy', [src, dst, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1'], {
      stdio: 'inherit',
    })
    if (result.status !== null && result.status > 7) {
      throw new Error(`robocopy failed with exit code ${result.status}`)
    }
  }
}

await copyDir(assetsSrc, assetsDst)
await writeFile(stampFile, `${corePkg.version}\n`, 'utf8')

// The theme UI fonts are inside public/assets/esri/themes/base/fonts and are
// referenced by the theme CSS. public/fonts is reserved for esriConfig.fontsUrl
// (/fonts/woff2/*.woff2), which ArcGIS uses for 3D text labels.
const labelFont = path.join(fontsDst, 'woff2/arial-unicode-ms-regular.woff2')
if (!existsSync(labelFont)) {
  console.warn(
    '[copy:assets] 缺少 public/fonts/woff2/arial-unicode-ms-regular.woff2；3D 文字标注会回退。可运行 npm run fetch:fonts（联网）或手动放入。',
  )
} else {
  console.log('[copy:assets] 3D 标注字体: public/fonts/woff2/arial-unicode-ms-*.woff2')
}

console.log(`[copy:assets] ArcGIS ${corePkg.version} -> public/assets, public/fonts`)
