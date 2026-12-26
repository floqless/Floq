//! The owner of a runtime on this computer. The user never types an address or a password: Floq keeps a random
//! password in the runtime's private settings file, the runtime creates the account with it on first start
//! (runtime/src/desktopOwner.ts) and the app signs in by itself. The password never reaches the webview.

use super::commands::confirm_user;
use super::docker;
use super::host::http_send;
use serde::Serialize;
use serde_json::{Value, json};
use std::path::Path;
use tauri::{AppHandle, WebviewWindow};

/// Can never receive mail (RFC 2606). The runtime signs no commit with a `.invalid` address, and the app hides it.
const EMAIL: &str = "owner@floq.invalid";
const DEFAULT_NAME: &str = "You";
pub(super) const PASSWORD_KEY: &str = "FLOQ_LOCAL_OWNER_PASSWORD";
pub(super) const NAME_KEY: &str = "FLOQ_LOCAL_OWNER_NAME";

/// Optional: an empty name becomes the default one.
pub(super) fn display_name(raw: Option<&str>) -> Result<String, String> {
    let name = raw.unwrap_or_default().trim();
    if name.chars().count() > 80 {
        return Err("The name must be 80 characters or fewer".into());
    }
    if name.chars().any(char::is_control) {
        return Err("The name has characters that cannot be used".into());
    }
    Ok(if name.is_empty() { DEFAULT_NAME } else { name }.to_string())
}

#[derive(Serialize)]
pub struct LocalRuntimeSession {
    pub(super) token: String,
    pub(super) user: Value,
}

fn post(path: &str, body: &Value, bearer: Option<&str>) -> Result<(u16, Value), String> {
    let body = serde_json::to_vec(body).map_err(|e| e.to_string())?;
    let (status, reply) =
        http_send(docker::PORT, "POST", path, Some(&body), bearer).map_err(|e| e.to_string())?;
    Ok((
        status,
        serde_json::from_slice(&reply).unwrap_or(Value::Null),
    ))
}

fn refusal(what: &str, status: u16, reply: &Value) -> String {
    let message = reply
        .pointer("/error/message")
        .or_else(|| reply.get("message"))
        .and_then(Value::as_str);
    match message {
        Some(message) => format!("{what}: {message}"),
        None => format!("{what} (HTTP {status})"),
    }
}

fn sign_in(password: &str) -> Result<(u16, Value), String> {
    post(
        "/api/auth/sign-in/email",
        &json!({ "email": EMAIL, "password": password }),
        None,
    )
}

pub(super) fn open_session(dir: &Path) -> Result<Option<LocalRuntimeSession>, String> {
    let Some(password) = docker::env_value(dir, PASSWORD_KEY) else {
        return Ok(None);
    };
    // Checks that the port belongs to Floq's own container before a password is sent to it.
    if !docker::status(dir).healthy {
        return Err("Local runtime is not healthy yet".into());
    }
    let (status, reply) = sign_in(&password)?;
    if status == 401 {
        // The runtime creates the owner only on an empty database: this one belongs to an email account.
        return Ok(None);
    }
    let token = reply.get("token").and_then(Value::as_str);
    match (status, token, reply.get("user")) {
        (200, Some(token), Some(user)) => Ok(Some(LocalRuntimeSession {
            token: token.to_string(),
            user: user.clone(),
        })),
        _ => Err(refusal("Could not open your workspace", status, &reply)),
    }
}

/// Signs in as the owner. None: this runtime was set up with an email account.
#[tauri::command]
pub async fn local_runtime_session(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<LocalRuntimeSession>, String> {
    docker::main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || docker::session(&docker::local_dir(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

/// The token becomes part of a request header.
fn valid_bearer(token: &str) -> bool {
    !token.is_empty() && token.len() <= 1024 && token.bytes().all(|b| b.is_ascii_graphic())
}

/// Unlocks the vault for the app's session after the person confirms on this computer (Windows Hello, or a system question).
#[tauri::command]
pub async fn local_runtime_vault_unlock(
    window: WebviewWindow,
    app: AppHandle,
    token: String,
) -> Result<Value, String> {
    docker::main_only(&window)?;
    if !valid_bearer(&token) {
        return Err("Sign in again before unlocking the vault".into());
    }
    confirm_user(&window).await.map_err(|error| {
        if error.code == "cancelled" {
            "Not confirmed. The vault stays locked.".to_string()
        } else {
            error.message
        }
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = docker::local_dir(&app)?;
        let password =
            docker::env_value(&dir, PASSWORD_KEY).ok_or("This runtime uses an account password")?;
        if !docker::status(&dir).healthy {
            return Err("Local runtime is not healthy yet".into());
        }
        match post(
            "/v1/vault/unlock",
            &json!({ "password": password }),
            Some(&token),
        )? {
            (200, reply) => Ok(reply),
            (status, reply) => Err(refusal("Could not unlock the vault", status, &reply)),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_name_is_optional_and_bounded() {
        assert_eq!(display_name(None).unwrap(), "You");
        assert_eq!(display_name(Some("  ")).unwrap(), "You");
        assert_eq!(display_name(Some(" Zoë D'Arc ")).unwrap(), "Zoë D'Arc");
        assert!(display_name(Some("a\nFLOQ_VERSION=1")).is_err());
        assert!(display_name(Some(&"a".repeat(81))).is_err());
    }
    #[test]
    fn a_bearer_token_cannot_add_headers() {
        assert!(valid_bearer("abc.DEF-123_~+/="));
        assert!(!valid_bearer("abc\r\nX-Other: 1"));
        assert!(!valid_bearer(""));
    }
    #[test]
    fn a_refusal_shows_the_runtime_message() {
        assert_eq!(
            refusal("Failed", 403, &json!({ "error": { "message": "No" } })),
            "Failed: No"
        );
        assert_eq!(refusal("Failed", 500, &Value::Null), "Failed (HTTP 500)");
    }
}
