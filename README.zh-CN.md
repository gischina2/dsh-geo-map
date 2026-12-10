# dsh-geo-map

[English](README.md) | **简体中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的空间数据可视化插件。它在右侧边栏提供基于 ArcGIS Maps SDK for JavaScript 4.x 的地图面板，支持 **13 类空间数据**，SDK 资源完全离线，内置天地图底图。

## 功能

- **13 类数据**：GeoJSON、Shapefile、FileGDB、CSV、GeoTIFF、XYZ、WMS、WMTS、3D Tiles、MapServer、FeatureServer、ImageServer、SceneServer。
- **四种入口**：添加文件（上传 / 拖拽）、从工作区选择、远程 URL、粘贴 JSON。
- **图层管理**：同一数据源分组；绘制顺序视图可拖拽排序，数据源视图按添加顺序显示；支持去重、显隐、透明度、颜色、点/线/面符号、重命名、刷新、定位、移除；悬停查看完整来源。
- **属性弹窗**：点击要素查看属性（GeoJSON、CSV、Shapefile、FileGDB、FeatureServer）。
- **导出**：矢量图层可导出 GeoJSON；安装可选依赖 `gdal-async` 后支持 Shapefile（`.zip`）。
- **会话隔离与离线**：图层列表按会话保存并在刷新后恢复；ArcGIS SDK、资源与字体均由插件自身提供。
- **底图**：内置天地图矢量 / 影像两个不可移除底图，tk 可替换；支持自定义 WMTS / XYZ / TMS / ArcGIS MapServer 缓存底图。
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

- Shapefile 按 `.prj`、FileGDB 按数据集坐标系自动转换到 WGS84。
- GeoJSON 若带旧版 `crs` 成员（如 `EPSG:4547`），宿主会用 `proj4` 动态投影到 WGS84；未声明时按 GeoJSON 规范视为 WGS84。
- CSV 的经纬度列按 WGS84 处理；WKT 列可通过工具参数 `crs` 指定源坐标系。
- GeoTIFF 在宿主切片时转换，仅支持 EPSG:3857/4326/4490/4214；侧车 `.prj` 中的投影通过 proj4 / gdal-async 反查 EPSG。
- XYZ / WMTS 使用服务自身瓦片网格（通常为 Web Mercator），无法在浏览器端重投影；WMS 与 ArcGIS 服务由服务端按视图坐标系出图。

## 环境要求

- `dsh` >= 0.2.1-rc.2（开发环境 0.2.1-rc.5），Node.js >= 22。
- 支持 **WebGL2** 的浏览器（ArcGIS SDK 的 2D / 3D 都依赖 WebGL2）。
- 可选：`gdal-async`，用于 FileGDB 读取与 Shapefile 导出，安装方式见下文；未安装时其他格式不受影响。
- 3D 文本标注依赖 Esri 字体，npm 包已内置；从 Git 安装或开发环境由脚本下载到 `public/fonts/woff2`（约 19 MB，一次即可），失败不影响安装，可执行 `npm run fetch:fonts` 补齐。2D 标注不受影响。

## 安装

插件已发布到 npm，推荐按包名安装（直接下载预构建产物，不触发本地构建）：

```sh
dsh plugin add dsh-geo-map
```

需要固定版本时：

```sh
dsh plugin add dsh-geo-map@0.3.8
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
- `/dsh-geo/tianditu/*`、`/dsh-geo/tiles/*` 为兼容 ArcGIS 切片加载器不校验会话，其余 `/dsh-geo/api/*` 需要会话；请仅在可信局域网使用，或在前置反向代理上加认证。
- 多用户共享时图层列表按会话隔离，底图配置与 tk 全服务器共享。

## 使用

### 加载数据

- **添加文件**：支持 GeoJSON、Shapefile zip、CSV、GeoTIFF、FileGDB zip；按内容识别格式。Shapefile 和 FileGDB 必须打包上传（浏览器不能选文件夹），工作区中可直接选解压后的 `.shp` 或 `.gdb` 目录。文件保存在工作区 `.dsh-geo/uploads`（不可写时回退插件持久化目录），刷新或重启后仍可恢复。
- **从工作区选择**：支持 `.geojson`、`.zip`、`.csv`、`.shp`、`.tif`、`.tiff`、`.cog` 以及 `.gdb` 目录；只列出可加载的文件。超过 64 MB 的 zip 只按扩展名当作 Shapefile，FileGDB 压缩包可能误判，建议改用添加文件。
- **远程 URL**：按扩展名、切片模板或服务元数据识别；WMS / WMTS 会读取图层列表。
- **粘贴 JSON**：直接加载 `GeoLayerDescriptor`（需含 `id`、`sourceType`、`ref`），适合复用 `geo_probe` 输出。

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

### 底图

点击工具条 **底图**：

- **天地图 tk**：内置可用，粘贴新 tk 即可替换；tk 保存在宿主，代理注入，浏览器不接触明文。
- **自定义底图**：WMTS、XYZ、TMS 或缓存 ArcGIS MapServer，填写地址加入列表，保存后立即生效。
- **固定项**：天地图矢量 / 影像不可移除。
- **地址规则**：WMTS 填服务地址 + Layer 或含 `{level}/{col}/{row}` 的模板；XYZ 填切片根地址或 `{z}/{x}/{y}` 模板；TMS 填切片根地址（行号自动翻转）；MapServer 填缓存服务根地址。

### 智能体工具

| 工具 | 说明 |
| --- | --- |
| `geo_probe` | 将文件路径、对话附件或 URL 解析为 `GeoLayerDescriptor`；相对路径按会话工作区解析，越界拒绝。 |
| `geo_render` | 将描述入队并渲染，地图面板未打开时自动打开；最多等待 12 秒返回回执（状态、要素数、范围、WKID），无面板连接时返回 `pending`，下次打开面板自动消费。 |

两个工具都没有界面，只在对话中由智能体调用；相同数据源会自动跳过。

## 配置

配置写入 `~/.dsh/dsh-geo-map/config.json`，可用 `DSH_GEO_CONFIG` 覆盖；通常通过 **底图** 弹窗管理。

- `tianditu.*`：`key`（内置）、`enabled`（`true`）、`defaultLayer`（`vec` / `img` / `ter`）、`withAnnotation`（`true`）、`protocol`（`https`）、`proxy`（`true`）、`referer`（可选）。
- `offline.*`：`allowOnlineBasemap`（`true`）、`fallbackBasemap`（`none` 或 `grid`）。
- `basemaps`：自定义底图数组，最多 30 条。
- `limits.*`：`maxUploadBytes`（512 MB）、`maxFeatures`（200000）、`maxRasterPixels`（500000000）、`conversionTimeoutMs`（300000）。

删除配置文件后，下次启动恢复默认。

## 常见问题

- **底图空白**：确认宿主可访问 `tianditu.gov.cn`，tk 有效且未超配额。
- **提示不支持 WebGL2**：开启硬件加速或更换新版 Chromium / Edge / Firefox。
- **FileGDB 加载失败**：按“可选：安装 gdal-async”复制预编译二进制并重启。
- **3D 标注缺失**：执行 `npm run fetch:fonts` 后重启。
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

## 市场

`cordis.patch.yml` 为必需的 bundle 清单；市场条目见 [marketplace/gischina2__dsh-geo-map.yml](marketplace/gischina2__dsh-geo-map.yml)。

## 许可证

MIT
