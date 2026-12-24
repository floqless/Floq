import { IconPlugConnectedX } from "@tabler/icons-react";
import { toast } from "sonner";
import { stopUsingMyConnection } from "@/lib/browser-egress";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage } from "@/lib/runtime/store";

/** Stops using the user's connection and says what is true by then: the setting is saved, and the runtime switches the browser's route after it. */
export async function stopConnection(client: RuntimeClient): Promise<void> {
    try {
        await stopUsingMyConnection(client);
    } catch (error) {
        toast.error("Could not stop everything", { description: errorMessage(error) });
        return;
    }
    const effective = await client.browserStatus().then((s) => s.egress?.effective, () => undefined);
    const icon = <IconPlugConnectedX className="size-4" aria-hidden="true" />;
    if (effective === "server") toast.success("Stopped using your connection", { icon });
    else toast("Setting saved", { icon, description: effective === "desktop"
        ? "The browser is switching to Floq's server. Permissions shows when it is done."
        : "The browser goes back to Floq's server. Could not check whether it already has." });
}
