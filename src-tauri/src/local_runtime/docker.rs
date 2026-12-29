use super::memory_store::{self, MemoryStore};
use super::native;
use super::owner;
use super::wsl;
use serde::{Deserialize, Serialize};
use std::{
    env,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::mpsc,
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const COMPOSE: &str = include_str!("../../../runtime/docker-compose.local.yml");
const SECCOMP: &[u8] = include_bytes!("../../../runtime/seccomp-floq.json");
const URL: &str = "http://127.0.0.1:8787";
/// The published image this app installs: its own version, or the last one when its release built no image (build-windows.yml).
const IMAGE_VERSION: &str = match option_env!("FLOQ_DOCKER_VERSION") {
    Some(version) if !version.is_empty() => version,
    _ => env!("CARGO_PKG_VERSION"),
};
pub(super) const PORT: u16 = 8787;
const TAIL_LINES: usize = 200;

#[derive(Clone)]
enum PodmanEndpoint {
    Url(String),
    Connection(String),
}

#[derive(Clone)]
enum Engine {
    Docker {
        context: String,
        version: String,
    },
    Podman {
        endpoint: Option<PodmanEndpoint>,
        version: String,
    },
}

impl Engine {
    fn name(&self) -> &'static str {
        match self {
            Self::Docker { .. } => "Docker",
            Self::Podman { .. } => "Podman",
        }
    }
    fn version(&self) -> &str {
        match self {
            Self::Docker { version, .. } | Self::Podman { version, .. } => version,
        }
    }
    fn command(&self) -> Command {
        match self {
            Self::Docker { context, .. } => {
                let mut cmd = clean_command("docker");
                cmd.args(["--context", context]);
                cmd
            }
            Self::Podman { endpoint, .. } => {
                let mut cmd = clean_command("podman");
                match endpoint {
                    Some(PodmanEndpoint::Url(url)) => {
                        cmd.args(["--url", url]);
                    }
                    Some(PodmanEndpoint::Connection(name)) => {
                        cmd.args(["--connection", name]);
                    }
                    None => {}
                }
                cmd
            }
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalRuntimeStatus {
    pub(super) engine: Option<String>,
    pub(super) version: Option<String>,
    pub(super) installed: bool,
    pub(super) running: bool,
    pub healthy: bool,
    pub(super) url: String,
    pub(super) update_available: bool,
    /// The version an update of this engine brings.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) latest: Option<&'static str>,
    /// What setup can offer. Only while nothing is installed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) options: Option<SetupOptions>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupOptions {
    native: NativeOption,
    wsl: WslOption,
    docker: DockerOption,
    /// Floq was set up in Docker before: its projects are there.
    docker_data: bool,
    /// The user left the engine they had to choose another one.
    choosing: bool,
}

/// `state`: "ready", "stopped" (installed, but its engine does not answer) or "missing".
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerOption {
    state: &'static str,
    name: Option<String>,
    /// Floq can start it with `local_docker_open`.
    can_open: bool,
}

/// `state`: "ready", or why WSL cannot be used (RuntimeState in host.rs; "unsupported" when this build or system has no image).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WslOption {
    pub(super) state: &'static str,
    pub(super) version: Option<String>,
    pub(super) free_bytes: Option<u64>,
}

/// `state`: "ready", "gitMissing", "lowDisk" or "unsupported" (not on this system, or not in this build).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOption {
    pub(super) state: &'static str,
    pub(super) free_bytes: Option<u64>,
}

/// Where the runtime on this computer lives. Chosen at setup.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    /// Directly on Windows, without WSL, Docker or a sandbox.
    Native,
    Wsl,
    Docker,
}

fn backend(dir: &Path) -> Backend {
    match fs::read_to_string(dir.join("backend")) {
        Ok(text) if text.trim() == "native" => Backend::Native,
        Ok(text) if text.trim() == "wsl" => Backend::Wsl,
        _ => Backend::Docker,
    }
}

fn save_backend(dir: &Path, backend: Backend) -> Result<(), String> {
    let text = match backend {
        Backend::Native => "native",
        Backend::Wsl => "wsl",
        Backend::Docker => "docker",
    };
    fs::write(dir.join("backend"), text).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(dir.join(CHOOSING));
    Ok(())
}

/// While this file exists the app has no engine and setup asks for one. What the engines hold stays.
const CHOOSING: &str = "choosing";

fn is_choosing(dir: &Path) -> bool {
    dir.join(CHOOSING).exists()
}

pub(super) fn session(dir: &Path) -> Result<Option<owner::LocalRuntimeSession>, String> {
    match backend(dir) {
        Backend::Native => native::session().map(Some),
        Backend::Wsl => wsl::session().map(Some),
        Backend::Docker => owner::open_session(dir),
    }
}

pub(super) fn vault_proof(app: &AppHandle) -> Result<(String, String), String> {
    match backend(&local_dir(app)?) {
        Backend::Native => native::vault_proof(),
        _ => wsl::vault_proof(),
    }
}

/// The runtime this app opens, wherever it lives.
fn chosen_status(dir: &Path) -> Result<LocalRuntimeStatus, String> {
    let chosen = backend(dir);
    let choosing = is_choosing(dir);
    let mut found = match chosen {
        _ if choosing => LocalRuntimeStatus {
            url: URL.into(),
            ..Default::default()
        },
        Backend::Native => native::status()?,
        Backend::Wsl => wsl::status()?,
        Backend::Docker => status(dir),
    };
    // Also when Docker is closed under an installed runtime: the app then offers to open it.
    if !found.installed || (chosen == Backend::Docker && !found.running) {
        found.options = Some(SetupOptions {
            native: native::option(),
            wsl: wsl::option(),
            docker: docker_option(),
            docker_data: paths(dir).2.exists(),
            choosing,
        });
    }
    Ok(found)
}

pub(super) fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("This command is only available to the main window".into())
    }
}

pub(super) fn local_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("local-runtime");
    fs::create_dir_all(&path)
        .map_err(|e| format!("Could not create private runtime data directory: {e}"))?;
    set_private_permissions(&path)?;
    Ok(path)
}

#[cfg(unix)]
fn set_private_permissions(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
        .map_err(|e| format!("Could not secure runtime data directory: {e}"))
}

#[cfg(windows)]
fn set_private_permissions(path: &Path) -> Result<(), String> {
    let domain = env::var("USERDOMAIN")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| ".".into());
    let account = format!(
        "{}\\{}:(OI)(CI)F",
        domain,
        env::var("USERNAME").map_err(|_| "Could not identify the current Windows account")?
    );
    let output = hidden_command("icacls")
        .arg(path)
        .args(["/inheritance:r", "/grant:r"])
        .arg(account)
        .output()
        .map_err(|e| format!("Could not secure runtime data directory ACL: {e}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err("Could not restrict runtime data directory to this Windows account".into())
    }
}

