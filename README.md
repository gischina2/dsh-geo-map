# dsh-geo-map

**English** | [简体中文](README.zh-CN.md)

A spatial-data visualization plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). It adds an ArcGIS Maps SDK for JavaScript 4.x map panel to the right sidebar, renders **13 kinds of spatial data**, ships fully offline SDK assets and includes Tianditu basemaps.

## Features

- **13 data types**: GeoJSON, Shapefile, FileGDB, CSV, GeoTIFF, XYZ, WMS, WMTS, 3D Tiles, MapServer, FeatureServer, ImageServer, SceneServer.
- **Four input channels**: add from file (upload / drag-and-drop), add from URL, add from workspace, add from JSON; plus **basemap configuration**.
- **Layer management**: the layer list is a flat draw-order view (upper layers render on top); the old data-source view/grouping is gone. Each compact row only has a drag handle, title, hover-revealed visibility eye, and a `···` menu (no point/line/polygon badge, resource-type tag, or inline opacity slider). Supports fingerprint deduplication, zoom-to, rename (double-click or menu), attribute table (GeoJSON, CSV, Shapefile, FileGDB, FeatureServer), popup configuration and removal; up to 200 layers.
- **Custom layer groups**: user-defined groups (not data-source groups) with collapse/expand, group visibility, drag-and-drop assignment/removal, whole-group reordering, rename, dissolve (keeps layers), and delete group with layers. Multi-layer services (FeatureServer root URL without a Layer ID auto-expands; multi-pick of WMS / WMTS / FileGDB layers) automatically create a named service group when **at least 2 new layers** remain after fingerprint deduplication and capacity trimming (never empty or single-member groups); groups persist per session, up to 200 groups.
- **Layer properties & styling**: a **Layer Properties** drawer (same container style as Layer Style) adjusts layer opacity and a custom visible scale range (`1:N` denominator, blank = unlimited, with quick-pick scales). Unique-value color ramp selection offers **Discrete schemes** (qualitative palettes assigned in order, cycling when exhausted) and **Continuous schemes** (sequential/diverging ramps interpolated evenly per class count so each class gets a distinct color), alongside smart mapping, ramp gallery, per-class symbol overrides, symbol library and custom map legends.
- **Labeling**: 2D labels render from local offline woff2 fonts via complex shaping and 3D labels use local woff2; dense point/line labels are sampled per view extent; polygon layers render **at most one label per feature** (tile query candidates deduplicated by OID, anchor placement when inside the view with no multi-point fallback on collision, and a single interior sample point in the visible region only when zoomed into a large polygon whose anchor is off-screen), spaced with screen-space rectangle minimum gaps to avoid overlapping names.
- **Feature popups** for GeoJSON, CSV, Shapefile, FileGDB and FeatureServer, with configurable popup title and fields.
- **Export**: local vector types (GeoJSON, CSV, Shapefile, FileGDB) export to GeoJSON (`.geojson`) or Shapefile (`.zip`) from an **Export Layer** dialog. Shapefile uses `gdal-async` when available and automatically falls back to a pure-JS encoder (no native dependency, UTF-8 DBF + `.cpg`); the standalone demo can export Shapefile too.
- **Session scoped and offline**: layer descriptors and custom layer groups persist per chat session and restore after refresh; ArcGIS SDK assets and fonts are served by the plugin.
- **Basemaps**: two fixed Tianditu entries, **tk supplied by the user (no bundled default key)**, plus custom GeoScene MapServer / GeoScene ImageServer / XYZ·TMS / OGC WMTS cached basemaps.
- **Agent tools**: `geo_probe` detects data and returns a descriptor; `geo_render` pushes it to the panel and waits for a render receipt (state, feature count, extent, WKID).

## Supported data

