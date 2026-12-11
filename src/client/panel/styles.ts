export const PANEL_CSS = `
.dsh-geo-panel{
  --geo-bg:var(--vscode-editor-background,#ffffff);
  --geo-fg:var(--vscode-foreground,#31353a);
  --geo-sidebar:var(--vscode-sideBar-background,#ffffff);
  --geo-widget:var(--vscode-editorWidget-background,#f3f3f3);
  --geo-menu-bg:#ffffff;
  --geo-border:var(--vscode-panel-border,rgba(128,128,128,.35));
  --geo-btn-bg:var(--vscode-button-secondaryBackground,#e7eaf0);
  --geo-btn-fg:var(--vscode-button-secondaryForeground,#31353a);
  --geo-btn-hover:var(--vscode-button-secondaryHoverBackground,#d6dae2);
  --geo-primary-bg:var(--vscode-button-background,#0f766e);
  --geo-primary-fg:var(--vscode-button-foreground,#ffffff);
  --geo-primary-hover:var(--vscode-button-hoverBackground,#0d5f59);
  --geo-input-bg:var(--vscode-input-background,#f5f6f8);
  --geo-input-fg:var(--vscode-input-foreground,#31353a);
  --geo-hover:var(--vscode-list-hoverBackground,rgba(86,99,119,.11));
  --geo-active-bg:var(--vscode-list-activeSelectionBackground,rgba(86,99,119,.18));
  --geo-active-fg:var(--vscode-list-activeSelectionForeground,#111214);
  --geo-desc:var(--vscode-descriptionForeground,#5b6066);
  --geo-icon-fg:#6f757d;
  --geo-error-fg:var(--vscode-errorForeground,#cc4b53);
  --geo-error-bg:var(--vscode-inputValidation-errorBackground,#f2dede);
  --geo-error-border:var(--vscode-inputValidation-errorBorder,#e8463a);
  display:flex;flex-direction:column;height:100%;min-height:360px;color:var(--geo-fg);
  background:var(--geo-bg);container-type:inline-size;
  font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;position:relative}
.dsh-geo-panel.calcite-mode-dark{
  --geo-bg:var(--vscode-editor-background,#1f1f1f);
  --geo-fg:var(--vscode-foreground,#cccccc);
  --geo-sidebar:var(--vscode-sideBar-background,#181818);
  --geo-widget:var(--vscode-editorWidget-background,#202020);
  --geo-menu-bg:#252526;
  --geo-border:var(--vscode-panel-border,#2b2b2b);
  --geo-btn-bg:var(--vscode-button-secondaryBackground,#313131);
  --geo-btn-fg:var(--vscode-button-secondaryForeground,#cccccc);
  --geo-btn-hover:var(--vscode-button-secondaryHoverBackground,#3a3a3a);
  --geo-primary-bg:var(--vscode-button-background,#0e639c);
  --geo-primary-fg:var(--vscode-button-foreground,#ffffff);
  --geo-primary-hover:var(--vscode-button-hoverBackground,#1177bb);
  --geo-input-bg:var(--vscode-input-background,#313131);
  --geo-input-fg:var(--vscode-input-foreground,#cccccc);
  --geo-hover:var(--vscode-list-hoverBackground,#2a2d2e);
  --geo-active-bg:var(--vscode-list-activeSelectionBackground,#04395e);
  --geo-active-fg:var(--vscode-list-activeSelectionForeground,#ffffff);
  --geo-desc:var(--vscode-descriptionForeground,#9d9d9d);
  --geo-icon-fg:#c8c8c8;
  --geo-error-fg:var(--vscode-errorForeground,#f48771);
  --geo-error-bg:var(--vscode-inputValidation-errorBackground,#5a1d1d);
  --geo-error-border:var(--vscode-inputValidation-errorBorder,#be1100)}
.dsh-geo-toolbar{position:absolute;bottom:10px;left:50%;transform:translateX(-50%);z-index:40;display:flex;flex-direction:row;align-items:stretch;gap:1px;padding:3px;
  max-width:calc(100% - 20px);background:var(--geo-widget);border:1px solid var(--geo-border);border-radius:10px;box-shadow:0 6px 18px rgba(0,0,0,.16)}
.dsh-geo-tool{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:42px;height:36px;padding:0 7px;
  border:0;border-radius:7px;background:transparent;color:var(--geo-fg);cursor:pointer;font:inherit}
.dsh-geo-tool:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-tool:active:not(:disabled){transform:translateY(1px)}
.dsh-geo-tool:disabled{opacity:.4;cursor:not-allowed}
.dsh-geo-tool.is-accent{color:var(--geo-primary-bg)}
.dsh-geo-tool.is-accent svg{color:var(--geo-primary-bg)}
.dsh-geo-tool svg{color:var(--geo-icon-fg);opacity:1}
.dsh-geo-tool-label{font-size:10px;line-height:1;white-space:nowrap;letter-spacing:.1px}
.dsh-geo-divider{width:1px;align-self:center;height:18px;background:var(--geo-border);margin:0 2px}
.dsh-geo-btn{border:1px solid var(--geo-btn-bg);background:var(--geo-btn-bg);color:var(--geo-btn-fg);border-radius:6px;padding:4px 9px;cursor:pointer;font-size:12px}
.dsh-geo-btn:hover:not(:disabled){background:var(--geo-btn-hover)}
.dsh-geo-btn:disabled{opacity:.5;cursor:not-allowed}
.dsh-geo-btn-danger{border-color:var(--geo-error-border);background:var(--geo-error-bg);color:var(--geo-error-fg)}
.dsh-geo-btn-primary{border-color:var(--geo-primary-bg);background:var(--geo-primary-bg);color:var(--geo-primary-fg)}
.dsh-geo-btn-primary:hover:not(:disabled){background:var(--geo-primary-hover)}
.dsh-geo-map-wrap{flex:1;min-height:0;position:relative;display:flex;flex-direction:column}
.dsh-geo-map{flex:1;min-height:0;position:relative;background:var(--geo-bg)}
.dsh-geo-menu-item{border:0;background:transparent;color:var(--geo-fg);font-size:12px;padding:6px 14px;cursor:pointer;text-align:left;white-space:nowrap}
.dsh-geo-menu-item:hover{background:var(--geo-hover)}
.dsh-geo-menu-item.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);font-weight:600}
.dsh-geo-menu-item.is-disabled,.dsh-geo-menu-item:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-menu-item.is-disabled:hover,.dsh-geo-menu-item:disabled:hover{background:transparent}
.dsh-geo-viewmode{position:relative}
.dsh-geo-viewmode-btn{width:32px;height:32px;display:flex;align-items:center;justify-content:center;padding:0;border:0;cursor:pointer;
  background:var(--calcite-color-foreground-1,var(--geo-menu-bg));color:var(--calcite-color-text-1,var(--geo-fg));box-shadow:0 1px 2px rgba(0,0,0,.3)}
.dsh-geo-viewmode-btn:hover{background:var(--calcite-color-foreground-2,var(--geo-hover))}
.dsh-geo-viewmode-btn[aria-expanded="true"]{background:var(--calcite-color-foreground-3,var(--geo-active-bg))}
.dsh-geo-viewmode-label{font-size:11px;font-weight:600;line-height:1;pointer-events:none}
.dsh-geo-viewmode-menu{position:absolute;top:calc(100% + 4px);right:0;display:flex;flex-direction:column;min-width:64px;padding:4px;
  background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:8px;box-shadow:0 8px 22px rgba(0,0,0,.22);z-index:9}
.dsh-geo-viewmode-menu[hidden]{display:none}
.dsh-geo-basemap-expand{display:flex;flex-direction:column;min-width:104px}
.dsh-geo-layer-panel{width:clamp(196px,30vw,300px);max-height:52vh;display:flex;flex-direction:column;overflow:hidden;padding:0;box-sizing:border-box}
.dsh-geo-layer-wrap{display:flex;flex-direction:column;flex:1;min-height:0}
.dsh-geo-layer-view{flex:none;display:flex;align-items:center;gap:4px;padding:5px 6px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-view-btn{flex:none;display:flex;align-items:center;gap:4px;border:1px solid transparent;background:transparent;color:var(--geo-desc);font-size:11px;line-height:1.4;padding:3px 8px;border-radius:5px;cursor:pointer;white-space:nowrap}
.dsh-geo-view-btn:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-view-btn.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);border-color:var(--geo-border);font-weight:600}
.dsh-geo-layer-count{margin-left:auto;font-size:10px;color:var(--geo-desc);white-space:nowrap}
.dsh-geo-layer-scroll{flex:1;min-height:0;overflow:auto;padding:6px;box-sizing:border-box}
.dsh-geo-layer-list{display:flex;flex-direction:column}
.dsh-geo-layer-empty{margin:6px 4px;font-size:11px;line-height:1.6;color:var(--geo-desc)}
.dsh-geo-groups{display:flex;flex-direction:column;gap:8px}
.dsh-geo-group{border:1px solid var(--geo-border);border-radius:8px;background:var(--geo-widget);overflow:hidden}
.dsh-geo-group-head{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-group-icon{flex:none;display:flex;align-items:center;color:var(--geo-desc)}
.dsh-geo-group-name{flex:1;min-width:0;font-size:11px;color:var(--geo-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-group-count{flex:none;font-size:10px;color:var(--geo-desc)}
.dsh-geo-group-remove{flex:none;width:18px;height:18px;border:none;background:transparent;color:var(--geo-desc);cursor:pointer;font-size:14px;line-height:1;border-radius:4px;padding:0}
.dsh-geo-group-remove:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-group-items{display:flex;flex-direction:column}
.dsh-geo-layer-row{display:flex;align-items:center;gap:6px;min-height:28px;padding:5px 8px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-layer-list .dsh-geo-layer-row:last-child,.dsh-geo-group-items .dsh-geo-layer-row:last-child{border-bottom:none}
.dsh-geo-layer-icon{flex:none;display:flex;align-items:center;color:var(--geo-desc)}
.dsh-geo-layer-title{flex:1;min-width:0;font-size:11px;color:var(--geo-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-state{flex:none;width:12px;height:12px;border-radius:50%;font-size:9px;line-height:12px;text-align:center;color:#fff}
.dsh-geo-state.is-loading{background:var(--geo-primary-bg);animation:dsh-geo-pulse 1s ease-in-out infinite}
.dsh-geo-state.is-failed{background:#d9534f}
.dsh-geo-state.is-idle{background:transparent}
@keyframes dsh-geo-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.dsh-geo-layer-actions{flex:none;display:flex;align-items:center;gap:2px;margin-left:auto}
.dsh-geo-icon-btn{display:flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--geo-desc);cursor:pointer;line-height:1}
.dsh-geo-icon-btn:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-eye.is-off{opacity:.5}
.dsh-geo-eye.is-off:hover{opacity:.85}
.dsh-geo-more{font-size:14px;letter-spacing:.5px}
.dsh-geo-layer-item{display:flex;flex-direction:column}
.dsh-geo-layer-item.is-hidden .dsh-geo-layer-row{opacity:.55}
.dsh-geo-layer-hint{margin:0 0 4px;padding:0 4px;font-size:10px;color:var(--geo-desc);line-height:1.4}
.dsh-geo-grip{flex:none;display:flex;align-items:center;color:var(--geo-desc);cursor:grab;padding:0 1px;opacity:.55}
.dsh-geo-grip:hover{color:var(--geo-fg);opacity:1}
.dsh-geo-layer-item.is-dragging{opacity:.4}
.dsh-geo-layer-list .dsh-geo-layer-item.is-drop-before{box-shadow:inset 0 2px 0 var(--geo-primary-bg)}
.dsh-geo-layer-list .dsh-geo-layer-item.is-drop-after{box-shadow:inset 0 -2px 0 var(--geo-primary-bg)}
.dsh-geo-layer-menu{position:fixed;z-index:9999;min-width:124px;padding:4px;background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:8px;box-shadow:0 8px 22px rgba(0,0,0,.22)}
.dsh-geo-layer-menu-item{display:flex;align-items:center;gap:7px;width:100%;padding:5px 9px;border:0;border-radius:5px;background:transparent;color:var(--geo-fg);font:inherit;font-size:12px;text-align:left;white-space:nowrap;cursor:pointer}
.dsh-geo-layer-menu-item:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-layer-menu-item.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);font-weight:600}
.dsh-geo-layer-menu-item:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-layer-menu-item.is-danger{color:var(--geo-error-fg)}
.dsh-geo-layer-menu-item.is-danger:hover:not(:disabled){background:var(--geo-error-bg)}
.dsh-geo-export{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;background:var(--geo-widget);border-bottom:1px solid var(--geo-border)}
.dsh-geo-style{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;background:var(--geo-widget);border-bottom:1px solid var(--geo-border)}
.dsh-geo-style-label{font-size:10px;color:var(--geo-desc)}
.dsh-geo-color{width:28px;height:20px;padding:0;border:1px solid var(--geo-border);border-radius:4px;background:transparent;cursor:pointer}
.dsh-geo-color:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-range{flex:1;min-width:64px;accent-color:var(--geo-primary-bg)}
.dsh-geo-style-value{font-size:10px;color:var(--geo-desc);min-width:30px;text-align:right}
.dsh-geo-mini{border:none;background:transparent;color:var(--geo-desc);font-size:10px;padding:2px 4px;border-radius:4px;cursor:pointer;white-space:nowrap}
.dsh-geo-mini:hover:not(:disabled){background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-mini:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-symbol-btn{display:inline-flex;align-items:center;gap:2px;height:20px;padding:0 4px;border:1px solid var(--geo-border);border-radius:4px;background:transparent;cursor:pointer;color:var(--geo-desc)}
.dsh-geo-symbol-btn:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-symbol-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-symbol-caret{font-size:8px;line-height:1}
.dsh-geo-symbol-menu{position:fixed;z-index:9999;display:flex;gap:2px;padding:4px;background:var(--geo-menu-bg);border:1px solid var(--geo-border);border-radius:8px;box-shadow:0 8px 22px rgba(0,0,0,.22)}
.dsh-geo-symbol-option{display:flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--geo-fg);cursor:pointer}
.dsh-geo-symbol-option:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-symbol-option:disabled{opacity:.45;cursor:not-allowed}
.dsh-geo-symbol-option.is-active{border-color:var(--geo-primary-bg);background:var(--geo-active-bg);color:var(--geo-active-fg)}
.dsh-geo-rename{flex:1;min-width:0;font-size:11px;padding:2px 4px;border:1px solid var(--geo-primary-bg);border-radius:4px;background:var(--geo-input-bg);color:var(--geo-input-fg)}
.dsh-geo-error{margin:0;padding:6px 9px;background:var(--geo-error-bg);color:var(--geo-error-fg);font-size:12px;border-bottom:1px solid var(--geo-error-border);display:flex;align-items:center;gap:8px}
.dsh-geo-error>span{flex:1;min-width:0}
.dsh-geo-error-close{margin:0;padding:0 4px;border:none;background:transparent;color:inherit;font-size:16px;line-height:1;cursor:pointer;opacity:.6;transition:opacity .15s}
.dsh-geo-error-close:hover{opacity:1}
.dsh-geo-dialog.dsh-geo-basemap-dialog{width:min(520px,100%);padding:12px;gap:7px;overflow:hidden}
.dsh-geo-basemap-dialog .dsh-geo-dialog-body{flex:1;min-height:0;display:flex;flex-direction:column;gap:7px;
  overflow-y:auto;overflow-x:hidden;scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent}
.dsh-geo-bm-box{display:flex;flex-direction:column;flex:0 0 124px;height:124px;min-height:124px;max-height:124px;
  border:1px solid var(--geo-border);border-radius:8px;background:var(--geo-input-bg);overflow:hidden}
.dsh-geo-bm-head{flex:none;display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1.25fr) 40px;align-items:center;gap:6px;
  padding:6px 10px;font-size:10px;color:var(--geo-desc);border-bottom:1px solid var(--geo-border)}
.dsh-geo-bm-op-head{text-align:right}
.dsh-geo-bm-list{display:flex;flex-direction:column;flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:0;
  scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent}
.dsh-geo-bm-list::-webkit-scrollbar,.dsh-geo-dialog-body::-webkit-scrollbar,.dsh-geo-dialog::-webkit-scrollbar{width:6px}
.dsh-geo-bm-list::-webkit-scrollbar-track,.dsh-geo-dialog-body::-webkit-scrollbar-track,.dsh-geo-dialog::-webkit-scrollbar-track{background:transparent}
.dsh-geo-bm-list::-webkit-scrollbar-thumb,.dsh-geo-dialog-body::-webkit-scrollbar-thumb,.dsh-geo-dialog::-webkit-scrollbar-thumb{background:var(--geo-border);border-radius:3px}
.dsh-geo-bm-list::-webkit-scrollbar-thumb:hover,.dsh-geo-dialog-body::-webkit-scrollbar-thumb:hover,.dsh-geo-dialog::-webkit-scrollbar-thumb:hover{background:var(--geo-desc)}
.dsh-geo-bm-keyrow{display:flex;align-items:center;gap:8px}
.dsh-geo-bm-keylabel{flex:none;font-size:12px;font-weight:600;color:var(--geo-fg)}
.dsh-geo-bm-keyrow .dsh-geo-input{flex:1;min-width:0}
.dsh-geo-bm-item{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1.25fr) 40px;align-items:center;gap:6px;
  padding:6px 10px;font-size:12px;border-bottom:1px solid var(--geo-border)}
.dsh-geo-bm-item:last-child{border-bottom:0}
.dsh-geo-bm-item:hover{background:var(--geo-hover)}
.dsh-geo-bm-item.is-disabled{opacity:.55}
.dsh-geo-bm-item.is-disabled:hover{background:transparent}
.dsh-geo-bm-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-bm-url{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;color:var(--geo-desc)}
.dsh-geo-bm-op{display:flex;justify-content:flex-end;color:var(--geo-desc);font-size:10px}
.dsh-geo-bm-remove{flex:none;width:20px;height:20px;padding:0;border:none;border-radius:50%;background:transparent;color:var(--geo-desc);font-size:14px;line-height:1;cursor:pointer;opacity:.7}
.dsh-geo-bm-remove:hover{background:var(--geo-error-bg);color:var(--geo-error-fg);opacity:1}
.dsh-geo-bm-section{display:flex;flex-direction:column;gap:5px;border-top:1px solid var(--geo-border);padding-top:6px}
.dsh-geo-bm-section h4{margin:0;font-size:12px;font-weight:600}
.dsh-geo-bm-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.dsh-geo-bm-field{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsh-geo-bm-field-label{font-size:10px;color:var(--geo-desc)}
.dsh-geo-mask{position:absolute;inset:0;background:rgba(0,0,0,.42);display:flex;align-items:center;justify-content:center;z-index:120;padding:16px;box-sizing:border-box}
.dsh-geo-dialog{width:min(460px,100%);max-height:calc(100% - 32px);overflow:auto;background:var(--geo-widget);border:1px solid var(--geo-border);color:var(--geo-fg);
  scrollbar-width:thin;scrollbar-color:var(--geo-border) transparent;
  border-radius:12px;padding:16px;box-shadow:0 24px 60px rgba(0,0,0,.4);display:flex;flex-direction:column;gap:10px;box-sizing:border-box}
.dsh-geo-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsh-geo-dialog-head h3{margin:0;font-size:14px;font-weight:600}
.dsh-geo-dialog-close{width:24px;height:24px;display:flex;align-items:center;justify-content:center;padding:0;
  border:0;border-radius:6px;background:transparent;color:var(--geo-desc);font-size:17px;line-height:1;cursor:pointer}
.dsh-geo-dialog-close:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-dialog p{margin:0;color:var(--geo-desc);font-size:12px}
.dsh-geo-dialog-error{margin:0;padding:7px 9px;border-radius:6px;background:var(--geo-error-bg);color:var(--geo-error-fg);border:1px solid var(--geo-error-border);font-size:12px}
.dsh-geo-hint{font-size:11px;color:var(--geo-desc);line-height:1.5}
.dsh-geo-tabs{display:flex;gap:4px;border-bottom:1px solid var(--geo-border);padding-bottom:4px}
.dsh-geo-tab{border:1px solid transparent;background:transparent;color:var(--geo-desc);font-size:12px;padding:4px 10px;border-radius:6px;cursor:pointer}
.dsh-geo-tab:hover{background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-tab.is-active{background:var(--geo-active-bg);color:var(--geo-active-fg);border-color:var(--geo-border);font-weight:600}
.dsh-geo-tab-body{display:flex;flex-direction:column;gap:8px;min-height:0}
.dsh-geo-code{margin:0;padding:9px 10px;border:1px solid var(--geo-border);border-radius:8px;background:var(--geo-input-bg);color:var(--geo-input-fg);
  font-size:11px;line-height:1.5;max-height:280px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre}
.dsh-geo-dropzone{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:26px 14px;
  border:1.5px dashed var(--geo-border);border-radius:10px;background:var(--geo-input-bg);color:var(--geo-desc);cursor:pointer;text-align:center;transition:border-color .15s,background .15s}
.dsh-geo-dropzone:hover,.dsh-geo-dropzone.is-over{border-color:var(--geo-primary-bg);background:var(--geo-hover);color:var(--geo-fg)}
.dsh-geo-dropzone strong{color:var(--geo-fg);font-size:13px;font-weight:600}
.dsh-geo-input{width:100%;box-sizing:border-box;background:var(--geo-input-bg);border:1px solid var(--geo-border);color:var(--geo-input-fg);border-radius:6px;padding:7px 9px;font-size:12px}
.dsh-geo-input:focus,.dsh-geo-textarea:focus{outline:none;border-color:var(--geo-primary-bg)}
.dsh-geo-select{appearance:auto;cursor:pointer}
.dsh-geo-textarea{width:100%;box-sizing:border-box;background:var(--geo-input-bg);border:1px solid var(--geo-border);color:var(--geo-input-fg);border-radius:6px;
  padding:7px 9px;font-size:12px;min-height:130px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.dsh-geo-crumbs{display:flex;flex-wrap:wrap;align-items:center;gap:2px;font-size:11px}
.dsh-geo-crumb{border:none;background:transparent;color:var(--geo-primary-bg);cursor:pointer;font-size:11px;padding:1px 2px;border-radius:4px;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-crumb:hover{background:var(--geo-hover)}
.dsh-geo-crumb-item{display:flex;align-items:center;gap:2px}
.dsh-geo-crumb-sep{color:var(--geo-desc)}
.dsh-geo-ws-list{display:flex;flex-direction:column;max-height:320px;overflow:auto;border:1px solid var(--geo-border);border-radius:8px;background:var(--geo-input-bg)}
.dsh-geo-ws-row{display:flex;align-items:center;gap:8px;padding:6px 9px;border:none;border-bottom:1px solid var(--geo-border);background:transparent;color:var(--geo-fg);cursor:pointer;text-align:left;font:inherit;font-size:12px}
.dsh-geo-ws-row:last-child{border-bottom:none}
.dsh-geo-ws-row:hover:not(:disabled){background:var(--geo-hover)}
.dsh-geo-ws-row:disabled{opacity:.5;cursor:not-allowed}
.dsh-geo-ws-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-geo-ws-tag{flex:none;font-size:10px;color:var(--geo-desc);border:1px solid var(--geo-border);border-radius:4px;padding:0 4px;white-space:nowrap}
.dsh-geo-ws-tag.is-ok{color:var(--geo-primary-bg);border-color:var(--geo-primary-bg)}
.dsh-geo-row{display:flex;gap:8px;justify-content:flex-end}
.dsh-geo-row.is-start{justify-content:flex-start}
@container (max-width: 480px){
  .dsh-geo-toolbar{bottom:9px;padding:3px;gap:1px;border-radius:10px}
  .dsh-geo-tool{min-width:32px;height:32px;padding:0 6px;gap:0;border-radius:7px}
  .dsh-geo-tool-label{display:none}
  .dsh-geo-tool svg{width:18px;height:18px}
  .dsh-geo-divider{height:18px;margin:0 2px}
}
`

export function installPanelStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector('style[data-plugin="dsh-geo-map"]')
  if (existing) return () => existing.remove()
  const style = document.createElement('style')
  style.setAttribute('data-plugin', 'dsh-geo-map')
  style.setAttribute('data-plugin-css', 'dsh-geo-panel')
  style.textContent = PANEL_CSS
  document.head.appendChild(style)
  return () => style.remove()
}
