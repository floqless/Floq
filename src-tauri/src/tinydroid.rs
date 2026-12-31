use sha2::{Digest, Sha256};
use std::{
    net::TcpListener,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::PathBuf,
    process::{Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use tauri::{Manager, WebviewWindow};
use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};

struct Device {
    _job: OwnedHandle,
    owner: String,
    adb: Option<(PathBuf, String)>,
}
static DEVICE: Mutex<Option<Device>> = Mutex::new(None);
const SHA256: &str = "2035c381c9cf29477d0e88c756f5b0a9f5a50f51f13d9f76e729f3fa45cb31f0";

fn job() -> windows::core::Result<OwnedHandle> {
    // Keep the emulator and the processes it starts for other apps in one lifetime.
    unsafe {
        let handle = CreateJobObjectW(None, windows::core::PCWSTR::null())?;
        let owned = OwnedHandle::from_raw_handle(handle.0);
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&info) as u32,
        )?;
        Ok(owned)
    }
}

fn launch(
    home: PathBuf,
    data: PathBuf,
    owner: String,
    online: bool,
    debug: bool,
) -> Result<String, String> {
    let dir = home.join("Tinydroid");
    let exe = dir.join("tinydroid-v0.11.5.exe");
    let bytes = std::fs::read(&exe)
        .map_err(|_| "Install TinyDroid 0.11.5 in your home folder under Tinydroid")?;
    if format!("{:x}", Sha256::digest(bytes)) != SHA256
        || !dir.join("image/system/framework/tinydroid.dex").is_file()
    {
        return Err(
            "Expected the official TinyDroid 0.11.5 Windows ZIP, including its image folder".into(),
        );
    }
    let mut slot = DEVICE.lock().map_err(|_| "Device unavailable")?;
    if slot.is_some() {
        return Err("Close the other TinyDroid panel first".into());
    }
    let reserve = || TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string());
    let viewer = reserve()?;
    let port = viewer.local_addr().map_err(|e| e.to_string())?.port();
    let mut cmd = Command::new(exe);
    cmd.current_dir(dir)
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .arg("--serve")
        .arg(port.to_string())
        .arg("--data")
        .arg(data)
        .arg(if online { "--net" } else { "--offline" });
    let adb = if debug {
        let path = home.join("AppData/Local/Android/Sdk/platform-tools/adb.exe");
        if !path.is_file() {
            return Err("Install Android SDK Platform-Tools or turn off agent controls".into());
        }
        let adb_port = reserve()?.local_addr().map_err(|e| e.to_string())?.port();
        cmd.arg("--adb").arg(adb_port.to_string());
        Some((path, format!("127.0.0.1:{adb_port}")))
    } else {
        cmd.arg("--no-adb");
        None
    };
    let handle = job().map_err(|e| e.to_string())?;
    drop(viewer);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    // Both handles are valid until the end of this call.
    if let Err(e) = unsafe {
        AssignProcessToJobObject(
            HANDLE(handle.as_raw_handle()),
            HANDLE(child.as_raw_handle()),
        )
    } {
        let _ = child.kill();
        return Err(e.to_string());
    }
    *slot = Some(Device {
        _job: handle,
        owner,
        adb,
    });
    Ok(format!("http://127.0.0.1:{port}/"))
}

fn release(owner: &str) {
    if let Ok(mut slot) = DEVICE.lock() {
        if slot.as_ref().is_some_and(|s| s.owner == owner) {
            *slot = None;
        }
    }
}