| Type | Input | Notes |
| --- | --- | --- |
| GeoJSON | `.geojson` | Vector layers with attribute popups |
| Shapefile | `.zip` (upload); `.shp` (workspace) | Must contain `.shp` and `.dbf`, preferably `.prj` and `.shx`; the workspace picker accepts an extracted `.shp` and fills in sibling `.shx/.dbf/.prj/.cpg` |
| File Geodatabase | `.zip` (upload); `.gdb` folder (workspace) | Requires `gdal-async`; multi-layer picker |
| CSV | `.csv` | Points from lon/lat columns or geometry from a WKT column |
| GeoTIFF | `.tif`, `.tiff`, `.cog` | On-demand tiled on the host; reads embedded GeoKeys first (EPSG + affine transform), falls back to sibling sidecar files in the same folder (`.tfw`/`.wld` for affine, `.prj` for projection). Missing sidecars are reported explicitly. Supports EPSG:3857/4326/4490/4214 |
| XYZ | tile URL or `{z}/{x}/{y}` template | Raster tile service |
| WMS | service URL | Layer picker from getCapabilities |
| WMTS | service URL or `{level}/{col}/{row}` template | Layer / Style / TileMatrixSet / Format |
| 3D Tiles | `tileset.json` URL | Requires WebGL2 |
| MapServer | ArcGIS REST URL | Dynamic or cached map service |
| FeatureServer | ArcGIS REST URL | Vector layers with attribute popups; a service root URL without `layerId` auto-expands sublayers and creates a service group when ≥ 2 layers are newly added |
| ImageServer | ArcGIS REST URL | Raster image service |
| SceneServer | ArcGIS REST URL | Scene layer, requires WebGL2 |

### Coordinate systems

- The 2D `MapView` is always fixed to Web Mercator (EPSG:3857), whether or not an initial basemap exists. The bottom toolbar uses icon-only buttons with hover tooltips and provides Auto / 2D / 3D modes: Auto promotes to `SceneView` for SceneServer, 3D Tiles or terrain-enabled DEM, while 2D and 3D can also be forced manually.
- Shapefile uses its `.prj`, FileGDB uses the dataset CRS; both are reprojected to WGS84.
- Local and URL GeoJSON with a legacy `crs` member (e.g. `EPSG:4547`) is reprojected to WGS84 by the host with `proj4`; without it, WGS84 is assumed per the GeoJSON spec and no CRS is guessed.
- Both coordinate-column and WKT CSV accept a source `crs`; a non-WGS84 declaration is converted to GeoJSON by the host, while an omitted declaration means WGS84.
- GeoTIFF is reprojected while tiling; only EPSG:3857/4326/4490/4214 are supported; a sidecar `.prj` projection is resolved back to EPSG via proj4 / gdal-async. The client declares explicit 3857 `TileInfo` and extent, while descriptor bbox remains WGS84 for zoom-to.
- XYZ / WMTS / cached MapServer use fixed tile grids and cannot be dynamically reprojected; Web Mercator compatibility is checked before loading. WMS, FeatureServer and dynamic ArcGIS services are handled by the server or ArcGIS in the view CRS.
- SceneServer / 3D Tiles retain their native spatial reference, origin and transforms instead of going through vector reprojection.

### DEM imagery and 3D terrain

- GeoTIFF / ImageServer style settings expose an explicit raster role: ordinary imagery or elevation (DEM). Single-band data is not automatically classified as DEM.
- 2D DEM uses full-raster sampled statistics, a shared 2%–98% stretch and one elevation ramp across all tiles; NoData is transparent instead of each tile being normalized independently.
- A 3D DEM can display its elevation ramp and act as terrain at the same time. Local GeoTIFF uses `BaseElevationLayer` to request `/dsh-geo/elevation/{jobId}/{level}/{row}/{col}.bin`, receiving Float32 heights rather than PNG colors, and is added to `map.ground.layers` to produce real terrain.
- An elevation ImageServer uses native `ElevationLayer` in 3D; in 2D the same service can only be displayed as imagery and has no terrain surface.
- Elevation units support metres and feet (feet are multiplied by 0.3048). Elevation tiles use nearest-neighbor resampling so ordinary bilinear interpolation cannot mix NoData into valid heights. Vertical datums are never guessed or transformed implicitly.
- Only one terrain source is active in this version; enabling another replaces it, and the layer panel shows the current terrain. Stable source-based job IDs and explicit GeoTIFF `close()` handle reload/removal without timer-based cleanup.

## Requirements

