import { AgentAvatar } from "@/components/agents/agent-avatar";
import type { Bot } from "@/lib/runtime/types";

/** A bot's face. Follows Settings > Appearance > Robot avatars like every agent avatar. */
export function BotAvatar({ bot, size, badge, className }: { bot: Pick<Bot, "id" | "provider" | "avatarSeed">; size: number; badge?: boolean; className?: string }) {
    return <AgentAvatar session={bot} seed={bot.avatarSeed} size={size} badge={badge} className={className} />;
}
