# dsh-geo-map

[English](README.md) | **简体中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的空间数据可视化插件。它在右侧边栏提供基于 ArcGIS Maps SDK for JavaScript 4.x 的地图面板，支持 **13 类空间数据**，SDK 资源完全离线，内置天地图底图。

## 功能

- **13 类数据**：GeoJSON、Shapefile、FileGDB、CSV、GeoTIFF、XYZ、WMS、WMTS、3D Tiles、MapServer、FeatureServer、ImageServer、SceneServer。
- **四种入口**：从文件添加（上传 / 拖拽）、从URL添加、从工作区添加、从JSON添加；另有**底图配置**。
- **图层管理**：同一数据源分组；绘制顺序视图可拖拽排序，数据源视图按添加顺序显示；支持去重、显隐、透明度、颜色、点/线/面符号、重命名、刷新、定位、移除；悬停查看完整来源。
- **属性弹窗**：点击要素查看属性（GeoJSON、CSV、Shapefile、FileGDB、FeatureServer）。
- **导出**：矢量图层可导出 GeoJSON；安装可选依赖 `gdal-async` 后支持 Shapefile（`.zip`）。
- **会话隔离与离线**：图层列表按会话保存并在刷新后恢复；ArcGIS SDK、资源与字体均由插件自身提供。
- **底图**：内置天地图矢量 / 影像两个不可移除底图，**tk 由用户自行填写（不内置默认密钥）**；支持自定义 GeoScene MapServer / GeoScene ImageServer / XYZ·TMS / OGC WMTS 缓存底图。
- **智能体工具**：`geo_probe` 识别数据并返回描述，`geo_render` 推送到面板并等待渲染回执（状态、要素数、范围、WKID）。

## 支持的数据

| 类型 | 输入 | 说明 |
| --- | --- | --- |
| GeoJSON | `.geojson` | 矢量图层，支持属性弹窗 |
| Shapefile | `.zip`（上传）；`.shp`（工作区） | 上传需包含 `.shp`、`.dbf`，建议带 `.prj`、`.shx`；工作区可直接选解压后的 `.shp`，同名 `.shx/.dbf/.prj/.cpg` 自动补齐 |
| File Geodatabase | `.zip`（上传）；`.gdb` 目录（工作区） | 需要 `gdal-async`；支持多图层选择 |
| CSV | `.csv` | 由经纬度列或 WKT 列生成 |
| GeoTIFF | `.tif`、`.tiff`、`.cog` | 宿主按需切片；优先读内嵌 GeoKeys（EPSG + 仿射变换），缺失时回退同目录侧车文件（`.tfw`/`.wld` 提供仿射，`.prj` 提供投影）。侧车不全时会明确告知缺什么。支持 EPSG:3857/4326/4490/4214 |
| XYZ | 切片地址或 `{z}/{x}/{y}` 模板 | 栅格切片服务 |
| WMS | 服务地址 | 通过 getCapabilities 选择图层 |
| WMTS | 服务地址或 `{level}/{col}/{row}` 模板 | 支持 Layer / Style / TileMatrixSet / Format |
| 3D Tiles | `tileset.json` 地址 | 需要 WebGL2 |
| MapServer | ArcGIS REST 地址 | 动态或缓存地图服务 |
| FeatureServer | ArcGIS REST 地址 | 矢量图层，支持属性弹窗 |
| ImageServer | ArcGIS REST 地址 | 栅格影像服务 |
| SceneServer | ArcGIS REST 地址 | 场景图层，需要 WebGL2 |

### 坐标系

