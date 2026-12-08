import { defineConfig } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: path.join(root, 'src/demo'),
  publicDir: path.join(root, 'public'),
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
