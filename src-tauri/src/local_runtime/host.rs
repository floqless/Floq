//! Host-side runtime lifecycle abstraction and the Windows WSL2 implementation.
//!
//! WSL is addressed only by exact Floq distribution names persisted in the runtime's
//! private directory. Unregistering a distribution deletes its virtual disk, so it happens only for
//! a system without user data (an interrupted import, or the old one after an update) and in `remove`,
//! which the user confirms.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    ffi::OsString,
    fs,
    io::{self, Write},
    net::{SocketAddr, TcpListener},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Output, Stdio},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

use super::memory_store;

const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_TIMEOUT: Duration = Duration::from_secs(120);
/// A cold boot, or PostgreSQL creating its cluster on the very first start.
const SERVICE_TIMEOUT: Duration = Duration::from_secs(180);
/// The loader returns when the runtime has migrated its database and answers.
const LOADER_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const SYS_PREFIX: &str = "floq-sys-";
/// Ends the identity of a distribution whose import has not finished. It was never started, so it holds no user data.
const IMPORTING: &str = ":importing";
const WSL_NAME_DATA: &str = "floq-data";
const FLOQ_PORT: u16 = 8787;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RuntimeState {
    Ready,
    WslNotInstalled,
    RestartPending,
    WslTooOld { found: String },
    VirtualizationUnavailable,
    PolicyBlocked,
    LocalhostForwardingDisabled,
    LowDisk { free_bytes: u64 },
    NotImported,
    Stopped,
    Starting,
    Unhealthy { detail: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Probe {
    pub state: RuntimeState,
    pub wsl_version: Option<String>,
    pub distributions: Vec<DistributionRecord>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistributionRecord {
    pub name: String,
    pub install_path: PathBuf,
    /// Identity captured from `wsl --list --verbose`, used to avoid acting on an
    /// unrelated distribution that later reuses our name.
    pub identity: String,
}
impl DistributionRecord {
    fn complete(&self) -> bool {
        !self.identity.ends_with(IMPORTING)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuntimeToken {
    pub token: String,
    pub expires_at: String,
    pub session_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostStatus {
    pub probe: Probe,
    pub port: u16,
    pub healthy: bool,
}

/// Operations shared by WSL and deterministic test fakes.
pub trait RuntimeHost: Send + Sync {
    fn probe(&self) -> Result<Probe, HostError>;
    fn start(&self) -> Result<HostStatus, HostError>;
    fn stop(&self) -> Result<(), HostError>;
    fn logs(&self, max_lines: usize) -> Result<String, HostError>;
    fn app_token(&self) -> Result<RuntimeToken, HostError>;
}

#[derive(Debug)]
pub enum HostError {
    Io(io::Error),
    CommandTimeout(&'static str),
    CommandFailed {
        operation: &'static str,
        code: Option<i32>,
        detail: String,
    },
    InvalidOutput(&'static str),
    IdentityMismatch(String),
    HashMismatch,
    PortUnavailable,
    HealthTimeout,
    Runtime(String),
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(f, "WSL host I/O error: {error}"),
            Self::CommandTimeout(op) => write!(f, "WSL {op} timed out"),
            Self::CommandFailed {
                operation,
                code,
                detail,
            } => write!(f, "WSL {operation} failed ({code:?}): {detail}"),
            Self::InvalidOutput(op) => write!(f, "WSL returned invalid output for {op}"),
            Self::IdentityMismatch(name) => {
                write!(f, "Refusing to act on unverified WSL distribution {name}")
            }
            Self::HashMismatch => write!(
                f,
                "The download was damaged. Try again to download it once more"
            ),
            Self::PortUnavailable => write!(
                f,
                "Another app uses the port Floq needs on this computer. Close it and try again"
            ),
            Self::HealthTimeout => write!(f, "The Floq runtime did not become healthy in time"),
            Self::Runtime(detail) => f.write_str(detail),
        }
    }
}
impl std::error::Error for HostError {}
impl From<io::Error> for HostError {
    fn from(value: io::Error) -> Self {
        Self::Io(value)
    }
}

/// Injectable boundary for OS calls. Tests use scripted outcomes and never need Windows.
pub trait WslExecutor: Send + Sync {
    fn call(&self, args: &[OsString], timeout: Duration) -> Result<Output, HostError>;
    fn call_with_stdin(
        &self,
        args: &[OsString],
        stdin: &[u8],
        timeout: Duration,
    ) -> Result<Output, HostError>;
    fn loader_input(&self, port: u16, memory_url: &str) -> Zeroizing<Vec<u8>>;
    /// The user's database for agent memory as they typed it, or empty.
    fn memory_url(&self) -> String {
        String::new()
    }
    fn redact(&self, text: &str) -> String;
    fn spawn_holder(&self, distro: &str) -> Result<Box<dyn HolderProcess>, HostError>;
    fn localhost_forwarding_enabled(&self) -> Result<bool, HostError>;
    fn free_bytes(&self, path: &Path) -> Result<u64, HostError>;
    fn runtime_health(&self, port: u16) -> Result<bool, HostError>;
    fn runtime_token(&self, port: u16) -> Result<RuntimeToken, HostError>;
    fn start_disk_monitor(&self, root: &Path, distro: &str) -> Result<(), HostError>;
    fn stop_disk_monitor(&self);
    fn vault_proof(&self, port: u16, session_id: &str) -> Result<(String, String), HostError>;
}

#[cfg(windows)]
static DISK_MONITOR: std::sync::OnceLock<std::sync::Mutex<Option<Child>>> =
    std::sync::OnceLock::new();

pub trait HolderProcess: Send + Sync {
    fn stop(&self);
}

pub struct WslHost<E: WslExecutor> {
    executor: Arc<E>,
    root: PathBuf,
    base_id: String,
    data_sha256: String,
    base_sha256: String,
    minimum_free_bytes: u64,
    holder: std::sync::Mutex<Vec<Box<dyn HolderProcess>>>,
}

impl<E: WslExecutor + 'static> WslHost<E> {
    pub fn new(
        executor: Arc<E>,
        root: PathBuf,
        base_id: String,
        data_sha256: String,
        base_sha256: String,
    ) -> Self {
        Self {
            executor,
            root,
            base_id,
            data_sha256,
            base_sha256,
            minimum_free_bytes: 15 * 1024 * 1024 * 1024,
            holder: Default::default(),
        }
    }

    /// The system this version of the app was built with.
    fn new_sys_name(&self) -> String {
        format!("{SYS_PREFIX}{}", self.base_id)
    }
    /// The system in use: the last one imported. An app update keeps it until the user updates the runtime.
    fn current_sys(&self) -> Result<Option<String>, HostError> {
        Ok(self
            .owned_records()?
            .into_iter()
            .rev()
            .find(|r| r.name.starts_with(SYS_PREFIX) && r.complete())
            .map(|r| r.name))
    }
    fn sys_name(&self) -> Result<String, HostError> {
        self.current_sys()?.ok_or_else(|| {
            HostError::Runtime("Floq has not been set up in WSL on this computer".into())
        })
    }
    pub fn update_available(&self) -> Result<bool, HostError> {
        Ok(self
            .current_sys()?
            .is_some_and(|name| name != self.new_sys_name()))
    }
    fn call(&self, args: &[&str], operation: &'static str) -> Result<Output, HostError> {
        self.call_timeout(args, CALL_TIMEOUT, operation)
    }

    fn call_timeout(
        &self,
        args: &[&str],
        timeout: Duration,
        operation: &'static str,
    ) -> Result<Output, HostError> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        self.executor.call(&args, timeout).and_then(|output| {
            if output.status.success() {
                Ok(output)
            } else {
                Err(HostError::CommandFailed {
                    operation,
                    code: output.status.code(),
                    detail: failure_detail(&output),
                })
            }
        })
    }

    fn call_stdin(
        &self,
        args: &[&str],
        stdin: &[u8],
        operation: &'static str,
    ) -> Result<Output, HostError> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        let output = self
            .executor
            .call_with_stdin(&args, stdin, LOADER_TIMEOUT)?;
        if output.status.success() {
            Ok(output)
        } else {
            Err(HostError::CommandFailed {
                operation,
                code: output.status.code(),
                detail: self.executor.redact(&failure_detail(&output)),
            })
        }
    }

    fn list(&self) -> Result<HashSet<String>, HostError> {
        // `--list --verbose` exits with an error when no distribution exists, as on a PC that never used WSL.
        let out = self.call(&["--list", "--quiet"], "list distributions")?;
        let text = decode_wsl_output(&out.stdout);
        Ok(parse_distribution_names(&text))
    }

    fn verify_owned(&self, record: &DistributionRecord) -> Result<(), HostError> {
        let known = read_records(&self.root)?;
        let Some(expected) = known.iter().find(|item| item.name == record.name) else {
            return Err(HostError::IdentityMismatch(record.name.clone()));
        };
        if expected.identity != record.identity
            || expected.install_path != record.install_path
            || record.install_path != self.root.join(&record.name)
            || !is_floq_name(&record.name)
        {
            return Err(HostError::IdentityMismatch(record.name.clone()));
        }
        if !self.list()?.contains(&record.name) {
            return Err(HostError::IdentityMismatch(record.name.clone()));
        }
        Ok(())
    }

    fn owned_records(&self) -> Result<Vec<DistributionRecord>, HostError> {
        read_records(&self.root)
    }

    /// Adds the record as the newest one.
    fn save_record(&self, name: &str, identity: String) -> Result<DistributionRecord, HostError> {
        let record = DistributionRecord {
            name: name.to_owned(),
            install_path: self.root.join(name),
            identity,
        };
        let mut records = self.owned_records()?;
        records.retain(|item| item.name != name);
        records.push(record.clone());
        write_records(&self.root, &records)?;
        Ok(record)
    }

    fn forget_record(&self, name: &str) -> Result<(), HostError> {
        let mut records = self.owned_records()?;
        records.retain(|item| item.name != name);
        write_records(&self.root, &records)
    }

    fn running(&self) -> HashSet<String> {
        // Fails when nothing runs on some WSL versions, so a failure means the same as an empty list.
        self.call(
            &["--list", "--running", "--quiet"],
            "list running distributions",
        )
        .map(|output| parse_running_names(&decode_wsl_output(&output.stdout)))
        .unwrap_or_default()
    }

    /// Deletes a distribution and its disk. The disk must be the one in Floq's own folder.
    fn unregister(&self, record: &DistributionRecord) -> Result<(), HostError> {
        self.verify_owned(record)?;
        if !record.install_path.join("ext4.vhdx").is_file() {
            return Err(HostError::IdentityMismatch(record.name.clone()));
        }
        self.call_timeout(
            &["--unregister", &record.name],
            SERVICE_TIMEOUT,
            "remove distribution",
        )?;
        self.forget_record(&record.name)?;
        let _ = fs::remove_dir(&record.install_path);
        Ok(())
    }

    fn needs_import(&self, name: &str) -> Result<bool, HostError> {
        let complete = self
            .owned_records()?
            .iter()
            .any(|r| r.name == name && r.complete());
        Ok(!complete || !self.list()?.contains(name))
    }

    /// Which archives `install` needs: (data, system).
    pub fn missing_archives(&self) -> Result<(bool, bool), HostError> {
        Ok((
            self.needs_import(WSL_NAME_DATA)?,
            self.needs_import(&self.new_sys_name())?,
        ))
    }

    fn import(&self, name: &str, archive: &Path, sha256: &str) -> Result<(), HostError> {
        if !self.needs_import(name)? {
            return Ok(());
        }
        let record = self.owned_records()?.into_iter().find(|r| r.name == name);
        if self.list()?.contains(name) {
            // Listed but not finished: only our own interrupted import may be replaced.
            let Some(record) = record else {
                return Err(HostError::IdentityMismatch(name.to_owned()));
            };
            self.unregister(&record)?;
        } else if record.is_some_and(|r| !r.complete()) {
            let _ = fs::remove_file(self.root.join(name).join("ext4.vhdx"));
        }
        if !sha256_file(archive)?.eq_ignore_ascii_case(sha256) {
            return Err(HostError::HashMismatch);
        }
        self.save_record(name, format!("{name}:{sha256}{IMPORTING}"))?;
        let archive = archive.to_string_lossy().into_owned();
        let path = self.root.join(name).to_string_lossy().into_owned();
        self.call_timeout(
            &["--import", name, &path, &archive, "--version", "2"],
            Duration::from_secs(45 * 60),
            "import",
        )?;
        self.save_record(name, format!("{name}:{sha256}"))?;
        Ok(())
    }

    /// Imports what is missing. The data distribution is kept when it exists, so an update keeps every project.
    pub fn install(&self, data_archive: &Path, base_archive: &Path) -> Result<(), HostError> {
        fs::create_dir_all(&self.root)?;
        self.import(WSL_NAME_DATA, data_archive, &self.data_sha256)?;
        self.import(&self.new_sys_name(), base_archive, &self.base_sha256)
    }

    /// Deletes systems an update replaced. They hold no user data.
    pub fn remove_old_systems(&self) -> Result<(), HostError> {
        let current = self.sys_name()?;
        let listed = self.list()?;
        for record in self.owned_records()? {
            if !record.name.starts_with(SYS_PREFIX) || record.name == current {
                continue;
            }
            if listed.contains(&record.name) {
                self.unregister(&record)?;
            } else {
                self.forget_record(&record.name)?;
            }
        }
        Ok(())
    }

    /// Removes Floq from WSL. Without `delete_data` the data distribution stays for a later setup.
    pub fn remove(&self, delete_data: bool) -> Result<(), HostError> {
        self.stop()?;
        let listed = self.list()?;
        for record in self.owned_records()? {
            if record.name == WSL_NAME_DATA && !delete_data {
                continue;
            }
            if listed.contains(&record.name) {
                self.unregister(&record)?;
            } else {
                self.forget_record(&record.name)?;
            }
        }
        Ok(())
    }

    /// Runs one command as root inside a distribution.
    fn inside(
        &self,
        distro: &str,
        command: &[&str],
        operation: &'static str,
    ) -> Result<Output, HostError> {
        let mut args = vec!["--distribution", distro, "--user", "root", "--exec"];
        args.extend_from_slice(command);
        self.call_timeout(&args, SERVICE_TIMEOUT, operation)
    }

    /// The memory database's address as Floq's system in WSL reaches it. None: it does not answer there.
    pub fn memory_url_inside(&self, typed: &str) -> Result<Option<String>, HostError> {
        let Ok(url) = memory_store::parse_url(typed) else {
            return Ok(None);
        };
        let sys = self.sys_name()?;
        let route = self.inside(
            &sys,
            &["ip", "-4", "route", "show", "default"],
            "find Windows from WSL",
        );
        let route = route
            .map(|output| decode_wsl_output(&output.stdout))
            .unwrap_or_default();
        let gateway = route
            .split_whitespace()
            .skip_while(|word| *word != "via")
            .nth(1);
        let port = url.port().unwrap_or(6379).to_string();
        for host in memory_store::wsl_hosts(&url, gateway) {
            // Host and port are arguments, never part of the script.
            let answers = self.inside(
                &sys,
                &[
                    "timeout",
                    "5",
                    "bash",
                    "-c",
                    "exec 3<>\"/dev/tcp/$0/$1\"",
                    &host,
                    &port,
                ],
                "reach the memory database",
            );
            if answers.is_ok() {
                let mut found = url.clone();
                if gateway == Some(host.as_str()) {
                    found
                        .set_host(Some(&host))
                        .map_err(|_| HostError::InvalidOutput("default route"))?;
                }
                return Ok(Some(found.to_string()));
            }
        }
        Ok(None)
    }

    /// WSL ends a distribution that no Windows program uses, together with the agents working in it.
    fn hold(&self, distro: &str) -> Result<(), HostError> {
        let holder = self.executor.spawn_holder(distro)?;
        self.holder
            .lock()
            .map_err(|_| HostError::Runtime("holder state is unavailable".into()))?
            .push(holder);
        Ok(())
    }

    /// The previous app can be gone with its holders ("End task" ends both) while the runtime still answers for some seconds.
    fn keep_held(&self, distro: &str) -> Result<(), HostError> {
        if self
            .inside(distro, &["pgrep", "-xf", HOLDER], "find holder")
            .is_ok()
        {
            return Ok(());
        }
        self.hold(distro)
    }

    fn stop_distribution(&self, record: &DistributionRecord) -> Result<(), HostError> {
        self.verify_owned(record)?;
        if record.name.starts_with(SYS_PREFIX) {
            self.inside(
                &record.name,
                &["systemctl", "stop", "floq-runtime.service"],
                "stop runtime",
            )?;
        }
        self.call(&["--terminate", &record.name], "terminate distribution")?;
        Ok(())
    }

    pub fn verified_health(&self) -> Result<Option<u16>, HostError> {
        let Some(port) = read_port(&self.root)? else {
            return Ok(None);
        };
        if self.executor.runtime_health(port)? {
            Ok(Some(port))
        } else {
            Ok(None)
        }
    }

    pub fn port(&self) -> Result<Option<u16>, HostError> {
        read_port(&self.root)
    }

    pub fn installed(&self) -> Result<bool, HostError> {
        Ok(self.current_sys()?.is_some())
    }

    pub fn vault_proof(&self, session_id: &str) -> Result<(String, String), HostError> {
        let port = read_port(&self.root)?
            .ok_or_else(|| HostError::Runtime("local runtime is not ready".into()))?;
        self.executor.vault_proof(port, session_id)
    }
}

/// The port this installation has, else the next free one, which it then keeps.
pub(super) fn choose_port(root: &Path) -> Result<u16, HostError> {
    if let Some(port) = read_port(root)? {
        // Windows may hold the port for a moment after the runtime in WSL stopped.
        for _ in 0..20 {
            if TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))).is_ok() {
                return Ok(port);
            }
            thread::sleep(Duration::from_millis(250));
        }
        return Err(HostError::PortUnavailable);
    }
    for port in FLOQ_PORT..FLOQ_PORT + 128 {
        if let Ok(listener) = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))) {
            drop(listener);
            write_port(root, port)?;
            return Ok(port);
        }
    }
    Err(HostError::PortUnavailable)
}