- `dsh` >= 0.2.1-rc.2 (developed against 0.2.1-rc.5), Node.js >= 22.
- A browser with **WebGL2** (both 2D and 3D views need it).
- Optional: `gdal-async` for **FileGDB reading** and accelerated Shapefile export (see below). Without it, FileGDB cannot be read; Shapefile export falls back to the built-in pure-JS encoder, and all other formats work unchanged.
- **Offline label fonts**: 2D labels use complex shaping (`esri-2d-force-complex-shaping`) to load local woff2 outlines from `public/fonts/woff2` instead of fetching PBF glyph pages — covering Microsoft YaHei, SimSun, SimHei, KaiTi, FangSong, DengXian, Arial, Times New Roman, Courier New, with a local Arial Unicode MS woff2 fallback for unknown families. These 20 generated woff2 files are produced on demand by `scripts/ensure-label-fonts.mjs` before `npm run build` (requires Windows + Python `fonttools`/`brotli`; prebuilt in the npm package, and skipped with a warning rather than failing builds where prerequisites are missing). 3D labels use Esri woff2 fonts; `npm run fetch:fonts` downloads the 3D woff2 files plus the fallback Arial Unicode MS PBF glyph pages (about 40 MB total) without failing installation if offline.

## Install

The plugin is published to npm. Installing by package name is recommended and downloads the prebuilt package without a local build:

```sh
dsh plugin add dsh-geo-map
```

To pin a version:

```sh
dsh plugin add dsh-geo-map@0.8.5
```

Alternatively install directly from GitHub:

```sh
dsh plugin add https://github.com/gischina2/dsh-geo-map
```

Installing from a git URL runs `prepare`, which builds the host bundle, the client bundle and the vendored ArcGIS assets, and downloads the 3D fonts. The first install takes longer; a failed font download still succeeds. The npm package already contains these artifacts.

Restart `dsh`, open a session, click the right-sidebar button and pick the map panel.

### Optional: install gdal-async from a prebuilt binary

`gdal-async` is an optional peer dependency and is not installed with the plugin. **Reuse the prebuilt binary; do not compile from source on the target machine.** When GitHub Releases is unreachable or Python / C++ build tools are missing, copy the ABI-matching `gdal.node` into the profile.

1. Register the dependency in the profile (pnpm may reject the blocked build script; that is expected):

```sh
dsh plugin --profile <name> add gdal-async
```

2. Allow the install script in `<DSH_HOME>/profiles/<name>/pnpm-workspace.yaml`:

```yaml
allowBuilds:
  koffi: false
  gdal-async: true
```

> pnpm 12 no longer reads the `pnpm` field in `package.json`; `allowBuilds` must live in `pnpm-workspace.yaml`.

3. Determine the ABI directory: `process.versions.modules` is the ABI, the directory is `node-v<ABI>-<platform>-<arch>`:

```sh
node -p "process.versions.modules"
# e.g. 137 → node-v137-win32-x64
```

4. Copy the prebuilt binary into the profile (Windows PowerShell):

```powershell
$abi = node -p "process.versions.modules"
$dst = "$env:DSH_HOME\profiles\<name>\node_modules\gdal-async\lib\binding\node-v$abi-win32-x64"
New-Item -ItemType Directory -Force $dst | Out-Null
Copy-Item "D:\path\to\gdal.node" "$dst\gdal.node" -Force
```

The source may be another machine with `gdal-async` installed, or the extracted `node-v<ABI>-win32-x64.tar.gz` from the official Releases. Its version must match the `gdal-async` version in the profile (for example 3.12.3).

5. Install again so node-pre-gyp sees the existing binary:

```sh
dsh plugin --profile <name> install
# ... gdal.node already installed
```

6. Verify and restart `dsh`:

```sh
cd <DSH_HOME>/profiles/<name>
node -e "const g=require('gdal-async');console.log(g.version,g.drivers.count())"
# 3.12.3 139
```

On Linux / macOS use `node-v<ABI>-linux-x64` or `node-v<ABI>-darwin-arm64`; the steps are identical. Never copy a binary built for a different ABI or platform.

## Server / LAN deployment

The plugin never depends on `localhost`: panel requests, offline assets, the Tianditu proxy and export downloads all use relative URLs.

1. Bind dsh to a **concrete interface address** (dsh rejects wildcard addresses such as `0.0.0.0`):

```sh
dsh --profile geo --host 192.168.0.99 --port 5181
```

2. Allow the port through the firewall (`New-NetFirewallRule` on Windows, `firewall-cmd` / `ufw` on Linux).
3. Open the URL printed at startup from each client: `http://192.168.0.99:5181/?token=...`. The token works on multiple clients; never expose the port to an untrusted network.

