/**
 * Generate the self-authored CIM symbol library (no Esri/GeoScene copyrighted assets).
 *
 * Output (all local, served from `${assetsBase}/symbols/`):
 *   public/assets/symbols/manifest.json
 *   public/assets/symbols/cim/{point|line|polygon}/{id}.json
 *
 * Every symbol is a plain CIM definition consumed at runtime by
 * `CIMSymbol.fromJSON()`. Geometry is authored here from scratch — basic shapes,
 * line styles, hatch / fill patterns and landscape markers modeled after the
 * "符号样式" gallery layout.
 *
 * Brand color: #0f766e (project primary) = [15, 118, 110, 255].
 */
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const symbolsDir = path.join(root, 'public/assets/symbols')
const cimDir = path.join(symbolsDir, 'cim')

const COLOR = [15, 118, 110, 255] // #0f766e
const STROKE = [15, 118, 110, 255]

const rgba = (alpha) => [15, 118, 110, alpha]

/* ------------------------------------------------------------------ */
/* Shared CIM building blocks                                           */
/* ------------------------------------------------------------------ */

const solidFill = (color = COLOR) => ({ type: 'CIMSolidFill', enable: true, color })

const solidStroke = (width = 1, extra = {}) => ({
  type: 'CIMSolidStroke',
  enable: true,
  width,
  color: STROKE,
  capStyle: 'Round',
  joinStyle: 'Round',
  ...extra,
})

const dashEffect = (dashTemplate) => ({
  type: 'CIMGeometricEffectDashes',
  dashTemplate,
  lineDashEnding: 'NoConstraint',
})

/* ------------------------------------------------------------------ */
/* Point symbols (10x10 frame, CIMPointSymbol)                          */
/* ------------------------------------------------------------------ */

function pointSymbol(rings, { size = 13, stroke = true, strokeWidth = 0.5 } = {}) {
  return {
    type: 'CIMPointSymbol',
    symbolLayers: [
      {
        type: 'CIMVectorMarker',
        enable: true,
        size,
        anchorPoint: { x: 0, y: 0, unit: 'Points' },
        anchorPointUnits: 'Relative',
        dominantSizeAxis3D: 'Y',
        billboardMode3D: 'FaceNearPlane',
        frame: { xmin: 0, ymin: 0, xmax: 10, ymax: 10 },
        markerGraphics: [
          {
            type: 'CIMMarkerGraphic',
            geometry: { rings },
            symbol: {
              type: 'CIMPolygonSymbol',
              symbolLayers: stroke
                ? [solidFill(COLOR), { ...solidStroke(strokeWidth) }]
                : [solidFill(COLOR)],
            },
          },
        ],
      },
    ],
  }
}

/* ------------------------------------------------------------------ */
/* Line symbols (CIMLineSymbol)                                         */
/* ------------------------------------------------------------------ */

function lineSymbol({ width = 2, dash } = {}) {
  return {
    type: 'CIMLineSymbol',
    symbolLayers: [solidStroke(width, dash ? { effects: [dashEffect(dash)] } : {})],
  }
}

/* ------------------------------------------------------------------ */
/* Polygon symbols                                                      */
/* ------------------------------------------------------------------ */

/**
 * A polygon symbol with an interior hatch/pattern marker.
 * `paths` are polylines in a 10x10 frame repeated every `stepX/stepY` points.
 */
function hatchSymbol(paths, { stepX = 9, stepY = 9, width = 1, size = 20, randomness = 0, dash } = {}) {
  return {
    type: 'CIMPolygonSymbol',
    symbolLayers: [
      {
        type: 'CIMVectorMarker',
        enable: true,
        size,
        markerPlacement: {
          type: 'CIMMarkerPlacementInsidePolygon',
          gridType: randomness > 0 ? 'Random' : 'Fixed',
          randomness,
          stepX,
          stepY,
          clipping: 'ClipAtBoundary',
          offsetX: 0,
          offsetY: 0,
        },
        frame: { xmin: 0, ymin: 0, xmax: 10, ymax: 10 },
        markerGraphics: [
          {
            type: 'CIMMarkerGraphic',
            geometry: { paths },
            symbol: {
              type: 'CIMLineSymbol',
              symbolLayers: [solidStroke(width, dash ? { effects: [dashEffect(dash)] } : {})],
            },
          },
        ],
      },
    ],
  }
}

/**
 * Polygon Fill symbol, mirroring GeoScene Online's Polygon Fill style set:
 * every symbol is a solid fill colour paired with an outline (stroke) in a
 * distinct colour/opacity — white, dark, light tint or transparent variants.
 * A fill never ships without its border.
 */
