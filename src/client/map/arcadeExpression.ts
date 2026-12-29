/**
 * Arcade 表达式辅助：字段/函数片段库、示例生成器与基于 SDK 真实 Arcade 执行器的样本编译求值冒烟。
 * 通过依赖注入 arcadeApi（含 createArcadeProfile / createArcadeExecutor），不硬编码 import，便于 Node 单测与按需加载。
 */

export interface ArcadeApiLike {
  createArcadeProfile(profile?: string): any
  createArcadeExecutor(script: string, profile?: any): Promise<any>
}

export const COMMON_ARCADE_FUNCTIONS: Array<{ name: string; label: string; snippet: string; description: string }> = [
  { name: 'Round', label: 'Round（四舍五入）', snippet: 'Round($feature.', description: 'Round(数值, 小数位数)，如 Round($feature.A, 1)' },
  { name: 'IIf', label: 'IIf（条件判断）', snippet: 'IIf($feature.', description: 'IIf(条件, 真值结果, 假值结果)' },
  { name: 'Concatenate', label: 'Concatenate（字符串拼接）', snippet: 'Concatenate(', description: 'Concatenate(文本1, 文本2, …)' },
  { name: 'DateDiff', label: 'DateDiff（日期差）', snippet: 'DateDiff(', description: 'DateDiff(日期1, 日期2, "days") 计算天数差' },
  { name: 'Abs', label: 'Abs（绝对值）', snippet: 'Abs($feature.', description: 'Abs(数值) 返回绝对值' },
]

export type ArcadeExampleKind = 'ratio' | 'percent' | 'compare'

export function buildExampleExpression(kind: ArcadeExampleKind, fieldA: string, fieldB: string): string {
  const a = `$feature.${fieldA || 'A'}`
  const b = `$feature.${fieldB || 'B'}`
  if (kind === 'ratio') return `${a} / ${b}`
  if (kind === 'percent') return `(${a} * 100) / (${a} + ${b})`
  return `((${a} - ${b}) * 100) / (${a} + ${b})`
}

export const ARCADE_EXAMPLES: Array<{ kind: ArcadeExampleKind; label: string; formula: string }> = [
  { kind: 'ratio', label: 'A / B（两字段比值）', formula: 'A / B' },
  { kind: 'percent', label: 'A×100/(A+B)（占比百分比）', formula: 'A*100/(A+B)' },
  { kind: 'compare', label: '比较 A 与 B（相对差百分比）', formula: '(A-B)*100/(A+B)' },
]

export function fieldVariableName(name: string): string {
  return `$feature.${name}`
}

function cleanArcadeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/\s+/g, ' ').slice(0, 240)
}

/** 每个 ArcadeApi 实例的编译执行器缓存（LRU，最多 32 条），避免重复求值时反复编译同一脚本。 */
const EXECUTOR_CACHE_LIMIT = 32
const executorCaches = new WeakMap<ArcadeApiLike, Map<string, Promise<any>>>()
const profileCaches = new WeakMap<ArcadeApiLike, { profile: any }>()

function profileForApi(arcadeApi: ArcadeApiLike): any {
  const cached = profileCaches.get(arcadeApi)
  if (cached) return cached.profile
  let profile: any
  try {
    profile = arcadeApi.createArcadeProfile('visualization')
  } catch {
    profile = undefined
  }
  profileCaches.set(arcadeApi, { profile })
  return profile
}

