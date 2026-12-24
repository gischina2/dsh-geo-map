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

/* ------------------------------------------------------------------ */
/* Extended point symbols (arrows / pins / POI / shapes / pairs)        */
/* ------------------------------------------------------------------ */

const rgb = (r, g, b, a = 255) => [r, g, b, a]
const WHITE = rgb(255, 255, 255)
const DEEP_INK = rgb(31, 41, 55)

/**
 * Vector point symbol authored from several layered marker graphics
 * (filled polygons and/or stroked open paths) inside the 10x10 frame.
 */
function pointGraphicSymbol(graphics, { size = 13, animated = false } = {}) {
  const marker = {
    type: 'CIMVectorMarker',
    enable: true,
    size,
    anchorPoint: { x: 0, y: 0, unit: 'Points' },
    anchorPointUnits: 'Relative',
    dominantSizeAxis3D: 'Y',
    billboardMode3D: 'FaceNearPlane',
    frame: { xmin: 0, ymin: 0, xmax: 10, ymax: 10 },
    markerGraphics: graphics.map(g => {
      // 设计稿按屏幕坐标（y 向下）书写；CIM 标记坐标系 y 向上，统一翻转 y。
      const flip = ([x, y]) => [x, round(10 - y)]
      if (g.rings) {
        const layers = []
        if (g.stroke) layers.push({ ...solidStroke(g.width ?? 0.5), color: g.stroke })
        if (g.fill) layers.push(solidFill(g.fill))
        return {
          type: 'CIMMarkerGraphic',
          geometry: { rings: g.rings.map(ring => ring.map(flip)) },
          symbol: { type: 'CIMPolygonSymbol', symbolLayers: layers },
        }
      }
      return {
        type: 'CIMMarkerGraphic',
        geometry: { paths: g.paths.map(path => path.map(flip)) },
        symbol: {
          type: 'CIMLineSymbol',
          symbolLayers: [
            {
              type: 'CIMSolidStroke',
              enable: true,
              width: g.width ?? 1.1,
              color: g.stroke ?? COLOR,
              capStyle: 'Round',
              joinStyle: 'Round',
            },
          ],
        },
      }
    }),
  }
  if (animated) {
    marker.animatedSymbolProperties = {
      type: 'CIMAnimatedSymbolProperties',
      playAnimation: true,
      reverseAnimation: false,
      duration: 3,
      repeatType: 'Loop',
    }
  }
  return { type: 'CIMPointSymbol', symbolLayers: [marker] }
}

const gFill = (rings, color) => ({ rings, fill: color })
const gCircle = (cx, cy, r, color = WHITE, steps = 22) => gFill([circleRing(cx, cy, r, steps)], color)
const gStroke = (paths, color = WHITE, width = 1) => ({ paths, stroke: color, width })
const gRing = (cx, cy, r, color = WHITE, width = 1) => gStroke([circleRing(cx, cy, r, 26)], color, width)

function rotatePts(pts, deg) {
  const rad = (deg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return pts.map(([x, y]) => {
    const dx = x - 5
    const dy = y - 5
    return [round(5 + dx * cos - dy * sin), round(5 + dx * sin + dy * cos)]
  })
}

function heartRing() {
  const pts = []
  for (let i = 0; i < 64; i++) {
    const t = (i / 64) * Math.PI * 2
    const x = 16 * Math.sin(t) ** 3
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)
    pts.push([round(5 + x * 0.27), round(4.9 - y * 0.25)])
  }
  return closeRing(pts)
}

function gearRings(teeth = 8, outer = 4.7, inner = 3.5, hole = 1.5) {
  const pts = []
  const steps = teeth * 4
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2
    const r = i % 4 === 1 || i % 4 === 2 ? outer : inner
    pts.push([round(5 + r * Math.cos(a)), round(5 + r * Math.sin(a))])
  }
  return [closeRing(pts), circleRing(5, 5, hole, 26, true)]
}

function starAt(cx, cy, outer, inner, points = 5) {
  // starRing 以 (5,5) 为中心、默认尖角朝上；平移到指定中心，且按屏幕坐标尖角朝上。
  return starRing(points, outer, inner, 90).map(([x, y]) => [round(cx + (x - 5)), round(cy + (y - 5))])
}

function teardropRing(cx = 5, cy = 4.0, r = 3.1, tipY = 9.7) {
  const pts = [[cx, tipY]]
  for (let i = 0; i <= 28; i++) {
    const deg = 150 + (240 * i) / 28
    const a = (deg * Math.PI) / 180
    pts.push([round(cx + r * Math.cos(a)), round(cy + r * Math.sin(a))])
  }
  return closeRing(pts)
}

/* —— 箭头 —— */
const ARROW_BASE = [[5, 0.8], [8.7, 4.9], [6.3, 4.9], [6.3, 9.2], [3.7, 9.2], [3.7, 4.9], [1.3, 4.9]]
const arrows = [
  ...['北', '东北', '东', '东南', '南', '西南', '西', '西北'].map((dir, index) => ({
    id: `arrow-dir-${['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'][index]}`,
    title: `箭头 ${dir}`,
    cim: pointGraphicSymbol(
      [{ rings: [closeRing(rotatePts(ARROW_BASE, index * 45))], fill: COLOR, stroke: COLOR, width: 0.35 }],
      { size: 15 },
    ),
  })),
  {
    id: 'arrow-thin',
    title: '细箭头',
    cim: pointGraphicSymbol(
      [gFill([closeRing([[5, 0.8], [8.9, 4.6], [6.1, 4.6], [6.1, 9.2], [3.9, 9.2], [3.9, 4.6], [1.1, 4.6]])], COLOR)],
      { size: 15 },
    ),
  },
  {
    id: 'arrow-double',
    title: '双向箭头',
    cim: pointGraphicSymbol(
      [
        gFill(
          [
            closeRing([
              [0.5, 5], [3.5, 1.6], [3.5, 3.8], [6.5, 3.8], [6.5, 1.6], [9.5, 5],
              [6.5, 8.4], [6.5, 6.2], [3.5, 6.2], [3.5, 8.4],
            ]),
          ],
          COLOR,
        ),
      ],
      { size: 16 },
    ),
  },
  {
    id: 'arrow-hollow',
    title: '空心箭头',
    cim: pointGraphicSymbol(
      [{ rings: [closeRing(ARROW_BASE)], stroke: COLOR, width: 0.9 }, gFill([closeRing(rotatePts(ARROW_BASE, 180))], rgb(15, 118, 110, 70))],
      { size: 15 },
    ),
  },
  {
    id: 'arrow-chevron',
    title: '燕尾箭头',
    cim: pointGraphicSymbol(
      [gFill([closeRing([[5, 0.8], [9.3, 4.9], [7.0, 4.9], [5, 2.9], [3.0, 4.9], [0.7, 4.9]])], COLOR)],
      { size: 15 },
    ),
  },
  {
    id: 'arrow-turn',
    title: '转向箭头',
    cim: pointGraphicSymbol(
      [
        gStroke(
          [
            [[2.8, 8.3], [2.8, 5.4], [3.4, 4.4], [4.8, 3.7], [6.7, 3.7]],
            [[5.4, 1.9], [7.6, 3.7], [5.4, 5.5]],
          ],
          COLOR,
          1.5,
        ),
      ],
      { size: 15 },
    ),
  },
]