impl<E: WslExecutor + 'static> RuntimeHost for WslHost<E> {
    fn probe(&self) -> Result<Probe, HostError> {
        let status = self.executor.call(&["--status".into()], CALL_TIMEOUT);
        if let Ok(output) = &status
            && !output.status.success()
        {
            let detail = format!(
                "{}{}",
                decode_wsl_output(&output.stdout),
                decode_wsl_output(&output.stderr)
            );
            return Ok(Probe {
                state: classify_wsl_failure(&detail),
                wsl_version: None,
                distributions: vec![],
            });
        }
        if let Err(error) = status {
            return Ok(Probe {
                state: RuntimeState::Unhealthy {
                    detail: error.to_string(),
                },
                wsl_version: None,
                distributions: vec![],
            });
        }
        let version = self.executor.call(&["--version".into()], CALL_TIMEOUT);
        let version_text = version
            .map(|o| decode_wsl_output(&o.stdout))
            .unwrap_or_default();
        let parsed = parse_wsl_version(&version_text);
        let Some((major, minor, patch)) = parsed else {
            return Ok(Probe {
                state: RuntimeState::WslTooOld {
                    found: "unknown".into(),
                },
                wsl_version: None,
                distributions: vec![],
            });
        };
        let version_string = format!("{major}.{minor}.{patch}");
        if (major, minor, patch) < (2, 5, 0) {
            return Ok(Probe {
                state: RuntimeState::WslTooOld {
                    found: version_string.clone(),
                },
                wsl_version: Some(version_string),
                distributions: vec![],
            });
        }
        let names = self.list()?;
        let distributions: Vec<_> = self
            .owned_records()?
            .into_iter()
            .filter(|r| r.complete() && names.contains(&r.name))
            .collect();
        let sys = self.current_sys()?;
        let imported = |name: &str| distributions.iter().any(|r| r.name == name);
        let Some(sys) = sys.filter(|sys| imported(sys) && imported(WSL_NAME_DATA)) else {
            let free = self.executor.free_bytes(&self.root)?;
            return Ok(Probe {
                state: if free < self.minimum_free_bytes {
                    RuntimeState::LowDisk { free_bytes: free }
                } else {
                    RuntimeState::NotImported
                },
                wsl_version: Some(version_string),
                distributions,
            });
        };
        if !self.executor.localhost_forwarding_enabled()? {
            return Ok(Probe {
                state: RuntimeState::LocalhostForwardingDisabled,
                wsl_version: Some(version_string),
                distributions,
            });
        }
        let running = self.running();
        let state = if running.contains(WSL_NAME_DATA) && running.contains(&sys) {
            RuntimeState::Ready
        } else {
            RuntimeState::Stopped
        };
        Ok(Probe {
            state,
            wsl_version: Some(version_string),
            distributions,
        })
    }

    fn start(&self) -> Result<HostStatus, HostError> {
        let probe = self.probe()?;
        match &probe.state {
            RuntimeState::Ready | RuntimeState::Stopped => {}
            RuntimeState::LocalhostForwardingDisabled => {
                return Err(HostError::Runtime(
                    "Your .wslconfig file turns off localhostForwarding, which Floq needs. Remove that line, run wsl --shutdown and try again".into(),
                ));
            }
            _ => {
                return Err(HostError::Runtime(
                    "Floq has not been set up in WSL on this computer".into(),
                ));
            }
        }
        let sys = self.sys_name()?;
        if let Some(port) = self.verified_health()? {
            for distro in [WSL_NAME_DATA, sys.as_str()] {
                self.keep_held(distro)?;
            }
            self.executor.start_disk_monitor(&self.root, &sys)?;
            return Ok(HostStatus {
                probe,
                port,
                healthy: true,
            });
        }
        let running = self.running();
        for record in &probe.distributions {
            self.verify_owned(record)?;
            // Two systems must never work on the same data.
            if record.name.starts_with(SYS_PREFIX)
                && record.name != sys
                && running.contains(&record.name)
            {
                self.stop_distribution(record)?;
            }
        }
        if running.contains(&sys) {
            self.inside(
                &sys,
                &["systemctl", "stop", "floq-runtime.service"],
                "stop runtime",
            )?;
        }
        let port = choose_port(&self.root)?;
        for distro in [WSL_NAME_DATA, sys.as_str()] {
            self.hold(distro)?;
        }
        self.inside(
            &sys,
            &["systemctl", "stop", "floq-runtime.service"],
            "stop runtime before repairing data mount",
        )?;
        self.inside(
            &sys,
            &["systemctl", "restart", "floq-data.service"],
            "refresh data mount",
        )?;
        self.inside(
            &sys,
            &[
                "systemctl",
                "start",
                "floq-postgres.service",
                "floq-storage.target",
            ],
            "start storage services",
        )?;
        let host_free = self.executor.free_bytes(&self.root)?;
        self.inside(
            &sys,
            &["floq-storage", "host-space", &host_free.to_string()],
            "report host disk space",
        )?;
        let typed = self.executor.memory_url();
        // A database that does not answer now never keeps Floq from starting: memory shows as offline.
        let memory_url = self.memory_url_inside(&typed)?.unwrap_or(typed);
        let loader_input = self.executor.loader_input(port, &memory_url);
        self.call_stdin(
            &[
                "--distribution",
                &sys,
                "--user",
                "root",
                "--exec",
                "floq-secrets",
            ],
            &loader_input,
            "start runtime",
        )?;
        let until = Instant::now() + HEALTH_TIMEOUT;
        while Instant::now() < until {
            if self.executor.runtime_health(port)? {
                self.executor.start_disk_monitor(&self.root, &sys)?;
                return Ok(HostStatus {
                    probe: Probe {
                        state: RuntimeState::Ready,
                        ..probe
                    },
                    port,
                    healthy: true,
                });
            }
            thread::sleep(Duration::from_millis(250));
        }
        Err(HostError::HealthTimeout)
    }

    fn stop(&self) -> Result<(), HostError> {
        self.executor.stop_disk_monitor();
        let running = self.running();
        let mut records = self.owned_records()?;
        // Systems first: they use the data distribution. One that does not run would only be booted to be stopped.
        records.sort_by_key(|record| record.name == WSL_NAME_DATA);
        for record in records.iter().filter(|r| running.contains(&r.name)) {
            self.stop_distribution(record)?;
        }
        let mut holders = self
            .holder
            .lock()
            .map_err(|_| HostError::Runtime("holder state is unavailable".into()))?;
        for holder in holders.drain(..) {
            holder.stop();
        }
        Ok(())
    }

    fn logs(&self, max_lines: usize) -> Result<String, HostError> {
        let sys = self.sys_name()?;
        // Reading would boot a stopped system.
        if !self.running().contains(&sys) {
            return Ok(String::new());
        }
        let record = self
            .owned_records()?
            .into_iter()
            .find(|r| r.name == sys)
            .ok_or(HostError::IdentityMismatch(sys))?;
        self.verify_owned(&record)?;
        let output = self.call(
            &[
                "--distribution",
                &record.name,
                "--user",
                "root",
                "--exec",
                "journalctl",
                "-u",
                "floq-runtime",
                "--no-pager",
                "-n",
                &max_lines.to_string(),
            ],
            "read logs",
        )?;
        Ok(self.executor.redact(&decode_wsl_output(&output.stdout)))
    }

    fn app_token(&self) -> Result<RuntimeToken, HostError> {
        let port = read_port(&self.root)?
            .ok_or_else(|| HostError::Runtime("runtime port is not configured".into()))?;
        self.executor.runtime_token(port)
    }
}

