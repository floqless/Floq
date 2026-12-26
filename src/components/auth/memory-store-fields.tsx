import { useId } from "react";
import type { UseFormReturn } from "react-hook-form";
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { LocalBackend, MemoryStoreKind } from "@/lib/local-runtime";

export interface LocalSetupValues {
  name: string;
  backend: LocalBackend;
  memoryKind: MemoryStoreKind;
  memoryUrl: string;
}

const CHOICES: { kind: MemoryStoreKind; label: string; description: string }[] = [
  { kind: "dragonfly", label: "Let Floq run Dragonfly", description: "Recommended. Nothing to configure." },
  { kind: "external", label: "Use my own database", description: "Redis 8 or newer, or Dragonfly." },
  { kind: "off", label: "Without memory", description: "Agents do not remember facts between sessions." },
];

/** Where the local runtime keeps what agents remember. */
export default function MemoryStoreFields({ form }: { form: UseFormReturn<LocalSetupValues> }) {
  const id = useId();
  const kind = form.watch("memoryKind");
  return (
    <>
      <FormField
        control={form.control}
        name="memoryKind"
        render={({ field }) => (
          <FormItem>
            <FormLabel id={`${id}-label`}>Agent memory</FormLabel>
            <RadioGroup value={field.value} onValueChange={field.onChange} aria-labelledby={`${id}-label`} className="gap-3">
              {CHOICES.map((choice) => (
                <div key={choice.kind} className="flex items-start gap-2.5">
                  <RadioGroupItem
                    id={`${id}-${choice.kind}`}
                    value={choice.kind}
                    aria-describedby={`${id}-${choice.kind}-description`}
                    className="mt-0.5"
                  />
                  <div className="flex flex-col gap-0.5">
                    <label htmlFor={`${id}-${choice.kind}`} className="text-sm text-foreground">
                      {choice.label}
                    </label>
                    <span id={`${id}-${choice.kind}-description`} className="text-xs text-muted-foreground">
                      {choice.description}
                    </span>
                  </div>
                </div>
              ))}
            </RadioGroup>
          </FormItem>
        )}
      />
      {kind === "external" && (
        <FormField
          control={form.control}
          name="memoryUrl"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Database address</FormLabel>
              <FormControl>
                <Input
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="redis://:password@localhost:6379"
                  {...field}
                />
              </FormControl>
              <FormDescription>Floq checks the connection before it downloads anything.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      )}
    </>
  );
}
