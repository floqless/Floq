//! The runtime in Floq's own WSL system: what the `local_runtime_*` commands do when the user chose WSL.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use serde_json::json;

use super::docker::{LocalRuntimeStatus, WslOption};
use super::download;
use super::host::{HostError, RuntimeHost, RuntimeState, SystemWslExecutor, WslHost};
use super::owner::LocalRuntimeSession;
use super::secrets::{RuntimeSecrets, load_or_create_windows, set_memory_url_windows};

// Set by build-windows.yml from the archives it built; empty when that build has no runtime image.
const BASE_ID: Option<&str> = option_env!("FLOQ_WSL_BASE_ID");
const BASE_SHA256: Option<&str> = option_env!("FLOQ_WSL_BASE_SHA256");
const DATA_SHA256: Option<&str> = option_env!("FLOQ_WSL_DATA_SHA256");
const RELEASES: &str = "https://github.com/floqless/Floq/releases/download";
/// The release the archives belong to. A build for tests can name an earlier one.
const RELEASE: Option<&str> = option_env!("FLOQ_WSL_RELEASE");

/// One change at a time: two windows, or a wake during an update, must not work on the same system.
static CHANGES: Mutex<()> = Mutex::new(());
/// The user stopped it, so the app must not start it again by itself.
static STOPPED: AtomicBool = AtomicBool::new(false);

/// Shows a line of progress.
pub type Say<'a> = &'a dyn Fn(&str);
type Host = WslHost<SystemWslExecutor>;

fn changes() -> MutexGuard<'static, ()> {
    CHANGES.lock().unwrap_or_else(|error| error.into_inner())
}

fn text(error: HostError) -> String {
    error.to_string()
}

fn root() -> Result<PathBuf, String> {
    std::env::var_os("LOCALAPPDATA")
        .map(|dir| PathBuf::from(dir).join("FloqRuntime"))
        .ok_or_else(|| "Windows did not provide LOCALAPPDATA".into())
}

/// `create`: setting up. Otherwise looking at a computer without Floq in WSL leaves nothing behind.
fn host(create: bool) -> Result<Host, String> {
    let root = root()?;
    let file = root.join("secrets.bin");
    let secrets = if create || file.is_file() {
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        load_or_create_windows(&file)?
    } else {
        RuntimeSecrets::create()?
    };
    Ok(WslHost::new(
        Arc::new(SystemWslExecutor::new(secrets).map_err(text)?),
        root,
        BASE_ID.unwrap_or_default().to_owned(),
        DATA_SHA256.unwrap_or_default().to_owned(),
        BASE_SHA256.unwrap_or_default().to_owned(),
    ))
}

fn has_image() -> bool {
    [BASE_ID, BASE_SHA256, DATA_SHA256]
        .iter()
        .all(|value| value.is_some_and(|text| !text.is_empty()))
}

fn state_name(state: &RuntimeState) -> &'static str {
    match state {
        RuntimeState::WslNotInstalled => "wslNotInstalled",
        RuntimeState::RestartPending => "restartPending",
        RuntimeState::WslTooOld { .. } => "wslTooOld",
        RuntimeState::VirtualizationUnavailable => "virtualizationUnavailable",
        RuntimeState::PolicyBlocked => "policyBlocked",
        RuntimeState::LocalhostForwardingDisabled => "localhostForwardingDisabled",
        RuntimeState::LowDisk { .. } => "lowDisk",
        RuntimeState::Unhealthy { .. } => "unhealthy",
        RuntimeState::NotImported
        | RuntimeState::Ready
        | RuntimeState::Stopped
        | RuntimeState::Starting => "ready",
    }
}

/// Whether setup can offer WSL on this computer.
pub fn option() -> WslOption {
    let found = |state, version, free_bytes| WslOption {
        state,
        version,
        free_bytes,
    };
    if !has_image() {
        return found("unsupported", None, None);
    }
    match host(false).and_then(|host| host.probe().map_err(text)) {
        Ok(probe) => {
            let free = match probe.state {
                RuntimeState::LowDisk { free_bytes } => Some(free_bytes),
                _ => None,
            };
            found(state_name(&probe.state), probe.wsl_version, free)
        }
        Err(_) => found("unhealthy", None, None),
    }
}

pub fn status() -> Result<LocalRuntimeStatus, String> {
    let host = host(false)?;
    let healthy = host.verified_health().map_err(text)?;
    let port = match healthy {
        Some(port) => Some(port),
        None => host.port().map_err(text)?,
    };
    let mut status = LocalRuntimeStatus {
        engine: Some("WSL".into()),
        latest: Some(super::docker::version_of(RELEASE)),
        url: format!("http://127.0.0.1:{}", port.unwrap_or(super::docker::PORT)),
        update_available: has_image() && host.update_available().map_err(text)?,
        ..Default::default()
    };
    if healthy.is_some() {
        status.installed = true;
        status.running = true;
        status.healthy = true;
        return Ok(status);
    }
    let probe = host.probe().map_err(text)?;
    status.version = probe.wsl_version;
    match probe.state {
        RuntimeState::Ready => {
            status.installed = true;
            // Started but not answering, and nobody is working on it: Start repairs that.
            status.running = CHANGES.try_lock().is_err();
        }
        RuntimeState::Stopped
        | RuntimeState::Starting
        | RuntimeState::LocalhostForwardingDisabled => status.installed = true,
        _ => {}
    }
    Ok(status)
}

