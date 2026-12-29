/**
 * 标注字体修复纯逻辑单元测试（Node，无浏览器依赖）。
 * 覆盖：
 * - 2D 所选字族/字重/斜体映射（微软雅黑 Regular/Bold、Times/Arial/Courier 斜体与粗斜体不再硬编码回退）；
 * - 不支持组合的离线安全收敛（宋体/黑体/楷体/仿宋粗体收敛、中文字体斜体收敛；
 *   Noto Serif/Ubuntu Mono/Cabin Sketch/Redressed 未合并中文字形的小字体与未知字族回退 Arial Unicode MS）；
 * - 下拉框自定义字重+斜体标签（fontLabelOf：Times New Roman Bold Italic 同时显示 Bold 与 Italic）；
 * - 3D LabelSymbol3D/TextSymbol3DLayer 直接使用所选 fontFamily/weight/style；
 * - applyLabeling 新建 LabelClass、placement 回填 clone、面伴随/密集抽样 clone 后字体保留；
 * - configureArcgis 开启本地 woff2 复杂塑形 flag（esri-2d-force-complex-shaping）；
 * - 若 public/fonts/woff2 中存在可达字体文件，则校验 WOFF2 魔数与 cmap 含常用汉字（西围幼儿园等）；
 *   文件不存在时明确 skip 且测试仍通过（fresh clone 尚未运行字体生成脚本时不阻断 npm test）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outFile = path.join(os.tmpdir(), `dsh-label-font-${process.pid}-${Date.now()}.mjs`)

await build({
  stdin: {
    contents: [
      "export * from './src/client/map/labeling'",
      "export { configureArcgis } from './src/client/arcgis'",
      "export { fontLabelOf } from './src/client/panel/LabelingEditor'",
    ].join('\n'),
    resolveDir: root,
    loader: 'ts',
  },
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node18'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

/** 下拉框全部 13 个选项（与 LabelingEditor FONT_OPTIONS 保持一致）。 */
const FONT_OPTIONS = [
  ['Microsoft YaHei', 'normal', 'normal'],
  ['Microsoft YaHei', 'bold', 'normal'],
  ['SimSun', 'normal', 'normal'],
  ['SimHei', 'normal', 'normal'],
  ['KaiTi', 'normal', 'normal'],
  ['FangSong', 'normal', 'normal'],
  ['DengXian', 'normal', 'normal'],
  ['Arial', 'normal', 'normal'],
  ['Arial', 'bold', 'normal'],
  ['Times New Roman', 'normal', 'normal'],
  ['Times New Roman', 'bold', 'normal'],
  ['Times New Roman', 'normal', 'italic'],
  ['Courier New', 'normal', 'normal'],
]

const REQUIRED_HANZI = '西围幼儿园北京上海广州深圳杭州成都'
const WOFF2_DIR = process.env.DSH_GEO_LABEL_FONT_DIR || path.join(root, 'public/fonts/woff2')

/** WOFF2 Known Table Tags（索引即 flags 低 6 位的 tag index；63 表示自定义 4 字节 tag）。 */
const KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ',
  'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS',
  'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc',
  'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop',
  'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
]

/**
 * 从 WOFF2 二进制解析 cmap 码点集合（仅依赖 Node zlib.brotliDecompressSync）。
 * WOFF2 压缩流按目录顺序连续存放各表（无 padding），cmap 不参与 glyf/hmtx 变换。
 */
