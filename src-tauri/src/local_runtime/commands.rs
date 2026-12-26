//! Tauri command surface for the private Windows runtime. The webview supplies no
//! distribution name, path, archive or session id.

use serde::Serialize;
#[cfg(windows)]
use std::fs;
#[cfg(windows)]
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, WebviewWindow};
#[cfg(windows)]
use tauri::{Emitter, Manager};

use super::host::HostError;
#[cfg(windows)]
use super::host::{Probe, RuntimeState};
#[cfg(windows)]
use super::host::{RuntimeHost, SystemWslExecutor, WslHost};
#[cfg(windows)]
use super::secrets::{
    ConsentError, ConsentResult, is_remote_session, native_consent_fallback, request_windows_hello,
    resolve_consent,
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalHostStatus {
    pub supported: bool,
    pub state: &'static str,
    pub found: Option<String>,
    pub free_bytes: Option<u64>,
    pub detail: Option<String>,
    pub url: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LocalHostError {
    pub code: &'static str,
    pub message: String,
}

fn main_only(window: &WebviewWindow) -> Result<(), LocalHostError> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(LocalHostError {
            code: "failed",
            message: "This command is only available to the main window".into(),
        })
    }
}

#[cfg(windows)]
fn status_from_probe(probe: Probe) -> LocalHostStatus {
    let (state, found, free_bytes, detail) = match probe.state {
        RuntimeState::Ready => ("starting", None, None, None),
        RuntimeState::WslNotInstalled => ("wslNotInstalled", None, None, None),
        RuntimeState::RestartPending => ("restartPending", None, None, None),
        RuntimeState::WslTooOld { found } => ("wslTooOld", Some(found), None, None),
        RuntimeState::VirtualizationUnavailable => ("virtualizationUnavailable", None, None, None),
        RuntimeState::PolicyBlocked => ("policyBlocked", None, None, None),
        RuntimeState::LocalhostForwardingDisabled => {
            ("localhostForwardingDisabled", None, None, None)
        }
        RuntimeState::LowDisk { free_bytes } => ("lowDisk", None, Some(free_bytes), None),
        RuntimeState::NotImported => ("notImported", None, None, None),
        RuntimeState::Stopped => ("stopped", None, None, None),
        RuntimeState::Starting => ("starting", None, None, None),
        RuntimeState::Unhealthy { detail } => ("unhealthy", None, None, Some(detail)),
    };
    LocalHostStatus {
        supported: true,
        state,
        found,
        free_bytes,
        detail,
        url: None,
    }
}

