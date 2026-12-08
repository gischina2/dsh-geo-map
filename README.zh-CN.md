# dsh-geo-map

[English](README.md) | **简体中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的空间数据可视化插件。它在右侧边栏增加地图面板，基于 ArcGIS Maps SDK for JavaScript 4.x 渲染 **13 类空间数据**，SDK 资源完全离线，并内置开箱可用的天地图底图。

## 功能特性

- **13 类格式与服务**：GeoJSON、Shapefile、FileGDB、CSV（经纬度）、GeoTIFF、XYZ、WMS、WMTS、3D Tiles、MapServer、FeatureServer、ImageServer、SceneServer。
- **四种数据入口**：上传文件、工作区选择、远程 URL、粘贴 JSON。
- **图层管理**：按数据源分组，支持去重、显隐、透明度、颜色、绘制顺序、重命名、重新加载、定位与移除。
- **要素属性弹窗**：点击要素查看属性（GeoJSON、CSV、Shapefile、FileGDB、FeatureServer）。
- **导出**：内置 GeoJSON 与 CSV 导出；安装可选原生依赖 `gdal-async` 后支持 Shapefile 与 FileGDB 导出。
- **会话隔离**：每个对话维护独立图层列表，刷新页面后自动恢复。
- **离线优先**：ArcGIS SDK、资源与字体全部由插件自身提供，只有数据源与底图需要联网。
- **底图**：内置天地图矢量/影像两个不可移除底图，tk 可替换；支持自定义 WMTS / XYZ / TMS / ArcGIS MapServer 缓存切片底图。
- **智能体工具（无界面）**：`geo_probe` 将文件路径、附件或 URL 解析为图层描述；`geo_render` 将描述推送到面板并等待渲染回执。
- **渲染回执**：宿主回传图层是否真正加载成功，以及要素数、范围和 WKID。

## 支持的数据

| 类型 | 常见输入 | 说明 |
| --- | --- | --- |
| GeoJSON | `.geojson`、`.json` | 矢量图层，支持属性弹窗 |
| Shapefile | `.zip`、`.shp` | 压缩包或单个 shp |
| File Geodatabase | `.gdb` | 需要可选依赖 `gdal-async`；支持多图层选择 |
| CSV | `.csv` | 由经度 / 纬度列生成点数据 |
| GeoTIFF | `.tif`、`.tiff` | 宿主切片，可加载大栅格 |
| XYZ 切片 | 切片地址或 `{z}/{x}/{y}` 模板 | 栅格切片服务 |
| WMS | 服务地址 | 通过 getCapabilities 选择图层 |
| WMTS | 服务地址或 `{level}/{col}/{row}` 模板 | 支持 Layer / Style / TileMatrixSet / Format |
| 3D Tiles | `tileset.json` 地址 | 需要 WebGL2 |
| MapServer | ArcGIS REST 地址 | 动态或缓存地图服务 |
| FeatureServer | ArcGIS REST 地址 | 矢量图层，支持属性弹窗 |
| ImageServer | ArcGIS REST 地址 | 栅格影像服务 |
| SceneServer | ArcGIS REST 地址 | 场景图层，需要 WebGL2 |

## 环境要求

- `dsh` >= 0.2.1-rc.2（开发环境为 0.2.1-rc.5）
- Node.js >= 22
- 支持 **WebGL2** 的浏览器（ArcGIS Maps SDK 的 2D / 3D 视图都要求 WebGL2）
- 可选：原生依赖 `gdal-async`，用于 FileGDB 读取与 Shapefile / FileGDB **导出**。它是可选依赖，安装失败不会影响插件整体运行——其他格式仍可用，只有相关操作会返回明确错误。

完全离线的 **3D 文本标注** 需要 Esri SDK 字体，而 `@arcgis/core` 包不包含这些字体。安装脚本会把它们下载到 `public/fonts/woff2`（约 19 MB，只需一次）；下载失败不会导致安装失败，3D 标注会降级，重新执行 `npm run fetch:fonts` 即可补齐。2D 标注不受影响。

## 安装

从插件市场或按包名安装：

```sh
dsh plugin add dsh-geo-map
```

直接从 GitHub 安装：

```sh
dsh plugin add https://github.com/gischina2/dsh-geo-map
```