/* —— 图钉 —— */
const pins = [
  {
    id: 'pin-map',
    title: '地图图钉',
    cim: pointGraphicSymbol([gFill([teardropRing()], rgb(211, 47, 47), WHITE, 0.5), gCircle(5, 4.0, 1.25)], { size: 18 }),
  },
  {
    id: 'pin-dot',
    title: '圆点图钉',
    cim: pointGraphicSymbol(
      [gFill([teardropRing()], COLOR, WHITE, 0.45), gCircle(5, 4.0, 1.55), gCircle(5, 4.0, 0.65, COLOR)],
      { size: 18 },
    ),
  },
  {
    id: 'pin-flag',
    title: '旗标图钉',
    cim: pointGraphicSymbol(
      [
        gFill([teardropRing()], rgb(230, 81, 0), WHITE, 0.45),
        gStroke([[[5, 2.2], [5, 6.0]], [[5, 2.3], [7.3, 3.0], [5, 3.8]]], WHITE, 1),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'pin-star',
    title: '星标图钉',
    cim: pointGraphicSymbol(
      [gFill([teardropRing()], rgb(123, 31, 162), WHITE, 0.45), gFill([starAt(5, 4.0, 1.9, 0.9)], WHITE)],
      { size: 18 },
    ),
  },
  {
    id: 'pin-push',
    title: '按钉',
    cim: pointGraphicSymbol(
      [
        gFill([rect(2.4, 1.6, 7.6, 2.9)], rgb(211, 47, 47)),
        gFill([closeRing([[3.0, 3.1], [7.0, 3.1], [5.7, 5.5], [4.3, 5.5]])], rgb(183, 28, 28)),
        gStroke([[[5, 5.5], [5, 9.2]]], rgb(96, 125, 139), 1.1),
      ],
      { size: 17 },
    ),
  },
  {
    id: 'pin-square',
    title: '方形图钉',
    cim: pointGraphicSymbol(
      [
        gFill([closeRing([[2.1, 1.4], [7.9, 1.4], [8.4, 1.9], [8.4, 6.1], [5, 9.6], [1.6, 6.1], [1.6, 1.9]])], rgb(25, 118, 210), WHITE, 0.45),
        gFill([rect(4.2, 3.5, 5.8, 5.1)], WHITE),
      ],
      { size: 17 },
    ),
  },
  {
    id: 'pin-bubble',
    title: '气泡图钉',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 4.1, 3.7, 26)], COLOR),
        gFill([closeRing([[2.9, 6.7], [2.1, 9.5], [5.4, 7.2]])], COLOR),
        gCircle(3.6, 4.1, 0.5, WHITE),
        gCircle(5, 4.1, 0.5, WHITE),
        gCircle(6.4, 4.1, 0.5, WHITE),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'pin-home',
    title: '住宅图钉',
    cim: pointGraphicSymbol(
      [
        gFill([teardropRing()], rgb(46, 125, 50), WHITE, 0.45),
        gFill([closeRing([[5, 2.1], [7.9, 4.5], [2.1, 4.5]])], WHITE),
        gFill([rect(3.4, 4.6, 6.6, 6.2)], WHITE),
      ],
      { size: 18 },
    ),
  },
]

