import { ProviderIcon, PROVIDER_LABEL } from "@/components/agents/provider";
import { useAvatarPreference } from "@/lib/avatar-preference";
import type { ProviderId } from "@/lib/runtime/types";

/** Window-header provider icon. With robot avatars off the AgentAvatar already is this icon, so nothing is added. */
export function ProviderMark({ provider }: { provider: ProviderId }) {
    const [pref] = useAvatarPreference();
    if (pref !== "on") return null;
    return <span data-testid="provider-mark" className="inline-flex shrink-0" title={PROVIDER_LABEL[provider]}><ProviderIcon provider={provider} className="size-3.5" /></span>;
}