function polygonFillSymbol({ fill, stroke = STROKE, strokeWidth = 0.75 }) {
  return {
    type: 'CIMPolygonSymbol',
    symbolLayers: [
      { ...solidStroke(strokeWidth), color: stroke },
      solidFill(fill),
    ],
  }
}

/* Teal tonal palette derived from the brand colour #0f766e */
const FILL = {
  base: [15, 118, 110, 255],
  baseSoft: [120, 190, 184, 255],
  baseTransparent: [15, 118, 110, 128],
  deep: [8, 66, 61, 255],
  darkStroke: [8, 66, 61, 255],
  darkStrokeTransparent: [8, 66, 61, 128],
  lightStroke: [159, 200, 197, 255],
  whiteStroke: [255, 255, 255, 255],
  whiteStrokeTransparent: [255, 255, 255, 128],
}

/**
 * Landscape marker: repeated small vector graphics (trees, hills, grass…)
 * placed inside the polygon with a fixed grid or seeded random distribution.
 */
function landscapeSymbol(markerGraphics, { size = 16, stepX = 28, stepY = 28, random = false, seed = 7 } = {}) {
  return {
    type: 'CIMPolygonSymbol',
    symbolLayers: [
      {
        type: 'CIMVectorMarker',
        enable: true,
        size,
        anchorPointUnits: 'Relative',
        dominantSizeAxis3D: 'Y',
        billboardMode3D: 'FaceNearPlane',
        markerPlacement: {
          type: 'CIMMarkerPlacementInsidePolygon',
          gridType: random ? 'Random' : 'Fixed',
          randomness: random ? 100 : 0,
          ...(random ? { seed } : {}),
          stepX,
          stepY,
          clipping: 'ClipAtBoundary',
          offsetX: 0,
          offsetY: 0,
        },
        frame: { xmin: 0, ymin: 0, xmax: 10, ymax: 10 },
        markerGraphics,
      },
    ],
  }
}

/** Marker graphic filled as a polygon (optionally with a contrasting outline). */
const markerFilled = (rings, color = rgba(230), outline = null) => ({
  type: 'CIMMarkerGraphic',
  geometry: { rings },
  symbol: {
    type: 'CIMPolygonSymbol',
    symbolLayers: [
      ...(outline ? [{ ...solidStroke(outline.width ?? 0.6), color: outline.color }] : []),
      solidFill(color),
    ],
  },
})

/** Marker graphic stroked as polylines. */
const markerStroked = (paths, width = 1.3, color = STROKE) => ({
  type: 'CIMMarkerGraphic',
  geometry: { paths },
  symbol: { type: 'CIMLineSymbol', symbolLayers: [{ ...solidStroke(width), color }] },
})

/* ------------------------------------------------------------------ */
/* Geometry helpers (10x10 frame, authored from scratch)                */
/* ------------------------------------------------------------------ */

const round = (n) => +n.toFixed(2)
const closeRing = (pts) => [...pts, pts[0]]
const rect = (x0, y0, x1, y1) => closeRing([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])

function circleRing(cx, cy, r, steps = 28, clockwise = false) {
  const pts = []
  for (let i = 0; i < steps; i++) {
    const a = ((clockwise ? -1 : 1) * (i / steps)) * Math.PI * 2
    pts.push([round(cx + r * Math.cos(a)), round(cy + r * Math.sin(a))])
  }
  return closeRing(pts)
}

function regularPolygon(n, r, startDeg = -90) {
  const pts = []
  for (let i = 0; i < n; i++) {
    const a = ((startDeg + (360 / n) * i) * Math.PI) / 180
    pts.push([round(5 + r * Math.cos(a)), round(5 + r * Math.sin(a))])
  }
  return closeRing(pts)
}

function starRing(points, outer, inner, startDeg = -90) {
  const pts = []
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner
    const a = ((startDeg + (180 / points) * i) * Math.PI) / 180
    pts.push([round(5 + r * Math.cos(a)), round(5 + r * Math.sin(a))])
  }
  return closeRing(pts)
}

/**
 * Small irregular blob (grain / pebble / rock) as a closed ring.
 *
 * Dot-like landscape markers must be filled polygons, not zero-length round-cap
 * strokes: `CIMVectorMarker.size` scales the marker geometry but keeps stroke
 * widths in points, so a degenerate stroked dot never changes size.
 */
function blobRing(radius, sides, seed, { cx = 5, cy = 5, irregularity = 0.26 } = {}) {
  const pts = []
  let state = seed
  for (let i = 0; i < sides; i++) {
    state = (state * 9301 + 49297) % 233280
    const k = 1 - irregularity / 2 + (state / 233280) * irregularity
    const a = (i / sides) * Math.PI * 2
    pts.push([round(cx + radius * k * Math.cos(a)), round(cy + radius * k * Math.sin(a))])
  }
  return closeRing(pts)
}

