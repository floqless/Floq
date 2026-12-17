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
.wa-agent-msg{display:flex;margin:7px 0;align-items:flex-end}
.wa-agent-msg[data-direction="user"]{justify-content:flex-end}
.wa-agent-bubble{max-width:min(78%,680px);padding:9px 11px;border:1px solid var(--wa-line);border-radius:8px;background:var(--wa-panel);color:var(--wa-text);overflow-wrap:anywhere;box-shadow:0 1px 1px color-mix(in srgb,var(--wa-text) 6%,transparent)}
.wa-agent-msg[data-direction="user"] .wa-agent-bubble{background:var(--wa-active)}
.wa-agent-bubble .wa-md{font-size:13px;line-height:1.55}
.wa-agent-from{display:block;margin-bottom:2px;font-size:11.5px;font-weight:600;color:var(--wa-sub)}
.wa-agent-time{display:block;margin-top:5px;color:var(--wa-sub);font-size:10px;text-align:right}
.wa-agent-status{display:block;margin-top:4px;color:var(--wa-sub);font-size:10px;letter-spacing:.02em}
.wa-agent-composer{flex:none;padding:10px 16px;border-top:1px solid var(--wa-line);background:var(--wa-panel)}
.wa-agent-compose{display:flex;align-items:flex-end;gap:8px;max-width:900px;margin:auto;padding:7px 8px 7px 12px;border:1px solid var(--wa-line);border-radius:8px;background:var(--wa-field)}
.wa-agent-compose textarea{flex:1;min-height:24px;max-height:130px;resize:none;border:0;outline:0;background:transparent;color:var(--wa-text);font:inherit;line-height:1.45}
.wa-agent-inline-event{flex:none;overflow:visible!important;padding:0!important}
.wa-agent-inline-event .wa-floq-container{width:100%;height:auto}
.wa-agent-inline-event .wa-floq-card{flex:none;min-height:0;padding:12px;border:1px solid var(--wa-line);border-radius:6px;background:var(--wa-panel)}
.wa-agent-inline-event .wa-floq-card-actions{margin-top:10px;padding-top:10px}
.wa-agent-inline-event .wa-floq-card-head{margin-bottom:8px}
.wa-agent-inline-event .wa-floq-card-title{margin:0;font-size:15px}
.wa-agent-inline-event .wa-floq-code{padding:0;border:0;background:transparent;font:inherit}
.wa-agent-inline-event .wa-dec-legend{display:grid;gap:4px}
.wa-agent-inline-event .wa-dec-header{font-size:12px;color:var(--wa-sub)}
.wa-agent-event-label{color:var(--wa-sub);font-size:11px;font-weight:400}
.wa-agent-inline-event .wa-dec-q{padding-top:0;border-top:0}
.wa-agent-inline-event .wa-dec-opt-body{display:grid;gap:3px}
.wa-agent-inline-event .wa-dec-opt-body small{color:var(--wa-sub)}
@media(max-width:640px){.wa-agent-log{padding:10px}.wa-agent-bubble{max-width:90%}.wa-agent-composer{padding:8px}}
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
.wa-preview-missed,.wa-preview-missed svg{color:var(--wa-danger)}
`;
