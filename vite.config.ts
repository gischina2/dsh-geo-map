import { defineConfig, type Plugin } from 'vite'
import path from 'node:path'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))

/**
 * Serve the prebuilt ArcGIS vendor bundle to the dev server.
 *
 * `loadArcgis()` dynamically imports `/vendor/arcgis.js`, and Vite rewrites that
 * call into `__vite__injectQuery(url, 'import')`, so the browser ends up
 * requesting `/vendor/arcgis.js?v=dev&import`. Requests carrying the `import`
 * marker are deliberately skipped by Vite's public-dir middleware and fall
 * through to the transform pipeline, which refuses to import anything under
 * `public/` and answers with "This file is in /public ... should not be imported
 * from source code".
 *
 * Registering a middleware from `configureServer` runs it before Vite installs
 * its internal middlewares, so the bundle is served verbatim and never
 * transformed. Production is unaffected: `build` copies public/ as-is.
 */
function serveArcgisVendor(): Plugin {
  return {
    name: 'dsh-geo-serve-arcgis-vendor',
    apply: 'serve',
    configureServer(server) {
      const candidates = [
        path.join(root, 'public/vendor/arcgis.js'),
        path.join(root, 'dist/arcgis.js'),
      ]
      server.middlewares.use((req, res, next) => {
        // Query is ignored on purpose: `?v=dev&import` must resolve here too.
        if ((req.url ?? '').split('?')[0] !== '/vendor/arcgis.js') return next()
        const file = candidates.find(item => existsSync(item))
        if (!file) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end('[dsh-geo-map] 缺少 ArcGIS vendor bundle，请先执行 npm run build:arcgis')
          return
        }
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        res.setHeader('Content-Length', statSync(file).size)
        res.setHeader('Cache-Control', 'no-cache')
        createReadStream(file).pipe(res)
      })
    },
  }
}

export default defineConfig({
  root: path.join(root, 'src/demo'),
  publicDir: path.join(root, 'public'),
  plugins: [serveArcgisVendor()],
  resolve: {
    alias: {
      '@shared': path.join(root, 'src/shared'),
      '@client': path.join(root, 'src/client'),
    },
  },
  optimizeDeps: {
    // ArcGIS is served as a prebuilt ESM vendor bundle, never pre-bundled by Vite.
    exclude: ['@arcgis/core'],
  },
  build: {
    outDir: path.join(root, 'dist-demo'),
    emptyOutDir: true,
    target: 'es2022',
    // ArcGIS assets must stay as real files: inlining breaks worker/font URLs.
    assetsInlineLimit: 0,
    sourcemap: true,
    chunkSizeWarningLimit: 5000,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    fs: { allow: [root] },
  },
})