Notes:

- Every client needs a WebGL2-capable browser and GPU driver.
- Data URLs are fetched by the client browser. Sources reachable only from the server should be uploaded first, or read by `geo_probe` through `path` / `attachmentId`.
- Tianditu tiles are proxied by the server, which must reach `tianditu.gov.cn`.
- `/dsh-geo/tianditu/*`, `/dsh-geo/tiles/*` and `/dsh-geo/elevation/*` skip the session check for the ArcGIS tile loader; all other `/dsh-geo/api/*` routes require a session. Serve only trusted LANs, or add authentication at a reverse proxy.
- With multiple users, layer lists are per session while the basemap config and tk are shared.

## Usage

### Loading data

- **Add from file**: FileGDB zip, Shapefile zip, GeoTIFF, GeoJSON and CSV; the format is detected from content. Shapefile and FileGDB must be zipped for upload (browsers cannot pick a folder); the workspace picker accepts an extracted `.shp` or `.gdb` folder. Files are stored in the workspace under `.dsh-geo/uploads` (falling back to the plugin data directory when unwritable) and survive reloads.
- **Add from workspace**: `.geojson`, `.zip`, `.csv`, `.shp`, `.tif`, `.tiff`, `.cog` and `.gdb` folders; only loadable files are listed. A zip larger than 64 MB is treated as Shapefile by extension, which can misclassify FileGDB; use add from file instead.
- **Add from URL**: pick a data type first (auto, GeoScene MapServer, GeoScene FeatureServer, GeoScene ImageServer, GeoScene SceneServer, 3D Tiles, OGC WMS, OGC WMTS, XYZ/TMS, GeoJSON, CSV) and fill in the matching parameters. Auto detection uses the extension, tile template or service metadata; WMS / WMTS read the layer list. A manually selected type loads with the supplied parameters even when probing fails. Shapefile, FileGDB and GeoTIFF are not supported over URL; use add from file.
  - GeoScene Server: layer ID and token.
  - 3D Tiles: tileset.json URL.
  - OGC WMS: layers, version, styles, format, transparent background.
  - OGC WMTS: layer, style, TileMatrixSet, format, KVP / RESTful.
  - XYZ / TMS: tile scheme, tile size, min / max zoom, subdomains.
  - GeoScene ImageServer: usage and terrain toggle.
  - Common: CRS and request headers (`Key: Value` per line or JSON).
- **Add from JSON**: load a `GeoLayerDescriptor` directly (`id`, `sourceType`, `ref` are required), useful for reusing `geo_probe` output.

### Layer management and layer groups

Open the right-hand **图层 (Layers)** drawer from the toolbar (header shows **绘制顺序 / Draw order** and the layer count). Every layer is listed **flat in draw order (topmost first)** — there is no data-source view or automatic grouping by source:

- **Compact rows**: drag handle, load-state indicator (only shown until loaded), layer title, visibility eye, and `···`. The eye appears on row hover/keyboard focus (and stays visible while the layer is hidden). Double-click the title to rename. There are no inline opacity sliders, style/export icon buttons, geometry glyphs or resource-type tags.
- **`···` menu**: Zoom to Layer, Layer Properties, Layer Style, Attribute Table (GeoJSON / CSV / Shapefile / FileGDB / FeatureServer; click again to close), Rename, Popup Configuration, Export, and Remove Layer.
- **Layer Properties drawer**: shares the right drawer container with Layer Style and provides:
  - **Opacity**: a 0%–100% slider applied immediately;
  - **Visible scale range**: custom min/max scale denominators (`1 : N`, blank = unlimited, up to `1e9`) with quick-pick denominators from `500` to `1,000,000`. Invalid ranges (min ≥ max) are flagged and not applied. Values are saved on the layer descriptor per session and synced to ArcGIS `minScale/maxScale`. Opacity lives here rather than on the list row; styling (colors, symbols, classification, labels) lives in **Layer Style**.

**Custom layer groups** (user business groups, not source grouping):