#[cfg(not(any(unix, windows)))]
fn set_private_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(unix)]
fn set_private_file(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|e| format!("Could not secure runtime credentials: {e}"))
}
#[cfg(not(unix))]
fn set_private_file(_path: &Path) -> Result<(), String> {
    Ok(())
}

pub(super) fn random_hex_32() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    #[cfg(unix)]
    fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .map_err(|e| format!("Could not generate runtime credentials: {e}"))?;
    #[cfg(windows)]
    unsafe {
        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn SystemFunction036(buffer: *mut u8, length: u32) -> u8;
        }
        if SystemFunction036(bytes.as_mut_ptr(), bytes.len() as u32) == 0 {
            return Err("Could not generate runtime credentials".into());
        }
    }
    #[cfg(not(any(unix, windows)))]
    return Err("Secure random generation is unsupported on this platform".into());
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn is_local_engine_endpoint(endpoint: &str) -> bool {
    endpoint
        .strip_prefix("unix://")
        .is_some_and(|path| path.starts_with('/') && !path.starts_with("//"))
        || endpoint.starts_with("npipe:////./pipe/")
}

/// Every helper process (docker, icacls) runs without a console window: on Windows a plain spawn from the GUI app
/// flashes a cmd window each time, and the Runtime settings poll the engine status every few seconds.
fn hidden_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some(path) = search_path() {
        command.env("PATH", path);
    }
    command
}

fn clean_command(program: &str) -> Command {
    let mut command = hidden_command(program);
    command.env_clear();
    for key in [
        "PATH",
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "SystemRoot",
        // The Docker CLI finds its system-wide plugins (compose) through these on Windows.
        "ProgramFiles",
        "ProgramData",
        "TEMP",
        "TMP",
        "DOCKER_CONFIG",
        "XDG_RUNTIME_DIR",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "no_proxy",
    ] {
        if let Some(value) = env::var_os(key) {
            command.env(key, value);
        }
    }
    if let Some(path) = search_path() {
        command.env("PATH", path);
    }
    command
}

fn run(command: &mut Command, what: &str) -> Result<Output, String> {
    command
        .output()
        .map_err(|e| format!("Could not run {what}: {e}"))
}

/// Docker Desktop's program, when it is installed.
fn docker_desktop() -> Option<PathBuf> {
    #[cfg(windows)]
    let places = [
        ("ProgramFiles", "Docker/Docker/Docker Desktop.exe"),
        ("LOCALAPPDATA", "Programs/DockerDesktop/Docker Desktop.exe"),
    ]
    .into_iter()
    .filter_map(|(base, path)| env::var_os(base).map(|base| PathBuf::from(base).join(path)));
    #[cfg(target_os = "macos")]
    let places = [PathBuf::from("/Applications/Docker.app")].into_iter();
    #[cfg(not(any(windows, target_os = "macos")))]
    let places = std::iter::empty::<PathBuf>();
    places.into_iter().find(|path| path.exists())
}

/// PATH plus Docker Desktop's own tools: an app started before Docker was installed still has the old PATH.
fn search_path() -> Option<std::ffi::OsString> {
    let path = env::var_os("PATH")?;
    let tools = docker_desktop().and_then(|desktop| {
        #[cfg(windows)]
        let tools = desktop.parent()?.join("resources/bin");
        #[cfg(not(windows))]
        let tools = desktop.join("Contents/Resources/bin");
        tools.is_dir().then_some(tools)
    });
    env::join_paths(env::split_paths(&path).chain(tools)).ok()
}

/// The commands exist without the engine: only an answer from the engine itself means it runs.
fn engine_answers(engine: &Engine) -> bool {
    let mut cmd = engine.command();
    match engine {
        Engine::Docker { .. } => cmd.args(["version", "--format", "{{.Server.Version}}"]),
        Engine::Podman { .. } => cmd.args(["info", "--format", "{{.Host.Arch}}"]),
    };
    run(&mut cmd, "engine check").is_ok_and(|output| output.status.success())
}

fn docker_state(found: bool, answers: bool, desktop: bool) -> &'static str {
    match (found, answers, desktop) {
        (true, true, _) => "ready",
        (true, false, _) | (false, _, true) => "stopped",
        (false, _, false) => "missing",
    }
}

fn docker_option() -> DockerOption {
    let engine = find_engine();
    let desktop = docker_desktop().is_some();
    let state = docker_state(
        engine.is_some(),
        engine.as_ref().is_some_and(engine_answers),
        desktop,
    );
    DockerOption {
        state,
        name: engine.map(|e| format!("{} {}", e.name(), e.version())),
        can_open: state == "stopped" && desktop,
    }
}

/// Opens Docker Desktop. The app then asks for the status until the engine answers.
#[tauri::command]
pub async fn local_docker_open(window: WebviewWindow) -> Result<(), String> {
    main_only(&window)?;
    let desktop = docker_desktop().ok_or("Docker Desktop is not installed on this computer")?;
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("open");
        command.arg("-a").arg(desktop);
        command
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = Command::new(desktop);
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open Docker Desktop: {e}"))
}

fn docker_engine() -> Option<Engine> {
    let version_output = run(clean_command("docker").args(["--version"]), "Docker").ok()?;
    if !version_output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&version_output.stdout)
        .trim()
        .strip_prefix("Docker version ")?
        .split(',')
        .next()?
        .to_string();
    let context_output = hidden_command("docker")
        .args(["context", "show"])
        .output()
        .ok()?;
    if !context_output.status.success() {
        return None;
    }
    let context = String::from_utf8_lossy(&context_output.stdout)
        .trim()
        .to_string();
    if context.is_empty() {
        return None;
    }
    let inspect = hidden_command("docker")
        .args([
            "context",
            "inspect",
            &context,
            "--format",
            "{{.Endpoints.docker.Host}}",
        ])
        .output()
        .ok()?;
    if !inspect.status.success() {
        return None;
    }
    let endpoint = String::from_utf8_lossy(&inspect.stdout).trim().to_string();
    if !is_local_engine_endpoint(&endpoint) {
        return None;
    }
    if let Ok(host) = env::var("DOCKER_HOST") {
        if !is_local_engine_endpoint(&host) || host != endpoint {
            return None;
        }
    }
    if env::var_os("DOCKER_CONTEXT").is_some_and(|selected| selected.to_string_lossy() != context) {
        return None;
    }
    let mut compose_cmd = Engine::Docker {
        context: context.clone(),
        version: version.clone(),
    }
    .command();
    compose_cmd.args(["compose", "version", "--short"]);
    let compose = run(&mut compose_cmd, "Docker Compose").ok()?;
    if !compose.status.success() {
        return None;
    }
    Some(Engine::Docker { context, version })
}

