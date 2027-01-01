import { createPortal } from "react-dom";
import { useRuntime } from "@/lib/runtime/store";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Switch } from "@/components/ui/switch";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { IconWifi, IconSearch, IconPlayerPlayFilled, IconLink, IconHandStop, IconRobot, IconDeviceMobile, IconArrowLeft, IconArrowRight, IconPin, IconPinnedOff, IconRefresh, IconWorld, IconX } from "@/components/icons";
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

function PanelControl({ agents, device, execute, destination }: {
  destination?: HTMLElement | null;
  agents: Agent[];
  device: "chatBrowserPoll" | "tinyDroidPoll";
  execute: (args: string[], sessionId: string) => Promise<string>;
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
        const kind = device === "chatBrowserPoll" ? "browser" : "tiny";
        if (pending?.started && pending.session === id && pending.kind === kind && live[kind] === session && activeChat?.accepts(id)
            && (kind === "browser" || binding?.slot)) {
          pending.finish(manualRef.current ? "The user has control." : undefined);
        }
        if (request) {
          let result = "Another action is running. Try again when the panel is visible and idle.";
          if (!manualRef.current && !busy && (!document.hidden || device === "tinyDroidPoll")) {
            busy = true;
            clearTimeout(idle);
            setActive(id);
            try { result = await action.current(request.args, id); }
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
  const controls = <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
    <span role="status" className="mr-auto flex min-w-0 items-center gap-2 text-muted-foreground">
      {manual ? <IconHandStop size={16} /> : <IconRobot size={16} />}
      <span className="truncate">{manual ? "You have control" : controller ? controller.name + " has control" : "Agent access on"}</span>
    </span>
    <Button size="sm" variant="ghost" onClick={() => {
      manualRef.current = !manual;
      if (session) session.manual = !manual;
      setActive("");
      setManual(!manual);
    }}>{manual ? "Return control to agents" : "Take control"}</Button>
  </div>;
  return destination === undefined ? controls : destination && createPortal(controls, destination);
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
type Panel = { chat: string; groupProject?: string; members?: (string | null)[]; owner: string; manual: boolean; url: string; online: boolean; debug: boolean };
const live: { browser?: Panel; tiny?: Panel } = {};
const PanelSession = createContext<Panel | null>(null);
// The device lease belongs to the app, not to the currently mounted chat.
type Binding = { panel: Panel; owner: string; projectId?: string; agents: Agent[]; slot: HTMLElement | null };
let binding: Binding | null = null;
const listeners = new Set<() => void>();
function bindDevice(next: Binding | null) {
  binding = next;
  listeners.forEach(notify => notify());
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function TinyDroidHost() {
  const { client, user, activeOrganizationId } = useRuntime();
  const device = useSyncExternalStore(subscribe, () => binding);
  useLayoutEffect(() => () => {
    if (live.tiny) closePanel("tiny");
  }, [client, user?.id, activeOrganizationId]);
  if (!device || !client || !user) return null;
  const { panel, owner, agents, slot, projectId } = device;
  return <PanelSession value={panel}>
    <PanelControl key={owner} agents={agents} device="tinyDroidPoll" destination={slot}
      execute={async (args, id) => {
        if (projectId && !binding?.slot) {
          const group = await client.projectGroup(projectId);
          if ("floq:group-browser:" + group.id !== panel.chat || !group.members.some(m => m.sessionId === id))
            return "This session is no longer in the device's group.";
        }
        if (binding?.owner !== owner || panel.manual || !binding.agents.some(a => a.sessionId === id))
          return "Device control ended";
        return invoke<string>("tiny_action", { owner, args });
      }} />
  </PanelSession>;
}

function TinyControlSlot({ agents, owner, projectId }: { agents: Agent[]; owner: string; projectId?: string }) {
  const panel = useContext(PanelSession)!;
  const ref = useRef<HTMLDivElement>(null);
  const members = JSON.stringify(agents.map(({sessionId, name}) => ({sessionId, name})));
  useLayoutEffect(() => {
    const slot = ref.current;
    bindDevice({ panel, owner, projectId, agents: JSON.parse(members), slot });
    return () => {
      if (binding?.slot === slot) bindDevice({ ...binding, slot: null });
    };
  }, [panel, owner, projectId, members]);
  return <div className="contents" ref={ref} />;
}

type LaunchKind = "browser" | "tiny";
type Launch = { id: string; session: string; kind: LaunchKind };
let pending: (Launch & { started?: boolean; finish: (error?: string) => void }) | null = null;
let activeChat: { accepts: (id: string) => boolean; show: (kind: LaunchKind) => void } | null = null;

export function requestPanel(frame: Launch, navigate: (projectId?: string) => void, reply: (error?: string) => void) {
  if (pending) return reply("A panel is opening.");
  if (live.browser?.manual || live.tiny?.manual) return reply("The user has control.");
  const existing = live[frame.kind];
  if (existing && !existing.members?.includes(frame.session)) return reply("This panel belongs to another chat.");
  const timer = window.setTimeout(() => finish("The panel did not become ready."), 40000);
  function finish(error?: string) {
    if (pending?.id !== frame.id) return;
    window.clearTimeout(timer);
    pending = null;
    reply(error);
  }
  pending = { ...frame, finish };
  if (activeChat?.accepts(frame.session)) activeChat.show(frame.kind);
  else navigate(existing?.groupProject);
}

export function cancelPanelRequest() { pending?.finish("Desktop disconnected."); }

function closePanel(kind: keyof typeof live) {
  if (pending?.kind === kind) pending.finish("Panel closed.");
  const panel = live[kind];
  if (!panel) return;
  delete live[kind];
  if (kind === "tiny") bindDevice(null);
  if (isTauri()) void invoke(kind === "browser" ? "chat_browser" : "tiny_stop",
    { owner: panel.owner, action: "close" }).catch(() => {});
}

export function ChatBrowser({ children, groupId, projectId, agents, share }: { projectId?: string; agents: Agent[]; children: ReactNode; groupId?: string; share?: (url: string) => Promise<boolean> }) {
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
    if (kind === "tiny" && !tiny && live.tiny?.url && live.tiny.chat !== chat) {
      toast.error("TinyDroid is running in another chat. Stop it there before switching.");
      return;
    }
    if (open) closePanel("browser");
    if (tiny) closePanel("tiny");
    Object.assign(session, { owner: isTauri() ? crypto.randomUUID() : "web", url: "", manual: false, online: false, debug: false });
    setOpen(kind === "browser" && !open);
    setTiny(kind === "tiny" && !tiny);
  };
  const [launchTiny, setLaunchTiny] = useState(0);
  useLayoutEffect(() => {
    session.groupProject = groupId ? projectId : undefined;
    session.members = agents.map(agent => agent.sessionId);
    const entry = {
      accepts: (id: string) => agents.some(a => a.sessionId === id),
      show: (kind: LaunchKind) => {
        if (!pending || pending.started) return;
        pending.started = true;
        if (session.manual) return pending?.finish("The user has control.");
        if (live[kind] && live[kind] !== session) return pending?.finish("This panel belongs to another chat.");
        if (kind === "browser") {
          if (tiny) return pending?.finish("TinyDroid is open. Close it before switching panels.");
          if (!open) togglePanel("browser");
        } else {
          if (open) return pending?.finish("Browser is open. Close it before switching panels.");
          if (session.url && !session.debug) return pending?.finish("Android SDK Platform-Tools required for agent control.");
          if (!tiny) togglePanel("tiny");
          setLaunchTiny(n => n + 1);
        }
      },
    };
    activeChat = entry;
    if (pending && entry.accepts(pending.session)) entry.show(pending.kind);
    return () => { if (activeChat === entry) activeChat = null; };
  });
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
      {tiny && <TinyPane launch={launchTiny} projectId={projectId} agents={agents} close={toggleTiny} />}
      {open && <BrowserPane agents={agents} close={toggle} pin={key ? pin : undefined} pinned={pinned} share={share} />}
      </PanelSession>
    </div>
  </Browser>;
}

function PanelIllustration({ phone = false, loading = false }: { phone?: boolean; loading?: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 160 100" className="panel-illustration" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <g opacity=".23" strokeDasharray="1 6">
      <path d="M4 50H156M17 34H143M17 66H143" />
      <circle cx="80" cy="50" r="47" />
    </g>
    {phone ? <>
      <rect x="55" y="8" width="50" height="84" rx="10" fill="var(--background)" />
      <path d="M74 14h12M74 86h12" />
      <g className={loading ? "panel-boot" : undefined}>
        <rect x="66" y="39" width="28" height="22" rx="8" fill="var(--brand)" stroke="none" />
        <path d="M71 40l-3-5m21 5 3-5" stroke="var(--brand)" strokeWidth="2.4" />
        <path d="M75 48v4m10-4v4" stroke="var(--brand-foreground)" strokeWidth="3" />
      </g>
    </> : <>
      <g transform="rotate(-18 80 50)">
        <circle cx="80" cy="50" r="34" fill="var(--background)" />
        <ellipse cx="80" cy="50" rx="16" ry="34" />
        <path d="M46 50h68M51 32q29 10 58 0M51 68q29-10 58 0" />
      </g>
      <path d="M95 51l32 13-13 5 9 13-7 5-9-14-9 11z" fill="var(--brand)" stroke="var(--background)" strokeWidth="3" />
    </>}
  </svg>;
}

function BrowserPane({ agents, close, pin, pinned, share }: { agents: Agent[]; close: () => void; pin?: () => void; pinned: boolean; share?: (url: string) => Promise<boolean> }) {
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const session = useContext(PanelSession)!;
  const [draft, setDraft] = useState(session.url);
  const [current, setCurrent] = useState(session.url);
  useLayoutEffect(() => { session.url = current; }, [current, session]);
  const [failure, setFailure] = useState("");
  const [confirmLink, setConfirmLink] = useState("");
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
  const addressBar = <form className="panel-address" onSubmit={event => { event.preventDefault(); void navigate(); }}>
    {current ? <IconWorld size={16} /> : <IconSearch size={18} />}
    <Input ref={input} autoFocus={!current} aria-label="Browser address" placeholder="Search or enter address" value={draft}
      onFocus={e => e.currentTarget.select()} onChange={e => setDraft(e.target.value)} />
    <Button size="icon-sm" variant="ghost" type="submit" disabled={!draft.trim()} aria-label="Go"><IconArrowRight /></Button>
  </form>;
  return <aside aria-label="Chat browser" className="chat-browser">
    <div className="flex flex-wrap items-center gap-1 border-b px-3 py-2">
      {native && <PanelControl agents={agents} device="chatBrowserPoll" execute={execute} />}
      <div className="ml-auto flex items-center gap-1">
        {share && current && <Button variant="ghost" size="icon-sm" disabled={sharing} title="Send link to group" aria-label="Send link to group" onClick={() => setConfirmLink(current)}><IconLink /></Button>}
        {pin && <Button variant="ghost" size="icon-sm" title={pinTitle} aria-label={pinTitle} aria-pressed={pinned} className="aria-pressed:bg-accent" onClick={pin}>{pinned ? <IconPinnedOff /> : <IconPin />}</Button>}
        <Button variant="ghost" size="icon-sm" aria-label="Close browser" onClick={close}><IconX /></Button>
      </div>
    </div>
    {current && <div className="flex items-center gap-1 border-b px-3 py-2">
      {native && (["back", "forward", "reload"] as const).map((action, i) => {
        const Icon = [IconArrowLeft, IconArrowRight, IconRefresh][i]!;
        return <Button key={action} type="button" size="icon-sm" variant="ghost" aria-label={action} onClick={() => void command(action).catch(() => toast.error("Navigation unavailable"))}><Icon /></Button>;
      })}
      {addressBar}
    </div>}
    {current && failure && <p role="alert" className="px-4 py-3 text-sm text-destructive">{failure}</p>}
    <div ref={host} className="flex min-h-0 flex-1 overflow-auto">
      {!current && <div className="panel-launch browser-launch">
        <PanelIllustration />
        <h2>Browse the web</h2>
        {addressBar}
        {failure && <FieldError>{failure}</FieldError>}
        <p>{native ? "You can also ask an agent in this chat to open a page." : "Links open in your default browser."}</p>
      </div>}
    </div>
    <AlertDialog open={!!confirmLink} onOpenChange={open => { if (!open) setConfirmLink(""); }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Send this link to the group?</AlertDialogTitle>
          <AlertDialogDescription className="break-all">{confirmLink}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={async () => {
            setSharing(true);
            try { if (!await share?.(confirmLink)) throw new Error(); }
            catch { toast.error("Could not share this link"); }
            finally { setSharing(false); }
          }}>Send link</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </aside>;
}

function geometry(element: HTMLElement) {
  const { left, top, width, height } = element.getBoundingClientRect();
  return [left, top, width, height].map((v) => Math.round(v * window.devicePixelRatio));
}

function TinyPane({ agents, close, projectId, launch }: { launch: number; projectId?: string; agents: Agent[]; close: () => void }) {
  const session = useContext(PanelSession)!;
  const [owner, setOwner] = useState(session.debug ? session.owner : "");
  const [installing, setInstalling] = useState(false);
  const [online, setOnline] = useState(session.online);
  const [running, setRunning] = useState(!!session.url);
  const [url, setUrl] = useState(session.url);
  const [error, setError] = useState("");
  useEffect(() => {
    if (launch && pending?.kind === "tiny" && !session.url) {
      setError("");
      setRunning(true);
    }
  }, [launch, session]);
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
      else { if (pending?.kind === "tiny") pending.finish("Android SDK Platform-Tools required."); toast.error("Manual control only. Install Android SDK Platform-Tools for agent access."); }
    }).catch(e => {
      if (!disposed) { if (pending?.kind === "tiny") pending.finish("Android failed to start. See the TinyDroid panel."); setError(String(e)); setRunning(false); }
    });
    return () => {
      disposed = true;
      if (!session.url) void stop();
    };
  }, [online, running, session]);
  const stopDevice = () => {
    if (pending?.kind === "tiny") pending.finish("Android startup cancelled.");
    bindDevice(null);
    void invoke("tiny_stop", { owner: session.owner }).catch(() => {});
    Object.assign(session, { url: "", manual: false, debug: false, owner: crypto.randomUUID() });
    setRunning(false);
    setUrl("");
    setOwner("");
  };

  return <aside className="chat-browser" aria-label="TinyDroid">
    <div className={url ? "flex flex-wrap items-center gap-2 border-b px-3 py-2" : "flex justify-end px-3 py-2"}>
      {url && owner && <TinyControlSlot agents={agents} owner={owner} projectId={projectId} />}
      <Button className="ml-auto" size="icon-sm" variant="ghost" aria-label="Close TinyDroid" onClick={close}><IconX /></Button>
    </div>
    {url ? <TinyViewer url={url}>
      {owner && <Button variant="secondary" size="sm" disabled={installing} onClick={async () => {
        setInstalling(true);
        try {
          if (await invoke<boolean>("tiny_install", { owner })) toast.success("APK installed on TinyDroid");
        } catch (error) { toast.error(String(error)); }
        finally { setInstalling(false); }
      }}>{installing ? "Installing..." : "Install APK"}</Button>}
      <Button size="sm" variant="secondary" onClick={stopDevice}>Stop</Button>
    </TinyViewer> :
      <div className="flex min-h-0 flex-1 overflow-auto">
        <div className="panel-launch">
          <PanelIllustration phone loading={running} />
          <h2>TinyDroid</h2>
          {running ? <div role="status" className="panel-loading">
            <span className="sr-only">Starting Android</span>
            <span aria-hidden="true" className="panel-progress" />
            <Button variant="ghost" size="sm" onClick={stopDevice}>Cancel</Button>
          </div> : <>
            <p>Run Android alongside your chat. Agents can keep working when you switch conversations.</p>
            <label className="panel-network">
              <IconWifi size={17} />Network access
              <Switch className="ml-auto" checked={online} onCheckedChange={setOnline} />
            </label>
            <Button className="w-full" onClick={() => { setError(""); setRunning(true); }}><IconPlayerPlayFilled />Start TinyDroid</Button>
            {error && <FieldError className="break-words">{error}</FieldError>}
          </>}
        </div>
      </div>}
  </aside>;
}
