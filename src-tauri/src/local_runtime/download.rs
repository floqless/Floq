//! Downloads the engines for WSL and Native. An interrupted download goes on where it stopped.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

use futures_util::StreamExt;
use reqwest::{Client, StatusCode, header};

/// Tries in a row that brought nothing new before giving up.
const ATTEMPTS: u32 = 5;

fn part_of(target: &Path) -> PathBuf {
    let mut name = target.as_os_str().to_owned();
    name.push(".part");
    name.into()
}

/// Where a download goes when Windows, or a program that guards files, does not let Floq write into its own folder.
fn fallback_of(target: &Path) -> Option<PathBuf> {
    Some(
        std::env::temp_dir()
            .join("floq-downloads")
            .join(target.file_name()?),
    )
}

/// Downloads `url` to `target` and returns where it is: `target`, or the temporary folder when `target` cannot be written.
/// The file appears only when it is complete. The caller checks its hash.
pub fn fetch(
    url: &str,
    target: &Path,
    on_progress: &dyn Fn(u64, u64),
) -> Result<PathBuf, String> {
    match fetch_to(url, target, on_progress) {
        Ok(()) => Ok(target.to_owned()),
        Err(Stopped::Other(message)) => Err(message),
        Err(Stopped::Disk(first)) => {
            let Some(other) = fallback_of(target).filter(|other| other != target) else {
                return Err(first);
            };
            match fetch_to(url, &other, on_progress) {
                Ok(()) => Ok(other),
                Err(Stopped::Other(message)) => Err(message),
                Err(Stopped::Disk(second)) => Err(format!("{first}. {second}")),
            }
        }
    }
}

/// Removes a finished download and its folder, which holds nothing else.
pub fn discard(archive: &Path) {
    let _ = fs::remove_file(archive);
    if let Some(folder) = archive.parent() {
        let _ = fs::remove_dir(folder);
    }
}

enum Stopped {
    /// The place cannot be written; another one may work.
    Disk(String),
    Other(String),
}

fn fetch_to(url: &str, target: &Path, on_progress: &dyn Fn(u64, u64)) -> Result<(), Stopped> {
    if target.is_file() {
        return Ok(());
    }
    let part = part_of(target);
    let disk = |e: std::io::Error| {
        Stopped::Disk(format!(
            "Could not save the download in {}: {e}",
            target.parent().unwrap_or(target).display()
        ))
    };
    let size = || fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    tauri::async_runtime::block_on(async {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| Stopped::Other(e.to_string()))?;
        let mut failures = 0;
        loop {
            // Every time: the folder may be gone again.
            if let Some(parent) = target.parent() {
                patiently(|| fs::create_dir_all(parent))
                    .await
                    .map_err(disk)?;
            }
            let before = size();
            match attempt(&client, url, &part, before, on_progress).await {
                Ok(()) => break,
                Err(Failure::Final(message)) => return Err(Stopped::Other(message)),
                Err(Failure::Disk(error)) => {
                    failures = if size() > before { 1 } else { failures + 1 };
                    if !passes(&error) || failures >= ATTEMPTS {
                        return Err(disk(error));
                    }
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
                Err(Failure::Again(message)) => {
                    failures = if size() > before { 1 } else { failures + 1 };
                    if failures >= ATTEMPTS {
                        return Err(Stopped::Other(format!(
                            "The download stopped: {message}. Try again to continue where it stopped"
                        )));
                    }
                    tokio::time::sleep(Duration::from_secs(u64::from(failures) * 2)).await;
                }
            }
        }
        // A virus scanner reads the fresh file and holds it for a moment.
        patiently(|| fs::rename(&part, target)).await.map_err(disk)
    })
}

/// Refusals that end by themselves: another program holds the file or removes the folder right now.
fn passes(error: &std::io::Error) -> bool {
    // 32 and 33: Windows' sharing and lock violations.
    matches!(
        error.kind(),
        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::NotFound
    ) || (cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33)))
}