fn localhost_forwarding_from_config(content: &str) -> bool {
    let mut in_wsl2 = false;
    for line in content.lines().map(str::trim) {
        if line.starts_with('[') && line.ends_with(']') {
            in_wsl2 = line.eq_ignore_ascii_case("[wsl2]");
            continue;
        }
        if in_wsl2
            && let Some((key, value)) = line.split_once('=')
            && key.trim().eq_ignore_ascii_case("localhostForwarding")
        {
            return !value.trim().eq_ignore_ascii_case("false");
        }
    }
    true
}

fn classify_wsl_failure(detail: &str) -> RuntimeState {
    let lower = detail.to_ascii_lowercase();
    if lower.contains("0x80370102") {
        RuntimeState::VirtualizationUnavailable
    } else if lower.contains("0x800704ec")
        || lower.contains("0x80070005")
        || lower.contains("access is denied")
    {
        RuntimeState::PolicyBlocked
    } else if lower.contains("0x8007019e")
        || lower.contains("not installed")
        || lower.contains("not recognized")
    {
        RuntimeState::WslNotInstalled
    } else if lower.contains("0x8") {
        RuntimeState::PolicyBlocked
    } else {
        // The message is translated, so without an error code the likeliest cause is the common one.
        RuntimeState::WslNotInstalled
    }
}