/* ------------------------------------------------------------------ */
/* Library definition                                                   */
/* ------------------------------------------------------------------ */

const basic = [
  { id: 'circle', title: '圆点', cim: pointSymbol([circleRing(5, 5, 4.4)]) },
  { id: 'square', title: '方点', cim: pointSymbol([rect(1, 1, 9, 9)]) },
  { id: 'triangle', title: '三角', cim: pointSymbol([closeRing([[5, 0.8], [9.2, 9], [0.8, 9]])]) },
  { id: 'diamond', title: '菱形', cim: pointSymbol([closeRing([[5, 0], [10, 5], [5, 10], [0, 5]])]) },
  { id: 'cross', title: '十字', cim: pointSymbol([rect(4, 0.5, 6, 9.5), rect(0.5, 4, 9.5, 6)], { stroke: false }) },
  {
    id: 'x',
    title: '叉号',
    cim: pointSymbol(
      [closeRing([[1, 1], [3, 1], [5, 3], [7, 1], [9, 1], [6, 5], [9, 9], [7, 9], [5, 7], [3, 9], [1, 9], [4, 5]])],
      { stroke: false },
    ),
  },
  { id: 'kite', title: '风筝', cim: pointSymbol([closeRing([[5, 0], [9, 6], [5, 10], [1, 6]])]) },
  { id: 'star', title: '星形', cim: pointSymbol([starRing(5, 4.9, 2.1)]) },
  { id: 'pentagon', title: '五边形', cim: pointSymbol([regularPolygon(5, 4.8)]) },
  { id: 'hexagon', title: '六边形', cim: pointSymbol([regularPolygon(6, 4.8)]) },
  {
    id: 'arrow',
    title: '箭头',
    cim: pointSymbol([closeRing([[5, 0.4], [9.3, 6], [6.3, 6], [6.3, 9.6], [3.7, 9.6], [3.7, 6], [0.7, 6]])]),
  },
  {
    id: 'ring',
    title: '圆环',
    cim: pointSymbol([circleRing(5, 5, 4.7), circleRing(5, 5, 2.6, 28, true)], { stroke: false }),
  },
  {
    id: 'plus',
    title: '粗十字',
    cim: pointSymbol([rect(3.6, 0.4, 6.4, 9.6), rect(0.4, 3.6, 9.6, 6.4)], { stroke: false }),
  },
  {
    id: 'pin',
    title: '定位针',
    cim: pointSymbol([
      closeRing([[5, 9.8], [2.2, 5.6], [1.9, 3.9], [2.8, 2], [5, 1.1], [7.2, 2], [8.1, 3.9], [7.8, 5.6]]),
    ]),
  },
]

const line = [
  { id: 'line-solid', title: '实线', cim: lineSymbol({ width: 2 }) },
  { id: 'line-dash', title: '虚线', cim: lineSymbol({ width: 2, dash: [6, 4] }) },
  { id: 'line-dot', title: '点线', cim: lineSymbol({ width: 2, dash: [1, 3] }) },
  { id: 'line-dash-dot', title: '点划线', cim: lineSymbol({ width: 2, dash: [8, 3, 1, 3] }) },
  { id: 'line-long-dash', title: '长虚线', cim: lineSymbol({ width: 2, dash: [12, 5] }) },
  { id: 'line-dash-dense', title: '密虚线', cim: lineSymbol({ width: 2, dash: [3, 2] }) },
  { id: 'line-thin', title: '细实线', cim: lineSymbol({ width: 1 }) },
  { id: 'line-wide', title: '粗实线', cim: lineSymbol({ width: 4 }) },
]

