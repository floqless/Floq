//! Confirming that the person at this computer is the user: for the vault of a runtime on this computer.

use serde::Serialize;
use tauri::WebviewWindow;

use super::docker;
#[cfg(windows)]
use super::secrets::{
    ConsentError, ConsentResult, is_remote_session, native_consent_fallback, request_windows_hello,
    resolve_consent,
};

#[derive(Clone, Debug, Serialize)]
pub struct LocalHostError {
    pub code: &'static str,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct LocalVaultProof {
    pub nonce: String,
    pub proof: String,
}

/// Asks the person at this computer to confirm: Windows Hello, or a system question where Hello is unavailable.
#[cfg(windows)]
pub(super) async fn confirm_user(window: &WebviewWindow) -> Result<(), LocalHostError> {
    let failed = |message: String| LocalHostError {
        code: "failed",
        message,
    };
    let hwnd = window.hwnd().map_err(|e| failed(e.to_string()))?.0 as isize;
    let remote = is_remote_session();
    let hello = request_windows_hello(hwnd)
        .await
        .unwrap_or(ConsentResult::Unavailable);
    let fallback = if remote || hello == ConsentResult::Unavailable {
        native_consent_fallback(window.hwnd().map_err(|e| failed(e.to_string()))?)
    } else {
        false
    };
    resolve_consent(hello, remote, fallback).map_err(|error| match error {
        ConsentError::Cancelled => LocalHostError {
            code: "cancelled",
            message: String::new(),
        },
        ConsentError::Failed => failed("Windows Hello could not verify you".into()),
    })
}

#[cfg(not(windows))]
pub(super) async fn confirm_user(window: &WebviewWindow) -> Result<(), LocalHostError> {
    use tauri::Manager;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .app_handle()
        .dialog()
        .message("Unlock the secrets in your Floq vault?")
        .title("Floq vault")
        .parent(window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Unlock".into(),
            "Cancel".into(),
        ))
        .show(move |confirmed| {
            let _ = tx.send(confirmed);
        });
    if rx.await.unwrap_or(false) {
        Ok(())
    } else {
        Err(LocalHostError {
            code: "cancelled",
            message: String::new(),
        })
    }
}

/// For the runtime in WSL or on Windows: signs a proof for the session the app opened (wsl.rs).
#[tauri::command]
pub async fn local_vault_proof(
    window: WebviewWindow,
    app: tauri::AppHandle,
) -> Result<LocalVaultProof, LocalHostError> {
    let failed = |message: String| LocalHostError {
        code: "failed",
        message,
    };
    docker::main_only(&window).map_err(failed)?;
    confirm_user(&window).await?;
    tauri::async_runtime::spawn_blocking(move || docker::vault_proof(&app))
        .await
        .map_err(|e| failed(e.to_string()))?
        .map(|(nonce, proof)| LocalVaultProof { nonce, proof })
        .map_err(failed)
}
