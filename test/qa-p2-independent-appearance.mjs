/**
 * QA P2 独立验收测试 —— P2-6 颜色选择器与符号画廊（P2-5 图层外观已按用户要求移除）。
 * 使用真实 FeatureLayer 属性 setter 与 hooks shim 组件运行时，独立于工程师自测。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { posix, writeHookShims, walk, textOf, findByLabel, findButtonByText } from './qa-p2-harness.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmpDir = path.join(root, 'test', `.tmp-qa-p2-app-${process.pid}-${Date.now()}`)
fs.mkdirSync(tmpDir, { recursive: true })

const { reactShim, reactDomShim } = writeHookShims(tmpDir)

async function bundle(sub, lines, useShim = true) {
  const dir = path.join(tmpDir, sub)
  fs.mkdirSync(dir, { recursive: true })
  const entry = path.join(dir, 'entry.ts')
  const out = path.join(dir, 'bundle.mjs')
  fs.writeFileSync(entry, lines.join('\n') + '\n')
  await build({
    entryPoints: [entry], outfile: out, bundle: true, format: 'esm', platform: 'node', target: ['node22'],
    alias: {
      '@shared': path.join(root, 'src/shared'),
      ...(useShim ? { react: reactShim, 'react-dom': reactDomShim } : {}),
    },
    logLevel: 'silent',
  })
  return import(pathToFileURL(out).href)
}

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

try {
  const cc = await bundle('cc', [`export * from '${posix(path.join(root, 'src/client/map/colorConvert.ts'))}'`], false)
  const sy = await bundle('sy', [`export * from '${posix(path.join(root, 'src/client/map/symbols.ts'))}'`], false)
  const uiMod = await bundle('ui', [
    `export { ColorPickerField } from '${posix(path.join(root, 'src/client/panel/ColorPickerField.tsx'))}'`,
    `export { __mount } from '${posix(reactShim)}'`,
  ])

  

  

  

  

  

  

  

  

  

  

  

  

  

  

  // —— P2-6 颜色转换与 ColorPickerField ——
  await check('P2-6 独立：颜色转换已知值、边界与 200 组随机 RGB↔HSV↔HEX 往返误差 <= 1', () => {
    assert.deepEqual(cc.parseHex('#abc'), { r: 170, g: 187, b: 204 })
    assert.deepEqual(cc.parseHex('FF6600'), { r: 255, g: 102, b: 0 })
    assert.equal(cc.parseHex('#12345678'), null, '不支持 8 位 hex 混入主色')
    assert.equal(cc.parseHex('#abcd'), null)
    assert.equal(cc.parseHex('red'), null)
    assert.equal(cc.parseHex(''), null)
    assert.equal(cc.parseHex(null), null)
    assert.equal(cc.isValidHex('#AABBCC'), true)
    assert.equal(cc.toHex6('invalid', '#ABC'), '#aabbcc')
    assert.equal(cc.toHex6('invalid', 'also-bad'), '#000000')
    assert.equal(cc.rgbToHex(300, -5, 128.4), '#ff0080')
    assert.equal(cc.hsvToHex({ h: 0, s: 100, v: 100 }), '#ff0000')
    assert.equal(cc.hsvToHex({ h: 360, s: 100, v: 100 }), '#ff0000', 'hue=360 等价 hue=0')
    assert.equal(cc.hsvToHex({ h: 120, s: 100, v: 100 }), '#00ff00')
    assert.equal(cc.hsvToHex({ h: 240, s: 100, v: 100 }), '#0000ff')
    assert.equal(cc.hsvToHex({ h: 200, s: 0, v: 50 }), '#808080', 's=0 纯灰与 hue 无关')
    assert.equal(cc.hsvToHex({ h: 30, s: 80, v: 0 }), '#000000', 'v=0 纯黑')
    const grayHsv = cc.rgbToHsv(128, 128, 128)
    assert.equal(grayHsv.s, 0)

    let seed = 20261224
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    for (let i = 0; i < 200; i++) {
      const rgb = { r: Math.floor(rand() * 256), g: Math.floor(rand() * 256), b: Math.floor(rand() * 256) }
      const hex = cc.rgbToHex(rgb)
      const back = cc.hsvToRgb(cc.rgbToHsv(rgb))
      for (const k of ['r', 'g', 'b']) assert.ok(Math.abs(rgb[k] - back[k]) <= 1, `往返误差超限：${JSON.stringify(rgb)} -> ${JSON.stringify(back)}`)
      assert.equal(cc.rgbToHex(cc.parseHex(hex)), hex)
    }
  })

  await check('P2-6 独立：已保存色 normalize/add/remove 去重上限与 localStorage 异常容错', () => {
    assert.deepEqual(cc.normalizeSavedColors(['#ABC', '#aabbcc', 'xyz!', 123, '#112233'], 2), ['#aabbcc', '#112233'])
    assert.deepEqual(cc.normalizeSavedColors('not-array'), [])
    assert.deepEqual(cc.addSavedColor(['#112233', '#445566'], '#445566'), ['#445566', '#112233'])
    assert.equal(cc.addSavedColor(['#000001'], '#000000', 1).length, 1)
    assert.deepEqual(cc.removeSavedColor(['#AABBCC', '#112233'], '#aabbcc'), ['#112233'])

    assert.deepEqual(cc.loadSavedColors({ getItem: () => { throw new Error('SecurityError') } }), [])
    assert.deepEqual(cc.loadSavedColors({ getItem: () => '{broken json' }), [])
    assert.deepEqual(cc.loadSavedColors({ getItem: () => '{"a":1}' }), [])
    assert.deepEqual(cc.loadSavedColors({ getItem: () => '["#ff0000","#FF0000"]' }), ['#ff0000'])
    assert.equal(cc.persistSavedColors(['#ABC'], { setItem: () => { throw new Error('QuotaExceeded') } }), false)
    let written = ''
    assert.equal(cc.persistSavedColors(['#ABC'], { setItem: (_k, v) => { written = v } }), true)
    assert.equal(written, '["#aabbcc"]')
  })

  await check('P2-6 独立：ColorPickerField localStorage 抛错降级、HEX 输入恒输出 6 位小写、RGB/HSV 切换与透明度回调分离', () => {
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const origDoc = globalThis.document
    const origWin = globalThis.window
    const storage = {
      getItem() { throw new Error('denied getItem') },
      setItem() { throw new Error('QuotaExceeded') },
    }
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
    globalThis.document = { addEventListener() {}, removeEventListener() {}, body: {} }
    globalThis.window = { innerWidth: 1280, innerHeight: 800 }

    const emitted = []
    const alphas = []
    const h = uiMod.__mount(p => uiMod.ColorPickerField(p), {
      color: '#AbC', onChange: c => emitted.push(c), onAlphaChange: a => alphas.push(a), initialAlpha: 0.5,
    })
    try {
      h.flush()
      const trigger = walk(h.output).find(n => n.props?.['data-testid'] === 'color-picker-trigger')
      assert.equal(trigger.props.style.background, '#aabbcc', '3 位 hex 规范化为 6 位小写')
      trigger.props.onClick()
      h.flush()

      const hexInput = findByLabel(h.output, 'HEX 颜色值')
      hexInput.props.onChange({ target: { value: '#FF6600' } })
      h.flush()
      assert.equal(emitted.at(-1), '#ff6600')
      const countAfterValid = emitted.length

      hexInput.props.onChange({ target: { value: '#12345g' } })
      h.flush()
      assert.equal(emitted.length, countAfterValid, '非法 HEX 不触发 onChange')
      assert.ok(walk(h.output).some(n => n.props?.role === 'alert'))

      hexInput.props.onChange({ target: { value: '#11223380' } })
      h.flush()
      assert.equal(emitted.length, countAfterValid, '8 位 hex 不进入主色回调')
      assert.ok(emitted.every(c => /^#[0-9a-f]{6}$/.test(c)), `主 onChange 恒为 6 位小写 hex：${emitted}`)

      // RGB 页签（默认 rgb）
      const rInput = findByLabel(h.output, 'RGB r')
      assert.ok(rInput, '默认展示 RGB 输入')
      rInput.props.onChange({ target: { value: '0' } })
      h.flush()
      assert.ok(/^#[0-9a-f]{6}$/.test(emitted.at(-1)))

      findButtonByText(h.output, 'HSV').props.onClick()
      h.flush()
      findByLabel(h.output, 'HSV s').props.onChange({ target: { value: '100' } })
      h.flush()
      findByLabel(h.output, 'HSV v').props.onChange({ target: { value: '100' } })
      h.flush()
      findByLabel(h.output, 'HSV h').props.onChange({ target: { value: '120' } })
      h.flush()
      assert.equal(emitted.at(-1), '#00ff00')

      const slider = findByLabel(h.output, '颜色透明度百分比')
      slider.props.onChange({ target: { value: '37' } })
      h.flush()
      assert.deepEqual(alphas, [0.37])
      assert.equal(emitted.at(-1), '#00ff00', '透明度滑块不修改主色 hex')

      // 收藏颜色：localStorage 抛错时仅提示，不崩溃
      const saveBtn = findByLabel(h.output, '保存当前颜色')
      saveBtn.props.onClick()
      h.flush()
      assert.ok(textOf(h.output).includes('本地存储写入失败'))
    } finally {
      h.unmount()
      if (origDesc) Object.defineProperty(globalThis, 'localStorage', origDesc)
      else delete globalThis.localStorage
      globalThis.document = origDoc
      globalThis.window = origWin
    }
  })

  // —— P2-6 符号跨组搜索与自定义上传符号清理 ——
  await check('P2-6 独立：符号画廊 query 非空跨组搜索（含自定义分组）、清空恢复分组、自定义符号 URL/配额清洗', async () => {
    globalThis.fetch = async url => {
      const u = String(url)
      const idx = u.indexOf('/symbols/')
      if (u.startsWith('http://offline.local/') && idx >= 0) {
        const p = path.join(root, 'public/assets/symbols', u.slice(idx + '/symbols/'.length))
        if (fs.existsSync(p)) return { ok: true, json: async () => JSON.parse(fs.readFileSync(p, 'utf8')) }
      }
      return { ok: false, json: async () => ({}) }
    }
    const manifest = await sy.loadSymbolManifest('http://offline.local/assets')
    assert.ok(manifest && manifest.symbols.length > 10)
    const pointCount = manifest.symbols.filter(e => e.geometry === 'point').length
    const firstGroupId = sy.groupsForGeometry(manifest, 'point')[0]?.id
    assert.ok(firstGroupId)

    const allPoints = sy.filterSymbolsForGallery(manifest, 'point', sy.ALL_SYMBOLS_GROUP_ID, '')
    assert.equal(allPoints.length, pointCount, '全部组返回全部点符号')
    const inGroup = sy.filterSymbolsForGallery(manifest, 'point', firstGroupId, '')
    assert.ok(inGroup.length >= 1 && inGroup.length < pointCount)
    assert.ok(inGroup.every(e => e.geometry === 'point'))

    // 跨组搜索：取另一组中某个符号 title 的子串，在 firstGroupId 下查询也能跨组命中
    const otherGroup = sy.groupsForGeometry(manifest, 'point').find(g => g.id !== firstGroupId)
    const otherSymbols = sy.symbolsForGroup(manifest, 'point', otherGroup.id)
    const target = otherSymbols[otherSymbols.length - 1]
    const cross = sy.filterSymbolsForGallery(manifest, 'point', firstGroupId, target.title)
    assert.ok(cross.some(e => e.id === target.id), `query=${target.title} 跨分组命中其它组符号`)
    assert.ok(cross.every(e => e.geometry === 'point'))
    assert.equal(sy.filterSymbolsForGallery(manifest, 'point', firstGroupId, '   ').length, inGroup.length, '纯空白 query 视为空恢复分组')

    // 自定义符号清洗：过滤非 data:image/http(s) URL（如 javascript:、HTML 注入），去重 id 与上限
    const cleaned = sy.normalizeCustomSymbols([
      { id: 'a', title: '好', url: 'data:image/png;base64,AAAA' },
      { id: 'a', title: '重复 id', url: 'data:image/png;base64,BBBB' },
      { id: 'b', title: '脚本', url: 'javascript:alert(1)' },
      { id: 'c', title: 'svg data', url: 'data:image/svg+xml;base64,PHN2Zy8+' },
      { id: 'd', title: '', url: '/assets/icon.png' },
    ])
    assert.deepEqual(cleaned.map(r => r.id), ['a', 'c', 'd'])
    assert.equal(cleaned[2].title, 'd', '空标题回退 id')
    assert.deepEqual(sy.loadCustomSymbols({ getItem: () => 'bad json' }), [])
    assert.deepEqual(sy.loadCustomSymbols({ getItem: () => { throw new Error('x') } }), [])
    assert.equal(sy.saveCustomSymbols(cleaned, { setItem: () => { throw new Error('quota') } }), false)
    assert.equal(sy.saveCustomSymbols(cleaned, { setItem: () => {} }), true)
  })

  
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

const failed = results.filter(r => !r.ok)
console.log(`\nQA P2 COLOR-SYMBOL SUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`)
if (failed.length) process.exitCode = 1
else console.log('QA P2 COLOR-SYMBOL TEST PASSED')