fn parse_wsl_version(text: &str) -> Option<(u32, u32, u32)> {
    // WSL --version is positional; ignore localized labels and an optional fourth component.
    text.lines().find_map(|line| {
        line.split(|c: char| !c.is_ascii_digit() && c != '.')
            .find_map(|part| {
                let pieces: Vec<_> = part.split('.').collect();
                if !(3..=4).contains(&pieces.len()) {
                    return None;
                }
                let major = pieces[0].parse().ok()?;
                let minor = pieces[1].parse().ok()?;
                let patch = pieces[2].parse().ok()?;
                pieces
                    .get(3)
                    .is_none_or(|revision| revision.parse::<u32>().is_ok())
                    .then_some((major, minor, patch))
            })
    })
}
fn parse_distribution_names(text: &str) -> HashSet<String> {
    text.lines()
        .filter_map(|line| {
            let cleaned = line.trim().trim_start_matches('*').trim();
            cleaned
                .split_whitespace()
                .next()
                .filter(|s| s.starts_with("floq-"))
                .map(str::to_owned)
        })
        .collect()
}
fn parse_running_names(text: &str) -> HashSet<String> {
    text.lines()
        .map(str::trim)
        .filter(|s| s.starts_with("floq-"))
        .map(str::to_owned)
        .collect()
}
fn is_floq_name(name: &str) -> bool {
    name == WSL_NAME_DATA
        || name
            .strip_prefix(SYS_PREFIX)
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric()))
}
fn decode_wsl_output(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xff, 0xfe])
        || (bytes.len() > 1
            && bytes.iter().step_by(2).filter(|b| **b == 0).count() > bytes.len() / 8)
    {
        let start = if bytes.starts_with(&[0xff, 0xfe]) {
            2
        } else {
            0
        };
        let words: Vec<u16> = bytes[start..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| u16::from_le_bytes(*b))
            .collect();
        String::from_utf16_lossy(&words)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}
