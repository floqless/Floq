import { useState } from "react";
import { IconCheck, IconChevronDown, IconSettings } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { useRuntime } from "@/lib/runtime/store";
import { ACP_RELEASED, type AgentProviderId } from "@/lib/runtime/types";
import { normalizeModels } from "./model-select";
import { PROVIDER_LABEL, ProviderIcon } from "./provider";
import { AGENT_PROVIDERS, providerIsAvailable, useUsableProviders } from "./use-usable-providers";

const SHOWN = AGENT_PROVIDERS.filter((id) => id !== "acp" || ACP_RELEASED);

export interface ModelPickerProps {
  provider: AgentProviderId;
  /** "" or null is the default model of the provider. */
  model: string | null | undefined;
  onPick: (provider: AgentProviderId, model: string | null, label: string) => void;
  /** The change is on its way. */
  busy?: boolean;
  disabled?: boolean;
  /** An older runtime cannot change the model without the provider: the reason, shown in place of the other models. */
  sameProviderNote?: string;
}

function Choices({ provider, model, onPick, sameProviderNote, close }: ModelPickerProps & { close: () => void }) {
  const { info, openSettings } = useRuntime();
  const { usable, loading } = useUsableProviders();
  const order = [provider, ...SHOWN.filter((id) => id !== provider)];
  return (
    <Command>
      <CommandInput placeholder="Search models" aria-label="Search models" autoFocus />
      <CommandList className="max-h-80">
        <CommandEmpty>No model by that name.</CommandEmpty>
        {order.map((id) => {
          const here = id === provider;
          const ready = here || usable.includes(id);
          const models = normalizeModels(info?.providers.find((p) => p.id === id)?.models);
          const known = models.length ? models : [{ value: "", label: "Default" }];
          const list = here && model && !known.some((m) => m.value === model) ? [...known, { value: model, label: model }] : known;
          const heading = <span className="flex items-center gap-2"><ProviderIcon provider={id} />{PROVIDER_LABEL[id]}</span>;
          if (!ready) {
            const missing = !!info && !providerIsAvailable(info, id);
            return (
              <CommandGroup key={id} heading={heading}>
                <CommandItem value={`${id} connect`} keywords={[PROVIDER_LABEL[id]]} disabled={missing || loading} onSelect={() => { close(); openSettings("accounts"); }}>
                  {!missing && !loading && <IconSettings aria-hidden="true" />}<span className="text-muted-foreground">{missing ? "Not installed in this runtime" : loading ? "Checking the account" : `Connect ${PROVIDER_LABEL[id]}`}</span>
                </CommandItem>
              </CommandGroup>
            );
          }
          return (
            <CommandGroup key={id} heading={heading}>
              {(here && sameProviderNote ? list.filter((m) => m.value === (model ?? "")) : list).map((m) => {
                const current = here && m.value === (model ?? "");
                return (
                  <CommandItem key={m.value} value={`${id} ${m.value || "default"}`} keywords={[m.label, PROVIDER_LABEL[id]]} aria-current={current || undefined} onSelect={() => { close(); if (!current) onPick(id, m.value || null, m.label); }}>
                    <span className="min-w-0 flex-1"><span className="block truncate">{m.label}</span>{m.description && <span className="block truncate text-xs text-muted-foreground">{m.description}</span>}</span>
                    {current && <IconCheck aria-label="In use" className="ml-auto" />}
                  </CommandItem>
                );
              })}
              {here && sameProviderNote && <p className="px-2 py-1.5 text-xs text-muted-foreground">{sameProviderNote}</p>}
            </CommandGroup>
          );
        })}
      </CommandList>
    </Command>
  );
}

/** What a chat runs on, at the end of its field. It opens the list of every provider and model. */
export function ModelPicker(props: ModelPickerProps) {
  const { info } = useRuntime();
  const [open, setOpen] = useState(false);
  const { provider, model, busy, disabled } = props;
  const label = model ? info?.providers?.find((p) => p.id === provider)?.models?.find((m) => m.id === model)?.label ?? model : "";
  const name = `${PROVIDER_LABEL[provider]}${label ? ` · ${label}` : ""}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="xs" className="-mr-2 ml-auto min-w-0 shrink text-muted-foreground" disabled={disabled || busy} aria-label={`Model: ${name}. Change it`}>
          {busy ? <Spinner role="presentation" aria-hidden="true" /> : <ProviderIcon provider={provider} />}<span className="truncate">{name}</span><IconChevronDown className="size-3 shrink-0" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-[min(20rem,calc(100vw-1rem))] overflow-hidden p-0"><Choices {...props} close={() => setOpen(false)} /></PopoverContent>
    </Popover>
  );
}
