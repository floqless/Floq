import { useRuntime } from "@/lib/runtime/store";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { IconDeviceMobile, IconArrowLeft, IconArrowRight, IconPin, IconPinnedOff, IconRefresh, IconWorld, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { openExternal } from "@/lib/open-external";
import { TinyViewer } from "./tiny-viewer";
import "./chat-browser.css";

type Agent = { sessionId: string | null; name: string };
const Browser = createContext<{ tiny: boolean; toggleTiny: () => void; open: boolean; toggle: () => void } | null>(null);

export function BrowserButton() {
  const browser = useContext(Browser);
  if (!browser) return null;
  const label = browser.open ? "Hide browser" : "Open browser";
  return <>
    {isTauri() && /Windows/i.test(navigator.userAgent) && <Button type="button" variant="ghost" size="icon" title="TinyDroid" aria-label="TinyDroid" aria-pressed={browser.tiny} onClick={browser.toggleTiny}>
      <IconDeviceMobile aria-hidden />
    </Button>}
    <Button type="button" variant="ghost" size="icon" title={label} aria-label={label} aria-pressed={browser.open} onClick={browser.toggle}><IconWorld aria-hidden /></Button>
  </>;
}

function PanelControl({ agents, device, execute }: {
  agents: Agent[];
  device: "chatBrowserPoll" | "tinyDroidPoll";
  execute: (args: string[]) => Promise<string>;
}) {
  const { client } = useRuntime();
  const session = useContext(PanelSession);
  const [manual, setManual] = useState(session?.manual ?? false);
  const manualRef = useRef(manual);
  const [active, setActive] = useState("");
  const action = useRef(execute);
  useLayoutEffect(() => { action.current = execute; }, [execute]);
  const members = JSON.stringify([...new Set(agents.flatMap(a => a.sessionId ? [a.sessionId] : []))].sort());
  const controller = agents.find(a => a.sessionId === active);
  useLayoutEffect(() => {
    if (!client || members === "[]") return;
    const ids: string[] = JSON.parse(members);
    const owner = crypto.randomUUID();
    let stopped = false;
    let busy = false;
    let idle: number;
    const timers = new Map<string, number>();
    const release = (id: string) => client[device](id, owner, { stop: true }).catch(() => {});
    async function poll(id: string, reply?: { id: string; result: string }) {
      if (!client || stopped) return;
      try {
        const { request } = await client[device](id, owner, manualRef.current ? { manual: true } : reply);
        if (stopped) { void release(id); return; }
        if (request) {
          let result = "Another action is running. Try again when the panel is visible and idle.";
          if (!manualRef.current && !busy && !document.hidden) {
            busy = true;
            clearTimeout(idle);
            setActive(id);
            try { result = await action.current(request.args); }
            catch (error) { result = device === "tinyDroidPoll" ? String(error).slice(0, 300) : "Action failed. Read the screen again."; }
            finally {
              busy = false;
              if (!stopped) idle = window.setTimeout(() => setActive(""), 15000);
            }
          }
          if (!stopped) void poll(id, { id: request.id, result });
          return;
        }
      } catch {
        if (!stopped) timers.set(id, window.setTimeout(() => void poll(id), 3000));
        return;
      }
      timers.set(id, window.setTimeout(() => void poll(id), device === "tinyDroidPoll" ? 250 : 600));
    }
    ids.forEach(id => void poll(id));
    return () => {
      stopped = true;
      clearTimeout(idle);
      timers.forEach(timer => clearTimeout(timer));
      ids.forEach(id => void release(id));
      setActive("");
    };
  }, [client, device, members]);
  if (!client || members === "[]") return null;
  return <div className={device === "tinyDroidPoll" ? "flex min-w-0 flex-1 flex-wrap items-center gap-2" : "flex flex-wrap items-center gap-3 border-b px-4 py-2 text-sm"}>
    <span role="status" className="mr-auto truncate text-muted-foreground">
      {manual ? "You have control" : controller ? controller.name + " has control" : "Agents in this chat can take control"}
    </span>
    <Button size="sm" variant="secondary" onClick={() => {
      manualRef.current = !manual;
      if (session) session.manual = !manual;
      setActive("");
      setManual(!manual);
    }}>{manual ? "Return control to agents" : "Take control"}</Button>
  </div>;
}

function address(input: string) {
  const value = input.trim();
  if (!value) return "";
  const url = /^(https?:\/\/)/i.test(value) ? value : /^(localhost|[^\s/]+\.[^\s/]+)(:\d+)?(\/.*)?$/i.test(value)
    ? "https://" + value : "https://www.bing.com/search?q=" + encodeURIComponent(value);
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password && ["http:", "https:"].includes(parsed.protocol)) return parsed.href;
  } catch { /* invalid address */ }
  throw new Error("Enter a valid web address");
}

