// Styles added in 3.0 for the chat list and the frame around the conversation (pictures, state icons, archived entry, side panel slots).
export const INBOX_CSS = `
.wa-avatar-img{background:var(--wa-active);overflow:hidden}
.wa-avatar-img img{width:100%;height:100%;object-fit:cover;display:block;border-radius:50%}
.wa-preview .wa-tick-read,.wa-tick-read{color:var(--wa-tick-read)}
.wa-preview .wa-tick-failed{color:var(--wa-danger)}
.wa-preview .wa-prefix{flex:none;overflow:visible}
.wa-preview-quiet{font-style:italic}
.wa-rowico{flex:none;width:16px;height:16px;color:var(--wa-sub)}
.wa-pill:empty{min-width:12px;width:12px;height:12px;padding:0;align-self:center}
.wa-pill-muted{background:var(--wa-sub)}
.wa-floq-av{align-self:center;flex:none;display:grid;place-items:center;width:48px;height:48px;margin-right:14px;border-radius:50%;background:color-mix(in oklab,var(--wa-text) 7%,var(--wa-solid));color:var(--wa-sub)}
.wa-floq-av:not(.wa-floq-av-agent) svg{width:22px;height:22px}
.wa-floq-av-pending{background:color-mix(in oklab,var(--wa-text) 7%,var(--wa-solid));color:var(--wa-sub)}
.wa-floq-av-agent{background:transparent}
.wa-row>.wa-av-src{position:relative;flex:none;align-self:center;margin-right:13px}
.wa-status-avatar{position:relative;flex:none;align-self:center;margin-right:13px}
.wa-status-avatar.wa-status-unseen:before,.wa-av-src.wa-status-unseen:before{content:"";position:absolute;inset:-3px;border:2px solid var(--wa-accent);border-radius:50%;pointer-events:none}
.wa-av-src.wa-status-unseen:before{inset:-3px}
.wa-av-badge{position:absolute;right:-1px;bottom:-1px;display:grid;place-items:center;width:19px;height:19px;border-radius:50%;background:#25d366;color:#fff;box-shadow:0 0 0 2px var(--wa-solid)}
.wa-av-badge svg{width:13px;height:13px;stroke-width:2}
.wa-floq-av-agent>*{width:48px!important;height:48px!important}
.wa-agent-secondary{display:block;overflow:hidden;color:var(--wa-sub);font-size:11px;font-weight:400;line-height:1.3;text-overflow:ellipsis}
.wa-agent-chat-head .wa-floq-av{margin:0}
.wa-agent-chat-head .wa-who{min-width:0}
.wa-agent-chat-head .wa-who b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wa-agent-chat-head .wa-who span{display:block;color:var(--wa-sub);font-size:12px}
.wa-agent-log{flex:1;min-height:0;overflow:auto;padding:14px 18px;background:var(--wa-solid)}
.wa-agent-day{display:flex;justify-content:center;margin:12px 0 18px;color:var(--wa-sub);font-size:11px}
.wa-agent-day span{padding:3px 8px;border:1px solid var(--wa-line);border-radius:4px;background:var(--wa-panel)}
.wa-agent-log{overflow-x:hidden}
.wa-agent-msg{display:flex;min-width:0;margin:10px 0 0;align-items:flex-end}
.wa-agent-msg[data-first="false"]{margin-top:2px}
.wa-agent-day+.wa-agent-msg[data-first]{margin-top:2px}
.wa-agent-msg[data-direction="user"]{justify-content:flex-end}
.wa-agent-bubble{--wa-bb:var(--wa-in);position:relative;box-sizing:border-box;min-width:84px;max-width:min(65%,680px);padding:6px 9px 7px;border-radius:var(--wa-radius,8px);background:var(--wa-in);color:var(--wa-text);font-size:14.2px;line-height:19px;overflow-wrap:anywhere;word-break:break-word;box-shadow:var(--wa-shadow)}
.wa-agent-msg[data-direction="user"] .wa-agent-bubble{background:var(--wa-out)}
.wa-agent-msg[data-first="true"] .wa-agent-bubble::before{content:"";position:absolute;top:0;width:9px;height:13px;background:inherit}
.wa-agent-msg[data-direction="agent"][data-first="true"] .wa-agent-bubble{border-top-left-radius:0}
.wa-agent-msg[data-direction="agent"][data-first="true"] .wa-agent-bubble::before{left:-8px;clip-path:polygon(0 0,100% 0,100% 100%,18% 14%);border-top-left-radius:3px}
.wa-agent-msg[data-direction="user"][data-first="true"] .wa-agent-bubble{border-top-right-radius:0}
.wa-agent-msg[data-direction="user"][data-first="true"] .wa-agent-bubble::before{right:-8px;clip-path:polygon(0 0,100% 0,82% 14%,0 100%);border-top-right-radius:3px}
.wa-agent-bubble::after{content:"";display:block;clear:both}
.wa-agent-bubble .wa-md{font-size:inherit;line-height:inherit;min-width:0}
.wa-agent-bubble .wa-md p{margin:0 0 6px}
.wa-agent-bubble .wa-md:has(>p:only-child){display:contents}
.wa-agent-bubble .wa-md>p:only-child{display:inline;margin:0}
.wa-agent-bubble .wa-md pre,.wa-agent-bubble .wa-md table{max-width:100%;overflow-x:auto}
.wa-agent-from{display:block;margin-bottom:1px;font-size:12.5px;font-weight:500;line-height:18px;color:var(--wa-accent-text);overflow-wrap:anywhere}
.wa-agent-time{float:right;margin:5px -2px -4px 12px;color:var(--wa-meta,var(--wa-sub));font-size:11px;line-height:15px;font-variant-numeric:tabular-nums;white-space:nowrap}
.wa-agent-msg[data-direction="user"] .wa-agent-time{color:color-mix(in srgb,var(--wa-text) 70%,var(--wa-out))}
.wa-agent-status{display:block;margin-top:3px;color:var(--wa-sub);font-size:10.5px;letter-spacing:.02em}
.wa-agent-card{min-width:min(280px,100%)}
.wa-agent-card-title{margin:0 0 3px;padding:0;font-size:14.2px;font-weight:600;line-height:19px;color:var(--wa-text);overflow-wrap:anywhere;word-break:break-word;white-space:normal}
.wa-agent-card-detail{margin:0 0 4px;color:var(--wa-sub);font-size:13px;line-height:18px;overflow-wrap:anywhere;word-break:break-word}
.wa-agent-risk{display:flex;align-items:center;gap:4px;margin:0 0 4px;color:var(--wa-danger);font-size:12px}
.wa-agent-error{margin:4px 0;color:var(--wa-danger);font-size:12.5px;line-height:17px;overflow-wrap:anywhere}
.wa-agent-final{display:flex;align-items:flex-start;gap:5px;margin:4px 0 0;color:var(--wa-sub);font-size:13px;line-height:18px;overflow-wrap:anywhere}
.wa-agent-final svg{flex:none;margin-top:2px}
.wa-agent-final[data-state="approved"],.wa-agent-final[data-state="answered"]{color:var(--wa-accent-text)}
.wa-agent-final[data-state="denied"],.wa-agent-final[data-state="expired"]{color:var(--wa-danger)}
.wa-agent-actions{display:flex;flex-wrap:wrap;gap:6px;margin:8px -3px 2px;padding-top:7px;border-top:1px solid color-mix(in srgb,var(--wa-text) 12%,transparent)}
.wa-agent-btn{flex:1 1 auto;display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:32px;padding:0 12px;border:0;border-radius:999px;background:transparent;color:var(--wa-accent-text);font:inherit;font-size:13.5px;font-weight:500;cursor:pointer}
.wa-agent-btn:hover:not(:disabled){background:var(--wa-hover)}
.wa-agent-btn[data-primary]{background:var(--wa-accent);color:var(--wa-on-accent)}
.wa-agent-btn[data-primary]:hover:not(:disabled){background:color-mix(in srgb,var(--wa-accent) 88%,var(--wa-text))}
.wa-agent-btn:disabled{opacity:.5;cursor:default}
.wa-agent-btn:focus-visible,.wa-agent-opt:focus-within,.wa-agent-dir textarea:focus-visible{outline:2px solid var(--wa-accent);outline-offset:1px}
.wa-agent-questions{display:grid;gap:8px;min-width:0}
.wa-agent-q{min-width:0;margin:0;padding:0;border:0}
.wa-agent-q legend{float:left;width:100%;padding:0}
.wa-agent-q legend+*{clear:both}
.wa-agent-opts{display:grid;gap:4px;margin-top:6px}
.wa-agent-opt{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:7px 9px;border-radius:8px;background:color-mix(in srgb,var(--wa-text) 7%,transparent);cursor:pointer}
.wa-agent-opt[data-on="true"]{background:color-mix(in srgb,var(--wa-accent) 20%,transparent)}
.wa-agent-opt input{flex:none;margin-top:3px;accent-color:var(--wa-accent)}
.wa-agent-opt-body{display:grid;gap:1px;min-width:0;font-size:13.5px;line-height:18px}
.wa-agent-opt-body strong{font-weight:500;overflow-wrap:anywhere}
.wa-agent-opt-body small{color:var(--wa-sub);font-size:12px;line-height:16px;overflow-wrap:anywhere}
.wa-agent-dir{display:grid;gap:3px;margin-top:6px}
.wa-agent-dir label{color:var(--wa-sub);font-size:12px}
.wa-agent-dir textarea{box-sizing:border-box;width:100%;min-height:52px;padding:6px 8px;border:0;border-radius:8px;background:color-mix(in srgb,var(--wa-text) 7%,transparent);color:var(--wa-text);font:inherit;font-size:13.5px;resize:vertical}
.wa-agent-inline-event{flex:none;overflow:visible!important;padding:0!important}
@media(max-width:640px){.wa-agent-log{padding:10px 12px}.wa-agent-bubble{max-width:90%}}
@container (max-width:640px){.wa-agent-bubble{max-width:90%}}
.wa-floq-needs-you{flex:none;display:inline-flex;align-items:center;min-height:20px;padding:0 8px;border-radius:4px;background:var(--wa-badge);color:var(--wa-on-accent);font-size:11px;font-weight:600;line-height:20px;white-space:nowrap}
.wa-floq-state{flex:none;color:var(--wa-sub);font-size:12px;line-height:20px;white-space:nowrap}
.wa-floq-state[data-tone="warn"]{color:var(--wa-danger)}
.wa-rowwrap{position:relative;contain:layout style}
/* The menu button is always laid out (never display:none): a hidden trigger has no box, and its open menu would be placed at the window's top-left corner. It fades in instead. */
.wa-rowmenu{position:absolute;right:8px;bottom:8px;opacity:0;transform:translateX(4px);pointer-events:none}
.wa-rowwrap:hover .wa-rowmenu,.wa-rowwrap:focus-within .wa-rowmenu,.wa-rowmenu:has([data-state="open"]){opacity:1;transform:none;pointer-events:auto}
@media (prefers-reduced-motion:no-preference){.wa-rowmenu{transition:opacity .15s ease-out,transform .15s ease-out}}
/* the menu button takes room from the preview line instead of covering it */
.wa-rowwrap:is(:hover,:focus-within) .wa-row .wa-line:last-child,.wa-rowwrap:has(.wa-rowmenu [data-state="open"]) .wa-row .wa-line:last-child{padding-right:34px}
@media (hover:none){.wa-rowwrap .wa-row .wa-line:last-child{padding-right:0!important}}
.wa-rowmenu .wa-iconbtn{width:28px;height:28px;background:var(--wa-hover)}
@media (hover:none){.wa-rowmenu{display:none!important}}
.wa-archived{flex:none;display:flex;align-items:center;gap:22px;width:100%;height:50px;padding:0 20px 0 26px;border:0;border-bottom:1px solid var(--wa-line);background:transparent;color:var(--wa-text);font:inherit;font-size:15px;text-align:left;cursor:pointer}
.wa-archived:hover{background:var(--wa-hover)}
.wa-archived:focus-visible{outline:2px solid var(--wa-accent);outline-offset:-2px}
.wa-archived svg{width:20px;height:20px;color:var(--wa-accent-text)}
.wa-archived span{flex:1}
.wa-archived b{font-size:12px;font-weight:600;color:var(--wa-accent-text)}
.wa-head-actions{display:flex;align-items:center;gap:2px;margin-left:auto}
.wa-chat-head .wa-who{flex:1;min-width:0}
.wa-root .wa-who-btn{flex:1;min-width:0;display:flex;align-items:center;gap:12px;height:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.wa-root .wa-who-btn:focus-visible{outline:2px solid var(--wa-accent);outline-offset:-2px}
.wa-chat-area{position:relative;display:flex;min-width:0;min-height:0}
.wa-chat-area>.wa-chat-pane{flex:1;min-width:0}
.wa-side{flex:none;width:clamp(300px,34%,400px);display:flex;flex-direction:column;min-height:0;border-left:1px solid var(--wa-line);overflow:hidden}
@container (max-width:1000px){.wa-side{position:absolute;inset:0;width:auto;border-left:0;z-index:5;background:var(--wa-solid)}}
.wa-overlay{position:absolute;inset:0;z-index:6;display:flex;flex-direction:column;min-height:0;background:var(--wa-solid)}
.wa-list-pane{position:relative}
.wa-gate{position:absolute;inset:0;display:flex;flex-direction:column;min-height:0;background:var(--wa-bar);overflow:auto}
.wa-gate>:last-child{flex:1;min-height:0;position:relative}
.wa-root .wa-gate-back{align-self:flex-start;margin:10px 12px 0;color:var(--wa-sub);gap:6px}
.wa-root .wa-gate-back svg{width:16px;height:16px}
.wa-list-pane .wa-head{gap:2px}
.wa-list-pane .wa-title{margin-right:auto}
/* System notices: level-tinted avatar, thread bubbles, call to action */
.wa-notice-av{--lv:var(--wa-sub);align-self:center;flex:none;display:grid;place-items:center;margin-right:14px;border-radius:50%;background:color-mix(in oklab,var(--lv) 18%,var(--wa-solid));color:var(--lv)}
.wa-notice-av[data-level="error"],.wa-notice-bubble[data-level="error"]{--lv:#dc2626}
.wa-notice-av[data-level="warning"],.wa-notice-bubble[data-level="warning"]{--lv:#d97706}
.wa-notice-av[data-level="success"],.wa-notice-bubble[data-level="success"]{--lv:#059669}
.wa-notice-av[data-level="info"],.wa-notice-bubble[data-level="info"]{--lv:#0284c7}
.dark .wa-notice-av[data-level="error"],.dark .wa-notice-bubble[data-level="error"]{--lv:#f87171}
.dark .wa-notice-av[data-level="warning"],.dark .wa-notice-bubble[data-level="warning"]{--lv:#fbbf24}
.dark .wa-notice-av[data-level="success"],.dark .wa-notice-bubble[data-level="success"]{--lv:#34d399}
.dark .wa-notice-av[data-level="info"],.dark .wa-notice-bubble[data-level="info"]{--lv:#38bdf8}
.wa-notice-av{background:color-mix(in oklab,var(--lv) 20%,var(--wa-solid))}
.wa-chat-head .wa-notice-av,.wa-chat-head .wa-floq-av{margin-right:0}
.wa-notice-count{flex:none;display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:color-mix(in oklab,var(--wa-text) 10%,transparent);color:var(--wa-sub);font-size:11px;font-weight:500;font-variant-numeric:tabular-nums}
.wa-notice-log{display:flex;flex-direction:column}
.wa-notice-col{width:min(100%,760px);margin:0 auto}
.wa-notice-bubble{max-width:min(78%,560px);padding-left:12px;box-shadow:inset 3px 0 0 var(--lv),var(--wa-shadow)}
.wa-notice-title{display:flex;align-items:flex-start;gap:6px;color:var(--wa-text);font-size:14.2px;line-height:19px}
.wa-notice-title svg{flex:none;margin-top:1.5px;color:var(--lv)}
.wa-notice-title b{font-weight:600;overflow-wrap:anywhere}
.wa-notice-body{margin-top:2px;color:var(--wa-text)}
.wa-notice-msg[data-direction="agent"][data-first="true"] .wa-agent-bubble::before{display:none}
.wa-notice-msg[data-direction="agent"][data-first="true"] .wa-agent-bubble{border-top-left-radius:var(--wa-radius,8px)}
.wa-notice-cta{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 6px}
@container (max-width:640px){.wa-notice-bubble{max-width:94%}}
.wa-preview-missed,.wa-preview-missed svg{color:var(--wa-danger)}
`;