- 二维 `MapView` 始终固定为 Web Mercator（EPSG:3857），初始是否有底图不影响视图坐标系。工具条支持“自动 / 2D / 3D”：自动模式下 SceneServer、3D Tiles 或启用地形的 DEM 触发 `SceneView`，也可手动强制二维或三维。
- Shapefile 按 `.prj`、FileGDB 按数据集坐标系自动转换到 WGS84。
- 本地和 URL GeoJSON 若带旧版 `crs` 成员（如 `EPSG:4547`），宿主会用 `proj4` 动态投影到 WGS84；未声明时按 GeoJSON 规范视为 WGS84，不猜测坐标系。
- CSV 的坐标列和 WKT 列都可通过 `crs` 指定源坐标系；声明非 WGS84 时由宿主转换为 GeoJSON，未声明时按 WGS84 处理。
- GeoTIFF 在宿主切片时转换，仅支持 EPSG:3857/4326/4490/4214；侧车 `.prj` 中的投影通过 proj4 / gdal-async 反查 EPSG。前端使用显式的 3857 `TileInfo` 和范围，descriptor bbox 始终保存 WGS84 供定位。
- XYZ / WMTS / 缓存 MapServer 使用固定瓦片网格，无法动态重投影，加载前会校验 Web Mercator 兼容性；WMS、FeatureServer 与动态 ArcGIS 服务由服务端或 ArcGIS 按视图坐标系处理。
- SceneServer / 3D Tiles 保留服务自身的空间参考、原点和变换矩阵，不经过普通矢量重投影。

### DEM 影像与三维地形

- 在 GeoTIFF / ImageServer 图层的样式设置中选择“数据用途”：普通影像或高程数据（DEM）。不会仅凭单波段自动认定为 DEM。
- 二维 DEM 使用全图采样统计、2%–98% 拉伸范围和统一高程色带；NoData 透明，不再按每张瓦片单独归一化。
- 三维 DEM 可同时显示高程色带和启用“作为地形高程”。本地 GeoTIFF 通过 `BaseElevationLayer` 请求 `/dsh-geo/elevation/{jobId}/{level}/{row}/{col}.bin`，返回 Float32 数值而非 PNG，并加入 `map.ground.layers`，因此会产生真实地形起伏。
- 高程 ImageServer 在三维中使用原生 `ElevationLayer`；同一个服务在二维仍只能作为影像显示，没有地形。
- 高度单位支持米和英尺（英尺自动乘以 0.3048）；高程瓦片使用最近邻，避免 NoData 被普通双线性混插成有效高度。垂直基准不会被猜测或自动转换。
- 第一版只允许一个活动地形源，启用新地形会替换旧地形；图层管理显示当前地形。删除图层或重载会复用稳定 jobId 并关闭旧 GeoTIFF 文件句柄，不使用定时清理。

## 环境要求

- `dsh` >= 0.2.1-rc.2（开发环境 0.2.1-rc.5），Node.js >= 22。
- 支持 **WebGL2** 的浏览器（ArcGIS SDK 的 2D / 3D 都依赖 WebGL2）。
- 可选：`gdal-async`，用于 FileGDB 读取与 Shapefile 导出，安装方式见下文；未安装时其他格式不受影响。
- 文本标注依赖 Esri 字体：3D 标注使用 woff2 字体（`public/fonts/woff2`，约 19 MB）；2D 标注使用字形页（`public/fonts/arial-unicode-ms-regular/*.pbf` 与 `...-bold`，约 38 MB；每套字体覆盖全部 256 个码位段，中文字形与拉丁字符为真实字形，谚文段为空占位页，避免 SDK 因缺页导致整层不显示）。npm 包已内置；从 Git 安装或开发环境由 `npm run fetch:fonts` 一次性下载这两类字体，失败不影响安装，可重试补齐。

## 安装

插件已发布到 npm，推荐按包名安装（直接下载预构建产物，不触发本地构建）：

```sh
dsh plugin add dsh-geo-map
```

需要固定版本时：

```sh
dsh plugin add dsh-geo-map@0.8.0
```

也可以直接从 GitHub 安装：

```sh
dsh plugin add https://github.com/gischina2/dsh-geo-map
```

Git 地址安装会执行 `prepare`：构建宿主包、客户端包与 ArcGIS 离线资源，并下载 3D 字体，因此首次安装较慢；字体下载失败不影响安装成功。npm 包已包含这些产物。

安装后重启 `dsh`，打开会话，点击右侧边栏按钮并选择地图面板。

### 可选：安装 gdal-async（复用预编译二进制）

`gdal-async` 是可选 peer 依赖，不随插件安装。**优先复用预编译二进制，不要在本机源码编译**；无法访问 GitHub Releases 或缺少 Python / C++ 工具链时，直接把匹配 ABI 的 `gdal.node` 复制进 profile。

1. 在 profile 中登记依赖（构建脚本被 pnpm 拦截属预期）：

```sh
dsh plugin --profile <name> add gdal-async
```

