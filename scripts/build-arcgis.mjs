/**
 * Build the ArcGIS ESM vendor bundle.
 *
 * It is served at /dsh-geo/vendor/arcgis.js (DSH) or /vendor/arcgis.js (demo)
 * and lazily imported when the map panel opens. Keeping it out of the DSH client
 * bundle avoids a multi-megabyte module at harness startup.
 */
import { build } from 'esbuild'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const outfile = path.join(root, 'dist/arcgis.js')

await build({
  entryPoints: [path.join(root, 'src/client/vendor/arcgis.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  sourcemap: false,
  alias: {
    '@shared': path.join(root, 'src/shared'),
  },
  logLevel: 'info',
})

// Patch the SDK's built-in CDN defaults so that even a code path that runs
// before configureArcgis() cannot request js.arcgis.com / static.arcgis.com.
// configureArcgis() sets the same values at runtime; this is defence in depth.
let code = await readFile(outfile, 'utf8')
code = code.replaceAll('https://static.arcgis.com/fonts', '/fonts')
code = code.replaceAll('https://js.arcgis.com/${t}/@arcgis/core/assets', '/assets')
// ArcGIS Maps SDK 5.x 把版本号写进了默认 assetsPath。
code = code.replace(/https:\/\/js\.arcgis\.com\/[^"'`]*\/@arcgis\/core\/assets/g, '/assets')
// Calcite web components (used by widgets) load icons from this base path.
code = code.replace(/https:\/\/js\.arcgis\.com\/calcite-components\/[^"'`]+\//g, '/assets/components/')
await writeFile(outfile, code)

// The standalone demo serves public/ statically.
const demoVendor = path.join(root, 'public/vendor')
await mkdir(demoVendor, { recursive: true })
await cp(outfile, path.join(demoVendor, 'arcgis.js'))
console.log('[build:arcgis] dist/arcgis.js + public/vendor/arcgis.js')
