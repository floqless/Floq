import { memo, useEffect, useState, type FormEvent } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  type PluginSettingValues,
} from "@/plugins/kit";
import { CATEGORY_LIST, type StorageSenseState } from "./helpers";

export interface StorageSettingsDraft {
  mode: "clean" | "report" | "off";
  lowSpacePercent: string;
  diskAlerts: boolean;
  notify: boolean;
  thresholds: Record<string, string>;
}

function buildDraft(
  state: StorageSenseState,
  savedSettings: PluginSettingValues | null | undefined,
): StorageSettingsDraft {
  const modeVal =
    savedSettings?.mode === "clean" || savedSettings?.mode === "report" || savedSettings?.mode === "off"
      ? savedSettings.mode
      : state.mode;

  const lowSpaceRaw =
    typeof savedSettings?.lowSpacePercent === "number"
      ? savedSettings.lowSpacePercent
      : state.config?.lowSpacePercent ?? 15;

  const thresholds: Record<string, string> = {};
  for (const cat of CATEGORY_LIST) {
    const fromSaved = savedSettings?.[cat.settingKey];
    const fromConfig = state.config?.[cat.settingKey];
    const num =
      typeof fromSaved === "number"
        ? fromSaved
        : typeof fromConfig === "number"
          ? fromConfig
          : cat.defaultOff
            ? 0
            : cat.defaultValue;
    thresholds[cat.settingKey] = String(num);
  }

  return {
    mode: modeVal,
    lowSpacePercent: String(lowSpaceRaw),
    diskAlerts: savedSettings?.diskAlerts !== false,
    notify: savedSettings?.notify === true,
    thresholds,
  };
}

export interface StorageSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: StorageSenseState;
  savedSettings?: PluginSettingValues | null;
  onSave?: (next: PluginSettingValues) => Promise<void>;
  onOpenPluginSettings?: () => void;
}

export const StorageSettingsDialog = memo(function StorageSettingsDialog({
  open,
  onOpenChange,
  state,
  savedSettings,
  onSave,
  onOpenPluginSettings,
}: StorageSettingsDialogProps) {
  const [draft, setDraft] = useState<StorageSettingsDraft>(() => buildDraft(state, savedSettings));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(buildDraft(state, savedSettings));
      setError(null);
    }
  }, [open, state, savedSettings]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onSave) return;

    const low = Number(draft.lowSpacePercent.trim());
    if (!Number.isFinite(low) || low < 0 || low > 90) {
      setError("Low-space threshold must be a number between 0 and 90.");
      return;
    }

    const next: PluginSettingValues = {
      ...(savedSettings ?? {}),
      mode: draft.mode,
      lowSpacePercent: Math.floor(low),
      diskAlerts: draft.diskAlerts,
      notify: draft.notify,
    };

    for (const cat of CATEGORY_LIST) {
      const raw = (draft.thresholds[cat.settingKey] ?? "").trim();
      const val = Number(raw);
      const max = cat.unit === "MB" ? 10_000_000 : 3650;
      if (!raw || !Number.isFinite(val) || val < 0 || val > max) {
        setError(`${cat.label} must be between 0 and ${max}.`);
        return;
      }
      next[cat.settingKey] = Math.floor(val);
    }

    setSaving(true);
    setError(null);
    try {
      await onSave(next);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] w-[min(560px,92vw)] max-w-[min(560px,92vw)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(560px,92vw)]">
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
            <DialogTitle>Storage Sense settings</DialogTitle>
            <DialogDescription>
              Choose when automatic cleanup runs and how long files wait before they are eligible.
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
            <section className="space-y-3">
              <h3 className="text-xs font-medium text-muted-foreground">Schedule & alerts</h3>
              <div className="divide-y divide-border rounded-xl border border-border bg-card">
                <div className="flex items-center justify-between gap-4 p-3.5">
                  <div className="min-w-0">
                    <label htmlFor="ss-mode-select" className="text-[13px] font-medium text-foreground">
                      Automatic mode
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Clean automatically runs daily when your workspace is awake.
                    </p>
                  </div>
                  <Select
                    value={draft.mode}
                    onValueChange={(v) =>
                      setDraft((d) => ({ ...d, mode: v as "clean" | "report" | "off" }))
                    }
                    disabled={!onSave}
                  >
                    <SelectTrigger id="ss-mode-select" className="w-44 shrink-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="clean">Clean automatically</SelectItem>
                      <SelectItem value="report">Report only</SelectItem>
                      <SelectItem value="off">Off</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex items-center justify-between gap-4 p-3.5">
                  <div className="min-w-0">
                    <label htmlFor="ss-low-space-pct" className="text-[13px] font-medium text-foreground">
                      Low-space trigger (%)
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Run an extra cleanup if free disk space drops below this percentage (0 = off).
                    </p>
                  </div>
                  <Input
                    id="ss-low-space-pct"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={90}
                    className="w-24 shrink-0 text-right tabular-nums"
                    value={draft.lowSpacePercent}
                    disabled={!onSave}
                    onChange={(e) => setDraft((d) => ({ ...d, lowSpacePercent: e.target.value }))}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 p-3.5">
                  <div className="min-w-0">
                    <label htmlFor="ss-disk-alerts" className="text-[13px] font-medium text-foreground">
                      Low disk warnings
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Warn once a day when disk usage reaches 80% and 90%.
                    </p>
                  </div>
                  <Switch
                    id="ss-disk-alerts"
                    checked={draft.diskAlerts}
                    disabled={!onSave}
                    onCheckedChange={(checked) => setDraft((d) => ({ ...d, diskAlerts: checked }))}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 p-3.5">
                  <div className="min-w-0">
                    <label htmlFor="ss-notify" className="text-[13px] font-medium text-foreground">
                      Cleanup notifications
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Notify after automatic runs remove items or flag unsaved work.
                    </p>
                  </div>
                  <Switch
                    id="ss-notify"
                    checked={draft.notify}
                    disabled={!onSave}
                    onCheckedChange={(checked) => setDraft((d) => ({ ...d, notify: checked }))}
                  />
                </div>
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">Category thresholds</h3>
                <span className="text-xs text-muted-foreground">0 = auto-clean off</span>
              </div>
              <div className="divide-y divide-border rounded-xl border border-border bg-card">
                {CATEGORY_LIST.map((cat) => {
                  const inputId = `ss-threshold-${cat.settingKey}`;
                  return (
                    <div key={cat.key} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <div className="min-w-0 flex-1">
                        <label htmlFor={inputId} className="block truncate text-[13px] font-medium text-foreground">
                          {cat.label}
                        </label>
                        <p className="truncate text-xs text-muted-foreground">
                          {cat.unit === "MB" ? "Size cap in MB" : "Idle days before cleanup"}
                          {cat.defaultOff ? " · preview only when 0" : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Input
                          id={inputId}
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={cat.unit === "MB" ? 10_000_000 : 3650}
                          className="h-8 w-24 text-right text-xs tabular-nums"
                          value={draft.thresholds[cat.settingKey] ?? "0"}
                          disabled={!onSave}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              thresholds: { ...d.thresholds, [cat.settingKey]: e.target.value },
                            }))
                          }
                        />
                        <span className="w-7 text-xs text-muted-foreground">
                          {cat.unit === "MB" ? "MB" : "d"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>

          <DialogFooter className="mx-0 mb-0 rounded-b-2xl px-5 py-3">
            {!onSave && onOpenPluginSettings ? (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onOpenPluginSettings();
                }}
              >
                Open plugin settings
              </Button>
            ) : (
              <>
                <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={!onSave || saving}>
                  {saving ? "Saving…" : "Save changes"}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
});
