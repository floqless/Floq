import { useEffect, useSyncExternalStore } from "react";
import { RuntimeError, type RuntimeClient } from "@/lib/runtime/client";
import { useRuntime } from "@/lib/runtime/store";
import type { LoginProviderId, ProviderLoginStatus, ProvidersStatus } from "@/lib/runtime/types";

type StatusSnapshot = {
    status: Partial<ProvidersStatus> | null;
    unsupported: boolean;
    failed: boolean;
};

const initial: StatusSnapshot = { status: null, unsupported: false, failed: false };

function createStatusStore(client: RuntimeClient | null) {
    let snapshot = initial;
    let request: Promise<void> | undefined;
    let revision = 0;
    const listeners = new Set<() => void>();

    function update(next: StatusSnapshot) {
        snapshot = next;
        for (const listener of listeners) listener();
    }

    return {
        getSnapshot: () => snapshot,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        reload() {
            if (!client) return Promise.resolve();
            if (request) return request;
            const startedAt = revision;
            request = client.providersStatus()
                .then((status) => {
                    if (startedAt === revision) update({ status, unsupported: false, failed: false });
                })
                .catch((error: unknown) => {
                    if (startedAt !== revision) return;
                    const unsupported = error instanceof RuntimeError && (error.status === 404 || error.status === 405);
                    update({ status: unsupported ? null : snapshot.status, unsupported, failed: !unsupported });
                })
                .finally(() => {
                    if (startedAt === revision) request = undefined;
                });
            return request;
        },
        confirm(id: LoginProviderId, result: ProviderLoginStatus, observed?: ProvidersStatus) {
            // A request started before authentication changed can't replace the confirmed result.
            revision++;
            request = undefined;
            update({ status: { ...observed, ...snapshot.status, [id]: result }, unsupported: false, failed: false });
        },
    };
}

const stores = new WeakMap<RuntimeClient, ReturnType<typeof createStatusStore>>();
const offline = createStatusStore(null);

function storeFor(client: RuntimeClient | null) {
    if (!client) return offline;
    let store = stores.get(client);
    if (!store) {
        store = createStatusStore(client);
        stores.set(client, store);
    }
    return store;
}

export function confirmProviderStatus(client: RuntimeClient, id: LoginProviderId, result: ProviderLoginStatus, observed?: ProvidersStatus) {
    storeFor(client).confirm(id, result, observed);
}

/** Mounted settings and creation flows share the session's live subscription status. */
export function useProviderStatus() {
    const store = storeFor(useRuntime().client);
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);

    useEffect(() => {
        void store.reload();
        const onFocus = () => void store.reload();
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, [store]);

    // The engine may still be waking up: ask again until it answers.
    const { failed } = snapshot;
    useEffect(() => {
        if (!failed) return;
        const timer = window.setInterval(() => void store.reload(), 5000);
        return () => window.clearInterval(timer);
    }, [store, failed]);

    return { ...snapshot, reload: store.reload };
}