const hatch = [
  { id: 'solid', title: '实心', cim: polygonFillSymbol({ fill: rgba(90), stroke: COLOR, strokeWidth: 0.75 }) },
  { id: 'diagonal', title: '斜线', cim: hatchSymbol([[[0, 10], [10, 0]]], { stepX: 10, stepY: 10, width: 0.8 }) },
  { id: 'back-diagonal', title: '反斜线', cim: hatchSymbol([[[0, 0], [10, 10]]], { stepX: 10, stepY: 10, width: 0.8 }) },
  {
    id: 'cross-hatch',
    title: '网格',
    cim: hatchSymbol([[[0, 10], [10, 0]], [[0, 0], [10, 10]]], { stepX: 11, stepY: 11, width: 0.8 }),
  },
  { id: 'horizontal', title: '横线', cim: hatchSymbol([[[0, 5], [10, 5]]], { stepX: 10, stepY: 8, width: 0.8 }) },
  { id: 'vertical', title: '竖线', cim: hatchSymbol([[[5, 0], [5, 10]]], { stepX: 8, stepY: 10, width: 0.8 }) },
  { id: 'dots', title: '点阵', cim: hatchSymbol([[[5, 5], [5.01, 5]]], { stepX: 8, stepY: 8, width: 2.2 }) },
  { id: 'diagonal-dense', title: '密斜线', cim: hatchSymbol([[[0, 10], [10, 0]]], { stepX: 6, stepY: 6, width: 0.8 }) },
  { id: 'back-diagonal-dense', title: '密反斜线', cim: hatchSymbol([[[0, 0], [10, 10]]], { stepX: 6, stepY: 6, width: 0.8 }) },
  {
    id: 'cross-hatch-dense',
    title: '密网格',
    cim: hatchSymbol([[[0, 10], [10, 0]], [[0, 0], [10, 10]]], { stepX: 8, stepY: 8, width: 0.8 }),
  },
  { id: 'horizontal-dense', title: '密横线', cim: hatchSymbol([[[0, 5], [10, 5]]], { stepX: 10, stepY: 5, width: 0.8 }) },
  { id: 'vertical-dense', title: '密竖线', cim: hatchSymbol([[[5, 0], [5, 10]]], { stepX: 5, stepY: 10, width: 0.8 }) },
  { id: 'dots-sparse', title: '疏点阵', cim: hatchSymbol([[[5, 5], [5.01, 5]]], { stepX: 14, stepY: 14, width: 2.6 }) },
  {
    id: 'diagonal-wide',
    title: '宽斜线',
    cim: hatchSymbol([[[0, 10], [10, 0]]], { stepX: 16, stepY: 16, width: 2.4 }),
  },
  {
    id: 'diagonal-cross',
    title: '交叉斜纹',
    cim: hatchSymbol([[[0, 10], [10, 0]], [[0, 0], [10, 10]]], { stepX: 16, stepY: 16, width: 1.2 }),
  },
  { id: 'horizontal-wide', title: '宽横线', cim: hatchSymbol([[[0, 5], [10, 5]]], { stepX: 10, stepY: 13, width: 2.2 }) },
  {
    id: 'diagonal-dash',
    title: '断续斜线',
    cim: hatchSymbol([[[0, 10], [10, 0]]], { stepX: 12, stepY: 12, width: 1.2, dash: [3, 2] }),
  },
  { id: 'diagonal-sparse', title: '疏斜线', cim: hatchSymbol([[[0, 10], [10, 0]]], { stepX: 16, stepY: 16, width: 0.9 }) },
  {
    id: 'hatch-diamond',
    title: '菱形',
    cim: hatchSymbol([[[5, 1], [9, 5], [5, 9], [1, 5], [5, 1]]], { stepX: 12, stepY: 12, width: 0.9 }),
  },
  {
    id: 'diamond-dots',
    title: '菱形点阵',
    cim: hatchSymbol([[[5, 3.6], [6.4, 5], [5, 6.4], [3.6, 5], [5, 3.6]]], { stepX: 10, stepY: 10, width: 1.4 }),
  },
  {
    id: 'hatch-waves',
    title: '水波纹',
    cim: hatchSymbol(
      [
        [[0, 3.5], [2.5, 2], [5, 3.5], [7.5, 5], [10, 3.5]],
        [[0, 7.5], [2.5, 6], [5, 7.5], [7.5, 9], [10, 7.5]],
      ],
      { stepX: 10, stepY: 10, width: 0.9 },
    ),
  },
  {
    id: 'zigzag',
    title: '锯齿纹',
    cim: hatchSymbol([[[0, 8], [2.5, 2], [5, 8], [7.5, 2], [10, 8]]], { stepX: 10, stepY: 10, width: 1 }),
  },
  {
    id: 'hatch-plus',
    title: '十字纹',
    cim: hatchSymbol([[[5, 1.8], [5, 8.2]], [[1.8, 5], [8.2, 5]]], { stepX: 12, stepY: 12, width: 1.2 }),
  },
  {
    id: 'triangles',
    title: '三角纹',
    cim: hatchSymbol([[[2.5, 8], [5, 3], [7.5, 8], [2.5, 8]]], { stepX: 12, stepY: 12, width: 1 }),
  },
  {
    id: 'hex',
    title: '蜂窝',
    cim: hatchSymbol([regularPolygon(6, 4.8)], { stepX: 10, stepY: 10, width: 0.9 }),
  },
  {
    id: 'bricks',
    title: '砖纹',
    cim: hatchSymbol(
      [
        [[0, 3], [3.5, 3]],
        [[4.5, 3], [8, 3]],
        [[2.5, 8], [6, 8]],
        [[7, 8], [10, 8]],
      ],
      { stepX: 10, stepY: 10, width: 1.1 },
    ),
  },
]