/// wsl.exe writes its own errors to standard output, programs inside write theirs to standard error.
fn failure_detail(output: &Output) -> String {
    let text = format!(
        "{} {}",
        decode_wsl_output(&output.stderr),
        decode_wsl_output(&output.stdout)
    );
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    text.chars().take(600).collect()
}
fn read_records(root: &Path) -> Result<Vec<DistributionRecord>, HostError> {
    let path = root.join("wsl-distributions.json");
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| HostError::InvalidOutput("distribution records")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.into()),
    }
}
fn write_records(root: &Path, records: &[DistributionRecord]) -> Result<(), HostError> {
    let path = root.join("wsl-distributions.json");
    let temp = root.join("wsl-distributions.json.tmp");
    fs::write(
        &temp,
        serde_json::to_vec(records)
            .map_err(|_| HostError::InvalidOutput("distribution records"))?,
    )?;
    fs::rename(temp, path)?;
    Ok(())
}
fn write_port(root: &Path, port: u16) -> Result<(), HostError> {
    let path = root.join("runtime-port");
    let temp = root.join("runtime-port.tmp");
    fs::write(&temp, port.to_string())?;
    fs::rename(temp, path)?;
    Ok(())
}
pub(super) fn read_port(root: &Path) -> Result<Option<u16>, HostError> {
    let path = root.join("runtime-port");
    match fs::read_to_string(path) {
        Ok(s) => Ok(s.trim().parse().ok()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
pub(super) fn sha256_file(path: &Path) -> Result<String, HostError> {
    use sha2::{Digest, Sha256};
    let mut file = fs::File::open(path)?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    loop {
        let count = std::io::Read::read(&mut file, &mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn run_bounded(
    command: &mut Command,
    timeout: Duration,
    operation: &'static str,
) -> Result<Output, HostError> {
    command.stdin(Stdio::null());
    collect(command, None, timeout, operation)
}
fn run_bounded_with_input(
    command: &mut Command,
    stdin: &[u8],
    timeout: Duration,
    operation: &'static str,
) -> Result<Output, HostError> {
    command.stdin(Stdio::piped());
    collect(command, Some(stdin), timeout, operation)
}
fn collect(
    command: &mut Command,
    stdin: Option<&[u8]>,
    timeout: Duration,
    operation: &'static str,
) -> Result<Output, HostError> {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    // Read while it runs: a full pipe (long logs) would block the program until the timeout.
    let stdout = read_in_background(child.stdout.take());
    let stderr = read_in_background(child.stderr.take());
    if let Some(input) = stdin
        && let Some(mut pipe) = child.stdin.take()
    {
        pipe.write_all(input)?;
    }
    let status = wait_child(&mut child, timeout, operation)?;
    Ok(Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}
fn read_in_background<R: io::Read + Send + 'static>(
    pipe: Option<R>,
) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut bytes);
        }
        bytes
    })
}

fn http_request(
    port: u16,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
) -> Result<Vec<u8>, HostError> {
    http_request_authorized(port, method, path, body, None)
}

fn http_request_authorized(
    port: u16,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
    bearer: Option<&str>,
) -> Result<Vec<u8>, HostError> {
    let (status, body) = http_send(port, method, path, body, bearer)?;
    if !(200..300).contains(&status) {
        return Err(HostError::Runtime(format!(
            "Local runtime returned HTTP {status}"
        )));
    }
    Ok(body)
}

/// One request to a runtime on this computer: its status and body, whatever the status is.
pub(super) fn http_send(
    port: u16,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
    bearer: Option<&str>,
) -> Result<(u16, Vec<u8>), HostError> {
    use std::io::{Read, Write};
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = std::net::TcpStream::connect_timeout(&address, Duration::from_secs(5))?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let body = body.unwrap_or_default();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Type: application/json\r\n{}Content-Length: {}\r\n\r\n",
        bearer
            .map(|token| format!("Authorization: Bearer {token}\r\n"))
            .unwrap_or_default(),
        body.len()
    );
    stream.write_all(request.as_bytes())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    let mut raw = Vec::new();
    stream.take(64 * 1024).read_to_end(&mut raw)?;
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or(HostError::InvalidOutput("HTTP response"))?;
    let headers =
        std::str::from_utf8(&raw[..split]).map_err(|_| HostError::InvalidOutput("HTTP headers"))?;
    let status = headers
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or(HostError::InvalidOutput("HTTP status"))?;
    let raw_body = &raw[split + 4..];
    if headers.lines().any(|line| {
        line.to_ascii_lowercase().starts_with("transfer-encoding:")
            && line.to_ascii_lowercase().contains("chunked")
    }) {
        Ok((status, decode_chunked(raw_body)?))
    } else {
        Ok((status, raw_body.to_vec()))
    }
}

fn decode_chunked(mut input: &[u8]) -> Result<Vec<u8>, HostError> {
    let mut output = Vec::new();
    loop {
        let line_end = input
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or(HostError::InvalidOutput("chunk header"))?;
        let size_text = std::str::from_utf8(&input[..line_end])
            .map_err(|_| HostError::InvalidOutput("chunk header"))?
            .split(';')
            .next()
            .unwrap_or("");
        let size = usize::from_str_radix(size_text.trim(), 16)
            .map_err(|_| HostError::InvalidOutput("chunk length"))?;
        input = &input[line_end + 2..];
        if size == 0 {
            return Ok(output);
        }
        if input.len() < size + 2 || &input[size..size + 2] != b"\r\n" {
            return Err(HostError::InvalidOutput("chunk body"));
        }
        output.extend_from_slice(&input[..size]);
        input = &input[size + 2..];
    }
}

fn constant_time_hex_eq(left: &str, right: &str) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.bytes()
        .zip(right.bytes())
        .fold(0u8, |diff, (a, b)| diff | (a ^ b))
        == 0
}

