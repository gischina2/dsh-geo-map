/**
 * Build the DSH browser half into the module-loader contract:
 *
 *   window.__ModuleLoader__.load({ id: "dsh-geo-map", factory: (require) => {
 *     var module = { exports: {} }; var exports = module.exports;
 *     ...CJS bundle...
 *     return module.exports; } });
 *
 * React is provided by the DSH host runtime; ArcGIS is NOT bundled here. It is
 * loaded lazily from dist/arcgis.js, so this file stays small.
 */
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const pkg = 'dsh-geo-map'
const banner = `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg)}, factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;`
const footer = 'return module.exports; } });'

// 用 ArcGIS bundle 的内容哈希做缓存键：插件升级后 URL 变化，
// 避免浏览器继续使用旧版 SDK（此前 vendor 是 immutable 缓存）。
let arcgisVersion = 'dev'
try {
  const bytes = await readFile(path.join(root, 'dist/arcgis.js'))
  arcgisVersion = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
} catch {
  // arcgis 尚未构建时使用 dev，运行时仍可正常加载
}

await build({
  entryPoints: [path.join(root, 'src/client/index.tsx')],
  outfile: path.join(root, 'dist/client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  sourcemap: false,
  jsx: 'transform',
  jsxFactory: 'createElement',
  jsxFragment: 'Fragment',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  alias: {
    '@shared': path.join(root, 'src/shared'),
    '@client': path.join(root, 'src/client'),
  },
  define: {
    'process.env.NODE_ENV': '"production"',
    __DSH_GEO_ARCGIS_VERSION__: JSON.stringify(arcgisVersion),
  },
  banner: { js: banner },
  footer: { js: footer },
  logLevel: 'info',
})

console.log('[build:client] dist/client.js')