2. 放行安装脚本，编辑 `<DSH_HOME>/profiles/<name>/pnpm-workspace.yaml`：

```yaml
allowBuilds:
  koffi: false
  gdal-async: true
```

> pnpm 12 不再读取 `package.json` 中的 `pnpm` 字段，`allowBuilds` 必须写在 `pnpm-workspace.yaml`。

3. 确认 ABI 目录：`process.versions.modules` 即 ABI 号，目录为 `node-v<ABI>-<platform>-<arch>`：

```sh
node -p "process.versions.modules"
# 例如 137 → node-v137-win32-x64
```

4. 复制预编译二进制到 profile（Windows PowerShell）：

```powershell
$abi = node -p "process.versions.modules"
$dst = "$env:DSH_HOME\profiles\<name>\node_modules\gdal-async\lib\binding\node-v$abi-win32-x64"
New-Item -ItemType Directory -Force $dst | Out-Null
Copy-Item "D:\path\to\gdal.node" "$dst\gdal.node" -Force
```

源文件可取自另一台已装好 `gdal-async` 的机器，或官方 Releases 的 `node-v<ABI>-win32-x64.tar.gz` 解压结果；版本需与 profile 中的 `gdal-async` 一致（例如 3.12.3）。

5. 再次安装，node-pre-gyp 会识别到二进制已存在：

```sh
dsh plugin --profile <name> install
# ... gdal.node already installed
```

6. 验证并重启 `dsh`：

```sh
cd <DSH_HOME>/profiles/<name>
node -e "const g=require('gdal-async');console.log(g.version,g.drivers.count())"
# 3.12.3 139
```

Linux / macOS 将目录替换为 `node-v<ABI>-linux-x64`、`node-v<ABI>-darwin-arm64`，步骤相同。不要复制 ABI 或平台不匹配的二进制。

## 服务器 / 局域网部署

插件不依赖 `localhost`：面板请求、离线资源、天地图代理与导出下载都使用相对路径。

1. 绑定**具体网卡地址**启动（dsh 拒绝 `0.0.0.0` 这类通配地址）：

```sh
dsh --profile geo --host 192.168.0.99 --port 5181
```

2. 在服务器防火墙放行该端口（Windows 用 `New-NetFirewallRule`，Linux 用 `firewall-cmd` / `ufw`）。
3. 客户端打开启动日志中的地址：`http://192.168.0.99:5181/?token=...`。同一 token 可多客户端使用；不要暴露到不可信网络。

注意事项：

- 每台客户端都需要支持 WebGL2 的浏览器与显卡驱动。
- 数据 URL 由客户端浏览器直接访问；仅服务器可达的数据源请先上传，或让 `geo_probe` 通过 `path` / `attachmentId` 由宿主读取。
- 天地图切片由服务器代理，服务器需能访问 `tianditu.gov.cn`。
- `/dsh-geo/tianditu/*`、`/dsh-geo/tiles/*`、`/dsh-geo/elevation/*` 为兼容 ArcGIS 切片加载器不校验会话，其余 `/dsh-geo/api/*` 需要会话；请仅在可信局域网使用，或在前置反向代理上加认证。
- 多用户共享时图层列表按会话隔离，底图配置与 tk 全服务器共享。

## 使用

### 加载数据

- **从文件添加**：支持 FileGDB(zip)、Shapefile(zip)、GeoTIFF、GeoJSON、CSV；按内容识别格式。Shapefile 和 FileGDB 必须打包上传（浏览器不能选文件夹），工作区中可直接选解压后的 `.shp` 或 `.gdb` 目录。文件保存在工作区 `.dsh-geo/uploads`（不可写时回退插件持久化目录），刷新或重启后仍可恢复。
- **从工作区添加**：支持 `.geojson`、`.zip`、`.csv`、`.shp`、`.tif`、`.tiff`、`.cog` 以及 `.gdb` 目录；只列出可加载的文件。超过 64 MB 的 zip 只按扩展名当作 Shapefile，FileGDB 压缩包可能误判，建议改用从文件添加。
- **从URL添加**：先选择数据类型（自动识别 / GeoScene MapServer / GeoScene FeatureServer / GeoScene ImageServer / GeoScene SceneServer / 3D Tiles / OGC WMS / OGC WMTS / 切片图层（XYZ、TMS） / GeoJSON / CSV），再填写该类型参数；自动识别按扩展名、切片模板或服务元数据判断，WMS / WMTS 会读取图层列表。手动指定类型时即使探测失败也可按填写参数加载。Shapefile、FileGDB、GeoTIFF 不支持 URL 加载，请使用“从文件添加”。
  - GeoScene Server：Layer ID、Token。
  - 3D Tiles：tileset.json 地址。
  - OGC WMS：图层、版本、样式、格式、透明背景。
  - OGC WMTS：Layer、Style、TileMatrixSet、Format、KVP / RESTful。
  - 切片图层（XYZ、TMS）：瓦片方案、瓦片大小、最小 / 最大层级、子域名。
  - GeoScene ImageServer：用途、是否作为三维地形。
  - 通用：CRS 与请求头（每行 `Key: Value` 或 JSON）。