#[tauri::command]
pub async fn tiny_start(
    window: WebviewWindow,
    owner: String,
    online: bool,
    debug: bool,
) -> Result<String, String> {
    super::require_main(&window)?;
    let home = window.path().home_dir().map_err(|e| e.to_string())?;
    let data = window
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("TinyDroid");
    std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let id = owner.clone();
    let url = tauri::async_runtime::spawn_blocking(move || launch(home, data, id, online, debug))
        .await
        .map_err(|e| e.to_string())??;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(800))
        .build()
        .map_err(|e| e.to_string())?;
    for _ in 0..50 {
        if let Ok(response) = client.get(&url).send().await {
            if response
                .text()
                .await
                .unwrap_or_default()
                .contains("<title>Tinydroid</title>")
            {
                return Ok(url);
            }
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    release(&owner);
    Err("TinyDroid did not start. Close any existing TinyDroid instance and retry.".into())
}

#[tauri::command]
pub fn tiny_stop(window: WebviewWindow, owner: String) -> Result<(), String> {
    super::require_main(&window)?;
    release(&owner);
    Ok(())
}

// Never accept arbitrary adb commands or shell syntax from a session.
fn input(args: &[String]) -> Result<Vec<String>, String> {
    let words = |s: &str| s.split_whitespace().map(String::from).collect::<Vec<_>>();
    match args.first().map(String::as_str) {
        Some("read") if args.len() == 1 => Ok(words("uiautomator dump /dev/tty")),
        Some("shot") if args.len() == 1 => Ok(Vec::new()),
        Some("open") if args.len() == 2 && valid_package(&args[1]) => Ok(vec![
            "monkey".into(),
            "-p".into(),
            args[1].clone(),
            "-c".into(),
            "android.intent.category.LAUNCHER".into(),
            "1".into(),
        ]),
        Some("back") if args.len() == 1 => Ok(words("input keyevent 4")),
        Some("home") if args.len() == 1 => Ok(words("input keyevent 3")),
        Some("enter") if args.len() == 1 => Ok(words("input keyevent 66")),
        Some("tap" | "swipe")
            if args.len() == if args[0] == "tap" { 3 } else { 5 }
                && args[1..]
                    .iter()
                    .all(|n| n.parse::<u16>().is_ok_and(|x| x < 10000)) =>
        {
            let mut v = words("input");
            v.extend_from_slice(args);
            Ok(v)
        }
        Some("type")
            if args.len() == 2
                && args[1].len() <= 8192
                && regex::Regex::new(r"\A[\p{L}\p{M}\p{N} ._@-]+\z")
                    .unwrap()
                    .is_match(&args[1]) =>
        {
            let mut v = words("input text");
            v.push(args[1].replace(' ', "%s"));
            Ok(v)
        }
        _ => Err(
            "Use read, shot, open PACKAGE, tap X Y, swipe X Y X Y, type TEXT, enter, back or home"
                .into(),
        ),
    }
}

fn valid_package(s: &str) -> bool {
    let parts: Vec<_> = s.split('.').collect();
    s.len() <= 255
        && parts.len() >= 2
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.as_bytes()[0].is_ascii_alphabetic()
                && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
}

// Installation is deliberately outside the agent action allowlist. The path
// comes only from the Windows file picker, never from a renderer argument.
#[tauri::command]
pub async fn tiny_install(window: WebviewWindow, owner: String) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    super::require_main(&window)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Install APK on TinyDroid")
        .add_filter("Android package", &["apk"])
        .pick_file(move |file| {
            let _ = tx.send(file);
        });
    let Some(file) = rx.await.map_err(|_| "File picker closed")? else {
        return Ok(false);
    };
    let apk = file.into_path().map_err(|_| "Select a local APK")?;
    if !apk.is_absolute()
        || !apk.is_file()
        || !apk
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("apk"))
    {
        return Err("Select an APK file".into());
    }
    let (path, target) = DEVICE
        .lock()
        .map_err(|_| "No device")?
        .as_ref()
        .filter(|d| d.owner == owner)
        .and_then(|d| d.adb.clone())
        .ok_or("Device closed")?;
    let run = |args: Vec<&str>, install: bool| {
        let mut cmd = tokio::process::Command::new(&path);
        cmd.creation_flags(0x08000000).kill_on_drop(true).args(args);
        if install {
            cmd.arg(&apk);
        }
        async move {
            tokio::time::timeout(
                Duration::from_secs(if install { 90 } else { 4 }),
                cmd.output(),
            )
            .await
            .map_err(|_| "ADB timeout".to_owned())?
            .map_err(|e| e.to_string())
        }
    };
    run(vec!["connect", &target], false).await?;
    let output = run(vec!["-s", &target, "install", "-r"], true).await?;
    if !output.status.success()
        || !String::from_utf8_lossy(&output.stdout)
            .lines()
            .any(|l| l.trim() == "Success")
    {
        return Err(
            "TinyDroid did not confirm installation. Check APK compatibility and signing.".into(),
        );
    }
    Ok(true)
}

