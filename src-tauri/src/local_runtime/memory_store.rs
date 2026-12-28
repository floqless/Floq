//! Where a local runtime keeps agent memory: a Dragonfly that Floq runs beside it, the user's own Redis or Dragonfly, or nowhere.
//! The user's database is asked for a reply and for search support first, so a typo shows in the setup form and not later as "Offline".
use serde::Deserialize;
use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpStream, ToSocketAddrs},
    time::Duration,
};
use tauri::Url;

const TIMEOUT: Duration = Duration::from_secs(5);
/// The user's computer as seen from the runtime container (see `extra_hosts` in docker-compose.local.yml).
const HOST_FROM_CONTAINER: &str = "host.docker.internal";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MemoryStore {
    /// Floq runs Dragonfly next to the runtime.
    Dragonfly,
    /// The user's own database, reachable from this computer.
    External {
        url: String,
    },
    Off,
}

pub fn parse_url(raw: &str) -> Result<Url, String> {
    let hint = "Enter an address like redis://:password@host:6379";
    let url = Url::parse(raw.trim()).map_err(|_| hint.to_string())?;
    let has_host = url.host_str().is_some_and(|host| !host.is_empty());
    if !matches!(url.scheme(), "redis" | "rediss") || !has_host {
        return Err(hint.into());
    }
    if percent_decode(url.password().unwrap_or_default()).is_none()
        || percent_decode(url.username()).is_none()
    {
        return Err("The user name or password in the address is not valid text".into());
    }
    // Search indexes exist only in database 0, in Redis and in Dragonfly.
    if !matches!(url.path(), "" | "/" | "/0") {
        return Err("Agent memory needs database 0: remove the number after the port".into());
    }
    Ok(url)
}

fn is_this_computer(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    host == "localhost" || host == "[::1]" || host.starts_with("127.")
}

/// For an engine without a database of its own (WSL and Native): the checked address, or empty for no agent memory.
pub fn checked_url(store: Option<&MemoryStore>) -> Result<String, String> {
    let Some(MemoryStore::External { url }) = store else {
        return Ok(String::new());
    };
    let url = parse_url(url)?;
    check(&url)?;
    // The loader in WSL takes no quotes.
    Ok(url.to_string().replace('\'', "%27"))
}

/// The hosts at which WSL may find the database. "localhost" is WSL itself there, unless its network mirrors Windows';
/// Windows is then at the address of the default route.
pub fn wsl_hosts(url: &Url, gateway: Option<&str>) -> Vec<String> {
    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_matches(['[', ']'])
        .to_owned();
    let gateway = gateway.filter(|_| is_this_computer(url)).map(str::to_owned);
    std::iter::once(host).chain(gateway).collect()
}

/// The same address for use inside the runtime container, where "localhost" would be the container itself.
pub fn url_for_container(url: &Url) -> Result<String, String> {
    let mut url = url.clone();
    if is_this_computer(&url) {
        url.set_host(Some(HOST_FROM_CONTAINER))
            .map_err(|e| e.to_string())?;
    }
    Ok(url.to_string())
}

/// Connects from this computer. A TLS address (rediss://) is only checked for an open port.
pub fn check(url: &Url) -> Result<(), String> {
    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_matches(['[', ']'])
        .to_string();
    let addresses = (host.as_str(), url.port().unwrap_or(6379))
        .to_socket_addrs()
        .map_err(|_| "The database host was not found. Check the address".to_string())?;
    let mut stream = addresses
        .into_iter()
        .find_map(|address| TcpStream::connect_timeout(&address, TIMEOUT).ok())
        .ok_or("The database did not answer. Check that it is running and the port is right")?;
    if url.scheme() == "rediss" {
        return Ok(());
    }
    let lost = |_| "The database closed the connection. Check the address and password".to_string();
    stream.set_read_timeout(Some(TIMEOUT)).map_err(lost)?;
    stream.set_write_timeout(Some(TIMEOUT)).map_err(lost)?;
    let mut replies = BufReader::new(stream.try_clone().map_err(lost)?);
    let mut ask = |args: &[&str]| -> Result<String, String> {
        stream.write_all(&command(args)).map_err(lost)?;
        let mut line = String::new();
        replies.read_line(&mut line).map_err(lost)?;
        if line.is_empty() {
            return Err(
                "The database closed the connection. Check the address and password".into(),
            );
        }
        Ok(line)
    };
    let user = percent_decode(url.username()).unwrap_or_default();
    let password = percent_decode(url.password().unwrap_or_default()).unwrap_or_default();
    if !password.is_empty() {
        let reply = if user.is_empty() {
            ask(&["AUTH", &password])?
        } else {
            ask(&["AUTH", &user, &password])?
        };
        if !reply.starts_with('+') {
            return Err("The database refused the user name or password".into());
        }
    }
    let reply = ask(&["PING"])?;
    if reply.starts_with("-NOAUTH") {
        return Err("The database needs a password: redis://:password@host:6379".into());
    }
    if !reply.starts_with("+PONG") {
        return Err("This address does not answer like Redis or Dragonfly".into());
    }
    // Last command: its reply may span lines, and only the first one matters.
    if ask(&["FT._LIST"])?.starts_with('-') {
        return Err("This database has no search support, which agent memory needs. Use Dragonfly or Redis 8 or newer, with a user that may run search commands".into());
    }
    Ok(())
}