fn is_loopback_service_url(value: &str, schemes: &[&str]) -> bool {
    let Ok(url) = reqwest::Url::parse(value) else {
        return false;
    };
    url.port().is_some()
        && schemes.contains(&url.scheme())
        && url.host_str().is_some_and(|host| {
            host.eq_ignore_ascii_case("localhost")
                || host
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        })
}

fn is_local_podman_tcp(value: &str) -> bool {
    is_loopback_service_url(value, &["tcp"])
}

fn is_local_podman_machine_ssh(value: &str, connection: &serde_json::Value) -> bool {
    connection.get("IsMachine").and_then(|v| v.as_bool()) == Some(true)
        && is_loopback_service_url(value, &["ssh"])
}

fn podman_engine() -> Option<Engine> {
    let version_output = run(clean_command("podman").args(["--version"]), "Podman").ok()?;
    if !version_output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&version_output.stdout)
        .trim()
        .strip_prefix("podman version ")?
        .to_string();
    let connections = run(
        clean_command("podman").args(["system", "connection", "list", "--format", "json"]),
        "Podman connection list",
    )
    .ok()?;
    if connections.status.success() {
        let parsed: serde_json::Value = serde_json::from_slice(&connections.stdout).ok()?;
        if let Some(rows) = parsed.as_array() {
            if let Some(default) = rows
                .iter()
                .find(|row| row.get("Default").and_then(|x| x.as_bool()) == Some(true))
            {
                let uri = default.get("URI").and_then(|x| x.as_str())?;
                let endpoint = if is_local_engine_endpoint(uri) || is_local_podman_tcp(uri) {
                    PodmanEndpoint::Url(uri.to_string())
                } else if is_local_podman_machine_ssh(uri, default) {
                    PodmanEndpoint::Connection(
                        default.get("Name").and_then(|x| x.as_str())?.to_string(),
                    )
                } else {
                    return None;
                };
                let mut compose_cmd = Engine::Podman {
                    endpoint: Some(endpoint.clone()),
                    version: version.clone(),
                }
                .command();
                compose_cmd.args(["compose", "version"]);
                let compose = run(&mut compose_cmd, "Podman Compose").ok()?;
                return compose.status.success().then_some(Engine::Podman {
                    endpoint: Some(endpoint),
                    version,
                });
            }
        }
    }
    let info = run(
        clean_command("podman").args(["info", "--format", "json"]),
        "Podman",
    )
    .ok()?;
    if !info.status.success() {
        return None;
    }
    let info: serde_json::Value = serde_json::from_slice(&info.stdout).ok()?;
    if info
        .pointer("/host/serviceIsRemote")
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
    {
        return None;
    }
    let mut compose = clean_command("podman");
    compose.args(["compose", "version"]);
    run(&mut compose, "Podman Compose")
        .ok()?
        .status
        .success()
        .then_some(Engine::Podman {
            endpoint: None,
            version,
        })
}

fn find_engine() -> Option<Engine> {
    docker_engine().or_else(podman_engine)
}

fn paths(dir: &Path) -> (PathBuf, PathBuf, PathBuf) {
    (
        dir.join("docker-compose.yml"),
        dir.join("seccomp-floq.json"),
        dir.join(".env"),
    )
}

/// The compose file belongs to the app version: setup and updates write the current one.
fn write_compose_files(dir: &Path) -> Result<(), String> {
    fs::write(dir.join("docker-compose.yml"), COMPOSE).map_err(|e| e.to_string())?;
    fs::write(dir.join("seccomp-floq.json"), SECCOMP).map_err(|e| e.to_string())
}

fn initialize(dir: &Path, name: Option<&str>, memory: Option<&MemoryStore>) -> Result<(), String> {
    let name = owner::display_name(name)?;
    // Before anything is written, so a wrong database address leaves setup where it was.
    let memory = memory.map(memory_env).transpose()?;
    write_compose_files(dir)?;
    let env_file = dir.join(".env");
    if !env_file.exists() {
        let contents = format!(
            "POSTGRES_PASSWORD={}\nBETTER_AUTH_SECRET={}\nFLOQ_ENCRYPTION_KEY={}\nFLOQ_VERSION={}\n{}={}\n{}={}\n",
            random_hex_32()?,
            random_hex_32()?,
            random_hex_32()?,
            IMAGE_VERSION,
            owner::PASSWORD_KEY,
            random_hex_32()?,
            owner::NAME_KEY,
            quote_env(&name)
        );
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&env_file)
            .map_err(|e| e.to_string())?;
        file.write_all(contents.as_bytes())
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        set_private_file(&env_file)?;
    } else {
        // A setup that failed under an older app keeps that version, whose image may not exist.
        update_version(dir)?;
        ensure_owner(dir)?;
    }
    if let Some(lines) = memory {
        write_env(
            dir,
            &lines.each_ref().map(|(key, value)| (*key, value.as_str())),
        )?;
    }
    Ok(())
}

fn compose_command(engine: &Engine, dir: &Path, args: &[&str]) -> Command {
    let (compose_file, _, env_file) = paths(dir);
    let mut cmd = engine.command();
    cmd.arg("compose");
    if matches!(engine, Engine::Docker { .. }) {
        cmd.args(["--progress", "plain"]);
    }
    cmd.args(["--project-directory"])
        .arg(dir)
        .arg("--env-file")
        .arg(env_file)
        .arg("-f")
        .arg(compose_file)
        .args(["-p", "floq-local"]);
    if runs_dragonfly(dir) {
        cmd.args(["--profile", "memory"]);
    }
    cmd.args(args);
    cmd
}

fn compose(engine: &Engine, dir: &Path, args: &[&str]) -> Result<Output, String> {
    let mut cmd = compose_command(engine, dir, args);
    let output = run(&mut cmd, &format!("{} Compose", engine.name()))?;
    if !output.status.success() {
        let secrets = read_secrets(dir);
        let refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
        let message = redact_logs(&String::from_utf8_lossy(&output.stderr), &refs);
        return Err(message
            .lines()
            .next()
            .unwrap_or("Container engine command failed")
            .to_string());
    }
    Ok(output)
}