/// Downloads and imports what is missing. Projects of an earlier setup are kept.
fn prepare(say: Say, host: &Host) -> Result<(), String> {
    if !has_image() {
        return Err("This version of Floq has no runtime for WSL. Use Docker instead".into());
    }
    let (data, base) = host.missing_archives().map_err(text)?;
    let folder = root()?.join("downloads");
    let release = RELEASE
        .filter(|name| !name.is_empty())
        .map_or_else(|| format!("v{}", env!("CARGO_PKG_VERSION")), str::to_owned);
    let archive = |name: &str, sha256: Option<&str>| {
        // The hash in the name: a leftover of another version is never taken for this one.
        folder.join(format!(
            "{name}-{}.tar.gz",
            sha256.unwrap_or_default().get(..16).unwrap_or_default()
        ))
    };
    let data_archive = archive("floq-data", DATA_SHA256);
    let base_archive = archive("floq-base", BASE_SHA256);
    let get = |name: &str, target: &Path, label: &str| {
        let last = AtomicU64::new(u64::MAX);
        download::fetch(
            &format!("{RELEASES}/{release}/{name}"),
            target,
            &|done, total| {
                let percent = (done * 100).checked_div(total).unwrap_or(0);
                if last.swap(percent, Ordering::Relaxed) != percent {
                    say(&format!(
                        "{label}: {percent}% ({} of {} MB)",
                        done / 1_000_000,
                        total / 1_000_000
                    ));
                }
            },
        )
    };
    // Where they are saved: in Floq's folder, or in the temporary one when that cannot be written.
    let (mut data_archive, mut base_archive) = (data_archive, base_archive);
    if data {
        data_archive = get("floq-data.tar.gz", &data_archive, "Preparing")?;
    }
    if base {
        base_archive = get("floq-base.tar.gz", &base_archive, "Downloading")?;
        say("Setting up Floq's WSL system. This takes a few minutes");
    }
    let imported = host.install(&data_archive, &base_archive);
    if imported.is_ok() || matches!(imported, Err(HostError::HashMismatch)) {
        download::discard(&data_archive);
        download::discard(&base_archive);
        let _ = fs::remove_dir_all(&folder);
    }
    imported.map_err(text)
}

fn run(say: Say, host: &Host) -> Result<(), String> {
    say("Starting Floq in WSL");
    host.start().map_err(text)?;
    STOPPED.store(false, Ordering::Relaxed);
    Ok(())
}

/// `memory_url`: the user's database for agent memory, already checked from Windows; empty for none.
pub fn install(say: Say, memory_url: &str) -> Result<(), String> {
    let _one = changes();
    set_memory_url(memory_url)?;
    let host = host(true)?;
    prepare(say, &host)?;
    if memory_url.is_empty() {
        return Ok(());
    }
    say("Checking the memory database from WSL");
    if host.memory_url_inside(memory_url).map_err(text)?.is_none() {
        return Err("WSL cannot reach the memory database, although Windows can. If it runs on this computer, let it listen on all addresses (0.0.0.0) and allow its port for WSL in Windows Firewall, or continue without memory".into());
    }
    Ok(())
}

fn set_memory_url(memory_url: &str) -> Result<(), String> {
    let root = root()?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    set_memory_url_windows(&root.join("secrets.bin"), memory_url)
}

pub fn start(say: Say) -> Result<(), String> {
    let _one = changes();
    run(say, &host(false)?)
}

pub fn wake(say: Say) -> Result<(), String> {
    let _one = changes();
    if STOPPED.load(Ordering::Relaxed) {
        return Ok(());
    }
    let host = host(false)?;
    if !host.installed().map_err(text)? {
        return Ok(());
    }
    run(say, &host)
}

pub fn stop(say: Say) -> Result<(), String> {
    let _one = changes();
    say("Stopping Floq in WSL");
    STOPPED.store(true, Ordering::Relaxed);
    host(false)?.stop().map_err(text)
}

/// The old system keeps running until the new one is imported, and is deleted only when the new one works.
pub fn update(say: Say) -> Result<(), String> {
    let _one = changes();
    let host = host(true)?;
    prepare(say, &host)?;
    host.stop().map_err(text)?;
    run(say, &host)?;
    say("Removing the previous version");
    host.remove_old_systems().map_err(text)
}

