# dsh-geo-map

A spatial-data visualization plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). It adds a map panel to the right sidebar and renders **13 kinds of spatial data** on the ArcGIS Maps SDK for JavaScript 4.x, with fully offline SDK assets.

## Features

- **Formats and services**: GeoJSON, Shapefile, File Geodatabase, CSV (lon/lat), GeoTIFF, XYZ tiles, WMS, WMTS, 3D Tiles (`tileset.json`), MapServer, FeatureServer, ImageServer, SceneServer.
- **Four input channels**: file upload, workspace file picker, remote URL, and pasted JSON.
- **Grouped layer list** with origin tracing, duplicate removal, per-layer visibility, opacity, color, order, rename, reload and removal.
- **Feature popups**: click a feature to inspect its attributes (GeoJSON, CSV, Shapefile, FileGDB, FeatureServer).
- **Export**: download vector layers as GeoJSON or Shapefile.
- **Session scoped**: layers persist per chat session and restore after a page reload.
- **Offline first**: the ArcGIS SDK bundle, assets and fonts are served from the plugin; only the data and the basemaps need the network.
- **Basemaps**: two built-in Tianditu entries (vector + imagery) enabled by default with a bundled key that can be replaced in the panel. Add your own offline or internal services in the same dialog — WMTS, XYZ, TMS and cached ArcGIS MapServer tiles — and remove them later; the two Tianditu entries stay fixed.
- **Agent tools**: `geo_probe` turns a file path, attachment or URL into a layer descriptor; `geo_render` pushes it to the panel. Relative paths resolve against the session workspace and are rejected outside it.
- **Render receipts**: the host reports back whether the layer actually loaded, its feature count and extent.

## Requirements

- `dsh` >= 0.2.1-rc.2 (developed against 0.2.1-rc.5)
- Node.js >= 22
- Optional: native `gdal-async` for File Geodatabase and Shapefile **export**. It is an optional dependency, so a failed native install does not break the plugin — the other 12 formats keep working and those two actions return a clear error.

Fully offline **3D text labels** need the Esri SDK fonts, which the `@arcgis/core` package does not ship. The install script downloads them into `public/fonts/woff2` (about 19 MB) once; if the download fails, installation still succeeds and 3D labels fall back until you run `npm run fetch:fonts` again. 2D labels are unaffected.

## Install

From the plugin market (once listed) or by package name:

```sh
dsh plugin add dsh-geo-map
```

Directly from GitHub:

```sh
dsh plugin add https://github.com/gischina2/dsh-geo-map
```

Installing from a git URL runs the `prepare` script, which builds the host bundle, the client bundle, the vendored ArcGIS SDK, copies the offline assets, and downloads the 3D label fonts (about 19 MB, once). The first install therefore takes longer than a published tarball; if the font download fails the install still succeeds.

After installing, restart `dsh`, open a session, click the right-sidebar button and pick the map panel.

## Usage

1. Open the map panel in the right sidebar.
2. Use the toolbar to upload a file, browse the workspace, add a URL, or paste JSON.
3. Layers are grouped by source; each row supports locate, reload, export, style, hide and remove.
4. Click a feature to open its attribute popup.

To change the Tianditu key or manage basemap services, click **底图** in the toolbar. The key is stored in the plugin config and only used by the host tile proxy. Custom basemaps are saved in the same config file and appear in the basemap switcher immediately after saving; removing one updates the switcher right away.

### Agent tools

| Tool | Purpose |
| --- | --- |
| `geo_probe` | Detect a file path, chat attachment or URL and return a `GeoLayerDescriptor`. |
| `geo_render` | Send a descriptor to the sidebar map and render it. |

## Development

```sh
npm install
npm run typecheck
npm run build        # host + ArcGIS SDK bundle + client
npm run verify:offline
npm test             # host smoke test: routes, receipts, export, uploads, refs
npm run dev          # standalone demo page
```

Build outputs (`lib/`, `dist/`, `public/vendor/`, `public/assets/`, `public/fonts/`) are generated and ignored by git. `npm run prepare` produces them on install.

## Market listing

The plugin ships the required `dsh.bundle` manifest (`cordis.patch.yml`). The ready-to-submit entry for the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) index is kept at [marketplace/gischina2__dsh-geo-map.yml](marketplace/gischina2__dsh-geo-map.yml); copy it into `data/plugins/` in that repository in a pull request. The same index powers the community plugin market.

## 中文简介

`dsh-geo-map` 是 DeepSeek Harness 的空间数据可视化插件：在右侧边栏地图面板中离线渲染 13 类空间数据格式与服务（GeoJSON、Shapefile、FileGDB、CSV、GeoTIFF、XYZ、WMS、WMTS、3D Tiles、MapServer、FeatureServer、ImageServer、SceneServer），支持上传、工作区、URL、JSON 四种入口，分组图层管理、要素属性弹窗、GeoJSON/Shapefile 导出，以及会话级持久化。

安装：`dsh plugin add dsh-geo-map`（或从 GitHub 地址安装），重启 `dsh` 后打开会话右侧边栏的地图面板。

## License

MIT
