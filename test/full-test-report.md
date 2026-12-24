# dsh-geo-map 第 1 轮全项目全功能测试报告

- **测试执行**：QA 工程师 严过关（`software-qa-engineer`）
- **测试仓库**：`D:/codes/ai/dsh/dsh-geo-map`（版本 `0.8.0`，TypeScript + React + ArcGIS Maps SDK for JavaScript 5.x + Node 宿主插件）
- **运行环境**：Node v22.23.4，Chromium `chromium-1228/chrome-win64/chrome.exe`（Playwright 1.60.0，SwiftShader WebGL 软渲染）
- **测试纪律**：未修改任何 `src/`、`scripts/`、`package.json` 业务源码（本 QA 全程仅写入 `test/` 下测试脚本/报告与临时目录临时脚本，临时脚本已在收尾时清理）。
- **智能路由结论（Send To: Engineer / team-lead 转交工程师）**：发现 **2 个确认源码 Bug**（BUG-01 P1、BUG-02 P2），其余失败项均已在 QA 侧自行修正测试脚本并复测通过。

---

## 1. 结论摘要（Summary）

| 板块 | 结果 | 通过率 / 说明 |
| --- | --- | --- |
| **A. 静态与自动化** | **5/5 命令通过**（typecheck、build、npm test、verify:offline、test:online） | `typecheck` exit 0；`build` exit 0；`npm test` exit 0（host-smoke + line-smart + feature-smart 全 PASS）；`verify:offline` exit 0（仅 1 条 WARN）；`test:online` exit 0（144 条断言 PASS，0 FAIL） |
| **B. 真实全栈 + 浏览器 E2E（第 2 轮回归后）** | **共 49 项：48 PASS / 1 FAIL** | **测试通过率 48/49 = 97.96%**；唯一 FAIL 为确认源码 Bug `BUG-01` |
| 运行时错误指标 | **pageErrors = 0；hostErrors = 0；phaseErrors = 0；本地（127.0.0.1）请求失败 = 0** | 非瓦片网络 console error 共 **16** 条，全部为同一个源码问题 `BUG-02`（Accessor `minValue` 只读属性警告）；其余约 4656 条 console error 为外部缓存底图瓦片 404（`isTileNet=true`） |

**按 P 阶段统计（第 2 轮最终结果，取自 `test/.qa-artifacts/results.json`）**：

| 阶段 | PASS | FAIL | 小计 |
| --- | ---: | ---: | ---: |
| P0 启动与底图 | 2 | 0 | 2 |
| P1 数据添加与加载 | 11 | 1（BUG-01） | 12 |
| P2 图层卡片操作栏 | 12 | 0 | 12 |
| P3 属性表全量与过滤 | 4 | 0 | 4 |
| P4 智能制图-线 | 5 | 0 | 5 |
| P4 智能制图-点 | 3 | 0 | 3 |
| P4 智能制图-面 | 2 | 0 | 2 |
| P5 符号库与符号样式 | 4 | 0 | 4 |
| P6 其他工具条与面板 | 5 | 0 | 5 |
| **合计** | **48** | **1** | **49** |

> 测试通过率与外部环境受限项严格区分：本次 49 个 E2E 检查项**没有因外部环境受限而失败的项**（外部瓦片 404 与外部服务请求 abort 单独在 §6 统计，未造成任何图层加载/切换/属性表断言失败）。

---

## 2. 测试拓扑（B 部分：真实宿主 HTTP + 真实生产客户端）

未使用 mock 桥，搭建方式如下（`test/qa-fullstack-server.mjs` + `test/qa-e2e-entry.tsx` + `test/full-e2e.mjs`）：

1. **宿主侧**：同一 Node HTTP 服务（监听 `127.0.0.1` 随机端口，第 2 轮为 `http://127.0.0.1:64030`）直接 `import('../lib/host/index.js')` 调用 `apply(ctx)` 注册**真实宿主路由处理器**，拦截并处理所有 `/dsh-geo/*` 请求（`/api/prepare`、`/api/upload`、`/api/gdb-layers`、`/api/attributes`、`/api/export`、`/api/layers` 持久化、`/vendor/*`、`/assets/*`、`/fonts/*`、工作区文件与瓦片代理等）。
   - `ctx` 注入真实会话 `qa-session`（`header.cwd` 与 `sandboxPolicy.workspaceRoot` 指向临时工作区），FileGDB 由宿主 `gdal-async`（自带 proj.db）真实解析转换。
2. **客户端侧**：用 esbuild 将 `test/qa-e2e-entry.tsx` 打包为浏览器 ESM（别名 `@shared`/`@client` 与源码一致），内部渲染生产组件 `<MapPanel>`（默认使用生产 `createHostBridge()`，API 基地址 `/dsh-geo/api`），外层容器带 `data-sidebar-right-session="qa-session"` 以模拟真实会话隔离。
3. **浏览器与视图驱动**：Chromium launch args 为 `['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']`，viewport `1600×1000`。通过 `.esri-view` 的 `__reactFiber$...` 向上找到 `type.name === 'MapPanel'`，遍历 `memoizedState` hooks 获取 `ref.current.view`（2D 为 `MapView`，3D 为 `SceneView`），并轮询 `loaded` / `layerView` 状态，所有网络数据均来自真实 GeoScene Online 或真实宿主转换接口。
4. **在线数据缓存与测试数据**：
   - 复用 `test/.cache/geosceneonline` 已缓存的真实 gallery 下载件：`shp-gansu.bin`（甘肃 SHP）、`gdb-roadtrip.bin`（含 12 个子图层的 `roadtrip.zip` FileGDB）、`csv-gongyuan.bin`（柳州 CSV）。
   - 工作区/fixtures 生成：`lines.geojson`（24 线，`flow` 数值 + `road`/`name` 字符串）、`points.geojson`（32 点，`pop` 数值 + `kind`）、`polys.geojson`（16 面，`gdp` 数值 + `cat`）、`points.csv`（20 行含经纬度）、`big.geojson`（3500 点，验证超 2000/3000 不截断与虚拟滚动）。
   - 在线服务：人口普查分省 FeatureServer/0（34 面）、`新型冠状病毒疫情全球病例统计new/FeatureServer`（2 子图层根自动展开）、`全国开展“地摊经济”的城市空间分布/FeatureServer/0`（count=2900，超过单页 `maxRecordCount` 2000）、在线 GeoJSON（item `1333012c08ca47f9bb113844bd933251`）、高分卫星影像 ImageServer、缓存底图 `tt5_WTL1/MapServer`。