- **从JSON添加**：直接加载 `GeoLayerDescriptor`（需含 `id`、`sourceType`、`ref`），适合复用 `geo_probe` 输出。

### 图层管理

地图右上角的图层管理按钮提供两种视图：

- **绘制顺序**：拖拽左侧手柄排序，上方图层覆盖下方。
- **数据源**：按添加顺序（底层在前），同源分组，直接显示路径或地址，不受排序影响。分组规则：FileGDB 内部多图层共享一个组；工作区文件按父目录分组（同目录下 GeoJSON / Shapefile / CSV / GeoTIFF 混合也归一组）；URL 与上传源一源一组；不受排序影响。

行内操作：显隐、定位、刷新、样式（颜色、透明度、点/线/面符号）、导出、移除；双击名称重命名；分组 `×` 整组移除需二次确认。

### 导出

图层行「···」菜单 →「导出」：

- **GeoJSON**：GeoJSON、CSV、Shapefile 可直接导出；FileGDB 仍需 `gdal-async` 读取。
- **Shapefile (.zip)**：需要 `gdal-async`，缺失时返回 `GDAL_UNAVAILABLE`。

导出由宿主读取原始数据源，因此 URL 添加的 GeoJSON / CSV 也能导出（要求宿主可访问）；WMS、WMTS、XYZ、MapServer、FeatureServer、ImageServer、SceneServer、3D Tiles、GeoTIFF 会置灰不可导出。

### 底图配置

点击工具条 **底图配置**：