/* —— POI 基础（单色图标） —— */
const poiBasic = [
  {
    id: 'poib-info',
    title: '信息',
    cim: pointGraphicSymbol([gCircle(5, 5, 4.4, COLOR), gCircle(5, 3.2, 0.6), gFill([rect(4.35, 4.2, 5.65, 7.2)], WHITE)], { size: 15 }),
  },
  {
    id: 'poib-question',
    title: '问号',
    cim: pointGraphicSymbol(
      [
        gStroke([[[3.5, 3.8], [3.7, 3.0], [4.5, 2.5], [5.6, 2.5], [6.4, 3.1], [6.5, 4.0], [5.9, 4.8], [5.1, 5.4], [5.0, 6.0]]], COLOR, 1.3),
        gCircle(5, 7.5, 0.65, COLOR),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'poib-warning',
    title: '感叹号',
    cim: pointGraphicSymbol(
      [gFill([closeRing([[4.35, 1.7], [5.65, 1.7], [5.4, 6.1], [4.6, 6.1]])], COLOR), gCircle(5, 7.8, 0.65, COLOR)],
      { size: 15 },
    ),
  },
  {
    id: 'poib-check',
    title: '对勾',
    cim: pointGraphicSymbol([gStroke([[[2.2, 5.2], [4.2, 7.2], [7.8, 3.0]]], COLOR, 1.6)], { size: 16 }),
  },
  {
    id: 'poib-cross',
    title: '叉号',
    cim: pointGraphicSymbol([gStroke([[[2.4, 2.4], [7.6, 7.6]], [[7.6, 2.4], [2.4, 7.6]]], COLOR, 1.5)], { size: 15 }),
  },
  {
    id: 'poib-plus',
    title: '加号',
    cim: pointGraphicSymbol([gFill([rect(2.4, 4.4, 7.6, 5.6)], COLOR), gFill([rect(4.4, 2.4, 5.6, 7.6)], COLOR)], { size: 15 }),
  },
  {
    id: 'poib-minus',
    title: '减号',
    cim: pointGraphicSymbol([gFill([rect(2.2, 4.45, 7.8, 5.55)], COLOR)], { size: 15 }),
  },
  {
    id: 'poib-target',
    title: '靶心',
    cim: pointGraphicSymbol([gCircle(5, 5, 4.3, COLOR), gCircle(5, 5, 2.9, WHITE), gCircle(5, 5, 1.4, COLOR)], { size: 16 }),
  },
  {
    id: 'poib-crosshair',
    title: '准星',
    cim: pointGraphicSymbol(
      [
        gRing(5, 5, 2.8, COLOR, 1),
        gStroke([[[5, 0.6], [5, 9.4]], [[0.6, 5], [9.4, 5]]], COLOR, 1),
      ],
      { size: 16 },
    ),
  },
  {
    id: 'poib-star',
    title: '星标',
    cim: pointGraphicSymbol([gCircle(5, 5, 4.4, rgb(245, 158, 11)), gFill([starAt(5, 5, 2.9, 1.25)], WHITE)], { size: 15 }),
  },
  {
    id: 'poib-currency',
    title: '人民币',
    cim: pointGraphicSymbol(
      [
        gStroke([[[3.0, 2.4], [5, 5.2], [7.0, 2.4]], [[5, 5.2], [5, 8.2]], [[3.3, 5.8], [6.7, 5.8]], [[3.3, 7.0], [6.7, 7.0]]], COLOR, 1.3),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'poib-percent',
    title: '百分比',
    cim: pointGraphicSymbol(
      [
        gRing(3.4, 3.4, 1.2, COLOR, 1.1),
        gRing(6.6, 6.6, 1.2, COLOR, 1.1),
        gStroke([[[7.4, 2.6], [2.6, 7.4]]], COLOR, 1.2),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'poib-flag',
    title: '旗帜',
    cim: pointGraphicSymbol(
      [gStroke([[[3.1, 1.4], [3.1, 8.6]]], COLOR, 1.2), gFill([closeRing([[3.3, 1.6], [7.8, 2.8], [3.3, 4.4]])], COLOR)],
      { size: 15 },
    ),
  },
  {
    id: 'poib-zoom-in',
    title: '放大',
    cim: pointGraphicSymbol(
      [gRing(4.4, 4.4, 2.6, COLOR, 1.2), gStroke([[[6.3, 6.3], [8.6, 8.6]], [[4.4, 3.4], [4.4, 5.4]], [[3.4, 4.4], [5.4, 4.4]]], COLOR, 1.2)],
      { size: 15 },
    ),
  },
  {
    id: 'poib-zoom-out',
    title: '缩小',
    cim: pointGraphicSymbol(
      [gRing(4.4, 4.4, 2.6, COLOR, 1.2), gStroke([[[6.3, 6.3], [8.6, 8.6]], [[3.4, 4.4], [5.4, 4.4]]], COLOR, 1.2)],
      { size: 15 },
    ),
  },
  {
    id: 'poib-home',
    title: '主页',
    cim: pointGraphicSymbol(
      [gFill([closeRing([[5, 1.4], [8.9, 4.8], [8.9, 8.5], [1.1, 8.5], [1.1, 4.8]])], COLOR), gFill([rect(4.2, 5.8, 5.8, 8.5)], WHITE)],
      { size: 16 },
    ),
  },
]

/* —— POI（彩色圆底 + 白色图形） —— */
const poi = [
  {
    id: 'poi-restaurant',
    title: '餐饮',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(230, 81, 0), WHITE, 0.7),
        gStroke(
          [
            [[3.2, 2.6], [3.2, 4.0]], [[3.7, 2.6], [3.7, 4.0]], [[4.2, 2.6], [4.2, 4.0]],
            [[3.2, 4.0], [3.2, 4.7], [3.7, 5.1], [4.2, 4.7], [4.2, 4.0]],
            [[3.7, 5.1], [3.7, 7.4]],
            [[6.4, 2.5], [7.1, 3.5], [7.1, 5.2], [6.4, 5.2], [6.4, 2.5]],
            [[6.4, 5.2], [6.4, 7.4]],
          ],
          WHITE,
          0.85,
        ),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-cafe',
    title: '咖啡',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(109, 76, 65), WHITE, 0.7),
        gStroke(
          [
            [[3.2, 4.3], [3.5, 7.2], [6.0, 7.2], [6.3, 4.3], [3.2, 4.3]],
            [[6.3, 4.8], [7.3, 5.0], [7.3, 6.0], [6.25, 6.2]],
            [[4.1, 3.5], [4.1, 2.6]], [[4.9, 3.5], [4.9, 2.5]], [[5.7, 3.5], [5.7, 2.7]],
          ],
          WHITE,
          0.9,
        ),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-hospital',
    title: '医院',
    cim: pointGraphicSymbol(
      [gFill([circleRing(5, 5, 4.5)], rgb(211, 47, 47), WHITE, 0.7), gFill([rect(4.4, 2.7, 5.6, 7.3)], WHITE), gFill([rect(2.7, 4.4, 7.3, 5.6)], WHITE)],
      { size: 18 },
    ),
  },
  {
    id: 'poi-school',
    title: '学校',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(63, 81, 181), WHITE, 0.7),
        gStroke([[[5, 3.5], [2.8, 2.8], [2.8, 6.8], [5, 7.4], [7.2, 6.8], [7.2, 2.8], [5, 3.5]], [[5, 3.5], [5, 7.4]]], WHITE, 0.95),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-hotel',
    title: '酒店',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(142, 36, 170), WHITE, 0.7),
        gStroke(
          [
            [[2.7, 3.2], [2.7, 7.2]], [[2.7, 5.6], [7.4, 5.6]], [[2.7, 6.5], [7.4, 6.5]],
            [[3.2, 4.6], [4.6, 4.6], [4.6, 5.4]], [[4.6, 5.6], [7.4, 5.6], [7.4, 7.2]],
          ],
          WHITE,
          0.95,
        ),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-shop',
    title: '购物',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(0, 131, 143), WHITE, 0.7),
        gStroke(
          [
            [[3.5, 4.0], [3.8, 7.3], [6.2, 7.3], [6.5, 4.0], [3.5, 4.0]],
            [[4.1, 4.0], [4.1, 3.2], [5, 2.5], [5.9, 3.2], [5.9, 4.0]],
          ],
          WHITE,
          0.95,
        ),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-parking',
    title: '停车',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(25, 118, 210), WHITE, 0.7),
        gStroke([[[4.0, 7.5], [4.0, 2.6], [5.7, 2.6], [6.5, 3.3], [6.5, 4.5], [5.7, 5.2], [4.0, 5.2]]], WHITE, 1.15),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-fuel',
    title: '加油站',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(245, 124, 0), WHITE, 0.7),
        gStroke(
          [
            [[3.2, 4.3], [5.6, 4.3], [5.6, 7.3], [3.2, 7.3], [3.2, 4.3]],
            [[3.2, 5.4], [5.6, 5.4]], [[2.7, 7.5], [6.0, 7.5]],
            [[5.8, 5.2], [6.6, 5.2], [7.2, 4.6], [7.2, 2.9], [6.8, 2.5]],
          ],
          WHITE,
          0.9,
        ),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-bank',
    title: '银行',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(0, 121, 107), WHITE, 0.7),
        gFill([closeRing([[2.5, 4.2], [5, 2.2], [7.5, 4.2]])], WHITE),
        gStroke([[[3.4, 4.9], [3.4, 6.8]], [[5, 4.9], [5, 6.8]], [[6.6, 4.9], [6.6, 6.8]], [[2.6, 7.4], [7.4, 7.4]]], WHITE, 1),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-park',
    title: '公园',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(46, 125, 50), WHITE, 0.7),
        gCircle(5, 4.2, 1.45), gCircle(3.85, 5.3, 1.15), gCircle(6.15, 5.3, 1.15),
        gStroke([[[5, 6.2], [5, 7.7]]], WHITE, 1),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-transit',
    title: '公交',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(57, 73, 171), WHITE, 0.7),
        gStroke(
          [
            [[3.2, 3.0], [6.8, 3.0], [7.2, 3.5], [7.2, 6.8], [6.7, 7.2], [3.3, 7.2], [2.8, 6.8], [2.8, 3.5], [3.2, 3.0]],
            [[3.4, 4.3], [6.6, 4.3], [6.6, 5.7], [3.4, 5.7], [3.4, 4.3]],
          ],
          WHITE,
          0.9,
        ),
        gCircle(3.8, 7.4, 0.55), gCircle(6.2, 7.4, 0.55),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-metro',
    title: '地铁',
    cim: pointGraphicSymbol(
      [gFill([circleRing(5, 5, 4.5)], rgb(0, 105, 92), WHITE, 0.7), gStroke([[[3.2, 7.2], [3.2, 3.0], [5, 5.6], [6.8, 3.0], [6.8, 7.2]]], WHITE, 1.25)],
      { size: 18 },
    ),
  },
  {
    id: 'poi-airport',
    title: '机场',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(2, 119, 189), WHITE, 0.7),
        gFill(
          [
            closeRing([
              [5, 2.1], [5.65, 3.2], [5.65, 4.3], [7.9, 5.5], [7.9, 6.15], [5.65, 5.4],
              [5.65, 6.9], [6.5, 7.5], [6.5, 8.0], [5, 7.5], [3.5, 8.0], [3.5, 7.5],
              [4.35, 6.9], [4.35, 5.4], [2.1, 6.15], [2.1, 5.5], [4.35, 4.3], [4.35, 3.2],
            ]),
          ],
          WHITE,
        ),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-scenic',
    title: '景点',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(173, 20, 87), WHITE, 0.7),
        gStroke([[[2.8, 4.2], [7.2, 4.2], [7.2, 7.3], [2.8, 7.3], [2.8, 4.2]], [[3.9, 4.2], [4.3, 3.2], [5.7, 3.2], [6.1, 4.2]]], WHITE, 0.95),
        gRing(5, 5.75, 1.1, WHITE, 0.95),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'poi-info',
    title: '问询',
    cim: pointGraphicSymbol(
      [gFill([circleRing(5, 5, 4.5)], rgb(0, 131, 143), WHITE, 0.7), gCircle(5, 3.2, 0.6), gFill([rect(4.35, 4.2, 5.65, 7.3)], WHITE)],
      { size: 18 },
    ),
  },
  {
    id: 'poi-restroom',
    title: '卫生间',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(5, 5, 4.5)], rgb(84, 110, 122), WHITE, 0.7),
        gCircle(3.8, 3.0, 0.55), gFill([rect(3.45, 3.8, 4.15, 6.8)], WHITE),
        gStroke([[[3.3, 7.2], [3.3, 8.1]], [[4.3, 7.2], [4.3, 8.1]]], WHITE, 0.85),
        gCircle(6.2, 3.0, 0.55), gFill([closeRing([[6.2, 3.6], [7.15, 6.8], [5.25, 6.8]])], WHITE),
        gStroke([[[5.9, 7.2], [5.9, 8.1]], [[6.5, 7.2], [6.5, 8.1]]], WHITE, 0.85),
      ],
      { size: 18 },
    ),
  },
]

