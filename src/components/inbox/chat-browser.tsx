import { useRuntime } from "@/lib/runtime/store";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { IconArrowLeft, IconArrowRight, IconPin, IconPinnedOff, IconRefresh, IconWorld, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { openExternal } from "@/lib/open-external";
import "./chat-browser.css";

type Agent = { sessionId: string | null; name: string };
const Browser = createContext<{ tiny: boolean; toggleTiny: () => void; open: boolean; toggle: () => void } | null>(null);

export function BrowserButton() {
  const browser = useContext(Browser);
  if (!browser) return null;
  const label = browser.open ? "Hide browser" : "Open browser";
  return <>
    {isTauri() && /Windows/i.test(navigator.userAgent) && <Button type="button" variant="ghost" size="icon" title="TinyDroid" aria-label="TinyDroid" aria-pressed={browser.tiny} onClick={browser.toggleTiny}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/></svg>
    </Button>}
    <Button type="button" variant="ghost" size="icon" title={label} aria-label={label} aria-pressed={browser.open} onClick={browser.toggle}><IconWorld aria-hidden /></Button>
  </>;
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

export function ChatBrowser({ children, groupId, agents, share }: { agents: Agent[]; children: ReactNode; groupId?: string; share?: (url: string) => Promise<boolean> }) {
  const key = groupId ? "floq:group-browser:" + groupId : "";
  const [pinned, setPinned] = useState(() => !!key && localStorage.getItem(key) === "1");
  const [open, setOpen] = useState(pinned);
  const [tiny, setTiny] = useState(false);
  const toggle = () => { setTiny(false); setOpen(prev => !prev); };
  const toggleTiny = () => { setOpen(false); setTiny(prev => !prev); };
  const pin = () => {
    if (pinned) localStorage.removeItem(key);
    else localStorage.setItem(key, "1");
    setPinned(!pinned);
    toast.success(pinned ? "Browser removed from group" : "Browser pinned to this group on this device");
  };
  return <Browser value={{ open, toggle, tiny, toggleTiny }}>
    <div className="chat-split">
      {children}
      {tiny && <TinyPane agents={agents} close={toggleTiny} />}
      {open && <BrowserPane agents={agents} close={toggle} pin={key ? pin : undefined} pinned={pinned} share={share} />}
    </div>
  </Browser>;
}

function BrowserPane({ agents, close, pin, pinned, share }: { agents: Agent[]; close: () => void; pin?: () => void; pinned: boolean; share?: (url: string) => Promise<boolean> }) {
  const { client } = useRuntime();
  const [agent, setAgent] = useState("");
  const [activity, setActivity] = useState("");
  const controlling = agents.find((a) => a.sessionId === agent);
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const [current, setCurrent] = useState("");
  const [failure, setFailure] = useState("");
  const [sharing, setSharing] = useState(false);
  const [owner] = useState(() => isTauri() ? crypto.randomUUID() : "web");
  const native = isTauri() && /Windows/i.test(navigator.userAgent);
  const command = (action: string, url?: string, bounds?: number[]) => invoke<string>("chat_browser", { owner, action, url, bounds });
  const started = useRef(false);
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
      void command("close").catch(() => {});
    };
  }, [native, owner]);
  useEffect(() => {
    if (!agent || !client || !controlling) { setAgent(""); return; }
    let stopped = false;
    let timer: number;
    let reply: { id: string; result: string } | undefined;
    const poll = async () => {
      try {
        const { request } = await client.chatBrowserPoll(agent, owner, reply);
        if (stopped) return;
        reply = undefined;
        if (request) {
          const [op, value] = request.args;
          let result = "Action blocked";
          if (document.hidden || last.current === "hidden") result = "Wait for the user to return to the browser";
          else try {
            setActivity(op ?? "");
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
            else if (op && ["read", "click", "fill", "scroll", "enter"].includes(op)) result = await command("interact", JSON.stringify(request.args));
          } catch { result = "Action failed. Read the page again."; }
          reply = { id: request.id, result };
        }
        if (!stopped) timer = window.setTimeout(poll, reply ? 0 : 600);
      } catch {
        if (!stopped) { toast.error("Browser control disconnected. Check the agent and engine."); setAgent(""); }
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      void client.chatBrowserPoll(agent, owner, { stop: true }).catch(() => {});
    };
  }, [agent, client, controlling?.sessionId, owner]);

  const pinTitle = pinned ? "Remove browser from group" : "Add browser to group";
  return <aside aria-label="Chat browser" className="chat-browser">
    <div className="flex items-center gap-1 px-2 py-1">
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
    <form className="flex items-center gap-1 border-b px-2 pb-2" onSubmit={(e) => { e.preventDefault(); void navigate(); }}>
      {native && (["back", "forward", "reload"] as const).map((action, i) => {
        const Icon = [IconArrowLeft, IconArrowRight, IconRefresh][i]!;
        return <Button key={action} type="button" size="icon-xs" variant="ghost" disabled={!current} aria-label={action} onClick={() => void command(action).catch(() => toast.error("Navigation unavailable"))}><Icon /></Button>;
      })}
      <input ref={input} autoFocus aria-label="Browser address" className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-1.5 text-sm" placeholder="Search or enter address" value={draft} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setDraft(e.target.value)} />
      <Button size="xs" type="submit" disabled={!draft.trim()}>Go</Button>
    </form>
    {native && client && <div className="flex flex-wrap items-center gap-2 border-b px-2 py-1 text-xs">
      {controlling ? <>
        <span className="mr-auto truncate text-primary">{controlling.name} controls this page {activity && " - " + activity}</span>
        <Button size="xs" onClick={() => setAgent("")}>Take control</Button>
      </> : <label className="flex items-center gap-2">Control
        <select aria-label="Browser control" className="rounded border bg-background px-2 py-1" value="" onChange={(e) => {
          const next = agents.find((a) => a.sessionId === e.target.value);
          if (next?.sessionId && window.confirm("Allow " + next.name + " to read and interact with this tab, including signed-in pages, until you take back control or close it?")) {
            setActivity("");
            setAgent(next.sessionId);
          }
        }}>
          <option value="">You</option>
          {agents.map((a) => a.sessionId && <option key={a.sessionId} value={a.sessionId}>{a.name}</option>)}
        </select>
      </label>}
    </div>}
    {failure && <p role="alert" className="p-2 text-xs text-destructive">{failure}</p>}
    <div ref={host} className="grid min-h-0 flex-1 place-items-center">
      {!current && <div className="max-w-xs p-4 text-center text-sm text-muted-foreground"><IconWorld className="mx-auto mb-3 size-8" />
        {native ? "Enter an address or choose an agent to navigate here. You can take control back at any time." : "Embedded browsing requires Floq for Windows. Go opens your default browser."}</div>}
    </div>
  </aside>;
}