const polygonFill = [
  { id: 'fill-white', title: '深青_白边', cim: polygonFillSymbol({ fill: FILL.base, stroke: FILL.whiteStroke }) },
  { id: 'fill-dark', title: '深青_深边', cim: polygonFillSymbol({ fill: FILL.base, stroke: FILL.darkStroke }) },
  {
    id: 'fill-dark-transparent',
    title: '深青_深边透明',
    cim: polygonFillSymbol({ fill: FILL.base, stroke: FILL.darkStrokeTransparent }),
  },
  { id: 'fill-light', title: '深青_浅边', cim: polygonFillSymbol({ fill: FILL.base, stroke: FILL.lightStroke }) },
  {
    id: 'fill-white-transparent-stroke',
    title: '深青_白边透明',
    cim: polygonFillSymbol({ fill: FILL.base, stroke: FILL.whiteStrokeTransparent }),
  },
  {
    id: 'fill-white-transparent',
    title: '半透青_白边透明',
    cim: polygonFillSymbol({ fill: FILL.baseTransparent, stroke: FILL.whiteStrokeTransparent }),
  },
  { id: 'fill-soft', title: '浅青_深边', cim: polygonFillSymbol({ fill: FILL.baseSoft, stroke: FILL.darkStroke }) },
  { id: 'fill-deep', title: '墨青_白边', cim: polygonFillSymbol({ fill: FILL.deep, stroke: FILL.whiteStroke }) },
]

const TREE = [
  closeRing([[5, 1], [8.6, 6.6], [1.4, 6.6]]),
  rect(4.1, 6.4, 5.9, 9.4),
]
const HILL = [
  closeRing([
    [1, 9],
    [1.5, 6.4],
    [2.7, 4],
    [4.4, 2.9],
    [5.6, 3.1],
    [7.1, 4.4],
    [8.3, 6.6],
    [9, 9],
  ]),
]
const MOUNTAIN = [closeRing([[0.4, 9], [3.6, 3.2], [5.2, 5.8], [7.3, 2.2], [9.8, 9]])]
const BUSH = [
  closeRing([
    [2, 9],
    [1.4, 6.6],
    [2.8, 5],
    [4.4, 5.6],
    [5.6, 4.2],
    [7.6, 4.9],
    [8.6, 6.8],
    [8, 9],
  ]),
]

/* Natural palette for colored Landscape symbols (authored from scratch). */
const NATURE = {
  tree: [56, 142, 60, 255],
  treeDark: [27, 94, 32, 255],
  treeLight: [124, 179, 66, 255],
  grass: [102, 187, 106, 255],
  grassLight: [156, 204, 101, 255],
  water: [30, 136, 229, 255],
  waterLight: [100, 181, 246, 255],
  sand: [235, 153, 78, 255],
  sandDark: [216, 128, 62, 255],
  soil: [141, 110, 99, 255],
  stone: [161, 136, 127, 255],
  reed: [0, 137, 123, 255],
}

/* Ink palette for hand-drawn Pencil Landscape symbols. */
const INK = [62, 62, 58, 255]
const INK_SOFT = [110, 110, 104, 255]

