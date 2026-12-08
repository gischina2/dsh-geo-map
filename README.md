# dsh-geo-map

**English** | [简体中文](README.zh-CN.md)

A spatial-data visualization plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). It adds a map panel to the right sidebar and renders **13 kinds of spatial data** on the ArcGIS Maps SDK for JavaScript 4.x, with fully offline SDK assets, built-in Tianditu basemaps and custom basemap services.

## Highlights

- **13 formats and services**: GeoJSON, Shapefile, File Geodatabase, CSV (lon/lat), GeoTIFF, XYZ, WMS, WMTS, 3D Tiles, MapServer, FeatureServer, ImageServer, SceneServer.
- **Four input channels**: file upload, workspace picker, remote URL, pasted JSON.
- **Layer management**: grouped by source, with duplicate removal, per-layer visibility, opacity, color, draw order, rename, reload, zoom-to and removal.
- **Feature popups**: click a feature to inspect its attributes (GeoJSON, CSV, Shapefile, FileGDB, FeatureServer).
- **Export**: GeoJSON and CSV out of the box; Shapefile and File Geodatabase when the optional native `gdal-async` dependency installed successfully.
- **Session scoped**: each chat session keeps its own layer list, restored after a page reload.
- **Offline first**: the ArcGIS SDK bundle, assets and fonts are served by the plugin itself; only your data sources and basemaps need the network.
- **Basemaps**: two built-in Tianditu entries (vector + imagery) that cannot be removed, a replaceable tk, plus user-defined WMTS / XYZ / TMS / cached ArcGIS MapServer basemaps.
- **Agent tools (no UI)**: `geo_probe` turns a file path, attachment or URL into a layer descriptor; `geo_render` pushes it to the panel and waits for a render receipt.
- **Render receipts**: the host reports whether the layer actually loaded, plus feature count, extent and WKID.

## Supported data

| Type | Typical input | Notes |
| --- | --- | --- |
| GeoJSON | `.geojson`, `.json` | Vector layers and attribute popups |
| Shapefile | `.zip`, `.shp` | Zipped shapefile set or a single shapefile |
| File Geodatabase | `.gdb` | Requires the optional `gdal-async`; multi-layer picker |
| CSV | `.csv` | Point data from longitude / latitude columns |
| GeoTIFF | `.tif`, `.tiff` | Tiled on the host; supports large rasters |
| XYZ tiles | tile URL or `{z}/{x}/{y}` template | Raster tile service |
| WMS | service URL | Layer selection from getCapabilities |
| WMTS | service URL or `{level}/{col}/{row}` template | Layer / Style / TileMatrixSet / Format |
| 3D Tiles | `tileset.json` URL | Requires WebGL2 |
| MapServer | ArcGIS REST URL | Dynamic or cached map service |
| FeatureServer | ArcGIS REST URL | Vector layers with attribute popups |
| ImageServer | ArcGIS REST URL | Raster image service |
| SceneServer | ArcGIS REST URL | Scene layer (requires WebGL2) |

## Requirements

- `dsh` >= 0.2.1-rc.2 (developed against 0.2.1-rc.5)
- Node.js >= 22
- A browser with **WebGL2** (required by the ArcGIS Maps SDK for both 2D and 3D views)
- Optional: native `gdal-async` for File Geodatabase and Shapefile / FileGDB **export**. It is an optional dependency, so a failed native install does not break the plugin — the other formats keep working and only those actions return a clear error.

Fully offline **3D text labels** need the Esri SDK fonts, which the `@arcgis/core` package does not ship. The install script downloads them into `public/fonts/woff2` (about 19 MB) once; if the download fails, installation still succeeds and 3D labels fall back until you run `npm run fetch:fonts` again. 2D labels are unaffected.

## Install

From the plugin market or by package name:

```sh
dsh plugin add dsh-geo-map
```

Directly from GitHub:

```sh
dsh plugin add https://github.com/gischina2/dsh-geo-map
```

Installing from a git URL runs the `prepare` script, which builds the host bundle, the client bundle and the vendored ArcGIS SDK, copies the offline assets, and downloads the 3D label fonts (about 19 MB, once). The first install therefore takes longer than a published tarball; if the font download fails the install still succeeds.