---

## 3. A. 静态与自动化测试结果

| 序号 | 命令 | 退出码 | 结果 | 关键输出 / 说明 |
| --- | --- | ---: | --- | --- |
| A1 | `npm run typecheck`（`tsc --noEmit`） | 0 | PASS | 无类型错误（日志 `test/.qa-artifacts/logs/qa-typecheck.log`） |
| A2 | `npm run build` | 0 | PASS | host（`lib/host/index.js` 163.6kb）+ arcgis（`dist/arcgis.js` 15.4mb）+ client（`dist/client.js` 356.0kb）全部构建成功 |
| A3 | `npm test` | 0 | PASS | `HOST SMOKE TEST PASSED`（含持久化、弹窗配置、geo_smart_style 成功/失败回执、属性表命令队列、413 超限返回等）+ `LINE SMART STYLE UNIT TEST PASSED` + `FEATURE SMART STYLE UNIT TEST PASSED`（日志 `logs/qa-npmtest.log`） |
| A4 | `npm run verify:offline` | 0 | PASS（1 WARN） | `离线静态校验通过：无 js.arcgis.com / static.arcgis.com 硬引用`；WARN：`dist/arcgis.js` 含默认门户 URL `https://www.arcgis.com` 字符串，提示断网浏览器 Network 复核（非硬编码脚本/样式 CDN；E2E 中 ArcGIS SDK 由本地 `/dsh-geo/vendor/arcgis.js` 加载） |
| A5 | `npm run test:online` | 0 | PASS | `ONLINE SMOKE TEST PASSED`，**144 条 PASS / 0 FAIL**（145 个 PASS 文本含最终横幅 1 行），覆盖 gallery 真实数据探测、SHP/CSV/FileGDB/GDAL 转换、FeatureServer 分页与属性读取等（日志 `logs/qa-online.log`） |

---

## 4. B. 浏览器 E2E 必测清单逐项核对

### 4.1 数据添加与加载（P1：11 PASS / 1 FAIL，另有上传 FileGDB 多选等）

| 测试场景 | 结果 | 实测证据 |
| --- | --- | --- |
| URL 添加 GeoJSON（自动识别） | PASS | `lines.geojson`，地图 `geojson` 图层，`loaded=true`，renderer `simple`，范围 `[116.2,39.81,116.9,40.13]` |
| URL 添加 CSV（指定经纬度列） | PASS | `points.csv`，地图 `csv` 图层正常加载 |
| 添加 JSON（内联 dataUri GeoJSON，`.dsh-geo-tool-add-json`） | PASS | `内联GeoJSON测试` 成功入列并绘制 |
| 文件上传 Shapefile zip（`.dsh-geo-tool-add-file`） | PASS | `gansu.zip` 经宿主 GDAL 转 GeoJSON 加载，属性接口 `rows=1` |
| 文件上传 FileGDB zip 多选（12 子图层勾 2） | PASS | 勾选 `G219_1`、`G219_3` 全部新增、id 不同且宿主转换加载完成 |
| URL 添加 FeatureServer 单图层 | PASS | 人口普查分省 `feature` 图层加载 |
| URL 添加 FeatureServer 根（多图层自动展开） | PASS | 展开为 `Cases_country`(id=0) 与 `Cases`(id=1) 两个图层 |
| 从工作区添加 GeoJSON（`.dsh-geo-tool-add-workspace`） | PASS | `polys.geojson` 经宿主转换加载，`16 个要素` |
| 从工作区添加多图层 FileGDB 多选 2 子图层 | **FAIL（BUG-01）** | 勾选 2 个（索引 4、5），实际仅新增 1 个（`G228_1`） |
| URL 添加多页 FeatureServer（2900）+ 在线 GeoJSON | PASS | `地摊经济` 与 `在线区县GeoJSON` 均加载绘制 |
| URL 添加 ImageServer 栅格图层 | PASS | `高分卫星影像` 加载（地图 `imagery` 图层）；属性表按钮 `disabled` 且 `title="imageserver 暂不支持属性表"` |
| 上传本地 3500 要素 GeoJSON | PASS | `big.geojson` 正常加载，供属性表全量测试 |

### 4.2 图层卡片操作栏（最近改动重点回归，P2 12/12 全 PASS）

| 检查点 | 结果 | 实测证据 |
| --- | --- | --- |
| **按钮顺序** | PASS | `aria-label` 实测严格为 `["刷新图层","定位到图层","图层样式","属性表","移除图层","更多操作"]`，最后一个按钮文本为 `···`，带 `dsh-geo-more` 类；截图 `test/.qa-artifacts/003-p2-layer-actions-order.png` |
| 刷新图层 | PASS | 点击后图层不丢失不重复，`GeoJSONLayer` 实例重建（`uid` 从 `1a2a66d3e96-object-10` 变为 `1a2a66fbf81-object-42`，`mapLayerCount=16` 不变） |
| 定位到图层 | PASS | 从华东 zoom 11 定位回图层，`view.extent`（EPSG:3857）换算经纬度后与图层 `fullExtent` 相交且中心 `[116.55,39.97]` 与图层中心一致 |
| 图层样式开关与高亮 | PASS | `图层样式` 按钮控制面板显隐，`is-active` / `aria-pressed` 同步 |
| 属性表打开/切图层/关闭/不支持提示 | PASS | 按钮打开属性表（标题 `属性表 - points.csv`）、切图层更新、再点关闭；ImageServer 按钮 disabled 及原因提示在 P1 验证 |
| 移除图层同步 `view.map.layers` | PASS | 添加 `待移除临时图层QA` 后移除，列表与 `view.map.layers` 同步减少 1（16） |
| `···` 菜单只剩「弹窗配置」「导出」+ 弹窗配置保存 | PASS | `menuItems=["弹窗配置","导出"]`；修改弹窗标题 `自定义QA弹窗标题` 与字段别名 `QA别名_name` 保存后持久化 `popup.title` 且地图实时 `popupTemplate.title` 同步更新 |
| 导出 GeoJSON / Shapefile 真实下载 | PASS | 均走 `/dsh-geo/api/export` 并触发浏览器 download：`export-lines.geojson`（5609 字节）与 `export-lines.zip`（2127 字节） |
| 眼睛显隐 / 不透明度滑块 / 双击重命名 | PASS | 眼睛切换 `layer.visible` 同步；滑块设 0.4 地图 `opacity=0.4`；双击标题重命名持久化成功（测试后恢复原名） |
| 绘制顺序 / 数据源视图切换 | PASS | 切换正常，拖拽手柄 grip 存在（15 个），截图 `test/.qa-artifacts/004-p2-source-view.png` |