function parseWoff2CmapCodepoints(buf) {
  assert.equal(buf.subarray(0, 4).toString('latin1'), 'wOF2', 'not a WOFF2 file (bad magic)')
  const numTables = buf.readUInt16BE(12)
  const totalCompressedSize = buf.readUInt32BE(20)
  let pos = 48
  const readUIntBase128 = () => {
    let value = 0
    for (let i = 0; i < 5; i++) {
      const byte = buf[pos++]
      value = value * 128 + (byte & 0x7f)
      if ((byte & 0x80) === 0) return value
    }
    throw new Error('invalid UIntBase128')
  }
  const tables = []
  for (let i = 0; i < numTables; i++) {
    const flags = buf[pos++]
    const tagIndex = flags & 0x3f
    const transformVersion = (flags >> 6) & 0x03
    let tag
    if (tagIndex === 63) {
      tag = buf.subarray(pos, pos + 4).toString('latin1')
      pos += 4
    } else {
      tag = KNOWN_TAGS[tagIndex]
    }
    const origLength = readUIntBase128()
    const transformed = tag === 'glyf' || tag === 'loca' ? transformVersion === 0 : transformVersion !== 0
    const streamLength = transformed ? readUIntBase128() : origLength
    tables.push({ tag, origLength, streamLength, transformed })
  }
  const stream = brotliDecompressSync(buf.subarray(pos, pos + totalCompressedSize))
  let offset = 0
  let cmap = null
  for (const table of tables) {
    if (table.tag === 'cmap') {
      cmap = stream.subarray(offset, offset + table.origLength)
      break
    }
    offset += table.transformed ? table.streamLength : table.origLength
  }
  assert.ok(cmap && cmap.length > 4, 'cmap table not found in WOFF2')
  const codepoints = new Set()
  const numSubtables = cmap.readUInt16BE(2)
  const subtables = []
  for (let i = 0; i < numSubtables; i++) {
    const p = 4 + i * 8
    subtables.push({
      platformID: cmap.readUInt16BE(p),
      encodingID: cmap.readUInt16BE(p + 2),
      offset: cmap.readUInt32BE(p + 4),
    })
  }
  const parseFormat4 = sub => {
    const off = sub.offset
    const segCount = cmap.readUInt16BE(off + 6) / 2
    const endCodes = off + 14
    const startCodes = endCodes + segCount * 2 + 2
    const idDeltas = startCodes + segCount * 2
    const idRangeOffsets = idDeltas + segCount * 2
    for (let i = 0; i < segCount; i++) {
      const end = cmap.readUInt16BE(endCodes + i * 2)
      const start = cmap.readUInt16BE(startCodes + i * 2)
      if (start === 0xffff) continue
      const delta = cmap.readInt16BE(idDeltas + i * 2)
      const rangeOffset = cmap.readUInt16BE(idRangeOffsets + i * 2)
      for (let cp = start; cp <= end; cp++) {
        let glyph
        if (rangeOffset === 0) {
          glyph = (cp + delta) & 0xffff
        } else {
          const glyphIndex = idRangeOffsets + i * 2 + rangeOffset + (cp - start) * 2
          if (glyphIndex + 2 > cmap.length) continue
          glyph = cmap.readUInt16BE(glyphIndex)
          if (glyph !== 0) glyph = (glyph + delta) & 0xffff
        }
        if (glyph !== 0) codepoints.add(cp)
      }
    }
  }
  const parseFormat12 = sub => {
    const off = sub.offset
    const numGroups = cmap.readUInt32BE(off + 12)
    for (let i = 0; i < numGroups; i++) {
      const p = off + 16 + i * 12
      const start = cmap.readUInt32BE(p)
      const end = cmap.readUInt32BE(p + 4)
      if (start === 0xffffffff) continue
      for (let cp = start; cp <= end; cp++) codepoints.add(cp)
    }
  }
  const rank = s => (s.platformID === 3 && s.encodingID === 10 ? 0 : s.platformID === 0 && s.encodingID >= 4 ? 1 : s.platformID === 3 && s.encodingID === 1 ? 2 : 3)
  subtables.sort((a, b) => rank(a) - rank(b))
  for (const sub of subtables) {
    const format = cmap.readUInt16BE(sub.offset)
    if (format === 12) parseFormat12(sub)
    else if (format === 4) parseFormat4(sub)
    if (codepoints.size > 0) break
  }
  return codepoints
}

class MockTextSymbol {
  constructor(props = {}) {
    this.type = 'text'
    this.color = props.color ?? null
    this.font = props.font ? { ...props.font } : null
    this.haloColor = props.haloColor ?? null
    this.haloSize = props.haloSize ?? 0
    this.backgroundColor = props.backgroundColor ?? null
    this.xoffset = props.xoffset ?? 0
    this.yoffset = props.yoffset ?? 0
  }
  clone() {
    return new MockTextSymbol({
      color: this.color,
      font: { ...this.font },
      haloColor: this.haloColor,
      haloSize: this.haloSize,
      backgroundColor: this.backgroundColor,
      xoffset: this.xoffset,
      yoffset: this.yoffset,
    })
  }
}