fn command(args: &[&str]) -> Vec<u8> {
    let mut out = format!("*{}\r\n", args.len());
    for arg in args {
        out.push_str(&format!("${}\r\n{arg}\r\n", arg.len()));
    }
    out.into_bytes()
}

pub fn percent_decode(value: &str) -> Option<String> {
    let mut out = Vec::with_capacity(value.len());
    let mut bytes = value.bytes();
    while let Some(byte) = bytes.next() {
        if byte != b'%' {
            out.push(byte);
            continue;
        }
        let high = char::from(bytes.next()?).to_digit(16)?;
        let low = char::from(bytes.next()?).to_digit(16)?;
        out.push((high * 16 + low) as u8);
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, thread};

    /// Answers one line per command, in order, and returns what it was sent.
    fn database(replies: &'static [&'static str]) -> (u16, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut input = BufReader::new(stream.try_clone().unwrap());
            let mut seen = String::new();
            for reply in replies {
                let mut line = String::new();
                input.read_line(&mut line).unwrap();
                let count: usize = line.trim()[1..].parse().unwrap();
                for _ in 0..count {
                    let mut value = String::new();
                    input.read_line(&mut value).unwrap();
                    value.clear();
                    input.read_line(&mut value).unwrap();
                    seen.push_str(value.trim());
                    seen.push(' ');
                }
                stream.write_all(reply.as_bytes()).unwrap();
            }
            seen
        });
        (port, server)
    }

    #[test]
    fn addresses_are_validated() {
        for good in [
            "redis://localhost:6379",
            " rediss://user:p%40ss@db.example.com ",
            "redis://h/0",
        ] {
            assert!(parse_url(good).is_ok(), "{good}");
        }
        for bad in [
            "",
            "localhost:6379",
            "http://h:6379",
            "redis://",
            "redis://h:6379/2",
            "redis://:%zz@h",
        ] {
            assert!(parse_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn this_computer_is_reachable_from_the_container() {
        let map = |raw: &str| url_for_container(&parse_url(raw).unwrap()).unwrap();
        for host in ["localhost", "LOCALHOST", "127.0.0.1", "[::1]"] {
            assert_eq!(
                map(&format!("redis://:pw@{host}:6380")),
                "redis://:pw@host.docker.internal:6380"
            );
        }
        assert_eq!(map("redis://db.lan:6379"), "redis://db.lan:6379");
    }

    #[test]
    fn wsl_looks_for_this_computer_at_two_addresses() {
        let hosts = |raw: &str| wsl_hosts(&parse_url(raw).unwrap(), Some("172.20.0.1"));
        assert_eq!(hosts("redis://localhost:6379"), ["localhost", "172.20.0.1"]);
        assert_eq!(hosts("redis://[::1]:6379"), ["::1", "172.20.0.1"]);
        assert_eq!(hosts("redis://db.lan:6379"), ["db.lan"]);
    }

    #[test]
    fn engines_without_a_database_get_an_address_or_nothing() {
        assert_eq!(checked_url(None).unwrap(), "");
        assert_eq!(checked_url(Some(&MemoryStore::Off)).unwrap(), "");
        assert_eq!(checked_url(Some(&MemoryStore::Dragonfly)).unwrap(), "");
        let (port, server) = database(&["+OK\r\n", "+PONG\r\n", "*0\r\n"]);
        let url = format!("redis://:it's@127.0.0.1:{port}");
        let checked = checked_url(Some(&MemoryStore::External { url })).unwrap();
        assert_eq!(checked, format!("redis://:it%27s@127.0.0.1:{port}"));
        assert!(server.join().unwrap().starts_with("AUTH it's "));
    }

    #[test]
    fn a_database_with_search_is_accepted_with_its_decoded_password() {
        let (port, server) = database(&["+OK\r\n", "+PONG\r\n", "*0\r\n"]);
        let url = parse_url(&format!("redis://:p%40ss@127.0.0.1:{port}")).unwrap();
        check(&url).unwrap();
        assert_eq!(server.join().unwrap(), "AUTH p@ss PING FT._LIST ");
    }

    #[test]
    fn unusable_databases_are_explained() {
        let cases: [(&str, &'static [&'static str], &str); 3] = [
            (":x@", &["-WRONGPASS invalid\r\n"], "refused"),
            ("", &["-NOAUTH required\r\n"], "needs a password"),
            (
                "",
                &["+PONG\r\n", "-ERR unknown command\r\n"],
                "no search support",
            ),
        ];
        for (login, replies, expected) in cases {
            let (port, server) = database(replies);
            let url = parse_url(&format!("redis://{login}127.0.0.1:{port}")).unwrap();
            let error = check(&url).unwrap_err();
            assert!(error.contains(expected), "{error}");
            server.join().unwrap();
        }
    }
}
