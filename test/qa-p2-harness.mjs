/**
 * QA P2 独立测试共享辅助（不挂在 package.json，由 qa-p2-independent-*.mjs 引用）：
 * - 支持 useState/useRef/useEffect/useMemo/useId 的多实例隔离 hooks shim 源码生成；
 * - React 元素树遍历与文本提取辅助。
 */
import fs from 'node:fs'
import path from 'node:path'

export const posix = p => p.replace(/\\/g, '/')

export function writeHookShims(tmpDir) {
  const reactShim = path.join(tmpDir, 'react-shim.mjs')
  const reactDomShim = path.join(tmpDir, 'react-dom-shim.mjs')
  fs.writeFileSync(reactShim, [
    'let active = null',
    'let idSeq = 0',
    'export const Fragment = Symbol.for("react.fragment")',
    'export function createElement(type, props, ...children) {',
    '  const kids = children.flat(Infinity).filter(c => c !== null && c !== undefined && typeof c !== "boolean")',
    '  return { type, props: { ...(props || {}), children: kids } }',
    '}',
    'export function useState(init) {',
    '  const inst = active',
    '  const i = inst.cursor++',
    '  if (!inst.slots[i]) inst.slots[i] = { kind: "state", value: typeof init === "function" ? init() : init }',
    '  const slot = inst.slots[i]',
    '  const setState = v => {',
    '    if (!inst.mounted) return',
    '    const next = typeof v === "function" ? v(slot.value) : v',
    '    if (!Object.is(next, slot.value)) { slot.value = next; inst.dirty = true }',
    '  }',
    '  return [slot.value, setState]',
    '}',
    'export function useRef(init) {',
    '  const inst = active',
    '  const i = inst.cursor++',
    '  if (!inst.slots[i]) inst.slots[i] = { kind: "ref", value: { current: init } }',
    '  return inst.slots[i].value',
    '}',
    'export function useId() {',
    '  const inst = active',
    '  const i = inst.cursor++',
    '  if (!inst.slots[i]) inst.slots[i] = { kind: "id", value: ":rshim" + (++idSeq) + ":" }',
    '  return inst.slots[i].value',
    '}',
    'export function useMemo(fn, deps) {',
    '  const inst = active',
    '  const i = inst.cursor++',
    '  const prev = inst.slots[i]',
    '  const same = prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, j) => Object.is(d, prev.deps[j]))',
    '  if (same) return prev.value',
    '  const value = fn()',
    '  inst.slots[i] = { kind: "memo", deps, value }',
    '  return value',
    '}',
    'export function useEffect(fn, deps) {',
    '  const inst = active',
    '  const i = inst.cursor++',
    '  const prev = inst.slots[i]',
    '  const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]))',
    '  inst.slots[i] = { kind: "effect", deps, cleanup: prev ? prev.cleanup : undefined }',
    '  if (changed) inst.pending.push({ index: i, fn })',
    '}',
    'export function __mount(comp, props) {',
    '  const inst = { slots: [], cursor: 0, pending: [], dirty: true, mounted: true, props }',
    '  let lastOut = null',
    '  const flush = () => {',
    '    if (!inst.mounted) return lastOut',
    '    let guard = 0',
    '    do {',
    '      inst.dirty = false',
    '      inst.cursor = 0',
    '      inst.pending = []',
    '      active = inst',
    '      try { lastOut = comp(inst.props) } finally { active = null }',
    '      const batch = inst.pending',
    '      inst.pending = []',
    '      for (const item of batch) {',
    '        const slot = inst.slots[item.index]',
    '        if (!slot) continue',
    '        if (typeof slot.cleanup === "function") { try { slot.cleanup() } catch {} slot.cleanup = undefined }',
    '        const cleanup = item.fn()',
    '        slot.cleanup = typeof cleanup === "function" ? cleanup : undefined',
    '      }',
    '    } while (inst.mounted && (inst.dirty || inst.pending.length) && ++guard < 30)',
    '    return lastOut',
    '  }',
    '  return {',
    '    render(nextProps) { if (!inst.mounted) return lastOut; if (nextProps !== undefined) inst.props = nextProps; inst.dirty = true; return flush() },',
    '    flush,',
    '    get output() { return lastOut },',
    '    unmount() {',
    '      if (!inst.mounted) return',
    '      inst.mounted = false',
    '      active = null',
    '      for (const s of inst.slots) {',
    '        if (s && s.kind === "effect" && typeof s.cleanup === "function") { try { s.cleanup() } catch {} s.cleanup = undefined }',
    '      }',
    '    },',
    '  }',
    '}',
    'export default { createElement, useState, useRef, useEffect, useMemo, useId, Fragment }',
  ].join('\n') + '\n', 'utf8')
  fs.writeFileSync(reactDomShim, [
    'export const createPortal = (node) => node',
    'export default { createPortal }',
  ].join('\n') + '\n', 'utf8')
  return { reactShim, reactDomShim }
}

export function walk(node, acc = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return acc
  if (Array.isArray(node)) {
    for (const child of node) walk(child, acc)
    return acc
  }
  if (typeof node !== 'object') return acc
  acc.push(node)
  if (node.props && Array.isArray(node.props.children)) walk(node.props.children, acc)
  return acc
}

export function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.props && Array.isArray(node.props.children)) return node.props.children.map(textOf).join('')
  return ''
}

export function findByLabel(rootNode, label) {
  return walk(rootNode).find(n => n.props && n.props['aria-label'] === label)
}

export function findButtonByText(rootNode, label) {
  return walk(rootNode).find(n => n.type === 'button' && textOf(n).trim() === label)
}
