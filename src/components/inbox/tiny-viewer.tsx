import { type ReactNode, useEffect, useRef, useState } from "react";
import { IconArrowsMaximize, IconArrowsMinimize, IconChevronLeft, IconHome, IconKeyboard, IconRotateClockwise } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/sonner";

const controls = [
  ["back", "Back", IconChevronLeft],
  ["home", "Home", IconHome],
  ["keyboard", "Keyboard", IconKeyboard],
  ["rotate", "Rotate", IconRotateClockwise],
] as const;
const rates = ["0", "30", "60", "90", "120"];

export function TinyViewer({ url, children }: { url: string; children: ReactNode }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fps, setFps] = useState("0");
  const [memory, setMemory] = useState("");
  const origin = new URL(url).origin;
  const send = (action: string, value?: string) =>
    frame.current?.contentWindow?.postMessage({ type: "tiny-command", action, value }, origin);

  const syncTheme = () => {
    if (panel.current) send("theme", getComputedStyle(panel.current).backgroundColor);
  };
  useEffect(() => {
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => observer.disconnect();
  }, [origin]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow || event.data?.type !== "tiny-status") return;
      if (rates.includes(event.data.fps)) setFps(event.data.fps);
      if (typeof event.data.memory === "string") setMemory(event.data.memory.slice(0, 120));
    };
    const resize = () => setFullscreen(document.fullscreenElement === panel.current);
    window.addEventListener("message", receive);
    document.addEventListener("fullscreenchange", resize);
    return () => {
      window.removeEventListener("message", receive);
      document.removeEventListener("fullscreenchange", resize);
    };
  }, [origin]);

  const toggle = async () => {
    try {
      if (fullscreen) await document.exitFullscreen();
      else await panel.current?.requestFullscreen();
    } catch { toast.error("Full screen unavailable"); }
  };
  const label = fullscreen ? "Exit full screen" : "Full screen";
  return <div ref={panel} className="flex min-h-0 flex-1 flex-col bg-background">
    <iframe ref={frame} className="min-h-0 w-full flex-1 border-0" title="TinyDroid Android"
      sandbox="allow-scripts allow-same-origin" src={url + "#floq-tinydroid"} onLoad={syncTheme} />
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 border-t px-4 py-2">
      <div role="group" aria-label="Android controls" className="flex items-center gap-1">
        {controls.map(([action, title, Icon]) => <Tooltip key={action}>
          <TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label={title}
            onClick={() => send(action)}><Icon aria-hidden /></Button></TooltipTrigger>
          <TooltipContent>{title}</TooltipContent>
        </Tooltip>)}
        <Tooltip>
          <TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label={label} onClick={toggle}>
            {fullscreen ? <IconArrowsMinimize aria-hidden /> : <IconArrowsMaximize aria-hidden />}
          </Button></TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      </div>
      {!fullscreen && <>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={memory}>{memory}</span>
        {children}
        <Select value={fps} onValueChange={value => send("fps", value)}>
          <SelectTrigger size="sm" aria-label="Frames per second"><SelectValue /></SelectTrigger>
          <SelectContent side="top" align="end">
            {rates.map(rate => <SelectItem key={rate} value={rate}>{rate === "0" ? "Dynamic FPS" : rate + " FPS"}</SelectItem>)}
          </SelectContent>
        </Select>
      </>}
    </div>
  </div>;
}
