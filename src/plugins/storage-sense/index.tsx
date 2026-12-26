import { Dialog, DialogContent, DialogDescription, DialogTitle, type PluginSettingValues } from "@/plugins/kit";
import { defineUiPlugin } from "@/plugins/sdk";
import type { ComponentProps } from "react";
import { StorageView } from "./view";

export { useStorageSense } from "./use-storage-sense";
export { StorageView } from "./view";
export type { StorageSenseState } from "./helpers";
export type { PluginSettingValues };

/** The storage dialog. Opened from the footer; keeps one size so switching tabs never moves it. */
export function StorageDialog({ open, onOpenChange, ...view }: { open: boolean; onOpenChange: (open: boolean) => void } & ComponentProps<typeof StorageView>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(44rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.focus(); }}>
        <div className="shrink-0 px-6 pt-5 pr-12 pb-3">
          <DialogTitle className="text-base font-semibold">Storage</DialogTitle>
          <DialogDescription className="sr-only">What uses your disk, and what can be removed.</DialogDescription>
        </div>
        <StorageView {...view} />
      </DialogContent>
    </Dialog>
  );
}

// No views: Storage Sense lives in the footer (src/components/window/storage-sense-footer.tsx).
export default defineUiPlugin({});
