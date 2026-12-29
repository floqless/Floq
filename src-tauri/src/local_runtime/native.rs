//! The Native engine: the runtime and its database directly on Windows, without WSL or Docker. What the
//! `local_runtime_*` commands do when the user chose Native. runtime/native/engine.mjs is the other half.
//!
//! Agents have no sandbox here: they run as the user. Setup says so before the user chooses it.

use std::{
    fs,
    io::Write,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::json;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use zeroize::Zeroizing;

use super::docker::{LocalRuntimeStatus, NativeOption, PORT};
use super::download;
use super::host::{self, HostError};
use super::owner::LocalRuntimeSession;
use super::secrets::{RuntimeSecrets, load_existing_windows, set_memory_url_windows};

// Set by build-windows.yml from the archive it built; empty when that build has no Native engine.
const SHA256: Option<&str> = option_env!("FLOQ_NATIVE_SHA256");
// The hash also becomes a file name. A wrong one must stop the build: 1.0.120 and 1.0.121 went out with "\\" before it, so
// their downloads went to C:\ ("Access is denied") and could never match.
const _: () = assert!(
    match SHA256 {
        Some(hash) => hash.is_empty() || is_sha256(hash),
        None => true,
    },
    "FLOQ_NATIVE_SHA256 is not a SHA-256 in lowercase"
);
const RELEASES: &str = "https://github.com/floqless/Floq/releases/download";
/// The release the archive belongs to. A build for tests can name an earlier one.
const RELEASE: Option<&str> = option_env!("FLOQ_NATIVE_RELEASE");
const ARCHIVE: &str = "floq-native-windows.tar.gz";

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const NEEDED_BYTES: u64 = 5 * 1024 * 1024 * 1024;
/// The first start creates the database, on a slow disk under a virus scanner.
const START_TIMEOUT: Duration = Duration::from_secs(240);
const STOP_TIMEOUT: Duration = Duration::from_secs(40);

/// One change at a time: two windows, or a wake during an update, must not work on the same engine.
static CHANGES: Mutex<()> = Mutex::new(());
/// One download at a time. Not CHANGES: the engine in use can start and stop meanwhile.
static PREPARING: Mutex<()> = Mutex::new(());
/// The user stopped it, so the app must not start it again by itself.
static STOPPED: AtomicBool = AtomicBool::new(false);

pub type Say<'a> = &'a dyn Fn(&str);

fn changes() -> MutexGuard<'static, ()> {
    CHANGES.lock().unwrap_or_else(|error| error.into_inner())
}

fn text(error: HostError) -> String {
    error.to_string()
}

fn io(what: &str) -> impl Fn(std::io::Error) -> String + '_ {
    move |error| format!("{what}: {error}")
}

fn root() -> Result<PathBuf, String> {
    std::env::var_os("LOCALAPPDATA")
        .map(|dir| PathBuf::from(dir).join("FloqNative"))
        .ok_or_else(|| "Windows did not provide LOCALAPPDATA".into())
}

fn data(root: &Path) -> PathBuf {
    root.join("data")
}

const fn is_sha256(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !matches!(bytes[i], b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
        i += 1;
    }
    bytes.len() == 64
}

/// The archive's hash, when this build knows one.
fn archive_hash() -> Option<&'static str> {
    SHA256.filter(|hash| is_sha256(hash))
}

fn engine_name(hash: &str) -> String {
    format!("engine-{}", &hash[..12])
}

/// The folder of the engine in use. The file `current` names it, so a half-unpacked one is never started.
fn installed_engine(root: &Path) -> Option<PathBuf> {
    let name = fs::read_to_string(root.join("current")).ok()?;
    let name = name.trim();
    let folder = root.join(name);
    (name.starts_with("engine-")
        && !name.contains(['/', '\\', '.'])
        && folder.join("node.exe").is_file())
    .then_some(folder)
}

fn secrets(root: &Path) -> Result<RuntimeSecrets, String> {
    load_existing_windows(&root.join("secrets.bin"))
}

/// The port, when the runtime there is ours.
fn healthy_port(root: &Path) -> Result<Option<u16>, String> {
    let Some(port) = host::read_port(root).map_err(text)? else {
        return Ok(None);
    };
    let Ok(secrets) = secrets(root) else {
        return Ok(None);
    };
    Ok(host::runtime_health(&secrets.local_secret, port)
        .map_err(text)?
        .then_some(port))
}