const landscape = [
  {
    id: 'trees',
    title: '树木',
    cim: landscapeSymbol([markerFilled(TREE, NATURE.tree, { color: NATURE.treeDark, width: 0.5 })], {
      size: 14,
      stepX: 18,
      stepY: 18,
      random: true,
      seed: 11,
    }),
  },
  {
    id: 'forest',
    title: '森林',
    cim: landscapeSymbol([markerFilled(TREE, NATURE.treeDark)], { size: 10, stepX: 11, stepY: 11, random: true, seed: 5 }),
  },
  {
    id: 'trees-sparse',
    title: '疏林',
    cim: landscapeSymbol([markerFilled(TREE, NATURE.treeLight, { color: NATURE.tree, width: 0.5 })], {
      size: 16,
      stepX: 30,
      stepY: 30,
      random: true,
      seed: 23,
    }),
  },
  {
    id: 'mountains',
    title: '山地',
    cim: landscapeSymbol([markerFilled(MOUNTAIN, NATURE.soil, { color: [93, 64, 55, 255], width: 0.6 })], {
      size: 24,
      stepX: 34,
      stepY: 30,
      random: true,
      seed: 3,
    }),
  },
  {
    id: 'hills',
    title: '丘陵',
    cim: landscapeSymbol([markerFilled(HILL, NATURE.treeLight, { color: NATURE.tree, width: 0.5 })], {
      size: 22,
      stepX: 28,
      stepY: 26,
      random: true,
      seed: 17,
    }),
  },
  {
    id: 'bushes',
    title: '灌丛',
    cim: landscapeSymbol([markerFilled(BUSH, NATURE.tree)], { size: 13, stepX: 15, stepY: 15, random: true, seed: 9 }),
  },
  {
    id: 'grass',
    title: '草地',
    cim: landscapeSymbol(
      [markerStroked([[[3, 9], [2.4, 5]], [[5, 9], [5, 3.8]], [[7, 9], [7.6, 5]]], 1.3, NATURE.grass)],
      { size: 10, stepX: 11, stepY: 10, random: true, seed: 29 },
    ),
  },
  {
    id: 'waves',
    title: '水波',
    cim: landscapeSymbol(
      [markerStroked([[[0, 5], [2.5, 3.4], [5, 5], [7.5, 6.6], [10, 5]]], 1.2, NATURE.water)],
      { size: 20, stepX: 16, stepY: 10 },
    ),
  },
  {
    id: 'sand-dots',
    title: '沙砾点',
    cim: landscapeSymbol([markerFilled([blobRing(1.5, 6, 11)], NATURE.sand)], {
      size: 8,
      stepX: 9,
      stepY: 9,
      random: true,
      seed: 13,
    }),
  },
  {
    id: 'pebbles',
    title: '砾石',
    cim: landscapeSymbol([markerFilled([blobRing(1.35, 7, 23)], NATURE.sandDark)], {
      size: 9,
      stepX: 12,
      stepY: 12,
      random: true,
      seed: 31,
    }),
  },
  {
    id: 'water-body',
    title: '水面',
    cim: landscapeSymbol(
      [
        markerStroked(
          [
            [[0, 4], [2.5, 2.5], [5, 4], [7.5, 5.5], [10, 4]],
            [[0, 8], [2.5, 6.5], [5, 8], [7.5, 9.5], [10, 8]],
          ],
          1.3,
          NATURE.waterLight,
        ),
      ],
      { size: 22, stepX: 14, stepY: 11 },
    ),
  },
  {
    id: 'reeds',
    title: '水草',
    cim: landscapeSymbol(
      [
        markerStroked(
          [
            [[3, 9], [2.6, 4.2]],
            [[5, 9], [5.2, 2.6]],
            [[7, 9], [7.5, 4.6]],
            [[1, 8.2], [9, 8.2]],
          ],
          1.2,
          NATURE.reed,
        ),
      ],
      { size: 14, stepX: 14, stepY: 12 },
    ),
  },
  {
    id: 'orchard',
    title: '果园',
    cim: landscapeSymbol([markerFilled(TREE, NATURE.tree, { color: NATURE.treeDark, width: 0.4 })], {
      size: 10,
      stepX: 11,
      stepY: 11,
    }),
  },
  {
    id: 'meadow',
    title: '草甸',
    cim: landscapeSymbol(
      [markerStroked([[[5, 9], [5, 4]], [[3, 9], [2.4, 6]], [[7, 9], [7.6, 6]]], 1.1, NATURE.grassLight)],
      { size: 9, stepX: 12, stepY: 10, random: true, seed: 41 },
    ),
  },
  {
    id: 'stones',
    title: '裸岩',
    cim: landscapeSymbol(
      [markerFilled([blobRing(1.45, 8, 19)], NATURE.stone, { color: [120, 100, 92, 255], width: 0.55 })],
      {
        size: 9,
        stepX: 11,
        stepY: 11,
        random: true,
        seed: 19,
      },
    ),
  },
]

/* Hand-drawn line-work glyphs for Pencil Landscape. */
const TREE_LINE = [
  closeRing([[5, 1.2], [8.4, 6.4], [1.6, 6.4]]),
  [[5, 6.4], [5, 9.2]],
  [[3.6, 7.6], [5, 6.4], [6.4, 7.6]],
]

const CONIFER_LINE = [
  closeRing([[5, 1.2], [8.2, 5.2], [1.8, 5.2]]),
  closeRing([[5, 4.2], [9, 8.4], [1, 8.4]]),
  [[5, 5.2], [5, 9.4]],
]

