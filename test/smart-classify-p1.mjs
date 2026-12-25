import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = Date.now()
const outFile = path.join(os.tmpdir(), `dsh-p1-classify-${stamp}.mjs`)
const entryFile = path.join(os.tmpdir(), `dsh-p1-classify-entry-${stamp}.ts`)
const posix = p => p.replace(/\\/g, '/')
fs.writeFileSync(entryFile, [
  `export * as line from '${posix(path.join(root, 'src/client/map/lineSmartStyle.ts'))}'`,
  `export * as smart from '${posix(path.join(root, 'src/client/map/smartApply.ts'))}'`,
  `export * as cr from '${posix(path.join(root, 'src/client/map/colorRamps.ts'))}'`,
  `export { buildFeatureSmartRenderer } from '${posix(path.join(root, 'src/client/map/featureSmartStyle.ts'))}'`,
  `export { MIN_CLASSES, MAX_CLASSES, DEFAULT_CLASSES } from '${posix(path.join(root, 'src/shared/smartStyleLimits.ts'))}'`,
].join('\n') + '\n')

await build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node18'],
  alias: { '@shared': path.join(root, 'src/shared') },
  logLevel: 'silent',
})

function assertIntervalsValid(breaks, min, max, label) {
  assert.ok(breaks.length >= 1, `${label}: 至少一个区间`)
  assert.equal(breaks[0].min, min, `${label}: 首区间 min 精确`)
  assert.equal(breaks[breaks.length - 1].max, max, `${label}: 末区间 max 精确`)
  for (const b of breaks) {
    assert.ok(Number.isFinite(b.min) && Number.isFinite(b.max), `${label}: 边界有限`)
    assert.ok(b.max > b.min, `${label}: 区间宽度为正 ${JSON.stringify(b)}`)
    assert.ok(b.label.length > 0, `${label}: label 非空`)
  }
  for (let i = 1; i < breaks.length; i++) {
    assert.equal(breaks[i].min, breaks[i - 1].max, `${label}: 相邻边界连续不重叠`)
  }
}

