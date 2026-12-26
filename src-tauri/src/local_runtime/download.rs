//! Downloads the runtime image for WSL. An interrupted download goes on where it stopped.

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

/// Puts `url` at `target`, which appears only when it is complete. The caller checks its hash.
pub fn fetch(url: &str, target: &Path, on_progress: &dyn Fn(u64, u64)) -> Result<(), String> {
    if target.is_file() {
        return Ok(());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let part = part_of(target);
    let size = || fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    tauri::async_runtime::block_on(async {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| e.to_string())?;
        let mut failures = 0;
        loop {
            let before = size();
            match attempt(&client, url, &part, before, on_progress).await {
                Ok(()) => return Ok(()),
                Err(Failure::Final(message)) => return Err(message),
                Err(Failure::Again(message)) => {
                    failures = if size() > before { 1 } else { failures + 1 };
                    if failures >= ATTEMPTS {
                        return Err(format!(
                            "The download stopped: {message}. Try again to continue where it stopped"
                        ));
                    }
                    tokio::time::sleep(Duration::from_secs(u64::from(failures) * 2)).await;
                }
            }
        }
    })?;
    fs::rename(&part, target).map_err(|e| e.to_string())
}

enum Failure {
    Again(String),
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
    let disk = |e: std::io::Error| Failure::Final(format!("Could not save the download: {e}"));
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(resumed)
        .truncate(!resumed)
        .open(part)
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
        fetch(&url, &target, &|_, _| {}).unwrap();
        let ranges = server.join().unwrap();
        assert_eq!(ranges[0], 0);
        assert!(ranges[1] > 0, "the second request continues");
        assert!(fs::read(&target).unwrap() == body);
        fs::remove_dir_all(dir).unwrap();
    }
}