// Native supports one live viewer of each kind. Keep its handle in memory
// across chat navigation, never in persisted chat history.
type Panel = { chat: string; owner: string; manual: boolean; url: string; online: boolean; debug: boolean };
const live: { browser?: Panel; tiny?: Panel } = {};
const PanelSession = createContext<Panel | null>(null);
function closePanel(kind: keyof typeof live) {
  const panel = live[kind];
  if (!panel) return;
  delete live[kind];
  if (isTauri()) void invoke(kind === "browser" ? "chat_browser" : "tiny_stop",
    { owner: panel.owner, action: "close" }).catch(() => {});
}

export function ChatBrowser({ children, groupId, agents, share }: { agents: Agent[]; children: ReactNode; groupId?: string; share?: (url: string) => Promise<boolean> }) {
  const key = groupId ? "floq:group-browser:" + groupId : "";
  const [pinned, setPinned] = useState(() => !!key && localStorage.getItem(key) === "1");
  const chat = key || "dm:" + agents[0]?.sessionId;
  const [tiny, setTiny] = useState(() => live.tiny?.chat === chat);
  const [open, setOpen] = useState(() => !tiny && (pinned || live.browser?.chat === chat));
  const [session] = useState<Panel>(() => {
    const saved = tiny ? live.tiny : live.browser;
    return saved?.chat === chat ? saved : { chat, owner: isTauri() ? crypto.randomUUID() : "web", manual: false, url: "", online: false, debug: false };
  });
  useLayoutEffect(() => {
    if (!open && !tiny) return;
    const kind = tiny ? "tiny" : "browser";
    if (live[kind] && live[kind] !== session) closePanel(kind);
    live[kind] = session;
  }, [tiny, open, session]);
  const togglePanel = (kind: "browser" | "tiny") => {
    if (open) closePanel("browser");
    if (tiny) closePanel("tiny");
    Object.assign(session, { owner: isTauri() ? crypto.randomUUID() : "web", url: "", manual: false, online: false, debug: false });
    setOpen(kind === "browser" && !open);
    setTiny(kind === "tiny" && !tiny);
  };
  const toggle = () => togglePanel("browser");
  const toggleTiny = () => togglePanel("tiny");
  const pin = () => {
    if (pinned) localStorage.removeItem(key);
    else localStorage.setItem(key, "1");
    setPinned(!pinned);
    toast.success(pinned ? "Browser removed from group" : "Browser pinned to this group on this device");
  };
  return <Browser value={{ open, toggle, tiny, toggleTiny }}>
    <div className="chat-split">
      {children}
      <PanelSession value={session}>
      {tiny && <TinyPane agents={agents} close={toggleTiny} />}
      {open && <BrowserPane agents={agents} close={toggle} pin={key ? pin : undefined} pinned={pinned} share={share} />}
      </PanelSession>
    </div>
  </Browser>;
}