fn compose_stream(
    engine: &Engine,
    dir: &Path,
    args: &[&str],
    app: &AppHandle,
) -> Result<(), String> {
    let mut command = compose_command(engine, dir, args);
    let output = run_stream(
        &mut command,
        app,
        dir,
        &format!("{} Compose", engine.name()),
    )?;
    if output.status.success() {
        Ok(())
    } else {
        let secrets = read_secrets(dir);
        let refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
        let message = redact_logs(&String::from_utf8_lossy(&output.stderr), &refs);
        Err(message
            .lines()
            .last()
            .filter(|line| !line.is_empty())
            .unwrap_or("Container engine command failed")
            .to_string())
    }
}

/// One line for a whole download, where Compose reports every layer of every image by itself.
#[derive(Default)]
struct PullProgress {
    /// Layer id: bytes here, bytes in all when known.
    layers: std::collections::HashMap<String, (f64, Option<f64>)>,
    shown: Option<u32>,
    unpacking: bool,
}

impl PullProgress {
    /// The line to show for a line of Compose's output. None: nothing new to say.
    fn line(&mut self, raw: &str) -> Option<String> {
        let mut words = raw.split_whitespace();
        let Some(id) = words
            .next()
            .filter(|id| id.len() == 12 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        else {
            return Some(raw.to_string());
        };
        match (words.next(), words.next()) {
            // Its size is only known once its own download starts.
            (Some("Pulling" | "Waiting"), _) => {
                self.layers.entry(id.to_string()).or_insert((0.0, None));
            }
            (Some("Downloading"), _) => {
                let (here, all) = raw.split_whitespace().last()?.split_once('/')?;
                self.layers
                    .insert(id.to_string(), (bytes(here)?, Some(bytes(all)?)));
            }
            (Some("Download" | "Pull"), Some("complete")) | (Some("Already"), _) => {
                let layer = self.layers.entry(id.to_string()).or_insert((0.0, None));
                layer.0 = *layer.1.get_or_insert(0.0);
            }
            _ => {}
        }
        let here: f64 = self.layers.values().map(|layer| layer.0).sum();
        let all: f64 = self.layers.values().filter_map(|layer| layer.1).sum();
        if all <= 0.0 {
            return None;
        }
        if here >= all {
            let waits = self.layers.values().any(|layer| layer.1.is_none());
            if waits || self.unpacking || !raw.contains("Extracting") {
                return None;
            }
            self.unpacking = true;
            return Some("Unpacking. This can take a few minutes.".into());
        }
        // Layers that start later make the whole larger, and the number then goes back: it stays true.
        let percent = (here / all * 100.0) as u32;
        if self.shown == Some(percent) {
            return None;
        }
        self.shown = Some(percent);
        Some(format!(
            "Downloading: {percent}% ({:.0} of {:.0} MB)",
            here / 1e6,
            all / 1e6
        ))
    }
}

/// "671.4MB" as Docker writes sizes.
fn bytes(text: &str) -> Option<f64> {
    let split = text.find(|c: char| c.is_ascii_alphabetic())?;
    let unit = match &text[split..] {
        "B" => 1.0,
        "kB" | "KB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        _ => return None,
    };
    text[..split].parse::<f64>().ok().map(|n| n * unit)
}

fn run_stream(
    command: &mut Command,
    app: &AppHandle,
    dir: &Path,
    what: &str,
) -> Result<Output, String> {
    use std::process::Stdio;
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run {what}: {e}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("Could not capture {what} output"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| format!("Could not capture {what} errors"))?;
    let (tx, rx) = mpsc::channel();
    fn forward_output<R: Read + Send + 'static>(
        reader: R,
        is_stderr: bool,
        tx: mpsc::Sender<(bool, Vec<u8>)>,
    ) {
        thread::spawn(move || {
            let mut reader = BufReader::new(reader);
            let mut line = Vec::new();
            loop {
                line.clear();
                match reader.read_until(b'\n', &mut line) {
                    Ok(0) | Err(_) => break,
                    _ => {
                        if tx.send((is_stderr, line.clone())).is_err() {
                            break;
                        }
                    }
                }
            }
        });
    }
    forward_output(stdout, false, tx.clone());
    forward_output(stderr, true, tx.clone());
    drop(tx);
    let secrets = read_secrets(dir);
    let refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
    let mut out = Vec::new();
    let mut err = Vec::new();
    let mut progress = PullProgress::default();
    for (is_stderr, line) in rx {
        if is_stderr {
            err.extend_from_slice(&line);
        } else {
            out.extend_from_slice(&line);
        }
        let safe = redact_logs(&String::from_utf8_lossy(&line), &refs);
        for segment in safe.lines() {
            if segment.trim().is_empty() {
                continue;
            }
            if let Some(text) = progress.line(segment.trim()) {
                emit(app, &text);
            }
        }
    }
    let status = child
        .wait()
        .map_err(|e| format!("Could not finish {what}: {e}"))?;
    Ok(Output {
        status,
        stdout: out,
        stderr: err,
    })
}

fn validate_compose(engine: &Engine, dir: &Path) -> Result<(), String> {
    compose(engine, dir, &["config", "--quiet"]).map(|_| ())
}

fn service_container(engine: &Engine, dir: &Path) -> Result<Option<String>, String> {
    let out = compose(engine, dir, &["ps", "-a", "-q", "runtime"])?;
    let id = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok((!id.is_empty()).then_some(id))
}

fn inspect_container(engine: &Engine, id: &str) -> Result<(bool, String, String, String), String> {
    let out = {
        let mut cmd = engine.command();
        cmd.args(["inspect", "--format", "{{.State.Running}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.Config.Image}}|{{with index .NetworkSettings.Ports \"8787/tcp\"}}{{range .}}{{.HostIp}}:{{.HostPort}}{{end}}{{end}}", id]);
        run(&mut cmd, "runtime container status")?
    };
    if !out.status.success() {
        return Err("Could not inspect the local runtime container".into());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut fields = text.trim().splitn(4, '|');
    let running = fields.next() == Some("true");
    let health = fields.next().unwrap_or_default().to_string();
    let image = fields.next().unwrap_or_default().to_string();
    let mapping = fields.next().unwrap_or_default().to_string();
    Ok((running, health, image, mapping))
}

fn image_version(image: &str) -> Option<String> {
    let tag = image.rsplit_once(':')?.1;
    let version = tag.strip_prefix('v').unwrap_or(tag);
    valid_semver(version).then(|| version.to_string())
}

fn valid_semver(value: &str) -> bool {
    let core = value.split(['-', '+']).next().unwrap_or_default();
    let parts: Vec<_> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// The version in a release's name: "v1.2.3-native" is 1.2.3. Without a name, the app's own.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn version_of(release: Option<&'static str>) -> &'static str {
    release
        .and_then(|name| name.trim_start_matches('v').split('-').next())
        .filter(|version| !version.is_empty())
        .unwrap_or(env!("CARGO_PKG_VERSION"))
}

fn version_lt(left: &str, right: &str) -> bool {
    fn nums(v: &str) -> Option<[u64; 3]> {
        let mut p = v.split('.').map(|x| x.parse().ok());
        Some([p.next()??, p.next()??, p.next()??])
    }
    nums(left).zip(nums(right)).is_some_and(|(a, b)| a < b)
}

fn endpoint_healthy() -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(
        &"127.0.0.1:8787".parse().unwrap(),
        Duration::from_millis(500),
    ) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(700)));
    if stream
        .write_all(b"GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .is_err()
    {
        return false;
    }
    let mut response = [0_u8; 128];
    stream.read(&mut response).is_ok_and(|n| {
        response[..n].starts_with(b"HTTP/1.1 200") || response[..n].starts_with(b"HTTP/1.0 200")
    })
}

