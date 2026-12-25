/**
 * P2-1 / P2-3 / P2-6 纯函数与真实 SDK 渲染器验收测试：
 *  - colorConvert #rgb/#rrggbb 解析、RGB↔HSV 往返、已保存色 localStorage 与异常降级；
 *  - 智能制图面板新契约（标题图标浮动介绍、字段纯下拉无弹窗/无表达式、选字段后才显示样式）；
 *  - symbols 搜索忽略分组、全部类别、自定义符号持久化/配额失败与选回内置/CIM 清 url；
 *  - 真实 ArcGIS SDK：UV/CB valueExpression、DotDensityRenderer、PictureMarkerSymbol(url)、angle、outlineStyle、
 *    visualVariables（SizeVariable 合并与历史 rotation/opacity 忽略）；
 *  - legendModel dot-density「每个点代表 X」；新 UI 组件源码关键约束静态核对。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-p2-ui-'))
const entryFile = path.join(tmpDir, 'entry.ts')
const outFile = path.join(tmpDir, 'mod.mjs')

fs.writeFileSync(entryFile, [
  `export * as cc from '${posix(path.join(root, 'src/client/map/colorConvert.ts'))}'`,
  `export * as sy from '${posix(path.join(root, 'src/client/map/symbols.ts'))}'`,
  `export * as tc from '${posix(path.join(root, 'src/client/map/templateCatalog.ts'))}'`,
  `export * as lm from '${posix(path.join(root, 'src/client/map/legendModel.ts'))}'`,
  `export { applyRenderer, applyVisualVariables } from '${posix(path.join(root, 'src/client/map/renderers.ts'))}'`,
  `export { buildRendererWithCimSelection } from '${posix(path.join(root, 'src/client/map/cimSymbolSelection.ts'))}'`,
].join('\n') + '\n')

await build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS: ${name}`)
  } catch (err) {
    results.push({ name, ok: false, error: err })
    console.error(`FAIL: ${name}\n  ${err?.stack ?? err}`)
  }
}

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function mockStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: k => { map.delete(k) },
  }
}

try {
  const mod = await import(pathToFileURL(outFile).href)
  const { cc, sy, tc, lm, applyRenderer, applyVisualVariables, buildRendererWithCimSelection } = mod

  const [
    { default: SimpleRenderer },
    { default: UniqueValueRenderer },
    { default: ClassBreaksRenderer },
    { default: DotDensityRenderer },
    { default: HeatmapRenderer },
    { default: SimpleMarkerSymbol },
    { default: SimpleLineSymbol },
    { default: SimpleFillSymbol },
    { default: PictureMarkerSymbol },
  ] = await Promise.all([
    import('@arcgis/core/renderers/SimpleRenderer.js'),
    import('@arcgis/core/renderers/UniqueValueRenderer.js'),
    import('@arcgis/core/renderers/ClassBreaksRenderer.js'),
    import('@arcgis/core/renderers/DotDensityRenderer.js'),
    import('@arcgis/core/renderers/HeatmapRenderer.js'),
    import('@arcgis/core/symbols/SimpleMarkerSymbol.js'),
    import('@arcgis/core/symbols/SimpleLineSymbol.js'),
    import('@arcgis/core/symbols/SimpleFillSymbol.js'),
    import('@arcgis/core/symbols/PictureMarkerSymbol.js'),
  ])
  const arcgis = {
    SimpleRenderer, UniqueValueRenderer, ClassBreaksRenderer, DotDensityRenderer, HeatmapRenderer,
    SimpleMarkerSymbol, SimpleLineSymbol, SimpleFillSymbol, PictureMarkerSymbol,
  }

  await check('colorConvert：3/6 位 hex 解析、RGB↔HSV 往返精度、非法输入回退与绝不产生 8 位 hex', () => {
    assert.deepEqual(cc.parseHex('#abc'), { r: 170, g: 187, b: 204 })
    assert.deepEqual(cc.parseHex('0f766E'), { r: 15, g: 118, b: 110 })
    assert.equal(cc.parseHex('#1234'), null, '4 位带 alpha hex 不接受')
    assert.equal(cc.parseHex('#ff000080'), null, '8 位 hex 不作为颜色值解析')
    assert.equal(cc.parseHex('xyz'), null)
    assert.equal(cc.toHex6('zzzz', '#ABCDEF'), '#abcdef')
    assert.equal(cc.toHex6('bad', '#ABCDEF'), '#bbaadd', '不带 # 的 3 位合法 hex 字符按 #rrggbb 展开')
    assert.equal(cc.rgbToHex(15, 118, 110), '#0f766e')

    const palette = ['#ff0000', '#00ff00', '#0000ff', '#0f766e', '#ffffff', '#000000', '#2dd4bf', '#123456', '#abc123']
    for (const hex of palette) {
      const hsv = cc.hexToHsv(hex)
      const back = cc.hsvToHex(hsv)
      assert.match(back, /^#[0-9a-f]{6}$/)
      const a = cc.parseHex(hex), b = cc.parseHex(back)
      assert.ok(Math.abs(a.r - b.r) <= 2 && Math.abs(a.g - b.g) <= 2 && Math.abs(a.b - b.b) <= 2, `${hex} → ${back} 往返色差 ≤2`)
    }
    assert.deepEqual(cc.rgbToHsv(255, 0, 0), { h: 0, s: 100, v: 100 })
  })

  await check('colorConvert：已保存色增删去重与 localStorage 读写异常安全降级', () => {
    let list = cc.addSavedColor([], '#ABC')
    assert.deepEqual(list, ['#aabbcc'])
    list = cc.addSavedColor(list, '#aabbcc')
    assert.equal(list.length, 1, '重复色不重复添加')
    list = cc.addSavedColor(list, '#112233')
    assert.deepEqual(list, ['#112233', '#aabbcc'], '最新色排最前')
    list = cc.removeSavedColor(list, '#ABC')
    assert.deepEqual(list, ['#112233'])
    for (let i = 0; i < 40; i++) list = cc.addSavedColor(list, cc.rgbToHex(i * 3, i, 255 - i))
    assert.equal(list.length, cc.MAX_SAVED_COLORS, '已保存色数量有上限保护')

    const store = mockStorage()
    assert.equal(cc.persistSavedColors(['#123456', '#abc'], store), true)
    assert.deepEqual(cc.loadSavedColors(store), ['#123456', '#aabbcc'])
    const brokenRead = { getItem: () => { throw new Error('denied') } }
    const brokenWrite = { setItem: () => { throw new Error('quota') } }
    assert.deepEqual(cc.loadSavedColors(brokenRead), [])
    assert.equal(cc.persistSavedColors(['#123456'], brokenWrite), false)
    const badJson = mockStorage({ [cc.SAVED_COLORS_KEY]: '{bad json' })
    assert.deepEqual(cc.loadSavedColors(badJson), [])
    assert.equal(cc.SAVED_COLORS_KEY, 'dsh-geo-map:saved-colors')
  })

  await check('智能制图面板新契约：标题图标浮动介绍、字段纯下拉（无字段弹窗/芯片/表达式）、选字段后才显示样式', () => {
    const mpSrc = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const cssSrc = fs.readFileSync(path.join(root, 'src/client/panel/styles.ts'), 'utf8')
    assert.ok(!mpSrc.includes('FieldPickerDialog') && !mpSrc.includes('ExpressionEditor'), 'MapPanel 不再挂载字段弹窗或表达式编辑器')
    assert.ok(!mpSrc.includes('fieldPickerTarget') && !mpSrc.includes('expressionTarget') && !mpSrc.includes('renderAttributeChipsControls'), '无字段弹窗/表达式状态与属性芯片控件')
    assert.ok(!mpSrc.includes('fieldPickerModel') && !mpSrc.includes("'+ 字段'") && !mpSrc.includes("'+ 表达式'"), '无弹窗按钮与字段弹窗模型引用')
    assert.ok(!mpSrc.includes('__expression__'), '字段下拉无 __expression__ 选项')
    assert.ok(mpSrc.includes('dsh-geo-ls-info-tip') && mpSrc.includes('dsh-geo-ls-info-bubble') && mpSrc.includes("role: 'tooltip'"), '标题旁含说明图标与 tooltip 气泡')
    assert.ok(cssSrc.includes('.dsh-geo-ls-info-bubble{display:none;') && cssSrc.includes('.dsh-geo-ls-info-tip:hover .dsh-geo-ls-info-bubble'), '浮动气泡默认隐藏且悬停显示')
    assert.ok(mpSrc.includes('选择要映射的字段以获取更多') && mpSrc.includes('不选字段时使用单一符号'), '中文介绍文案移入浮动气泡')
    assert.equal((mpSrc.match(/createElement\('p', \{ className: 'dsh-geo-ls-hint' \}, '选择要映射的字段/g) || []).length, 0, '步骤 1 下方不再内联显示介绍段落')
    assert.equal((mpSrc.match(/'aria-label': '选择智能制图字段'/g) || []).length, 2, '线/点面各有 1 个字段下拉框')
    assert.ok(!mpSrc.includes('不映射字段（位置 / 单一符号）'), '字段下拉不再提供「不映射字段」首项文案')
    assert.equal((mpSrc.match(/hidden: true, disabled: true }, '请选择字段'/g) || []).length, 2, '空值仅占位隐藏且不可在下拉列表显示')
    assert.equal(mpSrc.split('· ${f.type ||').length - 1, 2, '下拉项后缀展示字段真实 type 而非数值/分类')
    assert.equal((mpSrc.match(/fieldSelected \? createElement\(/g) || []).length, 4, '线与点面「选取样式」「样式选项」均由 fieldSelected 门控')
    assert.ok(!fs.existsSync(path.join(root, 'src/client/panel/FieldPickerDialog.tsx')), '字段弹窗组件文件已删除')
    assert.ok(!fs.existsSync(path.join(root, 'src/client/panel/ExpressionEditor.tsx')), '表达式编辑器组件文件已删除')
  })

  await check('symbols 搜索忽略分组按几何匹配 title/id、全部类别、自定义符号持久化与选回内置清 url', () => {
    const manifest = {
      geometry: ['point'],
      symbols: [
        { id: 'p-circle', title: '圆点 Circle', group: 'basic', family: '经典符号', geometry: 'point', src: 'a/p.json' },
        { id: 'p-arrow', title: '箭头 Arrow', group: 'arrow', family: '经典符号', geometry: 'point', src: 'a/arrow.json' },
        { id: 'l-solid', title: '实线 SolidLine', group: 'basic', family: '经典符号', geometry: 'line', src: 'l/s.json' },
      ],
      groups: [
        { id: 'basic', title: '基础', geometry: 'point', family: '经典符号' },
        { id: 'arrow', title: '箭头组', geometry: 'point', family: '经典符号' },
      ],
    }
    assert.equal(sy.filterSymbolsForGallery(manifest, 'point', sy.ALL_SYMBOLS_GROUP_ID).length, 2)
    assert.equal(sy.filterSymbolsForGallery(manifest, 'point', 'basic').length, 1)
    const searched = sy.filterSymbolsForGallery(manifest, 'point', 'basic', 'ARROW')
    assert.deepEqual(searched.map(e => e.id), ['p-arrow'], '搜索忽略当前 activeGroup=basic 命中 arrow 分组符号')
    assert.deepEqual(sy.filterSymbolsForGallery(manifest, 'point', 'basic', 'solid'), [], '搜索线符号不跨几何污染点库')
    assert.equal(sy.filterSymbolsForGallery(manifest, 'point', 'basic', 'circle')[0].id, 'p-circle', '按 id 或 title 匹配')

    const rec = { id: 'c1', title: '我的图标', url: PNG_DATA_URL, geometry: 'point', createdAt: 1 }
    const store = mockStorage()
    assert.equal(sy.saveCustomSymbols([rec], store), true)
    assert.equal(store.getItem(sy.CUSTOM_SYMBOLS_KEY) !== null, true)
    assert.deepEqual(sy.loadCustomSymbols(store), [rec])
    assert.equal(sy.CUSTOM_SYMBOLS_KEY, 'dsh-geo-map:custom-symbols')
    const quotaStore = { setItem: () => { throw new Error('QuotaExceededError') } }
    assert.equal(sy.saveCustomSymbols([rec], quotaStore), false, '配额超限返回 false 由 UI 提示而不崩溃')
    assert.deepEqual(sy.loadCustomSymbols({ getItem: () => 'not-json' }), [])
    assert.deepEqual(sy.normalizeCustomSymbols([{ id: 'x', url: 'javascript:alert(1)' }]), [], '非法 url 协议被过滤')

    const prevSimple = { type: 'simple', symbol: { url: PNG_DATA_URL, size: 30, cimColors: undefined } }
    const afterCim = buildRendererWithCimSelection({ id: 'p1', src: 'a/p1.json', title: 'P1', geometry: 'point', fillColor: '#ff0000' }, prevSimple, 'point')
    assert.equal(afterCim.symbol.cimRef.id, 'p1')
    assert.ok(!('url' in afterCim.symbol), '选回内置 CIM 符号清除 url')

    const prevUv = { type: 'unique-value', field: 'k', values: [{ value: 'a', color: '#111111' }], symbol: { url: PNG_DATA_URL, marker: 'circle' } }
    const afterUv = buildRendererWithCimSelection({ id: 'p2', src: 'a/p2.json', title: 'P2', geometry: 'point' }, prevUv, 'point')
    assert.ok(!('url' in afterUv.symbol), '分类渲染器选 CIM 也清除 url 并保留 values')
  })

  await check('真实 SDK applyRenderer：PictureMarkerSymbol(url)、angle、outlineStyle 与内置符号互不污染', async () => {
    const pt = { geometryType: 'point', load: async () => {} }
    await applyRenderer(arcgis, pt, { type: 'simple', color: '#123456', symbol: { url: PNG_DATA_URL, size: 30 } })
    assert.ok(pt.renderer instanceof SimpleRenderer)
    assert.ok(pt.renderer.symbol instanceof PictureMarkerSymbol)
    assert.equal(pt.renderer.symbol.type, 'picture-marker')
    assert.equal(pt.renderer.symbol.width, 30)
    assert.equal(pt.renderer.symbol.height, 30)
    assert.equal(pt.renderer.symbol.url, PNG_DATA_URL)

    await applyRenderer(arcgis, pt, { type: 'simple', color: '#ff0000', symbol: { marker: 'triangle', size: 14, angle: 45, outlineStyle: 'dash' } })
    assert.ok(pt.renderer.symbol instanceof SimpleMarkerSymbol)
    assert.equal(pt.renderer.symbol.angle, 45)
    assert.equal(pt.renderer.symbol.outline.style, 'dash')

    const poly = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, poly, { type: 'simple', color: '#00ff00', symbol: { outlineStyle: 'dot' } })
    assert.ok(poly.renderer.symbol instanceof SimpleFillSymbol)
    assert.equal(poly.renderer.symbol.outline.style, 'dot')

    const line = { geometryType: 'polyline', load: async () => {} }
    await applyRenderer(arcgis, line, { type: 'simple', symbol: { outlineStyle: 'long-dash' } })
    assert.ok(line.renderer.symbol instanceof SimpleLineSymbol)
    assert.equal(line.renderer.symbol.style, 'long-dash')
  })

  await check('真实 SDK applyRenderer：UV/CB valueExpression 构造、normalizationField 互斥与 visualVariables 合并', async () => {
    const pt = { geometryType: 'point', load: async () => {} }
    const expr = '$feature.A / $feature.B'
    await applyRenderer(arcgis, pt, {
      type: 'unique-value',
      valueExpression: expr,
      field: undefined,
      values: [{ value: '1', color: '#ff0000' }, { value: '2', color: '#00ff00' }],
      symbol: { marker: 'circle', size: 10 },
      visualVariables: {
        rotation: { enabled: true, valueExpression: '$feature.angle', type: 'arithmetic' },
        opacityByAttr: { enabled: true, field: 'density', minOpacity: 0.2, maxOpacity: 0.8 },
        size: { enabled: true, field: 'density', minSize: 4, maxSize: 20, minValue: 10, maxValue: 100 },
      },
    })
    assert.ok(pt.renderer instanceof UniqueValueRenderer)
    assert.equal(pt.renderer.valueExpression, expr)
    assert.ok(!pt.renderer.field, 'UV 表达式模式 field 为空')
    assert.equal(pt.renderer.uniqueValueInfos.length, 2)
    const vvTypes = pt.renderer.visualVariables.map(v => v.type)
    assert.deepEqual(vvTypes, ['size'], '历史 rotation/opacityByAttr 被忽略，仅写入 size 视觉变量')
    const sz0 = pt.renderer.visualVariables[0]
    assert.equal(sz0.field, 'density')
    assert.equal(sz0.minSize, 4)
    assert.equal(sz0.maxSize, 20)
    assert.deepEqual([sz0.minDataValue, sz0.maxDataValue], [10, 100])

    await applyRenderer(arcgis, pt, {
      type: 'class-breaks',
      valueExpression: '$feature.pop * 2',
      field: undefined,
      normalizationField: 'area',
      classBreakInfos: [{ min: 0, max: 10, color: '#111111' }, { min: 10, max: 20, color: '#222222' }],
      symbol: { marker: 'circle' },
      secondaryField: 'sizeField',
      sizeRange: [5, 25],
      sizeMinValue: 0,
      sizeMaxValue: 500,
    })
    assert.ok(pt.renderer instanceof ClassBreaksRenderer)
    assert.equal(pt.renderer.valueExpression, '$feature.pop * 2')
    assert.ok(!pt.renderer.field, 'CB valueExpression 优先，field 不传空串/undefined')
    assert.ok(!pt.renderer.normalizationField, '表达式模式不传 normalizationField')
    const sz = pt.renderer.visualVariables.find(v => v.type === 'size')
    assert.ok(sz, 'secondaryField 自动合并 SizeVariable')
    assert.equal(sz.field, 'sizeField')
    assert.equal(sz.minSize, 5)
    assert.equal(sz.maxSize, 25)

    await applyRenderer(arcgis, pt, {
      type: 'class-breaks', field: 'pop', normalizationField: 'area',
      classBreakInfos: [{ min: 0, max: 10, color: '#111111' }],
      symbol: { marker: 'circle' },
      visualVariables: { size: { enabled: true, field: 'areaField', valueExpression: '$feature.area', minSize: 5, maxSize: 15 } },
    })
    assert.equal(pt.renderer.field, 'pop')
    assert.equal(pt.renderer.normalizationField, 'area')
    const szOnly = pt.renderer.visualVariables.find(v => v.type === 'size')
    assert.equal(szOnly.field, 'areaField')
    assert.ok(!szOnly.valueExpression, 'size field 非空时优先 field 且忽略 valueExpression')
    assert.equal(pt.renderer.visualVariables.length, 1)

    // 空 VV 清除已有 visualVariables
    applyVisualVariables(pt.renderer, { type: 'simple' })
    assert.equal(pt.renderer.visualVariables.length, 0)
  })

  await check('真实 SDK applyRenderer：dot-density 强制使用 DotDensityRenderer（单字段/多字段/单位/outline）', async () => {
    const poly = { geometryType: 'polygon', load: async () => {} }
    await applyRenderer(arcgis, poly, { type: 'dot-density', field: 'pop', color: '#ff0000', dotValue: 1000, dotSize: 3, legendOptions: { unit: '人' } })
    assert.ok(poly.renderer instanceof DotDensityRenderer, '使用真实 DotDensityRenderer 而非替代渲染器')
    assert.equal(poly.renderer.dotValue, 1000)
    assert.equal(poly.renderer.dotSize, 3)
    assert.equal(poly.renderer.attributes.length, 1)
    assert.equal(poly.renderer.attributes[0].field, 'pop')
    assert.equal(poly.renderer.legendOptions.unit, '人')
    assert.ok(poly.renderer.outline, '面点密度默认带 outline')

    await applyRenderer(arcgis, poly, {
      type: 'dot-density',
      fields: [{ field: 'a', color: '#111111' }, { field: 'b', color: '#222222' }],
      dotValue: 50,
      dotSize: 1.5,
    })
    assert.equal(poly.renderer.attributes.length, 2)
    assert.equal(poly.renderer.dotValue, 50)
  })

  await check('legendModel dot-density「每个点代表 X」与图例模型', () => {
    const model = lm.buildLegendModel({ title: '人口分布', renderer: { type: 'dot-density', field: 'pop', dotValue: 2500, color: '#2563eb', legendOptions: { unit: '人' } } })
    assert.equal(model.note, '每个点代表 2500 人')
    assert.equal(model.items.length, 1)
    assert.equal(model.items[0].color, '#2563eb')

    const multi = lm.buildLegendModel({ renderer: { type: 'dot-density', fields: [{ field: 'a', color: '#111111' }, { field: 'b', color: '#222222' }], dotValue: 10 } })
    assert.equal(multi.items.length, 2)
    assert.ok(multi.items.every(i => i.label.includes('每个点代表 10')))

    const simpleModel = lm.buildLegendModel({ renderer: { type: 'simple', color: '#2563eb' } })
    assert.equal(simpleModel.items.length, 1)
    assert.ok(!('opacityLegend' in simpleModel), '图例模型不再包含透明度渐变条')
    assert.equal(lm.opacityLegendForRenderer, undefined, 'opacityLegendForRenderer 导出已移除')
  })

  await check('视觉变量契约：buildVisualVariableSpecs 仅产出合法 size 并忽略历史 rotation/opacityByAttr', () => {
    const mixed = tc.buildVisualVariableSpecs({
      rotation: { enabled: true, field: 'dir', type: 'geographic' },
      opacityByAttr: { enabled: true, field: 'op', minOpacity: 0.2, maxOpacity: 0.8 },
      size: { enabled: true, field: 'area', minSize: 3, maxSize: 18, minValue: 0, maxValue: 50 },
    }, { min: 10, max: 90 })
    assert.equal(mixed.length, 1)
    assert.equal(mixed[0].type, 'size')
    assert.equal(mixed[0].field, 'area')
    assert.deepEqual([mixed[0].minDataValue, mixed[0].maxDataValue], [0, 50])
    assert.deepEqual(tc.buildVisualVariableSpecs({
      rotation: { enabled: true, field: 'dir', type: 'geographic' },
      opacityByAttr: { enabled: true, field: 'op', minOpacity: 0.2, maxOpacity: 0.8 },
    }), [], '仅历史 rotation/opacityByAttr 时不产出任何 SDK 视觉变量')
  })

  await check('新 UI 组件源码约束：Portal/提示/颜色 6 位 hex 输出/无罗盘与按属性旋转透明度区块/搜索占位符/持久化键', () => {
    const read = p => fs.readFileSync(path.join(root, 'src', p), 'utf8')
    const cpSrc = read('client/panel/ColorPickerField.tsx')
    assert.ok(cpSrc.includes("role: 'alert'") && cpSrc.includes('完成') && cpSrc.includes('onAlphaChange'))
    assert.ok(!fs.existsSync(path.join(root, 'src/client/panel/VisualVariablesControls.tsx')), 'VisualVariablesControls.tsx 已删除')

    const mpSrc = read('client/panel/MapPanel.tsx')
    assert.ok(!mpSrc.includes('VisualVariablesControls') && !mpSrc.includes('vvControlsNode'), 'MapPanel 不再引用或挂载 VisualVariablesControls')
    assert.ok(!mpSrc.includes('按属性旋转') && !mpSrc.includes('按属性透明度') && !mpSrc.includes('罗盘'), 'MapPanel 不含按属性旋转/透明度/罗盘文案')
    assert.ok(mpSrc.includes('矢量标记旋转角度'), 'GeoSymbolSpec.angle 固定旋转角控件仍保留')
    assert.ok(mpSrc.includes("placeholder: '搜索符号'"), '符号库含 placeholder 搜索符号')
    assert.ok(mpSrc.includes('ALL_SYMBOLS_GROUP_ID') && mpSrc.includes('CUSTOM_SYMBOLS_GROUP_ID'))
    assert.ok(mpSrc.includes('renderSymbolMenu') && !mpSrc.includes('createElement(FieldPickerDialog') && !mpSrc.includes('createElement(ExpressionEditor'))
    assert.ok(!mpSrc.includes('顺序将影响某些样式的应用方式'), '属性芯片顺序提示已随芯片控件移除')
    assert.ok(mpSrc.includes('createElement(ColorPickerField'), '主要颜色入口已接入 ColorPickerField')
    assert.ok(!mpSrc.includes("type: 'color'"), 'MapPanel 不再使用原生 input[type=color]')

    const sySrc = read('client/map/symbols.ts')
    assert.ok(sySrc.includes('128') && sySrc.includes('PictureMarkerSymbol') === false && mpSrc.includes('图片符号放大时不如矢量符号清晰'))
    const rSrc = read('client/map/renderers.ts')
    assert.ok(rSrc.includes('new arcgis.PictureMarkerSymbol') && rSrc.includes('new arcgis.DotDensityRenderer'))
    void tc
  })
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nP2 UI PURE & RENDERERS SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) process.exitCode = 1
else console.log('P2 UI PURE & RENDERERS TEST PASSED')
