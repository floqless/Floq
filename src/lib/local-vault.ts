import { invoke, isTauri } from "@tauri-apps/api/core";
import { LOCAL_HOST_COMMANDS, isLocalMode, type LocalVaultProof } from "@/lib/local-mode";
import type { RuntimeClient } from "@/lib/runtime/client";

/**
 * Ask the desktop app to confirm it is the user and return a signed nonce/proof for /v1/vault/unlock.
 * Never prompts for a password.
 */
export async function requestLocalVaultProof(): Promise<LocalVaultProof> {
    if (!isTauri()) {
        throw new Error("Confirming vault access in local mode requires the Floq desktop app.");
    }
    return invoke<LocalVaultProof>(LOCAL_HOST_COMMANDS.vaultProof);
}

/** Unlocks the vault after the person confirms in the desktop's own prompt. Only for `vaultUnlockMode(...) === "proof"`. */
export async function confirmVaultUnlock(client: RuntimeClient, capabilities: readonly string[] | undefined | null): Promise<{ unlockToken: string; expiresAt: string }> {
    if (isLocalMode(capabilities)) return client.unlockVaultWithProof(await requestLocalVaultProof());
    if (!isTauri()) throw new Error("Confirming vault access on this computer requires the Floq desktop app.");
    // The desktop holds the account's password and sends it itself: it never enters this page.
    return invoke("local_runtime_vault_unlock", { token: client.token });
}