### 4.3 属性表全量加载与过滤（P3 4/4 全 PASS）

- **FeatureServer 2900 条全量多页拉取（>2000 单页上限）**：页脚 `2900 个要素`，无截断提示元素 `.dsh-geo-attr-trunc`，列头 12 个真实字段（`fid,pac,name,省代码,省,市代码,市,类型,ballowed,alloweds,SHAPE__Length,SHAPE__Area`），虚拟滚动仅渲染 21 行 DOM（性能好且总数不截断）。截图 `005-p3-attr-fs-2900.png`。
- **关键字服务端过滤**：输入 `东城区` 过滤后 `1 个要素`，与直接调宿主 `/api/attributes` 查询总数一致；清空后恢复 `2900 个要素`；无匹配提示正常。
- **本地 GeoJSON 3500 条全量 + 本地过滤**：`3500 个要素` 全量加载；关键字 `批量要素3499` 过滤后显示 `已显示 1 个`；列头 `name,idx,city` 正确。
- **本地/SHP 属性表**：`polys.geojson` `16 个要素`，`gansu.zip` `1 个要素`，均正常打开。
- 宿主分页机制（`src/host/convert/featureServer.ts:106` 起）：先取 `count`，按服务端 `maxRecordCount` 分页、`CONCURRENCY=4` 并发拉取剩余页，`maxRows = safeTotal`，无隐式 2000 截断。

### 4.4 智能制图（P4 10/10 全 PASS）

> 源码模板按所选字段类型动态生成（`MapPanel.tsx:3580-3586`、`4163-4170`）：数值字段出「位置、颜色、大小」（`location,color,size`），字符串字段出「位置、类型」（`location,unique`）；面任何字段均无大小模板。故测试对数值字段与分类字段分别选择验证，**4 种模板能力均验证覆盖**，且所有面板 `.ls-mode` 元素与「模式」下拉框计数均为 **0**。

| 几何 | 检查点 | 结果与实测值 |
| --- | --- | --- |
| 线（5/5） | 4 模板与无模式框 | 数值 `flow`：`['location','color','size']`；分类 `road`：`['location','unique']`；合计覆盖 4 模板，`ls-mode` = 0（截图 `006-p4-line-templates.png`） |
| | 「位置」线宽实时生效 | `SimpleRenderer`，`simple-line` `width` 设为 6 生效 |
| | 「计数和数量-颜色」 | `ClassBreaksRenderer`，默认分级区间 `[[15,71],[71,132],[132,188],[188,249],[249,322]]` 全部非零，分级数改 3 级后区间 `[[15,117.33],...,322]`，色带颜色互异 `[[240,253,244],[74,222,128],[20,83,45]]`（`007-p4-line-color.png`） |
| | 「计数和数量-大小」 | 线宽随分级严格递增 `widths=[1,5.5,10]`，区间 `[15,127],[127,227],[227,322]`（`008-p4-line-size.png`） |
| | 「类型」 | `UniqueValueRenderer`，`uniqueValueInfos` 取值 `["高速","国道","省道","县道"]` 共 4 类（`009-p4-line-unique.png`） |
| 点（3/3） | 4 模板与无模式框 | `pop`：`['location','color','size']`；`kind`：`['location','unique']`；`ls-mode` = 0 |
| | 「大小」`symbol.size` 递增 | sizes `[6,11.5,17,22.5,28]` 严格递增，区间 `[100,585]...[2428,3107]` 非零（`010-p4-point-size.png`） |
| | 「颜色」「类型」「位置」 | 颜色分级颜色互异、类型唯一值 4 类（分类渲染下符号位于 `uniqueValueInfos[i].symbol` / `classBreakInfos[i].symbol`），位置模板形状切 `triangle` 实时生效（`011-p4-point-unique-location.png`） |
| 面（2/2） | 3 模板且无大小 | 数值 `gdp`：`['location','color']`，分类 `cat`：`['location','unique']`，均无 `size` 卡片 |
| | 「颜色」分级与真实绘制 | `classBreakInfos` 区间 `1000–2700 ... 10350–13750` 正确，`simple-fill` 填充色互异（alpha 217）、轮廓 `[100,116,139,255]`，`layerView` 存在且未挂起；类型模板 4 类 `["耕地","建成区","林地","水域"]`（`012-p4-poly-color.png`、`013-p4-poly-unique.png`） |

### 4.5 符号库与符号样式（P5 4/4 全 PASS）

