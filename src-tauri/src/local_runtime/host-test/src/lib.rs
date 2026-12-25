#![allow(dead_code)]
mod docker {
    pub fn random_hex_32() -> Result<String, String> {
        Ok("ab".repeat(32))
    }
}
#[path = "../../host.rs"]
mod host;
#[path = "../../secrets.rs"]
mod secrets;

#[cfg(windows)]
#[path = "../../commands.rs"]
mod commands;