/// Git for Windows brings the shell that Claude Code needs, and every engine works with Git.
fn git_bash() -> Option<PathBuf> {
    let on_path = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter(|dir| dir.join("git.exe").is_file())
        .flat_map(|dir| {
            dir.ancestors()
                .take(4)
                .map(Path::to_path_buf)
                .collect::<Vec<_>>()
        });
    let usual = [
        ("ProgramFiles", "Git"),
        ("ProgramW6432", "Git"),
        ("LOCALAPPDATA", "Programs/Git"),
    ]
    .into_iter()
    .filter_map(|(base, path)| std::env::var_os(base).map(|base| PathBuf::from(base).join(path)));
    on_path
        .chain(usual)
        .find(|dir| dir.join("bin/bash.exe").is_file() && dir.join("cmd/git.exe").is_file())
        .map(|dir| dir.join("bin").join("bash.exe"))
}

/// Whether setup can offer Native on this computer.
pub fn option() -> NativeOption {
    let found = |state, free_bytes| NativeOption { state, free_bytes };
    if archive_hash().is_none() {
        return found("unsupported", None);
    }
    if git_bash().is_none() {
        return found("gitMissing", None);
    }
    let free = root()
        .ok()
        .and_then(|root| root.parent().map(Path::to_path_buf))
        .and_then(|dir| host::free_bytes(&dir).ok());
    match free {
        Some(bytes) if bytes < NEEDED_BYTES => found("lowDisk", Some(bytes)),
        _ => found("ready", None),
    }
}

pub fn status() -> Result<LocalRuntimeStatus, String> {
    let root = root()?;
    let engine = installed_engine(&root);
    let healthy = healthy_port(&root)?;
    let port = match healthy {
        Some(port) => Some(port),
        None => host::read_port(&root).map_err(text)?,
    };
    let current = engine
        .as_ref()
        .and_then(|dir| dir.file_name())
        .map(|name| name.to_string_lossy().into_owned());
    Ok(LocalRuntimeStatus {
        engine: Some("Native".into()),
        latest: Some(super::docker::version_of(RELEASE)),
        url: format!("http://127.0.0.1:{}", port.unwrap_or(PORT)),
        installed: engine.is_some(),
        // Not answering while nobody works on it: Start repairs that.
        running: healthy.is_some() || (engine.is_some() && CHANGES.try_lock().is_err()),
        healthy: healthy.is_some(),
        update_available: current
            .is_some_and(|name| archive_hash().is_some_and(|hash| name != engine_name(hash))),
        ..Default::default()
    })
}

/// Every program that runs from the engine folders: the engine, its database and the agents. `end` ends them; tells
/// how many there were.
fn processes(root: &Path, end: bool) -> Result<usize, String> {
    let mut system = System::new().map_err(|e| e.to_string())?;
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_exe(UpdateKind::Always),
    );
    let ours = system.processes().values().filter(|process| {
        process
            .exe()
            .and_then(|exe| exe.strip_prefix(root).ok())
            .and_then(|rest| rest.components().next())
            .is_some_and(|first| first.as_os_str().to_string_lossy().starts_with("engine-"))
    });
    Ok(ours
        .inspect(|process| {
            if end {
                process.kill();
            }
        })
        .count())
}

/// Asks the engine to stop, then ends what is left of it. PostgreSQL recovers from that by itself.
fn stop_engine(root: &Path) -> Result<(), String> {
    if processes(root, false)? == 0 {
        return Ok(());
    }
    let pid = data(root).join("engine.pid");
    if pid.is_file() {
        fs::write(data(root).join("stop"), "").map_err(io("Could not stop Floq"))?;
        let deadline = Instant::now() + STOP_TIMEOUT;
        while pid.is_file() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(200));
        }
    }
    for _ in 0..20 {
        if processes(root, true)? == 0 {
            let _ = fs::remove_file(pid);
            let _ = fs::remove_file(data(root).join("stop"));
            return Ok(());
        }
        thread::sleep(Duration::from_millis(250));
    }
    Err("Some of Floq's programs did not close. Restart Windows and try again".into())
}