- **几何严格隔离**：线徽标 `线符号`，类别严格为 `line-basic`(基本线型 12)、`line-arrows`(Arrows 18)、`line-dashed`(Dashed line 19)、`line-transportation`(Transportation 22)，**合计 71**；各类别页脚 `N 个符号` 一致，所有缩略图 HTML 非空且非 `is-loading`（`016-p5-line-gallery.png`）。点符号全部 `point-*`（基本形状/动画/箭头/图钉/POI/POI 基础/形状/符号对）；面符号全部 `polygon-*`（图案填充/面填充/景观/手绘景观）。
- **点击生成 CIM 符号并关闭浮层**：分别选择 `末端箭头`（`cimId: la-end`）、`高速公路`（`lt-highway`）、`波浪线`（`ld-sinus`），每次均关闭浮层、descriptor 写入对应 `cimRef`（`cim/line/...json`），地图真实 `layer.renderer` 为 `simple` 且 `symbol.type === 'cim'`（`CIMSymbolReference`），3 次 id 各不相同。截图 `015-p5-symbol-applied-map.png`。
- **底部空间不足向上弹出 + 页脚 + `×`**：视口高度缩至 640px，按钮位于 `y=570.1`（底部空间 <280 且上方空间更大）时，浮层使用 `style.bottom = 73.89px`（`style.top` 为空），`galleryBottom=566.11` 位于按钮上方；页脚 `footerRect=[1250,530.1,1550,565.1]` 完整在视口内，`elementFromPoint` 命中浮层自身无遮挡；点击右上角 `×`（`.dsh-geo-sg-close`）成功关闭并 detach。截图 `016-p5-symbol-gallery-upward.png`（已人工目检确认向上弹出与页脚完整可见）。

### 4.6 其他工具条与面板（P6 5/5 全 PASS）

- **图层面板开关**：工具条 `.dsh-geo-tool-layers` 与面板右上角关闭按钮联动，`is-active` 同步。
- **底图切换**：菜单含 `天地图矢量/天地图影像/GeoScene缓存底图/底图配置…`；未配置 tk 时天地图两项 `disabled=true` 且 `title` 明确说明「【未配置 tk】插件不再内置默认天地图密钥…」；P0 已通过底图配置弹窗添加自定义缓存底图 `Hosted/tt5_WTL1/MapServer` 并切换（`data-basemap="custom:..."`），P6 再次切换生效。
- **标注要素**：展开标注分区、启用标注后自动生成标注类（`labelingClasses=['name']`），地图图层 `labelingInfo` 长度为 1、`labeling.enabled=true` 生效。
- **2D/3D 切换 `.dsh-geo-tool-viewmode`**：菜单 `['自动','2D','3D']` → 切 3D 成功创建 `SceneView`，按钮文案变为 `3D`，出现并可点击「重置方向（指北）」→ 切回 2D 成功，`MapView` 恢复且 16 个图层描述符全部保留。
- **页脚坐标与缩放**：地图 `goTo` 移动后页脚坐标由 `104.4708, 36.8827` 更新为 `105.5000, 35.2000`，缩放显示 `6.00`。

---

## 5. 确认的源码 Bug 清单（需工程师修复）

### BUG-01：从「工作区」添加多图层 FileGDB，多选子图层被去重吞掉（只添加第 1 个）

- **编号**：BUG-01
- **严重程度**：**P1**（多图层数据批量添加功能在该入口下静默丢失数据，用户无报错提示）
- **所属模块**：客户端图层面板 / 数据源指纹与图层去重（`src/client/panel/MapPanel.tsx`）
- **路由判定**：**源码Bug**
- **复现步骤**：
  1. 将多图层 FileGDB（如 gallery 下载的 `roadtrip.zip`，含 12 个子图层）放入会话工作区目录。
  2. 点击工具条「从工作区添加」（`.dsh-geo-tool-add-workspace`），点击列表中的 `roadtrip.zip`。
  3. 弹出图层选择框后，取消默认全选，仅勾选其中 **2 个**子图层（如第 5、第 6 项）。
  4. 点击「添加」，观察图层列表和持久化 descriptors 数量。
- **期望行为**：新增 2 个图层 descriptor，`filegdb.layerName` 分别为所选的两个子图层名称，`view.map.layers` 同步加载两层。
- **实际行为**：
  - 第 2 轮完整 E2E 实测：`checkedCount: 2`，`addedCount: 1`，`addedLayerNames: ["G228_1"]`，`sourceFingerprints: ["path:.../workspace/roadtrip.zip"]`（单一路径指纹）。
  - 独立最小复现脚本（勾选第 0、第 1 项 `G219_1`、`G219_2`）同样输出 `checkedCount: 2, addedCount: 1, addedTitles: ["G219_1"]`。
  - **对照证据**：通过「文件上传」入口上传同一 `roadtrip.zip` 勾选 2 层（`G219_1`、`G219_3`）**成功添加 2 层**；宿主 `/api/gdb-layers` 与 `/api/prepare` 接口均正常，排除宿主转换问题。
- **关键日志 / 截图路径**：
  - `test/.qa-artifacts/results.json` 中第 11 项 FAIL 记录：`勾选 2 个 FileGDB 子图层但仅添加 1 个: {"checkedCount":2,"addedCount":1,"addedTitles":["G228_1"],...}`
  - 失败截图：`test/.qa-artifacts/002-fail-011.png`
  - 独立复现日志：`test/.qa-artifacts/logs/verify-ws-gdb.log`（脚本 `logs/verify-ws-gdb.mjs`）
- **根因定位（精确到文件:行号）**：全部位于 `src/client/panel/MapPanel.tsx`，形成 5 环因果链：
  1. `pickWorkspaceEntry`（`:3320`）给工作区文件基础 descriptor 预写 `metadata.sourceFingerprint = path:${entry.absolutePath}`（不含子图层名），随后在 `:3327` `setLayerPick({ descriptor, kind: 'filegdb', ... })`。
  2. `confirmLayerPick`（`:2971`）在 `:2976` 用 `{ ...pick.descriptor, title: layerName }` 浅拷贝该 descriptor，`:2994` 仅设置 `descriptor.filegdb = { ..., layerName }`，**未删除或重算 `metadata.sourceFingerprint`**（对比 featureserver 分支 `:2990-2992` 也只删了 `arcgisLayers`）。
  3. `fingerprintOf`（`:493`）在 **`:494-495`** 优先执行 `const known = descriptor.metadata?.sourceFingerprint; if (typeof known === 'string' && known) return known`，导致代码**提前返回**外层路径指纹，根本走不到专门区分 FileGDB 子图层的 **`:498-500`**（`...|layer:${descriptor.filegdb.layerName}`）分支——该分支注释写着「必须区分，否则 appendDescriptors 去重会吞掉后续图层」，但 `known` 提前返回使其失效。
  4. `withSource`（`:646-653`）虽在 `:649` 调用了 `fingerprintOf(descriptor)` 重算，但 `:650` 紧跟 `...(descriptor.metadata ?? {})` 后展开，**旧的 `metadata.sourceFingerprint` 又覆盖了新计算的结果**。
  5. `appendDescriptors`（`:2585`）在 **`:2607-2608`** 执行 `const fingerprint = fingerprintOf(descriptor); if (seen.has(fingerprint)) continue`，所有子图层指纹均为 `path:.../roadtrip.zip`，第 2 个起被当作重复图层静默 `continue` 丢弃。