function BrowserPane({ agents, close, pin, pinned, share }: { agents: Agent[]; close: () => void; pin?: () => void; pinned: boolean; share?: (url: string) => Promise<boolean> }) {
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const session = useContext(PanelSession)!;
  const [draft, setDraft] = useState(session.url);
  const [current, setCurrent] = useState(session.url);
  useLayoutEffect(() => { session.url = current; }, [current, session]);
  const [failure, setFailure] = useState("");
  const [sharing, setSharing] = useState(false);
  const owner = session.owner;
  const native = isTauri() && /Windows/i.test(navigator.userAgent);
  const command = (action: string, url?: string, bounds?: number[]) => invoke<string>("chat_browser", { owner, action, url, bounds });
  const started = useRef(!!session.url);
  const last = useRef("");
  const navigate = async () => {
    try {
      const url = address(draft);
      if (!url) return;
      if (!native) { await openExternal(url); return; }
      setFailure("");
      if (started.current) await command("go", url);
      else {
        const box = host.current!;
        await command("open", url, geometry(box));
        started.current = true;
      }
      input.current?.blur();
      setCurrent(url);
      setDraft(url);
    } catch (error) { setFailure(String(error)); }
  };
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    let pending = false;
    const refresh = async () => {
      if (!started.current || !host.current || pending) return;
      pending = true;
      try {
        const bounds = geometry(host.current);
        const hidden = document.hidden || bounds.some((v, i) => i > 1 ? v <= 0 : v < 0)
          || !!document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]');
        const signature = hidden ? "hidden" : bounds.join(",");
        const action = last.current === signature ? "address" : hidden ? "hide" : "resize";
        const url = await command(action, undefined, bounds);
        if (disposed) return;
        last.current = signature;
        if (/^https?:\/\//i.test(url)) {
          setCurrent(url);
          if (document.activeElement !== input.current) setDraft(url);
        }
      } catch (error) { if (!disposed) setFailure(String(error)); }
      finally { pending = false; }
    };
    const observer = new ResizeObserver(refresh);
    observer.observe(host.current!);
    const timer = window.setInterval(refresh, 350);
    const overlays = new MutationObserver(() => { if (started.current) void refresh(); });
    overlays.observe(document.body, { childList: true });
    return () => {
      disposed = true;
      observer.disconnect();
      overlays.disconnect();
      clearInterval(timer);
      void command("hide").catch(() => {});
    };
  }, [native, owner]);
  const execute = async (args: string[]) => {
    if (last.current === "hidden") return "Wait for the user to return to the browser";
    const [op, value] = args;
    let result = "Action blocked";
    if (op === "go" && value && /^https?:\/\//i.test(value)) {
      const target = address(value);
      if (started.current) result = await command("go", target);
      else if (host.current) {
        result = await command("open", target, geometry(host.current));
        started.current = true;
        setCurrent(target);
        setDraft(target);
      }
    }
    else if (!started.current) result = "No page open. Use floq browser chat go URL first.";
    else if (op === "back" || op === "forward" || op === "reload") result = await command(op);
    else if (op && ["read", "click", "fill", "scroll", "enter"].includes(op)) result = await command("interact", JSON.stringify(args));
    return result;
  };

  const pinTitle = pinned ? "Remove browser from group" : "Add browser to group";
  return <aside aria-label="Chat browser" className="chat-browser">
    <div className="flex items-center gap-2 px-4 py-3">
      <IconWorld size={16} /><strong className="mr-auto text-sm">Browser</strong>
      {pin && <Button variant="ghost" size="xs" title={pinTitle} aria-label={pinTitle} aria-pressed={pinned} onClick={pin}>{pinned ? <IconPinnedOff /> : <IconPin />}{pinned ? "Pinned" : "Add to group"}</Button>}
      {share && current && <Button variant="secondary" size="xs" disabled={sharing} title={current} onClick={async () => {
        if (!window.confirm("Send this address to the group?\n\n" + current)) return;
        setSharing(true);
        try { if (!await share(current)) throw new Error(); }
        catch { toast.error("Could not share this link"); }
        finally { setSharing(false); }
      }}>Share link</Button>}
      <Button variant="ghost" size="icon-xs" aria-label="Close browser" onClick={close}><IconX /></Button>
    </div>
    <form className="flex items-center gap-2 border-b px-4 pb-3" onSubmit={(e) => { e.preventDefault(); void navigate(); }}>
      {native && (["back", "forward", "reload"] as const).map((action, i) => {
        const Icon = [IconArrowLeft, IconArrowRight, IconRefresh][i]!;
        return <Button key={action} type="button" size="icon-xs" variant="ghost" disabled={!current} aria-label={action} onClick={() => void command(action).catch(() => toast.error("Navigation unavailable"))}><Icon /></Button>;
      })}
      <Input ref={input} autoFocus aria-label="Browser address" className="flex-1" placeholder="Search or enter address" value={draft} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setDraft(e.target.value)} />
      <Button size="sm" type="submit" disabled={!draft.trim()}>Go</Button>
    </form>
    {native && <PanelControl agents={agents} device="chatBrowserPoll" execute={execute} />}
    {failure && <p role="alert" className="px-4 py-3 text-sm text-destructive">{failure}</p>}
    <div ref={host} className="grid min-h-0 flex-1 place-items-center">
      {!current && <div className="max-w-xs p-4 text-center text-sm text-muted-foreground"><IconWorld className="mx-auto mb-3 size-8" />
        {native ? "Enter an address or ask an agent in this chat to navigate." : "Embedded browsing requires Floq for Windows. Go opens your default browser."}</div>}
    </div>
  </aside>;
}

