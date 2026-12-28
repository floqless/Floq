//! WSL exists on Windows only.

use super::docker::{LocalRuntimeStatus, WslOption};
use super::owner::LocalRuntimeSession;

pub type Say<'a> = &'a dyn Fn(&str);

const ONLY_WINDOWS: &str = "Floq runs in WSL on Windows only";

pub fn status() -> Result<LocalRuntimeStatus, String> {
    Err(ONLY_WINDOWS.into())
}
pub fn option() -> WslOption {
    WslOption {
        state: "unsupported",
        version: None,
        free_bytes: None,
    }
}
pub fn install(_: Say, _: &str) -> Result<(), String> {
    Err(ONLY_WINDOWS.into())
}
pub fn start(_: Say) -> Result<(), String> {
    Err(ONLY_WINDOWS.into())
}
pub fn wake(_: Say) -> Result<(), String> {
    Err(ONLY_WINDOWS.into())
}
pub fn stop(_: Say) -> Result<(), String> {
    Err(ONLY_WINDOWS.into())
}
pub fn update(_: Say) -> Result<(), String> {
    Err(ONLY_WINDOWS.into())
}
pub fn remove(_: bool) -> Result<(), String> {
    Err(ONLY_WINDOWS.into())
}
pub fn logs(_: usize) -> Result<String, String> {
    Err(ONLY_WINDOWS.into())
}
pub fn session() -> Result<LocalRuntimeSession, String> {
    Err(ONLY_WINDOWS.into())
}
pub fn vault_proof() -> Result<(String, String), String> {
    Err(ONLY_WINDOWS.into())
}