- **修复建议**：
  1. **`fingerprintOf` 顺序修正（核心）**：将 `:498-500` 的 FileGDB `layerName` 分支（以及其他带子图层标识的分支）移到 `:494` 的 `known` 提前返回**之前**（或对 `known` 也拼接 `|layer:${layerName}`）。
  2. **`confirmLayerPick` 清理陈旧指纹（`:2993-2995` filegdb 分支）**：设置 `descriptor.filegdb` 时删除 `metadata.sourceFingerprint`（或用 `delete metadata.sourceFingerprint`），让 `withSource` 基于新 `layerName` 重新计算；建议同步检查 featureserver 子图层分支（`:2984-2992`）在工作区路径预置 `sourceFingerprint` 时是否同样丢失 `arcgis.layerId` 维度。
  3. **`withSource` 合并顺序加固（`:647-651`）**：先展开 `...(descriptor.metadata ?? {})`，最后再写 `sourceFingerprint: fingerprintOf(descriptor)`，避免陈旧 metadata 覆盖重算值（若担心影响历史兼容，至少保证 FileGDB 场景不被旧值覆盖）。

---

### BUG-02：创建 `ClassBreaksRenderer` 时传入只读属性 `minValue`，每次分级渲染均报 ArcGIS Accessor 错误

- **编号**：BUG-02
- **严重程度**：**P2**（分级配色功能结果实测正确，但每次渲染向控制台输出 SDK 级错误，污染错误监控/CI console 断言并产生无效属性赋值开销）
- **所属模块**：客户端智能制图/样式渲染器构造（`src/client/map/renderers.ts`）
- **路由判定**：**源码Bug**
- **复现步骤**：
  1. 对任意线、点或面图层应用「计数和数量-颜色」（或任何 `type: 'class-breaks'` 的样式）模板并触发 `applyRenderer`。
  2. 监听浏览器 `console` `error` 事件。
- **期望行为**：控制台无 `Accessor` 只读属性赋值错误。
- **实际行为**：每次执行 class-breaks 渲染均输出 1 条 `console.error`：`[@arcgis/core/core/Accessor] cannot assign to read-only property 'minValue'`（来源 URL 为本地 `/dsh-geo/vendor/arcgis.js`）。第 2 轮全跑共捕获 **16 条非瓦片网络类 console error，100% 全部是该条错误**。
- **关键日志 / 证据**：
  - `test/.qa-artifacts/errors.json` → `consoleErrors` 中 16 条记录：
    `{"text":"[@arcgis/core/core/Accessor] cannot assign to read-only property 'minValue'","url":"http://127.0.0.1:64030/dsh-geo/vendor/arcgis.js?v=qa-fullstack","isTileNet":false}`
  - 同会话 `errors-main-run.json` 首轮也有同样 8 条（次数差异对应两轮触发 class-breaks 次数不同）。
- **根因定位（文件:行号）**：
  - `src/client/map/renderers.ts:264-276`（精确在 **`:268`**）：
    ```ts
    layer.renderer = new arcgis.ClassBreaksRenderer({
      field: spec.field,
      minValue: infos[0] ? infos[0].min : 0,   // <-- 第 268 行，多余且非法
      classBreakInfos: infos.map((info, index) => ({
        minValue: info.min,
        maxValue: info.max,
        ...
    ```
  - `minValue` 是 ArcGIS `ClassBreaksRenderer` 根据 `classBreakInfos` **派生的只读 getter 属性**，不在构造参数类型中：`node_modules/@arcgis/core/renderers/ClassBreaksRenderer.d.ts:26` 的 `ClassBreaksRendererProperties` 仅从 `ClassBreaksRenderer` Pick 了 `"defaultLabel" | "field" | "normalizationField" | "normalizationTotal" | "normalizationType" | "valueExpression" | "valueExpressionTitle"`，并不含 `minValue`。Accessor 构造初始化逐键赋值时遇到只读属性即打印上述错误（对象字面量多传属性绕过了 TS 静态报错）。
- **修复建议**：直接删除 `src/client/map/renderers.ts:268` 的 `minValue: infos[0] ? infos[0].min : 0,` 一行（连同上方 `:266-267` 关于 `minValue` 的注释更新为说明 `classBreakInfos` 字段名即可）。`classBreakInfos` 内各元素的 `minValue`/`maxValue`（`:270-271`）才是真正需要传入的值，实测删除根级 `minValue` 不影响分级范围与着色。

---

## 6. 非源码问题、外部环境限制与测试脚本问题说明

### 6.1 外部环境或网络限制（非源码 Bug，未导致测试项失败）

1. **自定义缓存底图瓦片大量 404（外部瓦片服务限制）**：
   - 自定义底图 `Hosted/tt5_WTL1/MapServer` 的 REST 元数据可正常读取（故底图添加、切换测试 PASS），但其 `/tile/{level}/{row}/{col}` 大量返回 HTTP 404：第 2 轮 `failedRequests` 共 236 条，其中 **209 条为 `/tile/` 瓦片请求**，对应约 **4656 条**浏览器 `console` 网络错误（脚本中标记 `isTileNet=true` 单独归类）。
   - 判定：`外部环境或网络限制`。建议后续演示底图换用瓦片完整的缓存服务（如 population 缓存切片），或在非 404 底图上复核视觉效果。