#[cfg(windows)]
pub(super) fn free_bytes(path: &Path) -> Result<u64, HostError> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let existing = if path.exists() {
        path
    } else {
        path.parent().unwrap_or(path)
    };
    let wide: Vec<u16> = existing.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0u64;
    unsafe {
        GetDiskFreeSpaceExW(
            windows::core::PCWSTR(wide.as_ptr()),
            Some(&mut available),
            None,
            None,
        )
    }
    .map_err(|e| HostError::Runtime(e.to_string()))?;
    Ok(available)
}
/// Whether the runtime that holds this secret answers on the port: another program there cannot sign the nonce.
pub(super) fn runtime_health(secret: &str, port: u16) -> Result<bool, HostError> {
    let nonce = super::docker::random_hex_32().map_err(HostError::Runtime)?;
    let body = match http_request(port, "GET", &format!("/healthz?nonce={nonce}"), None) {
        Ok(body) => body,
        Err(_) => return Ok(false),
    };
    let value: serde_json::Value =
        serde_json::from_slice(&body).map_err(|_| HostError::InvalidOutput("health proof"))?;
    let Some(proof) = value.get("proof").and_then(serde_json::Value::as_str) else {
        return Ok(false);
    };
    let expected =
        super::secrets::local_proof(secret, "floq-health-v1", &[&nonce])
            .map_err(HostError::Runtime)?;
    Ok(constant_time_hex_eq(proof, &expected))
}
/// Signs in as the only user of a runtime on this computer.
pub(super) fn runtime_token(secret: &str, port: u16) -> Result<RuntimeToken, HostError> {
    use serde_json::json;
    let health_nonce = super::docker::random_hex_32().map_err(HostError::Runtime)?;
    let health: serde_json::Value = serde_json::from_slice(&http_request(
        port,
        "GET",
        &format!("/healthz?nonce={health_nonce}"),
        None,
    )?)
    .map_err(|_| HostError::InvalidOutput("health response"))?;
    let expected_health = super::secrets::local_proof(
        secret,
        "floq-health-v1",
        &[&health_nonce],
    )
    .map_err(HostError::Runtime)?;
    if !health
        .get("proof")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|proof| constant_time_hex_eq(proof, &expected_health))
    {
        return Err(HostError::Runtime(
            "Local runtime identity check failed".into(),
        ));
    }
    let challenge: serde_json::Value =
        serde_json::from_slice(&http_request(port, "GET", "/v1/local/challenge", None)?)
            .map_err(|_| HostError::InvalidOutput("session challenge"))?;
    let nonce = challenge
        .get("nonce")
        .and_then(serde_json::Value::as_str)
        .ok_or(HostError::InvalidOutput("session challenge"))?;
    let proof =
        super::secrets::local_proof(secret, "floq-session-v1", &[nonce])
            .map_err(HostError::Runtime)?;
    let body = serde_json::to_vec(&json!({"nonce": nonce, "proof": proof}))
        .map_err(|_| HostError::InvalidOutput("session request"))?;
    let response: serde_json::Value = serde_json::from_slice(&http_request(
        port,
        "POST",
        "/v1/local/session",
        Some(&body),
    )?)
    .map_err(|_| HostError::InvalidOutput("session response"))?;
    let token = response
        .get("token")
        .and_then(serde_json::Value::as_str)
        .ok_or(HostError::InvalidOutput("session token"))?
        .to_owned();
    let expires_at = response
        .get("expiresAt")
        .and_then(serde_json::Value::as_str)
        .ok_or(HostError::InvalidOutput("session expiry"))?
        .to_owned();
    let session_id = response
        .get("sessionId")
        .and_then(serde_json::Value::as_str)
        .ok_or(HostError::InvalidOutput("session id"))?
        .to_owned();
    Ok(RuntimeToken {
        token,
        expires_at,
        session_id,
    })
}
pub(super) fn vault_proof(secret: &str, port: u16, session_id: &str) -> Result<(String, String), HostError> {
    let challenge: serde_json::Value =
        serde_json::from_slice(&http_request(port, "GET", "/v1/local/challenge", None)?)
            .map_err(|_| HostError::InvalidOutput("vault challenge"))?;
    let nonce = challenge
        .get("nonce")
        .and_then(serde_json::Value::as_str)
        .ok_or(HostError::InvalidOutput("vault challenge"))?
        .to_owned();
    let proof = super::secrets::local_proof(
        secret,
        "floq-vault-v1",
        &[&nonce, session_id],
    )
    .map_err(HostError::Runtime)?;
    Ok((nonce, proof))
}

