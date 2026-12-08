/** Build the DSH host half: src/host -> lib/host/index.js (ESM, Node). */
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

await build({
  entryPoints: [path.join(root, 'src/host/index.ts')],
  outfile: path.join(root, 'lib/host/index.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  sourcemap: true,
  packages: 'external',
  alias: {
    '@shared': path.join(root, 'src/shared'),
    '@host': path.join(root, 'src/host'),
  },
  logLevel: 'info',
})

console.log('[build:host] lib/host/index.js')