class MockTextSymbol3DLayer {
  constructor(props = {}) {
    this.type = 'text-3d'
    this.font = { ...props.font }
    this.size = props.size
    this.material = props.material
    this.halo = props.halo
    this.background = props.background
  }
}

class MockLabelSymbol3D {
  constructor(props = {}) {
    this.type = 'label-3d'
    this.symbolLayers = props.symbolLayers ?? []
  }
}

class MockLabelClass {
  constructor(props = {}) {
    Object.assign(this, props)
    this.where = props.where ?? ''
    this.minScale = props.minScale ?? 0
    this.maxScale = props.maxScale ?? 0
    this.labelPlacement = props.labelPlacement ?? null
    this.deconflictionStrategy = props.deconflictionStrategy ?? 'static'
  }
  clone() {
    return new MockLabelClass({
      ...this,
      symbol: typeof this.symbol?.clone === 'function' ? this.symbol.clone() : this.symbol,
      labelExpressionInfo: this.labelExpressionInfo ? { ...this.labelExpressionInfo } : undefined,
    })
  }
  toJSON() {
    return {
      type: 'label-class',
      where: this.where,
      labelPlacement: this.labelPlacement,
      symbol: {
        type: 'text',
        font: { ...this.symbol?.font },
        color: this.symbol?.color,
        haloColor: this.symbol?.haloColor,
        haloSize: this.symbol?.haloSize,
        xoffset: this.symbol?.xoffset,
        yoffset: this.symbol?.yoffset,
      },
    }
  }
}

const mockArcgis = {
  TextSymbol: MockTextSymbol,
  TextSymbol3DLayer: MockTextSymbol3DLayer,
  LabelSymbol3D: MockLabelSymbol3D,
  LabelClass: MockLabelClass,
  has: {
    flags: {},
    add(name, value) { this.flags[name] = value },
  },
}

const fontStackFileName = (family, weight, style) => {
  const base = family.toLowerCase().split(' ').join('-')
  const w = weight === 'bold' ? '-bold' : ''
  const s = style === 'italic' ? '-italic' : ''
  return `${base}${w || s ? `${w}${s}` : '-regular'}.woff2`
}