fn wait_child(
    child: &mut Child,
    timeout: Duration,
    operation: &'static str,
) -> Result<ExitStatus, HostError> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(HostError::CommandTimeout(operation));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(windows)]
pub struct SystemWslExecutor {
    wsl: PathBuf,
    secrets: super::secrets::RuntimeSecrets,
}
#[cfg(windows)]
impl SystemWslExecutor {
    pub fn new(secrets: super::secrets::RuntimeSecrets) -> Result<Self, HostError> {
        let root = std::env::var_os("SystemRoot").ok_or(HostError::InvalidOutput("SystemRoot"))?;
        Ok(Self {
            wsl: PathBuf::from(root).join("System32/wsl.exe"),
            secrets,
        })
    }
}
#[cfg(windows)]
impl WslExecutor for SystemWslExecutor {
    fn call(&self, args: &[OsString], timeout: Duration) -> Result<Output, HostError> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new(&self.wsl);
        cmd.creation_flags(CREATE_NO_WINDOW)
            .env_clear()
            .env(
                "SystemRoot",
                std::env::var_os("SystemRoot").unwrap_or_default(),
            )
            .env("WSL_UTF8", "1")
            .args(args);
        run_bounded(&mut cmd, timeout, "wsl.exe")
    }
    fn call_with_stdin(
        &self,
        args: &[OsString],
        stdin: &[u8],
        timeout: Duration,
    ) -> Result<Output, HostError> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new(&self.wsl);
        cmd.creation_flags(CREATE_NO_WINDOW)
            .env_clear()
            .env(
                "SystemRoot",
                std::env::var_os("SystemRoot").unwrap_or_default(),
            )
            .env("WSL_UTF8", "1")
            .args(args);
        run_bounded_with_input(&mut cmd, stdin, timeout, "wsl.exe secret loader")
    }
    fn loader_input(&self, port: u16, memory_url: &str) -> Zeroizing<Vec<u8>> {
        self.secrets.loader_input(port, memory_url)
    }
    fn memory_url(&self) -> String {
        self.secrets.memory_url.clone()
    }
    fn redact(&self, text: &str) -> String {
        [
            self.secrets.better_auth_secret.as_str(),
            self.secrets.encryption_key.as_str(),
            self.secrets.local_secret.as_str(),
            self.secrets.memory_url.as_str(),
        ]
        .into_iter()
        .filter(|secret| !secret.is_empty())
        .fold(text.to_owned(), |text, secret| {
            text.replace(secret, "[redacted]")
        })
    }
    fn spawn_holder(&self, distro: &str) -> Result<Box<dyn HolderProcess>, HostError> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let child = Command::new(&self.wsl)
            .creation_flags(CREATE_NO_WINDOW)
            .env("WSL_UTF8", "1")
            .args([
                "--distribution",
                distro,
                "--cd",
                "/",
                "--user",
                "root",
                "--exec",
            ])
            .args(HOLDER.split(' '))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Box::new(SystemHolder(std::sync::Mutex::new(Some(child)))))
    }
    fn localhost_forwarding_enabled(&self) -> Result<bool, HostError> {
        let profile =
            std::env::var_os("USERPROFILE").ok_or(HostError::InvalidOutput("USERPROFILE"))?;
        let config = PathBuf::from(profile).join(".wslconfig");
        let content = match fs::read_to_string(config) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(true),
            Err(e) => return Err(e.into()),
        };
        Ok(localhost_forwarding_from_config(&content))
    }
    fn free_bytes(&self, path: &Path) -> Result<u64, HostError> {
        free_bytes(path)
    }
    fn runtime_health(&self, port: u16) -> Result<bool, HostError> {
        runtime_health(&self.secrets.local_secret, port)
    }
    fn runtime_token(&self, port: u16) -> Result<RuntimeToken, HostError> {
        runtime_token(&self.secrets.local_secret, port)
    }
    fn vault_proof(&self, port: u16, session_id: &str) -> Result<(String, String), HostError> {
        vault_proof(&self.secrets.local_secret, port, session_id)
    }
    fn start_disk_monitor(&self, root: &Path, distro: &str) -> Result<(), HostError> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let state = DISK_MONITOR.get_or_init(|| std::sync::Mutex::new(None));
        let mut guard = state
            .lock()
            .map_err(|_| HostError::Runtime("disk monitor state is unavailable".into()))?;
        if let Some(child) = guard.as_mut() {
            if child.try_wait()?.is_none() {
                return Ok(());
            }
            *guard = None;
        }
        let executable = std::env::current_exe()?;
        let child = Command::new(executable)
            .creation_flags(CREATE_NO_WINDOW)
            .arg("--floq-local-disk-monitor")
            .arg(root)
            .arg(distro)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        *guard = Some(child);
        Ok(())
    }
    fn stop_disk_monitor(&self) {
        if let Some(state) = DISK_MONITOR.get()
            && let Ok(mut guard) = state.lock()
            && let Some(mut child) = guard.take()
        {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(windows)]
pub fn disk_monitor_arguments() -> Option<(PathBuf, String)> {
    let mut args = std::env::args_os().skip(1);
    if args.next()?.to_string_lossy() != "--floq-local-disk-monitor" {
        return None;
    }
    Some((
        PathBuf::from(args.next()?),
        args.next()?.to_string_lossy().into_owned(),
    ))
}

#[cfg(windows)]
pub fn run_disk_monitor_process(root: &Path, distro: &str) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Some(system_root) = std::env::var_os("SystemRoot") else {
        return;
    };
    let Some(base_id) = distro.strip_prefix("floq-sys-") else {
        return;
    };
    let Ok(records) = read_records(root) else {
        return;
    };
    let sys_name = format!("floq-sys-{base_id}");
    if ![sys_name.as_str(), WSL_NAME_DATA].into_iter().all(|name| {
        records.iter().any(|record| {
            record.name == name
                && record.install_path == root.join(name)
                && record.identity.starts_with(&format!("{name}:"))
        })
    }) {
        return;
    }
    let Ok(secrets) = super::secrets::load_existing_windows(&root.join("secrets.bin")) else {
        return;
    };
    let wsl = PathBuf::from(system_root).join("System32/wsl.exe");
    let executor = SystemWslExecutor {
        wsl: wsl.clone(),
        secrets,
    };
    // One monitor per computer: a later start of the app finds the one that is already here.
    // After an update the previous one leaves within a minute.
    let lock = || {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .share_mode(0)
            .open(root.join("monitor.lock"))
            .ok()
    };
    let Some(_only) = (0..10).find_map(|attempt| {
        if attempt > 0 {
            thread::sleep(Duration::from_secs(10));
        }
        lock()
    }) else {
        return;
    };
    let mut unused_checks = 0;
    loop {
        thread::sleep(Duration::from_secs(60));
        // Asking a stopped distribution anything would boot it.
        let listed = executor.call(
            &["--list".into(), "--running".into(), "--quiet".into()],
            CALL_TIMEOUT,
        );
        if !listed.is_ok_and(|output| {
            parse_running_names(&decode_wsl_output(&output.stdout)).contains(distro)
        }) {
            return;
        }
        let mut active = Command::new(&wsl);
        active
            .creation_flags(CREATE_NO_WINDOW)
            .env_clear()
            .env(
                "SystemRoot",
                std::env::var_os("SystemRoot").unwrap_or_default(),
            )
            .args([
                "--distribution",
                distro,
                "--user",
                "root",
                "--exec",
                "systemctl",
                "is-active",
                "--quiet",
                "floq-runtime.service",
            ]);
        let Ok(output) = run_bounded(&mut active, CALL_TIMEOUT, "check runtime for disk monitor")
        else {
            return;
        };
        if !output.status.success() {
            return;
        }
        let port = match read_port(root) {
            Ok(Some(port)) => port,
            _ => continue,
        };
        // Unknown and failed answers deliberately keep the holder alive. Only an explicit "no agent works and no
        // app is connected", several times in a row, is permission to stop: the app may just be reconnecting.
        let unused = executor
            .runtime_token(port)
            .and_then(|token| {
                http_request_authorized(port, "GET", "/v1/working-agents", None, Some(&token.token))
            })
            .is_ok_and(|body| runtime_is_unused(&body));
        unused_checks = if unused { unused_checks + 1 } else { 0 };
        if unused_checks >= UNUSED_CHECKS_BEFORE_STOP {
            let _ = executor.call(
                &[
                    "--distribution".into(),
                    sys_name.clone().into(),
                    "--user".into(),
                    "root".into(),
                    "--exec".into(),
                    "systemctl".into(),
                    "stop".into(),
                    "floq-runtime.service".into(),
                ],
                CALL_TIMEOUT,
            );
            for name in [sys_name.as_str(), WSL_NAME_DATA] {
                let _ = executor.call(
                    &["--terminate".into(), name.to_owned().into()],
                    CALL_TIMEOUT,
                );
            }
            return;
        }
        let Ok(free) = executor.free_bytes(root) else {
            continue;
        };
        let args: Vec<OsString> = [
            "--distribution",
            distro,
            "--user",
            "root",
            "--exec",
            "floq-storage",
            "host-space",
            &free.to_string(),
        ]
        .iter()
        .map(OsString::from)
        .collect();
        let _ = executor.call(&args, CALL_TIMEOUT);
    }
}

/// What keeps a distribution in use, as `pgrep -xf` finds it.
const HOLDER: &str = "/bin/sleep infinity";

/// One check a minute: the runtime stops after five minutes without the app and without working agents.
const UNUSED_CHECKS_BEFORE_STOP: u32 = 5;

fn runtime_is_unused(body: &[u8]) -> bool {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(body) else {
        return false;
    };
    ["working", "clients"]
        .iter()
        .all(|key| value.get(key).and_then(|count| count.as_u64()) == Some(0))
}

