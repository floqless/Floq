import { useBotsSync } from "@/lib/bots-store";
import { useRuntime } from "@/lib/runtime/store";

/** Keeps the bots in step with the runtime. Mount once at the app root. */
export function BotsHost() {
    const { client, info, activeOrganizationId } = useRuntime();
    useBotsSync(client, info, activeOrganizationId);
    return null;
}