const pencilLandscape = [
  {
    id: 'pencil-hills',
    title: '密丘',
    cim: landscapeSymbol([markerFilled(HILL, INK)], { size: 9, stepX: 12, stepY: 9, random: true, seed: 7 }),
  },
  {
    id: 'pencil-waves',
    title: '水波线',
    cim: landscapeSymbol(
      [markerStroked([[[0, 5], [2.5, 3.4], [5, 5], [7.5, 6.6], [10, 5]]], 1.1, INK)],
      { size: 20, stepX: 16, stepY: 9 },
    ),
  },
  {
    id: 'pencil-mountains',
    title: '山脉',
    cim: landscapeSymbol(
      [
        markerStroked(
          [
            [[0, 9.2], [2.8, 3.8], [4.6, 6.6], [7, 2.2], [10, 9.2]],
            [[7, 2.2], [6.2, 5.6]],
            [[2.8, 3.8], [2.1, 6.4]],
            [[4.6, 6.6], [5.1, 8.4]],
          ],
          1.2,
          INK,
        ),
      ],
      { size: 26, stepX: 34, stepY: 28, random: true, seed: 3 },
    ),
  },
  {
    id: 'pencil-ridges',
    title: '坡地线',
    cim: landscapeSymbol(
      [
        markerStroked(
          [
            [[0, 7], [3, 4], [6, 6], [10, 3]],
            [[0, 9], [3.5, 6.5], [7, 8.5], [10, 6]],
          ],
          1,
          INK_SOFT,
        ),
      ],
      { size: 24, stepX: 30, stepY: 22, random: true, seed: 5 },
    ),
  },
  {
    id: 'pencil-trees',
    title: '疏树',
    cim: landscapeSymbol([markerStroked(TREE_LINE, 1.1, INK)], {
      size: 15,
      stepX: 20,
      stepY: 20,
      random: true,
      seed: 11,
    }),
  },
  {
    id: 'pencil-forest',
    title: '密林',
    cim: landscapeSymbol([markerStroked(TREE_LINE, 1.1, INK)], { size: 10, stepX: 11, stepY: 11, random: true, seed: 5 }),
  },
  {
    id: 'pencil-conifers',
    title: '针叶林',
    cim: landscapeSymbol([markerStroked(CONIFER_LINE, 1.1, INK)], {
      size: 13,
      stepX: 16,
      stepY: 15,
      random: true,
      seed: 21,
    }),
  },
  {
    id: 'pencil-grass',
    title: '草丛',
    cim: landscapeSymbol(
      [
        markerStroked(
          [
            [[3, 9], [2.3, 5.4]],
            [[5, 9], [5, 3.8]],
            [[7, 9], [7.7, 5.4]],
            [[2.2, 9], [7.8, 9]],
          ],
          1.1,
          INK,
        ),
      ],
      { size: 11, stepX: 12, stepY: 10, random: true, seed: 29 },
    ),
  },
  {
    id: 'pencil-bushes',
    title: '灌丛线',
    cim: landscapeSymbol([markerStroked(BUSH, 1, INK)], { size: 14, stepX: 15, stepY: 15, random: true, seed: 9 }),
  },
  {
    id: 'pencil-reeds',
    title: '芦苇',
    cim: landscapeSymbol(
      [
        markerStroked(
          [
            [[3, 9], [2.7, 4.5]],
            [[5, 9], [5.1, 2.4]],
            [[7, 9], [7.3, 4.8]],
            [[2.2, 4.5], [3.2, 3.8]],
            [[4.4, 2.6], [5.8, 2]],
            [[6.5, 4.8], [8, 4.2]],
          ],
          1,
          INK,
        ),
      ],
      { size: 14, stepX: 15, stepY: 12, random: true, seed: 37 },
    ),
  },
  {
    id: 'pencil-meadow',
    title: '草坡',
    cim: landscapeSymbol(
      [markerStroked([[[2, 9], [2.6, 6]], [[5, 9], [5.4, 5.6]], [[8, 9], [8.6, 6.4]]], 1, INK_SOFT)],
      { size: 10, stepX: 12, stepY: 9, random: true, seed: 43 },
    ),
  },
  {
    id: 'pencil-stipple',
    title: '碎石点',
    cim: landscapeSymbol([markerFilled([blobRing(1.25, 6, 7)], INK_SOFT)], {
      size: 8,
      stepX: 10,
      stepY: 10,
      random: true,
      seed: 17,
    }),
  },
]

/**
 * GeoScene Online scopes the symbol picker by the edited symbol's geometry:
 * point / line / polygon each own a separate category list and symbol set.
 *
 * basic       -> point   (基本形状, 对应 online 的 basic-symbol-set:point)
 * line        -> line    (基本线型, 对应 basic-symbol-set:line)
 * hatch       -> polygon (Hatch Fill)
 * polygonFill -> polygon (Polygon Fill, 对应 basic-symbol-set:polygon)
 * landscape   -> polygon (Landscape)
 */
const GEOMETRY_DEFS = [
  {
    geometry: 'point',
    title: '点符号',
    categories: [{ id: 'point-basic', title: '基本形状', family: '经典符号', items: basic }],
  },
  {
    geometry: 'line',
    title: '线符号',
    categories: [{ id: 'line-basic', title: '基本线型', family: '经典符号', items: line }],
  },
  {
    geometry: 'polygon',
    title: '面符号',
    categories: [
      { id: 'polygon-hatch', title: '图案填充', family: '矢量符号', items: hatch },
      { id: 'polygon-fill', title: '面填充', family: '矢量符号', items: polygonFill },
      { id: 'polygon-landscape', title: '景观', family: '矢量符号', items: landscape },
      { id: 'polygon-pencil-landscape', title: '手绘景观', family: '矢量符号', items: pencilLandscape },
    ],
  },
]

