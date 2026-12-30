export const PANEL_CSS = `
/* IBM Plex 字体：随插件离线内置，__GEO_FONT_BASE__ 由 installPanelStyles 注入时替换。
   仅覆盖 latin 字形；中文回退到字体族中的系统中文字体，与 GeoLibre 一致。 */
@font-face{font-family:"IBM Plex Sans";font-style:normal;font-weight:400 700;font-display:swap;
  src:url("__GEO_FONT_BASE__/plex/plex-sans-latin.woff2") format("woff2");
  unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
@font-face{font-family:"IBM Plex Mono";font-style:normal;font-weight:400;font-display:swap;src:url("__GEO_FONT_BASE__/plex/plex-mono-400.woff2") format("woff2")}
@font-face{font-family:"IBM Plex Mono";font-style:normal;font-weight:500;font-display:swap;src:url("__GEO_FONT_BASE__/plex/plex-mono-500.woff2") format("woff2")}
@font-face{font-family:"IBM Plex Mono";font-style:normal;font-weight:600;font-display:swap;src:url("__GEO_FONT_BASE__/plex/plex-mono-600.woff2") format("woff2")}
/* ============================================================
   GeoLibre 设计 token（移植自 packages/ui/src/globals.css）
   底层用 HSL 通道变量；--geo-* 作为兼容别名，映射到底层 token，
   使下方所有既有样式引用零改动。明暗各一套，不再跟随 IDE 主题。
   ============================================================ */
.dsh-geo-panel{
  --background:0 0% 100%; --foreground:222.2 84% 4.9%;
  --card:0 0% 100%; --card-foreground:222.2 84% 4.9%;
  --popover:0 0% 100%; --popover-foreground:222.2 84% 4.9%;
  --primary:221.2 83.2% 53.3%; --primary-foreground:210 40% 98%;
  --secondary:220 16% 96%; --secondary-foreground:222.2 47.4% 11.2%;
  --muted:220 16% 96%; --muted-foreground:215.4 16.3% 40%;
  --accent:220 16% 94%; --accent-foreground:222.2 47.4% 11.2%;
  --destructive:0 84.2% 60.2%; --destructive-foreground:210 40% 98%;
  --border:220 15% 88%; --input:220 13% 76%; --ring:221.2 83.2% 53.3%;
  --success:142 71% 45%; --warning:32 95% 44%;
  --radius:6px;
  --elev-penumbra:hsl(220 40% 12% / .06); --elev-umbra:hsl(220 40% 12% / .1);
  --geo-bg:hsl(var(--background)); --geo-fg:hsl(var(--foreground));
  --geo-sidebar:hsl(var(--card)); --geo-widget:hsl(var(--muted));
  --geo-menu-bg:hsl(var(--popover));
  --geo-border:hsl(var(--border));
  --geo-btn-bg:hsl(var(--secondary)); --geo-btn-fg:hsl(var(--secondary-foreground));
  --geo-btn-hover:hsl(var(--accent));
  --geo-primary-bg:hsl(var(--primary)); --geo-primary-fg:hsl(var(--primary-foreground));
  --geo-primary-hover:hsl(var(--primary) / .88);
  --geo-input-bg:hsl(var(--input) / .25); --geo-input-fg:hsl(var(--foreground));
  --geo-hover:hsl(var(--accent) / .7);
  --geo-active-bg:hsl(var(--primary) / .1); --geo-active-fg:hsl(var(--primary));
  --geo-desc:hsl(var(--muted-foreground)); --geo-icon-fg:hsl(var(--muted-foreground));
  --geo-error-fg:hsl(var(--destructive)); --geo-error-bg:hsl(var(--destructive) / .1);
  --geo-error-border:hsl(var(--destructive) / .55);
  color-scheme:light;
  display:flex;flex-direction:column;height:100%;min-height:360px;color:var(--geo-fg);
  background:var(--geo-bg);container-type:inline-size;
  font:13px/1.5 "IBM Plex Sans","Microsoft YaHei",system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;position:relative}
.dsh-geo-map .esri-view-attribution{display:none!important}
.dsh-geo-panel.calcite-mode-dark{
  --background:222 24% 9%; --foreground:210 40% 98%;
  --card:222 22% 12%; --card-foreground:210 40% 98%;
  --popover:222 21% 15%; --popover-foreground:210 40% 98%;
  --primary:217.2 91.2% 59.8%; --primary-foreground:222.2 47.4% 11.2%;
  --secondary:220 18% 20%; --secondary-foreground:210 40% 98%;
  --muted:220 18% 20%; --muted-foreground:215 20.2% 65.1%;
  --accent:220 18% 22%; --accent-foreground:210 40% 98%;
  --destructive:0 62.8% 30.6%; --destructive-foreground:210 40% 98%;
  --border:220 14% 26%; --input:220 12% 38%; --ring:217.2 91.2% 59.8%;
  --success:142 69% 48%; --warning:32 95% 52%;
  --elev-penumbra:hsl(0 0% 0% / .4); --elev-umbra:hsl(0 0% 0% / .55);
  color-scheme:dark}
.dsh-geo-toolbar{position:absolute;bottom:10px;left:50%;transform:translateX(-50%);z-index:40;display:flex;flex-direction:row;align-items:stretch;gap:2px;padding:4px;
  max-width:calc(100% - 20px);overflow-x:auto;overflow-y:hidden;scrollbar-width:none;
  background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:12px;box-shadow:var(--elev-penumbra) 0 4px 12px,var(--elev-umbra) 0 6px 18px}
.dsh-geo-toolbar::-webkit-scrollbar{display:none}
.dsh-geo-tool{display:flex;flex-direction:row;align-items:center;justify-content:center;gap:0;min-width:34px;height:34px;padding:0;
  border:0;border-radius:8px;background:transparent;color:var(--geo-fg);cursor:pointer;font:inherit}
.dsh-geo-tool:hover:not(:disabled){background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-tool:hover:not(:disabled) svg{color:var(--geo-fg)}
.dsh-geo-tool:active:not(:disabled){transform:translateY(1px)}
.dsh-geo-tool:disabled{opacity:.4;cursor:not-allowed}
.dsh-geo-tool.is-accent{color:var(--geo-primary-bg)}
.dsh-geo-tool.is-accent svg{color:var(--geo-primary-bg)}
.dsh-geo-tool.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg)}
.dsh-geo-tool.is-active svg{color:var(--geo-active-fg)}
.dsh-geo-tool svg{color:var(--geo-icon-fg);opacity:1}
/* 底部工具条：纯图标按钮（title / aria-label 提供悬浮提示与无障碍名称） */
.dsh-geo-toolbar .dsh-geo-tool{width:34px;min-width:34px;padding:0;gap:0}
.dsh-geo-divider{width:1px;align-self:center;height:18px;background:var(--geo-border);margin:0 2px}
.dsh-geo-btn{border:1px solid var(--geo-btn-bg);background:var(--geo-btn-bg);color:var(--geo-btn-fg);border-radius:6px;padding:4px 9px;cursor:pointer;font-size:13px}
.dsh-geo-btn:hover:not(:disabled){background:var(--geo-btn-hover)}
.dsh-geo-btn:disabled{opacity:.5;cursor:not-allowed}
.dsh-geo-btn-danger{border-color:var(--geo-error-border);background:var(--geo-error-bg);color:var(--geo-error-fg)}
.dsh-geo-btn-primary{border-color:var(--geo-primary-bg);background:var(--geo-primary-bg);color:var(--geo-primary-fg)}
.dsh-geo-btn-primary:hover:not(:disabled){background:var(--geo-primary-hover)}
.dsh-geo-map-wrap{flex:1;min-height:0;position:relative;display:flex;flex-direction:column}
.dsh-geo-map{flex:1;min-height:0;position:relative;background:var(--geo-bg)}
/* 图层样式生效中：覆盖地图的淡入提示动画（层级低于工具栏/图层开关，不拦截指针）。 */
.dsh-geo-style-apply{position:absolute;inset:0;z-index:45;display:flex;align-items:center;justify-content:center;background:hsl(var(--background) / .46);backdrop-filter:blur(1px);animation:dsh-geo-style-apply-in .18s ease-out}
.dsh-geo-style-apply-card{display:flex;align-items:center;gap:9px;padding:9px 14px;border-radius:999px;
  background:var(--geo-menu-bg);border:1px solid var(--geo-border);box-shadow:var(--elev-umbra) 0 6px 18px;
  font-size:13px;font-weight:600;color:var(--geo-fg);white-space:nowrap}
.dsh-geo-style-apply-spinner{width:14px;height:14px;flex:none;border:2px solid var(--geo-border);border-top-color:var(--geo-primary-bg);
  border-radius:50%;animation:dsh-geo-spin .8s linear infinite}
@keyframes dsh-geo-style-apply-in{from{opacity:0}to{opacity:1}}
/* 三栏工作台：宽面板常驻左右栏，窄面板转为左右抽屉 */
.dsh-geo-workbench{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr);position:relative;overflow:hidden}
.dsh-geo-side{min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;z-index:30;background:var(--geo-sidebar)}
.dsh-geo-side[hidden]{display:none}
.dsh-geo-side-layers{border-right:1px solid var(--geo-border);box-shadow:1px 0 0 hsl(var(--card) / .65),6px 0 24px var(--elev-umbra),2px 0 8px var(--elev-penumbra);container-type:inline-size;container-name:dsh-layers}
.dsh-geo-side-style{border-left:1px solid var(--geo-border);box-shadow:-1px 0 0 hsl(var(--card) / .65),-6px 0 24px var(--elev-umbra),-2px 0 8px var(--elev-penumbra)}
.dsh-geo-side-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:13px 12px 10px;border-bottom:1px solid var(--geo-border);
  font-size:13px;font-weight:700;letter-spacing:.7px;color:var(--geo-desc)}
.dsh-geo-side-close{width:20px;height:20px;display:flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:5px;
  background:transparent;color:var(--geo-desc);font-size:16px;line-height:1;cursor:pointer}
.dsh-geo-side-close:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-side-body{flex:1;min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent}
.dsh-geo-side-layers .dsh-geo-layer-panel{width:100%;max-height:none;border:0;border-radius:0;background:transparent;box-shadow:none}
.dsh-geo-side-layers .dsh-geo-layer-wrap{height:100%}
.dsh-geo-style-panel{display:flex;flex-direction:column;height:100%;min-height:0}
.dsh-geo-style-panel .dsh-geo-style{flex-direction:column;align-items:stretch;gap:8px;padding:10px;background:transparent;border-bottom:0}
.dsh-geo-style-panel .dsh-geo-style .dsh-geo-input{width:100%}
.dsh-geo-style-empty{margin:0;padding:14px 10px;font-size:12.5px;line-height:1.6;color:var(--geo-desc)}
/* 主题菜单：跟随宿主 / 浅色 / 深色 */
.dsh-geo-theme-menu{position:fixed;z-index:9999;display:flex;flex-direction:column;min-width:132px;padding:5px;
  background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:9px;
  box-shadow:var(--elev-penumbra) 0 8px 24px,var(--elev-umbra) 0 8px 24px}
.dsh-geo-theme-menu-item{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:0;border-radius:5px;
  background:transparent;color:var(--geo-fg);font:inherit;font-size:12.5px;text-align:left;cursor:pointer}
.dsh-geo-theme-menu-item svg{color:var(--geo-desc)}
.dsh-geo-theme-menu-item:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-theme-menu-item.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);font-weight:600}
.dsh-geo-theme-menu-item.is-active svg{color:var(--geo-active-fg)}
/* 地图浮层样式 */
/* 底部信息条：参照 GeoLibre footer（等宽小字、细顶边、muted 半透明底、单行不换行） */
.dsh-geo-footer{flex:none;display:flex;align-items:center;gap:16px;height:28px;padding:0 12px;box-sizing:border-box;
  background:hsl(var(--muted) / .4);border-top:1px solid var(--geo-border);color:var(--geo-desc);
  font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;
  font-size:13px;line-height:16px;
  white-space:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}
.dsh-geo-footer::-webkit-scrollbar{display:none}
.dsh-geo-footer>span{flex:none}
.dsh-geo-footer .dsh-geo-info-bbox{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dsh-geo-footer .dsh-geo-info-crs{margin-left:auto}
@container (max-width: 999px){
  .dsh-geo-footer .dsh-geo-info-bbox{display:none}
}
@container (max-width: 759px){
  .dsh-geo-footer .dsh-geo-info-heading,.dsh-geo-footer .dsh-geo-info-tilt{display:none}
}
@container (max-width: 479px){
  .dsh-geo-footer .dsh-geo-info-alt{display:none}
}
@container (max-width: 399px){
  .dsh-geo-footer .dsh-geo-info-crs{display:none}
}
/* 添加数据主按钮与菜单 */
.dsh-geo-tool-add{background:var(--geo-primary-bg);color:var(--geo-primary-fg);font-weight:600;min-width:auto;padding:0 12px 0 9px;gap:6px}
.dsh-geo-tool-add svg{color:var(--geo-primary-fg)}
.dsh-geo-tool-add:hover:not(:disabled){background:var(--geo-primary-bg);filter:brightness(1.07)}
.dsh-geo-tool-add:hover:not(:disabled) svg{color:var(--geo-primary-fg)}
.dsh-geo-add-menu,.dsh-geo-basemap-menu,.dsh-geo-viewmode-menu{position:fixed;z-index:9999;display:flex;flex-direction:column;min-width:132px;padding:5px;
  background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:9px;
  box-shadow:var(--elev-penumbra) 0 8px 24px,var(--elev-umbra) 0 8px 24px}
.dsh-geo-add-menu{min-width:176px}
.dsh-geo-basemap-menu{min-width:148px}
.dsh-geo-viewmode-menu{min-width:96px}
.dsh-geo-menu-sep{height:1px;margin:4px 6px;background:var(--geo-border)}
.dsh-geo-add-menu-item{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:0;border-radius:5px;
  background:transparent;color:var(--geo-fg);font:inherit;font-size:12.5px;text-align:left;cursor:pointer}
.dsh-geo-add-menu-item:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-add-menu-item:disabled{opacity:.45;cursor:not-allowed}
/* 样式面板结构化头部与分区 */
.dsh-geo-style-head{gap:6px}
.dsh-geo-geom-badge{padding:2px 7px;border-radius:999px;background:var(--geo-active-bg);color:var(--geo-active-fg);font-weight:600;text-transform:uppercase;letter-spacing:.4px}
.dsh-geo-style-sub{padding:0 10px 10px;border-bottom:1px solid var(--geo-border);color:var(--geo-desc);
  font-size:11.5px;font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace}
.dsh-geo-style-section{border-bottom:1px solid var(--geo-border)}
.dsh-geo-style-section-head{display:flex;align-items:center;gap:7px;width:100%;padding:10px;border:0;background:transparent;
  color:var(--geo-fg);font:inherit;font-size:13px;font-weight:700;text-align:left;cursor:pointer}
.dsh-geo-style-section-head:hover{background:var(--geo-hover)}
.dsh-geo-style-chev{color:var(--geo-desc);transition:transform .2s}
.dsh-geo-style-section.is-collapsed .dsh-geo-style-chev{transform:rotate(-90deg)}
.dsh-geo-style-sec-badge{margin-left:auto;padding:1px 6px;border-radius:999px;background:var(--geo-active-bg);color:var(--geo-active-fg);
  font-size:11px;font-weight:600}
.dsh-geo-style-section-body{padding:0 10px 12px}
.dsh-geo-style-footer{flex:none;padding:10px;border-top:1px solid var(--geo-border);color:var(--geo-desc);
  font-size:11.5px;text-align:center}
@container (min-width: 1024px){
  .dsh-geo-workbench{grid-template-columns:minmax(0,1fr)}
  .dsh-geo-panel.layers-open .dsh-geo-workbench{grid-template-columns:clamp(272px,22cqw,352px) minmax(0,1fr)}
  .dsh-geo-panel.style-open .dsh-geo-workbench{grid-template-columns:minmax(0,1fr) clamp(316px,24cqw,372px)}
  .dsh-geo-panel.layers-open.style-open .dsh-geo-workbench{grid-template-columns:clamp(272px,22cqw,352px) minmax(0,1fr) clamp(316px,24cqw,372px)}
}
@container (max-width: 1023px){
  .dsh-geo-workbench{grid-template-columns:minmax(0,1fr)}
  .dsh-geo-side{position:absolute;top:0;bottom:0;width:min(clamp(272px,34cqw,320px),86vw);transition:transform .22s ease}
  .dsh-geo-side-layers{left:0;transform:translateX(-101%)}
  .dsh-geo-side-style{right:0;transform:translateX(101%)}
  .dsh-geo-panel.layers-open .dsh-geo-side-layers,.dsh-geo-panel.style-open .dsh-geo-side-style{transform:translateX(0)}
  .dsh-geo-panel.style-open .dsh-geo-side-layers{transform:translateX(-101%)}
}
@container (max-width: 767px){
  .dsh-geo-side{width:min(320px,88vw)}
  .dsh-geo-panel.style-open .dsh-geo-side-layers{transform:translateX(-101%)}
}
.dsh-geo-menu-item{border:0;background:transparent;color:var(--geo-fg);font-size:13px;padding:6px 14px;cursor:pointer;text-align:left;white-space:nowrap}
.dsh-geo-menu-item:hover{background:var(--geo-hover)}
.dsh-geo-menu-item.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);font-weight:600}
.dsh-geo-menu-item.is-disabled,.dsh-geo-menu-item:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-menu-item.is-disabled:hover,.dsh-geo-menu-item:disabled:hover{background:transparent}
.dsh-geo-layer-panel{width:clamp(220px,32vw,340px);max-height:52vh;display:flex;flex-direction:column;overflow:hidden;padding:0;box-sizing:border-box}
.dsh-geo-layer-wrap{display:flex;flex-direction:column;flex:1;min-height:0}
.dsh-geo-layer-view{flex:none;display:flex;align-items:center;gap:4px;padding:5px 6px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-view-btn{flex:none;display:flex;align-items:center;gap:4px;border:1px solid transparent;background:transparent;color:var(--geo-desc);font-size:12.5px;line-height:1.4;padding:3px 8px;border-radius:5px;cursor:pointer;white-space:nowrap}
.dsh-geo-view-btn:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-view-btn.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);border-color:var(--geo-border);font-weight:600}
.dsh-geo-layer-count{margin-left:auto;font-size:11.5px;color:var(--geo-desc);white-space:nowrap}
.dsh-geo-layer-scroll{flex:1;min-height:0;overflow:auto;padding:8px;box-sizing:border-box}
.dsh-geo-layer-list{display:flex;flex-direction:column;gap:4px}
.dsh-geo-layer-empty{margin:0;padding:16px 8px 8px;font-size:12.5px;line-height:1.6;color:var(--geo-desc)}
.dsh-geo-groups{display:flex;flex-direction:column;gap:6px}
.dsh-geo-group{display:flex;flex-direction:column;min-width:0}
.dsh-geo-group-head{display:flex;align-items:center;gap:6px;padding:2px 2px 6px}
.dsh-geo-group-icon{flex:none;display:flex;align-items:center;color:var(--geo-desc)}
.dsh-geo-group-toggle{flex:none;width:18px;height:18px;display:flex;align-items:center;justify-content:center;border:none;background:transparent;color:var(--geo-desc);cursor:pointer;padding:0;border-radius:4px;transition:transform .15s}
.dsh-geo-group-toggle:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-group-toggle.is-collapsed{transform:rotate(-90deg)}
.dsh-geo-group-name{flex:1;min-width:0;font-size:12.5px;font-weight:600;color:var(--geo-fg);white-space:normal;word-break:break-word;line-height:1.35}
.dsh-geo-group-count{flex:none;font-size:11.5px;color:var(--geo-desc)}
.dsh-geo-group-remove{flex:none;width:18px;height:18px;border:none;background:transparent;color:var(--geo-desc);cursor:pointer;font-size:15px;line-height:1;border-radius:4px;padding:0}
.dsh-geo-group-remove:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-group-items{display:flex;flex-direction:column;gap:4px;padding-left:12px}
/* 图层卡片：单行精简布局（手柄、名称、悬浮眼睛、···），功能入口收进菜单与图层属性面板 */
.dsh-geo-layer-item{display:flex;flex-direction:column;min-width:0;padding:8px;border:1px solid var(--geo-border);border-radius:var(--radius);background:var(--geo-bg);transition:border-color .15s,background .15s}
.dsh-geo-layer-item:hover{border-color:hsl(var(--muted-foreground) / .4);background:hsl(var(--muted) / .2)}
.dsh-geo-layer-item.is-active-row{border-color:var(--geo-primary-bg);background:hsl(var(--primary) / .05)}
.dsh-geo-layer-row{display:flex;align-items:center;gap:4px;min-width:0}
.dsh-geo-layer-title{flex:1;min-width:0;font-size:12.5px;font-weight:500;color:var(--geo-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-state{flex:none;width:7px;height:7px;border-radius:50%;color:hsl(var(--primary-foreground))}
.dsh-geo-state.is-loading{background:var(--geo-primary-bg);animation:dsh-geo-pulse 1s ease-in-out infinite}
.dsh-geo-state.is-failed{background:hsl(var(--destructive))}
@keyframes dsh-geo-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.dsh-geo-opacity-label{flex:none;font-size:11.5px;color:var(--geo-desc);white-space:nowrap}
.dsh-geo-opacity-slider{flex:1;min-width:0;height:14px;margin:0;accent-color:var(--geo-primary-bg);cursor:pointer}
.dsh-geo-icon-btn{display:flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--geo-desc);cursor:pointer;line-height:1}
.dsh-geo-icon-btn:hover{background:var(--geo-hover);color:var(--geo-fg)}
/* 图层显隐按钮默认隐藏，鼠标悬浮图层卡片或键盘聚焦时显示；图层已隐藏时保持可见以便恢复显示 */
.dsh-geo-eye{opacity:0;pointer-events:none;transition:opacity .14s ease}
.dsh-geo-layer-item:hover .dsh-geo-eye,.dsh-geo-layer-item:focus-within .dsh-geo-eye,.dsh-geo-eye:focus-visible{opacity:1;pointer-events:auto}
.dsh-geo-eye.is-off{opacity:.65;pointer-events:auto}
.dsh-geo-eye.is-off:hover{opacity:1}
.dsh-geo-eye.is-mixed{opacity:.8;pointer-events:auto}
.dsh-geo-group-row:hover .dsh-geo-eye,.dsh-geo-group-row:focus-within .dsh-geo-eye{opacity:1;pointer-events:auto}
.dsh-geo-row-more{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:22px;padding:0;margin-left:2px;
  border:1px solid var(--geo-border);border-radius:5px;background:transparent;color:var(--geo-fg);font-size:13px;letter-spacing:.5px;line-height:1;cursor:pointer}
.dsh-geo-row-more:hover{background:var(--geo-hover)}
.dsh-geo-view-label{flex:none;display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:5px;
  background:var(--geo-active-bg);color:var(--geo-active-fg);border:1px solid var(--geo-border);
  font-size:12.5px;font-weight:600;line-height:1.4;white-space:nowrap}
.dsh-geo-more{font-size:15px;letter-spacing:.5px}
/* 用户图层组 */
.dsh-geo-group-add-btn{flex:none;display:inline-flex;align-items:center;gap:3px;padding:2px 6px;margin-left:2px;border:1px solid var(--geo-border);border-radius:5px;background:transparent;color:var(--geo-fg);font:inherit;font-size:11.5px;line-height:1.4;cursor:pointer;white-space:nowrap}
.dsh-geo-group-add-btn:hover{background:var(--geo-hover);border-color:var(--geo-primary-bg)}
.dsh-geo-group-block{min-width:0;border:1px solid var(--geo-border);border-radius:var(--radius);background:var(--geo-bg);overflow:hidden;transition:border-color .14s,box-shadow .14s,opacity .14s}
.dsh-geo-group-block.is-dragging{opacity:.45}
.dsh-geo-group-block.is-drop-into{border-color:var(--geo-primary-bg);box-shadow:0 0 0 2px hsl(var(--primary) / .25)}
.dsh-geo-group-block.is-drop-before{box-shadow:0 -2px 0 var(--geo-primary-bg)}
.dsh-geo-group-block.is-drop-after{box-shadow:0 2px 0 var(--geo-primary-bg)}
.dsh-geo-group-row{display:flex;align-items:center;gap:4px;padding:6px 7px;background:hsl(var(--muted) / .32);user-select:none}
.dsh-geo-group-chevron{flex:none;display:flex;align-items:center;justify-content:center;width:16px;height:18px;padding:0;border:0;border-radius:3px;background:transparent;color:var(--geo-desc);cursor:pointer;transition:transform .14s ease}
.dsh-geo-group-chevron:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-group-chevron.is-expanded{transform:rotate(90deg)}
.dsh-geo-group-folder{flex:none;display:flex;align-items:center;color:var(--geo-primary-bg)}
.dsh-geo-group-title{flex:1;min-width:0;font-size:12.5px;font-weight:600;color:var(--geo-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-group-count{flex:none;min-width:16px;padding:0 4px;text-align:center;font-size:11px;line-height:16px;border-radius:8px;background:var(--geo-hover);color:var(--geo-desc)}
.dsh-geo-group-children{display:flex;flex-direction:column;gap:4px;padding:5px 5px 5px 14px;border-top:1px solid var(--geo-border)}
.dsh-geo-layer-item.is-in-group{padding:5px 6px}
.dsh-geo-group-empty-drop{padding:7px 4px;margin:2px 2px 3px;text-align:center;border:1px dashed var(--geo-border);border-radius:5px;font-size:11px;color:var(--geo-desc);line-height:1.4}
.dsh-geo-layer-hint{margin:0 0 4px;padding:0 2px;font-size:11.5px;color:var(--geo-desc);line-height:1.4}
.dsh-geo-grip{flex:none;display:flex;align-items:center;padding:2px;border-radius:4px;color:var(--geo-desc);cursor:grab;opacity:.6}
.dsh-geo-grip:hover{background:var(--geo-hover);color:var(--geo-fg);opacity:1}
.dsh-geo-layer-item.is-dragging{opacity:.4}
.dsh-geo-layer-list .dsh-geo-layer-item.is-drop-before,.dsh-geo-groups .dsh-geo-layer-item.is-drop-before{box-shadow:inset 0 2px 0 var(--geo-primary-bg)}
.dsh-geo-layer-list .dsh-geo-layer-item.is-drop-after,.dsh-geo-groups .dsh-geo-layer-item.is-drop-after{box-shadow:inset 0 -2px 0 var(--geo-primary-bg)}
.dsh-geo-layer-menu{position:fixed;z-index:9999;min-width:160px;padding:4px;background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:8px;box-shadow:var(--elev-penumbra) 0 4px 12px,var(--elev-umbra) 0 8px 22px}
.dsh-geo-layer-menu-item{display:flex;align-items:center;gap:7px;width:100%;padding:5px 9px;border:0;border-radius:5px;background:transparent;color:var(--geo-fg);font:inherit;font-size:13px;text-align:left;white-space:nowrap;cursor:pointer}
.dsh-geo-layer-menu-item:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-layer-menu-item.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);font-weight:600}
.dsh-geo-layer-menu-item:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-layer-menu-item.is-danger{color:var(--geo-error-fg)}
.dsh-geo-layer-menu-item.is-danger:hover:not(:disabled){background:var(--geo-error-bg)}
/* 图层列表随侧栏宽度自适应：窄侧栏收紧卡片间距，极窄时隐藏次要信息 */
@container dsh-layers (max-width: 300px){
  .dsh-geo-layer-scroll{padding:6px}
  .dsh-geo-layer-item{padding:7px}
  .dsh-geo-layer-view{gap:3px;padding:5px 4px}
}
@container dsh-layers (max-width: 252px){
  .dsh-geo-layer-scroll{padding:5px}
  .dsh-geo-layer-item{padding:6px}
  .dsh-geo-opacity-label,.dsh-geo-layer-count{display:none}
  .dsh-geo-view-btn{padding:3px 6px}
}
.dsh-geo-export{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px;padding:6px;background:var(--geo-widget);border:1px solid var(--geo-border);border-radius:6px}
/* 导出图层弹窗 */
.dsh-geo-export-dialog{width:min(520px,100%);display:flex;flex-direction:column;gap:10px}
.dsh-geo-export-sub{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px!important;padding-bottom:8px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-export-body{display:flex;flex-direction:column;gap:8px}
.dsh-geo-export-sec-title{font-size:13px;font-weight:600;color:var(--geo-fg);margin-top:2px}
.dsh-geo-export-formats{display:flex;flex-direction:column;gap:8px}
.dsh-geo-export-option{display:flex;align-items:flex-start;gap:10px;width:100%;padding:10px 12px;border:1px solid var(--geo-border);border-radius:8px;
  background:var(--geo-widget);color:var(--geo-fg);text-align:left;cursor:pointer;font:inherit;box-sizing:border-box;transition:border-color .12s ease,background .12s ease}
.dsh-geo-export-option:hover:not(:disabled){border-color:var(--geo-primary-bg)}
.dsh-geo-export-option.is-selected{border-color:var(--geo-primary-bg);background:var(--geo-active-bg);box-shadow:0 0 0 1px var(--geo-primary-bg) inset}
.dsh-geo-export-option:disabled{opacity:.5;cursor:not-allowed}
.dsh-geo-export-opt-icon{flex:none;display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:7px;background:var(--geo-menu-bg);border:1px solid var(--geo-border);color:var(--geo-primary-bg)}
.dsh-geo-export-opt-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.dsh-geo-export-opt-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:14px}
.dsh-geo-export-opt-head code{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--geo-desc)}
.dsh-geo-export-badge{font-style:normal;padding:1px 6px;border-radius:999px;background:var(--geo-menu-bg);border:1px solid var(--geo-border);color:var(--geo-desc);font-size:11.5px;font-weight:500}
.dsh-geo-export-opt-desc{font-size:12.5px;line-height:1.5;color:var(--geo-desc)}
.dsh-geo-export-radio{flex:none;width:15px;height:15px;margin-top:2px;border-radius:50%;border:1.5px solid var(--geo-border);background:var(--geo-menu-bg);box-sizing:border-box;position:relative}
.dsh-geo-export-option.is-selected .dsh-geo-export-radio{border-color:var(--geo-primary-bg)}
.dsh-geo-export-option.is-selected .dsh-geo-export-radio::after{content:"";position:absolute;inset:3px;border-radius:50%;background:var(--geo-primary-bg)}
.dsh-geo-export-name-row{display:flex;align-items:center;gap:8px}
.dsh-geo-export-name-input{flex:1;min-width:0}
.dsh-geo-export-ext{flex:none;padding:6px 9px;border-radius:6px;background:var(--geo-widget);border:1px solid var(--geo-border);font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:var(--geo-desc)}
.dsh-geo-export-note{font-size:12px!important;line-height:1.55}
.dsh-geo-export-status{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:6px;font-size:12px;line-height:1.5}
.dsh-geo-export-status.is-busy{background:var(--geo-active-bg);color:var(--geo-active-fg)}
.dsh-geo-export-status.is-done{background:rgba(34,197,94,.12);color:#15803d;border:1px solid rgba(34,197,94,.35)}
.calcite-mode-dark .dsh-geo-export-status.is-done{color:#4ade80}
.dsh-geo-export-spinner{width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:dsh-geo-spin .8s linear infinite}
@keyframes dsh-geo-spin{to{transform:rotate(360deg)}}
.dsh-geo-export-foot{padding-top:10px;border-top:1px solid var(--geo-border)}
.dsh-geo-export-foot .dsh-geo-btn{display:inline-flex;align-items:center;gap:6px}
/* 图层属性面板 */
.dsh-geo-properties-panel .dsh-geo-prop-opacity{display:flex;align-items:center;gap:8px}
.dsh-geo-properties-panel .dsh-geo-prop-opacity .dsh-geo-opacity-slider{flex:1}
.dsh-geo-properties-panel .dsh-geo-prop-opacity-input{width:64px;flex:none;padding:4px 6px;text-align:right;font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace}
.dsh-geo-prop-unit{font-size:12px;color:var(--geo-desc)}
.dsh-geo-prop-desc{margin:0 0 10px;font-size:11.5px;line-height:1.6;color:var(--geo-desc)}
.dsh-geo-prop-field{display:flex;flex-direction:column;gap:6px;margin-bottom:12px}
.dsh-geo-prop-label{font-size:12px;font-weight:600;color:var(--geo-fg)}
.dsh-geo-prop-scale-row{display:flex;align-items:center;gap:6px}
.dsh-geo-prop-ratio-prefix{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:var(--geo-desc);flex:none}
.dsh-geo-prop-scale-row .dsh-geo-input{flex:1;min-width:0;padding:5px 8px;font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace}
.dsh-geo-prop-scale-row .dsh-geo-prop-scale-preset{flex:none;width:98px;font-family:"IBM Plex Sans","Microsoft YaHei",sans-serif}
.dsh-geo-prop-hint{margin:0;font-size:11px;color:var(--geo-desc);line-height:1.45}
.dsh-geo-input.is-invalid{border-color:var(--geo-error-fg)}
.dsh-geo-prop-error{margin:2px 0 8px;font-size:11.5px;color:var(--geo-error-fg);line-height:1.5}
.dsh-geo-prop-actions{display:flex;justify-content:flex-end;margin-top:4px}
.dsh-geo-style{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;background:var(--geo-widget);border-bottom:1px solid var(--geo-border)}
.dsh-geo-style-label{font-size:11.5px;color:var(--geo-desc)}
.dsh-geo-color{width:28px;height:20px;padding:0;border:1px solid var(--geo-border);border-radius:4px;background:transparent;cursor:pointer}
.dsh-geo-color:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-style-value{font-size:11.5px;color:var(--geo-desc);min-width:30px;text-align:right}
.dsh-geo-mini{border:none;background:transparent;color:var(--geo-desc);font-size:11.5px;padding:2px 4px;border-radius:4px;cursor:pointer;white-space:nowrap}
.dsh-geo-mini:hover:not(:disabled){background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-mini:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-symbol-btn{display:inline-flex;align-items:center;gap:2px;height:20px;padding:0 4px;border:1px solid var(--geo-border);border-radius:4px;background:transparent;cursor:pointer;color:var(--geo-desc)}
.dsh-geo-symbol-btn:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-symbol-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-symbol-caret{font-size:11px;line-height:1}
/* 已选 CIM 符号的颜色编辑（样式面板返回后仍可改主色 / 填充 / 边框） */
.dsh-geo-cim-colors{flex:1 1 100%;display:flex;flex-direction:column;gap:6px;padding-top:2px}
.dsh-geo-cim-color-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsh-geo-cim-color-ctl{display:inline-flex;align-items:center;gap:6px}
.dsh-geo-cim-hex{font:12px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--geo-desc)}
.dsh-geo-cim-color-actions{display:flex;justify-content:flex-end}
.dsh-geo-cim-reset{border:1px solid var(--geo-border);border-radius:.375rem;padding:2px 8px;background:transparent;transition:background .15s,color .15s}
.dsh-geo-cim-reset:hover{background:var(--geo-hover);color:var(--geo-fg)}
/* CIM 符号详细样式面板（当前符号 / 轮廓宽度 / 实线笔划 / 矢量标记 / 实心填充） */
.dsh-geo-style.is-cim-detail{gap:10px}
.dsh-geo-cim-current{display:flex;flex-direction:column;gap:5px}
.dsh-geo-cim-current-card{display:flex;align-items:center;gap:10px;width:100%;min-height:46px;padding:6px 10px;box-sizing:border-box;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);color:var(--geo-fg);font:inherit;text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.dsh-geo-cim-current-card:hover:not(:disabled){border-color:#0f766e;background:var(--geo-hover)}
.dsh-geo-cim-current-card:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-cim-current-thumb{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;flex:none;border-radius:.375rem;background:var(--geo-bg)}
.dsh-geo-cim-current-thumb .dsh-geo-symbol-cim,.dsh-geo-cim-current-thumb .dsh-geo-symbol-cim img,.dsh-geo-cim-current-thumb .dsh-geo-symbol-cim svg{width:28px;height:28px}
.dsh-geo-cim-current-thumb .dsh-geo-symbol-cim img{object-fit:contain}
.dsh-geo-cim-current-name{flex:1;min-width:0;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-cim-current-arrow{flex:none;color:var(--geo-desc);font-size:16px;line-height:1}
.dsh-geo-cim-field{display:flex;align-items:center;gap:8px;min-height:26px}
.dsh-geo-cim-field-label{flex:none;width:56px;font-size:11.5px;color:var(--geo-desc);white-space:nowrap}
.dsh-geo-cim-field-ctl{flex:1;min-width:0;display:flex;align-items:center;gap:8px}
.dsh-geo-cim-range{flex:1;min-width:0;height:14px;margin:0;accent-color:#0f766e;cursor:pointer}
.dsh-geo-cim-range:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-cim-num{flex:none;display:inline-flex;align-items:center;justify-content:flex-end;gap:3px;width:86px;height:24px;padding:0 5px;box-sizing:border-box;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);color:var(--geo-input-fg)}
.dsh-geo-cim-num-input{width:100%;min-width:0;padding:0;border:0;background:transparent;color:inherit;font:12px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;text-align:right;outline:none}
.dsh-geo-cim-unit{flex:none;font-size:11px;color:var(--geo-desc)}
.dsh-geo-cim-field-ctl .dsh-geo-cim-select{flex:1;min-width:0;width:auto;height:24px;padding:2px 6px;font-size:11px;line-height:1.2}
.dsh-geo-cim-field-hint{flex:1;min-width:0;font-size:11px;color:var(--geo-desc);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-geo-cim-check{flex:none;width:13px;height:13px;margin:0;accent-color:#0f766e;cursor:pointer}
.dsh-geo-cim-check:disabled{opacity:.45;cursor:not-allowed}
/* 点符号锚点 3×3 网格：与标注锚点同一视觉语言 */
.dsh-geo-cim-anchor-grid{display:grid;grid-template-columns:repeat(3,14px);grid-template-rows:repeat(3,14px);gap:2px;padding:2px;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg)}
.dsh-geo-cim-anchor{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;padding:0;border:0;border-radius:2px;background:transparent;cursor:pointer}
.dsh-geo-cim-anchor::after{content:"";width:4px;height:4px;border-radius:50%;background:var(--geo-desc);opacity:.55}
.dsh-geo-cim-anchor:hover:not(:disabled)::after{opacity:1}
.dsh-geo-cim-anchor.is-active::after{width:9px;height:9px;background:var(--glb-accent);opacity:1;box-shadow:0 0 0 2px var(--geo-bg),0 0 0 3px var(--glb-accent)}
.dsh-geo-cim-anchor:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-cim-block{border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-widget);overflow:hidden}
.dsh-geo-cim-block-head{display:flex;align-items:center;gap:6px;width:100%;padding:8px 9px;border:0;background:transparent;color:var(--geo-fg);font:inherit;font-size:12.5px;font-weight:600;text-align:left;cursor:pointer;transition:background .15s}
.dsh-geo-cim-block-head:hover{background:var(--geo-hover)}
.dsh-geo-cim-block-icon{flex:none;width:12px;height:12px;border:1px solid currentColor;border-radius:2px;color:#0f766e}
.dsh-geo-cim-block-icon.is-stroke{background:repeating-linear-gradient(45deg,currentColor 0 1px,transparent 1px 3px)}
.dsh-geo-cim-block-icon.is-marker{background:radial-gradient(currentColor 1px,transparent 1.2px) 0 0/4px 4px}
.dsh-geo-cim-block-icon.is-fill{background:currentColor;opacity:.85}
.dsh-geo-cim-block-title{flex:1;min-width:0}
.dsh-geo-cim-block-chev{flex:none;color:var(--geo-desc);transition:transform .2s}
.dsh-geo-cim-block.is-collapsed .dsh-geo-cim-block-chev{transform:rotate(-90deg)}
.dsh-geo-cim-block-body{display:flex;flex-direction:column;gap:8px;padding:8px 9px 10px;border-top:1px solid var(--geo-border)}
.dsh-geo-cim-block-body .dsh-geo-cim-color-row .dsh-geo-style-label{flex:none;width:56px}
.dsh-geo-symbol-menu{position:fixed;z-index:9999;display:flex;gap:2px;padding:4px;background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:8px;box-shadow:var(--elev-penumbra) 0 4px 12px,var(--elev-umbra) 0 8px 22px}
.dsh-geo-symbol-option{display:flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--geo-fg);cursor:pointer}
.dsh-geo-symbol-option:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-symbol-option:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-symbol-option.is-active{border-color:var(--geo-primary-bg);background:var(--geo-active-bg);color:var(--geo-active-fg)}
/* 自建符号库画廊（GeoLibre 视觉 · 主色 #0f766e）；portal 到 body，需自带主题 token */
.dsh-geo-symbol-gallery{
  --background:0 0% 100%; --foreground:222.2 84% 4.9%;
  --popover:0 0% 100%; --popover-foreground:222.2 84% 4.9%;
  --primary:221.2 83.2% 53.3%; --primary-foreground:210 40% 98%;
  --secondary:220 16% 96%; --secondary-foreground:222.2 47.4% 11.2%;
  --muted:220 16% 96%; --muted-foreground:215.4 16.3% 40%;
  --accent:220 16% 94%; --accent-foreground:222.2 47.4% 11.2%;
  --destructive:0 84.2% 60.2%;
  --border:220 15% 88%; --input:220 13% 76%;
  --elev-penumbra:hsl(220 40% 12% / .06); --elev-umbra:hsl(220 40% 12% / .1);
  --geo-bg:hsl(var(--background)); --geo-fg:hsl(var(--foreground));
  --geo-menu-bg:hsl(var(--popover)); --geo-border:hsl(var(--border));
  --geo-btn-bg:hsl(var(--secondary)); --geo-btn-fg:hsl(var(--secondary-foreground));
  --geo-input-bg:hsl(var(--input) / .25); --geo-input-fg:hsl(var(--foreground));
  --geo-hover:hsl(var(--accent) / .7);
  --geo-active-bg:hsl(var(--primary) / .1); --geo-active-fg:hsl(var(--primary));
  --geo-desc:hsl(var(--muted-foreground));
  color-scheme:light}
.dsh-geo-symbol-gallery.calcite-mode-dark{
  --background:222 24% 9%; --foreground:210 40% 98%;
  --popover:222 21% 15%; --popover-foreground:210 40% 98%;
  --primary:217.2 91.2% 59.8%; --primary-foreground:222.2 47.4% 11.2%;
  --secondary:220 18% 20%; --secondary-foreground:210 40% 98%;
  --muted:220 18% 20%; --muted-foreground:215 20.2% 65.1%;
  --accent:220 18% 22%; --accent-foreground:210 40% 98%;
  --destructive:0 62.8% 30.6%;
  --border:220 14% 26%; --input:220 12% 38%;
  --elev-penumbra:hsl(0 0% 0% / .4); --elev-umbra:hsl(0 0% 0% / .55);
  color-scheme:dark}
.dsh-geo-symbol-gallery{--sg-primary:#0f766e;--sg-primary-soft:rgba(15,118,110,.12);position:fixed;z-index:2147483000;width:300px;max-height:420px;display:flex;flex-direction:column;overflow:hidden;background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:.375rem;box-shadow:var(--elev-penumbra) 0 8px 24px,var(--elev-umbra) 0 16px 40px;font:12px/1.5 "IBM Plex Sans","Microsoft YaHei",system-ui,sans-serif;color:var(--geo-fg)}
.dsh-geo-sg-head{flex:none;display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-sg-title{display:inline-flex;align-items:center;font-weight:600;color:var(--sg-primary)}
.dsh-geo-sg-geo{margin-left:6px;padding:0 6px;border-radius:.375rem;background:var(--sg-primary-soft);color:var(--sg-primary);font-size:11px;font-weight:500;line-height:18px}
.dsh-geo-sg-viewtoggle{display:flex;gap:2px}
.dsh-geo-sg-close{margin-left:4px;width:22px;height:22px;padding:0;border:none;border-radius:.375rem;background:transparent;color:var(--geo-desc);font-size:16px;line-height:20px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.dsh-geo-sg-close:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-sg-viewbtn{width:24px;height:24px;padding:0;border:1px solid transparent;border-radius:.375rem;background:transparent;color:var(--geo-desc);cursor:pointer;transition:background .15s,color .15s}
.dsh-geo-sg-viewbtn:hover{background:var(--geo-hover)}
.dsh-geo-sg-viewbtn.is-active{border-color:var(--sg-primary);background:var(--sg-primary-soft);color:var(--sg-primary)}
.dsh-geo-sg-cat{flex:none;display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-sg-select{flex:1;min-width:0;padding:5px 8px;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);color:var(--geo-input-fg);font-size:12px;outline:none;transition:border-color .15s}
.dsh-geo-sg-select:focus{border-color:var(--sg-primary);box-shadow:0 0 0 2px var(--sg-primary-soft)}
.dsh-geo-sg-body{flex:1 1 auto;min-height:0;overflow:auto;padding:10px}
.dsh-geo-sg-body.is-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;align-content:start}
.dsh-geo-sg-body.is-list{display:flex;flex-direction:column;gap:4px}
.dsh-geo-sg-tile{display:flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:6px;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-bg);color:var(--geo-fg);cursor:pointer;transition:background .15s,border-color .15s}
.dsh-geo-sg-body.is-grid .dsh-geo-sg-tile{flex-direction:column;gap:4px;min-height:76px;padding:6px 4px}
.dsh-geo-sg-body.is-list .dsh-geo-sg-tile{flex-direction:row;justify-content:flex-start;min-height:46px;padding:4px 8px}
.dsh-geo-sg-tile:hover:not(:disabled){background:var(--geo-hover);border-color:var(--sg-primary)}
.dsh-geo-sg-tile:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-sg-tile.is-active{border-color:var(--sg-primary);background:var(--sg-primary-soft);box-shadow:0 0 0 1px var(--sg-primary) inset}
.dsh-geo-sg-thumb{display:flex;align-items:center;justify-content:center;width:44px;height:32px;flex:none}
.dsh-geo-sg-thumb img{width:auto;height:auto;max-width:44px;max-height:30px;object-fit:contain;display:block}
.dsh-geo-sg-thumb svg{width:30px;height:30px;max-width:30px;max-height:30px;object-fit:contain;display:block}
.dsh-geo-sg-thumb.is-loading{border-radius:.375rem;background:var(--geo-hover)}
.dsh-geo-sg-label{font-size:11px;line-height:1.3;color:var(--geo-fg);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-sg-body.is-list .dsh-geo-sg-label{font-size:12px}
.dsh-geo-symbol-cim{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none}
.dsh-geo-symbol-cim img,.dsh-geo-symbol-cim svg{width:16px;height:16px;object-fit:contain;display:block}
.dsh-geo-sg-footer{flex:none;display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-top:1px solid var(--geo-border);color:var(--geo-desc)}
.dsh-geo-sg-count{color:var(--sg-primary)}
.dsh-geo-rename{flex:1;min-width:0;font-size:12.5px;padding:2px 4px;border:1px solid var(--geo-primary-bg);border-radius:4px;background:var(--geo-input-bg);color:var(--geo-input-fg)}
.dsh-geo-error{margin:0;padding:6px 9px;background:var(--geo-error-bg);color:var(--geo-error-fg);font-size:13px;border-bottom:1px solid var(--geo-error-border);display:flex;align-items:center;gap:8px}
.dsh-geo-error>span{flex:1;min-width:0}
.dsh-geo-error-close{margin:0;padding:0 4px;border:none;background:transparent;color:inherit;font-size:16px;line-height:1;cursor:pointer;opacity:.6;transition:opacity .15s}
.dsh-geo-error-close:hover{opacity:1}
.dsh-geo-dialog.dsh-geo-basemap-dialog{width:min(520px,100%);padding:12px;gap:7px;overflow:hidden}
.dsh-geo-basemap-dialog .dsh-geo-dialog-body{flex:1;min-height:0;display:flex;flex-direction:column;gap:7px;
  overflow-y:auto;overflow-x:hidden;scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent}
.dsh-geo-bm-box{display:flex;flex-direction:column;flex:0 0 124px;height:124px;min-height:124px;max-height:124px;
  border:1px solid var(--geo-border);border-radius:8px;background:var(--geo-input-bg);overflow:hidden}
.dsh-geo-bm-head{flex:none;display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1.25fr) 40px;align-items:center;gap:6px;
  padding:6px 10px;font-size:11.5px;color:var(--geo-desc);border-bottom:1px solid var(--geo-border)}
.dsh-geo-bm-op-head{text-align:right}
.dsh-geo-bm-list{display:flex;flex-direction:column;flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:0;
  scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent}
.dsh-geo-bm-list::-webkit-scrollbar,.dsh-geo-dialog-body::-webkit-scrollbar,.dsh-geo-dialog::-webkit-scrollbar{width:6px}
.dsh-geo-bm-list::-webkit-scrollbar-track,.dsh-geo-dialog-body::-webkit-scrollbar-track,.dsh-geo-dialog::-webkit-scrollbar-track{background:transparent}
.dsh-geo-bm-list::-webkit-scrollbar-thumb,.dsh-geo-dialog-body::-webkit-scrollbar-thumb,.dsh-geo-dialog::-webkit-scrollbar-thumb{background:var(--geo-border);border-radius:3px}
.dsh-geo-bm-list::-webkit-scrollbar-thumb:hover,.dsh-geo-dialog-body::-webkit-scrollbar-thumb:hover,.dsh-geo-dialog::-webkit-scrollbar-thumb:hover{background:var(--geo-desc)}
.dsh-geo-bm-keyrow{display:flex;align-items:center;gap:8px}
.dsh-geo-bm-keylabel{flex:none;font-size:13px;font-weight:600;color:var(--geo-fg)}
.dsh-geo-bm-keyrow .dsh-geo-input{flex:1;min-width:0}
.dsh-geo-bm-item{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1.25fr) 40px;align-items:center;gap:6px;
  padding:6px 10px;font-size:13px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-bm-item:last-child{border-bottom:0}
.dsh-geo-bm-item:hover{background:var(--geo-hover)}
.dsh-geo-bm-item.is-disabled{opacity:.55}
.dsh-geo-bm-item.is-disabled:hover{background:transparent}
.dsh-geo-bm-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-bm-url{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;color:var(--geo-desc)}
.dsh-geo-bm-op{display:flex;justify-content:flex-end;color:var(--geo-desc);font-size:11.5px}
.dsh-geo-bm-remove{flex:none;width:20px;height:20px;padding:0;border:none;border-radius:50%;background:transparent;color:var(--geo-desc);font-size:15px;line-height:1;cursor:pointer;opacity:.7}
.dsh-geo-bm-remove:hover{background:var(--geo-error-bg);color:var(--geo-error-fg);opacity:1}
.dsh-geo-bm-section{display:flex;flex-direction:column;gap:5px;border-top:1px solid var(--geo-border);padding-top:6px}
.dsh-geo-bm-section h4{margin:0;font-size:13px;font-weight:600}
.dsh-geo-bm-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.dsh-geo-bm-field{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsh-geo-bm-field-label{font-size:11.5px;color:var(--geo-desc)}
.dsh-geo-mask{position:absolute;inset:0;background:hsl(var(--background) / .28);backdrop-filter:blur(6px) saturate(1.05);-webkit-backdrop-filter:blur(6px) saturate(1.05);display:flex;align-items:center;justify-content:center;z-index:120;padding:16px;box-sizing:border-box}
.dsh-geo-mask.is-blur{background:hsl(var(--background) / .28);backdrop-filter:blur(6px) saturate(1.05);-webkit-backdrop-filter:blur(6px) saturate(1.05)}
.dsh-geo-dialog{width:min(460px,100%);max-height:calc(100% - 32px);overflow:auto;background:var(--geo-menu-bg);border:1px solid var(--geo-border);color:var(--geo-fg);
  scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent;
  border-radius:12px;padding:16px;box-shadow:var(--elev-penumbra) 0 12px 28px,var(--elev-umbra) 0 24px 60px;display:flex;flex-direction:column;gap:10px;box-sizing:border-box}
.dsh-geo-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsh-geo-dialog-head h3{margin:0;font-size:15px;font-weight:600}
.dsh-geo-dialog-close{width:24px;height:24px;display:flex;align-items:center;justify-content:center;padding:0;
  border:0;border-radius:6px;background:transparent;color:var(--geo-desc);font-size:18px;line-height:1;cursor:pointer}
.dsh-geo-dialog-close:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-dialog p{margin:0;color:var(--geo-desc);font-size:13px}
.dsh-geo-dialog-error{margin:0;padding:7px 9px;border-radius:6px;background:var(--geo-error-bg);color:var(--geo-error-fg);border:1px solid var(--geo-error-border);font-size:13px}
/* 弹窗配置：标题输入 + 字段勾选/改名列表 */
.dsh-geo-popup-dialog{width:min(500px,100%)}
.dsh-geo-popup-field{display:flex;flex-direction:column;gap:5px}
.dsh-geo-popup-label{font-size:13px;font-weight:600;color:var(--geo-fg)}
.dsh-geo-popup-input,.dsh-geo-popup-alias{border:1px solid var(--geo-border);border-radius:6px;background:var(--geo-input-bg);color:var(--geo-input-fg);
  padding:5px 8px;font-size:12.5px;outline:none;box-sizing:border-box;min-width:0}
.dsh-geo-popup-input:focus,.dsh-geo-popup-alias:focus{border-color:var(--geo-primary-bg)}
.dsh-geo-popup-section-head{font-size:13px;font-weight:600;color:var(--geo-fg);margin-top:2px}
.dsh-geo-popup-list{display:flex;flex-direction:column;gap:2px;max-height:min(320px,44vh);overflow:auto;border:1px solid var(--geo-border);border-radius:8px;padding:5px}
.dsh-geo-popup-row{display:grid;grid-template-columns:18px minmax(60px,40%) minmax(0,1fr);align-items:center;gap:7px;padding:3px 4px;border-radius:5px}
.dsh-geo-popup-row:hover{background:var(--geo-hover)}
.dsh-geo-popup-row.is-off{opacity:.55}
.dsh-geo-popup-name{font-size:12.5px;color:var(--geo-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-dialog-foot{display:flex;justify-content:flex-end;gap:8px;padding-top:4px;border-top:1px solid var(--geo-border)}
.dsh-geo-dialog-foot .dsh-geo-btn{display:inline-flex;align-items:center;gap:5px}
.dsh-geo-hint{font-size:12.5px;color:var(--geo-desc);line-height:1.5}
.dsh-geo-tabs{display:flex;gap:4px;border-bottom:1px solid var(--geo-border);padding-bottom:4px}
.dsh-geo-tab{border:1px solid transparent;background:transparent;color:var(--geo-desc);font-size:13px;padding:4px 10px;border-radius:6px;cursor:pointer}
.dsh-geo-tab:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-tab.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);border-color:var(--geo-border);font-weight:600}
.dsh-geo-tab-body{display:flex;flex-direction:column;gap:8px;min-height:0}
.dsh-geo-code{margin:0;padding:9px 10px;border:1px solid var(--geo-border);border-radius:8px;background:var(--geo-input-bg);color:var(--geo-input-fg);
  font-size:12.5px;line-height:1.5;max-height:280px;overflow:auto;font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre}
.dsh-geo-dropzone{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:26px 14px;
  border:1.5px dashed var(--geo-border);border-radius:10px;background:var(--geo-input-bg);color:var(--geo-desc);cursor:pointer;text-align:center;transition:border-color .15s,background .15s}
.dsh-geo-dropzone:hover,.dsh-geo-dropzone.is-over{border-color:var(--geo-primary-bg);background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-dropzone strong{color:var(--geo-fg);font-size:14px;font-weight:600}
.dsh-geo-input{width:100%;box-sizing:border-box;background:var(--geo-input-bg);border:1px solid var(--geo-border);color:var(--geo-input-fg);border-radius:6px;padding:7px 9px;font-size:13px}
.dsh-geo-input:focus,.dsh-geo-textarea:focus{outline:none;border-color:var(--geo-primary-bg)}
.dsh-geo-select{appearance:auto;cursor:pointer}
/* 原生下拉弹层（select 的 option / optgroup）不继承面板文字色：
   显式绑定主题 token，配合根节点的 color-scheme 让深/浅色都清晰可读。 */
.dsh-geo-panel select option{background-color:var(--geo-menu-bg);color:var(--geo-fg)}
.dsh-geo-panel select optgroup{background-color:var(--geo-menu-bg);color:var(--geo-desc)}
.dsh-geo-panel select option:disabled{color:var(--geo-desc)}
.dsh-geo-textarea{width:100%;box-sizing:border-box;background:var(--geo-input-bg);border:1px solid var(--geo-border);color:var(--geo-input-fg);border-radius:6px;
  padding:7px 9px;font-size:13px;min-height:130px;resize:vertical;font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace}
.dsh-geo-crumbs{display:flex;flex-wrap:wrap;align-items:center;gap:2px;font-size:12.5px}
.dsh-geo-crumb{border:none;background:transparent;color:var(--geo-primary-bg);cursor:pointer;font-size:12.5px;padding:1px 2px;border-radius:4px;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-crumb:hover{background:var(--geo-hover)}
.dsh-geo-crumb-item{display:flex;align-items:center;gap:2px}
.dsh-geo-crumb-sep{color:var(--geo-desc)}
.dsh-geo-ws-list{display:flex;flex-direction:column;max-height:320px;overflow:auto;border:1px solid var(--geo-border);border-radius:8px;background:var(--geo-input-bg)}
.dsh-geo-ws-row{display:flex;align-items:center;gap:8px;padding:6px 9px;border:none;border-bottom:1px solid var(--geo-border);background:transparent;color:var(--geo-fg);cursor:pointer;text-align:left;font:inherit;font-size:13px}
.dsh-geo-ws-row:last-child{border-bottom:none}
.dsh-geo-ws-row:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-ws-row:disabled{opacity:.5;cursor:not-allowed}
.dsh-geo-ws-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-ws-tag{flex:none;font-size:11.5px;color:var(--geo-desc);border:1px solid var(--geo-border);border-radius:4px;padding:0 4px;white-space:nowrap}
.dsh-geo-ws-tag.is-ok{color:var(--geo-primary-bg);border-color:var(--geo-primary-bg)}
.dsh-geo-row{display:flex;gap:8px;justify-content:flex-end}
.dsh-geo-row.is-start{justify-content:flex-start}
/* 焦点环：WCAG AA，键盘可达 */
.dsh-geo-panel :focus-visible{outline:2px solid hsl(var(--ring));outline-offset:2px}
/* ============================================================
   属性表：参照 GeoLibre 底部停靠面板（标题工具栏 + 紧凑网格 + 状态栏）
   ============================================================ */
.dsh-geo-attr-dock{position:relative;flex:0 0 44%;min-height:170px;max-height:460px;display:flex;flex-direction:column;overflow:hidden;
  background:var(--geo-sidebar);border-top:1px solid var(--geo-border);
  box-shadow:0 -1px 0 hsl(var(--card) / .65),0 -8px 24px var(--elev-umbra)}
.dsh-geo-attr-resize{position:absolute;left:0;right:0;top:0;height:5px;z-index:5;cursor:ns-resize}
.dsh-geo-attr-resize:hover{background:hsl(var(--primary) / .35)}
.dsh-geo-attr-head{flex:none;display:flex;align-items:center;gap:8px;min-height:38px;padding:5px 8px 5px 10px;border-bottom:1px solid var(--geo-border);box-sizing:border-box}
.dsh-geo-attr-title{flex:0 1 auto;min-width:0;display:flex;align-items:center;gap:7px;
  font-size:13px;font-weight:600;color:var(--geo-fg)}
.dsh-geo-attr-title-icon{flex:none;display:flex;align-items:center;color:var(--geo-desc)}
.dsh-geo-attr-title-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-attr-actions{flex:none;display:flex;align-items:center;gap:5px;margin-left:4px}
.dsh-geo-attr-tools{flex:1 1 auto;min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:5px;margin-left:auto}
.dsh-geo-attr-fields{position:relative}
.dsh-geo-attr-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;padding:0 9px;border:1px solid var(--geo-border);border-radius:6px;
  background:var(--geo-widget);color:var(--geo-fg);font:inherit;font-size:12px;line-height:1;white-space:nowrap;cursor:pointer}
.dsh-geo-attr-btn:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-attr-btn svg{flex:none;color:currentColor;opacity:.85}
.dsh-geo-attr-btn.is-primary{background:var(--geo-active-bg);border-color:hsl(var(--primary) / .55);color:var(--geo-active-fg)}
.dsh-geo-attr-btn.is-primary:hover:not(:disabled){background:hsl(var(--primary) / .18)}
.dsh-geo-attr-btn.is-active{background:var(--geo-active-bg);border-color:var(--geo-primary-bg);color:var(--geo-active-fg)}
.dsh-geo-attr-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-attr-iconbtn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:1px solid transparent;border-radius:6px;
  background:transparent;color:var(--geo-desc);cursor:pointer}
.dsh-geo-attr-iconbtn:hover:not(:disabled){background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-attr-iconbtn:disabled{opacity:.4;cursor:not-allowed}
.dsh-geo-attr-close{color:var(--geo-fg)}
.dsh-geo-attr-count{display:inline-flex;align-items:center;justify-content:center;min-width:15px;height:15px;padding:0 3px;border-radius:999px;
  background:var(--geo-primary-bg);color:var(--geo-primary-fg);font-size:11px;font-weight:600}
.dsh-geo-attr-fields-menu{position:absolute;top:calc(100% + 4px);left:0;z-index:12;min-width:176px;max-width:260px;max-height:260px;overflow:auto;padding:4px;
  background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:8px;
  box-shadow:var(--elev-penumbra) 0 8px 20px,var(--elev-umbra) 0 10px 26px;
  scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent}
.dsh-geo-attr-fields-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 6px 5px;border-bottom:1px solid var(--geo-border);
  font-size:11.5px;color:var(--geo-desc)}
.dsh-geo-attr-fields-head button{border:0;background:transparent;padding:0;color:var(--geo-primary-bg);font:inherit;cursor:pointer}
.dsh-geo-attr-fields-head button:hover{text-decoration:underline}
.dsh-geo-attr-field-item{display:flex;align-items:center;gap:7px;padding:5px 6px;border-radius:5px;cursor:pointer;
  font-size:12.5px;color:var(--geo-fg)}
.dsh-geo-attr-field-item:hover{background:var(--geo-hover)}
.dsh-geo-attr-field-item input{flex:none;margin:0;accent-color:var(--geo-primary-bg);cursor:pointer}
.dsh-geo-attr-field-item span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-attr-search{position:relative;flex:none;width:clamp(110px,22cqw,220px);display:flex;align-items:center}
.dsh-geo-attr-search-icon{position:absolute;left:8px;top:50%;transform:translateY(-50%);display:flex;align-items:center;color:var(--geo-desc);pointer-events:none}
.dsh-geo-attr-search input{width:100%;height:28px;box-sizing:border-box;padding:0 24px 0 26px;border:1px solid var(--geo-border);border-radius:6px;
  background:var(--geo-input-bg);color:var(--geo-input-fg);font:inherit;font-size:12px;outline:none}
.dsh-geo-attr-search input:focus{border-color:var(--geo-primary-bg);box-shadow:0 0 0 2px hsl(var(--primary) / .18)}
.dsh-geo-attr-search input::-webkit-search-cancel-button{display:none}
.dsh-geo-attr-search input::placeholder{color:var(--geo-desc)}
.dsh-geo-attr-search-clear{position:absolute;right:5px;top:50%;transform:translateY(-50%);width:20px;height:20px;display:flex;align-items:center;justify-content:center;
  padding:0;border:0;border-radius:4px;background:transparent;color:var(--geo-desc);font-size:14px;line-height:1;cursor:pointer}
.dsh-geo-attr-search-clear:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-attr-body{flex:1;min-height:0;display:flex;overflow:hidden;background:transparent}
.dsh-geo-attr-scroll{flex:1;min-width:0;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent}
.dsh-geo-attr-scroll::-webkit-scrollbar{width:8px;height:8px}
.dsh-geo-attr-scroll::-webkit-scrollbar-thumb{background:var(--geo-border);border-radius:4px}
.dsh-geo-attr-scroll::-webkit-scrollbar-corner{background:transparent}
.dsh-geo-attr-table{border-collapse:separate;border-spacing:0;table-layout:fixed;min-width:100%;
  font-size:12px;color:var(--geo-fg)}
.dsh-geo-attr-table th{position:sticky;top:0;z-index:2;padding:0 10px;height:29px;line-height:28px;background:var(--geo-widget);border-bottom:1px solid var(--geo-border);
  text-align:left;font-weight:600;color:var(--geo-fg);white-space:nowrap;user-select:none}
.dsh-geo-attr-th{cursor:pointer}
.dsh-geo-attr-th:hover{background:var(--geo-hover)}
.dsh-geo-attr-th.is-sorted{color:var(--geo-active-fg);background:var(--geo-active-bg)}
.dsh-geo-attr-th-label{max-width:100%;display:block;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;white-space:nowrap}
.dsh-geo-attr-sort{margin-left:4px;font-size:11px;color:var(--geo-primary-bg)}
.dsh-geo-attr-table th.dsh-geo-attr-index,.dsh-geo-attr-table td.dsh-geo-attr-index{width:40px;min-width:40px;max-width:40px;text-align:left;cursor:default;
  color:var(--geo-desc);font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}
.dsh-geo-attr-table th.dsh-geo-attr-index:hover{background:var(--geo-widget)}
.dsh-geo-attr-table td{padding:0 10px;border-bottom:1px solid hsl(var(--border) / .45);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  font-variant-numeric:tabular-nums;height:27px;line-height:26px}
.dsh-geo-attr-table td.is-null{color:var(--geo-desc);opacity:.7}
.dsh-geo-attr-tr{cursor:pointer}
/* 虚拟滚动占位行：只撑高度，不显示内容 */
.dsh-geo-attr-spacer td{padding:0;border:0;height:auto;line-height:0;background:transparent}
.dsh-geo-attr-tr:hover td{background:var(--geo-hover)}
.dsh-geo-attr-tr.is-selected td{background:var(--geo-active-bg)}
.dsh-geo-attr-tr.is-selected td:first-child{box-shadow:inset 2px 0 0 var(--geo-primary-bg)}
.dsh-geo-attr-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;
  font-size:12.5px;line-height:1.6;color:var(--geo-desc)}
.dsh-geo-attr-state.is-error{color:var(--geo-error-fg)}
.dsh-geo-attr-spinner{width:18px;height:18px;border:2px solid var(--geo-border);border-top-color:var(--geo-primary-bg);border-radius:50%;animation:dsh-geo-spin .8s linear infinite}
@keyframes dsh-geo-spin{to{transform:rotate(360deg)}}
.dsh-geo-attr-retry{padding:4px 12px;border:1px solid var(--geo-border);border-radius:6px;background:var(--geo-bg);color:var(--geo-fg);font:inherit;cursor:pointer}
.dsh-geo-attr-retry:hover{background:var(--geo-hover)}
.dsh-geo-attr-foot{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:5px 10px;border-top:1px solid var(--geo-border);
  background:transparent;font-size:11.5px;color:var(--geo-desc)}
.dsh-geo-attr-trunc{color:var(--warning)}
@container (max-width: 640px){
  .dsh-geo-attr-btn span:not(.dsh-geo-attr-count){display:none}
  .dsh-geo-attr-btn{padding:0 7px}
}
@container (max-width: 520px){
  .dsh-geo-attr-title-text{max-width:140px}
  .dsh-geo-attr-search{width:100px}
}
@container (max-width: 400px){
  .dsh-geo-attr-search{display:none}
}
/* ============================================================
   标注要素 / 标注样式（点 / 线 / 面复用同一套面板与样式）
   ============================================================ */
.dsh-geo-label-editor,.dsh-geo-label-style-editor{
  --glb-accent:#0f766e;--glb-accent-soft:rgba(15,118,110,.12);
  display:flex;flex-direction:column;gap:10px;min-width:0}
.dsh-geo-panel.calcite-mode-dark .dsh-geo-label-editor,.dsh-geo-panel.calcite-mode-dark .dsh-geo-label-style-editor{
  --glb-accent:#2dd4bf;--glb-accent-soft:rgba(45,212,191,.16)}
.dsh-geo-label-style-editor{gap:11px;padding:10px}
.dsh-geo-label-caption{font-size:12.5px;font-weight:500;line-height:1.3;color:var(--geo-fg)}
.dsh-geo-label-hint{margin:0;font-size:11.5px;line-height:1.5;color:var(--geo-desc)}
.dsh-geo-label-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px}
.dsh-geo-label-toggle-text{font-size:13px;color:var(--geo-fg)}
.dsh-geo-switch{position:relative;flex:none;width:34px;height:18px;padding:0;border:0;border-radius:999px;background:var(--geo-border);cursor:pointer;transition:background .15s}
.dsh-geo-switch.is-on{background:var(--glb-accent,var(--geo-primary-bg))}
.dsh-geo-switch:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-switch-thumb{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform .15s}
.dsh-geo-switch.is-on .dsh-geo-switch-thumb{transform:translateX(16px)}
/* 标注类卡片 */
.dsh-geo-label-cards{display:flex;flex-direction:column;gap:8px}
.dsh-geo-label-card{position:relative;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-bg);box-shadow:0 1px 2px rgba(0,0,0,.04)}
.dsh-geo-label-card-head{display:flex;align-items:center;gap:4px;padding:5px 6px 5px 8px}
.dsh-geo-label-collapse{flex:1;min-width:0;display:flex;align-items:center;gap:6px;padding:2px 0;border:0;background:transparent;color:var(--geo-fg);font:inherit;font-size:12.5px;font-weight:600;text-align:left;cursor:pointer}
.dsh-geo-label-collapse:hover .dsh-geo-label-card-name{color:var(--glb-accent)}
.dsh-geo-label-icon{flex:none;color:var(--geo-desc)}
.dsh-geo-label-card-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-label-card-chev{order:1;flex:none;color:var(--geo-desc);font-size:11px;line-height:1;transition:transform .2s}
.dsh-geo-label-card:not(.is-collapsed) .dsh-geo-label-card-chev{transform:rotate(180deg)}
.dsh-geo-label-more{order:2;flex:none;width:28px;height:24px;display:inline-flex;align-items:center;justify-content:center;padding:0 0 7px;border:0;border-radius:4px;background:var(--geo-widget);color:var(--geo-fg);font:inherit;font-size:15px;line-height:1;letter-spacing:1px;cursor:pointer}
.dsh-geo-label-more:hover,.dsh-geo-label-more.is-open{background:var(--geo-hover)}
.dsh-geo-label-menu{position:absolute;right:6px;top:30px;z-index:8;display:flex;flex-direction:column;min-width:112px;padding:4px;background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:.375rem;box-shadow:var(--elev-penumbra) 0 6px 16px,var(--elev-umbra) 0 10px 24px}
.dsh-geo-label-menu-item{width:100%;padding:5px 8px;border:0;border-radius:4px;background:transparent;color:var(--geo-fg);font:inherit;font-size:12.5px;text-align:left;white-space:nowrap;cursor:pointer}
.dsh-geo-label-menu-item:hover{background:var(--geo-hover)}
.dsh-geo-label-menu-item.is-danger{color:var(--geo-error-fg)}
.dsh-geo-label-menu-item.is-danger:hover{background:var(--geo-error-bg)}
.dsh-geo-label-rename{flex:1;min-width:0;height:24px;padding:1px 6px;box-sizing:border-box;border:1px solid var(--glb-accent);border-radius:4px;background:var(--geo-input-bg);color:var(--geo-input-fg);font:inherit;font-size:12.5px;outline:none}
.dsh-geo-label-card-body{display:flex;flex-direction:column;gap:9px;padding:2px 8px 10px}
.dsh-geo-label-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.dsh-geo-label-field-ctl{display:flex;align-items:stretch;gap:4px;min-width:0}
.dsh-geo-label-field-ctl .dsh-geo-label-select{flex:1;min-width:0}
.dsh-geo-label-editor .dsh-geo-input,.dsh-geo-label-style-editor .dsh-geo-input{height:28px;padding:2px 7px;font-size:12.5px;line-height:1.3}
.dsh-geo-label-select{appearance:auto;cursor:pointer}
.dsh-geo-label-code-btn{flex:none;width:30px;height:28px;display:inline-flex;align-items:center;justify-content:center;padding:0;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);color:var(--geo-input-fg);font:11px/1 "IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;cursor:pointer;transition:border-color .15s,background .15s,color .15s}
.dsh-geo-label-code-btn:hover:not(:disabled){border-color:var(--glb-accent);background:var(--geo-hover)}
.dsh-geo-label-code-btn.is-active{border-color:var(--glb-accent);background:var(--glb-accent-soft);color:var(--glb-accent)}
.dsh-geo-label-code-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-label-expr{width:100%;min-height:48px;box-sizing:border-box;padding:6px 8px;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);color:var(--geo-input-fg);font:12px/1.45 "IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;resize:vertical;outline:none}
.dsh-geo-label-expr:focus,.dsh-geo-label-filter-input:focus{border-color:var(--glb-accent);box-shadow:0 0 0 2px var(--glb-accent-soft)}
.dsh-geo-label-picker{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;min-height:28px;padding:3px 8px;box-sizing:border-box;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);color:var(--geo-input-fg);font:inherit;font-size:12.5px;text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.dsh-geo-label-picker:hover:not(:disabled){border-color:var(--glb-accent);background:var(--geo-hover)}
.dsh-geo-label-picker:disabled{opacity:.5;cursor:not-allowed}
.dsh-geo-label-picker-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-label-picker-chev{flex:none;color:var(--geo-desc);font-size:11px;line-height:1}
.dsh-geo-label-filter-row{display:flex;align-items:center;gap:4px;min-width:0}
.dsh-geo-label-filter-row .dsh-geo-label-filter-input{flex:1;min-width:0;height:28px;padding:2px 7px;font-size:12.5px;font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace}
.dsh-geo-label-add{display:inline-flex;align-items:center;justify-content:center;gap:4px;align-self:center;margin-top:2px;padding:4px 13px;border:1px solid var(--geo-border);border-radius:999px;background:var(--geo-bg);color:var(--geo-fg);font:inherit;font-size:12.5px;cursor:pointer;box-shadow:0 1px 2px rgba(0,0,0,.06);transition:border-color .15s,background .15s}
.dsh-geo-label-add:hover:not(:disabled){border-color:var(--glb-accent);background:var(--geo-hover)}
.dsh-geo-label-add:disabled{opacity:.5;cursor:not-allowed}
.dsh-geo-label-add-plus{font-size:14px;line-height:1}
/* 标注样式编辑器 */
.dsh-geo-label-field-row{display:flex;flex-direction:column;gap:5px;min-width:0}
.dsh-geo-label-font-hint{margin:-4px 0 0;font-size:11px;line-height:1.45;color:var(--geo-desc)}
.dsh-geo-label-style-sep{height:1px;margin:1px 0;background:var(--geo-border)}
.dsh-geo-label-num{display:inline-flex;align-items:center;gap:3px;width:100%;height:28px;padding:0 4px 0 6px;box-sizing:border-box;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);color:var(--geo-input-fg)}
.dsh-geo-label-num:focus-within{border-color:var(--glb-accent);box-shadow:0 0 0 2px var(--glb-accent-soft)}
.dsh-geo-label-num.is-compact{flex:none;width:86px}
.dsh-geo-label-num-input{flex:1;min-width:0;width:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;font-size:12.5px;line-height:1.2;outline:none}
.dsh-geo-label-num-unit{flex:none;font-size:11px;color:var(--geo-desc)}
.dsh-geo-label-color-row{display:flex;align-items:center;gap:6px;min-width:0}
.dsh-geo-label-color-field{flex:1;min-width:0;display:flex;align-items:center;gap:6px;height:28px;padding:0 8px 0 4px;box-sizing:border-box;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);cursor:pointer}
.dsh-geo-label-color-field:focus-within{border-color:var(--glb-accent);box-shadow:0 0 0 2px var(--glb-accent-soft)}
.dsh-geo-label-color-input{flex:1;min-width:0;width:100%;height:22px;padding:0;border:0;background:transparent;cursor:pointer;-webkit-appearance:none;appearance:none}
.dsh-geo-label-color-input::-webkit-color-swatch-wrapper{padding:0;height:22px}
.dsh-geo-label-color-input::-webkit-color-swatch{height:22px;border:0;border-radius:2px}
.dsh-geo-label-color-input::-moz-color-swatch{border:0;border-radius:2px}
.dsh-geo-label-color-hex{flex:none;font:11px/1 "IBM Plex Mono",ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--geo-desc)}
.dsh-geo-label-presets{flex:none;display:inline-flex;align-items:center;gap:4px;padding:4px 5px;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg)}
.dsh-geo-label-preset{width:16px;height:16px;padding:0;border:1px solid var(--geo-border);border-radius:2px;cursor:pointer}
.dsh-geo-label-preset:hover{border-color:var(--glb-accent)}
.dsh-geo-label-preset.is-active{border-color:var(--glb-accent);box-shadow:0 0 0 1px var(--glb-accent)}
.dsh-geo-label-slider-row{display:flex;align-items:center;gap:8px;min-width:0}
.dsh-geo-label-slider{flex:1;min-width:0;height:14px;margin:0;accent-color:var(--glb-accent);cursor:pointer}
.dsh-geo-label-offset{display:flex;align-items:flex-start;gap:12px;min-width:0}
.dsh-geo-label-offset-grid{flex:none;display:grid;grid-template-columns:repeat(3,14px);grid-template-rows:repeat(3,14px);gap:7px;padding:8px;border:1px dashed var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg)}
.dsh-geo-label-anchor{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;padding:0;border:0;background:transparent;cursor:pointer}
.dsh-geo-label-anchor::after{content:"";width:4px;height:4px;border-radius:50%;background:var(--geo-desc);opacity:.55}
.dsh-geo-label-anchor:hover::after{opacity:1}
.dsh-geo-label-anchor.is-active::after{width:10px;height:10px;background:var(--glb-accent);opacity:1;box-shadow:0 0 0 2px var(--geo-bg),0 0 0 3px var(--glb-accent)}
.dsh-geo-label-placement-note{flex:none;max-width:72px;padding:6px 8px;border:1px dashed var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg);font-size:12px;line-height:1.4;color:var(--geo-desc)}
.dsh-geo-label-along{flex:none;display:flex;flex-direction:column;gap:3px;padding:5px;border:1px dashed var(--geo-border);border-radius:.375rem;background:var(--geo-input-bg)}
.dsh-geo-label-along-btn{display:block;padding:3px 8px;border:1px solid transparent;border-radius:.25rem;background:transparent;font-size:12px;line-height:1.35;color:var(--geo-desc);text-align:left;white-space:nowrap;cursor:pointer}
.dsh-geo-label-along-btn:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-label-along-btn.is-active{border-color:var(--glb-accent);background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-label-offset-fields{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.dsh-geo-label-offset-field{display:flex;flex-direction:column;gap:4px}
.dsh-geo-label-offset-label{font-size:12px;color:var(--geo-fg)}
.dsh-geo-label-back{flex:none;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;padding:0 1px 2px 0;border:0;border-radius:5px;background:transparent;color:var(--geo-desc);font:inherit;font-size:19px;line-height:1;cursor:pointer}
.dsh-geo-label-back:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-label-style-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 线图层智能制图（参照 GeoScene MapViewer 智能制图面板） */
.dsh-geo-ls-wrap{display:flex;flex-direction:column;gap:10px;margin-bottom:12px;padding:10px;border:1px solid var(--geo-border);border-radius:.5rem;background:var(--geo-widget)}
.dsh-geo-ls-wrap{--glb-accent:#0f766e;--glb-accent-soft:rgba(15,118,110,.12)}
.dsh-geo-panel.calcite-mode-dark .dsh-geo-ls-wrap{--glb-accent:#2dd4bf;--glb-accent-soft:rgba(45,212,191,.16)}
.dsh-geo-ls-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:600;color:var(--geo-fg)}
.dsh-geo-ls-head-title{display:inline-flex;align-items:center;gap:5px;min-width:0}
.dsh-geo-ls-info-tip{position:relative;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;color:var(--geo-desc);cursor:help;border-radius:50%;outline:none}
.dsh-geo-ls-info-tip:hover,.dsh-geo-ls-info-tip:focus-visible{color:var(--glb-accent)}
.dsh-geo-ls-info-bubble{display:none;position:absolute;top:calc(100% + 6px);left:-48px;z-index:80;width:218px;padding:7px 9px;border:1px solid var(--geo-border);border-radius:6px;background:var(--geo-menu-bg,var(--geo-widget));color:var(--geo-fg);font-size:11px;font-weight:400;line-height:1.5;box-shadow:0 6px 18px rgba(0,0,0,.18);white-space:normal;text-align:left;pointer-events:none}
.dsh-geo-ls-info-tip:hover .dsh-geo-ls-info-bubble,.dsh-geo-ls-info-tip:focus-within .dsh-geo-ls-info-bubble{display:block}
.dsh-geo-ls-loading{font-size:11px;font-weight:400;color:var(--geo-desc)}
.dsh-geo-ls-step{display:flex;flex-direction:column;gap:7px}
.dsh-geo-ls-step-title{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;color:var(--geo-fg)}
.dsh-geo-ls-step-num{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;border:1px solid var(--glb-accent);color:var(--glb-accent);font-size:11px;font-weight:700;line-height:1}
.dsh-geo-ls-hint{margin:0;font-size:11.5px;line-height:1.5;color:var(--geo-desc)}
.dsh-geo-ls-field-select{width:100%;height:28px;padding:3px 8px;font-size:11.5px}
.dsh-geo-ls-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.dsh-geo-ls-card{position:relative;display:flex;flex-direction:column;gap:4px;padding:5px;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-menu-bg);color:var(--geo-fg);font:inherit;cursor:pointer;text-align:left;transition:border-color .15s,box-shadow .15s}
.dsh-geo-ls-card:hover:not(:disabled){border-color:var(--glb-accent)}
.dsh-geo-ls-card.is-active{border-color:var(--glb-accent);box-shadow:0 0 0 1px var(--glb-accent)}
.dsh-geo-ls-card:disabled{opacity:.6;cursor:not-allowed}
.dsh-geo-ls-card-preview{display:flex;align-items:center;justify-content:center;height:48px;border-radius:3px;background:var(--geo-bg);overflow:hidden}
.dsh-geo-ls-card-name{font-size:11.5px;line-height:1.35;color:var(--geo-fg);min-height:28px;display:flex;align-items:center}
.dsh-geo-ls-card-check{position:absolute;right:4px;top:4px;width:15px;height:15px;border-radius:3px;background:var(--glb-accent);color:#fff;font-size:11px;line-height:15px;text-align:center}
.dsh-geo-ls-opts{margin-top:0}
.dsh-geo-ls-opts-badge{font-size:11px;color:var(--glb-accent);line-height:1}
.dsh-geo-ls-ramp-group{display:flex;flex-direction:column;gap:6px;padding:2px 0 4px}
.dsh-geo-ls-ramp-row{display:flex;align-items:center;gap:8px}
.dsh-geo-ls-ramp-btn{flex:1;min-width:0;height:14px;padding:0;border:1px solid var(--geo-border);border-radius:3px;cursor:pointer}
.dsh-geo-ls-ramp-btn.is-active{box-shadow:0 0 0 2px var(--geo-widget),0 0 0 3.5px var(--glb-accent)}
.dsh-geo-ls-ramp-btn:disabled{opacity:.5;cursor:not-allowed}
.dsh-geo-ls-ramp-label{flex:none;width:32px;font-size:11px;color:var(--geo-desc);text-align:right}
.dsh-geo-ls-color-ctl{justify-content:flex-end}
.dsh-geo-ls-uv-list{display:flex;flex-direction:column;gap:4px;width:100%;max-height:200px;overflow:auto;padding:2px 0}
.dsh-geo-ls-uv-row{display:flex;align-items:center;gap:7px;font-size:11px;color:var(--geo-fg);min-height:22px}
.dsh-geo-ls-uv-color{flex:none;width:26px;height:16px;padding:0;border:1px solid var(--geo-border);border-radius:3px;cursor:pointer;background:transparent}
.dsh-geo-ls-uv-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-ls-uv-count{flex:none;font-size:11px;color:var(--geo-desc);font-variant-numeric:tabular-nums}

/* 通用当前符号卡片 + 内联色带平铺滚动 + 内联符号参数区 */
.dsh-geo-cs-wrap{display:flex;flex-direction:column;gap:6px}
.dsh-geo-cim-current-thumb>svg{width:22px;height:22px}
.dsh-geo-cs-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
.dsh-geo-cs-badge{font-size:11px;padding:1px 6px;border-radius:999px;background:var(--geo-active-bg);color:var(--geo-active-fg)}
.dsh-geo-cs-actions{display:flex;gap:6px}
.dsh-geo-cs-actions .dsh-geo-mini{flex:1;font-size:11px;padding:4px 8px;border-radius:.375rem;border:1px solid var(--geo-border);background:var(--geo-input-bg);color:var(--geo-fg)}
.dsh-geo-cs-actions .dsh-geo-mini:hover:not(:disabled){border-color:var(--glb-accent,#0f766e);color:var(--geo-fg)}
.dsh-geo-cs-actions .dsh-geo-cs-edit-btn{border-color:var(--glb-accent,#0f766e);color:var(--glb-accent,#0f766e)}
.dsh-geo-style-params-wrap{display:flex;flex-direction:column;gap:10px;scroll-margin-top:10px;padding-top:4px}
.dsh-geo-style-params-head{display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--geo-desc)}
.dsh-geo-ramp-inline{display:flex;flex-direction:column;gap:6px;padding:6px;border:1px solid var(--geo-border);border-radius:.375rem;background:var(--geo-bg)}
.dsh-geo-ramp-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-geo-ramp-cat-select{flex:1;min-width:100px;height:26px;font-size:11px;padding:2px 4px}
.dsh-geo-ramp-flip{font-size:11px;padding:3px 6px;border:1px solid var(--geo-border);border-radius:4px}
.dsh-geo-ramp-count{font-size:11.5px;color:var(--geo-desc)}
.dsh-geo-ramp-scroll{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;max-height:166px;overflow-y:auto;padding-right:2px;align-content:start}
.dsh-geo-ramp-tile{display:flex;flex-direction:column;gap:3px;padding:5px;border:1px solid var(--geo-border);border-radius:.3rem;background:var(--geo-widget);color:var(--geo-fg);font:inherit;text-align:left;cursor:pointer}
.dsh-geo-ramp-tile:hover{border-color:var(--glb-accent,#0f766e)}
.dsh-geo-ramp-tile.is-active{border-color:var(--glb-accent,#0f766e);box-shadow:0 0 0 1px var(--glb-accent,#0f766e)}
.dsh-geo-ramp-bar{display:block;height:14px;border-radius:2px;border:1px solid rgba(15,23,42,.08)}
.dsh-geo-ramp-label{font-size:11.5px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-geo-ls-template-select{width:100%;height:32px;font-size:12px}
.dsh-geo-inline-swatch-btn{width:24px;height:20px;border-radius:4px;border:1px solid rgba(100,116,139,.55);cursor:pointer;padding:0;flex:none}
.dsh-geo-inline-swatch-btn.is-active{outline:2px solid var(--glb-accent,#0f766e);outline-offset:1px}
.dsh-geo-uv-item{display:flex;flex-direction:column;gap:4px}
.dsh-geo-cb-swatch-list{display:flex;flex-direction:column;gap:5px;padding:4px 0}
.dsh-geo-cb-swatch-row{display:flex;align-items:center;gap:8px;font-size:11px}
.dsh-geo-cb-swatch-label{flex:1;color:var(--geo-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-cb-swatch-hex{color:var(--geo-desc);font-family:monospace;font-size:11.5px}
.dsh-geo-inline-style-editor{border:1px solid var(--geo-border);border-radius:.375rem;padding:8px;background:var(--geo-bg);display:flex;flex-direction:column;gap:8px;margin:2px 0 6px}
.dsh-geo-ise-head{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600}
.dsh-geo-ise-head .dsh-geo-mini{font-size:11.5px;padding:2px 6px;border:1px solid var(--geo-border);border-radius:4px;background:var(--geo-input-bg);color:var(--geo-fg);flex-shrink:0;white-space:nowrap}
.dsh-geo-ise-title{flex:1;color:var(--geo-desc);font-weight:400;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-ise-color-row{display:flex;align-items:center;gap:8px}
.dsh-geo-ise-preset-grid{display:grid;grid-template-columns:repeat(9,minmax(0,1fr));gap:4px;flex:1}
.dsh-geo-ise-preset{height:18px;border-radius:3px;border:1px solid rgba(100,116,139,.4);cursor:pointer;padding:0}
/* ============================================================
   可读性与层级刷新（仅样式调整：字号、间距、对比度、圆角；
   不增删任何功能入口，底部工具条结构保持原样）
   ============================================================ */
.dsh-geo-panel{--radius:8px;--primary:175.3 77.4% 26.1%;--ring:175.3 77.4% 26.1%;--glb-accent:#0f766e;--glb-accent-soft:rgba(15,118,110,.12);--geo-active-bg:hsl(var(--primary) / .1);--geo-active-fg:hsl(var(--primary))}
.dsh-geo-panel.calcite-mode-dark{--primary:172.4 66% 50.4%;--primary-foreground:180 84% 8%;--ring:172.4 66% 50.4%;--glb-accent:#2dd4bf;--glb-accent-soft:rgba(45,212,191,.16);--geo-active-bg:hsl(var(--primary) / .16);--geo-active-fg:hsl(var(--primary))}
.dsh-geo-side-body::-webkit-scrollbar,.dsh-geo-dialog::-webkit-scrollbar,.dsh-geo-dialog-body::-webkit-scrollbar{width:8px;height:8px}
.dsh-geo-side-body::-webkit-scrollbar-thumb{background:var(--geo-border);border-radius:4px}
/* 面板头部 */
.dsh-geo-side-head{padding:16px 14px 12px;font-size:13.5px;letter-spacing:.2px;color:var(--geo-fg)}
.dsh-geo-side-head>span:first-child{font-weight:700}
.dsh-geo-side-close{width:26px;height:26px;border-radius:7px;font-size:18px}
.dsh-geo-style-head{gap:8px}
.dsh-geo-geom-badge{padding:2px 8px;font-size:11px;letter-spacing:.7px}
.dsh-geo-style-sub{padding:0 14px 11px;font-size:11.5px;letter-spacing:.1px}
/* 图层面板 */
.dsh-geo-layer-view{gap:6px;padding:8px 8px 7px}
.dsh-geo-view-btn{padding:5px 10px;border-radius:6px;font-size:12.5px}
.dsh-geo-view-label{padding:5px 10px;border-radius:6px;font-size:12.5px}
.dsh-geo-group-add-btn{padding:5px 10px;font-size:12px;border-radius:6px;gap:4px}
.dsh-geo-layer-count{font-size:11.5px}
.dsh-geo-layer-scroll{padding:10px}
.dsh-geo-layer-list{gap:6px}
.dsh-geo-layer-item{padding:9px 10px;border-radius:8px;min-height:42px;justify-content:center;box-sizing:border-box}
.dsh-geo-layer-item.is-in-group{padding:7px 8px}
.dsh-geo-layer-title{font-size:12.5px;font-weight:500;letter-spacing:.1px}
.dsh-geo-row-more{width:26px;height:24px;border-radius:6px;font-size:14px;letter-spacing:.3px;margin-left:4px;border-color:transparent;color:var(--geo-desc)}
.dsh-geo-layer-item:hover .dsh-geo-row-more,.dsh-geo-row-more:hover,.dsh-geo-row-more:focus-visible{border-color:var(--geo-border);color:var(--geo-fg)}
.dsh-geo-groups{gap:8px}
.dsh-geo-group-block{border-radius:8px}
.dsh-geo-group-row{padding:7px 8px;gap:5px}
.dsh-geo-group-title{font-size:12.5px}
.dsh-geo-group-count{min-width:18px;font-size:11px;line-height:18px;border-radius:9px}
.dsh-geo-group-chevron{width:20px;height:20px;border-radius:5px}
.dsh-geo-group-children{gap:6px;padding:6px 6px 6px 12px}
.dsh-geo-group-empty-drop{padding:9px 6px;font-size:11.5px;border-radius:6px}
.dsh-geo-layer-hint{font-size:11.5px;line-height:1.5}
.dsh-geo-grip{padding:3px;opacity:.55}
/* 菜单 */
.dsh-geo-layer-menu,.dsh-geo-add-menu,.dsh-geo-theme-menu,.dsh-geo-symbol-menu,.dsh-geo-basemap-menu,.dsh-geo-viewmode-menu{padding:6px;border-radius:10px}
.dsh-geo-layer-menu{min-width:184px}
.dsh-geo-layer-menu-item{padding:7px 10px;border-radius:6px;font-size:12.5px;gap:8px}
.dsh-geo-add-menu-item,.dsh-geo-theme-menu-item{padding:8px 10px;border-radius:6px;font-size:12.5px;gap:8px}
.dsh-geo-symbol-option{width:28px;height:28px;border-radius:6px}
/* 样式面板通用 */
.dsh-geo-style-panel .dsh-geo-style{gap:10px;padding:12px 14px}
.dsh-geo-style-section-head{padding:11px 14px;font-size:13px;gap:8px;letter-spacing:.1px}
.dsh-geo-style-section-body{padding:2px 14px 14px}
.dsh-geo-style-label{font-size:12px}
.dsh-geo-style-empty{padding:12px 10px;font-size:12px}
.dsh-geo-style-footer{padding:11px 14px;font-size:11.5px}
.dsh-geo-mini{padding:4px 8px;font-size:12px;border-radius:6px}
.dsh-geo-input{min-height:32px;padding:6px 10px;font-size:12.5px;border-radius:7px}
.dsh-geo-select{min-height:32px}
.dsh-geo-btn{padding:7px 14px;font-size:12.5px;border-radius:7px;font-weight:500}
.dsh-geo-btn-primary{font-weight:600}
/* CIM 符号参数 */
.dsh-geo-cim-field{min-height:30px;gap:8px}
.dsh-geo-cim-field-label{width:70px;font-size:12px}
.dsh-geo-cim-num{height:28px;width:92px;padding:0 6px;border-radius:6px}
.dsh-geo-cim-num-input{font-size:12px}
.dsh-geo-cim-unit{font-size:11px}
.dsh-geo-cim-field-ctl .dsh-geo-cim-select{height:28px;font-size:12px;padding:2px 8px;border-radius:6px}
.dsh-geo-cim-field-hint{font-size:11px}
.dsh-geo-cim-check{width:15px;height:15px}
.dsh-geo-cim-range{height:16px}
.dsh-geo-cim-anchor-grid{grid-template-columns:repeat(3,18px);grid-template-rows:repeat(3,18px);gap:3px;padding:3px;border-radius:6px}
.dsh-geo-cim-anchor{width:18px;height:18px}
.dsh-geo-cim-anchor::after{width:5px;height:5px}
.dsh-geo-cim-anchor.is-active::after{width:10px;height:10px}
.dsh-geo-cim-block-head{padding:9px 10px;font-size:12.5px}
.dsh-geo-cim-block-body{gap:9px;padding:9px 10px 11px}
.dsh-geo-cim-colors{gap:8px}
.dsh-geo-cim-color-row{min-height:28px}
.dsh-geo-cim-hex{font-size:12px}
.dsh-geo-cim-current-name{font-size:12.5px}
.dsh-geo-cim-current-card{min-height:50px;padding:7px 10px;border-radius:8px}
.dsh-geo-cim-current-thumb{width:34px;height:34px;border-radius:7px}
.dsh-geo-style.is-cim-detail{gap:11px}
/* 智能制图 */
.dsh-geo-ls-wrap{gap:12px;padding:12px;border-radius:10px}
.dsh-geo-ls-head{font-size:12.5px}
.dsh-geo-ls-step{gap:8px}
.dsh-geo-ls-step-title{font-size:12.5px}
.dsh-geo-ls-hint{font-size:11.5px}
.dsh-geo-ls-field-select{height:32px;font-size:12.5px}
.dsh-geo-ls-cards{gap:8px}
.dsh-geo-ls-card{padding:6px;border-radius:7px}
.dsh-geo-ls-card-name{font-size:11.5px;min-height:30px}
.dsh-geo-ls-ramp-label{width:36px;font-size:11px}
.dsh-geo-ls-uv-row{font-size:11.5px;min-height:24px;gap:8px}
.dsh-geo-ls-uv-color-picker{width:28px;height:22px}
.dsh-geo-ls-uv-count{font-size:11px}
.dsh-geo-cs-head{gap:8px}
.dsh-geo-cs-badge{font-size:11px;padding:2px 7px}
.dsh-geo-cs-actions .dsh-geo-mini{font-size:12px;padding:6px 10px}
.dsh-geo-style-params-head{font-size:11.5px}
.dsh-geo-ramp-inline{padding:8px;border-radius:7px}
.dsh-geo-ramp-cat-select{height:30px;font-size:12px}
.dsh-geo-ramp-flip{font-size:11.5px;padding:5px 8px;border-radius:6px}
.dsh-geo-ramp-count{font-size:11.5px}
.dsh-geo-ramp-scroll{gap:8px;max-height:190px}
.dsh-geo-ramp-tile{padding:6px;border-radius:6px}
.dsh-geo-ramp-label{font-size:11px}
.dsh-geo-ramp-bar{height:16px}
.dsh-geo-cb-swatch-list{gap:6px}
.dsh-geo-cb-swatch-row{font-size:11.5px;gap:8px}
.dsh-geo-cb-swatch-hex{font-size:11px}
.dsh-geo-inline-swatch-btn{width:26px;height:22px;border-radius:5px}
.dsh-geo-inline-style-editor{padding:10px;border-radius:7px;gap:9px}
.dsh-geo-ise-head{font-size:12.5px}
.dsh-geo-ise-head .dsh-geo-mini{font-size:11.5px;padding:3px 8px;border-radius:6px}
.dsh-geo-ise-title{font-size:11.5px}
.dsh-geo-ise-preset{height:20px}
/* 标注要素 / 标注样式 */
.dsh-geo-label-editor,.dsh-geo-label-style-editor{gap:12px}
.dsh-geo-label-style-editor{gap:12px;padding:12px}
.dsh-geo-label-caption{font-size:12.5px}
.dsh-geo-label-hint{font-size:11.5px}
.dsh-geo-label-toggle-text{font-size:12.5px}
.dsh-geo-switch{width:38px;height:20px}
.dsh-geo-switch-thumb{width:16px;height:16px}
.dsh-geo-switch.is-on .dsh-geo-switch-thumb{transform:translateX(18px)}
.dsh-geo-label-card{border-radius:8px}
.dsh-geo-label-card-head{padding:7px 7px 7px 9px}
.dsh-geo-label-collapse{font-size:12.5px}
.dsh-geo-label-card-body{gap:10px;padding:2px 10px 12px}
.dsh-geo-label-editor .dsh-geo-input,.dsh-geo-label-style-editor .dsh-geo-input{height:32px;padding:3px 9px;font-size:12.5px}
.dsh-geo-label-code-btn{width:34px;height:32px;font-size:11px;border-radius:6px}
.dsh-geo-label-expr{font-size:12px;min-height:56px}
.dsh-geo-label-picker{min-height:32px;font-size:12.5px}
.dsh-geo-label-filter-row .dsh-geo-label-filter-input{height:32px;font-size:12.5px}
.dsh-geo-label-add{padding:6px 16px;font-size:12.5px}
.dsh-geo-label-font-hint{font-size:11px}
.dsh-geo-label-num{height:32px}
.dsh-geo-label-num.is-compact{width:94px}
.dsh-geo-label-num-input{font-size:12.5px}
.dsh-geo-label-num-unit{font-size:11px}
.dsh-geo-label-color-field{height:32px}
.dsh-geo-label-color-input{height:24px}
.dsh-geo-label-color-input::-webkit-color-swatch-wrapper{height:24px}
.dsh-geo-label-color-input::-webkit-color-swatch{height:24px}
.dsh-geo-label-color-hex{font-size:11px}
.dsh-geo-label-preset{width:18px;height:18px}
.dsh-geo-label-presets{gap:5px;padding:5px 6px}
.dsh-geo-label-offset-grid{grid-template-columns:repeat(3,18px);grid-template-rows:repeat(3,18px);gap:6px;padding:8px;border-radius:6px}
.dsh-geo-label-anchor{width:18px;height:18px}
.dsh-geo-label-anchor::after{width:5px;height:5px}
.dsh-geo-label-anchor.is-active::after{width:11px;height:11px}
.dsh-geo-label-placement-note{max-width:88px;font-size:11.5px}
.dsh-geo-label-along-btn{font-size:11.5px;padding:4px 9px}
.dsh-geo-label-along{gap:4px;padding:6px}
.dsh-geo-label-offset-label{font-size:12px}
.dsh-geo-label-more{width:30px;height:26px}
.dsh-geo-label-menu-item{font-size:12.5px;padding:6px 10px}
.dsh-geo-label-rename{height:26px;font-size:12.5px}
/* 属性面板 */
.dsh-geo-prop-desc{font-size:12px;line-height:1.65}
.dsh-geo-prop-label{font-size:12.5px}
.dsh-geo-prop-hint{font-size:11.5px}
.dsh-geo-prop-unit{font-size:12px}
.dsh-geo-prop-ratio-prefix{font-size:12.5px}
.dsh-geo-prop-opacity-input{height:32px}
.dsh-geo-properties-panel .dsh-geo-prop-opacity-input{height:32px}
/* 弹窗 */
.dsh-geo-mask{padding:20px}
.dsh-geo-dialog{padding:20px;gap:14px;border-radius:14px}
.dsh-geo-dialog-head h3{font-size:16px;letter-spacing:.1px}
.dsh-geo-dialog-close{width:28px;height:28px;border-radius:7px;font-size:18px}
.dsh-geo-dialog p{font-size:12.5px;line-height:1.6}
.dsh-geo-dialog-error{padding:9px 11px;font-size:12.5px;border-radius:7px}
.dsh-geo-hint{font-size:12px;line-height:1.6}
.dsh-geo-dropzone{padding:30px 16px;gap:9px;border-radius:12px}
.dsh-geo-dropzone strong{font-size:14px}
.dsh-geo-code{font-size:12px;padding:10px 12px;border-radius:9px;line-height:1.55}
.dsh-geo-textarea{font-size:12.5px;padding:8px 10px;border-radius:7px}
.dsh-geo-tabs{gap:6px;padding-bottom:6px}
.dsh-geo-tab{font-size:12.5px;padding:5px 12px}
.dsh-geo-popup-label,.dsh-geo-popup-section-head{font-size:12.5px}
.dsh-geo-popup-input,.dsh-geo-popup-alias{font-size:12.5px;padding:7px 9px;border-radius:7px}
.dsh-geo-popup-name{font-size:12px}
.dsh-geo-popup-list{padding:6px;border-radius:9px}
.dsh-geo-popup-row{padding:4px 5px;gap:8px}
.dsh-geo-dialog-foot{padding-top:8px;gap:10px}
.dsh-geo-bm-box{flex-basis:144px;height:144px;min-height:144px;max-height:144px}
.dsh-geo-bm-item{padding:8px 10px;font-size:12.5px}
.dsh-geo-bm-head{padding:7px 10px;font-size:11.5px}
.dsh-geo-bm-url,.dsh-geo-bm-op{font-size:11.5px}
.dsh-geo-bm-section{gap:7px;padding-top:8px}
.dsh-geo-bm-section h4{font-size:12.5px}
.dsh-geo-bm-field{gap:4px}
.dsh-geo-bm-field-label{font-size:11.5px}
.dsh-geo-bm-keylabel{font-size:12.5px}
.dsh-geo-bm-remove{width:24px;height:24px;font-size:15px}
.dsh-geo-ws-row{padding:8px 11px;font-size:12.5px}
.dsh-geo-ws-tag{font-size:11px;padding:1px 5px}
.dsh-geo-crumbs,.dsh-geo-crumb,.dsh-geo-crumb-sep{font-size:12px}
/* 导出弹窗 */
.dsh-geo-export-dialog{gap:12px}
.dsh-geo-export-sub{font-size:11.5px!important;padding-bottom:10px}
.dsh-geo-export-body{gap:10px}
.dsh-geo-export-sec-title{font-size:13px}
.dsh-geo-export-option{padding:11px 13px;border-radius:9px;gap:11px}
.dsh-geo-export-opt-icon{width:36px;height:36px;border-radius:8px}
.dsh-geo-export-opt-head{font-size:13.5px}
.dsh-geo-export-opt-desc{font-size:12px;line-height:1.55}
.dsh-geo-export-badge{font-size:11px;padding:1px 7px}
.dsh-geo-export-note{font-size:12px!important}
.dsh-geo-export-status{font-size:12.5px;padding:9px 11px;border-radius:7px}
.dsh-geo-export-ext{font-size:12.5px;padding:7px 10px}
.dsh-geo-export-name-row{gap:9px}
/* 符号库画廊 */
.dsh-geo-symbol-gallery{width:316px;max-height:440px;border-radius:10px;--primary:175.3 77.4% 26.1%;--ring:175.3 77.4% 26.1%;--geo-active-bg:hsl(var(--primary) / .1);--geo-active-fg:hsl(var(--primary))}
.dsh-geo-symbol-gallery.calcite-mode-dark{--primary:172.4 66% 50.4%;--ring:172.4 66% 50.4%;--geo-active-bg:hsl(var(--primary) / .16);--geo-active-fg:hsl(var(--primary))}
.dsh-geo-sg-head{padding:11px 12px}
.dsh-geo-sg-title{font-size:13px}
.dsh-geo-sg-cat{padding:8px 12px;gap:8px}
.dsh-geo-sg-select{font-size:12.5px;padding:6px 8px;border-radius:7px}
.dsh-geo-sg-label{font-size:11.5px}
.dsh-geo-sg-body.is-list .dsh-geo-sg-label{font-size:12.5px}
.dsh-geo-sg-footer{font-size:11.5px;padding:9px 12px}
.dsh-geo-sg-viewbtn{width:26px;height:26px;border-radius:7px}
/* 底部信息条 */
.dsh-geo-footer{height:30px;gap:16px;padding:0 14px;font-size:11.5px;line-height:18px}
.dsh-geo-error{padding:8px 12px;font-size:13px}
.dsh-geo-error-close{font-size:16px;padding:0 6px}
/* 底部工具条：纯图标胶囊按钮（结构、顺序、功能不变，悬浮提示说明用途） */
.dsh-geo-toolbar{bottom:12px;gap:2px;padding:5px;border-radius:14px}
.dsh-geo-toolbar .dsh-geo-tool{display:inline-flex;flex-direction:row;align-items:center;justify-content:center;gap:0;width:34px;min-width:34px;height:36px;padding:0;border-radius:9px;font-size:12.5px;line-height:1}
.dsh-geo-toolbar .dsh-geo-tool svg{width:16px;height:16px;flex:none}
.dsh-geo-toolbar .dsh-geo-tool.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg)}
.dsh-geo-toolbar .dsh-geo-tool.is-active svg{color:var(--geo-active-fg)}
.dsh-geo-divider{height:20px;margin:0 3px}
@container (max-width: 560px){
  .dsh-geo-toolbar .dsh-geo-tool{width:32px;min-width:32px;padding:0;gap:0}
}
@container (max-width: 480px){
  .dsh-geo-toolbar{bottom:9px;padding:4px;gap:2px;border-radius:12px}
  .dsh-geo-toolbar .dsh-geo-tool{width:30px;min-width:30px;height:32px;padding:0;gap:0;border-radius:7px}
  .dsh-geo-toolbar .dsh-geo-tool svg{width:18px;height:18px}
  .dsh-geo-divider{height:18px;margin:0 2px}
}
/* 属性表 */
.dsh-geo-attr-head{min-height:42px;padding:6px 10px 6px 12px;gap:8px}
.dsh-geo-attr-title{font-size:13px}
.dsh-geo-attr-btn{height:30px;padding:0 10px;font-size:12px;border-radius:7px}
.dsh-geo-attr-iconbtn{width:30px;height:30px;border-radius:7px}
.dsh-geo-attr-count{font-size:11px;min-width:17px;height:17px}
.dsh-geo-attr-search input{height:30px;font-size:12px}
.dsh-geo-attr-fields-head{font-size:11.5px;padding:5px 7px 6px}
.dsh-geo-attr-field-item{font-size:12px;padding:6px 8px}
.dsh-geo-attr-table{font-size:12px}
.dsh-geo-attr-table th{height:32px;line-height:31px;padding:0 10px}
.dsh-geo-attr-table td{height:30px;line-height:29px;padding:0 10px}
.dsh-geo-attr-table th.dsh-geo-attr-index,.dsh-geo-attr-table td.dsh-geo-attr-index{font-size:11.5px}
.dsh-geo-attr-sort{font-size:11px}
.dsh-geo-attr-foot{font-size:11.5px;padding:6px 12px;gap:14px}
.dsh-geo-attr-state{font-size:12.5px}
.dsh-geo-attr-retry{font-size:12.5px;padding:5px 14px}
/* 地图样式生效提示 */
.dsh-geo-style-apply-card{padding:10px 16px;font-size:13px}
/* 取色器触发按钮悬浮态 */
.dsh-geo-color-swatch-btn{transition:box-shadow .14s ease,transform .14s ease}
.dsh-geo-color-swatch-btn:hover:not(:disabled){box-shadow:0 0 0 2px var(--geo-bg),0 0 0 4px hsl(var(--primary) / .45)}
.dsh-geo-inline-swatch-btn:hover{border-color:var(--glb-accent,var(--geo-primary-bg))}
.dsh-geo-sg-cat .dsh-geo-style-label{flex:none;white-space:nowrap}
.dsh-geo-sg-cat .dsh-geo-input{flex:1;min-width:0;width:auto}
.dsh-geo-sg-cat>div{min-width:0}
/* 图例卡片：与底部工具条同一套表面（popover 底、14px 圆角、描边 + 双层阴影），底边与工具条同为距底 12px；折叠时收成紧凑胶囊 */
.dsh-geo-legend-card{display:flex;flex-direction:column;box-sizing:border-box;width:256px;max-width:calc(100% - 20px);max-height:calc(100% - 24px);overflow:hidden;
  border-radius:14px;border:1px solid var(--geo-border);background:var(--geo-menu-bg);color:var(--geo-fg);
  box-shadow:var(--elev-penumbra) 0 4px 12px,var(--elev-umbra) 0 6px 18px;
  font-size:12.5px;line-height:1.45;letter-spacing:.1px;transition:width .16s ease,box-shadow .16s ease}
.dsh-geo-legend-card:hover{box-shadow:var(--elev-penumbra) 0 6px 14px,var(--elev-umbra) 0 8px 22px}
.dsh-geo-legend-card.is-collapsed{width:auto;min-width:0}
.dsh-geo-legend-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:38px;padding:0 6px 0 11px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-legend-card.is-collapsed .dsh-geo-legend-head{min-height:36px;gap:8px;padding:0 5px 0 10px;border-bottom-color:transparent}
.dsh-geo-legend-title{display:inline-flex;align-items:center;gap:7px;min-width:0;font-size:12.5px;font-weight:700;letter-spacing:.3px;color:var(--geo-fg);white-space:nowrap}
.dsh-geo-legend-title-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--geo-primary-bg)}
.dsh-geo-legend-title-icon svg{display:block}
.dsh-geo-legend-toggle{flex:none;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--geo-desc);cursor:pointer;transition:background .14s ease,color .14s ease}
.dsh-geo-legend-toggle:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-legend-toggle:focus-visible{outline:2px solid hsl(var(--ring) / .5);outline-offset:1px}
.dsh-geo-legend-chevron{display:inline-flex;align-items:center;justify-content:center;transition:transform .18s ease}
.dsh-geo-legend-chevron svg{display:block}
.dsh-geo-legend-card.is-collapsed .dsh-geo-legend-chevron{transform:rotate(-90deg)}
.dsh-geo-legend-body{flex:1;min-height:0;overflow-y:auto;padding:3px 12px 11px;scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent}
.dsh-geo-legend-body::-webkit-scrollbar{width:6px}
.dsh-geo-legend-body::-webkit-scrollbar-thumb{border-radius:999px;background:var(--geo-border)}
.dsh-geo-legend-layer{padding-top:10px}
.dsh-geo-legend-layer+.dsh-geo-legend-layer{margin-top:10px;border-top:1px solid hsl(var(--border) / .7)}
.dsh-geo-legend-layer-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px}
.dsh-geo-legend-layer-title{min-width:0;font-size:12.5px;font-weight:600;color:var(--geo-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-legend-hide{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--geo-desc);font-size:15px;line-height:1;cursor:pointer;opacity:.65;transition:background .14s ease,color .14s ease,opacity .14s ease}
.dsh-geo-legend-layer-head:hover .dsh-geo-legend-hide{opacity:1}
.dsh-geo-legend-hide:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-legend-hide:focus-visible{outline:2px solid hsl(var(--ring) / .5);outline-offset:1px}
.dsh-geo-legend-ramp{height:12px;border-radius:5px;border:1px solid hsl(var(--foreground) / .12);box-sizing:border-box}
.dsh-geo-legend-ramp-scale{display:flex;justify-content:space-between;gap:8px;margin-top:5px;font-size:11.5px;line-height:1.4;color:var(--geo-desc);font-variant-numeric:tabular-nums}
.dsh-geo-legend-ramp-scale span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-legend-items{display:flex;flex-direction:column;gap:5px}
.dsh-geo-legend-item{display:flex;align-items:center;gap:8px;min-height:18px;line-height:1.4}
.dsh-geo-legend-item.is-muted{opacity:.68}
.dsh-geo-legend-item-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-legend-note{margin-top:6px;font-size:11.5px;line-height:1.55;color:var(--geo-desc)}
`

export function installPanelStyles(fontsBase = '/dsh-geo/fonts'): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector('style[data-plugin="dsh-geo-map"]')
  if (existing) return () => existing.remove()
  const style = document.createElement('style')
  style.setAttribute('data-plugin', 'dsh-geo-map')
  style.setAttribute('data-plugin-css', 'dsh-geo-panel')
  style.textContent = PANEL_CSS.replace(/__GEO_FONT_BASE__/g, fontsBase.replace(/\/+$/, ''))
  document.head.appendChild(style)
  return () => style.remove()
}