从 Git 地址安装会执行 `prepare`：构建宿主包、客户端包与 ArcGIS SDK 离线包，复制离线资源，并下载 3D 标注字体（约 19 MB，只需一次）。因此首次安装比发布包慢；字体下载失败不影响安装成功。

安装完成后重启 `dsh`，打开会话，点击右侧边栏按钮并选择地图面板。

## 使用

1. 在右侧边栏打开地图面板。
2. 通过底部工具条上传文件、浏览工作区、添加 URL 或粘贴 JSON。
3. 通过地图右上角的 **图层管理** 按钮（堆叠图层图标）管理图层：每行支持定位、重新加载、导出、样式、显隐与移除。
4. 点击要素打开属性弹窗。

### 底图

点击工具条中的 **底图** 打开底图配置弹窗：

- **天地图 tk**：内置 tk 开箱可用，粘贴新 tk 即可替换。tk 保存在宿主，由宿主代理注入切片请求，浏览器不会拿到明文。
- **自定义底图**：选择 WMTS、XYZ、TMS 或 ArcGIS MapServer 缓存切片，填写服务地址并加入列表。保存后底图切换器立即出现，移除后立即消失。
- **固定项**：天地图矢量 / 影像两个底图不可移除。
- **地址规则**：
  - WMTS：服务地址 + Layer，或直接填写包含 `{level}/{col}/{row}` 的模板地址。
  - XYZ：切片根地址（插件自动拼接 `{level}/{col}/{row}`），或 `{z}/{x}/{y}` 模板。
  - TMS：切片根地址，行号自动翻转。
  - MapServer：缓存 MapServer 根地址，插件自动拼接 `/tile/{level}/{row}/{col}`。

### 智能体工具

这两个工具内置在宿主中，**没有界面**，只在问答对话中由智能体调用，不需要在面板里点击任何按钮。

| 工具 | 用途 |
| --- | --- |
| `geo_probe` | 识别文件路径、对话附件或 URL，返回 `GeoLayerDescriptor`。相对路径按会话工作区解析，越界会被拒绝。 |
| `geo_render` | 把描述推送到侧边栏地图渲染，并等待渲染回执（状态、要素数、范围、WKID）。 |

## 交互方式

部分功能需要在地图面板中手动操作，另一部分会在问答对话过程中由智能体自动完成。

### 手动交互（面板 UI）

- 从右侧边栏打开地图面板。
- 通过工具条加载数据：上传 / 拖拽、工作区选择、远程 URL、粘贴 JSON。
  - **粘贴 JSON** 用于直接加载一个 `GeoLayerDescriptor`（需包含 `id`、`sourceType`、`ref`）。适合把对话中 `geo_probe` 输出的描述复制过来加载，或手写服务描述；日常加载数据不需要它。
- 管理图层：按绘制顺序或按数据源切换视图，行内显隐；通过行尾「···」菜单刷新、定位、样式、导出、移除；双击名称重命名。
- 将图层导出为 GeoJSON、CSV、Shapefile 或 FileGDB。
- 点击要素查看属性弹窗。
- 配置底图：替换天地图 tk、增删自定义底图、切换当前底图。

### 对话中自动交互

- 智能体调用 `geo_probe`，把文件路径、对话附件或 URL 解析为图层描述。此步骤只做识别，不会改变地图。
- 智能体调用 `geo_render`，描述会按会话入队；如果地图面板未打开，插件会自动打开面板。面板渲染图层并回传回执，`geo_render` 最多等待 12 秒，返回 `state`、要素数、范围与 WKID。若当前没有面板连接则返回 `pending`，待面板下次打开时自动消费并渲染。
- 相同数据源会自动识别并跳过，避免重复添加。
- 图层列表按会话持久化，刷新页面后自动恢复。
- 底图配置保存后立即生效，无需额外操作。

## 配置