/* ------------------------------------------------------------------ */
/* Emit                                                                 */
/* ------------------------------------------------------------------ */

const manifest = {
  version: 5,
  color: '#0f766e',
  geometries: {},
}

/**
 * Summarize which editable properties a CIM definition actually carries:
 * - roles: existence of fill / stroke layers anywhere in the symbol
 * - outlineWidth: width of the top-level stroke layer (line itself / polygon outline)
 * - fillLayer: top-level solid fill layer (Polygon Fill body, not pattern markers)
 * - markerSize / markerRotation / markerPlacement: top-level CIMVectorMarker defaults
 */
function inspectCim(cim) {
  const roles = { fill: false, stroke: false }
  let fillColor
  let strokeColor
  let outlineWidth
  let fillLayer = false
  let markerSize
  let markerRotation
  let markerPlacement
  for (const layer of Array.isArray(cim.symbolLayers) ? cim.symbolLayers : []) {
    if (!layer || typeof layer !== 'object') continue
    if (layer.type === 'CIMSolidStroke' && outlineWidth === undefined && typeof layer.width === 'number') {
      outlineWidth = layer.width
    }
    if (layer.type === 'CIMSolidFill') fillLayer = true
    if (layer.type === 'CIMVectorMarker') {
      if (markerSize === undefined && typeof layer.size === 'number') markerSize = layer.size
      if (markerRotation === undefined && typeof layer.rotation === 'number') markerRotation = layer.rotation
      const placement = layer.markerPlacement
      if (markerPlacement === undefined && placement?.type === 'CIMMarkerPlacementInsidePolygon') {
        markerPlacement = placement.gridType === 'Random' ? 'random' : 'fixed'
      }
    }
  }
  const visit = node => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (node.type === 'CIMSolidFill') {
      roles.fill = true
      if (!fillColor) fillColor = node.color
    } else if (node.type === 'CIMSolidStroke') {
      roles.stroke = true
      if (!strokeColor) strokeColor = node.color
    }
    for (const value of Object.values(node)) visit(value)
  }
  visit(cim)
  const hexOf = rgba =>
    Array.isArray(rgba) && rgba.length >= 3
      ? `#${rgba
          .slice(0, 3)
          .map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
          .join('')}`
      : undefined
  return {
    roles,
    fillColor: hexOf(fillColor),
    strokeColor: hexOf(strokeColor),
    outlineWidth,
    fillLayer,
    markerSize,
    markerRotation,
    markerPlacement,
  }
}

const summary = []
let total = 0
const written = new Set()

for (const def of GEOMETRY_DEFS) {
  await mkdir(path.join(cimDir, def.geometry), { recursive: true })
  const categories = []
  for (const category of def.categories) {
    const symbols = []
    for (const item of category.items) {
      const rel = `cim/${def.geometry}/${item.id}.json`
      await writeFile(path.join(symbolsDir, rel), JSON.stringify(item.cim), 'utf8')
      written.add(rel)
      const meta = inspectCim(item.cim)
      symbols.push({
        id: item.id,
        title: item.title,
        src: rel,
        roles: meta.roles,
        ...(meta.fillColor ? { fillColor: meta.fillColor } : {}),
        ...(meta.strokeColor ? { strokeColor: meta.strokeColor } : {}),
        ...(meta.outlineWidth !== undefined ? { outlineWidth: meta.outlineWidth } : {}),
        ...(meta.fillLayer ? { fillLayer: true } : {}),
        ...(meta.markerSize !== undefined ? { markerSize: meta.markerSize } : {}),
        ...(meta.markerRotation !== undefined ? { markerRotation: meta.markerRotation } : {}),
        ...(meta.markerPlacement ? { markerPlacement: meta.markerPlacement } : {}),
      })
      total++
    }
    categories.push({ id: category.id, title: category.title, family: category.family, symbols })
    summary.push(`${category.title}=${symbols.length}`)
  }
  manifest.geometries[def.geometry] = { title: def.title, categories }
}

// Drop stale CIM files so removed/renamed symbols never linger on disk.
for (const def of GEOMETRY_DEFS) {
  const dir = path.join(cimDir, def.geometry)
  let files = []
  try {
    files = await readdir(dir)
  } catch {
    continue
  }
  for (const file of files) {
    if (!file.endsWith('.json') || written.has(`cim/${def.geometry}/${file}`)) continue
    await unlink(path.join(dir, file))
  }
}

await writeFile(path.join(symbolsDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')

console.log(`[gen-symbols] wrote ${total} symbols (${summary.join(', ')}) + manifest -> public/assets/symbols/`)
