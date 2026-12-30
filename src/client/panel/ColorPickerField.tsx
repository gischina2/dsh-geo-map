import { createElement, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  addSavedColor,
  hsvToHex,
  hsvToRgb,
  isValidHex,
  loadSavedColors,
  parseHex,
  persistSavedColors,
  removeSavedColor,
  rgbToHex,
  rgbToHsv,
  toHex6,
  type HSV,
} from '../map/colorConvert'

export interface ColorPickerFieldProps {
  color?: string
  onChange: (color: string) => void
  /** 可选：透明度滑块回调（0..1）。主回调始终输出 6 位 #rrggbb，绝不把 8 位 hex 写入 color。 */
  onAlphaChange?: (alpha: number) => void
  initialAlpha?: number
  disabled?: boolean
  title?: string
  className?: string
}

/** 轻量非模态颜色选择器：S–V 方块 + 色相条 + HEX / RGB / HSV 双向换算 + 透明度 + localStorage 已保存色。 */
export function ColorPickerField(props: ColorPickerFieldProps) {
  const currentHex = toHex6(props.color ?? '#2dd4bf', '#2dd4bf')
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })
  const [hsv, setHsv] = useState<HSV>(() => rgbToHsv(parseHex(currentHex)!))
  const [hexDraft, setHexDraft] = useState(currentHex)
  const [hexError, setHexError] = useState('')
  const [tab, setTab] = useState<'rgb' | 'hsv'>('rgb')
  const [alphaPct, setAlphaPct] = useState(() => Math.round((props.initialAlpha ?? 1) * 100))
  const [saved, setSaved] = useState<string[]>(() => loadSavedColors())
  const [removeMode, setRemoveMode] = useState(false)
  const [saveNotice, setSaveNotice] = useState('')

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const svRef = useRef<HTMLDivElement | null>(null)
  const hueRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) {
      setHsv(rgbToHsv(parseHex(currentHex)!))
      setHexDraft(currentHex)
      setHexError('')
    }
  }, [currentHex, open])

  useEffect(() => {
    if (!open) return
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const emitHsv = (next: HSV) => {
    setHsv(next)
    const hex = hsvToHex(next)
    setHexDraft(hex)
    setHexError('')
    props.onChange(hex)
  }

  const applyHex = (hex: string) => {
    const rgb = parseHex(hex)
    if (!rgb) {
      setHexDraft(hex)
      setHexError('颜色格式无效：请输入 #rgb 或 #rrggbb（如 #ff6600）')
      return
    }
    const normalized = rgbToHex(rgb)
    setHsv(rgbToHsv(rgb))
    setHexDraft(normalized)
    setHexError('')
    props.onChange(normalized)
  }

  const trackPointer = (containerRef: { current: HTMLDivElement | null }, compute: (rx: number, ry: number) => HSV) => {
    const move = (ev: PointerEvent | { clientX: number; clientY: number }) => {
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) return
      const rx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
      const ry = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
      emitHsv(compute(rx, ry))
    }
    const onMove = (ev: PointerEvent) => move(ev)
    const onUp = () => {
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
    }
    return {
      onPointerDown: (ev: any) => {
        if (props.disabled) return
        ev.preventDefault()
        move(ev)
        document.addEventListener('pointermove', onMove)
        document.addEventListener('pointerup', onUp)
      },
    }
  }

  const svHandlers = trackPointer(svRef, (rx, ry) => ({ h: hsv.h, s: Math.round(rx * 10000) / 100, v: Math.round((1 - ry) * 10000) / 100 }))
  const hueHandlers = trackPointer(hueRef, rx => ({ h: Math.round(rx * 36000) / 100, s: hsv.s, v: hsv.v }))

  const rgbNow = hsvToRgb(hsv)
  const pureHueHex = hsvToHex({ h: hsv.h, s: 100, v: 100 })

  const updatePopoverPosition = () => {
    if (typeof window === 'undefined') return
    const trigger = triggerRef.current
    if (!trigger || typeof trigger.getBoundingClientRect !== 'function') return
    const rect = trigger.getBoundingClientRect()
    const vw = window.innerWidth || 1280
    const vh = window.innerHeight || 600
    const margin = 8
    const popEl = popoverRef.current
    const width = popEl?.offsetWidth || 248
    const maxH = Math.max(160, vh - margin * 2)
    const height = Math.min(popEl?.offsetHeight || 440, maxH)
    const left = Math.max(margin, Math.min(rect.left, vw - width - margin))
    const belowTop = rect.bottom + 6
    const aboveTop = rect.top - 6 - height
    let top: number
    if (belowTop + height <= vh - margin) top = belowTop
    else if (aboveTop >= margin) top = aboveTop
    else top = Math.max(margin, Math.min(belowTop, vh - height - margin))
    setPos(prev => (prev.left === left && prev.top === top ? prev : { left, top }))
  }

  // 打开后按实测高度校正位置，并在窗口缩放、外层滚动、切换页签/色板增减时保持完整可见
  useEffect(() => {
    if (!open) return
    updatePopoverPosition()
    const onReposition = () => updatePopoverPosition()
    window.addEventListener?.('resize', onReposition)
    document.addEventListener?.('scroll', onReposition, true)
    return () => {
      window.removeEventListener?.('resize', onReposition)
      document.removeEventListener?.('scroll', onReposition, true)
    }
  }, [open, tab, saved.length, hexError])

  const openPopover = () => {
    if (props.disabled) return
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      const width = 260
      const estH = 480
      const vh = window.innerHeight || 600
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
      const belowTop = rect.bottom + 6
      const aboveTop = rect.top - 6 - estH
      const top = belowTop + estH <= vh - 8
        ? belowTop
        : aboveTop >= 8
          ? aboveTop
          : Math.max(8, Math.min(belowTop, vh - estH - 8))
      setPos({ left, top })
    }
    setOpen(true)
  }

  const popover = open
    ? createPortal(
        createElement(
          'div',
          {
            ref: popoverRef,
            className: 'dsh-geo-color-popover',
            role: 'dialog',
            'aria-label': '颜色选择器',
            style: {
              position: 'fixed', left: pos.left, top: pos.top, zIndex: 1200, width: 260, padding: 12,
              maxHeight: 'calc(100vh - 16px)', overflowY: 'auto', boxSizing: 'border-box',
              borderRadius: 10, border: '1px solid var(--geo-border, #cbd5e1)', background: 'var(--geo-widget, #fff)', color: 'var(--geo-fg, #0f172a)',
              boxShadow: '0 10px 30px rgba(15,23,42,0.24)', fontSize: 12,
            },
            onMouseDown: (e: any) => e.stopPropagation(),
          },
          // S-V 方块
          createElement('div', {
            ref: svRef,
            'data-testid': 'sv-square',
            style: {
              position: 'relative', width: '100%', height: 140, borderRadius: 5, cursor: props.disabled ? 'default' : 'crosshair',
              backgroundColor: pureHueHex,
              backgroundImage: 'linear-gradient(to top, rgba(0,0,0,1) 0%, rgba(0,0,0,0) 100%), linear-gradient(to right, rgba(255,255,255,1) 0%, rgba(255,255,255,0) 100%)',
              touchAction: 'none',
            },
            ...svHandlers,
          }, createElement('span', {
            style: {
              position: 'absolute', left: `${hsv.s}%`, top: `${100 - hsv.v}%`, width: 12, height: 12, marginLeft: -6, marginTop: -6,
              borderRadius: '50%', border: '2px solid #fff', boxShadow: '0 0 0 1px rgba(0,0,0,0.55)', pointerEvents: 'none',
            },
          })),
          // 色相条
          createElement('div', {
            ref: hueRef,
            'data-testid': 'hue-bar',
            style: {
              position: 'relative', marginTop: 9, height: 12, borderRadius: 6, cursor: 'crosshair', touchAction: 'none',
              background: 'linear-gradient(to right, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)',
            },
            ...hueHandlers,
          }, createElement('span', {
            style: {
              position: 'absolute', left: `${(hsv.h / 360) * 100}%`, top: -2, width: 6, height: 16, marginLeft: -3, borderRadius: 3,
              background: '#fff', border: '1px solid rgba(0,0,0,0.5)', pointerEvents: 'none',
            },
          })),
          // HEX + 页签
          createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 9, gap: 6 } },
            createElement('span', { style: { fontWeight: 600 } }, '颜色'),
            createElement('div', { style: { display: 'flex', gap: 4 } },
              createElement('button', { type: 'button', className: 'dsh-geo-mini', style: { fontSize: 11.5, padding: '3px 9px', fontWeight: tab === 'rgb' ? 700 : 400 }, onClick: () => setTab('rgb') }, 'RGB'),
              createElement('button', { type: 'button', className: 'dsh-geo-mini', style: { fontSize: 11.5, padding: '3px 9px', fontWeight: tab === 'hsv' ? 700 : 400 }, onClick: () => setTab('hsv') }, 'HSV'),
            ),
          ),
          createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 7 } },
            createElement('span', { style: { color: 'var(--geo-desc)' } }, 'HEX'),
            createElement('input', {
              type: 'text', className: 'dsh-geo-input', value: hexDraft, 'aria-label': 'HEX 颜色值',
              style: { flex: 1, minWidth: 0, fontFamily: 'monospace', fontSize: 12, height: 30, borderColor: hexError ? '#ef4444' : undefined },
              onChange: (e: { target: { value: string } }) => {
                const v = e.target.value
                setHexDraft(v)
                if (isValidHex(v)) applyHex(v)
                else setHexError('HEX 格式应为 #rgb 或 #rrggbb')
              },
              onBlur: () => { if (isValidHex(hexDraft)) applyHex(hexDraft) },
            }),
            createElement('span', { style: { display: 'inline-block', width: 30, height: 30, flex: 'none', borderRadius: 6, background: hsvToHex(hsv), border: '1px solid rgba(0,0,0,0.2)' } }),
          ),
          hexError ? createElement('div', { role: 'alert', style: { color: '#dc2626', fontSize: 11.5, marginTop: 4 } }, hexError) : null,
          tab === 'rgb'
            ? createElement('div', { style: { display: 'flex', gap: 5, marginTop: 6 } },
                ...(['r', 'g', 'b'] as const).map(ch => createElement('label', { key: ch, style: { flex: 1, display: 'flex', alignItems: 'center', gap: 3 } },
                  createElement('span', { style: { textTransform: 'uppercase', fontSize: 11, flex: 'none' } }, ch),
                  createElement('input', {
                    type: 'number', min: 0, max: 255, className: 'dsh-geo-input', value: rgbNow[ch], style: { width: '100%', minWidth: 0, height: 28, padding: '0 5px', fontSize: 12 }, 'aria-label': `RGB ${ch}`,
                    onChange: (e: { target: { value: string } }) => {
                      const n = Number(e.target.value)
                      if (!Number.isFinite(n)) return
                      const next = { ...rgbNow, [ch]: Math.max(0, Math.min(255, n)) }
                      emitHsv(rgbToHsv(next))
                    },
                  }))))
            : createElement('div', { style: { display: 'flex', gap: 5, marginTop: 6 } },
                ...([['h', 0, 360], ['s', 0, 100], ['v', 0, 100]] as Array<[keyof HSV, number, number]>).map(([ch, lo, hi]) => createElement('label', { key: ch, style: { flex: 1, display: 'flex', alignItems: 'center', gap: 3 } },
                  createElement('span', { style: { textTransform: 'uppercase', fontSize: 11, flex: 'none' } }, ch),
                  createElement('input', {
                    type: 'number', min: lo, max: hi, className: 'dsh-geo-input', value: Math.round(hsv[ch] * 10) / 10, style: { width: '100%', minWidth: 0, height: 28, padding: '0 5px', fontSize: 12 }, 'aria-label': `HSV ${ch}`,
                    onChange: (e: { target: { value: string } }) => {
                      const n = Number(e.target.value)
                      if (!Number.isFinite(n)) return
                      emitHsv({ ...hsv, [ch]: Math.max(lo, Math.min(hi, n)) })
                    },
                  })))),
          // 透明度滑块
          createElement('div', { style: { marginTop: 9 } },
            createElement('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 } },
              createElement('span', null, '透明度/不透明度'), createElement('span', null, `${alphaPct}%`)),
            createElement('input', {
              type: 'range', min: 0, max: 100, step: 1, value: alphaPct, className: 'dsh-geo-cim-range', style: { width: '100%' }, 'aria-label': '颜色透明度百分比',
              onChange: (e: { target: { value: string } }) => {
                const pct = Math.max(0, Math.min(100, Number(e.target.value)))
                setAlphaPct(pct)
                if (props.onAlphaChange) props.onAlphaChange(Number((pct / 100).toFixed(3)))
              },
            }),
            props.onAlphaChange ? createElement('div', { style: { fontSize: 11, color: 'var(--geo-desc)', lineHeight: 1.5, marginTop: 2 } }, '主色保持 #rrggbb，透明度单独写入不透明度参数') : null,
          ),
          // 已保存色
          createElement('div', { style: { marginTop: 10, borderTop: '1px solid var(--geo-border, #e2e8f0)', paddingTop: 8 } },
            createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 } },
              createElement('span', { style: { fontSize: 12 } }, '已保存色'),
              createElement('div', { style: { display: 'flex', gap: 4 } },
                createElement('button', {
                  type: 'button', className: 'dsh-geo-mini', title: '保存当前颜色', 'aria-label': '保存当前颜色', style: { padding: '0 6px' },
                  onClick: () => {
                    const next = addSavedColor(saved, hsvToHex(hsv))
                    setSaved(next)
                    const ok = persistSavedColors(next)
                    setSaveNotice(ok ? '' : '浏览器本地存储写入失败，本次仅在当前会话保留')
                  },
                }, '+'),
                removeMode
                  ? createElement('button', { type: 'button', className: 'dsh-geo-mini is-active', title: '完成删除', style: { padding: '0 6px' }, onClick: () => setRemoveMode(false) }, '完成')
                  : createElement('button', { type: 'button', className: 'dsh-geo-mini', title: '删除已保存色', 'aria-label': '删除已保存色模式', disabled: saved.length === 0, style: { padding: '0 6px' }, onClick: () => setRemoveMode(true) }, '-'),
              ),
            ),
            saveNotice ? createElement('div', { role: 'status', style: { fontSize: 11.5, color: '#b45309', marginBottom: 4 } }, saveNotice) : null,
            saved.length === 0
              ? createElement('div', { style: { fontSize: 11.5, color: 'var(--geo-desc)', lineHeight: 1.5 } }, '点击 + 收藏常用颜色（跨会话保存在本机）')
              : createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
                  ...saved.map(c => createElement('button', {
                    key: c, type: 'button', title: removeMode ? `删除 ${c}` : `应用颜色 ${c}`, 'aria-label': `已保存色 ${c}`,
                    style: { width: 26, height: 26, borderRadius: 6, background: c, border: removeMode ? '2px solid #ef4444' : '1px solid rgba(15,23,42,0.25)', cursor: 'pointer', padding: 0 },
                    onClick: () => {
                      if (removeMode) {
                        const next = removeSavedColor(saved, c)
                        setSaved(next)
                        persistSavedColors(next)
                      } else applyHex(c)
                    },
                  }))),
          ),
          createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 8 } },
            createElement('button', { type: 'button', className: 'dsh-geo-btn-primary', style: { fontSize: 12.5, padding: '6px 18px', borderRadius: 7, fontWeight: 600, cursor: 'pointer' }, onClick: () => setOpen(false) }, '完成'),
          ),
        ),
        document.body,
      )
    : null

  return createElement(
    'span',
    { style: { display: 'inline-flex', alignItems: 'center' } },
    createElement('button', {
      ref: triggerRef,
      type: 'button',
      className: `dsh-geo-color-swatch-btn ${props.className ?? ''}`.trim(),
      'data-testid': 'color-picker-trigger',
      title: props.title ?? `颜色 ${currentHex}`,
      'aria-label': props.title ?? '打开颜色选择器',
      disabled: props.disabled,
      onClick: openPopover,
      style: {
        width: 32, height: 26, borderRadius: 6, cursor: props.disabled ? 'not-allowed' : 'pointer', padding: 0,
        border: '1px solid rgba(100,116,139,0.5)', background: currentHex, opacity: props.disabled ? 0.5 : 1,
      },
    }),
    popover,
  )
}