#[cfg(windows)]
struct SystemHolder(std::sync::Mutex<Option<Child>>);
#[cfg(windows)]
impl HolderProcess for SystemHolder {
    fn stop(&self) {
        if let Ok(mut child) = self.0.lock()
            && let Some(mut c) = child.take()
        {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decodes_utf16le_wsl_output() {
        assert_eq!(decode_wsl_output(&[0xff, 0xfe, b'f', 0, b'l', 0]), "fl");
    }
    #[test]
    fn classifies_wsl_setup_errors_by_codes_not_localized_messages() {
        assert_eq!(
            classify_wsl_failure("0x80370102"),
            RuntimeState::VirtualizationUnavailable
        );
        assert_eq!(
            classify_wsl_failure("0x800704ec"),
            RuntimeState::PolicyBlocked
        );
        assert_eq!(
            classify_wsl_failure("0x8007019e"),
            RuntimeState::WslNotInstalled
        );
    }

    #[test]
    fn detects_only_wsl2_localhost_forwarding_setting_without_editing_config() {
        assert!(localhost_forwarding_from_config("[wsl2]\nmemory=8GB\n"));
        assert!(!localhost_forwarding_from_config(
            "[wsl2]\nlocalhostForwarding=false\n"
        ));
        assert!(localhost_forwarding_from_config(
            "[experimental]\nlocalhostForwarding=false\n"
        ));
    }

    #[test]
    fn parses_versions_without_localized_labels() {
        assert_eq!(
            parse_wsl_version("WSL Version 2.5.11.0\nKernel version 6.6.87.2"),
            Some((2, 5, 11))
        );
    }
    #[test]
    fn localized_wsl_output_does_not_change_distribution_names() {
        assert!(parse_distribution_names("  NAME                   STATE           VERSION\n* floq-data              Running         2\n  Ubuntu                 Stopped         2").contains("floq-data"));
    }
    #[cfg(unix)]
    #[test]
    fn fake_wsl_process_supports_slow_success_hang_and_failure_with_timeouts() {
        let mut slow = Command::new("sh");
        slow.args(["-c", "sleep 0.05; printf '2.5.0\\n'"]);
        let output = run_bounded(&mut slow, Duration::from_secs(1), "fake wsl --version").unwrap();
        assert!(output.status.success());
        assert_eq!(
            parse_wsl_version(&decode_wsl_output(&output.stdout)),
            Some((2, 5, 0))
        );

        let mut hanging = Command::new("sh");
        hanging.args(["-c", "sleep 10"]);
        assert!(matches!(
            run_bounded(&mut hanging, Duration::from_millis(50), "fake wsl hang"),
            Err(HostError::CommandTimeout("fake wsl hang"))
        ));

        let mut failing = Command::new("sh");
        failing.args(["-c", "printf '0x80370102'; exit 1"]);
        let output = run_bounded(&mut failing, Duration::from_secs(1), "fake wsl failure").unwrap();
        assert!(!output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout), "0x80370102");
    }

    #[cfg(unix)]
    #[test]
    fn fake_wsl_process_can_return_utf16le_localized_output() {
        let mut command = Command::new("sh");
        command.args(["-c", "printf '\\377\\376\\052\\000\\040\\000\\146\\000\\154\\000\\157\\000\\161\\000\\055\\000\\144\\000\\141\\000\\164\\000\\141\\000'"]);
        let output =
            run_bounded(&mut command, Duration::from_secs(1), "fake localized wsl").unwrap();
        assert!(parse_distribution_names(&decode_wsl_output(&output.stdout)).contains("floq-data"));
    }

    fn output(code: i32, stdout: &str) -> Output {
        #[cfg(unix)]
        use std::os::unix::process::ExitStatusExt;
        #[cfg(windows)]
        use std::os::windows::process::ExitStatusExt;
        #[cfg(windows)]
        let status = std::process::ExitStatus::from_raw(code as u32);
        #[cfg(unix)]
        let status = std::process::ExitStatus::from_raw((code & 0xff) << 8);
        Output {
            status,
            stdout: stdout.as_bytes().to_vec(),
            stderr: vec![],
        }
    }

    /// Answers as WSL 3.0.5 does on a PC without any distribution.
    struct CleanPc(std::sync::Mutex<Vec<String>>);
    struct NoHolder;
    impl HolderProcess for NoHolder {
        fn stop(&self) {}
    }
    impl WslExecutor for CleanPc {
        fn call(&self, args: &[OsString], _: Duration) -> Result<Output, HostError> {
            let line = args
                .iter()
                .map(|arg| arg.to_string_lossy())
                .collect::<Vec<_>>()
                .join(" ");
            self.0.lock().unwrap().push(line.clone());
            Ok(match line.as_str() {
                "--status" => output(0, "Default Version: 2"),
                "--version" => output(0, "WSL version: 3.0.5.0"),
                "--list --verbose" => output(-1, "There are no installed distributions."),
                // Only the data system still has its holder.
                _ if line.ends_with("pgrep -xf /bin/sleep infinity") => {
                    output(i32::from(!line.contains(WSL_NAME_DATA)), "")
                }
                _ => output(0, ""),
            })
        }
        fn call_with_stdin(
            &self,
            _: &[OsString],
            _: &[u8],
            _: Duration,
        ) -> Result<Output, HostError> {
            unreachable!()
        }
        fn loader_input(&self, _: u16, _: &str) -> Zeroizing<Vec<u8>> {
            unreachable!()
        }
        fn redact(&self, text: &str) -> String {
            text.to_owned()
        }
        fn spawn_holder(&self, distro: &str) -> Result<Box<dyn HolderProcess>, HostError> {
            self.0.lock().unwrap().push(format!("holder {distro}"));
            Ok(Box::new(NoHolder))
        }
        fn localhost_forwarding_enabled(&self) -> Result<bool, HostError> {
            Ok(true)
        }
        fn free_bytes(&self, _: &Path) -> Result<u64, HostError> {
            Ok(u64::MAX)
        }
        fn runtime_health(&self, _: u16) -> Result<bool, HostError> {
            Ok(false)
        }
        fn runtime_token(&self, _: u16) -> Result<RuntimeToken, HostError> {
            unreachable!()
        }
        fn start_disk_monitor(&self, _: &Path, _: &str) -> Result<(), HostError> {
            unreachable!()
        }
        fn stop_disk_monitor(&self) {}
        fn vault_proof(&self, _: u16, _: &str) -> Result<(String, String), HostError> {
            unreachable!()
        }
    }

    #[test]
    fn a_pc_without_any_distribution_can_be_probed_and_set_up() {
        let root = std::env::temp_dir().join(format!("floq-clean-pc-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let archive = root.join("archive.tar.gz");
        fs::write(&archive, b"archive").unwrap();
        let sha = sha256_file(&archive).unwrap();
        let wsl = Arc::new(CleanPc(Default::default()));
        let host = WslHost::new(wsl.clone(), root.clone(), "abc".into(), sha.clone(), sha);
        let state = host.probe().map(|probe| probe.state);
        let installed = host.install(&archive, &archive);
        let calls = wsl.0.lock().unwrap().clone();
        let _ = fs::remove_dir_all(&root);
        assert_eq!(state.unwrap(), RuntimeState::NotImported);
        installed.unwrap();
        for name in ["--import floq-data ", "--import floq-sys-abc "] {
            assert!(calls.iter().any(|call| call.starts_with(name)), "{name}");
        }
    }

    #[test]
    fn a_running_system_that_lost_its_holder_gets_a_new_one() {
        let wsl = Arc::new(CleanPc(Default::default()));
        let [id, sha, data] = ["abc", "x", "x"].map(String::from);
        let host = WslHost::new(wsl.clone(), std::env::temp_dir(), id, data, sha);
        for distro in [WSL_NAME_DATA, "floq-sys-abc"] {
            host.keep_held(distro).unwrap();
        }
        let calls = wsl.0.lock().unwrap().clone();
        let held: Vec<_> = calls.iter().filter(|c| c.starts_with("holder")).collect();
        assert_eq!(
            held,
            ["holder floq-sys-abc"],
            "one that is held gets no second"
        );
    }

    #[test]
    fn never_accepts_non_floq_distributions() {
        assert!(!is_floq_name("Ubuntu"));
    }

    #[test]
    fn only_explicit_zeros_for_agents_and_clients_allow_idle_stop() {
        assert!(runtime_is_unused(br#"{"working":0,"clients":0}"#));
        assert!(!runtime_is_unused(br#"{"working":2,"clients":0}"#));
        assert!(!runtime_is_unused(br#"{"working":0,"clients":1}"#));
        assert!(!runtime_is_unused(br#"{"working":"unknown","clients":0}"#));
        assert!(!runtime_is_unused(br#"{"working":0}"#));
        assert!(!runtime_is_unused(b"not json"));
    }
}
