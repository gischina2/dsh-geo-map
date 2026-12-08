import { createElement, useState } from 'react'

export interface TiandituKeyDialogProps {
  initialKey?: string
  keyMasked?: string
  saving?: boolean
  error?: string | null
  onSave: (key: string) => void
  onClose: () => void
}

export function TiandituKeyDialog(props: TiandituKeyDialogProps) {
  const [key, setKey] = useState(props.initialKey ?? '')

  return createElement(
    'div',
    { className: 'dsh-geo-mask', onMouseDown: event => { if (event.target === event.currentTarget) props.onClose() } },
    createElement(
      'div',
      { className: 'dsh-geo-dialog' },
      createElement(
        'div',
        { className: 'dsh-geo-dialog-head' },
        createElement('h3', null, '配置天地图 Key'),
        createElement(
          'button',
          { className: 'dsh-geo-dialog-close', 'aria-label': '关闭', onClick: props.onClose },
          '×',
        ),
      ),
      createElement(
        'p',
        { className: 'dsh-geo-hint' },
        'Key 由 Host 保存到 DSH 工作区配置，前端不落地明文。',
      ),
      props.keyMasked
        ? createElement('p', { className: 'dsh-geo-hint' }, `当前 Key：${props.keyMasked}`)
        : null,
      createElement('input', {
        className: 'dsh-geo-input',
        type: 'password',
        placeholder: '粘贴天地图 tk 密钥',
        value: key,
        autoFocus: true,
        onChange: (event: { target: { value: string } }) => setKey(event.target.value),
        onKeyDown: (event: { key: string }) => { if (event.key === 'Enter') props.onSave(key.trim()) },
      }),
      createElement(
        'p',
        { className: 'dsh-geo-hint' },
        '提示：天地图 Key 常绑定域名/Referer，localhost 是否可用取决于你的 Key 白名单。',
      ),
      props.error ? createElement('p', { className: 'dsh-geo-dialog-error' }, props.error) : null,
      createElement(
        'div',
        { className: 'dsh-geo-row' },
        createElement('button', { className: 'dsh-geo-btn', onClick: props.onClose }, '取消'),
        createElement(
          'button',
          {
            className: 'dsh-geo-btn dsh-geo-btn-primary',
            disabled: props.saving || key.trim() === '',
            onClick: () => props.onSave(key.trim()),
          },
          props.saving ? '保存中…' : '保存',
        ),
      ),
    ),
  )
}