function geometry(element: HTMLElement) {
  const { left, top, width, height } = element.getBoundingClientRect();
  return [left, top, width, height].map((v) => Math.round(v * window.devicePixelRatio));
}

function TinyPane({ agents, close }: { agents: Agent[]; close: () => void }) {
  const { client } = useRuntime();
  const [agent, setAgent] = useState("");
  const [online, setOnline] = useState(false);
  const [running, setRunning] = useState(false);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const selected = agents.find(a => a.sessionId === agent);
  const allowed = !agent || (!!selected && !!client);

  useEffect(() => {
    if (!running) return;
    if (!allowed) { setRunning(false); setAgent(""); return; }
    const owner = crypto.randomUUID();
    let disposed = false;
    let timer: number;
    const stop = () => invoke("tiny_stop", { owner }).catch(() => {});
    async function poll(reply?: { id: string; result: string }) {
      if (!client || disposed) return;
      try {
        const { request } = await client.tinyDroidPoll(agent, owner, reply);
        if (disposed) {
          await client.tinyDroidPoll(agent, owner, { stop: true });
          return;
        }
        if (request) {
          const result = await invoke<string>("tiny_action", { owner, args: request.args })
            .catch(e => "Action failed: " + String(e));
          if (!disposed) void poll({ id: request.id, result });
        } else timer = window.setTimeout(() => void poll(), 400);
      } catch (e) {
        if (!disposed) { setError(String(e)); setRunning(false); }
      }
    }
    void invoke<string>("tiny_start", { owner, online, debug: !!agent }).then(address => {
      if (disposed) return void stop();
      setUrl(address);
      if (agent) void poll();
    }).catch(e => {
      if (!disposed) { setError(String(e)); setRunning(false); }
    });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      setUrl("");
      if (agent) void client?.tinyDroidPoll(agent, owner, { stop: true }).catch(() => {});
      void stop();
    };
  }, [agent, allowed, client, online, running]);

  return <aside className="chat-browser" aria-label="TinyDroid">
    <div className="flex items-center gap-2 border-b p-2 text-sm">
      <strong>TinyDroid</strong>
      {running && <><span className="truncate">{selected?.name ?? "Manual"} ? {online ? "Online" : "Offline"}</span>
        <Button size="sm" variant="secondary" onClick={() => { setRunning(false); setAgent(""); }}>Stop</Button></>}
      <Button className="ml-auto" size="icon" variant="ghost" aria-label="Close TinyDroid" onClick={close}><IconX /></Button>
    </div>
    {running ? url ? <iframe className="min-h-0 w-full flex-1 border-0" title="TinyDroid Android" sandbox="allow-scripts allow-same-origin" src={url} /> :
      <p role="status" className="p-4">Starting Android?</p> :
      <div className="m-auto flex max-w-sm flex-col gap-4 p-5 text-sm">
        <label>Device control
          <select className="mt-1 w-full rounded-md border bg-background p-2" value={agent} onChange={e => setAgent(e.target.value)}>
            <option value="">Just me</option>
            {client && agents.map(a => a.sessionId && <option key={a.sessionId} value={a.sessionId}>{a.name}</option>)}
          </select>
        </label>
        {agent && <p>Starting enables local ADB and lets this agent read and operate Android until you stop the device.</p>}
        <label><input type="checkbox" checked={online} onChange={e => setOnline(e.target.checked)} /> Allow network access</label>
        <Button disabled={!allowed} onClick={() => { setError(""); setRunning(true); }}>Start TinyDroid</Button>
        {error && <p role="alert">{error}</p>}
      </div>}
  </aside>;
}