try {
  const { line, smart, cr, buildFeatureSmartRenderer, MIN_CLASSES, MAX_CLASSES, DEFAULT_CLASSES } = await import(pathToFileURL(outFile).href)
  const {
    computeLineBreaks,
    validateManualBreaks,
    clampClasses,
    themeRampPosition,
    themeColorsForBreaks,
    MUTED_THEME_COLOR,
    applyClassBreaksRange,
    ratioValue,
    normalizeRatioSamples,
    smartSampleCacheKey,
  } = line

  // 1. 共享常量与 1..10 收敛
  assert.equal(MIN_CLASSES, 1)
  assert.equal(MAX_CLASSES, 10)
  assert.equal(DEFAULT_CLASSES, 5)
  assert.equal(clampClasses(undefined), 5)
  assert.equal(clampClasses(0), 1)
  assert.equal(clampClasses(-5), 1)
  assert.equal(clampClasses(1), 1)
  assert.equal(clampClasses(10), 10)
  assert.equal(clampClasses(11), 10)
  assert.equal(clampClasses(2.5), 3)

  const vals = Array.from({ length: 101 }, (_, i) => i)
  assert.equal(computeLineBreaks(vals, 1, 'natural-breaks').length, 1)
  assertIntervalsValid(computeLineBreaks(vals, 1, 'equal-interval'), 0, 100, 'classes=1')
  assert.equal(computeLineBreaks(vals, 10, 'equal-interval').length, 10)

  // 2. 标准差方法：对称断点、越界剔除、安全兜底
  const stdBreaks = computeLineBreaks(vals, 5, 'std-dev', { stdDevMultiplier: 0.5 })
  assertIntervalsValid(stdBreaks, 0, 100, 'std-dev 0.5')
  const stdCuts = stdBreaks.slice(0, -1).map(b => b.max)
  assert.ok(stdCuts.length >= 2, 'std-dev 0.5 应产生多个内部断点')
  for (let i = 0; i < Math.floor(stdCuts.length / 2); i++) {
    const a = stdCuts[i]
    const b = stdCuts[stdCuts.length - 1 - i]
    assert.ok(Math.abs(a + b - 2 * 50) < 1e-8, `std-dev 对称断点 ${a} / ${b}`)
  }
  assert.ok(stdCuts.every(c => c > 0 && c < 100), '剔除样本范围外断点')
  const skewStd = computeLineBreaks([0, 0.1, 0.2, 0.3, 10000], 5, 'std-dev', { stdDevMultiplier: 2 })
  assertIntervalsValid(skewStd, 0, 10000, 'std-dev 极偏态兜底')

  // 3. 手动断点：合法、含首尾端点、乱序/NaN/超界回退
  assert.equal(validateManualBreaks([20, 50, 80], 0, 100), null)
  assert.equal(validateManualBreaks([0, 20, 50, 100], 0, 100), null)
  assert.ok(validateManualBreaks([50, 20], 0, 100))
  assert.ok(validateManualBreaks([20, Number.NaN], 0, 100))
  assert.ok(validateManualBreaks([120], 0, 100))
  assert.ok(validateManualBreaks([], 0, 100))
  const manualBreaks = computeLineBreaks(vals, 5, 'manual', { manualBreaks: [20, 50, 80] })
  assert.equal(manualBreaks.length, 4)
  assert.deepEqual(manualBreaks.map(b => [b.min, b.max]), [[0, 20], [20, 50], [50, 80], [80, 100]])
  const manualWithEnds = computeLineBreaks(vals, 5, 'manual', { manualBreaks: [0, 25, 75, 100] })
  assert.deepEqual(manualWithEnds.map(b => [b.min, b.max]), [[0, 25], [25, 75], [75, 100]])
  const invalidManual = computeLineBreaks(vals, 4, 'manual', { manualBreaks: [60, 30] })
  assertIntervalsValid(invalidManual, 0, 100, 'manual 非法安全回退')
  assert.equal(invalidManual.length, 4, '非法 manualBreaks 回退等间隔 classes=4')
  const nanManual = computeLineBreaks(vals, 4, 'manual', [10, Number.NaN])
  assertIntervalsValid(nanManual, 0, 100, 'manual NaN 安全回退')

  // 4. roundClasses 中间断点取整与去重，首尾 min/max 精确
  const rounded = computeLineBreaks([0, 1000], 4, 'equal-interval', { roundClasses: 300 })
  assert.deepEqual(rounded.map(b => b.min), [0, 300, 600, 900])
  assert.deepEqual(rounded.map(b => b.max), [300, 600, 900, 1000])
  const dedupRounded = computeLineBreaks([0, 1000], 5, 'equal-interval', { roundClasses: 1000 })
  assertIntervalsValid(dedupRounded, 0, 1000, 'roundClasses 全部去重后合法兜底')
  assert.ok(rounded.every(b => b.label.includes(line.formatBreakNumber(b.min)) && b.label.includes(line.formatBreakNumber(b.max))))

  // 5. 6 主题与 reverseRamp 纯位置/颜色特征
  assert.equal(themeRampPosition(0.2, 'above-below', 0.2).position, 0.5, '非对称 anchor 处色带位置精确落 0.5')
  const belowStep = 0.5 - themeRampPosition(0.1, 'above-below', 0.2).position
  const aboveStep = themeRampPosition(0.3, 'above-below', 0.2).position - 0.5
  assert.ok(belowStep > aboveStep * 3, '非对称 anchor 两侧等距映射斜率不同（anchor 0.2 下方更陡）')

  const seqNormal = line.rampColorsForParams({ rampId: 'blue', theme: 'high-to-low' }, 5)
  const seqReversed = line.rampColorsForParams({ rampId: 'blue', theme: 'high-to-low', reverseRamp: true }, 5)
  assert.equal(seqReversed[0], seqNormal[4], 'reverseRamp 后首色与末色互换')
  assert.equal(seqReversed[4], seqNormal[0])

  const testBreaks = [{ min: 0, max: 20 }, { min: 20, max: 45 }, { min: 45, max: 55 }, { min: 55, max: 80 }, { min: 80, max: 100 }]
  const themeDomain = { min: 0, max: 100, mean: 50, stdDev: 20 }
  const aboveColors = themeColorsForBreaks(testBreaks, { theme: 'above', themeAnchor: 50, rampId: 'blue' }, themeDomain)
  assert.equal(aboveColors[0], MUTED_THEME_COLOR, 'above 低于 anchor 区间浅灰弱化')
  assert.equal(aboveColors[1], MUTED_THEME_COLOR)
  assert.notEqual(aboveColors[4], MUTED_THEME_COLOR, 'above 高于 anchor 区间用色带强调')
  const belowColors = themeColorsForBreaks(testBreaks, { theme: 'below', themeAnchor: 50 }, themeDomain)
  assert.equal(belowColors[4], MUTED_THEME_COLOR, 'below 高于 anchor 区间浅灰弱化')
  assert.notEqual(belowColors[0], MUTED_THEME_COLOR)
  const centerColors = themeColorsForBreaks(testBreaks, { theme: 'center', themeAnchor: 50, themeBandWidth: 10 }, themeDomain)
  assert.equal(centerColors[0], MUTED_THEME_COLOR, 'center 两侧淡化')
  assert.notEqual(centerColors[2], MUTED_THEME_COLOR, 'center 半宽内高亮')
  const extremeColors = themeColorsForBreaks(testBreaks, { theme: 'extreme' }, themeDomain)
  assert.notEqual(extremeColors[0], extremeColors[2], 'extreme 两端与中间颜色不同')
  assert.notEqual(extremeColors[4], extremeColors[2], 'extreme 两端极值强调')
  const abNormal = themeColorsForBreaks(testBreaks, { theme: 'above-below' }, themeDomain)
  const abFlip = themeColorsForBreaks(testBreaks, { theme: 'above-below', reverseRamp: true }, themeDomain)
  assert.notDeepEqual(abFlip, abNormal, '任意主题支持 reverseRamp')

  // 旧 theme 值兼容与精确输出
  assert.equal(line.rampColorsForParams({ rampId: 'teal', theme: 'low-to-high' }, 4)[0], '#134e4a')
  assert.deepEqual(line.rampColorsForParams({ theme: 'diverging' }, 5), line.DIVERGING_RAMP_COLORS)

  // 6. 划分依据归一化纯函数与缓存 key 隔离、工具抽样比值
  assert.equal(ratioValue(100, 4), 25)
  assert.equal(ratioValue(10, 0), null)
  assert.equal(ratioValue(10, Number.NaN), null)
  assert.equal(ratioValue('10', 2), null)
  assert.deepEqual(normalizeRatioSamples([10, 20, 30], [2, 0, Number.NaN]), [5, null, null])
  assert.notEqual(smartSampleCacheKey('L1', 'pop', 'area'), smartSampleCacheKey('L1', 'pop'))
  assert.notEqual(smartSampleCacheKey('L1', 'pop', 'area'), smartSampleCacheKey('L1', 'pop', 'hh'))
  assert.equal(smartSampleCacheKey('L1', 'pop', 'area'), smartSampleCacheKey('L1', 'pop', 'area'))

  const queries = []
  const layer = {
    geometryType: 'polygon',
    fields: [
      { name: 'pop', type: 'double' },
      { name: 'area', type: 'double' },
      { name: 'hh', type: 'double' },
    ],
    load: async () => {},
    queryFeatures: async q => {
      queries.push(q)
      const rows = Array.from({ length: 100 }, (_, i) => ({
        pop: (i + 1) * 10,
        area: 2,
        hh: i + 2 === 3 ? 0 : (i + 2) * 2,
      }))
      return { features: rows.map(r => ({ attributes: Object.fromEntries(q.outFields.map(f => [f, r[f]])) })) }
    },
  }
  const normResult = await smart.computeSmartSpecForLayer(layer, {
    field: 'pop',
    template: 'color',
    normalizationField: 'area',
    method: 'equal-interval',
    classes: 4,
    reverseRamp: true,
    roundClasses: 5,
  })
  assert.deepEqual(queries[0].outFields, ['pop', 'area'])
  assert.equal(normResult.renderer.normalizationField, 'area')
  assert.equal(normResult.renderer.classBreakInfos[0].min, 5, '比值样本最小值 10/2=5')
  assert.equal(normResult.renderer.classBreakInfos.at(-1).max, 500, '比值样本最大值 1000/2=500')
  assert.deepEqual(
    normResult.renderer,
    buildFeatureSmartRenderer('polygon', { field: 'pop', template: 'color', normalizationField: 'area', method: 'equal-interval', classes: 4, reverseRamp: true, roundClasses: 5 }, normResult.rawValues),
    '工具归一化结果与面板 builder 在比值样本上深度一致',
  )
  const norm2 = await smart.computeSmartSpecForLayer(layer, { field: 'pop', template: 'color', normalizationField: 'hh', classes: 5 })
  assert.notEqual(norm2.renderer.classBreakInfos[0].min, normResult.renderer.classBreakInfos[0].min, '切换划分依据后不复用旧样本')

  // 7. 共享纯内核透传全部 P1 参数与直接 builder deepEqual
  for (const method of ['natural-breaks', 'equal-interval', 'quantile', 'std-dev', 'manual']) {
    const p = {
      template: 'color',
      field: 'v',
      method,
      classes: 8,
      manualBreaks: [10, 20, 30, 50, 70],
      roundClasses: method === 'std-dev' ? 0.5 : 0,
      theme: 'above-below',
      themeAnchor: 40,
      rampId: 'rdbu',
      reverseRamp: true,
      normalizationField: 'area',
    }
    const viaKernel = smart.computeSmartSpecFromSample({ geometry: 'line', field: 'v', rawValues: vals, params: p })
    const direct = line.buildLineSmartRenderer(p, vals)
    assert.deepEqual(viaKernel, direct, `内核与线 builder deepEqual (${method})`)
    const viaFeature = smart.computeSmartSpecFromSample({ geometry: 'point', field: 'v', rawValues: vals, params: p })
    const directFeature = buildFeatureSmartRenderer('point', p, vals)
    assert.deepEqual(viaFeature, directFeature, `内核与点 builder deepEqual (${method})`)
  }

  // 8. 直方图区间应用纯函数：单调、不交叉、labels 同步
  const baseSpec = line.buildLineSmartRenderer({ template: 'color', field: 'v', method: 'equal-interval', classes: 5 }, vals)
  const ranged = applyClassBreaksRange(baseSpec, 23, 77)
  assert.equal(ranged.type, 'class-breaks')
  assert.ok(ranged.classBreakInfos[0].min >= 23 && ranged.classBreakInfos.at(-1).max <= 77)
  for (let i = 0; i < ranged.classBreakInfos.length; i++) {
    const info = ranged.classBreakInfos[i]
    assert.ok(info.max > info.min)
    if (i > 0) assert.ok(info.min >= ranged.classBreakInfos[i - 1].max)
    assert.ok(info.label.length > 0)
  }
  assert.deepEqual(applyClassBreaksRange(baseSpec, 50, 40), baseSpec, 'min>=max 原样返回')

  // 9. Round 1 回归：内核完整透传 paletteColors/valueOrder/valueLabels/兜底/hiddenValues，与直接 builder deepEqual
  const cbSafe = cr.getColorRamp('cb-safe')
  const catRaw = ['a', 'b', 'c', 'd', 'a', 'b']
  const fullParams = {
    template: 'unique',
    field: 'kind',
    paletteId: cbSafe.id,
    paletteColors: cbSafe.colors,
    valueColors: { d: '#123456' },
    valueOrder: ['c', 'b', 'a'],
    valueLabels: { a: '甲标签', b: '乙标签' },
    hiddenValues: { 'b': true }, // 字符串 b 的 uniqueValueKey 是 '"b"'，这里用合法 JSON key 单独验证
  }
  const cleanFullParams = {
    ...fullParams,
    hiddenValues: { [JSON.stringify('b')]: true },
    showDefault: true,
    defaultColor: '#333333',
    defaultLabel: '未匹配',
    defaultOpacity: 0.4,
    includeDefaultInLegend: false,
  }
  delete cleanFullParams.valueColors
  const uvViaKernel = smart.computeSmartSpecFromSample({ geometry: 'line', field: 'kind', rawValues: catRaw, params: cleanFullParams })
  assert.deepEqual(uvViaKernel, line.buildLineSmartRenderer(cleanFullParams, catRaw, undefined, undefined), '唯一值完整 P1 参数内核与线 builder deepEqual')
  assert.equal(uvViaKernel.values[0].color, cbSafe.colors[0], '图库 cb-safe 色板首色生效而非退回 smart 色板')
  const uvFeatureViaKernel = smart.computeSmartSpecFromSample({ geometry: 'point', field: 'kind', rawValues: catRaw, params: cleanFullParams })
  assert.deepEqual(uvFeatureViaKernel, buildFeatureSmartRenderer('point', cleanFullParams, catRaw, undefined, undefined), '点 builder 同样完整透传 P1 参数')

  // 10. Round 1 回归：computeSmartSpecForLayer 对 manualBreaks 越界抛错（与面板 validateManualBreaks 口径一致），合法端点不误拒
  const manualLayer = {
    geometryType: 'polyline',
    fields: [{ name: 'v', type: 'double' }],
    load: async () => {},
    queryFeatures: async q => ({
      features: [0, 20, 40, 60, 80, 100].map(v => ({ attributes: { v } })),
    }),
  }
  await assert.rejects(
    smart.computeSmartSpecForLayer(manualLayer, { field: 'v', method: 'manual', manualBreaks: [-5, 20] }),
    /手动断点非法/,
    '工具层 manualBreaks 低于样本 min 抛错不覆盖原样式',
  )
  await assert.rejects(
    smart.computeSmartSpecForLayer(manualLayer, { field: 'v', method: 'manual', manualBreaks: [10, 500] }),
    /手动断点非法/,
    '工具层 manualBreaks 超出样本 max 抛错',
  )
  const okManual = await smart.computeSmartSpecForLayer(manualLayer, { field: 'v', method: 'manual', manualBreaks: [0, 20, 50, 100], classes: 5 })
  assert.equal(okManual.renderer.type, 'class-breaks')
  assert.deepEqual(okManual.renderer.classBreakInfos.map(b => [b.min, b.max]), [[0, 20], [20, 50], [50, 100]])
  assert.ok(cr.getColorRamp('rdbu'))
  console.log('SMART CLASSIFY P1 TEST PASSED')
} finally {
  fs.rmSync(outFile, { force: true })
  fs.rmSync(entryFile, { force: true })
}