/* —— 形状 —— */
const shapes = [
  { id: 'shape-heart', title: '心形', cim: pointGraphicSymbol([gFill([heartRing()], rgb(229, 57, 53))], { size: 16 }) },
  {
    id: 'shape-shield',
    title: '盾牌',
    cim: pointGraphicSymbol(
      [gFill([closeRing([[5, 0.8], [8.6, 2.2], [8.6, 5.4], [7.4, 7.8], [5, 9.4], [2.6, 7.8], [1.4, 5.4], [1.4, 2.2]])], COLOR)],
      { size: 16 },
    ),
  },
  {
    id: 'shape-cloud',
    title: '云朵',
    cim: pointGraphicSymbol(
      [
        gFill([circleRing(3.4, 5.6, 1.9, 22)], rgb(96, 125, 139)),
        gFill([circleRing(5.5, 4.6, 2.4, 26)], rgb(96, 125, 139)),
        gFill([circleRing(7.1, 5.7, 1.7, 22)], rgb(96, 125, 139)),
        gFill([rect(2.0, 5.7, 8.0, 7.4)], rgb(96, 125, 139)),
      ],
      { size: 18 },
    ),
  },
  {
    id: 'shape-drop',
    title: '水滴',
    cim: pointGraphicSymbol(
      [
        gFill([closeRing([[5, 0.8], [8.2, 6.4], [1.8, 6.4]])], rgb(30, 136, 229)),
        gFill([circleRing(5, 6.4, 3.2, 26)], rgb(30, 136, 229)),
      ],
      { size: 16 },
    ),
  },
  {
    id: 'shape-flame',
    title: '火焰',
    cim: pointGraphicSymbol(
      [
        gFill(
          [
            closeRing([
              [5.2, 0.8], [6.4, 3.2], [8.1, 4.9], [8.4, 6.8], [7.4, 8.5], [5.2, 9.3],
              [3.0, 8.6], [1.9, 7.1], [2.0, 5.6], [3.0, 4.2], [3.9, 3.4], [4.0, 5.0], [5.2, 4.6],
            ]),
          ],
          rgb(245, 124, 0),
        ),
        gFill([closeRing([[5.1, 5.6], [6.0, 7.0], [5.4, 8.3], [4.4, 8.1], [3.9, 7.0], [4.4, 6.1]])], rgb(255, 202, 40)),
      ],
      { size: 16 },
    ),
  },
  {
    id: 'shape-bolt',
    title: '闪电',
    cim: pointGraphicSymbol(
      [gFill([closeRing([[5.8, 0.8], [2.3, 5.4], [4.6, 5.4], [3.7, 9.4], [7.7, 4.2], [5.4, 4.2]])], rgb(255, 179, 0))],
      { size: 16 },
    ),
  },
  {
    id: 'shape-moon',
    title: '月牙',
    cim: pointGraphicSymbol(
      [gFill([circleRing(5, 5, 4.3, 30), circleRing(6.2, 4.1, 3.5, 28, true)], rgb(253, 216, 53))],
      { size: 16 },
    ),
  },
  {
    id: 'shape-sun',
    title: '太阳',
    cim: pointGraphicSymbol(
      [
        gCircle(5, 5, 2.2, rgb(255, 193, 7)),
        gStroke(
          Array.from({ length: 8 }, (_, i) => {
            const a = (i * Math.PI) / 4
            return [
              [round(5 + 3.1 * Math.cos(a)), round(5 + 3.1 * Math.sin(a))],
              [round(5 + 4.6 * Math.cos(a)), round(5 + 4.6 * Math.sin(a))],
            ]
          }),
          rgb(255, 152, 0),
          1.2,
        ),
      ],
      { size: 16 },
    ),
  },
  {
    id: 'shape-flower',
    title: '花朵',
    cim: pointGraphicSymbol(
      [
        ...Array.from({ length: 5 }, (_, i) => {
          const a = ((i * 72 - 90) * Math.PI) / 180
          return gCircle(round(5 + 2.4 * Math.cos(a)), round(5 + 2.4 * Math.sin(a)), 1.8, rgb(236, 64, 122))
        }),
        gCircle(5, 5, 1.4, rgb(255, 202, 40)),
      ],
      { size: 16 },
    ),
  },
  { id: 'shape-gear', title: '齿轮', cim: pointGraphicSymbol([gFill(gearRings(), rgb(96, 125, 139))], { size: 16 }) },
  {
    id: 'shape-flag',
    title: '旗帜',
    cim: pointGraphicSymbol(
      [
        gFill([rect(2.8, 1.0, 3.5, 9.2)], DEEP_INK),
        gFill([closeRing([[3.5, 2.0], [7.9, 2.6], [7.2, 3.9], [7.9, 5.2], [3.5, 4.7]])], rgb(211, 47, 47)),
      ],
      { size: 16 },
    ),
  },
  {
    id: 'shape-bubble',
    title: '气泡',
    cim: pointGraphicSymbol(
      [
        gFill(
          [
            closeRing([[2.2, 1.8], [7.8, 1.8], [8.3, 2.3], [8.3, 6.3], [7.8, 6.8], [4.3, 6.8], [2.0, 9.0], [2.6, 6.8], [1.7, 6.3], [1.7, 2.3]]),
          ],
          COLOR,
        ),
        gCircle(3.6, 4.3, 0.55, WHITE),
        gCircle(5, 4.3, 0.55, WHITE),
        gCircle(6.4, 4.3, 0.55, WHITE),
      ],
      { size: 16 },
    ),
  },
  {
    id: 'shape-leaf',
    title: '树叶',
    cim: pointGraphicSymbol(
      [
        gFill(
          [
            closeRing([
              [5.2, 1.1], [7.5, 2.5], [8.5, 5.0], [7.7, 7.3], [5.4, 9.0],
              [3.2, 7.8], [1.9, 5.4], [2.4, 3.2], [3.5, 2.0],
            ]),
          ],
          rgb(56, 142, 60),
        ),
        gStroke([[[2.9, 7.9], [7.2, 3.1]]], WHITE, 0.8),
      ],
      { size: 17 },
    ),
  },
  {
    id: 'shape-home',
    title: '房屋',
    cim: pointGraphicSymbol(
      [
        gFill([closeRing([[5, 1.3], [9.2, 4.9], [8.0, 4.9], [8.0, 8.8], [2.0, 8.8], [2.0, 4.9], [0.8, 4.9]])], rgb(230, 81, 0)),
        gFill([rect(4.15, 6.0, 5.85, 8.8)], WHITE),
      ],
      { size: 17 },
    ),
  },
  {
    id: 'shape-crown',
    title: '皇冠',
    cim: pointGraphicSymbol(
      [gFill([closeRing([[1.4, 7.7], [0.9, 3.0], [3.4, 5.0], [5, 2.1], [6.6, 5.0], [9.1, 3.0], [8.6, 7.7]])], rgb(250, 179, 0)), gFill([rect(1.4, 7.9, 8.6, 9.1)], rgb(245, 158, 11))],
      { size: 17 },
    ),
  },
]