- Click the **图层组** button at the top of the drawer to create an empty group and name it immediately (double-click a group name to rename). Group assignment is done by drag and drop: drag a layer onto a target group (its header or a member row) to move it into the group, or drag it outside any group to ungroup it.
- **Contiguous membership**: members stay contiguous in draw order; drag handles reorder within or across groups, and whole groups can be dragged to reorder.
- **Group actions**: click the chevron next to the group title to collapse/expand; click the group eye to toggle visibility for all members. The group `···` menu only offers Rename Group, Dissolve Group (members kept and moved to top-level ungrouped) and Delete Group with its layers.
- **Automatic grouping rules**:
  - Adding a **FeatureServer root URL without `layerId`** expands its sublayers automatically;
  - Multi-selecting in the FeatureServer sublayer picker, WMS / WMTS layer pickers, or FileGDB multi-layer import appends a batch;
  - After deduplicating against existing layers by fingerprint, removing duplicates within the batch, and trimming to remaining capacity (max 200 layers), a group is created **only when ≥ 2 layers are actually added** (0 or 1 never creates an empty or single-member group). The group title uses the service name (URL-decoded Chinese, e.g. `全国范围2019年学校POI数据`) with ` 2`, ` 3` appended on name collisions; up to 200 groups.
- **Per-session persistence**: layer `groupId` values and group metadata (`id/title/expanded`) are saved with `/dsh-geo/api/layers` (group metadata lives in a separate `layers-groups.json` per session so the existing `layers.json` format is unchanged) and restored on refresh. Orphan `groupId` references are cleaned automatically. Layer and group caps are both 200 (`geo_layers` returns layer descriptors without group definitions).

### Export

Layer `···` menu → **Export** opens the **Export Layer** dialog: pick a format card, edit the file base name, and click Export; the dialog shows progress, error messages, or the downloaded file name.

- **Exportable types**: `geojson`, `csv`, `shapefile` and `filegdb`. Other types (WMS, WMTS, XYZ, MapServer, FeatureServer, ImageServer, SceneServer, 3D Tiles, GeoTIFF) have the menu item disabled.
- **GeoJSON (`.geojson`)**: preserves geometry and attributes. In plugin mode the host reads and converts the source, so GeoJSON / CSV added by URL can also be exported (the host must be able to reach the URL).
- **Shapefile (`.zip`)**: bundles `.shp`, `.shx`, `.dbf`, `.prj` and `.cpg` in WGS84 with UTF-8 DBF attributes declared via `.cpg`, so Chinese fields open cleanly in ArcGIS Pro / QGIS:
  - Uses `gdal-async` when available (richer field typing); if `gdal-async` is missing or its native binding fails to load, it automatically falls back to a **pure-JS encoder** — no more `GDAL_UNAVAILABLE` blocking Shapefile export.
  - Pure-JS constraints: requires a single Shapefile geometry family (Point, MultiPoint, PolyLine or Polygon; mixed families or GeometryCollection fail with a clear unsupported error); at most the first 50 fields are written, field names are truncated to ≤ 10 UTF-8 bytes and de-duplicated, and long strings are truncated by code point to ≤ 254 bytes.
  - The standalone demo page (no host) also exports GeoJSON and Shapefile locally in the browser after local preprocessing. (Reading FileGDB locally still needs GDAL, so uploading FileGDB in the standalone demo remains unsupported.)

### Basemap configuration

Click **底图配置** in the toolbar:

- **Tianditu tk**: **no default key is bundled** (a shared key would exhaust its quota and can stop working at any time). Apply for your own key on the [Tianditu open platform](https://console.tianditu.gov.cn/) and paste it here. It stays on the host and is injected by the proxy. Without a tk the two Tianditu entries are grayed out with a "tk not configured" hint; custom basemaps are unaffected.
- **Custom basemaps**: GeoScene MapServer, GeoScene ImageServer, XYZ/TMS or OGC WMTS; add the address to the list and save. Only Web Mercator (EPSG:3857) is supported: XYZ/TMS are treated as 3857, WMTS TileMatrixSet is checked through GetCapabilities, MapServer checks the cache flag and `tileInfo.spatialReference`, and ImageServer checks the cached `tileInfo` and spatial reference; incompatible services are rejected before saving.
- **Fixed entries**: the Tianditu vector / imagery entries cannot be removed. They use `_w` Web Mercator services; `_c` geographic services are not compatible with the current view.
- **Address rules**: WMTS takes a service URL plus Layer, or a `{level}/{col}/{row}` template; XYZ/TMS takes a tile root or `{z}/{x}/{y}` template (TMS flips rows); GeoScene MapServer / ImageServer takes a cached service root.
- **Offline / intranet (reasons are told apart)**: unavailable **Tianditu Vector / Imagery** entries are grayed out, and the tooltip plus panel notice state the exact cause, so a network outage is never confused with an expired key:
  - **tk not configured**: fill in your own key in **Basemap configuration**;
  - **network problem**: the browser is offline, or the host cannot reach `tianditu.gov.cn` (LAN without internet) — reported as "no internet / restricted network, unrelated to tk validity";
  - **tk problem**: Tianditu answers 4xx (an invalid tk has been observed to return 401/403/418), or HTTP 200 with a JSON/XML error body instead of a tile — reported as "tk invalid, expired or unauthorized, network itself is fine";
  - **rate limited**: HTTP 429 — tk quota exhausted or too many requests.

  Network and rate-limit failures are retried every 60 seconds and the entries recover automatically; an invalid tk is not retried, but changing the tk re-probes immediately. When the active basemap becomes unavailable, the panel falls back to the first available custom basemap, or clears the basemap and explains why.
- **Adding intranet basemaps never blocks**: custom basemap metadata probes share an 8-second timeout, and network-level failures (offline, missing CORS, an intranet host that stops responding) never block saving — only a service that explicitly reports a non-cached or non-Web-Mercator service is rejected. Up to 30 custom basemaps are kept, and the dialog warns at the limit.

### Agent tools

| Tool | Description |
| --- | --- |
| `geo_probe` | Resolves a file path, chat attachment or URL into a `GeoLayerDescriptor`; relative paths resolve against the session workspace and are rejected outside it. |
| `geo_render` | Queues the descriptor and renders it, opening the panel if needed; waits up to 12 seconds for a receipt (state, feature count, extent, WKID). Returns `pending` without a connected panel; the layer is consumed when the panel opens. |
| `geo_status` | Queries render status without modifying layers: pass `id` for that layer's latest layer/terrain receipt, or omit it for the latest receipt plus unconsumed tasks in the session. |
| `geo_update` | Updates an existing layer's `title`, `opacity`, `visible`, `renderer`, `viewType`, etc.; `patch` is shallow-merged into the descriptor with no re-probe. |
| `geo_remove` | Removes a layer from the map and layer list; returns `skipped` when the layer does not exist. |
| `geo_smart_style` | Smart mapping sharing the panel's exact algorithm (5 methods: natural breaks / equal interval / quantile / standard deviation / manual, 30+ color ramps, 1–10 classes default 5, all unique categories up to 500 by default, 10,000 sample cap). Accepts legacy `method` (`auto`/`unique`/`class-breaks`) or `template` (`location`/`color`/`size`/`unique`/`heatmap`/`dot-density`/`color-size`/`unique-size`), classification `method` (`natural-breaks`/`equal-interval`/`quantile`/`std-dev`/`manual`), `classes` (1–10, default 5), `manualBreaks`, `stdDevMultiplier` (0.5/1/2), `rampId`, `reverseRamp`, `theme` (`high-to-low`/`above-below`/`above`/`below`/`center`/`extreme` plus legacy `low-to-high`/`diverging`), `themeAnchor`/`themeBandWidth`, `roundClasses` (internal cut rounding step, 0 = off), `normalizationField` (ratio normalization v/norm), `paletteId`, `uniqueLimit`, plus P2 `valueExpression` (Arcade script, mutually exclusive with `field`), `secondaryField` (size field for `color-size`/`unique-size`), `dotValue`/`dotSize`/`color` for `dot-density`. P2 panel additions: field dropdown selector (date fields included; style template cards and style options appear only after a field is selected; Chinese intro shown as a floating tooltip on the info icon next to the Smart Mapping title, with no field dialog, attribute chips or expression editor in the panel), dot density renderer, custom color picker with RGB/HSV & saved colors, symbol gallery cross-category search and custom SVG/PNG symbol upload (`PictureMarkerSymbol`). Style/attribute `geo_update` patches (`opacity`, `renderer`, `labeling`, `popup`, `title`, etc.) apply in place without recreating layers. Panel style options also provide an interactive range histogram, "other / null" fallback symbol controls, unique-value label edit / visibility checkbox / ordering, a color-ramp gallery, and a custom map legend (`legendTitle` / `legendVisible` persisted on the layer descriptor). Point `heatmap` works without `field`; heatmap blur slider is 2.5–60 (step 0.5) and heatmap color-stop opacity is separate from layer opacity. Returns the applied `renderer` and `stats`. |
| `geo_attribute_table` | Opens or closes the attribute table for a layer (`visible: false` closes); `keyword` prefills the search filter. Returns `opened` / `closed` after the panel confirms. |
| `geo_layers` | Reads the session's persisted layer list saved by the panel (includes UI edits to title, renderer, labeling, popup, visibility). Pass `id` for the full descriptor. |
| `geo_gdb_layers` | Lists feature layer names inside a FileGDB (`.gdb` folder or zip containing one) for `filegdb.layerName`. |

All tools are called by the agent from chat; `geo_smart_style` / `geo_attribute_table` act on the open map panel, while the other tools persist layers directly. Duplicate sources are skipped automatically.

## Configuration

Stored at `~/.dsh/dsh-geo-map/config.json`, overridable with `DSH_GEO_CONFIG`; usually managed from the **底图配置** dialog.

- `tianditu.*`: `key` (bundled), `enabled` (`true`), `defaultLayer` (`vec` / `img` / `ter`), `withAnnotation` (`true`), `protocol` (`https`), `proxy` (`true`), `referer` (optional).
- `offline.*`: `allowOnlineBasemap` (`true`).
- `basemaps`: custom basemap array, up to 30 entries.
- `limits.*`: `maxUploadBytes` (512 MB), `maxFeatures` (200000), `maxRasterPixels` (500000000), `conversionTimeoutMs` (300000, soft conversion timeout). All limits are enforced by the host and take effect as soon as the config is saved.

Delete the file to restore defaults on the next start.

## Troubleshooting

- **Blank basemap**: read the notice first. "Network problem" means the host cannot reach `tianditu.gov.cn` (no internet or a firewall) — restore connectivity or add an intranet custom basemap. "tk problem" means the key is invalid, expired or over quota — replace the tk. "tk not configured" means no key has been entered yet.
- **"WebGL2 not supported"**: enable hardware acceleration or use a newer Chromium / Edge / Firefox.
- **FileGDB fails to load**: follow "Optional: install gdal-async" and restart.
- **Missing or blank labels (2D/3D)**: verify the 20 offline woff2 files exist in `public/fonts/woff2` (bundled in the npm package; for a git checkout run `node scripts/ensure-label-fonts.mjs` or build on Windows with Python `fonttools`/`brotli`), run `npm run fetch:fonts` to fill the 3D Esri fonts, then restart.
- **Remote URL 403 / CORS**: vector data is fetched by the browser; use a CORS-enabled URL or download the file into the workspace first.
- **Only some GeoJSON features render**: when a file mixes points, lines and polygons, ArcGIS GeoJSONLayer loads only the first geometry type (the receipt's feature count and extent also cover just that type). Split the file by geometry type and load each part separately; Shapefile export has the same single-geometry requirement.

## Development

```sh
npm install
npm run typecheck
npm run build        # host + ArcGIS offline bundle + client
npm run verify:offline
npm test             # full Node suite (host routes/exports/uploads, styling, label perf/fonts, layer UI/groups, SHP export)
npm run dev          # standalone demo at 127.0.0.1:5173
```

`lib/`, `dist/`, `dist-demo/`, `public/vendor/`, `public/assets/` and `public/fonts/` are generated and git-ignored.

The standalone demo has no host, so uploads and conversions run in the browser: GeoJSON, CSV (lon/lat or WKT), Shapefile (zip) and GeoTIFF (EPSG:4326 / 4490 / 4214 / 3857 only; 2D imagery and 3D terrain) can be uploaded directly. GeoTIFF tiles are rendered on demand in the browser, and uploaded files are kept in IndexedDB so layers survive a refresh. The demo also supports custom layer groups (including service auto-grouping, persisted in localStorage), the Layer Properties drawer, the Export dialog and pure-JS Shapefile export. Reading FileGDB needs GDAL and is still only available in the DSH plugin.

## Marketplace

`cordis.patch.yml` is the required bundle manifest; the marketplace entry lives at [marketplace/gischina2__dsh-geo-map.yml](marketplace/gischina2__dsh-geo-map.yml).

## License

MIT

---

- **Author**: GeoScene xian
- **Email**: liwei@geoscene.cn
