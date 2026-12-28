import { useEffect, useId, useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import { IconCheck } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { checkMemoryDatabase, type LocalBackend, type MemoryStoreKind } from "@/lib/local-runtime";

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

type Check = "idle" | "checking" | "connected";

/** Where the local runtime keeps what agents remember. */
export default function MemoryStoreFields({ form }: { form: UseFormReturn<LocalSetupValues> }) {
  const id = useId();
  const kind = form.watch("memoryKind");
  const url = form.watch("memoryUrl");
  const docker = form.watch("backend") === "docker";
  const choices = docker ? CHOICES : [CHOICES[2], CHOICES[1]];
  const [check, setCheck] = useState<Check>("idle");
  // An answer about an address that was changed since says nothing.
  const run = useRef(0);
  useEffect(() => {
    run.current++;
    setCheck("idle");
  }, [url, kind]);

  async function test() {
    if (!(await form.trigger("memoryUrl"))) return;
    const mine = ++run.current;
    setCheck("checking");
    try {
      await checkMemoryDatabase(form.getValues("memoryUrl"));
      if (run.current === mine) setCheck("connected");
    } catch (error) {
      if (run.current !== mine) return;
      setCheck("idle");
      form.setError("memoryUrl", { type: "connection", message: error instanceof Error ? error.message : String(error) });
    }
  }

  return (
    <>
      <FormField
        control={form.control}
        name="memoryKind"
        render={({ field }) => (
          <FormItem>
            <FormLabel id={`${id}-label`} className="sr-only">Agent memory</FormLabel>
            <RadioGroup value={field.value} onValueChange={field.onChange} aria-labelledby={`${id}-label`} className="gap-3">
              {choices.map((choice) => (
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
              <div className="flex items-center gap-2">
                <FormControl>
                  <Input
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="redis://:password@localhost:6379"
                    className="min-w-0 flex-1"
                    {...field}
                  />
                </FormControl>
                <Button type="button" variant="secondary" disabled={check === "checking"} onClick={() => void test()}>
                  {check === "checking" && <Spinner />}
                  Test
                </Button>
              </div>
              <FormDescription role="status">
                {check === "connected"
                  ? <span className="flex items-center gap-1.5 text-foreground"><IconCheck aria-hidden="true" className="size-4 shrink-0" />Connected. This database works for agent memory.</span>
                  : "Floq also tests the connection before it downloads anything."}
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      )}
    </>
  );
}