- **天地图 tk**：**插件不内置默认 tk**（内置密钥会共享配额、随时可能失效）。请在[天地图开放平台](https://console.tianditu.gov.cn/)申请自己的密钥后填入；tk 保存在宿主，由代理注入，浏览器不接触明文。未填写时两个天地图底图置灰并提示“未配置 tk”，不影响添加自定义底图。
- **自定义底图**：GeoScene MapServer、GeoScene ImageServer、XYZ/TMS 或 OGC WMTS，填写地址加入列表，保存后立即生效。仅支持 Web Mercator（EPSG:3857）；XYZ/TMS 按 3857 处理，WMTS 读取 Capabilities 校验 TileMatrixSet，MapServer 校验缓存标记与 `tileInfo.spatialReference`，ImageServer 校验缓存 `tileInfo` 与坐标系，不兼容时保存前直接报错。
- **固定项**：天地图矢量 / 影像不可移除；使用 `_w` Web Mercator 服务，`_c` 经纬度服务不适用于当前视图。
- **地址规则**：WMTS 填服务地址 + Layer 或含 `{level}/{col}/{row}` 的模板；XYZ/TMS 填切片根地址或 `{z}/{x}/{y}` 模板（TMS 行号自动翻转）；GeoScene MapServer / ImageServer 填缓存服务根地址。
- **离线与内网（原因明确区分）**：底图切换器会把不可用“天地图矢量”“天地图影像”置灰，悬浮提示与面板通知会说明具体原因，避免把断网和密钥失效混为一谈：
  - **未配置 tk**：提示去「底图配置」填写自己的密钥；
  - **网络问题**：浏览器断网，或宿主无法连接 `tianditu.gov.cn`（只有局域网、没有互联网）——提示“无互联网/网络受限，与 tk 是否有效无关”；
  - **tk 问题**：天地图返回 4xx（实测无效 tk 会返回 401/403/418），或返回 HTTP 200 但内容是 JSON/XML 错误说明——提示“tk 无效、过期或未授权，网络本身正常”；
  - **限流**：HTTP 429——提示 tk 配额用尽或请求过于频繁。

  网络异常与限流每 60 秒自动重试，恢复后自动解除置灰；tk 无效不自动重试，更换 tk 后立即重新探测。当前选中的底图变为不可用时，会自动回退到第一个可用的自定义底图；没有可用底图则清空底图并提示原因。
- **内网添加底图不阻塞**：自定义底图的元数据探测统一带 8 秒超时；断网、缺少 CORS、内网地址不回包等网络级失败一律放行保存，只有服务端明确返回“非缓存服务 / 非 Web Mercator”才拦截，确保离线或纯内网环境也能添加自己的底图。自定义底图最多 30 条，达到上限后弹窗会提示先移除。

### 智能体工具

| 工具 | 说明 |
| --- | --- |
| `geo_probe` | 将文件路径、对话附件或 URL 解析为 `GeoLayerDescriptor`；相对路径按会话工作区解析，越界拒绝。 |
| `geo_render` | 将描述入队并渲染，地图面板未打开时自动打开；最多等待 12 秒返回回执（状态、要素数、范围、WKID），无面板连接时返回 `pending`，下次打开面板自动消费。 |
| `geo_status` | 查询渲染状态：传 `id` 查看该图层最近的图层/地形回执；不传则返回最近回执与本会话未消费任务，不修改图层。 |
| `geo_update` | 修改已存在图层的 `title`、`opacity`、`visible`、`renderer`、`viewType` 等属性，`patch` 浅合并到原 descriptor，无需重新探测。 |
| `geo_remove` | 从地图面板与图层列表移除指定图层；图层不存在时返回 `skipped`，不报错。 |
| `geo_smart_style` | 智能制图：与面板「样式 → 智能制图」共用同一算法（自然间断点/等间隔/分位数/标准差/手动 5 种方法、30+ 色带、级数 1–10 默认 5、唯一值默认全部类别最多 500、抽样上限 10000）。兼容旧 `method`（`auto`/`unique`/`class-breaks`），也支持 `template`（`location`/`color`/`size`/`unique`/`heatmap`/`dot-density`/`color-size`/`unique-size`）、分级 `method`（`natural-breaks`/`equal-interval`/`quantile`/`std-dev`/`manual`）、`classes`（1–10，默认 5）、`manualBreaks`（手动断点数组）、`stdDevMultiplier`（0.5/1/2）、`rampId`、`reverseRamp`（翻转色带）、`theme`（`high-to-low`/`above-below`/`above`/`below`/`center`/`extreme`，兼容旧 `low-to-high`/`diverging`）、`themeAnchor`/`themeBandWidth`、`roundClasses`（中间断点取整步长，0 不取整）、`normalizationField`（划分依据数值字段，按 v/norm 比值分级）、`paletteId`、`uniqueLimit`，以及 P2 新增的 `valueExpression`（Arcade 表达式，与 `field` 互斥）、`secondaryField`（`color-size`/`unique-size` 大小字段）、点密度 `dotValue`/`dotSize`/`color`。P2 面板同步新增：下拉框选择字段（首项不设「不映射字段」，直接列出字段并以字段真实类型如 string/double/date 作后缀，未选字段时显示「请选择字段」隐藏占位，选字段后才显示推荐样式卡片与样式选项；标题旁说明图标悬停/聚焦显示中文介绍，面板不设字段弹窗、属性芯片与表达式编辑入口）、点密度渲染、自建颜色选择器（RGB/HSV/透明度与 localStorage 已保存色 `dsh-geo-map:saved-colors`）、符号库跨类别搜索、「全部」视图与自定义 SVG/PNG 符号上传（缩放至 ≤128px PNG dataURL 存于图层 `symbol.url` 与 localStorage `dsh-geo-map:custom-symbols`，渲染为 `PictureMarkerSymbol`）。`opacity`/`renderer`/`labeling`/`popup` 等样式类 `geo_update` patch 原地生效不重建图层。面板样式选项还提供直方图范围调整、「其他/不含值」兜底符号与勾选、唯一值标签/勾选/排序、「色带图库」与自绘地图图例（图例标题/显示开关写入图层描述符并随会话保存）。点 `heatmap` 可不带 `field`，柔化边缘滑块 2.5–60（步长 0.5），热力色带不透明度与图层整体不透明度相互独立。返回实际应用的 `renderer` 与 `stats`。 |
| `geo_attribute_table` | 打开或关闭指定图层的属性表（`visible: false` 关闭），`keyword` 可预填搜索过滤词；面板确认后返回 `opened` / `closed`。 |
| `geo_layers` | 读取面板实时持久化的图层列表（含 UI 上改过的名称、样式、标注、弹窗与显隐）；传 `id` 返回完整 descriptor。 |
| `geo_gdb_layers` | 列出 FileGDB（`.gdb` 目录或含 `.gdb` 的 zip）内部图层名，供 `filegdb.layerName` 使用。 |

以上工具只在对话中由智能体调用；`geo_smart_style` / `geo_attribute_table` 作用于已打开的地图面板，其余工具以图层描述符为中心；相同数据源会自动跳过。

## 配置

配置写入 `~/.dsh/dsh-geo-map/config.json`，可用 `DSH_GEO_CONFIG` 覆盖；通常通过 **底图配置** 弹窗管理。

- `tianditu.*`：`key`（内置）、`enabled`（`true`）、`defaultLayer`（`vec` / `img` / `ter`）、`withAnnotation`（`true`）、`protocol`（`https`）、`proxy`（`true`）、`referer`（可选）。
- `offline.*`：`allowOnlineBasemap`（`true`）。
- `basemaps`：自定义底图数组，最多 30 条。
- `limits.*`：`maxUploadBytes`（512 MB）、`maxFeatures`（200000）、`maxRasterPixels`（500000000）、`conversionTimeoutMs`（300000，转换软超时）。这些限额由宿主实际执行，保存配置后立即生效。

删除配置文件后，下次启动恢复默认。

## 常见问题

- **底图空白**：先看提示区分原因——“网络问题”表示宿主连不上 `tianditu.gov.cn`（无互联网或被防火墙限制），应恢复网络或改用内网自定义底图；“tk 问题”表示密钥无效、过期或超配额，应更换 tk；“未配置 tk”则需要先填写密钥。
- **提示不支持 WebGL2**：开启硬件加速或更换新版 Chromium / Edge / Firefox。
- **FileGDB 加载失败**：按“可选：安装 gdal-async”复制预编译二进制并重启。
- **标注缺失或空白（2D/3D）**：执行 `npm run fetch:fonts` 后重启，将补齐 `public/fonts/woff2`（3D）与二维字形页。
- **远程 URL 403 / CORS**：矢量数据由浏览器直接请求，请改用支持 CORS 的地址，或先下载到工作区再加载。
- **GeoJSON 只显示部分要素**：同一文件的点、线、面混合时，ArcGIS GeoJSONLayer 只渲染第一个几何类型（回执的要素数与范围也只统计该类型）。请按几何类型拆分后分别加载；Shapefile 导出同样要求单一几何类型。

## 开发

```sh
npm install
npm run typecheck
npm run build        # 宿主 + ArcGIS 离线包 + 客户端
npm run verify:offline
npm test             # 宿主冒烟测试：路由、回执、导出、上传、引用
npm run dev          # 独立演示页 127.0.0.1:5173
```

`lib/`、`dist/`、`dist-demo/`、`public/vendor/`、`public/assets/`、`public/fonts/` 为生成目录，已被 git 忽略。

独立演示页没有 Host，文件上传与转换在浏览器内完成：GeoJSON、CSV（经纬度或 WKT）、Shapefile（zip）、GeoTIFF（仅 EPSG:4326 / 4490 / 4214 / 3857，支持二维影像与三维地形）可直接上传；GeoTIFF 瓦片由浏览器按需渲染，上传文件保存在 IndexedDB，刷新后仍能恢复图层。FileGDB 依赖 GDAL，仍需在 DSH 插件中使用。

## 市场

`cordis.patch.yml` 为必需的 bundle 清单；市场条目见 [marketplace/gischina2__dsh-geo-map.yml](marketplace/gischina2__dsh-geo-map.yml)。

## 许可证

MIT

---

- **作者**：易智瑞西安
- **邮件**：liwei@geoscene.cn