try {
  const mod = await import(pathToFileURL(outFile).href)
  const {
    resolve2DLabelFont,
    buildLabelSymbol,
    applyLabeling,
    createLabelStyle,
    normalizeLabeling,
    configureArcgis,
    fontLabelOf,
    OFFLINE_WOFF2_FONTS,
  } = mod

  // 1. 全部下拉框选项：2D 保留所选字族/字重/斜体（不再硬编码 Arial Unicode MS / normal）。
  for (const [family, weight, style] of FONT_OPTIONS) {
    const resolved = resolve2DLabelFont({ fontFamily: family, fontWeight: weight, fontStyle: style })
    assert.equal(resolved.family, family, `2D family should stay ${family}`)
    assert.equal(resolved.weight, weight, `2D weight should stay ${weight} for ${family}`)
    if (style === 'italic') {
      assert.equal(resolved.style, 'italic', 'Times New Roman Italic must keep italic in 2D')
    }
  }

  // 2. 能力表：宋体误用 SimSun-ExtB 的粗体已停用；Noto Serif 等未合并 CJK 的小字体已从 2D 表移除。
  assert.equal(OFFLINE_WOFF2_FONTS.simsun.bold, false, 'SimSun has no native bold face; bold must converge to regular')
  assert.equal(OFFLINE_WOFF2_FONTS.arial.italic, true, 'Arial italic woff2 exists and must be supported')
  assert.equal(OFFLINE_WOFF2_FONTS['courier new'].italic, true, 'Courier New italic woff2 exists and must be supported')
  assert.equal(OFFLINE_WOFF2_FONTS['times new roman'].italic, true)
  for (const removed of ['noto serif', 'ubuntu mono', 'cabin sketch', 'redressed']) {
    assert.equal(OFFLINE_WOFF2_FONTS[removed], undefined, `${removed} lacks merged CJK glyphs and must not be a 2D font entry`)
  }

  // 3. 不支持/未合并组合的收敛与未知字族回退。
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'SimSun', fontWeight: 'bold', fontStyle: 'normal' }),
    { family: 'SimSun', weight: 'normal', style: 'normal' },
    'SimSun bold must converge to regular (avoid SimSun-ExtB tofu)',
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'SimSun', fontWeight: 'bold', fontStyle: 'italic' }),
    { family: 'SimSun', weight: 'normal', style: 'normal' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'SimSun', fontWeight: 'normal', fontStyle: 'italic' }),
    { family: 'SimSun', weight: 'normal', style: 'normal' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'SimHei', fontWeight: 'bold', fontStyle: 'normal' }),
    { family: 'SimHei', weight: 'normal', style: 'normal' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'KaiTi', fontWeight: 'bold', fontStyle: 'normal' }),
    { family: 'KaiTi', weight: 'normal', style: 'normal' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'Microsoft YaHei', fontWeight: 'normal', fontStyle: 'italic' }),
    { family: 'Microsoft YaHei', weight: 'normal', style: 'normal' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'Times New Roman', fontWeight: 'normal', fontStyle: 'italic' }),
    { family: 'Times New Roman', weight: 'normal', style: 'italic' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'Times New Roman', fontWeight: 'bold', fontStyle: 'italic' }),
    { family: 'Times New Roman', weight: 'bold', style: 'italic' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'Arial', fontWeight: 'normal', fontStyle: 'italic' }),
    { family: 'Arial', weight: 'normal', style: 'italic' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'Arial', fontWeight: 'bold', fontStyle: 'italic' }),
    { family: 'Arial', weight: 'bold', style: 'italic' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'Courier New', fontWeight: 'normal', fontStyle: 'italic' }),
    { family: 'Courier New', weight: 'normal', style: 'italic' },
  )
  assert.deepEqual(
    resolve2DLabelFont({ fontFamily: 'Courier New', fontWeight: 'bold', fontStyle: 'italic' }),
    { family: 'Courier New', weight: 'bold', style: 'italic' },
  )
  for (const fallbackFamily of ['Noto Serif', 'Ubuntu Mono', 'Cabin Sketch', 'Redressed', 'Comic Sans MS', '']) {
    assert.deepEqual(
      resolve2DLabelFont({ fontFamily: fallbackFamily, fontWeight: 'normal', fontStyle: 'normal' }),
      { family: 'Arial Unicode MS', weight: 'normal', style: 'normal' },
      `${fallbackFamily || '(empty)'} should fall back to Arial Unicode MS`,
    )
    assert.deepEqual(
      resolve2DLabelFont({ fontFamily: fallbackFamily, fontWeight: 'bold', fontStyle: 'italic' }),
      { family: 'Arial Unicode MS', weight: 'bold', style: 'normal' },
      `${fallbackFamily || '(empty)'} bold+italic should fall back to Arial Unicode MS bold regular`,
    )
  }

  // 4. 下拉框显示标签：bold + italic 组合必须同时显示 Bold 与 Italic。
  assert.equal(fontLabelOf('Times New Roman|bold|italic'), 'Times New Roman Bold Italic')
  assert.equal(fontLabelOf('Arial|normal|italic'), 'Arial Italic')
  assert.equal(fontLabelOf('Arial|bold|italic'), 'Arial Bold Italic')
  assert.equal(fontLabelOf('Courier New|normal|italic'), 'Courier New Italic')
  assert.equal(fontLabelOf('SimSun|normal|normal'), '宋体 Regular')
  assert.equal(fontLabelOf('Comic Sans MS|bold|italic'), 'Comic Sans MS Bold Italic')

  // 5. buildLabelSymbol 2D：使用 arcgis.TextSymbol，font 字段按解析结果构造，halo/offset/背景保留。
  const italicStyle = { ...createLabelStyle(), fontFamily: 'Times New Roman', fontStyle: 'italic', fontSize: 18, offsetX: 4, offsetY: -3 }
  const textSym = buildLabelSymbol(mockArcgis, italicStyle, false)
  assert.equal(textSym.type, 'text')
  assert.deepEqual(textSym.font, { family: 'Times New Roman', weight: 'normal', style: 'italic', size: 18 })
  assert.equal(textSym.xoffset, 4)
  assert.equal(textSym.yoffset, -3)

  const simsunBoldStyle = { ...createLabelStyle(), fontFamily: 'SimSun', fontWeight: 'bold' }
  const simsunBoldSym = buildLabelSymbol(mockArcgis, simsunBoldStyle, false)
  assert.deepEqual(simsunBoldSym.font, { family: 'SimSun', weight: 'normal', style: 'normal', size: createLabelStyle().fontSize })

  const arialItalicSym = buildLabelSymbol(mockArcgis, { ...createLabelStyle(), fontFamily: 'Arial', fontStyle: 'italic' }, false)
  assert.deepEqual(arialItalicSym.font, { family: 'Arial', weight: 'normal', style: 'italic', size: createLabelStyle().fontSize })

  // 6. buildLabelSymbol 3D：所有下拉框字族原样传给 TextSymbol3DLayer，字重与斜体保留。
  for (const [family, weight, style] of FONT_OPTIONS) {
    const s3 = { ...createLabelStyle(), fontFamily: family, fontWeight: weight, fontStyle: style }
    const sym3 = buildLabelSymbol(mockArcgis, s3, true)
    assert.equal(sym3.type, 'label-3d')
    const font3 = sym3.symbolLayers[0].font
    assert.equal(font3.family, family, `3D family should be ${family}`)
    assert.equal(font3.weight, weight, `3D weight should be ${weight}`)
    assert.equal(font3.style, style, `3D style should be ${style}`)
  }

  // 7. applyLabeling 生成全新 LabelClass 数组，支持即时替换 labelClass 引用触发 SDK 刷新；
  //    几何未知 -> 已知回填 placement 的 clone 保留字体；模拟面伴随层 clone 也保留字体。
  const layer = {
    labelingInfo: [],
    labelsVisible: false,
    geometryType: '',
    when: () => Promise.resolve(),
  }
  const labelingSpec = normalizeLabeling({
    enabled: true,
    classes: [{ id: 'lc1', name: '中文标注', field: 'name', style: { ...createLabelStyle(), fontFamily: 'Microsoft YaHei', fontWeight: 'bold' } }],
  })
  applyLabeling(mockArcgis, layer, labelingSpec, { scene: false })
  assert.equal(layer.labelingInfo.length, 1)
  assert.equal(layer.labelsVisible, true)
  assert.equal(layer.labelingInfo[0].symbol.font.family, 'Microsoft YaHei')
  assert.equal(layer.labelingInfo[0].symbol.font.weight, 'bold')
  assert.equal(layer.__dshLabelSpecEnabled, true)
  assert.equal(mockArcgis.has.flags['esri-2d-force-complex-shaping'], true)

  const companionClone = layer.labelingInfo[0].clone()
  companionClone.labelPlacement = 'center-center'
  assert.equal(companionClone.symbol.font.family, 'Microsoft YaHei')
  assert.equal(companionClone.symbol.font.weight, 'bold')
  const roundTrip = new MockLabelClass(MockLabelClass.prototype.toJSON.call(layer.labelingInfo[0]))
  assert.equal(roundTrip.symbol.font.family, 'Microsoft YaHei')

  // 8. configureArcgis 设置离线 fontsUrl 并开启复杂塑形 flag。
  const hasCalls = []
  const cfgMod = {
    esriConfig: { assetsPath: '', fontsUrl: '' },
    has: { add: (...args) => hasCalls.push(args) },
  }
  configureArcgis(cfgMod, { assetsBase: '/dsh-geo/assets/', fontsBase: '/dsh-geo/fonts/', vendorBase: '/dsh-geo/vendor' })
  assert.equal(cfgMod.esriConfig.fontsUrl, '/dsh-geo/fonts')
  assert.ok(hasCalls.some(args => args[0] === 'esri-2d-force-complex-shaping' && args[1] === true))

  // 9. 可达 woff2 文件清单：能力表全部 family × weight × style + Arial Unicode MS 回退。
  const reachableFiles = new Set()
  for (const entry of Object.values(OFFLINE_WOFF2_FONTS)) {
    for (const weight of ['normal', 'bold']) {
      for (const style of ['normal', 'italic']) {
        const r = resolve2DLabelFont({ fontFamily: entry.family, fontWeight: weight, fontStyle: style })
        reachableFiles.add(fontStackFileName(r.family, r.weight, r.style))
      }
    }
  }
  reachableFiles.add('arial-unicode-ms-regular.woff2')
  reachableFiles.add('arial-unicode-ms-bold.woff2')
  // 关键补齐项（此前遗漏 / 新增斜体与粗斜体）。
  for (const expectedFile of [
    'simsun-regular.woff2', 'dengxian-bold.woff2',
    'arial-italic.woff2', 'arial-bold-italic.woff2',
    'courier-new-italic.woff2', 'courier-new-bold-italic.woff2',
    'times-new-roman-italic.woff2', 'times-new-roman-bold-italic.woff2',
    'arial-unicode-ms-regular.woff2', 'arial-unicode-ms-bold.woff2',
  ]) {
    assert.ok(reachableFiles.has(expectedFile), `${expectedFile} should be reachable from capability table`)
  }
  assert.ok(!reachableFiles.has('simsun-bold.woff2'), 'simsun-bold must not be requested (SimSun-ExtB tofu risk)')
  for (const removedFile of ['noto-serif-regular.woff2', 'ubuntu-mono-regular.woff2', 'cabin-sketch-regular.woff2', 'redressed-regular.woff2']) {
    assert.ok(!reachableFiles.has(removedFile), `${removedFile} must not be reachable in 2D`)
  }

  // 10. 若字体文件存在则做二进制内容校验（wOF2 魔数 + cmap 常用汉字）；不存在则明确 skip 并保持通过。
  let dirExists = true
  try {
    await fs.access(WOFF2_DIR)
  } catch {
    dirExists = false
  }
  const missingFiles = []
  let verifiedFiles = 0
  if (!dirExists) {
    for (const name of reachableFiles) missingFiles.push(name)
  } else {
    for (const name of [...reachableFiles].sort()) {
      const filePath = path.join(WOFF2_DIR, name)
      let buf
      try {
        buf = await fs.readFile(filePath)
      } catch {
        missingFiles.push(name)
        continue
      }
      assert.ok(buf.length > 1000, `${name} should be non-empty woff2`)
      const cmap = parseWoff2CmapCodepoints(buf)
      assert.ok(cmap.size > 1000, `${name} cmap unexpectedly small (${cmap.size})`)
      const missingHanzi = [...REQUIRED_HANZI].filter(ch => !cmap.has(ch.codePointAt(0)))
      assert.deepEqual(missingHanzi, [], `${name} cmap must include common hanzi 西围幼儿园北京…`)
      assert.ok(cmap.has(0x41), `${name} cmap must include Latin 'A'`)
      // 生成字体应保持 GB2312 子集体积；Arial Unicode MS 为 Esri 原始全量字体不在此限制。
      if (!name.startsWith('arial-unicode-ms')) {
        assert.ok(buf.length < 4 * 1024 * 1024, `${name} should stay a subsetted woff2 (< 4MB), got ${buf.length} bytes`)
      }
      verifiedFiles++
    }
    // 错误生成历史遗留：如果 simsun-bold.woff2 仍存在，其 cmap 必须包含常用汉字（旧 SimSun-ExtB 会失败）。
    try {
      const legacy = await fs.readFile(path.join(WOFF2_DIR, 'simsun-bold.woff2'))
      const cmap = parseWoff2CmapCodepoints(legacy)
      const missing = [...REQUIRED_HANZI].filter(ch => !cmap.has(ch.codePointAt(0)))
      assert.deepEqual(missing, [], 'simsun-bold.woff2 exists but lacks common hanzi (SimSun-ExtB); delete this broken file')
    } catch (error) {
      if (error && error.code !== 'ENOENT') throw error
    }
  }

  if (missingFiles.length > 0) {
    console.log(
      `[label-font] skip ${missingFiles.length}/${reachableFiles.size} 个离线 woff2 内容校验（目录缺少字体文件，` +
        'fresh clone 未运行 python scripts/build-label-woff2.py / npm run build 时属正常，不阻断单测）',
    )
  }
  console.log(
    `label-font unit tests passed (${FONT_OPTIONS.length} dropdown options, ${reachableFiles.size} reachable woff2: ` +
      `verified ${verifiedFiles}, skipped ${missingFiles.length})`,
  )
} finally {
  await fs.rm(outFile, { force: true }).catch(() => {})
}