function geometry(element: HTMLElement) {
  const { left, top, width, height } = element.getBoundingClientRect();
  return [left, top, width, height].map((v) => Math.round(v * window.devicePixelRatio));
}

function TinyPane({ agents, close }: { agents: Agent[]; close: () => void }) {
  const session = useContext(PanelSession)!;
  const [owner, setOwner] = useState(session.debug ? session.owner : "");
  const [installing, setInstalling] = useState(false);
  const [online, setOnline] = useState(session.online);
  const [running, setRunning] = useState(!!session.url);
  const [url, setUrl] = useState(session.url);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!running || session.url) return;
    const owner = session.owner;
    let disposed = false;
    const stop = () => invoke("tiny_stop", { owner }).catch(() => {});
    let debug = true;
    const launch = () => invoke<string>("tiny_start", { owner, online, debug });
    void launch().catch(e => {
      if (disposed || !String(e).includes("Android SDK Platform-Tools")) throw e;
      debug = false;
      return launch();
    }).then(address => {
      if (disposed) return void stop();
      Object.assign(session, { url: address, debug, online });
      setUrl(address);
      if (debug) setOwner(owner);
      else toast.error("Manual control only. Install Android SDK Platform-Tools for agent access.");
    }).catch(e => {
      if (!disposed) { setError(String(e)); setRunning(false); }
    });
    return () => {
      disposed = true;
      if (!session.url) void stop();
    };
  }, [online, running, session]);
  const stopDevice = () => {
    void invoke("tiny_stop", { owner: session.owner }).catch(() => {});
    Object.assign(session, { url: "", manual: false, debug: false, owner: crypto.randomUUID() });
    setRunning(false);
    setUrl("");
    setOwner("");
  };

  return <aside className="chat-browser" aria-label="TinyDroid">
    <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm">
      {running && url ? owner && <PanelControl agents={agents} device="tinyDroidPoll"
        execute={args => invoke<string>("tiny_action", { owner, args })} /> :
        <><IconDeviceMobile size={16} /><strong>TinyDroid</strong></>}
      <Button className="ml-auto" size="icon-xs" variant="ghost" aria-label="Close TinyDroid" onClick={close}><IconX /></Button>
    </div>
    {running ? url ? <TinyViewer url={url}>
      {owner && <Button variant="secondary" size="sm" disabled={installing} onClick={async () => {
        setInstalling(true);
        try {
          if (await invoke<boolean>("tiny_install", { owner })) toast.success("APK installed on TinyDroid");
        } catch (error) { toast.error(String(error)); }
        finally { setInstalling(false); }
      }}>{installing ? "Installing..." : "Install APK"}</Button>}
      <Button size="sm" variant="secondary" onClick={stopDevice}>Stop</Button>
    </TinyViewer> :
      <p role="status" className="p-4">Starting Android&hellip;</p> :
      <div className="flex min-h-0 flex-1 overflow-y-auto p-4">
        <div className="m-auto flex w-full max-w-sm flex-col gap-5 py-4">
          <FieldDescription>Agents in this chat can read and operate Android through local ADB. Take control at any time to stop agent access.</FieldDescription>
          <Field orientation="horizontal">
            <FieldLabel><Checkbox checked={online} onCheckedChange={checked => setOnline(checked === true)} /> Allow network access</FieldLabel>
          </Field>
          <Button onClick={() => { setError(""); setRunning(true); }}>Start TinyDroid</Button>
          {error && <FieldError className="break-words">{error}</FieldError>}
        </div>
      </div>}
  </aside>;
}