pub fn remove(delete_data: bool) -> Result<(), String> {
    let _one = changes();
    host(false)?.remove(delete_data).map_err(text)?;
    let root = root()?;
    let _ = fs::remove_dir_all(root.join("downloads"));
    let _ = fs::remove_file(root.join("session-id"));
    if delete_data {
        // The keys of the deleted data. Kept with the data otherwise, or it could never be opened again.
        for name in ["secrets.bin", "runtime-port", "wsl-distributions.json"] {
            let _ = fs::remove_file(root.join(name));
        }
    }
    Ok(())
}

pub fn logs(lines: usize) -> Result<String, String> {
    host(false)?.logs(lines).map_err(text)
}

/// Signs in as the only user this runtime has (runtime/src/localMode.ts). The app proves itself with its secret.
pub fn session() -> Result<LocalRuntimeSession, String> {
    let token = host(false)?.app_token().map_err(text)?;
    // Not a credential: vault proofs name the session they are for, also after the app was restarted.
    fs::write(root()?.join("session-id"), &token.session_id).map_err(|e| e.to_string())?;
    Ok(LocalRuntimeSession {
        token: token.token,
        user: json!({
            "id": "00000000-0000-4000-8000-000000000001",
            "name": "You",
            "email": "owner@floq.invalid",
        }),
    })
}

pub fn vault_proof() -> Result<(String, String), String> {
    let session = fs::read_to_string(root()?.join("session-id"))
        .map_err(|_| "Open Floq on this computer again before unlocking the vault".to_string())?;
    host(false)?.vault_proof(session.trim()).map_err(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The whole life of a runtime in real WSL. It downloads the published image (1.4 GB) and creates and deletes the
    /// distributions floq-data and floq-sys-*, so it runs only when asked for, on a computer without Floq in WSL:
    /// FLOQ_WSL_* set at build time, LOCALAPPDATA pointing at an empty folder, `cargo test real_wsl -- --ignored`.
    #[test]
    #[ignore]
    fn real_wsl_install_start_stop_and_remove() {
        let began = std::time::Instant::now();
        let say = |line: &str| println!("[{:>4}s] {line}", began.elapsed().as_secs());
        // FLOQ_WSL_RESUME: go on with what an earlier run installed.
        assert!(
            std::env::var_os("FLOQ_WSL_RESUME").is_some() || !status().unwrap().installed,
            "Floq is already set up here"
        );
        let offered = option();
        say(&format!("option: {} {:?}", offered.state, offered.version));
        assert_eq!(offered.state, "ready");
        install(&say, "").unwrap();
        say("installed");
        if let Err(error) = start(&say) {
            say(&format!("START FAILED: {error}"));
            say(&logs(200).unwrap_or_else(|e| e));
            panic!("start");
        }
        let running = status().unwrap();
        say(&format!("healthy: {} at {}", running.healthy, running.url));
        assert!(running.installed && running.running && running.healthy);
        let first = session().unwrap();
        assert!(!first.token.is_empty());
        vault_proof().unwrap();
        assert!(!logs(50).unwrap().is_empty());
        start(&say).unwrap();
        say("a second start changes nothing");
        stop(&say).unwrap();
        say("stopped");
        let stopped = status().unwrap();
        assert!(stopped.installed && !stopped.running && !stopped.healthy);
        wake(&say).unwrap();
        assert!(!status().unwrap().healthy, "a stop by the user holds");
        start(&say).unwrap();
        say("started again");
        assert!(status().unwrap().healthy);
        session().unwrap();
        if std::env::var_os("FLOQ_WSL_KEEP").is_some() {
            return;
        }
        remove(false).unwrap();
        assert!(!status().unwrap().installed);
        remove(true).unwrap();
        say("removed");
    }

    /// Updates what the test above kept (FLOQ_WSL_KEEP) to the archive FLOQ_WSL_ARCHIVE, built with that archive's
    /// FLOQ_WSL_BASE_ID and FLOQ_WSL_BASE_SHA256, so nothing is downloaded.
    #[test]
    #[ignore]
    fn real_wsl_update() {
        let began = std::time::Instant::now();
        let say = |line: &str| println!("[{:>4}s] {line}", began.elapsed().as_secs());
        let archive =
            PathBuf::from(std::env::var_os("FLOQ_WSL_ARCHIVE").expect("FLOQ_WSL_ARCHIVE"));
        let before = status().unwrap();
        assert!(before.installed && before.update_available);
        start(&say).unwrap();
        say("the installed version still starts");
        host(true).unwrap().install(&archive, &archive).unwrap();
        say("the new system is imported beside it");
        assert!(
            status().unwrap().healthy,
            "the old one keeps running meanwhile"
        );
        update(&say).unwrap();
        let after = status().unwrap();
        say(&format!(
            "healthy: {} update left: {}",
            after.healthy, after.update_available
        ));
        assert!(after.healthy && !after.update_available);
        session().unwrap();
    }
}
