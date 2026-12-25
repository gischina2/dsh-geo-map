/** 智能制图分级数契约（client / host 共用纯常量，不依赖 DOM 或 ArcGIS）。 */
export const MIN_CLASSES = 1
export const MAX_CLASSES = 10
export const DEFAULT_CLASSES = 5

/** 支持的中间断点取整步长（0 表示不取整）。 */
export const ROUND_CLASS_STEPS = [0, 10000000, 1000000, 100000, 10000, 1000, 100, 10, 1, 0.1, 0.01] as const