After installing, restart `dsh`, open a session, click the right-sidebar button and pick the map panel.

## Usage

1. Open the map panel in the right sidebar.
2. Use the toolbar to upload a file, browse the workspace, add a URL, or paste JSON.
3. Manage layers from the **图层管理** button in the map's top-right corner (stacked-layers icon): each row supports locate, reload, export, style, hide and remove.
4. Click a feature to open its attribute popup.

### Basemaps

Click **底图** in the toolbar to open the basemap dialog:

- **Tianditu tk**: the bundled tk works out of the box; paste a new one to replace it. The tk is stored on the host and injected into tile requests by the host proxy — the browser never receives it in plaintext.
- **Custom basemaps**: choose WMTS, XYZ, TMS or cached ArcGIS MapServer, fill in the service address and add it to the list. Saved basemaps appear in the basemap switcher immediately; removing one updates the switcher right away.
- **Fixed entries**: the two Tianditu entries (vector + imagery) cannot be removed.
- **Address rules**:
  - WMTS: service URL plus a Layer, or a full template containing `{level}/{col}/{row}`.
  - XYZ: tile root (the plugin appends `{level}/{col}/{row}`) or a `{z}/{x}/{y}` template.
  - TMS: tile root; the row index is flipped automatically.
  - MapServer: cached MapServer root; the plugin appends `/tile/{level}/{row}/{col}`.

### Agent tools

These two tools are built into the host and have **no panel UI**. They run only when the agent calls them during a conversation; you never need to click anything to use them.

| Tool | Purpose |
| --- | --- |
| `geo_probe` | Detect a file path, chat attachment or URL and return a `GeoLayerDescriptor`. Relative paths resolve against the session workspace and are rejected outside it. |
| `geo_render` | Send a descriptor to the sidebar map, render it, and wait for the render receipt (state, feature count, extent, WKID). |

## Interaction model

Some features are driven manually in the panel; others happen automatically while you chat with the agent.

### Manual (panel UI)

- Open the map panel from the right sidebar.
- Load data from the toolbar: upload / drag-and-drop, workspace picker, remote URL, pasted JSON.
  - **Paste JSON** loads a `GeoLayerDescriptor` directly (`id`, `sourceType` and `ref` are required). It is useful when you copy a descriptor printed by `geo_probe` in the chat, or write one by hand for a service; normal loading does not need it.
- Manage layers: switch between draw order and data-source views, toggle visibility, open the row menu for refresh, zoom-to, style, export and removal, and double-click a name to rename.
- Export a layer as GeoJSON, CSV, Shapefile or File Geodatabase.
- Inspect features through the attribute popup.
- Configure basemaps: replace the tk, add or remove custom basemaps, switch the active basemap.

### Automatic during a conversation

- The agent calls `geo_probe` to turn a file path, chat attachment or URL into a layer descriptor. This only detects the data; the map does not change.
- The agent calls `geo_render`; the descriptor is queued for the current session and the map panel opens by itself if it was closed. The panel renders the layer and reports a receipt, and `geo_render` waits up to 12 seconds for it, returning `state`, feature count, extent and WKID. If no panel is connected it returns `pending`, and the layer is consumed the next time the panel opens.
- Duplicate sources are detected and skipped automatically.
- The layer list persists per session and is restored automatically after a page reload.
- A saved basemap configuration is applied to the map immediately.

## Configuration

Settings are written to `~/.dsh/dsh-geo-map/config.json` (override with the `DSH_GEO_CONFIG` environment variable). The file is normally managed through the **底图** dialog, but it can also be edited by hand:

