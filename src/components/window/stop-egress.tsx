import { IconPlugConnectedX } from "@tabler/icons-react";
import { toast } from "sonner";
import { noteRoute, routeCheckToken, stopUsingMyConnection } from "@/lib/browser-egress";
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
    const token = routeCheckToken();
    const egress = await client.browserStatus().then((s) => { noteRoute(s.egress, token, s.state); return s.egress; }, () => undefined);
    // Another window, or an earlier choice that was slow to arrive, can be saved after this stop. The runtime decides; say what it says.
    if (egress && egress.mode !== "server") {
        toast.error("Your connection was turned on again", { description: "Another choice was saved after you stopped it. Stop it again in Permissions." });
        return;
    }
    const effective = egress?.effective;
    const icon = <IconPlugConnectedX className="size-4" aria-hidden="true" />;
    if (effective === "server") toast.success("Stopped using your connection", { icon });
    else toast("Setting saved", { icon, description: effective === "desktop"
        ? "The browser is switching to Floq's server. Permissions shows when it is done."
        : "The browser goes back to Floq's server. Could not check whether it already has." });
}