/** 按脚本字符串缓存编译后的 executor Promise（编译失败不写入缓存，允许用户修正后重试）。 */
export function getCachedArcadeExecutor(arcadeApi: ArcadeApiLike, script: string, profile?: any): Promise<any> {
  let cache = executorCaches.get(arcadeApi)
  if (!cache) {
    cache = new Map()
    executorCaches.set(arcadeApi, cache)
  }
  const existing = cache.get(script)
  if (existing) {
    // 命中后移到队尾，保持 LRU 顺序。
    cache.delete(script)
    cache.set(script, existing)
    return existing
  }
  const pending = (async () => arcadeApi.createArcadeExecutor(script, profile))()
  cache.set(script, pending)
  pending.catch(() => {
    if (cache.get(script) === pending) cache.delete(script)
  })
  while (cache.size > EXECUTOR_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
  return pending
}

/** 仅供测试清理编译缓存使用。 */
export function clearArcadeExecutorCache(arcadeApi?: ArcadeApiLike): void {
  if (arcadeApi) {
    executorCaches.delete(arcadeApi)
    profileCaches.delete(arcadeApi)
  }
}

function toFiniteNums(values: unknown[]): number[] {
  return values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
}

export interface ArcadeSampleResult {
  values: unknown[]
  featureCount: number
  numeric: NumericSummary | null
}

export interface NumericSummary {
  min: number
  max: number
  mean: number
}

export function numericSummaryOf(values: unknown[]): NumericSummary | null {
  const nums = toFiniteNums(values)
  if (!nums.length) return null
  const min = Math.min(...nums)
  const max = Math.max(...nums)
  const mean = nums.reduce((s, v) => s + v, 0) / nums.length
  return { min, max, mean }
}

/**
 * 编译表达式并对图层样本真实求值：
 * - 使用 createArcadeProfile('visualization') 与 await createArcadeExecutor（编译失败会 reject，这里捕获后转为中文可读错误）；
 * - 对 queryFeatures 返回的最多 num 条要素逐条执行 executeAsync / execute，跳过运行时报错行并记录首个错误；
 * - 全部行执行失败时抛错（如字段不存在、类型不匹配），保证测试与制图不会把垃圾样本写入渲染器。
 */
export async function sampleArcadeExpressionValues(
  layer: any,
  expression: string,
  arcadeApi?: ArcadeApiLike | null,
  options?: { num?: number },
): Promise<ArcadeSampleResult> {
  const script = (expression ?? '').trim()
  if (!script) throw new Error('Arcade 表达式不能为空')
  if (!layer || typeof layer.queryFeatures !== 'function') throw new Error('当前图层不支持要素查询，无法求值表达式')
  if (!arcadeApi || typeof arcadeApi.createArcadeExecutor !== 'function') {
    throw new Error('Arcade 运行时尚未就绪（arcade 模块未加载），请稍后重试')
  }
  const limit = options?.num && options.num > 0 ? Math.min(10000, Math.floor(options.num)) : 10000

  const profile = profileForApi(arcadeApi)

  let executor: any
  try {
    executor = await getCachedArcadeExecutor(arcadeApi, script, profile)
  } catch (err) {
    throw new Error(`表达式语法编译失败：${cleanArcadeError(err)}`)
  }

  const result = await layer.queryFeatures({
    where: '1=1',
    outFields: ['*'],
    returnGeometry: false,
    num: limit,
  })
  const features: any[] = Array.isArray(result?.features) ? result.features.slice(0, limit) : []
  if (features.length === 0) throw new Error('图层查询返回 0 条样本要素，无法测试表达式取值')

  const values: unknown[] = []
  let firstRunError = ''
  for (const feature of features) {
    try {
      const out = executor.executeAsync
        ? await executor.executeAsync({ $feature: feature })
        : executor.execute({ $feature: feature })
      values.push(out)
    } catch (err) {
      values.push(null)
      if (!firstRunError) firstRunError = cleanArcadeError(err)
    }
  }

  const nonNull = values.filter(v => v !== null && v !== undefined && v !== '')
  if (nonNull.length === 0) {
    throw new Error(`表达式在所有样本上均无法得到有效值${firstRunError ? `：${firstRunError}` : '（请检查字段名与运算类型）'}`)
  }
  return { values, featureCount: features.length, numeric: numericSummaryOf(values) }
}

export type ArcadeTestResult =
  | { ok: true; sampled: number; valid: number; min?: number; max?: number; mean?: number; preview: unknown[]; samples: unknown[] }
  | { ok: false; error: string }

/** 供「测试」按钮调用的不抛错包装：返回结构化成功/失败结果与实测样本（供直方图/断点复用缓存）。 */
export async function testArcadeExpression(
  layer: any,
  expression: string,
  arcadeApi?: ArcadeApiLike | null,
  options?: { num?: number },
): Promise<ArcadeTestResult> {
  try {
    const res = await sampleArcadeExpressionValues(layer, expression, arcadeApi, options ?? { num: 10000 })
    const valid = res.values.filter(v => v !== null && v !== undefined && v !== '').length
    return {
      ok: true,
      sampled: res.featureCount,
      valid,
      ...(res.numeric ? { min: res.numeric.min, max: res.numeric.max, mean: Number(res.numeric.mean.toFixed(4)) } : {}),
      preview: res.values.filter(v => v !== null && v !== undefined).slice(0, 6),
      samples: res.values,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
