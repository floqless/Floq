//! The runtime on this computer: in Floq's own WSL system (Windows) or in Docker, as the user chose at setup.

pub mod commands;
mod docker;
#[cfg_attr(not(windows), allow(dead_code))]
mod download;
#[allow(dead_code)]
pub mod host;
mod memory_store;
pub mod owner;
#[allow(dead_code)]
pub mod secrets;
#[cfg(windows)]
mod wsl;
#[cfg(not(windows))]
#[path = "wsl_unsupported.rs"]
mod wsl;

pub use docker::*;
