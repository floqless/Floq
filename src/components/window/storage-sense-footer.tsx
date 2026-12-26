import { useState } from "react";
import { IconAlertTriangle, IconDatabase } from "@/components/icons";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { usePlugins } from "@/plugins/host";
import { isActive } from "@/plugins/registry";
import { StorageDialog, useStorageSense } from "@/plugins/storage-sense";
import { formatBytes } from "@/plugins/storage-sense/helpers";

const ID = "storage-sense";

/** Footer button right of memory usage: free space at a glance, and the storage dialog in one click. Hidden when the plugin is off. */
export function StorageSenseFooterButton() {
  const plugin = usePlugins().all.find((p) => p.id === ID);
  return plugin && isActive(plugin) ? <StorageButton /> : null;
}

function StorageButton() {
  const [open, setOpen] = useState(false);
  const { state, failed, running, progress, stopping, values, load, check, clean, stop, save } = useStorageSense(ID, open);
  const low = state?.lowSpace === true;
  const free = state?.disk ? `${formatBytes(state.disk.freeBytes)} free` : state?.freePercent != null ? `${state.freePercent}% free` : "Storage";
  return (
    <>
      <Button variant="ghost" size="xs" type="button" data-testid="storage-sense-footer" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
        title={low ? "Space is low" : "Storage"} aria-label={`Storage: ${free}${low ? ", space is low" : ""}`}
        className={cn("gap-1.5 px-2 text-[11px] text-muted-foreground tabular-nums", open && "bg-muted text-foreground", low && "text-destructive hover:text-destructive")}>
        {low ? <IconAlertTriangle size={12} stroke={1.5} /> : <IconDatabase size={12} stroke={1.5} />}
        <span>{running === "clean" ? "Cleaning up" : free}</span>
      </Button>
      <StorageDialog open={open} onOpenChange={setOpen} state={state} failed={failed} running={running} progress={progress} stopping={stopping} values={values}
        onRetry={() => void load()} onCheck={() => void check()} onClean={(c) => void clean(c)} onStop={() => void stop()} onSave={save} />
    </>
  );
}