#[derive(Default)]
pub struct LocalSessionState(Mutex<Option<String>>);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSessionResponse {
    pub url: String,
    pub token: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct LocalVaultProof {
    pub nonce: String,
    pub proof: String,
}

#[cfg(windows)]
fn host() -> Result<WslHost<SystemWslExecutor>, LocalHostError> {
    let local_app_data = std::env::var_os("LOCALAPPDATA").ok_or_else(|| LocalHostError {
        code: "failed",
        message: "Windows did not provide LOCALAPPDATA".into(),
    })?;
    let root = PathBuf::from(local_app_data).join("FloqRuntime");
    fs::create_dir_all(&root).map_err(|e| LocalHostError {
        code: "failed",
        message: e.to_string(),
    })?;
    let secrets =
        super::secrets::load_or_create_windows(&root.join("secrets.bin")).map_err(|message| {
            LocalHostError {
                code: "failed",
                message,
            }
        })?;
    let executor = SystemWslExecutor::new(secrets).map_err(LocalHostError::from)?;
    // Set by build-windows.yml from the archives it built; empty when that build has no runtime image.
    let base_id = option_env!("FLOQ_WSL_BASE_ID")
        .filter(|id| !id.is_empty())
        .unwrap_or("pending")
        .to_owned();
    let data_sha256 = option_env!("FLOQ_WSL_DATA_SHA256").unwrap_or("").to_owned();
    let base_sha256 = option_env!("FLOQ_WSL_BASE_SHA256").unwrap_or("").to_owned();
    Ok(WslHost::new(
        std::sync::Arc::new(executor),
        root,
        base_id,
        data_sha256,
        base_sha256,
    ))
}

impl From<HostError> for LocalHostError {
    fn from(error: HostError) -> Self {
        Self {
            code: "failed",
            message: error.to_string(),
        }
    }
}

#[tauri::command]
pub async fn local_host_status(window: WebviewWindow) -> Result<LocalHostStatus, LocalHostError> {
    main_only(&window)?;
    #[cfg(windows)]
    {
        let host = host()?;
        let probe = host.probe().map_err(LocalHostError::from)?;
        let mut status = status_from_probe(probe);
        if let Some(port) = host.verified_health().map_err(LocalHostError::from)? {
            status.state = "ready";
            status.url = Some(format!("http://127.0.0.1:{port}"));
        }
        Ok(status)
    }
    #[cfg(not(windows))]
    {
        Ok(LocalHostStatus {
            supported: false,
            state: "wslNotInstalled",
            found: None,
            free_bytes: None,
            detail: None,
            url: None,
        })
    }
}

#[tauri::command]
pub async fn local_host_install(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<LocalHostStatus, LocalHostError> {
    main_only(&window)?;
    #[cfg(windows)]
    {
        let host = host()?;
        let resources = app.path().resource_dir().map_err(|e| LocalHostError {
            code: "failed",
            message: e.to_string(),
        })?;
        let data_archive = resources.join("floq-data.tar.gz");
        let base_archive = resources.join("floq-base.tar.gz");
        let _ = app.emit(
            "local-host-progress",
            "Importing Floq's private WSL distributions".to_owned(),
        );
        host.install(&data_archive, &base_archive)
            .map_err(LocalHostError::from)?;
        Ok(status_from_probe(
            host.probe().map_err(LocalHostError::from)?,
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err(LocalHostError {
            code: "failed",
            message: "The bundled WSL runtime is available on Windows only".into(),
        })
    }
}

#[tauri::command]
pub async fn local_host_start(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<LocalHostStatus, LocalHostError> {
    main_only(&window)?;
    #[cfg(windows)]
    {
        let host = host()?;
        let _ = app.emit(
            "local-host-progress",
            "Starting Floq's private WSL runtime".to_owned(),
        );
        let status = host.start().map_err(LocalHostError::from)?;
        let mut result = status_from_probe(status.probe);
        result.state = "ready";
        result.url = Some(format!("http://127.0.0.1:{}", status.port));
        Ok(result)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err(LocalHostError {
            code: "failed",
            message: "The bundled WSL runtime is available on Windows only".into(),
        })
    }
}

#[tauri::command]
pub async fn local_host_stop(window: WebviewWindow) -> Result<(), LocalHostError> {
    main_only(&window)?;
    #[cfg(windows)]
    {
        host()?.stop().map_err(LocalHostError::from)
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

#[tauri::command]
pub async fn local_host_logs(window: WebviewWindow) -> Result<String, LocalHostError> {
    main_only(&window)?;
    #[cfg(windows)]
    {
        host()?.logs(200).map_err(LocalHostError::from)
    }
    #[cfg(not(windows))]
    {
        Ok(String::new())
    }
}

#[tauri::command]
pub async fn local_session(
    window: WebviewWindow,
    state: tauri::State<'_, LocalSessionState>,
) -> Result<LocalSessionResponse, LocalHostError> {
    main_only(&window)?;
    #[cfg(windows)]
    {
        let host = host()?;
        let Some(port) = host.verified_health().map_err(LocalHostError::from)? else {
            return Err(LocalHostError {
                code: "not_local",
                message: "The local runtime identity check failed".into(),
            });
        };
        let token = host.app_token().map_err(|error| LocalHostError {
            code: "not_local",
            message: error.to_string(),
        })?;
        *state.0.lock().map_err(|_| LocalHostError {
            code: "failed",
            message: "Local session state is unavailable".into(),
        })? = Some(token.session_id);
        Ok(LocalSessionResponse {
            url: format!("http://127.0.0.1:{port}"),
            token: token.token,
            expires_at: token.expires_at,
        })
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        Err(LocalHostError {
            code: "not_ready",
            message: "The bundled WSL runtime is available on Windows only".into(),
        })
    }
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

#[tauri::command]
pub async fn local_vault_proof(
    window: WebviewWindow,
    state: tauri::State<'_, LocalSessionState>,
) -> Result<LocalVaultProof, LocalHostError> {
    main_only(&window)?;
    let session_id = state
        .0
        .lock()
        .map_err(|_| LocalHostError {
            code: "failed",
            message: "Local session state is unavailable".into(),
        })?
        .clone()
        .ok_or_else(|| LocalHostError {
            code: "not_ready",
            message: "Sign in to the local runtime before unlocking the vault".into(),
        })?;
    #[cfg(windows)]
    {
        confirm_user(&window).await?;
        let host = host()?;
        let (nonce, proof) = host
            .vault_proof(&session_id)
            .map_err(LocalHostError::from)?;
        Ok(LocalVaultProof { nonce, proof })
    }
    #[cfg(not(windows))]
    {
        let _ = session_id;
        Err(LocalHostError {
            code: "not_ready",
            message: "Vault unlock is available on Windows only".into(),
        })
    }
}
