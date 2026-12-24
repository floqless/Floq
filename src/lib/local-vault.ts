import { invoke, isTauri } from "@tauri-apps/api/core";
import { LOCAL_HOST_COMMANDS, type LocalVaultProof } from "@/lib/local-mode";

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
