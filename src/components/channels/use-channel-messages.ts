import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CHANNEL_POLL_INTERVAL_MS, REACTION_AUTHOR_USER, isChannelsUnavailableError, lastChannelSeq, mergeChannelMessages, toggleReaction } from "@/lib/channels";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage } from "@/lib/runtime/store";
import type { ChannelMessage } from "@/lib/runtime/types";

/** A full refetch every N polls keeps reactions made elsewhere fresh (the incremental poll only sees new messages). */
const FULL_REFRESH_EVERY = 10;

interface Options {
  client: RuntimeClient | null;
  channelId: string | null;
  /** Null = the main timeline. */
  threadId: string | null;
  onUnavailable: () => void;
  /** Called with the latest message time after a send, so the channel list can move up. */
  onSent?: (message: ChannelMessage) => void;
}

/** Loads and polls one timeline (a channel's main chat or one thread) and offers send and react. */
export function useChannelMessages({ client, channelId, threadId, onUnavailable, onSent }: Options) {
  const [messages, setMessages] = useState<ChannelMessage[]>([]);
  const [workingIds, setWorkingIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** What was just sent, until the runtime has it. */
  const [pending, setPending] = useState<(ChannelMessage & { key: string }) | null>(null);

  const key = channelId ? `${channelId}:${threadId ?? ""}` : null;
  const keyRef = useRef(key);
  keyRef.current = key;
  // The last message the runtime listed. One that was just sent does not count: an answer posted right before it is still to come.
  const lastSeqRef = useRef(0);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const busyRef = useRef(false);
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;

  const fetchMessages = useCallback(
    async (mode: "initial" | "poll" | "refresh") => {
      if (!client || !channelId) return;
      const requestKey = keyRef.current;
      if (mode !== "initial" && busyRef.current) return;
      if (mode !== "initial") busyRef.current = true;
      try {
        const after = mode === "poll" ? lastSeqRef.current : 0;
        const result = await client.channelMessages(channelId, {
          ...(after > 0 ? { after } : {}),
          ...(threadId ? { threadId } : {}),
          limit: 100,
        });
        if (keyRef.current !== requestKey) return;
        lastSeqRef.current = Math.max(lastSeqRef.current, lastChannelSeq(result.messages));
        setMessages((prev) => mergeChannelMessages(mode === "initial" ? [] : prev, result.messages));
        setWorkingIds(result.working ?? []);
        setError(null);
      } catch (err) {
        if (keyRef.current !== requestKey) return;
        if (isChannelsUnavailableError(err)) unavailableRef.current();
        else if (mode === "initial") setError(errorMessage(err));
      } finally {
        if (mode !== "initial") busyRef.current = false;
        if (mode === "initial" && keyRef.current === requestKey) setLoading(false);
      }
    },
    [client, channelId, threadId],
  );

  useEffect(() => {
    lastSeqRef.current = 0;
    setMessages([]);
    setWorkingIds([]);
    setError(null);
    if (!client || !channelId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void fetchMessages("initial");
    let tick = 0;
    const timer = window.setInterval(() => {
      tick++;
      void fetchMessages(tick % FULL_REFRESH_EVERY === 0 ? "refresh" : "poll");
    }, CHANNEL_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [client, channelId, threadId, fetchMessages]);

  const send = useCallback(
    async (body: string): Promise<boolean> => {
      if (!client || !channelId || sending) return false;
      setSending(true);
      setPending({ key: keyRef.current ?? "", id: "pending", seq: lastChannelSeq(messagesRef.current), authorKind: "user", authorId: null, body, mentions: [], createdAt: new Date().toISOString(), threadId });
      try {
        const message = await client.sendChannelMessage(channelId, body, threadId);
        setMessages((prev) => mergeChannelMessages(prev, [message]));
        onSent?.(message);
        void fetchMessages("poll");
        return true;
      } catch (err) {
        toast.error("Could not send message", { description: errorMessage(err) });
        return false;
      } finally {
        setSending(false);
        setPending(null);
      }
    },
    [client, channelId, threadId, sending, fetchMessages, onSent],
  );

  /** Toggles the user's reaction at once and settles with the server's answer; a failure puts the old state back. */
  const react = useCallback(
    async (message: ChannelMessage, emoji: string) => {
      if (!client || !channelId) return;
      const before = message.reactions ?? {};
      const adding = !(before[emoji] ?? []).includes(REACTION_AUTHOR_USER);
      const patch = (reactions: Record<string, string[]>) =>
        setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, reactions } : m)));
      patch(toggleReaction(before, emoji));
      try {
        const saved = adding
          ? await client.addChannelReaction(channelId, message.id, emoji)
          : await client.removeChannelReaction(channelId, message.id, emoji);
        if (saved?.reactions) patch(saved.reactions);
      } catch (err) {
        patch(before);
        toast.error("Could not update the reaction", { description: errorMessage(err) });
      }
    },
    [client, channelId],
  );

  // A poll can bring the message before the send has its answer.
  const waiting = pending && pending.key === key && !messages.some((m) => m.authorKind === "user" && m.seq > pending.seq && m.body === pending.body) ? pending : null;

  return { messages, pending: waiting as ChannelMessage | null, workingIds, loading, error, sending, send, react, refetch: () => fetchMessages("initial"), poll: () => fetchMessages("poll"), setWorkingIds };
}