配置写入 `~/.dsh/dsh-geo-map/config.json`（可用环境变量 `DSH_GEO_CONFIG` 覆盖）。通常通过 **底图** 弹窗管理，也可以手工编辑：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `tianditu.key` | 内置 tk | 天地图 tk，仅宿主可见，不会下发明文 |
| `tianditu.enabled` | `true` | 设为 `false` 关闭两个内置底图 |
| `tianditu.defaultLayer` | `vec` | `vec`、`img` 或 `ter` |
| `tianditu.withAnnotation` | `true` | 叠加注记图层 |
| `tianditu.protocol` | `https` | 纯内网可改为 `http` |
| `tianditu.proxy` | `true` | 宿主代理切片并注入 tk |
| `tianditu.referer` | — | tk 白名单校验时可选的 Referer |
| `offline.allowOnlineBasemap` | `true` | 内网离线环境可设为 `false` |
| `offline.fallbackBasemap` | `none` | `none` 或本地 `grid` |
| `basemaps` | `[]` | 自定义底图，最多 30 条 |
| `limits.maxUploadBytes` | 512 MB | 上传 / 转换大小上限 |
| `limits.maxFeatures` | 200000 | 矢量要素数上限 |
| `limits.maxRasterPixels` | 500000000 | 栅格像素上限 |
| `limits.conversionTimeoutMs` | 300000 | 转换超时 |

删除该文件后，下次启动会恢复默认配置。

## 离线行为

- ArcGIS SDK、资源、字体以及插件包全部由插件 / dsh 宿主提供，不会从 `js.arcgis.com` 加载。
- 只有数据地址与当前底图服务需要联网。当 `offline.allowOnlineBasemap: false` 且没有自定义底图时，地图回退到本地网格（`fallbackBasemap: none` 时为空画布）。
- `npm run verify:offline` 会静态检查构建产物中是否残留 ArcGIS CDN 硬引用。

## 安全说明

- 天地图 tk 保存在宿主配置中；代理模式下浏览器只看到 `/dsh-geo/tianditu/...` 地址。
- 地图 API 需要 dsh 会话；只有静态资源、字体、vendor 包、切片端点与显式开放给地图的文件是公开的。
- 工作区路径会按会话工作区解析校验，越界路径直接拒绝。
- 自定义底图输入会做清洗：仅允许 `http(s)` 地址、四种类型，且最多 30 条。

## 常见问题

**底图空白。** 宿主代理天地图切片，请确认 dsh 宿主可以访问 `tianditu.gov.cn`（HTTPS），且 tk 有效、未超配额。上游 403 会以 502 形式出现在地图中。

**提示“当前浏览器不支持 WebGL2”。** ArcGIS SDK 的 2D / 3D 都需要 WebGL2，请开启硬件加速或使用新版 Chromium / Edge / Firefox。

**FileGDB 加载失败。** `gdal-async` 是可选原生依赖；平台或 Node 版本没有预编译包时，需要按匹配的工具链手动安装：`npm install gdal-async`。

**3D 标注缺失。** 执行 `npm run fetch:fonts` 下载 Esri 标注字体到 `public/fonts/woff2`，然后重启 `dsh`。

**图层被判定为工作区外。** 请使用工作区选择器或上传文件；会话工作区之外的绝对路径会被主动拦截。

**大文件上传失败。** 宿主内存充足时可调大 `limits.maxUploadBytes`，或改用服务 URL 加载。

## 开发

```sh
npm install
npm run typecheck
npm run build        # 宿主 + ArcGIS SDK 离线包 + 客户端
npm run verify:offline
npm test             # 宿主冒烟测试：路由、回执、导出、上传、引用
npm run dev          # 独立演示页，127.0.0.1:5173
```

构建产物（`lib/`、`dist/`、`dist-demo/`、`public/vendor/`、`public/assets/`、`public/fonts/`）为生成文件，已被 git 忽略；`npm run prepare` 会在安装时生成。

### 目录结构

```text
src/
  client/            浏览器端：面板 UI、地图会话、ArcGIS 图层构建
  host/              dsh 宿主：路由、配置、转换、切片、安全、存储
  shared/            两端共享的协议、类型与错误码
  demo/              独立 Vite 演示页
scripts/             构建、资源复制、字体下载与离线校验
test/                宿主冒烟测试（路由、回执、导出、上传、引用）
marketplace/         待提交的市场条目
public/              生成的离线 SDK 资源、字体与 vendor 包
```

## 市场收录

插件自带必需的 `dsh.bundle` 清单（`cordis.patch.yml`）。用于 [dsh-market](https://github.com/dsh-market/dsh-market) 索引的待提交条目位于 [marketplace/gischina2__dsh-geo-map.yml](marketplace/gischina2__dsh-geo-map.yml)，在该仓库 `data/plugins/` 目录下提交 PR 即可。同一个索引同时驱动社区插件市场。

## 许可证

MIT