/// Windows and virus scanners hold fresh files for a moment.
fn patiently<T>(work: impl Fn() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut last = work();
    for _ in 0..40 {
        if last.is_ok() {
            break;
        }
        thread::sleep(Duration::from_millis(250));
        last = work();
    }
    last
}

fn unpack(archive: &Path, folder: &Path) -> Result<(), String> {
    let fresh = folder.with_extension("new");
    for old in [&fresh, &folder.to_path_buf()] {
        if old.exists() {
            patiently(|| fs::remove_dir_all(old)).map_err(io("Could not remove an old engine"))?;
        }
    }
    fs::create_dir_all(&fresh).map_err(io("Could not create the engine folder"))?;
    let windows = std::env::var_os("SystemRoot").ok_or("Windows did not provide SystemRoot")?;
    let output = Command::new(PathBuf::from(windows).join("System32/tar.exe"))
        .creation_flags(CREATE_NO_WINDOW)
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(&fresh)
        .output()
        .map_err(io("Could not unpack the engine"))?;
    if !output.status.success() {
        let _ = fs::remove_dir_all(&fresh);
        return Err(format!(
            "Could not unpack the engine: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    patiently(|| fs::rename(&fresh, folder)).map_err(io("Could not finish unpacking the engine"))
}

/// Downloads and unpacks this version's engine beside the one in use.
fn prepare(say: Say, root: &Path) -> Result<PathBuf, String> {
    let _one = PREPARING.lock().unwrap_or_else(|error| error.into_inner());
    let hash = archive_hash().ok_or("This version of Floq has no Native engine")?;
    let folder = root.join(engine_name(hash));
    if folder.join("node.exe").is_file() {
        return Ok(folder);
    }
    let release = RELEASE
        .filter(|name| !name.is_empty())
        .map_or_else(|| format!("v{}", env!("CARGO_PKG_VERSION")), str::to_owned);
    // The hash in the name: a leftover of another version is never taken for this one.
    let archive = root
        .join("downloads")
        .join(format!("{}-{ARCHIVE}", &hash[..16]));
    let last = AtomicU64::new(u64::MAX);
    let archive = download::fetch(
        &format!("{RELEASES}/{release}/{ARCHIVE}"),
        &archive,
        &|done, total| {
            let percent = (done * 100).checked_div(total).unwrap_or(0);
            if last.swap(percent, Ordering::Relaxed) != percent {
                say(&format!(
                    "Downloading: {percent}% ({} of {} MB)",
                    done / 1_000_000,
                    total / 1_000_000
                ));
            }
        },
    )?;
    say("Checking the download");
    if host::sha256_file(&archive).map_err(text)? != hash {
        download::discard(&archive);
        return Err("The download was damaged. Try again".into());
    }
    say("Unpacking Floq. This takes a minute");
    unpack(&archive, &folder)?;
    download::discard(&archive);
    let _ = fs::remove_dir_all(root.join("downloads"));
    Ok(folder)
}

fn use_engine(root: &Path, folder: &Path) -> Result<(), String> {
    let name = folder
        .file_name()
        .ok_or("The engine has no folder")?
        .to_string_lossy()
        .into_owned();
    let fresh = root.join("current.tmp");
    fs::write(&fresh, name)
        .and_then(|()| fs::rename(&fresh, root.join("current")))
        .map_err(io("Could not save the engine's version"))
}

fn launch(root: &Path, engine: &Path, port: u16) -> Result<Child, String> {
    let bash = git_bash().ok_or("Git for Windows is not installed. Install it and try again")?;
    let secrets = secrets(root)?;
    let input = Zeroizing::new(
        json!({
            "port": port,
            "authSecret": secrets.better_auth_secret,
            "encryptionKey": secrets.encryption_key,
            "localSecret": secrets.local_secret,
            "gitBash": bash,
            "redisUrl": secrets.memory_url,
            // The engine ends with the app, however that ends.
            "app": std::process::id(),
        })
        .to_string(),
    );
    let mut child = Command::new(engine.join("node.exe"))
        .creation_flags(CREATE_NO_WINDOW)
        .arg(engine.join("engine.mjs"))
        .arg(data(root))
        // Not the app's folder: Windows could not replace it in an update while the engine runs.
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(io("Could not start Floq"))?;
    child
        .stdin
        .take()
        .ok_or("Could not talk to Floq's engine")?
        .write_all(input.as_bytes())
        .map_err(io("Could not talk to Floq's engine"))?;
    Ok(child)
}

fn run(say: Say, root: &Path) -> Result<(), String> {
    if healthy_port(root)?.is_some() {
        STOPPED.store(false, Ordering::Relaxed);
        return Ok(());
    }
    let engine = installed_engine(root).ok_or("Floq is not set up on this computer")?;
    say("Starting Floq");
    // An engine that runs but does not answer.
    stop_engine(root)?;
    let port = host::choose_port(root).map_err(text)?;
    let mut child = launch(root, &engine, port)?;
    let deadline = Instant::now() + START_TIMEOUT;
    loop {
        if healthy_port(root)?.is_some() {
            STOPPED.store(false, Ordering::Relaxed);
            return Ok(());
        }
        let ended = child.try_wait().ok().flatten().is_some();
        if ended || Instant::now() >= deadline {
            let _ = stop_engine(root);
            let last = logs(4).unwrap_or_default();
            return Err(format!(
                "Floq's engine {}. {last}",
                if ended {
                    "stopped while it was starting"
                } else {
                    "did not answer in time"
                }
            ));
        }
        thread::sleep(Duration::from_millis(300));
    }
}

/// `memory_url`: the user's database for agent memory, already checked; empty for none.
pub fn install(say: Say, memory_url: &str) -> Result<(), String> {
    let _one = changes();
    if git_bash().is_none() {
        return Err("Git for Windows is not installed. Install it and try again".into());
    }
    let root = root()?;
    fs::create_dir_all(data(&root)).map_err(io("Could not create Floq's folder"))?;
    set_memory_url_windows(&root.join("secrets.bin"), memory_url)?;
    let engine = prepare(say, &root)?;
    if installed_engine(&root).as_deref() != Some(engine.as_path()) {
        stop_engine(&root)?;
    }
    use_engine(&root, &engine)
}

pub fn start(say: Say) -> Result<(), String> {
    let _one = changes();
    run(say, &root()?)
}

pub fn wake(say: Say) -> Result<(), String> {
    let _one = changes();
    let root = root()?;
    let Some(engine) = installed_engine(&root) else {
        return Ok(());
    };
    if STOPPED.load(Ordering::Relaxed) {
        return Ok(());
    }
    // Leave a healthy engine and its sessions alone. When it is stopped, fetch this app's
    // hash-pinned release if needed and switch through the usual rollback path.
    if let Some(hash) = archive_hash() {
        let name = engine_name(hash);
        if !engine.ends_with(&name) && !rejected(&root, &name) && healthy_port(&root)?.is_none() {
            // prepare reuses a staged engine. A failed download must not prevent offline startup.
            match prepare(say, &root) {
                Ok(new) if healthy_port(&root)?.is_none() => return switch(say, &root, &new),
                Ok(_) => {}
                Err(_) => say("Update unavailable. Starting the installed engine"),
            }
        }
    }
    run(say, &root)
}

/// The engine that did not start here. Only the user's own Update tries it again.
fn rejected(root: &Path, name: &str) -> bool {
    fs::read_to_string(root.join("rejected")).is_ok_and(|text| text.trim() == name)
}

/// Gets this version's engine ready while the one in use works. True: the app may change to it by itself.
pub fn prepare_update(say: Say) -> Result<bool, String> {
    let root = root()?;
    let (Some(engine), Some(hash)) = (installed_engine(&root), archive_hash()) else {
        return Ok(false);
    };
    let name = engine_name(hash);
    if engine.ends_with(&name) || rejected(&root, &name) {
        return Ok(false);
    }
    prepare(say, &root)?;
    // Removed by the user during the download.
    if installed_engine(&root).is_none() {
        remove_engines(&root, None);
        return Ok(false);
    }
    Ok(true)
}

/// Changes to another engine. When that one does not start, the one before comes back.
fn switch(say: Say, root: &Path, engine: &Path) -> Result<(), String> {
    let before = installed_engine(root).filter(|old| old != engine);
    say("Updating Floq's engine");
    stop_engine(root)?;
    use_engine(root, engine)?;
    let failed = match run(say, root) {
        Ok(()) => {
            let _ = fs::remove_file(root.join("rejected"));
            remove_engines(root, Some(engine));
            return Ok(());
        }
        Err(error) => error,
    };
    let Some(old) = before else {
        return Err(failed);
    };
    say("The update did not start. Going back to the previous engine");
    if let Some(name) = engine.file_name() {
        let _ = fs::write(root.join("rejected"), name.to_string_lossy().as_bytes());
    }
    use_engine(root, &old)?;
    run(say, root).map_err(|error| format!("{failed} The previous engine: {error}"))
}

pub fn stop(say: Say) -> Result<(), String> {
    let _one = changes();
    say("Stopping Floq");
    STOPPED.store(true, Ordering::Relaxed);
    stop_engine(&root()?)
}

/// The engine in use keeps running until the new one is unpacked, and is deleted only when the new one works.
pub fn update(say: Say) -> Result<(), String> {
    let _one = changes();
    let root = root()?;
    let engine = prepare(say, &root)?;
    switch(say, &root, &engine)?;
    if installed_engine(&root).as_ref() != Some(&engine) {
        return Err("The new engine did not start, so Floq went back to the previous one. Your projects are safe".into());
    }
    Ok(())
}

/// Best effort: a file that is still held goes with the next update.
fn remove_engines(root: &Path, keep: Option<&Path>) {
    for entry in fs::read_dir(root).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with("engine-")
            && Some(entry.path().as_path()) != keep
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

pub fn remove(delete_data: bool) -> Result<(), String> {
    let _one = changes();
    let root = root()?;
    stop_engine(&root)?;
    let _ = fs::remove_file(root.join("current"));
    let _ = fs::remove_file(root.join("session-id"));
    let _ = fs::remove_file(root.join("rejected"));
    let _ = fs::remove_dir_all(root.join("downloads"));
    remove_engines(&root, None);
    if delete_data {
        let data = data(&root);
        if data.exists() {
            patiently(|| fs::remove_dir_all(&data)).map_err(io("Could not delete Floq's data"))?;
        }
        // The keys of the deleted data. Kept with the data otherwise, or it could never be opened again.
        for name in ["secrets.bin", "runtime-port"] {
            let _ = fs::remove_file(root.join(name));
        }
        let _ = fs::remove_dir(&root);
    }
    Ok(())
}

pub fn logs(lines: usize) -> Result<String, String> {
    let root = root()?;
    let file = data(&root).join("logs/engine.log");
    let Ok(raw) = fs::read(&file) else {
        return Ok(String::new());
    };
    let all = String::from_utf8_lossy(&raw);
    let all: Vec<&str> = all.lines().collect();
    let shown = all[all.len().saturating_sub(lines)..].join("\n");
    let Ok(secrets) = secrets(&root) else {
        return Ok(shown);
    };
    Ok([
        &secrets.better_auth_secret,
        &secrets.encryption_key,
        &secrets.local_secret,
        &secrets.memory_url,
    ]
    .into_iter()
    .filter(|secret| !secret.is_empty())
    .fold(shown, |text, secret| text.replace(secret, "[redacted]")))
}

/// Signs in as the only user this runtime has (runtime/src/localMode.ts). The app proves itself with its secret.
pub fn session() -> Result<LocalRuntimeSession, String> {
    let root = root()?;
    let port = healthy_port(&root)?.ok_or("Floq is not running on this computer")?;
    let token = host::runtime_token(&secrets(&root)?.local_secret, port).map_err(text)?;
    // Not a credential: vault proofs name the session they are for, also after the app was restarted.
    fs::write(root.join("session-id"), &token.session_id).map_err(|e| e.to_string())?;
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
    let root = root()?;
    let session = fs::read_to_string(root.join("session-id"))
        .map_err(|_| "Open Floq on this computer again before unlocking the vault".to_string())?;
    let port = healthy_port(&root)?.ok_or("Floq is not running on this computer")?;
    host::vault_proof(&secrets(&root)?.local_secret, port, session.trim()).map_err(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_whole_hash_is_a_hash() {
        let hash = "0123456789abcdef".repeat(4);
        assert!(is_sha256(&hash));
        assert!(!is_sha256(&format!("\\{}", &hash[..63])), "sha256sum's mark");
        assert!(!is_sha256(&hash[..63]));
        assert!(!is_sha256(""));
    }

    #[test]
    fn only_a_finished_engine_counts_as_installed() {
        let root = std::env::temp_dir().join(format!("floq-native-{}", std::process::id()));
        let engine = root.join("engine-0123456789ab");
        fs::create_dir_all(&engine).unwrap();
        assert!(installed_engine(&root).is_none(), "nothing was chosen");
        use_engine(&root, &engine).unwrap();
        assert!(installed_engine(&root).is_none(), "it has no program");
        fs::write(engine.join("node.exe"), "").unwrap();
        assert_eq!(installed_engine(&root), Some(engine));
        for name in ["..", "engine-..\\..\\x", "other"] {
            fs::write(root.join("current"), name).unwrap();
            assert!(installed_engine(&root).is_none(), "{name}");
        }
        assert_eq!(processes(&root, false).unwrap(), 0);
        assert!(!rejected(&root, "engine-0123456789ab"));
        fs::write(root.join("rejected"), "engine-0123456789ab").unwrap();
        assert!(rejected(&root, "engine-0123456789ab"));
        assert!(!rejected(&root, "engine-ba9876543210"), "a newer one is tried");
        fs::remove_dir_all(root).unwrap();
    }

    /// The whole life of the real engine, without a download: FLOQ_NATIVE_SHA256 set at build time to the hash of the
    /// archive FLOQ_NATIVE_ARCHIVE, LOCALAPPDATA pointing at an empty folder, `cargo test real_native -- --ignored`.
    #[test]
    #[ignore]
    fn real_native_install_start_stop_and_remove() {
        let began = Instant::now();
        let say = |line: &str| println!("[{:>4}s] {line}", began.elapsed().as_secs());
        let root = root().unwrap();
        assert!(!status().unwrap().installed, "Floq is already set up here");
        assert_eq!(option().state, "ready");
        let hash = archive_hash().unwrap();
        let archive = PathBuf::from(std::env::var_os("FLOQ_NATIVE_ARCHIVE").unwrap());
        fs::create_dir_all(root.join("downloads")).unwrap();
        fs::copy(
            archive,
            root.join("downloads")
                .join(format!("{}-{ARCHIVE}", &hash[..16])),
        )
        .unwrap();
        install(&say, "").unwrap();
        say("installed");
        if let Err(error) = start(&say) {
            panic!("{error}\n{}", logs(200).unwrap_or_default());
        }
        let running = status().unwrap();
        say(&format!("healthy: {} at {}", running.healthy, running.url));
        assert!(running.installed && running.running && running.healthy);
        assert!(!running.update_available);
        assert!(!session().unwrap().token.is_empty());
        vault_proof().unwrap();
        assert!(!logs(50).unwrap().is_empty());
        assert!(
            !data(&root).join("local-secret").exists(),
            "the app's secret does not stay on the disk"
        );
        stop(&say).unwrap();
        say("stopped");
        let stopped = status().unwrap();
        assert!(stopped.installed && !stopped.running && !stopped.healthy);
        assert_eq!(processes(&root, false).unwrap(), 0);
        wake(&say).unwrap();
        assert!(!status().unwrap().healthy, "a stop by the user holds");
        start(&say).unwrap();
        say("started again");
        // Killed, as when Windows ends it: the next start repairs it.
        assert!(processes(&root, true).unwrap() > 0);
        thread::sleep(Duration::from_secs(1));
        assert!(!status().unwrap().healthy);
        wake(&say).unwrap();
        say("woken after a kill");
        assert!(status().unwrap().healthy);
        session().unwrap();
        if std::env::var_os("FLOQ_NATIVE_KEEP").is_some() {
            return;
        }
        remove(false).unwrap();
        assert!(!status().unwrap().installed);
        assert!(data(&root).join("pg").is_dir(), "the data stays");
        remove(true).unwrap();
        assert!(!root.exists());
        say("removed");
    }
}