/* —— 符号对 —— */
const symbolPairs = [
  {
    id: 'pair-arrows-lr',
    title: '左右箭头',
    cim: pointGraphicSymbol(
      [
        gFill([closeRing([[0.4, 5], [2.7, 3.1], [2.7, 6.9]])], COLOR),
        gFill([rect(2.5, 4.3, 4.5, 5.7)], COLOR),
        gFill([closeRing([[9.6, 5], [7.3, 3.1], [7.3, 6.9]])], rgb(245, 158, 11)),
        gFill([rect(5.5, 4.3, 7.5, 5.7)], rgb(245, 158, 11)),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'pair-arrows-ud',
    title: '上下箭头',
    cim: pointGraphicSymbol(
      [
        gFill([closeRing([[5, 0.8], [8.2, 3.6], [1.8, 3.6]])], COLOR),
        gFill([closeRing([[5, 9.2], [8.2, 6.4], [1.8, 6.4]])], COLOR),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'pair-inout',
    title: '进出箭头',
    cim: pointGraphicSymbol(
      [
        gFill([closeRing([[8.7, 3.2], [5.9, 1.5], [5.9, 4.9]])], COLOR),
        gFill([rect(1.2, 2.6, 6.2, 3.8)], COLOR),
        gFill([closeRing([[1.3, 6.8], [4.1, 5.1], [4.1, 8.5]])], rgb(245, 158, 11)),
        gFill([rect(3.8, 6.2, 8.8, 7.4)], rgb(245, 158, 11)),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'pair-plus-minus',
    title: '加减号',
    cim: pointGraphicSymbol(
      [
        gFill([rect(1.5, 1.8, 3.1, 8.2)], COLOR),
        gFill([rect(0.5, 4.3, 4.1, 5.7)], COLOR),
        gFill([rect(5.9, 4.3, 9.5, 5.7)], rgb(211, 47, 47)),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'pair-check-cross',
    title: '对勾叉号',
    cim: pointGraphicSymbol(
      [
        gStroke([[[0.5, 4.8], [1.9, 6.2], [4.0, 3.4]]], rgb(46, 125, 50), 1.35),
        gStroke([[[6.0, 3.4], [9.4, 6.8]], [[9.4, 3.4], [6.0, 6.8]]], rgb(211, 47, 47), 1.35),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'pair-info-warning',
    title: '信息警示',
    cim: pointGraphicSymbol(
      [
        gCircle(2.6, 5, 2.0, rgb(2, 119, 189)),
        gCircle(2.6, 3.9, 0.35, WHITE),
        gFill([rect(2.3, 4.5, 2.9, 6.4)], WHITE),
        gFill([closeRing([[7.4, 2.6], [9.6, 7.3], [5.2, 7.3]])], rgb(245, 158, 11)),
        gFill([rect(7.1, 4.3, 7.7, 6.0)], WHITE),
        gCircle(7.4, 6.6, 0.35, WHITE),
      ],
      { size: 15 },
    ),
  },
  {
    id: 'pair-dots',
    title: '双圆点',
    cim: pointGraphicSymbol([gCircle(2.8, 5, 1.9, COLOR), gCircle(7.2, 5, 1.9, rgb(245, 158, 11))], { size: 15 }),
  },
  {
    id: 'pair-rings',
    title: '双圆环',
    cim: pointGraphicSymbol([gRing(2.9, 5, 1.9, COLOR, 1.1), gRing(7.1, 5, 1.9, rgb(211, 47, 47), 1.1)], { size: 15 }),
  },
]

/* —— 动画（CIM 符号动画，浏览器不支持动画时显示首帧） —— */
const animated = [
  {
    id: 'anim-spin-star',
    title: '旋转星形',
    cim: (() => {
      const cim = pointGraphicSymbol([gCircle(5, 5, 4.5, rgb(245, 158, 11)), gFill([starAt(5, 5, 2.9, 1.25)], WHITE)], { size: 17 })
      cim.symbolLayers[0].markerGraphics.push({
        type: 'CIMMarkerGraphic',
        geometry: {
          rings: [circleRing(4.7, 4.7, 0.6, 12), circleRing(8.2, 5.3, 0.35, 10)],
        },
        symbol: { type: 'CIMPolygonSymbol', symbolLayers: [solidFill(WHITE)] },
      })
      cim.symbolLayers[0].animations = [{ type: 'CIMSymbolAnimationRotation', duration: 4, toRotation: 360 }]
      return cim
    })(),
  },
  {
    id: 'anim-pulse-dot',
    title: '脉冲圆点',
    cim: (() => {
      const cim = pointGraphicSymbol([gRing(5, 5, 4.1, rgb(239, 68, 68), 0.9), gCircle(5, 5, 2.4, rgb(239, 68, 68))], { size: 16 })
      cim.symbolLayers[0].animations = [
        { type: 'CIMSymbolAnimationSize', duration: 1.6, toSize: 20 },
        { type: 'CIMSymbolAnimationTransparency', duration: 1.6, toTransparency: 65 },
      ]
      return { ...cim, symbolLayers: [{ ...cim.symbolLayers[0], animatedSymbolProperties: { ...cim.symbolLayers[0].animatedSymbolProperties, duration: 1.6 } }] }
    })(),
  },
  {
    id: 'anim-blink-flag',
    title: '闪烁标记',
    cim: (() => {
      const cim = pointGraphicSymbol(
        [gFill([teardropRing()], rgb(37, 99, 235), WHITE, 0.45), gCircle(5, 4.0, 1.35, WHITE)],
        { size: 18, animated: true },
      )
      cim.symbolLayers[0].animations = [{ type: 'CIMSymbolAnimationTransparency', duration: 1.4, toTransparency: 75 }]
      return cim
    })(),
  },
]

/* ------------------------------------------------------------------ */
/* Line symbol helpers (all authored from scratch, CIMLineSymbol)      */
/* Note CIM layer order: index 0 draws on TOP, later indices underneath. */
/* ------------------------------------------------------------------ */

const rgbLine = (r, g, b, a = 255) => [r, g, b, a]
const LWHITE = rgbLine(255, 255, 255)
const LDARK = rgbLine(55, 65, 81)
const LBLACK = rgbLine(31, 41, 55)
const LGREY = rgbLine(120, 135, 145)
const LRAIL = rgbLine(75, 75, 78)

const strokeLayer = (width, color = COLOR, extra = {}) => ({
  type: 'CIMSolidStroke',
  enable: true,
  width,
  color,
  capStyle: 'Round',
  joinStyle: 'Round',
  ...extra,
})

const dashedStroke = (width, dash, color = COLOR, extra = {}) =>
  strokeLayer(width, color, {
    effects: [{ type: 'CIMGeometricEffectDashes', dashTemplate: dash, lineDashEnding: 'NoConstraint' }],
    ...extra,
  })

const offsetStroke = (width, offset, color = COLOR, dash) =>
  strokeLayer(width, color, {
    effects: [
      { type: 'CIMGeometricEffectOffset', offset },
      ...(dash ? [{ type: 'CIMGeometricEffectDashes', dashTemplate: dash, lineDashEnding: 'NoConstraint' }] : []),
    ],
  })

const waveStroke = (width, amplitude, period, waveform = 'Sinus', color = COLOR) =>
  strokeLayer(width, color, {
    capStyle: 'Butt',
    effects: [{ type: 'CIMGeometricEffectWave', amplitude, period, waveform }],
  })

/** CIMVectorMarker placed along the line at fixed spacing. */
const lineMarker = ({ rings, paths, size = 8, placement, color = COLOR, outline }) => {
  const layers = []
  if (outline) layers.push(strokeLayer(outline.width ?? 1, outline.color ?? LWHITE))
  if (rings) layers.push({ type: 'CIMSolidFill', enable: true, color })
  const graphics = []
  if (rings) graphics.push({ type: 'CIMMarkerGraphic', geometry: { rings }, symbol: { type: 'CIMPolygonSymbol', symbolLayers: layers } })
  if (paths) {
    graphics.push({
      type: 'CIMMarkerGraphic',
      geometry: { paths },
      symbol: { type: 'CIMLineSymbol', symbolLayers: [strokeLayer(outline?.width ?? 1.4, outline?.color ?? color)] },
    })
  }
  return {
    type: 'CIMVectorMarker',
    enable: true,
    size,
    frame: { xmin: 0, ymin: 0, xmax: 10, ymax: 10 },
    ...(placement ? { markerPlacement: placement } : {}),
    markerGraphics: graphics,
  }
}

const extPlacement = (extremityPlacement) => ({
  type: 'CIMMarkerPlacementAtExtremities',
  extremityPlacement,
  angleToLine: true,
  keepUpright: false,
})
const alongPlacement = (step) => ({
  type: 'CIMMarkerPlacementAlongLineSameSize',
  angleToLine: true,
  keepUpright: false,
  placementTemplate: [step],
})
const ratioPlacement = (positions) => ({
  type: 'CIMMarkerPlacementAtRatioPositions',
  angleToLine: true,
  positionArray: positions,
})

const lineCim = (symbolLayers) => ({ type: 'CIMLineSymbol', symbolLayers })

// Geometry shapes in 10x10 marker frame (CIM y-up: (0,10) top-left, arrow points +x)
const ARROW_SOLID = closeRing([[1.5, 1.5], [9, 5], [1.5, 8.5]])
const ARROW_SLIM = closeRing([[3, 2], [9, 5], [3, 8], [3, 6.1], [0.5, 6.1], [0.5, 3.9], [3, 3.9]])
const ARROW_HOLLOW = closeRing([[1.5, 1.5], [9, 5], [1.5, 8.5], [2.5, 5]])
const ARROW_BLOCK = closeRing([[0.5, 3.2], [5, 3.2], [5, 1.4], [9.5, 5], [5, 8.6], [5, 6.8], [0.5, 6.8]])
const RING_10 = closeRing(circleRing(5, 5, 4, 28).slice(0, -1))
const DOT_10 = closeRing(circleRing(5, 5, 4.4, 28).slice(0, -1))
const SQUARE_10 = rect(1.6, 1.6, 8.4, 8.4)

const line = [
  { id: 'line-solid', title: '实线', cim: lineSymbol({ width: 2 }) },
  { id: 'line-dash', title: '虚线', cim: lineSymbol({ width: 2, dash: [6, 4] }) },
  { id: 'line-dot', title: '点线', cim: lineSymbol({ width: 2, dash: [1, 3] }) },
  { id: 'line-dash-dot', title: '点划线', cim: lineSymbol({ width: 2, dash: [8, 3, 1, 3] }) },
  { id: 'line-long-dash', title: '长虚线', cim: lineSymbol({ width: 2, dash: [12, 5] }) },
  { id: 'line-dash-dense', title: '密虚线', cim: lineSymbol({ width: 2, dash: [3, 2] }) },
  { id: 'line-thin', title: '细实线', cim: lineSymbol({ width: 1 }) },
  { id: 'line-wide', title: '粗实线', cim: lineSymbol({ width: 4 }) },
  { id: 'line-dash-wide', title: '粗虚线', cim: lineSymbol({ width: 3.5, dash: [8, 5] }) },
  { id: 'line-double-dot', title: '双点划线', cim: lineSymbol({ width: 1.8, dash: [9, 3, 1, 3, 1, 3] }) },
  { id: 'line-long-dash-dot', title: '长点划线', cim: lineSymbol({ width: 1.8, dash: [14, 4, 2, 4] }) },
  { id: 'line-short-dash', title: '短虚线', cim: lineSymbol({ width: 2, dash: [4, 3] }) },
]

/* Arrows — modeled after MapViewer's vector Arrows gallery (arrows of varying head, shaft, dash & density). */
const lineArrows = [
  { id: 'la-end', title: '末端箭头', cim: lineCim([strokeLayer(1.6), lineMarker({ rings: [ARROW_SOLID], size: 9, placement: extPlacement('JustEnd') })]) },
  { id: 'la-start', title: '起点箭头', cim: lineCim([strokeLayer(1.6), lineMarker({ rings: [ARROW_SOLID], size: 9, placement: extPlacement('JustBegin') })]) },
  { id: 'la-both', title: '双向箭头', cim: lineCim([strokeLayer(1.6), lineMarker({ rings: [ARROW_SOLID], size: 9, placement: extPlacement('Both') })]) },
  { id: 'la-thin-end', title: '细线箭头', cim: lineCim([strokeLayer(1), lineMarker({ rings: [ARROW_SOLID], size: 7, placement: extPlacement('JustEnd') })]) },
  { id: 'la-thick-end', title: '粗线箭头', cim: lineCim([strokeLayer(3), lineMarker({ rings: [ARROW_SOLID], size: 12, placement: extPlacement('JustEnd') })]) },
  { id: 'la-block', title: '宽体箭头', cim: lineCim([strokeLayer(2), lineMarker({ rings: [ARROW_BLOCK], size: 12, placement: extPlacement('JustEnd') })]) },
  { id: 'la-hollow', title: '空心箭头', cim: lineCim([strokeLayer(1.6), lineMarker({ rings: [ARROW_HOLLOW], size: 11, placement: extPlacement('JustEnd'), color: LWHITE, outline: { width: 1.2, color: COLOR } })]) },
  { id: 'la-chevron', title: '燕尾箭头', cim: lineCim([strokeLayer(1.5), lineMarker({ paths: [[[1.5, 8.5], [8, 5], [1.5, 1.5]]], size: 11, placement: extPlacement('JustEnd'), outline: { width: 1.5, color: COLOR } })]) },
  { id: 'la-dashed-end', title: '虚线箭头', cim: lineCim([dashedStroke(1.6, [7, 4]), lineMarker({ rings: [ARROW_SOLID], size: 9, placement: extPlacement('JustEnd') })]) },
  { id: 'la-dotted-end', title: '点线箭头', cim: lineCim([dashedStroke(2.2, [0.4, 4], COLOR, { capStyle: 'Round' }), lineMarker({ rings: [ARROW_SOLID], size: 8, placement: extPlacement('JustEnd') })]) },
  { id: 'la-dash-both', title: '虚线双箭头', cim: lineCim([dashedStroke(1.5, [8, 4]), lineMarker({ rings: [ARROW_SOLID], size: 8, placement: extPlacement('Both') })]) },
  { id: 'la-flow', title: '流线箭头', cim: lineCim([strokeLayer(1.2), lineMarker({ rings: [ARROW_SOLID], size: 6.5, placement: alongPlacement(15) })]) },
  { id: 'la-flow-dense', title: '密集箭头', cim: lineCim([strokeLayer(1), lineMarker({ rings: [ARROW_SOLID], size: 5.5, placement: alongPlacement(10) })]) },
  { id: 'la-chevron-flow', title: '折线流向', cim: lineCim([strokeLayer(1.2), lineMarker({ paths: [[[2.5, 8.5], [7.5, 5], [2.5, 1.5]]], size: 7, placement: alongPlacement(13), outline: { width: 1.4, color: COLOR } })]) },
  { id: 'la-mid-arrow', title: '中部箭头', cim: lineCim([strokeLayer(1.8), lineMarker({ rings: [ARROW_SOLID], size: 10, placement: ratioPlacement([0.5]) })]) },
  { id: 'la-double-mid', title: '双中箭头', cim: lineCim([strokeLayer(1.6), lineMarker({ rings: [ARROW_SOLID], size: 8, placement: ratioPlacement([0.33, 0.67]) })]) },
  { id: 'la-end-dot', title: '圆点端线', cim: lineCim([strokeLayer(1.8), lineMarker({ rings: [DOT_10], size: 7, placement: extPlacement('JustEnd') })]) },
  { id: 'la-two-dots', title: '双圆点端线', cim: lineCim([strokeLayer(1.8), lineMarker({ rings: [DOT_10], size: 7, placement: extPlacement('Both') })]) },
]

/* Dashed line — modeled after MapViewer's Dashed line set (dash ratios, round/square caps, waves, sawtooth). */
const lineDashed = [
  { id: 'ld-fine-dash', title: '细虚线', cim: lineCim([dashedStroke(1, [5, 4])]) },
  { id: 'ld-short-dash', title: '短节虚线', cim: lineCim([dashedStroke(2, [4, 4])]) },
  { id: 'ld-long-dash', title: '长节虚线', cim: lineCim([dashedStroke(2, [16, 6])]) },
  { id: 'ld-wide-gap', title: '疏间隔虚线', cim: lineCim([dashedStroke(1.8, [7, 11])]) },
  { id: 'ld-heavy-dash', title: '粗虚线', cim: lineCim([dashedStroke(4, [10, 6])]) },
  { id: 'ld-square-dot', title: '方点线', cim: lineCim([dashedStroke(2.6, [2, 4], COLOR, { capStyle: 'Butt' })]) },
  { id: 'ld-round-bead', title: '圆珠线', cim: lineCim([dashedStroke(3, [0.2, 6.5], COLOR, { capStyle: 'Round' })]) },
  { id: 'ld-fine-bead', title: '细圆珠线', cim: lineCim([dashedStroke(2.2, [0.2, 4.5], COLOR, { capStyle: 'Round' })]) },
  { id: 'ld-dash-two-dot', title: '双点虚线', cim: lineCim([dashedStroke(1.8, [8, 3, 1, 3, 1, 3])]) },
  { id: 'ld-dot-dash', title: '点重线', cim: lineCim([dashedStroke(1.6, [1, 3, 8, 3])]) },
  { id: 'ld-long-chain', title: '长链点线', cim: lineCim([dashedStroke(1.5, [14, 4, 1.5, 4])]) },
  { id: 'ld-paired-dash', title: '成对虚线', cim: lineCim([dashedStroke(1.8, [4, 3, 4, 8])]) },
  { id: 'ld-triple-bead', title: '三点一线', cim: lineCim([dashedStroke(1.8, [8, 4, 1.2, 3, 1.2, 3, 1.2, 4])]) },
  { id: 'ld-sinus', title: '波浪线', cim: lineCim([waveStroke(1.6, 1.8, 15)]) },
  { id: 'ld-sinus-dense', title: '密波浪线', cim: lineCim([waveStroke(1.4, 1.4, 10)]) },
  { id: 'ld-square-wave', title: '方波线', cim: lineCim([waveStroke(1.5, 1.8, 13, 'Square')]) },
  { id: 'ld-triangle-wave', title: '锯齿线', cim: lineCim([waveStroke(1.5, 2, 11, 'Triangle')]) },
  { id: 'ld-rail-ticks', title: '刻度线', cim: lineCim([strokeLayer(1.2), lineMarker({ paths: [[[5, 1], [5, 9]]], size: 6, placement: alongPlacement(9), outline: { width: 1.1, color: COLOR } })]) },
  { id: 'ld-accent-dash', title: '双色虚线', cim: lineCim([dashedStroke(1.8, [6, 6], rgbLine(234, 88, 12)), dashedStroke(1.8, [6, 6], COLOR, { offsetAlongLine: 6 })]) },
]

/* Transportation — modeled after MapViewer's Transportation set (cased roads, double lines, railways, metro & station lines). */
const lineTransportation = [
  { id: 'lt-cased-white', title: '白芯道路', cim: lineCim([strokeLayer(3, LWHITE), strokeLayer(5.2, LDARK)]) },
  { id: 'lt-highway', title: '高速公路', cim: lineCim([strokeLayer(3.2, rgbLine(255, 204, 60)), strokeLayer(5.6, rgbLine(80, 60, 20))]) },
  { id: 'lt-orange-road', title: '橙色干道', cim: lineCim([strokeLayer(3, rgbLine(255, 145, 0)), strokeLayer(5, rgbLine(140, 70, 20))]) },
  { id: 'lt-blue-road', title: '蓝色线路', cim: lineCim([strokeLayer(3.2, rgbLine(30, 136, 229)), strokeLayer(5, LWHITE)]) },
  { id: 'lt-red-road', title: '红色干线', cim: lineCim([strokeLayer(3.5, rgbLine(211, 47, 47)), strokeLayer(5.2, LWHITE)]) },
  { id: 'lt-black-road', title: '黑色粗线', cim: lineCim([strokeLayer(4.5, LBLACK)]) },
  { id: 'lt-grey-road', title: '灰色粗线', cim: lineCim([strokeLayer(4, LGREY)]) },
  { id: 'lt-double-teal', title: '双实线', cim: lineCim([offsetStroke(1.5, 2.6), offsetStroke(1.5, -2.6)]) },
  { id: 'lt-double-black', title: '黑色双线', cim: lineCim([offsetStroke(1.6, 2.6, LBLACK), offsetStroke(1.6, -2.6, LBLACK)]) },
  { id: 'lt-double-grey', title: '灰色双线', cim: lineCim([offsetStroke(1.5, 2.8, LGREY), offsetStroke(1.5, -2.8, LGREY)]) },
  { id: 'lt-triple-rail', title: '三线铁路', cim: lineCim([strokeLayer(1.1, LRAIL), offsetStroke(1.4, 3, LBLACK), offsetStroke(1.4, -3, LBLACK)]) },
  { id: 'lt-railway', title: '轨枕铁路', cim: lineCim([dashedStroke(5.2, [1.2, 5.5], LWHITE, { capStyle: 'Butt' }), strokeLayer(4.2, LRAIL, { capStyle: 'Butt' })]) },
  { id: 'lt-tunnel', title: '双线隧道', cim: lineCim([offsetStroke(1.4, 2.8, LDARK, [6, 4]), offsetStroke(1.4, -2.8, LDARK, [6, 4])]) },
  { id: 'lt-bridge', title: '桥梁', cim: lineCim([strokeLayer(2, LBLACK), offsetStroke(1.8, 3, LBLACK), offsetStroke(1.8, -3, LBLACK)]) },
  { id: 'lt-metro-purple', title: '紫色地铁', cim: lineCim([strokeLayer(3.6, rgbLine(142, 36, 170))]) },
  { id: 'lt-metro-cyan', title: '青色地铁', cim: lineCim([strokeLayer(3.6, rgbLine(0, 150, 160))]) },
  { id: 'lt-metro-red', title: '红色地铁', cim: lineCim([strokeLayer(3.6, rgbLine(220, 50, 60))]) },
  { id: 'lt-metro-dash', title: '虚线轨交', cim: lineCim([dashedStroke(3.2, [10, 5], rgbLine(0, 150, 160))]) },
  { id: 'lt-sq-station', title: '方站公交线', cim: lineCim([lineMarker({ rings: [SQUARE_10], size: 7.5, placement: alongPlacement(17), color: COLOR, outline: { width: 0.9, color: LWHITE } }), strokeLayer(2, LGREY)]) },
  { id: 'lt-ring-station', title: '环站地铁线', cim: lineCim([lineMarker({ rings: [RING_10], size: 8.5, placement: alongPlacement(17), color: LWHITE, outline: { width: 1.3, color: COLOR } }), strokeLayer(2.2, COLOR)]) },
  { id: 'lt-red-terminus', title: '圆终点线', cim: lineCim([strokeLayer(2.2, rgbLine(210, 60, 60)), lineMarker({ rings: [DOT_10], size: 8, placement: extPlacement('JustEnd'), color: rgbLine(210, 60, 60) })]) },
  { id: 'lt-air-route', title: '航空虚线', cim: lineCim([dashedStroke(1.8, [9, 5], rgbLine(25, 118, 210)), lineMarker({ rings: [ARROW_SOLID], size: 8, placement: extPlacement('JustEnd'), color: rgbLine(25, 118, 210) })]) },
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
    categories: [
      { id: 'point-basic', title: '基本形状', family: '经典符号', items: basic },
      { id: 'point-animated', title: '动画', family: '矢量符号', items: animated },
      { id: 'point-arrows', title: '箭头', family: '矢量符号', items: arrows },
      { id: 'point-pins', title: '图钉', family: '矢量符号', items: pins },
      { id: 'point-poi', title: 'POI', family: '矢量符号', items: poi },
      { id: 'point-poi-basic', title: 'POI 基础', family: '矢量符号', items: poiBasic },
      { id: 'point-shapes', title: '形状', family: '矢量符号', items: shapes },
      { id: 'point-symbol-pairs', title: '符号对', family: '矢量符号', items: symbolPairs },
    ],
  },
  {
    geometry: 'line',
    title: '线符号',
    categories: [
      { id: 'line-basic', title: '基本线型', family: '经典符号', items: line },
      { id: 'line-arrows', title: 'Arrows', family: '矢量符号', items: lineArrows },
      { id: 'line-dashed', title: 'Dashed line', family: '矢量符号', items: lineDashed },
      { id: 'line-transportation', title: 'Transportation', family: '矢量符号', items: lineTransportation },
    ],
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
