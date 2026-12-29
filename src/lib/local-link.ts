import { dockerIsClosed, type LocalRuntimeStatus } from "./local-runtime.ts";

/** Why a runtime on this computer does not answer. "starting" fixes itself, the others need the person. */
export type LocalReason = "docker_closed" | "docker_closed_by_hand" | "stopped" | "starting" | null;
export function localReason(status: LocalRuntimeStatus): LocalReason {
  if (dockerIsClosed(status)) return status.options?.docker.canOpen ? "docker_closed" : "docker_closed_by_hand";
  if (!status.installed) return null;
  return status.running ? "starting" : "stopped";
}

/** One line of the engine's progress, in words for someone who only wants to know what to wait for. */
export function startMessage(line: string | null): { title: string; description: string } {
  if (line?.startsWith("The update did not start")) return { title: "Starting Floq…", description: "The engine update did not start, so the previous one is used." };
  if (line && /^(Updating|Downloading|Checking the download|Unpacking|Preparing)/.test(line)) return { title: "Updating Floq's engine…", description: line.startsWith("Updating") ? "This takes a few seconds. Your projects are safe." : line };
  return { title: "Starting Floq…", description: "This takes a few seconds. Your agents and projects load after that." };
}

export interface LinkState {
  connection: "connecting" | "reconnecting" | "failed";
  /** This app opens the runtime on this computer. */
  local: boolean;
  reason: LocalReason;
  /** The app is starting it now. */
  waking: boolean;
  /** Its newest progress line. */
  line: string | null;
  startError: string | null;
}
export interface LinkMessage { kind: "loading" | "error"; title: string; description?: string; action?: "retry" | "start" | "openDocker" }

/** What to say while there is no answer. A server elsewhere is "reached"; Floq on this computer is started. */
export function linkMessage({ connection, local, reason, waking, line, startError }: LinkState): LinkMessage {
  if (!local) {
    if (connection === "connecting") return { kind: "loading", title: "Connecting to your runtime…" };
    if (connection === "reconnecting") return { kind: "loading", title: "Connection lost. Reconnecting…", action: "retry" };
    return { kind: "error", title: "Can't reach your runtime", description: "Check your network or the runtime. Floq keeps trying in the background.", action: "retry" };
  }
  if (reason === "docker_closed") return { kind: "error", title: "Docker is closed", description: "Floq runs in Docker on this computer.", action: "openDocker" };
  if (reason === "docker_closed_by_hand") return { kind: "error", title: "Docker is closed", description: "Floq runs in Docker on this computer. Start Docker, and Floq connects by itself.", action: "retry" };
  if (!waking && startError) return { kind: "error", title: "Floq could not start", description: startError, action: "start" };
  if (!waking && reason === "stopped") return { kind: "error", title: "Floq is stopped on this computer", description: "Your projects are safe. Start it to go on.", action: "start" };
  return { kind: "loading", ...startMessage(line) };
}