2. **外部服务请求 `net::ERR_ABORTED`（27 条）**：
   - 全部来自 `www.geosceneonline.cn`（FeatureServer `query` 分页请求等）。多发生在图层样式重建、移除图层或快速连续触发属性查询时旧请求被取消（abort），也可能叠加外部公网波动。
   - 相关 FeatureServer 图层加载、2900 条全量属性拉取与过滤断言均 PASS；本地 `127.0.0.1` 失败请求为 **0**。判定：`外部环境或网络限制`（含正常请求取消语义）。
3. **未配置天地图 tk 的默认行为（源码设计，非 Bug）**：
   - 初次启动未配 tk 时弹出「底图配置」弹窗、天地图底图菜单项 disabled 并提示原因，均为源码明确实现。测试中关闭初始弹窗后其余功能均不受影响，并作为正向断言通过。
4. **符号浮层「外部滚动/窗口 resize 自动关闭」（源码设计，非 Bug）**：
   - `MapPanel.tsx:1478-1499` 监听 document `scroll`（捕获阶段）与 window `resize`，非画廊内部滚动即 `setSymbolMenu(null)`。用户滚轮滚动页面时浮层关闭是设计行为。
5. **`verify:offline` 的 WARN**：`dist/arcgis.js` 中打包进 ArcGIS SDK 默认 portal 字符串 `https://www.arcgis.com`，非 `js.arcgis.com` / `static.arcgis.com` 脚本样式硬引用；E2E 中所有 `/dsh-geo/vendor` 与本地请求全部成功（本地 failedRequests = 0）。如需严格断网认证，建议后续在断网环境按脚本提示用 Network 面板复核 `*.arcgis.com` 是否有门户元数据请求。

### 6.2 测试脚本问题（QA 已自行修正并在第 2 轮全部复测 PASS，未误报为源码 Bug）

首轮完整跑批（48 项，41 PASS / 7 FAIL，原始结果已备份至 `test/.qa-artifacts/results-main-run.json` 与 `errors-main-run.json`）中的 7 个 FAIL 经逐条核查，**6 个属于测试脚本断言/操作问题**（另 1 个为 `BUG-01` 确认在后续单独最小复现中锁定），修正后全部在第 2 轮 PASS：

| 首轮失败项 | 脚本根因（`测试脚本问题`） | 修正方式 | 第 2 轮结果 |
| --- | --- | --- | --- |
| 定位到图层范围不相交 | `view.extent` 为 EPSG:3857 米坐标，直接与 WGS84 经纬度 `fullExtent` 比较 | 脚本将 `view.extent` 从 EPSG:3857 换算为经纬度再比较 | PASS（中心 `[116.55, 39.97]`） |
| 刷新图层 `prepareCalls=0` | 断言假设刷新必走 `/api/prepare`；而 `buildLayer.ts:539-561` 对 WGS84 URL GeoJSON 直接前端建层，刷新通过 `reloadTokens`（`MapPanel.tsx:2028`）销毁重建实例 | 改为断言地图图层 `uid` 变化且 `loaded=true`、数量不变（`reloadLayer` 在 `MapPanel.tsx:2740` 递增 token） | PASS（uid 已变化） |
| 线「位置」线宽 fill 超时 | `input[title="线条宽度（像素）"]` 同时匹配 `type=range` 和 `type=number` 两个 input，Playwright strict mode 报错 | 选择器限定为 `input[type="number"][title="线条宽度（像素）"]` | PASS（width=6） |
| 线颜色/大小「模板卡片不存在」 | 上一步测试把字段选择留在了字符串字段 `road`（该字段下源码只出位置/类型模板），未先切回数值字段 `flow` | 测试前显式调用 `smartFieldSelect(lineTitle, 'flow')` | PASS |
| 点击符号后 `symbol` 非 CIM | 线图层当时处于 P4 留下的 `unique-value` renderer，分类/分级渲染的符号存放在 `uniqueValueInfos[i].symbol`（由 `renderers.ts` 的 `classSymbolFor` 应用 CIM），根级 `r.symbol` 为空；脚本却直接断言根 `r.symbol` | 测试开头切回「位置」（simple）模板，并断言每次点击后 `r.symbol.type === 'cim'` | PASS（`la-end`/`lt-highway`/`ld-sinus` 均为 `cim`） |
| 符号库向上弹出未打开 | ① `MapPanel.tsx:1487-1495` 外部 scroll 会关闭刚打开的浮层，Playwright `btn.click()` 的自动滚动触发 trailing scroll 立即关掉浮层；② 脚本在点 `×` 前先 `setViewportSize` 恢复窗口大小，`resize` 事件同样把浮层关掉了 | 先滚动到位并静置 1200ms，再用 `el.click()` DOM 点击避免自动滚动；在 640px 视口内先完成页脚断言和点 `×` 关闭，再在 `finally` 恢复视口 | PASS（`bottom=73.89px`，页脚无遮挡，`closedByX=true`） |

此外，首轮中途一次调试跑批（已手动停止，未计入成绩）中 FileGDB 上传未打开文件弹窗直接 `setInputFiles` 隐藏 input，导致 `renderDialog` 因 `dialog === 'none'` 提前 `return null` 而不渲染子图层选择弹窗，以及重命名输入框替换了 `.dsh-geo-layer-title` 导致 `rowByTitle` 找不到行——均属于脚本操作顺序/选择器问题，已在正式两轮前修正。

---

## 7. 产物索引与清理确认

### 7.1 主要产物路径（均在 `D:/codes/ai/dsh/dsh-geo-map/test/` 下）

