import { createElement } from "react"

export interface CurrentSymbolCardProps {
  /** 缩略图 HTML（如 CIM 实时渲染预览）。 */
  thumbHtml?: string
  /** 自定义缩略图节点（如内置符号 SVG 色块），优先级高于 thumbHtml。 */
  preview?: any
  name: string
  subtitle?: string
  disabled?: boolean
  editExpanded?: boolean
  onChangeSymbol: (event: { currentTarget: HTMLElement }) => void
  onEditStyle: () => void
}

/** 通用「当前符号」卡片：CIM 与内置符号共用，支持更换符号与展开/滚动到内联修改样式。 */
export function CurrentSymbolCard(props: CurrentSymbolCardProps) {
  return createElement(
    "div",
    { className: "dsh-geo-cs-wrap" },
    createElement(
      "div",
      { className: "dsh-geo-cs-head" },
      createElement("span", { className: "dsh-geo-style-label" }, "当前符号"),
      props.subtitle ? createElement("span", { className: "dsh-geo-cs-badge" }, props.subtitle) : null,
    ),
    createElement(
      "button",
      {
        type: "button",
        className: "dsh-geo-cim-current-card",
        disabled: props.disabled,
        title: props.disabled ? "该图层暂不支持更换符号" : "点击打开符号库更换符号",
        onClick: props.onChangeSymbol,
      },
      createElement(
        "span",
        { className: "dsh-geo-cim-current-thumb" },
        props.preview ?? (props.thumbHtml
          ? createElement("span", { className: "dsh-geo-symbol-cim", dangerouslySetInnerHTML: { __html: props.thumbHtml } })
          : null),
      ),
      createElement("span", { className: "dsh-geo-cim-current-name", title: props.name }, props.name),
      createElement("span", { className: "dsh-geo-cim-current-arrow", "aria-hidden": true }, "›"),
    ),
    createElement(
      "div",
      { className: "dsh-geo-cs-actions" },
      createElement(
        "button",
        {
          type: "button",
          className: "dsh-geo-mini dsh-geo-cs-change-btn",
          disabled: props.disabled,
          onClick: props.onChangeSymbol,
        },
        "更换符号",
      ),
      createElement(
        "button",
        {
          type: "button",
          className: "dsh-geo-mini dsh-geo-cs-edit-btn",
          "aria-expanded": Boolean(props.editExpanded),
          title: "展开下方内联样式参数并滚动到编辑位置",
          onClick: props.onEditStyle,
        },
        "修改样式",
      ),
    ),
  )
}
