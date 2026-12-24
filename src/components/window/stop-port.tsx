import { IconPlugConnectedX } from "@tabler/icons-react";
import { toast } from "sonner";
import { stopForward } from "@/lib/port-forwarding";
import { errorMessage } from "@/lib/runtime/store";

/** Stops forwarding a port and says how it went. Used by the footer's Network popover and by Permissions. */
export async function stopPort(port: number): Promise<void> {
    try {
        await stopForward(port);
        toast.success(`Stopped forwarding localhost:${port}`, { icon: <IconPlugConnectedX className="size-4" aria-hidden="true" />, description: "The port is no longer reachable from this computer." });
    } catch (error) {
        toast.error(`Could not stop forwarding port ${port}`, { description: `It may still be open. ${errorMessage(error)}` });
    }
}
