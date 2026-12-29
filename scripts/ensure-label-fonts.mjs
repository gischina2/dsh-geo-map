/**
 * Ensure the offline label woff2 fonts exist before `npm run build`.
 *
 * Fast path (normal dev machine after one generation): manifest schema matches and
 * all 20 generated woff2 files exist → exits in milliseconds without spawning Python.
 *
 * Slow path (fresh clone / missing outputs): on Windows with the local system fonts
 * and a Python that has `fonttools` + `brotli`, runs scripts/build-label-woff2.py.
 * On non-Windows or without Python/fonttools, prints a clear warning and exits 0 so
 * `npm run build` is never blocked; `npm test` also tolerates missing binaries.
 *
 * Usage:
 *   node scripts/ensure-label-fonts.mjs           # fill missing / stale outputs
 *   node scripts/ensure-label-fonts.mjs --force   # force rebuild all outputs
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LABEL_FONT_MANIFEST_SCHEMA, LABEL_FONT_WOFF2_FILES } from './label-font-files.mjs'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const outDir = process.env.DSH_GEO_LABEL_FONT_DIR || path.join(root, 'public/fonts/woff2')
const force = process.argv.includes('--force')

function allOutputsReady() {
  if (force) return false
  const manifestPath = path.join(outDir, 'label-font-manifest.json')
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (manifest?.schema !== LABEL_FONT_MANIFEST_SCHEMA) return false
    return LABEL_FONT_WOFF2_FILES.every(name => {
      const target = path.join(outDir, name)
      return existsSync(target) && statSync(target).size > 1000
    })
  } catch {
    return false
  }
}

if (allOutputsReady()) {
  console.log(`[ensure-label-fonts] ${LABEL_FONT_WOFF2_FILES.length} 个离线标注 woff2 已就绪（schema ${LABEL_FONT_MANIFEST_SCHEMA}），跳过。`)
  process.exit(0)
}

if (process.platform !== 'win32') {
  console.warn(
    '[ensure-label-fonts] 非 Windows 环境无法从系统字体生成离线标注 woff2，跳过自动补齐（不影响构建）；' +
      '请确保离线包自带 public/fonts/woff2，或在 Windows 上运行 python scripts/build-label-woff2.py。',
  )
  process.exit(0)
}

const fontsDir = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts')
if (!existsSync(fontsDir)) {
  console.warn(`[ensure-label-fonts] 未找到系统字体目录 ${fontsDir}，跳过离线标注 woff2 自动补齐（不影响构建）。`)
  process.exit(0)
}

const script = path.join(root, 'scripts/build-label-woff2.py')
const candidates = []
if (process.env.DSH_GEO_PYTHON) candidates.push({ cmd: process.env.DSH_GEO_PYTHON, args: [] })
candidates.push({ cmd: 'python', args: [] }, { cmd: 'py', args: ['-3'] })

let python = null
for (const candidate of candidates) {
  const probe = spawnSync(candidate.cmd, [...candidate.args, '-c', 'import fontTools, brotli'], {
    stdio: 'ignore',
    timeout: 15000,
  })
  if (probe.status === 0) {
    python = candidate
    break
  }
}

if (!python) {
  console.warn(
    '[ensure-label-fonts] 缺少离线标注 woff2，且未找到已安装 fonttools/brotli 的 Python，跳过自动生成（不影响构建）。' +
      '请执行 pip install fonttools brotli 后运行 python scripts/build-label-woff2.py，或设置环境变量 DSH_GEO_PYTHON 指向可用解释器。',
  )
  process.exit(0)
}

console.log(
  `[ensure-label-fonts] 检测到缺少或过期的离线标注 woff2，开始用 ${python.cmd} ${[...python.args, script].join(' ')} 生成 ...`,
)
const generated = spawnSync(
  python.cmd,
  [...python.args, script, ...(force ? ['--force'] : []), '--out', outDir],
  { stdio: 'inherit', env: process.env, timeout: 15 * 60 * 1000 },
)

if (generated.error || generated.status !== 0) {
  const reason = generated.error?.message || `exit ${generated.status}`
  console.warn(
    `[ensure-label-fonts] 离线标注字体自动生成失败（${reason}），已跳过且不阻断本次构建；` +
      '可手动运行 python scripts/build-label-woff2.py 排查。',
  )
  process.exit(0)
}
console.log('[ensure-label-fonts] 离线标注字体已补齐。')
