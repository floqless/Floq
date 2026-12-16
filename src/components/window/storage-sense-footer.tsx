import { useCallback, useState } from "react";
import { IconAlertTriangle, IconTrash } from "@tabler/icons-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { usePlugins } from "@/plugins/host";
import { isActive } from "@/plugins/registry";
import { StorageSensePanel, type StorageSenseState } from "@/plugins/storage-sense";

const ID = "storage-sense";

/** Footer button right of memory usage: free space at a glance (red below 15%), the storage manager in a popover, a fuller view in a dialog. Hidden when the plugin is off. */
export function StorageSenseFooterButton() {
  const plugin = usePlugins().all.find((p) => p.id === ID);
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(false);
  const [state, setState] = useState<{ lowSpace: boolean; freePercent: number | null; attention: number } | null>(null);
  const onState = useCallback((next: StorageSenseState) => {
    const compact = { lowSpace: next.lowSpace, freePercent: next.freePercent, attention: next.report?.counts.attention ?? 0 };
    setState((old) => old && old.lowSpace === compact.lowSpace && old.freePercent === compact.freePercent && old.attention === compact.attention ? old : compact);
  }, []);
  if (!plugin || !isActive(plugin)) return null;
  const low = state?.lowSpace === true;
  const attention = state?.attention ?? 0;
  const review = () => setOpen(true);
  const openFull = () => { setOpen(false); setFull(true); };
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="xs" type="button" data-testid="storage-sense-footer" title={low ? "Disk space is low: review what can be freed" : "Storage Sense"} aria-label={low ? `Low disk space, ${state?.freePercent}% free. Review storage` : "Show Storage Sense"}
            className={cn("gap-1.5 px-2 text-[11px] text-muted-foreground tabular-nums", open && "bg-muted text-foreground", low && "text-destructive hover:text-destructive")}>
            {low ? <IconAlertTriangle size={12} stroke={1.5} /> : <IconTrash size={12} stroke={1.5} />}
            <span>{low ? `Low space · ${state?.freePercent}% free` : state?.freePercent != null ? `${state.freePercent}% free` : "Storage"}</span>
            {low && <span className="font-medium underline-offset-2 hover:underline" role="presentation" onClick={(e) => { e.preventDefault(); e.stopPropagation(); review(); }}>Review</span>}
            {!low && attention > 0 && <span className="size-1.5 rounded-full bg-destructive" aria-label={`${attention} item(s) need attention`} />}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" side="top" className="w-80 max-w-[calc(100vw-1rem)] overflow-hidden p-3" data-testid="storage-sense-popover">
          <StorageSensePanel pluginId={ID} onState={onState} compact autoAnalyze onOpenFull={openFull} />
        </PopoverContent>
        {/* Loads the state once while closed, so the button can show free space. */}
        {!open && !state && <span hidden><StorageSensePanel pluginId={ID} onState={onState} /></span>}
      </Popover>
      <Dialog open={full} onOpenChange={setFull}>
        <DialogContent className="flex max-h-[85vh] w-[min(880px,92vw)] max-w-[min(880px,92vw)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(880px,92vw)]">
          <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
            <DialogTitle>Storage</DialogTitle>
            <DialogDescription className="text-xs">
              Safely removes leftover agent data. Active sessions, unsaved git work, and Artifacts are never touched.
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="min-h-0 flex-1 max-h-[calc(85vh-5.25rem)]">
            <div className="min-w-0 px-5 py-4">
              <StorageSensePanel pluginId={ID} onState={onState} expanded inDialog autoAnalyze />
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </>
  );
}