async fn patiently<T>(work: impl Fn() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut last = work();
    for _ in 0..20 {
        match &last {
            Err(error) if passes(error) => {}
            _ => break,
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
        last = work();
    }
    last
}

enum Failure {
    Again(String),
    Disk(std::io::Error),
    Final(String),
}

async fn attempt(
    client: &Client,
    url: &str,
    part: &Path,
    have: u64,
    on_progress: &dyn Fn(u64, u64),
) -> Result<(), Failure> {
    let again = |e: reqwest::Error| Failure::Again(e.without_url().to_string());
    let mut request = client.get(url);
    if have > 0 {
        request = request.header(header::RANGE, format!("bytes={have}-"));
    }
    let response = request.send().await.map_err(again)?;
    let status = response.status();
    let resumed = status == StatusCode::PARTIAL_CONTENT;
    if status == StatusCode::RANGE_NOT_SATISFIABLE {
        // The part is not a piece of this file: start over.
        let _ = fs::remove_file(part);
        return Err(Failure::Again("the partial file was not usable".into()));
    }
    if status.is_client_error() {
        return Err(Failure::Final(format!(
            "The runtime for this version of Floq could not be downloaded (HTTP {})",
            status.as_u16()
        )));
    }
    if !status.is_success() {
        return Err(Failure::Again(format!("HTTP {}", status.as_u16())));
    }
    let mut done = if resumed { have } else { 0 };
    let total = response.content_length().map(|length| done + length);
    let disk = Failure::Disk;
    let mut file = patiently(|| {
        OpenOptions::new()
            .create(true)
            .write(true)
            .append(resumed)
            .truncate(!resumed)
            .open(part)
    })
    .await
    .map_err(disk)?;
    let mut chunks = response.bytes_stream();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(again)?;
        file.write_all(&chunk).map_err(disk)?;
        done += chunk.len() as u64;
        on_progress(done, total.unwrap_or(0));
    }
    if total.is_some_and(|total| done < total) {
        return Err(Failure::Again("the connection closed early".into()));
    }
    file.sync_all().map_err(disk)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Read, net::TcpListener, thread};

    #[test]
    fn an_interrupted_download_goes_on_where_it_stopped() {
        let body: Vec<u8> = (0..200_000u32).map(|n| n as u8).collect();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/file", listener.local_addr().unwrap());
        let served = body.clone();
        let server = thread::spawn(move || {
            let mut ranges = vec![];
            for turn in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0u8; 4096];
                let n = stream.read(&mut request).unwrap();
                let text = String::from_utf8_lossy(&request[..n]).to_lowercase();
                let from = text
                    .split("range: bytes=")
                    .nth(1)
                    .and_then(|rest| rest.split('-').next()?.parse::<usize>().ok())
                    .unwrap_or(0);
                ranges.push(from);
                let status = if from > 0 {
                    "206 Partial Content"
                } else {
                    "200 OK"
                };
                let rest = &served[from..];
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    rest.len()
                )
                .unwrap();
                // The first connection breaks in the middle.
                let send = if turn == 0 { &rest[..80_000] } else { rest };
                stream.write_all(send).unwrap();
            }
            ranges
        });
        let dir = std::env::temp_dir().join(format!("floq-download-{}", std::process::id()));
        let target = dir.join("file.bin");
        assert_eq!(fetch(&url, &target, &|_, _| {}).unwrap(), target);
        let ranges = server.join().unwrap();
        assert_eq!(ranges[0], 0);
        assert!(ranges[1] > 0, "the second request continues");
        assert!(fs::read(&target).unwrap() == body);
        fs::remove_dir_all(dir).unwrap();
    }

    /// Serves `body` to everyone who asks.
    fn serve(body: &'static [u8]) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/file", listener.local_addr().unwrap());
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0u8; 4096]);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(&[head.as_bytes(), body].concat());
            }
        });
        url
    }

    #[test]
    fn a_file_that_is_refused_for_a_moment_does_not_end_the_download() {
        let url = serve(b"engine");
        let dir = std::env::temp_dir().join(format!("floq-held-{}", std::process::id()));
        let target = dir.join("held.bin");
        // A folder in the place of the file: opening it is refused, as when another program holds it.
        fs::create_dir_all(part_of(&target)).unwrap();
        let part = part_of(&target);
        let other = thread::spawn(move || {
            thread::sleep(Duration::from_millis(900));
            fs::remove_dir(part).unwrap();
        });
        assert_eq!(fetch(&url, &target, &|_, _| {}).unwrap(), target);
        other.join().unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"engine");
        discard(&target);
        assert!(!dir.exists());
    }

    #[test]
    fn a_folder_that_cannot_be_written_is_replaced_by_the_temporary_one() {
        let url = serve(b"engine");
        // A file in the place of the folder.
        let blocked = std::env::temp_dir().join(format!("floq-blocked-{}", std::process::id()));
        fs::write(&blocked, "").unwrap();
        let name = format!("blocked-{}.bin", std::process::id());
        let saved = fetch(&url, &blocked.join(&name), &|_, _| {}).unwrap();
        assert_eq!(saved, std::env::temp_dir().join("floq-downloads").join(name));
        assert_eq!(fs::read(&saved).unwrap(), b"engine");
        discard(&saved);
        fs::remove_file(blocked).unwrap();
    }
}
