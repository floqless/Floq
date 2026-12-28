import { useId } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { DOCKER_INSTALL_URL, GIT_INSTALL_URL, WSL_INSTALL_URL, nativeProblem, suggestedBackend, wslProblem, type LocalBackend, type SetupOptions } from "@/lib/local-runtime";
import { openExternal } from "@/lib/open-external";

/** Where Floq runs on this computer: its own WSL system, Windows itself or Docker. Each says whether it can be used right now. */
export default function BackendChoice({
  options,
  value,
  onChange,
  openingDocker,
  onOpenDocker,
}: {
  options: SetupOptions;
  value: LocalBackend;
  onChange: (value: LocalBackend) => void;
  openingDocker: boolean;
  onOpenDocker: () => void;
}) {
  const id = useId();
  const problem = wslProblem(options.wsl);
  const nativeIssue = nativeProblem(options.native);
  const suggested = suggestedBackend(options);
  const { docker } = options;
  const choices = [
    ...(options.wsl.state === "unsupported" ? [] : [{
      backend: "wsl" as const,
      label: "WSL",
      recommended: problem === null && suggested === "wsl",
      status: problem ?? "Ready. Nothing else to install.",
      ok: problem === null,
      detail: "Agents run in a sandbox, apart from your files. Downloads about 1.4 GB. Memories between sessions need your own Redis or Dragonfly.",
      action: options.wsl.state === "wslNotInstalled" && (
        <Button type="button" size="sm" variant="secondary" onClick={() => void openExternal(WSL_INSTALL_URL)}>Install WSL</Button>
      ),
    }]),
    ...(options.native.state === "unsupported" ? [] : [{
      backend: "native" as const,
      label: "Native",
      recommended: nativeIssue === null && suggested === "native",
      status: nativeIssue ?? "Ready. Runs directly on Windows, without WSL or Docker.",
      ok: nativeIssue === null,
      detail: "No sandbox: agents run as you and can reach your files. Downloads about 700 MB. No agent browser. Memories between sessions need your own Redis or Dragonfly.",
      action: options.native.state === "gitMissing" && (
        <Button type="button" size="sm" variant="secondary" onClick={() => void openExternal(GIT_INSTALL_URL)}>Install Git</Button>
      ),
    }]),
    {
      backend: "docker" as const,
      label: "Docker",
      recommended: false,
      status: docker.state === "ready"
        ? `Ready. ${docker.name ?? "Docker"} is running.`
        : openingDocker ? "Opening Docker. This can take a minute."
        : docker.state === "stopped" ? "Installed, but closed." : "Not installed on this computer.",
      ok: docker.state === "ready",
      detail: options.dockerData ? "Your earlier projects on this computer are here." : "Agents run in a sandbox and can keep memories between sessions.",
      action: docker.state === "missing"
        ? <Button type="button" size="sm" variant="secondary" onClick={() => void openExternal(DOCKER_INSTALL_URL)}>Install Docker</Button>
        : docker.state === "stopped" && docker.canOpen && (
          <Button type="button" size="sm" variant="secondary" disabled={openingDocker} onClick={onOpenDocker}>
            {openingDocker && <Spinner />}
            Open Docker
          </Button>
        ),
    },
  ];
  return (
    <div className="flex flex-col gap-2">
      <p id={`${id}-label`} className="text-sm font-medium">Run Floq in</p>
      <RadioGroup value={value} onValueChange={(next) => onChange(next as LocalBackend)} aria-labelledby={`${id}-label`} className="gap-2">
        {choices.map((choice) => (
          <div key={choice.backend} data-selected={value === choice.backend || undefined} className="flex items-start gap-3 rounded-xl border border-transparent bg-panel p-3.5 data-selected:border-foreground">
            <RadioGroupItem id={`${id}-${choice.backend}`} value={choice.backend} aria-label={choice.label} aria-describedby={`${id}-${choice.backend}-status`} className="mt-0.5" />
            <label htmlFor={`${id}-${choice.backend}`} className="min-w-0 flex-1 cursor-pointer">
              <span className="flex items-center gap-2 text-sm font-medium">{choice.label}{choice.recommended && <Badge variant="secondary">Recommended</Badge>}</span>
              <span id={`${id}-${choice.backend}-status`} className="mt-0.5 block text-xs text-foreground">{choice.status}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{choice.detail}</span>
            </label>
            {choice.action}
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}
