/**
 * 图层列表卡片、导出弹窗与图层属性面板单元测试：
 * 1) 新组件 SSR 渲染无 React 告警；
 * 2) 导出弹窗格式切换、文件名编辑与回调；
 * 3) 图层属性面板透明度与自定义缩放比例回调及非法范围提示；
 * 4) MapPanel / styles.ts 静态契约：眼睛悬浮显示、数据源按钮与分组移除入口移除、菜单与按钮齐全。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const posix = p => p.replace(/\\/g, '/')
const stamp = `${Date.now()}-${process.pid}`
const tmpDir = path.join(root, 'test', `.tmp-layer-ui-${stamp}`)
fs.mkdirSync(tmpDir, { recursive: true })

function walk(node, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (Array.isArray(node)) {
    for (const x of node) walk(x, acc)
    return acc
  }
  acc.push(node)
  if (Array.isArray(node.children)) walk(node.children, acc)
  return acc
}

const textOf = node => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object') return (node.children ?? []).map(textOf).join('')
  return ''
}

try {
  // ---------- 1. 真实 React SSR ----------
  const ssrDir = path.join(tmpDir, 'ssr')
  fs.mkdirSync(ssrDir, { recursive: true })
  const ssrEntry = path.join(ssrDir, 'entry.ts')
  fs.writeFileSync(ssrEntry, [
    `export { ExportLayerDialog } from '${posix(path.join(root, 'src/client/panel/ExportLayerDialog.tsx'))}'`,
    `export { LayerPropertiesPanel } from '${posix(path.join(root, 'src/client/panel/LayerPropertiesPanel.tsx'))}'`,
    '',
  ].join('\n'))
  const ssrOut = path.join(ssrDir, 'bundle.mjs')
  await build({
    entryPoints: [ssrEntry], outfile: ssrOut, bundle: true, format: 'esm', platform: 'node',
    external: ['react', 'react-dom'], logLevel: 'silent',
  })
  const ssrMod = await import(pathToFileURL(ssrOut).href)
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const warnings = []
  const origErr = console.error
  console.error = (...args) => { warnings.push(args.join(' ')) }
  try {
    const html1 = renderToStaticMarkup(createElement(ssrMod.ExportLayerDialog, {
      title: 'result_gs', sourceType: 'geojson', typeLabel: 'GeoJSON', canExport: true,
      onClose() {}, onExport() {},
    }))
    assert.ok(html1.includes('data-export-dialog="true"') && html1.includes('Shapefile'))
    const html2 = renderToStaticMarkup(createElement(ssrMod.LayerPropertiesPanel, {
      title: 'result_gs', sourceType: 'geojson', typeLabel: 'GeoJSON', opacity: 0.8,
      scaleRange: { minScale: 1000, maxScale: 100000 },
      onOpacityChange() {}, onScaleRangeChange() {}, onClose() {},
    }))
    assert.ok(html2.includes('属性 Properties') && html2.includes('缩放比例'))
  } finally {
    console.error = origErr
  }
  assert.deepEqual(warnings, [], `SSR 不应产生 React 告警: ${warnings.join('; ')}`)
  console.log('PASS: 新组件真实 React SSR 渲染零告警')

  // ---------- 2. shim hooks 交互测试 ----------
  const shimDir = path.join(tmpDir, 'shim')
  fs.mkdirSync(shimDir, { recursive: true })
  const shimPath = path.join(shimDir, 'react.mjs')
  fs.writeFileSync(shimPath, [
    'let states = [], effects = [], cursor = 0',
    'export function __beginRender() { cursor = 0 }',
    'export function createElement(type, props, ...children) {',
    '  return { type, props: props || {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false) }',
    '}',
    'export function useState(init) {',
    '  const i = cursor++',
    '  if (!(i in states)) states[i] = typeof init === "function" ? init() : init',
    '  const set = v => { states[i] = typeof v === "function" ? v(states[i]) : v }',
    '  return [states[i], set]',
    '}',
    'export function useEffect(fn) { fn() }',
    'export default { createElement, useState, useEffect }',
    '',
  ].join('\n'))
  const shimEntry = path.join(shimDir, 'entry.ts')
  fs.writeFileSync(shimEntry, [
    `export { ExportLayerDialog } from '${posix(path.join(root, 'src/client/panel/ExportLayerDialog.tsx'))}'`,
    `export { LayerPropertiesPanel } from '${posix(path.join(root, 'src/client/panel/LayerPropertiesPanel.tsx'))}'`,
    `export { __beginRender } from 'react'`,
    '',
  ].join('\n'))
  const shimOut = path.join(shimDir, 'bundle.mjs')
  await build({
    entryPoints: [shimEntry], outfile: shimOut, bundle: true, format: 'esm', platform: 'node',
    alias: { react: shimPath }, logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(shimOut).href)
  const begin = mod.__beginRender

  const renderWith = (Comp, props) => {
    begin()
    return Comp(props)
  }
  const findBy = (tree, pred) => walk(tree).find(pred)
  const findAllBy = (tree, pred) => walk(tree).filter(pred)

  // ExportLayerDialog
  {
    let exported = null
    let closed = 0
    const baseProps = {
      title: 'result_gs', sourceType: 'geojson', typeLabel: 'GeoJSON', canExport: true,
      onClose: () => { closed++ },
      onExport: (format, baseName) => { exported = { format, baseName } },
    }
    let tree = renderWith(mod.ExportLayerDialog, baseProps)
    const geoBtn = findBy(tree, n => n.props?.['data-format'] === 'geojson')
    const shpBtn = findBy(tree, n => n.props?.['data-format'] === 'shapefile')
    assert.ok(geoBtn && shpBtn, '导出弹窗包含 GeoJSON 与 Shapefile 两个格式选项')
    assert.equal(geoBtn.props['aria-checked'], true)

    // 切到 shapefile 并修改文件名后导出
    shpBtn.props.onClick()
    tree = renderWith(mod.ExportLayerDialog, baseProps)
    assert.equal(findBy(tree, n => n.props?.['data-format'] === 'shapefile').props['aria-checked'], true)
    assert.ok(walk(tree).some(n => typeof n === 'string' || textOf(n).includes('.zip')), 'Shapefile 后缀显示 .zip')
    findBy(tree, n => n.props?.['aria-label'] === '导出文件名').props.onChange({ target: { value: '自定义导出' } })
    tree = renderWith(mod.ExportLayerDialog, baseProps)
    findBy(tree, n => n.props?.['data-export-submit']).props.onClick()
    assert.deepEqual(exported, { format: 'shapefile', baseName: '自定义导出' })

    // 导出中禁用按钮，导出完成显示成功提示
    tree = renderWith(mod.ExportLayerDialog, { ...baseProps, exporting: true })
    assert.equal(findBy(tree, n => n.props?.['data-export-submit']).props.disabled, true)
    assert.ok(findBy(tree, n => n.props?.['data-export-status'] === 'busy'))
    tree = renderWith(mod.ExportLayerDialog, { ...baseProps, downloadedName: '自定义导出.zip' })
    assert.ok(findBy(tree, n => n.props?.['data-export-status'] === 'done'))
    // 不可导出图层禁用格式与提交
    tree = renderWith(mod.ExportLayerDialog, { ...baseProps, canExport: false })
    assert.equal(findBy(tree, n => n.props?.['data-export-submit']).props.disabled, true)
    assert.equal(findBy(tree, n => n.props?.['data-format'] === 'geojson').props.disabled, true)
    // 点击关闭按钮调用 onClose
    renderWith(mod.ExportLayerDialog, baseProps)
    tree = renderWith(mod.ExportLayerDialog, baseProps)
    findBy(tree, n => n.props?.['aria-label'] === '关闭导出弹窗').props.onClick()
    assert.ok(closed >= 1)
    console.log('PASS: ExportLayerDialog 格式切换、文件名与状态交互正确')
  }

  // LayerPropertiesPanel
  {
    let opacity = 0.8
    let range = { minScale: 1000, maxScale: 100000 }
    let closed = 0
    const props = () => ({
      title: 'result_gs', sourceType: 'geojson', typeLabel: 'GeoJSON',
      opacity, scaleRange: range,
      onOpacityChange: v => { opacity = v },
      onScaleRangeChange: next => { range = next },
      onClose: () => { closed++ },
    })
    let tree = renderWith(mod.LayerPropertiesPanel, props())
    assert.equal(findBy(tree, n => n.props?.['aria-label'] === '图层透明度滑条').props.value, '80')
    assert.equal(findBy(tree, n => n.props?.['aria-label'] === '放大超过（比例尺）不显示').props.value, '1000')
    assert.equal(findBy(tree, n => n.props?.['aria-label'] === '缩小超过（比例尺）不显示').props.value, '100000')

    // 透明度滑条回调
    findBy(tree, n => n.props?.['aria-label'] === '图层透明度滑条').props.onChange({ target: { value: '45' } })
    assert.equal(opacity, 0.45)

    // 输入放大比例与缩小比例：放大输入不触发非法丢弃
    tree = renderWith(mod.LayerPropertiesPanel, props())
    findBy(tree, n => n.props?.['aria-label'] === '放大超过（比例尺）不显示').props.onChange({ target: { value: '2000' } })
    assert.deepEqual(range, { minScale: 2000, maxScale: 100000 })

    // 构造非法范围（放大 200000 >= 缩小 100000）→ 不回调父级且显示 alert 提示
    tree = renderWith(mod.LayerPropertiesPanel, props())
    findBy(tree, n => n.props?.['aria-label'] === '放大超过（比例尺）不显示').props.onChange({ target: { value: '200000' } })
    assert.deepEqual(range, { minScale: 2000, maxScale: 100000 }, '父级拒绝非法范围')
    tree = renderWith(mod.LayerPropertiesPanel, props())
    assert.ok(findBy(tree, n => n.props?.role === 'alert'), '非法缩放范围显示提示')

    // 常用比例下拉
    tree = renderWith(mod.LayerPropertiesPanel, props())
    findBy(tree, n => n.props?.['aria-label'] === '放大超过（比例尺）不显示 常用比例').props.onChange({ target: { value: '5000' } })
    assert.equal(range.minScale, 5000)

    // 重置按钮（此时 range 非法父级未写入故非全零，允许点击重置）
    tree = renderWith(mod.LayerPropertiesPanel, props())
    const resetBtn = findAllBy(tree, n => n.type === 'button').find(b => textOf(b).includes('重置为不限缩放'))
    resetBtn.props.onClick()
    assert.deepEqual(range, { minScale: 0, maxScale: 0 })

    tree = renderWith(mod.LayerPropertiesPanel, props())
    findBy(tree, n => n.props?.['aria-label'] === '关闭图层属性面板').props.onClick()
    assert.equal(closed, 1)
    console.log('PASS: LayerPropertiesPanel 透明度与自定义缩放比例交互及校验正确')
  }

  // ---------- 3. MapPanel / CSS 静态契约 ----------
  {
    const mp = fs.readFileSync(path.join(root, 'src/client/panel/MapPanel.tsx'), 'utf8')
    const css = fs.readFileSync(path.join(root, 'src/client/panel/styles.ts'), 'utf8')
    assert.ok(css.includes('.dsh-geo-eye{opacity:0;pointer-events:none'))
    assert.ok(css.includes('.dsh-geo-layer-item:hover .dsh-geo-eye'))
    assert.ok(css.includes('.dsh-geo-eye.is-off{opacity:.65;pointer-events:auto}'))
    assert.ok(!mp.includes("setLayerView('source')"), 'MapPanel 不得残留数据源视图切换')
    assert.ok(!mp.includes("className: 'dsh-geo-group-remove'"), 'MapPanel 不得残留数据源整组移除按钮')
    assert.ok(!mp.includes("className: 'dsh-geo-export'"), '卡片内联导出块应已替换为弹窗')
    assert.ok(!mp.includes('exportMenuId'), '旧 exportMenuId state 应已移除')
    assert.ok(mp.includes('renderExportDialog()') && mp.includes('renderPropertiesPanel()'))
    // 图层行不渲染点线面色块/图标与资源类型标签，保留手柄、标题、眼睛与更多按钮
    const rowStart = mp.indexOf('const renderLayerRow = ')
    const rowEnd = mp.indexOf('const renderLayerMenu = ', rowStart)
    assert.ok(rowStart > 0 && rowEnd > rowStart, '应能定位 renderLayerRow 与 renderLayerMenu 源码片段')
    const rowSrc = mp.slice(rowStart, rowEnd)
    for (const removed of ['renderLayerSwatch', 'dsh-geo-type', 'dsh-geo-layer-icon']) {
      assert.ok(!rowSrc.includes(removed), `图层行不得包含 ${removed}`)
    }
    assert.ok(!mp.includes('renderLayerSwatch'), 'renderLayerSwatch 定义应已移除')
    const gripIdx = rowSrc.indexOf('dsh-geo-grip')
    const titleIdx = rowSrc.indexOf("className: 'dsh-geo-layer-title'")
    const eyeIdx = rowSrc.indexOf('dsh-geo-icon-btn dsh-geo-eye', titleIdx)
    const moreIdx = rowSrc.indexOf("className: 'dsh-geo-row-more dsh-geo-more'", eyeIdx)
    assert.ok(gripIdx > 0 && titleIdx > gripIdx && eyeIdx > titleIdx && moreIdx > eyeIdx, '行内顺序应为手柄 → 标题 → 眼睛 → 更多(···)')
    for (const cls of ['.dsh-geo-swatch', '.dsh-geo-layer-icon', '.dsh-geo-type']) {
      assert.ok(!css.includes(cls), `styles.ts 不得残留 ${cls} 样式`)
    }
    // 图层列表只保留单行（手柄、名称、悬浮眼睛、···），功能按钮与不透明度滑条均收进 ··· 菜单 / 图层属性面板
    assert.ok(!mp.includes("className: 'dsh-geo-layer-actions'") && !mp.includes('layerCardButton'), '图层卡片底部功能按钮应全部移除')
    assert.ok(!mp.includes("className: 'dsh-geo-layer-opacity'"), '图层卡片不透明度滑条应移除')
    const menuStart = mp.indexOf('const renderLayerMenu = ')
    const menuEnd = mp.indexOf('const renderSymbolMenu = ', menuStart)
    const menuSrc = mp.slice(menuStart, menuEnd)
    const expectedMenuLabels = ['缩放至图层', '图层属性', '图层样式', '属性表', '重命名', '弹窗配置', '导出', '移除图层']
    assert.equal(expectedMenuLabels.length, 8)
    for (const label of expectedMenuLabels) {
      assert.ok(menuSrc.includes(`'${label}'`), `··· 菜单应包含「${label}」`)
    }
    for (const removed of ['刷新图层', '移出分组', '所属图层组', 'dsh-geo-menu-group-row']) {
      assert.ok(!menuSrc.includes(removed), `··· 菜单不得包含「${removed}」`)
    }
    console.log('PASS: MapPanel 与样式静态契约符合四项 UI 需求')
  }

  console.log('LAYER UI COMPONENTS TEST PASSED')
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