- 本报告：`test/full-test-report.md`
- 自动化脚本：`test/qa-fullstack-server.mjs`（真实宿主服务与 fixtures）、`test/qa-e2e-entry.tsx`（生产桥浏览器入口）、`test/full-e2e.mjs`（49 项全栈 E2E，可重复运行：`node test/full-e2e.mjs`）
- 第 1 轮 QA 自修正后结果备份：`test/.qa-artifacts/results-r1-48of49.json`（48 PASS / 1 FAIL）；**最新一轮（第 2 轮 BUG 修复回归）结果**：`test/.qa-artifacts/results.json`（**53 PASS / 0 FAIL**）与 `errors.json`
- 首轮原始备份：`test/.qa-artifacts/results-main-run.json`、`test/.qa-artifacts/errors-main-run.json`
- 日志归档：`test/.qa-artifacts/logs/`（typecheck / npmtest / offline / online / build / verify-ws-gdb 日志与脚本）
- 关键截图（Round 2）与导出文件（`test/.qa-artifacts/` 下）：
  - `001-p0-custom-basemap.png`、`003-p2-layer-actions-order.png`、`004-p2-source-view.png`
  - `005-p3-attr-fs-2900.png`、`006-p4-line-templates.png`、`007-p4-line-color.png`、`008-p4-line-size.png`、`009-p4-line-unique.png`、`010-p4-point-size.png`、`011-p4-point-unique-location.png`、`012-p4-poly-color.png`、`013-p4-poly-unique.png`
  - `015-p5-symbol-applied-map.png`、`016-p5-line-gallery.png`、`016-p5-symbol-gallery-upward.png`
  - BUG-01 失败截图：`002-fail-011.png`
  - 导出实测文件：`export-lines.geojson`（5609 B）、`export-lines.zip`（2127 B）

### 7.2 进程与仓库清理确认

- **后台服务与浏览器**：`test/full-e2e.mjs` 在单进程内以随机端口（第 2 轮 `64030`）启动服务并在 `finally` 中关闭 `browser` 与 `server`。跑批结束后已用 PowerShell `Get-CimInstance` 检查：系统中 **0 个 Playwright/headless Chromium 残留进程**（当前存在的 `chrome.exe` 均为用户桌面常规浏览器，未触碰），**0 个 `full-e2e` / `qa-fullstack` 相关 Node 进程**；`netstat` 检查 `64030`、`59405`、`5195` 均无残留监听。
- **临时目录**：`tmp/` 下临时探测脚本与日志已归档至 `test/.qa-artifacts/logs/` 后删除整个 `tmp/`。
- **业务源码未改动**：未对 `src/`、`scripts/`、`package.json` 执行任何写入（`git status` 中显示的上述文件 modified 状态为本次 QA 开始前工程已有未提交改动）。

---

## 8. 第 2 轮回归验证（BUG-01 / BUG-02 关闭验证 + 对抗性去重边界 + 全量回归）

> 本节对应团队 Task #3「QA 第 2 轮回归验证」。验证对象为工程师寇豆码提交 BUG-01（新增 `src/client/panel/layerFingerprint.ts` 并接入 `MapPanel.tsx`，补充 `test/layer-fingerprint.mjs`）与 BUG-02（`src/client/map/renderers.ts` 移除顶层 `minValue` 构造参数）修复后的代码，工程师已重新构建正式产物（`lib/host`、`dist/arcgis.js`、`dist/client.js`）。
> **独立验证方式**：QA 重新执行 `npm run build` 并重新运行 `npm test`（其中 `npm run build:host` 再编译一次宿主）；全栈 E2E 服务从本次全新临时目录（`dsh-geo-qa-fullstack-738Vde`）通过一次性 esbuild（无增量缓存）重新打包当前磁盘 `src/client` 源码，`qa-e2e-entry.tsx` 使用生产 `createHostBridge()`，宿主 API 来自最新 `lib/host/index.js`。未只信开发自测。

### 8.1 命令回归结果（全部 PASS）

| 命令 | 退出码 | 结果 | 关键输出 |
| --- | ---: | --- | --- |
| `npm run typecheck` | 0 | PASS | 无类型错误（`logs/r2-typecheck.log`） |
| `npm test` | 0 | PASS | `HOST SMOKE TEST PASSED` + `LINE SMART STYLE UNIT TEST PASSED` + `FEATURE SMART STYLE UNIT TEST PASSED` + **`LAYER FINGERPRINT UNIT TEST PASSED`**（确认已包含 `layer-fingerprint` 单测；`logs/r2-npmtest.log`） |
| `npm run build` | 0 | PASS | host / arcgis / client 全部重新构建成功（`logs/r2-build.log`） |
| `npm run verify:offline` | 0 | PASS | 离线静态校验通过，WARN 同第 1 轮（`logs/r2-offline.log`） |

### 8.2 BUG-01 关闭验证与对抗性去重边界用例（全部 PASS）

原失败用例「从工作区添加多图层 FileGDB（`roadtrip.zip`）勾选 2 个子图层」现已 **PASS**，并额外补充 3 个独立对抗性边界用例防止「修过头」（去重失效或误去重），全部通过：

| 用例 | 结果 | 实测证据（取自 `results.json`） |
| --- | --- | --- |
| 原 BUG-01 用例：工作区 `roadtrip.zip` 勾选 2 个子图层 | **PASS** | `checkedCount: 2, addedCount: 2`，新增 `G228_1`、`G228_2` 两个不同 `filegdb.layerName`；重算 `sourceFingerprint` 分别为 `path:.../roadtrip.zip|layer:G228_1` 与 `...|layer:G228_2`（带各自 `layerName` 后缀且互不相同） |
| 边界 a：同一普通 GeoJSON URL 重复添加两次 | **PASS** | 第一次新增并加载成功；第二次通过 URL 对话框再次添加同一 URL，descriptor 总数 `11 -> 11`（0 新增），`view.map.layers` 图层数 `12 -> 12`（不重复）。说明普通单源去重未被破坏 |
| 边界 b：FileGDB 分批跨会话先加 A、再加 B、第三次混选 A+B | **PASS** | 第 1 次只勾 A（索引 6）新增 1 个 `G228_3`；关闭选择框重新打开第 2 次只勾 B（索引 7）新增 1 个 `G228_4`（未被去重吞掉，A 仍在）；第 3 次同时勾选 A、B 添加，`thirdDuplicateAdded: 0`（全部去重），A 与 B 都保留且指纹不同 |
| 边界 c：多图层 FeatureServer 子图层互不吞掉且可去重 | **PASS** | ① URL 方式添加多图层根服务 `地图要素查看视图/FeatureServer`（3 子图层）：源码设计为根 URL 自动全部展开（`MapPanel.tsx:3112-3122` 不弹手选框，故手选 2 子层分支另在 ② 以相同指纹入口覆盖），实测一次生成 3 个不同 `arcgis.layerId` `[0,1,2]` 图层，指纹分别为 `...FeatureServer|arcgis:0:`、`|arcgis:1:`、`|arcgis:2:`；再次 URL 添加同一根地址新增为 **0**（全部去重）。② 对抗测试：故意给同根 URL、`layerId` 分别为 `0` 与 `2` 的两个 descriptor 预写**完全相同**的脏 `metadata.sourceFingerprint`，经 `添加 JSON`（同走 `withSource` + `appendDescriptors`）依次添加 → 2 个全部保留且指纹被重算区分；再次提交 `layerId=0` → 0 新增（同根 `ref.url` 图层数保持 2） |