| Key | Default | Description |
| --- | --- | --- |
| `tianditu.key` | bundled tk | Tianditu tk; host-only, never sent to the browser |
| `tianditu.enabled` | `true` | Disable both built-in basemaps when `false` |
| `tianditu.defaultLayer` | `vec` | `vec`, `img` or `ter` |
| `tianditu.withAnnotation` | `true` | Overlay the annotation layer |
| `tianditu.protocol` | `https` | Use `http` for fully intranet deployments |
| `tianditu.proxy` | `true` | Host proxies tiles and injects the tk |
| `tianditu.referer` | — | Optional Referer for tk domain whitelists |
| `offline.allowOnlineBasemap` | `true` | Set to `false` for air-gapped environments |
| `offline.fallbackBasemap` | `none` | `none` or a local `grid` |
| `basemaps` | `[]` | Up to 30 custom basemaps |
| `limits.maxUploadBytes` | 512 MB | Upload / conversion size limit |
| `limits.maxFeatures` | 200000 | Vector feature limit |
| `limits.maxRasterPixels` | 500000000 | Raster pixel limit |
| `limits.conversionTimeoutMs` | 300000 | Conversion timeout |

Deleting the file restores the defaults on the next start.

## Offline behaviour

- The ArcGIS SDK, its assets, fonts and the plugin bundles are all served from the plugin (or from the dsh host) — nothing is fetched from `js.arcgis.com`.
- Only your data URLs and the selected basemap service need network access. With `offline.allowOnlineBasemap: false` and no custom basemap, the map falls back to the local grid (or a blank canvas when `fallbackBasemap` is `none`).
- `npm run verify:offline` statically checks the built artifacts for hard-coded ArcGIS CDN references.

## Security notes

- The Tianditu tk lives in the host config; in proxy mode the browser only sees `/dsh-geo/tianditu/...` URLs.
- Map APIs require the dsh session; only static assets, fonts, the vendor bundle, tile endpoints and files explicitly exposed to the map are public.
- Workspace paths are resolved and validated against the session workspace; paths outside it are rejected.
- Custom basemap input is sanitised: only `http(s)` URLs, four supported types, and at most 30 entries.

## Troubleshooting

**The basemap is blank.** The host proxies Tianditu tiles; check that the dsh host can reach `tianditu.gov.cn` over HTTPS, and that the tk is valid and not quota-limited. A 403 from upstream surfaces as 502 in the map.

**"This browser does not support WebGL2".** The ArcGIS SDK requires WebGL2 for both 2D and 3D. Enable hardware acceleration or use a current Chromium / Edge / Firefox build.

**FileGDB cannot be loaded.** `gdal-async` is an optional native dependency. If no prebuilt binary exists for your platform or Node version, install it manually with a matching toolchain: `npm install gdal-async`.

**3D labels are missing.** Run `npm run fetch:fonts` to download the Esri label fonts into `public/fonts/woff2` and restart `dsh`.

**A layer was rejected as outside the workspace.** Use the workspace picker or upload the file; absolute paths outside the session workspace are intentionally blocked.

**A large file failed to upload.** Raise `limits.maxUploadBytes` in the config if the host has enough memory, or load the data as a service URL instead.

## Development

```sh
npm install
npm run typecheck
npm run build        # host + ArcGIS SDK bundle + client
npm run verify:offline
npm test             # host smoke test: routes, receipts, export, uploads, refs
npm run dev          # standalone demo page on 127.0.0.1:5173
```

Build outputs (`lib/`, `dist/`, `dist-demo/`, `public/vendor/`, `public/assets/`, `public/fonts/`) are generated and ignored by git. `npm run prepare` produces them on install.

### Project structure

```text
src/
  client/            browser bundle: panel UI, map session, ArcGIS layer builders
  host/              dsh host: routes, config, conversion, tiling, security, storage
  shared/            protocol, types and error codes shared by both sides
  demo/              standalone Vite demo page
scripts/             build, asset copy, font fetch and offline verification
test/                host smoke test (routes, receipts, export, uploads, refs)
marketplace/         ready-to-submit market entry
public/              generated offline SDK assets, fonts and vendor bundle
```

## Market listing

The plugin ships the required `dsh.bundle` manifest (`cordis.patch.yml`). The ready-to-submit entry for the [dsh-market](https://github.com/dsh-market/dsh-market) index is kept at [marketplace/gischina2__dsh-geo-map.yml](marketplace/gischina2__dsh-geo-map.yml); copy it into `data/plugins/` in that repository in a pull request. The same index powers the community plugin market.

## License

MIT