pub(super) fn status(dir: &Path) -> LocalRuntimeStatus {
    let Some(engine) = find_engine() else {
        return LocalRuntimeStatus {
            url: URL.into(),
            ..Default::default()
        };
    };
    let (_, _, env_file) = paths(dir);
    let installed = env_file.exists();
    let container = if installed {
        service_container(&engine, dir).ok().flatten()
    } else {
        None
    };
    let (running, engine_health, image, mapping) = container
        .as_deref()
        .and_then(|id| inspect_container(&engine, id).ok())
        .unwrap_or((false, String::new(), String::new(), String::new()));
    let image_version = image_version(&image);
    let healthy = running
        && engine_health == "healthy"
        && mapping.split(',').any(|bind| bind == "127.0.0.1:8787")
        && endpoint_healthy();
    LocalRuntimeStatus {
        engine: Some(engine.name().into()),
        version: Some(engine.version().to_string()),
        installed,
        running,
        healthy,
        url: URL.into(),
        update_available: image_version
            .as_deref()
            .is_some_and(|v| version_lt(v, IMAGE_VERSION)),
        latest: Some(IMAGE_VERSION),
        options: None,
    }
}

#[tauri::command]
pub async fn local_runtime_status(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<LocalRuntimeStatus, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || chosen_status(&local_dir(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

pub(super) fn emit(app: &AppHandle, line: &str) {
    let _ = app.emit("local-runtime-progress", line.to_string());
}

fn operation(
    app: &AppHandle,
    action: &str,
    setup: Option<(Option<&str>, Option<&MemoryStore>)>,
) -> Result<(), String> {
    let dir = local_dir(app)?;
    if action == "pull" {
        let (name, memory) = setup.unwrap_or_default();
        if matches!(memory, Some(MemoryStore::External { .. })) {
            emit(app, "Checking the memory database");
        }
        initialize(&dir, name, memory)?;
    } else if !paths(&dir).2.exists() {
        return Err("Pull the runtime images and complete first-time setup before managing the local runtime".into());
    }
    let engine = find_engine().ok_or_else(|| {
        "Install Docker Desktop or Podman with Compose to manage a local Floq runtime".to_string()
    })?;
    if !engine_answers(&engine) {
        return Err(format!(
            "{} is installed but not running. Open it and try again",
            engine.name()
        ));
    }
    validate_compose(&engine, &dir)?;
    let listed = service_container(&engine, &dir);
    // With no container yet, setup never finished: a failed first try must not pin its (maybe unpublished) version.
    if action == "start" && matches!(listed, Ok(None)) {
        write_compose_files(&dir)?;
        update_version(&dir)?;
        ensure_owner(&dir)?;
    }
    let existing = listed.ok().flatten();
    if action == "start"
        && existing
            .as_deref()
            .and_then(|id| inspect_container(&engine, id).ok())
            .is_none_or(|(running, _, _, _)| !running)
    {
        let listener = TcpListener::bind(("127.0.0.1", PORT)).map_err(|_| "Port 8787 is already in use. Stop the application using it before starting Floq runtime".to_string())?;
        drop(listener);
    }
    match action {
        "pull" => {
            emit(app, "Downloading Floq runtime images");
            compose_stream(&engine, &dir, &["pull"], app)?;
        }
        "start" => {
            emit(app, "Starting local Floq runtime");
            compose_stream(&engine, &dir, &["up", "-d"], app)?;
        }
        "stop" => {
            emit(app, "Stopping local Floq runtime");
            compose_stream(&engine, &dir, &["stop"], app)?;
        }
        "update" => {
            write_compose_files(&dir)?;
            update_version(&dir)?;
            ensure_owner(&dir)?;
            validate_compose(&engine, &dir)?;
            emit(app, "Downloading runtime update");
            compose_stream(&engine, &dir, &["pull", "runtime"], app)?;
            emit(app, "Applying runtime update");
            compose_stream(&engine, &dir, &["up", "-d", "runtime"], app)?;
        }
        _ => return Err("Unknown local runtime operation".into()),
    }
    emit(app, "Local runtime operation complete");
    Ok(())
}

/// The compose file needs the owner's password. Settings written by an older app have none; the runtime ignores it
/// when its database already has an account.
fn ensure_owner(dir: &Path) -> Result<(), String> {
    if env_value(dir, owner::PASSWORD_KEY).is_some() {
        return Ok(());
    }
    write_env(dir, &[(owner::PASSWORD_KEY, &random_hex_32()?)])
}

fn update_version(dir: &Path) -> Result<(), String> {
    write_env(dir, &[("FLOQ_VERSION", IMAGE_VERSION)])
}

/// Sets these lines of the settings file and keeps every other one. Values must already be quoted where needed.
fn write_env(dir: &Path, values: &[(&str, &str)]) -> Result<(), String> {
    let env_file = paths(dir).2;
    let input = fs::read_to_string(&env_file).map_err(|e| e.to_string())?;
    let output = replace_env_lines(&input, values);
    let temp = env_file.with_extension("env.tmp");
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&temp)
        .map_err(|e| e.to_string())?;
    file.write_all(output.as_bytes())
        .map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    set_private_file(&temp)?;
    atomic_replace(&temp, &env_file)
}

fn replace_env_lines(input: &str, values: &[(&str, &str)]) -> String {
    let key_of = |line: &str| line.split_once('=').map(|(key, _)| key.to_string());
    let mut output = String::new();
    for line in input.lines() {
        if !values
            .iter()
            .any(|(key, _)| key_of(line).as_deref() == Some(*key))
        {
            output.push_str(line);
            output.push('\n');
        }
    }
    for (key, value) in values {
        output.push_str(&format!("{key}={value}\n"));
    }
    output
}

fn quote_env(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// Checks the choice and returns its settings lines: the address for the runtime, and a password only for Floq's own Dragonfly.
fn memory_env(store: &MemoryStore) -> Result<[(&'static str, String); 2], String> {
    let (url, password) = match store {
        MemoryStore::Dragonfly => {
            let password = random_hex_32()?;
            (format!("redis://:{password}@dragonfly:6379"), password)
        }
        MemoryStore::External { url } => {
            let url = memory_store::parse_url(url)?;
            memory_store::check(&url)?;
            (
                quote_env(&memory_store::url_for_container(&url)?),
                String::new(),
            )
        }
        MemoryStore::Off => (String::new(), String::new()),
    };
    Ok([("FLOQ_REDIS_URL", url), ("FLOQ_REDIS_PASSWORD", password)])
}

/// Floq runs Dragonfly itself exactly when it has a password for it.
fn runs_dragonfly(dir: &Path) -> bool {
    fs::read_to_string(paths(dir).2).is_ok_and(|env| {
        env.lines().any(|line| {
            line.strip_prefix("FLOQ_REDIS_PASSWORD=")
                .is_some_and(|v| !v.is_empty())
        })
    })
}

#[cfg(unix)]
fn atomic_replace(source: &Path, target: &Path) -> Result<(), String> {
    fs::rename(source, target).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn atomic_replace(source: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
    unsafe extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }
    let from: Vec<u16> = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let to: Vec<u16> = target
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let ok = unsafe {
        MoveFileExW(
            from.as_ptr(),
            to.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error().to_string())
    }
}

#[cfg(not(any(unix, windows)))]
fn atomic_replace(source: &Path, target: &Path) -> Result<(), String> {
    fs::rename(source, target).map_err(|e| e.to_string())
}

fn is_setup_token_line(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn redact_logs(log: &str, secrets: &[&str]) -> String {
    let mut out = String::new();
    let mut in_token = false;
    for line in log.lines() {
        if line.contains("=== FLOQ SETUP TOKEN ===") {
            in_token = true;
            out.push_str("[FLOQ SETUP TOKEN REDACTED]\n");
            continue;
        }
        if in_token {
            if line.contains("========================") {
                in_token = false;
            }
            continue;
        }
        let payload = line
            .rsplit_once('|')
            .map(|(_, value)| value.trim())
            .unwrap_or(line.trim());
        if is_setup_token_line(payload) {
            out.push_str("[REDACTED]");
            out.push('\n');
            continue;
        }
        let mut safe = line.to_string();
        for secret in secrets.iter().filter(|s| !s.is_empty()) {
            safe = safe.replace(secret, "[REDACTED]");
        }
        for key in [
            "POSTGRES_PASSWORD=",
            "BETTER_AUTH_SECRET=",
            "FLOQ_ENCRYPTION_KEY=",
            "FLOQ_BOOTSTRAP_ADMIN_EMAIL=",
            "FLOQ_REDIS_URL=",
            "FLOQ_REDIS_PASSWORD=",
            "FLOQ_LOCAL_OWNER_PASSWORD=",
        ] {
            if let Some(start) = safe.find(key) {
                let value_start = start + key.len();
                let end = safe[value_start..]
                    .find(char::is_whitespace)
                    .map(|n| value_start + n)
                    .unwrap_or(safe.len());
                safe.replace_range(value_start..end, "[REDACTED]");
            }
        }
        out.push_str(&safe);
        out.push('\n');
    }
    out
}

/// The value as it was before `quote_env`.
fn unquote_env(value: &str) -> String {
    let value = value.trim();
    if value.starts_with('\'') && value.ends_with('\'') && value.len() >= 2 {
        value[1..value.len() - 1]
            .replace("\\'", "'")
            .replace("\\\\", "\\")
    } else {
        value.to_string()
    }
}

fn find_env(env: &str, key: &str) -> Option<String> {
    env.lines()
        .filter_map(|line| line.split_once('='))
        .find(|(name, _)| *name == key)
        .map(|(_, value)| unquote_env(value))
        .filter(|value| !value.is_empty())
}

/// One value of the settings file; None when it is missing or empty.
pub(super) fn env_value(dir: &Path, key: &str) -> Option<String> {
    find_env(&fs::read_to_string(paths(dir).2).ok()?, key)
}

fn read_secrets(dir: &Path) -> Vec<String> {
    fs::read_to_string(paths(dir).2)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| line.split_once('='))
        // Not secrets, and hiding a version or a short name makes the logs unreadable.
        .filter(|(key, _)| !["FLOQ_VERSION", owner::NAME_KEY].contains(key))
        .map(|(_, value)| unquote_env(value))
        .collect()
}

#[tauri::command]
pub async fn local_runtime_logs(window: WebviewWindow, app: AppHandle) -> Result<String, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = local_dir(&app)?;
        match backend(&dir) {
            Backend::Native => return native::logs(TAIL_LINES),
            Backend::Wsl => return wsl::logs(TAIL_LINES),
            Backend::Docker => {}
        }
        if !paths(&dir).2.exists() {
            return Ok(String::new());
        }
        let Some(engine) = find_engine() else {
            return Ok(String::new());
        };
        let mut cmd = engine.command();
        let (compose_file, _, env_file) = paths(&dir);
        cmd.args(["compose", "--project-directory"])
            .arg(&dir)
            .arg("--env-file")
            .arg(env_file)
            .arg("-f")
            .arg(compose_file)
            .args([
                "-p",
                "floq-local",
                "logs",
                "--tail",
                &TAIL_LINES.to_string(),
                "--no-color",
                "runtime",
            ]);
        let output = run(&mut cmd, "runtime logs")?;
        let raw = String::from_utf8_lossy(&output.stdout);
        let secrets: Vec<String> = read_secrets(&dir);
        let refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
        Ok(redact_logs(&raw, &refs))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn extract_setup_token(log: &str) -> Option<String> {
    let mut token = None;
    let mut in_block = false;
    for line in log.lines() {
        if line.contains("=== FLOQ SETUP TOKEN ===") {
            in_block = true;
            continue;
        }
        if !in_block {
            continue;
        }
        if line.contains("========================") {
            in_block = false;
            continue;
        }
        let payload = line
            .rsplit_once('|')
            .map(|(_, value)| value.trim())
            .unwrap_or(line.trim());
        if is_setup_token_line(payload) {
            token = Some(payload.to_string());
        }
    }
    token
}

/// The one-time token the runtime printed while it has no account.
fn setup_token(dir: &Path) -> Result<Option<String>, String> {
    if backend(dir) != Backend::Docker || !paths(dir).2.exists() {
        return Ok(None);
    }
    let Some(engine) = find_engine() else {
        return Ok(None);
    };
    let mut cmd = engine.command();
    let (compose_file, _, env_file) = paths(dir);
    cmd.args(["compose", "--project-directory"])
        .arg(dir)
        .arg("--env-file")
        .arg(env_file)
        .arg("-f")
        .arg(compose_file)
        .args([
            "-p",
            "floq-local",
            "logs",
            "--tail",
            "500",
            "--no-color",
            "runtime",
        ]);
    let output = run(&mut cmd, "runtime setup token")?;
    Ok(extract_setup_token(&String::from_utf8_lossy(
        &output.stdout,
    )))
}

#[tauri::command]
pub async fn local_runtime_setup_token(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<String>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || setup_token(&local_dir(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_runtime_pull(
    window: WebviewWindow,
    app: AppHandle,
    name: Option<String>,
    memory: Option<MemoryStore>,
    backend: Backend,
) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = local_dir(&app)?;
        let say = |line: &str| emit(&app, line);
        // Docker checks it in `operation`.
        let memory_url = if backend == Backend::Docker {
            String::new()
        } else {
            memory_store::checked_url(memory.as_ref())?
        };
        match backend {
            Backend::Native => native::install(&say, &memory_url)?,
            Backend::Wsl => wsl::install(&say, &memory_url)?,
            Backend::Docker => {}
        }
        if backend != Backend::Docker {
            return save_backend(&dir, backend);
        }
        save_backend(&dir, backend)?;
        operation(&app, "pull", Some((name.as_deref(), memory.as_ref())))
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Tries the user's Redis or Dragonfly before setup continues: it answers, the password is right and it can search.
#[tauri::command]
pub async fn local_memory_check(window: WebviewWindow, url: String) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        memory_store::check(&memory_store::parse_url(&url)?)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn local_runtime_start(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || match backend(&local_dir(&app)?) {
        Backend::Native => native::start(&|line| emit(&app, line)),
        Backend::Wsl => wsl::start(&|line| emit(&app, line)),
        Backend::Docker => operation(&app, "start", None),
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Leaves the engine in use, so setup can offer the others. It is stopped; its projects stay where they are.
#[tauri::command]
pub async fn local_runtime_leave(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = local_dir(&app)?;
        let say = |line: &str| emit(&app, line);
        let stopped = match backend(&dir) {
            Backend::Native => native::stop(&say),
            Backend::Wsl => wsl::stop(&say),
            Backend::Docker => operation(&app, "stop", None),
        };
        // An engine that cannot be asked (Docker is closed) does not run either.
        if let Err(error) = stopped {
            if chosen_status(&dir).is_ok_and(|status| status.running) {
                return Err(error);
            }
        }
        fs::write(dir.join(CHOOSING), "").map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Starts a runtime in WSL or on Windows again after it stopped by itself (unused, WSL or Windows was shut down).
/// Docker restarts its own.
#[tauri::command]
pub async fn local_runtime_wake(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || match backend(&local_dir(&app)?) {
        Backend::Wsl => wsl::wake(&|line| emit(&app, line)),
        _ if is_choosing(&local_dir(&app)?) => Ok(()),
        Backend::Native => native::wake(&|line| emit(&app, line)),
        Backend::Docker => Ok(()),
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn local_runtime_stop(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || match backend(&local_dir(&app)?) {
        Backend::Native => native::stop(&|line| emit(&app, line)),
        Backend::Wsl => wsl::stop(&|line| emit(&app, line)),
        Backend::Docker => operation(&app, "stop", None),
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Downloads a newer engine while the one in use works. True: `local_runtime_update` now takes only a restart. False: nothing
/// to change to, or an engine that does this only when the user asks.
#[tauri::command]
pub async fn local_runtime_prepare_update(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<bool, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || match backend(&local_dir(&app)?) {
        Backend::Native => native::prepare_update(&|_| {}),
        _ => Ok(false),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_runtime_update(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || match backend(&local_dir(&app)?) {
        Backend::Native => native::update(&|line| emit(&app, line)),
        Backend::Wsl => wsl::update(&|line| emit(&app, line)),
        Backend::Docker => operation(&app, "update", None),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_runtime_remove(
    window: WebviewWindow,
    app: AppHandle,
    confirmed: bool,
    delete_data: bool,
) -> Result<(), String> {
    main_only(&window)?;
    if !confirmed {
        return Err("Confirm removal of the local runtime".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = local_dir(&app)?;
        let chosen = backend(&dir);
        if chosen != Backend::Docker {
            emit(&app, "Removing local Floq runtime");
            match chosen {
                Backend::Native => native::remove(delete_data)?,
                _ => wsl::remove(delete_data)?,
            }
            let _ = fs::remove_file(dir.join("backend"));
            emit(&app, "Local runtime removed");
            return Ok(());
        }
        let engine =
            find_engine().ok_or_else(|| "No local container engine is available".to_string())?;
        validate_compose(&engine, &dir)?;
        emit(&app, "Removing local Floq runtime");
        if delete_data {
            compose_stream(
                &engine,
                &dir,
                &["down", "--volumes", "--remove-orphans"],
                &app,
            )?;
        } else {
            compose_stream(&engine, &dir, &["down", "--remove-orphans"], &app)?;
        }
        if delete_data {
            fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
        }
        emit(&app, "Local runtime removed");
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_of_many_layers_is_one_true_line() {
        let mut pull = PullProgress::default();
        let mut says = |line: &str, shown: Option<&str>| {
            assert_eq!(pull.line(line).as_deref(), shown, "{line}");
        };
        says("runtime Pulling", Some("runtime Pulling"));
        says("4d5337bf5484 Pulling fs layer", None);
        says("2940bfc71752 Waiting", None);
        says("0626d3cc316c Already exists", None);
        says(
            "4d5337bf5484 Downloading [==> ]  50MB/100MB",
            Some("Downloading: 50% (50 of 100 MB)"),
        );
        says("4d5337bf5484 Download complete", None);
        says("4d5337bf5484 Extracting 1 s", None); // another layer still waits
        says(
            "2940bfc71752 Downloading [> ]  0B/300MB",
            Some("Downloading: 25% (100 of 400 MB)"),
        );
        says("2940bfc71752 Downloading [> ]  1MB/300MB", None);
        says(
            "2940bfc71752 Downloading [=> ]  0.1GB/0.3GB",
            Some("Downloading: 50% (200 of 400 MB)"),
        );
        says("2940bfc71752 Download complete", None);
        says(
            "4d5337bf5484 Extracting 2 s",
            Some("Unpacking. This can take a few minutes."),
        );
        says("4d5337bf5484 Extracting 3 s", None);
        says("4d5337bf5484 Pull complete", None);
    }

    #[test]
    fn a_closed_docker_is_not_a_missing_one() {
        assert_eq!(docker_state(true, true, true), "ready");
        assert_eq!(docker_state(true, false, true), "stopped");
        // Just installed: its commands are not on this app's PATH yet.
        assert_eq!(docker_state(false, false, true), "stopped");
        assert_eq!(docker_state(false, false, false), "missing");
        // Linux without Docker Desktop: the commands exist, the service does not run.
        assert_eq!(docker_state(true, false, false), "stopped");
    }

    #[test]
    fn setups_made_before_the_choice_existed_stay_in_docker() {
        let dir = env::temp_dir().join(format!("floq-backend-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(backend(&dir), Backend::Docker);
        save_backend(&dir, Backend::Wsl).unwrap();
        assert_eq!(backend(&dir), Backend::Wsl);
        save_backend(&dir, Backend::Native).unwrap();
        assert_eq!(backend(&dir), Backend::Native);
        fs::write(dir.join(CHOOSING), "").unwrap();
        let left = chosen_status(&dir).unwrap();
        assert!(!left.installed && left.options.unwrap().choosing);
        save_backend(&dir, Backend::Native).unwrap();
        assert!(!is_choosing(&dir));
        save_backend(&dir, Backend::Docker).unwrap();
        assert_eq!(backend(&dir), Backend::Docker);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_local_engine_endpoints_are_accepted() {
        assert!(is_local_engine_endpoint("unix:///var/run/docker.sock"));
        assert!(is_local_engine_endpoint("npipe:////./pipe/docker_engine"));
        assert!(is_local_engine_endpoint(
            "unix:///Users/me/.docker/run/docker.sock"
        ));
        assert!(!is_local_engine_endpoint("ssh://host.example"));
        assert!(!is_local_engine_endpoint("tcp://192.0.2.1:2376"));
        assert!(!is_local_engine_endpoint(
            "unix://remote.example/var/run/docker.sock"
        ));
        assert!(!is_local_engine_endpoint(
            "npipe://remote.example/pipe/docker_engine"
        ));
    }
    #[test]
    fn a_settings_value_is_read_back_as_it_was_written() {
        let env = format!(
            "FLOQ_VERSION=1.0.0\nNAME={}\nEMPTY=\n",
            quote_env(r"Zoë D'Arc \o/")
        );
        assert_eq!(find_env(&env, "NAME").as_deref(), Some(r"Zoë D'Arc \o/"));
        assert_eq!(find_env(&env, "FLOQ_VERSION").as_deref(), Some("1.0.0"));
        assert_eq!(find_env(&env, "EMPTY"), None);
        assert_eq!(find_env(&env, "VERSION"), None);
    }
    #[test]
    fn runtime_secrets_and_one_time_tokens_are_redacted_from_logs() {
        let log = "POSTGRES_PASSWORD=abcdef BETTER_AUTH_SECRET=secret\n=== FLOQ SETUP TOKEN ===\n  token_value\n========================";
        let redacted = redact_logs(log, &["abcdef", "secret"]);
        assert!(!redacted.contains("abcdef"));
        assert!(!redacted.contains("secret"));
        assert!(!redacted.contains("token_value"));
        assert!(redacted.contains("[REDACTED]"));
    }
    #[test]
    fn setup_token_is_extracted_from_compose_prefixed_runtime_output() {
        let logs = "floq-local-runtime-1 | === FLOQ SETUP TOKEN ===\nfloq-local-runtime-1 | Enter this token in the app to create the administrator for admin@example.com.\nfloq-local-runtime-1 | It is shown once, works once, and a new one is issued on restart while setup is unclaimed:\nfloq-local-runtime-1 |\nfloq-local-runtime-1 | AbCdEf0123456789_abcdEF012345678\nfloq-local-runtime-1 |\nfloq-local-runtime-1 | ========================\n";
        assert_eq!(
            extract_setup_token(logs).as_deref(),
            Some("AbCdEf0123456789_abcdEF012345678")
        );
    }
    #[test]
    fn setup_token_in_a_partial_compose_log_tail_is_redacted() {
        let tail = "floq-local-runtime-1 | AbCdEf0123456789_abcdEF012345678\n";
        let redacted = redact_logs(tail, &[]);
        assert!(!redacted.contains("AbCdEf0123456789"));
        assert!(redacted.contains("[REDACTED]"));
    }
    #[test]
    fn memory_settings_replace_the_old_ones_and_keep_the_rest() {
        let env = "POSTGRES_PASSWORD=a\nFLOQ_REDIS_URL=old\nFLOQ_VERSION=1.0.0\n";
        let lines = memory_env(&MemoryStore::Dragonfly).unwrap();
        let out = replace_env_lines(env, &lines.each_ref().map(|(k, v)| (*k, v.as_str())));
        let password = &lines[1].1;
        assert_eq!(password.len(), 64);
        assert_eq!(
            out,
            format!(
                "POSTGRES_PASSWORD=a\nFLOQ_VERSION=1.0.0\nFLOQ_REDIS_URL=redis://:{password}@dragonfly:6379\nFLOQ_REDIS_PASSWORD={password}\n"
            )
        );
        let off = memory_env(&MemoryStore::Off).unwrap();
        assert!(off.iter().all(|(_, value)| value.is_empty()));
    }
    #[test]
    fn env_values_are_quoted_literally() {
        assert_eq!(quote_env(r"a$b'c\d"), r"'a$b\'c\\d'");
    }
    #[test]
    fn versions_accept_bare_semver_and_compare_numerically() {
        assert!(valid_semver("1.2.3"));
        assert!(!valid_semver("v1.2.3"));
        assert!(version_lt("1.9.99", "1.10.0"));
        assert_eq!(version_of(Some("v1.2.3-native-wsl")), "1.2.3");
        assert_eq!(version_of(Some("v1.2.3")), "1.2.3");
        assert_eq!(version_of(Some("")), env!("CARGO_PKG_VERSION"));
        assert_eq!(version_of(None), env!("CARGO_PKG_VERSION"));
        assert!(!version_lt("1.10.0", "1.9.99"));
    }
}