#[tauri::command]
pub async fn tiny_action(
    window: WebviewWindow,
    owner: String,
    args: Vec<String>,
) -> Result<String, String> {
    super::require_main(&window)?;
    let action = input(&args)?;
    let (path, target) = DEVICE
        .lock()
        .map_err(|_| "No device")?
        .as_ref()
        .filter(|d| d.owner == owner)
        .and_then(|d| d.adb.clone())
        .ok_or("Agent controls are off")?;
    let run = |params: Vec<String>| {
        let mut cmd = tokio::process::Command::new(&path);
        cmd.creation_flags(0x08000000)
            .kill_on_drop(true)
            .args(params);
        async move {
            tokio::time::timeout(Duration::from_secs(4), cmd.output())
                .await
                .map_err(|_| "ADB timeout".to_owned())?
                .map_err(|e| e.to_string())
        }
    };
    let execute = |action: &[String]| {
        let mut params = vec!["-s".into(), target.clone()];
        if action.is_empty() {
            params.extend(["exec-out".into(), "screencap".into(), "-p".into()]);
        } else {
            params.push("shell".into());
            params.extend_from_slice(action);
        }
        run(params)
    };
    // Only retry a failure that happened before command delivery.
    let opening = args[0] == "open";
    let check = if opening {
        vec!["pm".into(), "path".into(), args[1].clone()]
    } else {
        action.clone()
    };
    let mut output = execute(&check).await?;
    let err = String::from_utf8_lossy(&output.stderr);
    if !output.status.success()
        && (err.contains("not found") || err.contains("offline") || err.contains("no devices"))
    {
        run(vec!["connect".into(), target.clone()]).await?;
        output = execute(&check).await?;
    }
    if opening {
        if !output.status.success() || !output.stdout.starts_with(b"package:") {
            return Err(format!("Could not confirm installation of {}. Check the package name and device connection.", args[1]));
        }
        let launch = execute(&action).await?;
        if !launch.status.success() {
            return Err("Installed, but the launcher failed".into());
        }
        let dump = input(&["read".into()])?;
        for _ in 0..3 {
            tokio::time::sleep(Duration::from_millis(450)).await;
            let xml = execute(&dump).await?;
            if xml.status.success()
                && String::from_utf8_lossy(&xml.stdout)
                    .contains(&format!(" package=\"{}\"", args[1]))
            {
                return Ok(format!("Installed and visible: {}", args[1]));
            }
        }
        return Err("Installed, but opening was not confirmed. Check with read or shot.".into());
    }
    if !output.status.success() {
        return Err("ADB action failed. Check that the app is debuggable.".into());
    }
    if action.is_empty() {
        if output.stdout.len() > 9 * 1024 * 1024 || !output.stdout.starts_with(b"\x89PNG\r\n\x1a\n")
        {
            return Err("Invalid or oversized screenshot".into());
        }
        return Ok(format!(
            "png:{}",
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, output.stdout)
        ));
    }
    if args[0] == "read" {
        return compact_screen(&String::from_utf8_lossy(&output.stdout));
    }
    Ok("Sent".into())
}

fn compact_screen(xml: &str) -> Result<String, String> {
    let node = regex::Regex::new(r"<node\s+([^>]*)>").unwrap();
    let attr = regex::Regex::new(r#"([\w-]+)="([^"]*)""#).unwrap();
    let mut out = String::new();
    for tag in node.captures_iter(xml) {
        let values: std::collections::HashMap<_, _> = attr
            .captures_iter(&tag[1])
            .map(|m| (m.get(1).unwrap().as_str(), m.get(2).unwrap().as_str()))
            .collect();
        let get = |key: &str| values.get(key).copied().unwrap_or("");
        let secret = get("password") != "false";
        let class = get("class").rsplit('.').next().unwrap_or("");
        let mut line = format!("{} {} {}", get("package"), class, get("bounds"));
        if secret {
            line.push_str(" password [redacted]");
        } else {
            for key in ["text", "content-desc", "resource-id"] {
                if !get(key).is_empty() {
                    line.push_str(&format!(" {}={:?}", key, get(key)));
                }
            }
        }
        for key in ["clickable", "focused", "checked", "scrollable"] {
            if get(key) == "true" {
                line.push(' ');
                line.push_str(key);
            }
        }
        if out.len() + line.len() > 15000 {
            out.push_str("[truncated: scroll or use shot]");
            break;
        }
        out.push_str(&line);
        out.push('\n');
    }
    if out.is_empty() {
        Err("No accessible nodes. Try shot.".into())
    } else {
        Ok(out)
    }
}

#[test]
fn private_screen() {
    let xml = r#"<node text="private value" password="true" content-desc="hidden"/><node text="public" password="false"/>"#;
    let out = compact_screen(xml).unwrap();
    assert!(!out.contains("private") && !out.contains("hidden") && out.contains("public"));
    assert!(compact_screen(&xml.repeat(1000))
        .unwrap()
        .contains("[truncated"));
    assert!(input(&["open".into(), "com.unify.app".into()]).is_ok());
    assert!(input(&["open".into(), "com.unify.app;id".into()]).is_err());
    assert!(input(&["type".into(), "a\u{e7}\u{e3}o".into()]).is_ok());
    assert!(input(&["type".into(), "a\nid".into()]).is_err());
    assert!(input(&["shot".into(), "extra".into()]).is_err());
}

#[test]
fn only_supported_input() {
    assert!(input(&["tap".into(), "100".into(), "200".into()]).is_ok());
    assert!(input(&["tap".into(), "1;exit".into(), "2".into()]).is_err());
    assert!(input(&["type".into(), "a&b".into()]).is_err());
    assert!(input(&["shell".into()]).is_err());
}