> 关于 (c) 的 UI 路径说明：源码明确设计「FeatureServer 根地址含多个子图层时自动全部加载，不弹出多余的图层选择」（`MapPanel.tsx:3112-3122`），且 `geoProbe.ts:538-540` 仅在 `arcgis.layerId === undefined` 时产生 `featureserver` 多选 options（随后被自动展开分支截获）。因此 URL 对话框下不会出现 FeatureServer 手选弹窗，子图层防吞能力体现在「展开后的 N 个同根不同 `layerId` 描述符全部入列」及「`appendDescriptors` 对不同 `layerId` 去重指纹区分」上，两者均已实测通过。

### 8.3 BUG-02 关闭验证（PASS）

- 源码确认：`src/client/map/renderers.ts:264-277` `new arcgis.ClassBreaksRenderer` 构造参数已删除顶层 `minValue`，仅传 `field` 与 `classBreakInfos`（各项含 `minValue/maxValue`）等合法参数。
- 独立浏览器实测：专门新增 `BUG-02 回归` 用例，在 P4 已多次触发线颜色/大小、点颜色/大小、面颜色分级后，再次显式触发：
  - **线**（`flow` 颜色模板）：3 级区间 `[[15,127],[127,227],[227,322]]`，分级颜色互异；
  - **点**（`pop` 大小模板）：5 级区间 `[[100,585],[585,1167],[1167,1749],[1749,2428],[2428,3107]]`，各级 `size` 互异非零；
  - **面**（`gdp` 颜色模板）：5 级区间 `[[1000,2700],[2700,5250],[5250,7800],[7800,10350],[10350,13750]]`，分级填充色互异且 alpha>0。
- **console 指标**：**整个全量 E2E 运行中非瓦片网络类 console error 总数为 `0`**；包含 `minValue` / `Accessor` / `read-only property` 的错误数为 **`0`**（第 1 轮为 16 条，现已完全归零）。分级上下限均由 `classBreakInfos` 各项 `minValue/maxValue` 正确决定（ArcGIS 5.x `ClassBreaksRenderer` 顶层提供 `minValue`，无 `maxValue` 顶层属性，`rootMax=null` 属 SDK 正常结构，非缺陷）。
- 截图：`test/.qa-artifacts/013-p4-bug02-class-breaks-regression.png`。

### 8.4 全量回归最终统计（无任何新增回归）

最终干净全跑（耗时 11m22s，服务地址 `http://127.0.0.1:58014`）：**total = 53，PASS = 53，FAIL = 0，通过率 100%**。相比第 1 轮的 48/49，原失败项关闭，新增 4 个专项用例全部通过；原有 P0/P2/P3/P4/P5/P6 所有检查项无新增回归。

| 阶段 | PASS | FAIL | 说明 |
| --- | ---: | ---: | --- |
| P0 启动与底图 | 2 | 0 | 含初始弹窗与自定义缓存底图添加切换 |
| P1 数据添加（含 4 个 BUG-01 相关用例） | 15 | 0 | 原 11 + 原工作区 GDB 修复验证 1 + 新增对抗边界 a/b/c 3 |
| P2 图层卡片 | 12 | 0 | 6 按钮顺序与 `···` 末位、弹窗配置、导出、刷新、定位等全过 |
| P3 属性表 | 4 | 0 | 2900 FS 全量与服务端过滤、3500 本地全量与过滤全过 |
| P4 智能制图（线 5、点 3、面 3） | 11 | 0 | 原 10 项 + BUG-02 专项 1 项全过，无 `.ls-mode` |
| P5 符号库 | 4 | 0 | 71 缩略图非空、3 个 CIM 符号真实生效、向上弹出防遮挡与 `×` 关闭全过 |
| P6 其他功能 | 5 | 0 | 2D↔3D（保留 15 个图层）、标注、底图、页脚坐标缩放全过 |
| **合计** | **53** | **0** | **通过率 100%** |

### 8.5 非源码噪音与进程清理

- `pageErrors = 0`、`hostErrors = 0`、`phaseErrors = 0`、`fatal = null`。
- `consoleErrors` 总数 5463 条，**非瓦片网络类为 0 条**（即全部是外部底图瓦片 404 网络错误，标记 `isTileNet=true`）；`failedRequests` 共 230 条 = 220 条外部缓存底图瓦片（`/tile/`）+ 10 条外部 `geosceneonline.cn` 请求，本地 `127.0.0.1` 失败请求为 **0**。
- **进程与端口清理**：测试服务（`58014`）与浏览器在 `finally` 正常关闭；跑批后 PowerShell `Get-CimInstance` 核查 **0 个 Playwright/headless Chrome 残留进程**、**0 个 QA `full-e2e`/`qa-fullstack` Node 进程**；`netstat` 中 `58014` 仅剩 `TIME_WAIT` 连接、无任何 `LISTENING`。本轮未改动任何 `src/`、`scripts/`、`package.json`（仅修改 QA 自身的 `test/full-e2e.mjs` 增加回归用例并追加本报告）。
- **最终智能路由判定**：**Send To: NoOne**（BUG-01、BUG-02 均已修复验证关闭，全量回归 53/53 通过，无遗留确认源码问题）。
