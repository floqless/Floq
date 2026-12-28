//! Current-user protected local runtime secrets and the exact local-mode proof format.

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
#[cfg(windows)]
use std::path::Path;
#[cfg(test)]
use std::time::{SystemTime, UNIX_EPOCH};
use std::{fs, io, path::PathBuf};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

type HmacSha256 = Hmac<Sha256>;

#[derive(Deserialize, Serialize, Zeroize, ZeroizeOnDrop)]
pub struct RuntimeSecrets {
    pub better_auth_secret: String,
    pub encryption_key: String,
    pub local_secret: String,
    /// The user's own Redis or Dragonfly for agent memory; may hold a password. Empty: no agent memory.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub memory_url: String,
}

impl RuntimeSecrets {
    pub fn create() -> Result<Self, String> {
        Ok(Self {
            better_auth_secret: super::docker::random_hex_32()?,
            encryption_key: super::docker::random_hex_32()?,
            local_secret: super::docker::random_hex_32()?,
            memory_url: String::new(),
        })
    }

    /// The loader accepts these values through stdin only. Do not log or display the result.
    /// `memory_url` is the address as WSL sees it.
    pub fn loader_input(&self, port: u16, memory_url: &str) -> Zeroizing<Vec<u8>> {
        let mut text = format!(
            "BETTER_AUTH_SECRET={}\nFLOQ_ENCRYPTION_KEY={}\nFLOQ_LOCAL_SECRET={}\nFLOQ_PORT={}\n",
            self.better_auth_secret, self.encryption_key, self.local_secret, port
        );
        // Only when there is one: the loader of an earlier engine does not know it.
        if !memory_url.is_empty() {
            text.push_str(&format!("FLOQ_REDIS_URL={memory_url}\n"));
        }
        Zeroizing::new(text.into_bytes())
    }

    fn valid(&self) -> bool {
        [
            &self.better_auth_secret,
            &self.encryption_key,
            &self.local_secret,
        ]
        .into_iter()
        .all(|value| {
            value.len() >= 32
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"+/=_-".contains(&b))
        }) && (self.memory_url.is_empty()
            || super::memory_store::parse_url(&self.memory_url).is_ok())
    }
}

/// HMAC-SHA256 over UTF-8 text parts joined by `|`, as runtime/src/localMode.ts expects.
pub fn local_proof(secret_text: &str, label: &str, parts: &[&str]) -> Result<String, String> {
    let mut message =
        String::with_capacity(label.len() + parts.iter().map(|s| s.len() + 1).sum::<usize>());
    message.push_str(label);
    for part in parts {
        message.push('|');
        message.push_str(part);
    }
    let mut mac = HmacSha256::new_from_slice(secret_text.trim_end().as_bytes())
        .map_err(|_| "Invalid local proof key".to_string())?;
    mac.update(message.as_bytes());
    Ok(mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

pub trait Protector {
    fn protect(&self, plaintext: &[u8]) -> Result<Zeroizing<Vec<u8>>, String>;
    fn unprotect(&self, ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>, String>;
}

pub struct SecretStore<P> {
    path: PathBuf,
    protector: P,
}
impl<P: Protector> SecretStore<P> {
    pub fn new(path: PathBuf, protector: P) -> Self {
        Self { path, protector }
    }

    pub fn load_or_create(&self) -> Result<RuntimeSecrets, String> {
        match fs::read(&self.path) {
            Ok(ciphertext) => {
                if ciphertext.is_empty() || ciphertext.len() > 64 * 1024 {
                    return Err("Protected runtime secrets file has an invalid size".into());
                }
                let plaintext = self.protector.unprotect(&ciphertext)?;
                let secrets: RuntimeSecrets = serde_json::from_slice(&plaintext)
                    .map_err(|_| "Protected runtime secrets are invalid".to_string())?;
                if !secrets.valid() {
                    return Err("Protected runtime secrets have invalid values".into());
                }
                Ok(secrets)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let secrets = RuntimeSecrets::create()?;
                if let Some(parent) = self.path.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                let plaintext =
                    Zeroizing::new(serde_json::to_vec(&secrets).map_err(|e| e.to_string())?);
                let ciphertext = self.protector.protect(&plaintext)?;
                let mut temp = self.path.clone();
                temp.set_extension("bin.tmp");
                fs::write(&temp, ciphertext).map_err(|e| e.to_string())?;
                match fs::rename(&temp, &self.path) {
                    Ok(()) => Ok(secrets),
                    Err(_rename_error) if self.path.exists() => {
                        let _ = fs::remove_file(temp);
                        self.load_or_create()
                    }
                    Err(rename_error) => Err(rename_error.to_string()),
                }
            }
            Err(error) => Err(error.to_string()),
        }
    }

    /// Replaces the memory address and keeps the keys, which open the user's data.
    pub fn set_memory_url(&self, url: &str) -> Result<(), String> {
        let mut secrets = self.load_or_create()?;
        if secrets.memory_url == url {
            return Ok(());
        }
        secrets.memory_url = url.to_owned();
        let plaintext = Zeroizing::new(serde_json::to_vec(&secrets).map_err(|e| e.to_string())?);
        let temp = self.path.with_extension("bin.tmp");
        fs::write(&temp, self.protector.protect(&plaintext)?).map_err(|e| e.to_string())?;
        fs::rename(&temp, &self.path).map_err(|e| e.to_string())
    }

    pub fn load_existing(&self) -> Result<RuntimeSecrets, String> {
        let ciphertext = fs::read(&self.path)
            .map_err(|_| "Protected runtime secrets are unavailable".to_string())?;
        if ciphertext.is_empty() || ciphertext.len() > 64 * 1024 {
            return Err("Protected runtime secrets file has an invalid size".into());
        }
        let plaintext = self.protector.unprotect(&ciphertext)?;
        let secrets: RuntimeSecrets = serde_json::from_slice(&plaintext)
            .map_err(|_| "Protected runtime secrets are invalid".to_string())?;
        if !secrets.valid() {
            return Err("Protected runtime secrets have invalid values".into());
        }
        Ok(secrets)
    }
}

#[cfg(windows)]
pub struct DpapiProtector;
#[cfg(windows)]
impl Protector for DpapiProtector {
    fn protect(&self, plaintext: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
        dpapi_transform(plaintext, true)
    }
    fn unprotect(&self, ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
        dpapi_transform(ciphertext, false)
    }
}

#[cfg(windows)]
fn dpapi_transform(input: &[u8], protect: bool) -> Result<Zeroizing<Vec<u8>>, String> {
    use std::{ffi::c_void, slice};
    use windows::{
        Win32::{
            Foundation::{HLOCAL, LocalFree},
            Security::Cryptography::{
                CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
            },
        },
        core::PCWSTR,
    };
    use zeroize::Zeroize;
    let input_blob = CRYPT_INTEGER_BLOB {
        cbData: input
            .len()
            .try_into()
            .map_err(|_| "Runtime secrets are too large")?,
        pbData: input.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let result = unsafe {
        if protect {
            CryptProtectData(
                &input_blob,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input_blob,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    }
    .map_err(|_| {
        "Windows could not protect or unprotect Floq runtime secrets with DPAPI".to_string()
    });
    result?;
    let bytes = Zeroizing::new(unsafe {
        slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
    });
    if !protect {
        unsafe {
            slice::from_raw_parts_mut(output.pbData, output.cbData as usize).zeroize();
        }
    }
    unsafe {
        LocalFree(Some(HLOCAL(output.pbData as *mut c_void)));
    }
    Ok(bytes)
}

/// Windows `secrets.bin` store, bound by DPAPI to the current interactive user.
#[cfg(windows)]
pub fn load_or_create_windows(path: &Path) -> Result<RuntimeSecrets, String> {
    SecretStore::new(path.to_owned(), DpapiProtector).load_or_create()
}

/// The user's choice at setup. Empty: no agent memory.
#[cfg(windows)]
pub fn set_memory_url_windows(path: &Path, url: &str) -> Result<(), String> {
    SecretStore::new(path.to_owned(), DpapiProtector).set_memory_url(url)
}

#[cfg(windows)]
pub fn load_existing_windows(path: &Path) -> Result<RuntimeSecrets, String> {
    SecretStore::new(path.to_owned(), DpapiProtector).load_existing()
}

#[cfg(test)]
mod tests {
    use super::*;
    struct TestProtector;
    impl Protector for TestProtector {
        fn protect(&self, plaintext: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
            let mut output = b"FAKE".to_vec();
            output.extend(plaintext.iter().map(|b| b ^ 0xa5));
            Ok(Zeroizing::new(output))
        }
        fn unprotect(&self, ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
            let body = ciphertext
                .strip_prefix(b"FAKE")
                .ok_or_else(|| "tampered fake ciphertext".to_string())?;
            Ok(Zeroizing::new(body.iter().map(|b| b ^ 0xa5).collect()))
        }
    }

    #[test]
    fn fixed_local_proof_vectors_match_runtime_wire_format() {
        let secret = "0123456789abcdef0123456789abcdef";
        assert_eq!(
            local_proof(secret, "floq-health-v1", &["nonce-1"]).unwrap(),
            "13c3547ed399621900a69737abed530242d7890ef31932eaac6866e1dad2eea3"
        );
        assert_eq!(
            local_proof(secret, "floq-session-v1", &["nonce-1"]).unwrap(),
            "4172e7fe3b45626c3e4acb6b9220a17b0328a298b9ad46ca9bb0ae1a4e1be593"
        );
        assert_eq!(
            local_proof(secret, "floq-vault-v1", &["nonce-1", "export"]).unwrap(),
            "4046e86dc15aab605114f8a43b1d9977098ce6bf05b8a97527d941f0d1c2657b"
        );
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_current_user_round_trip_and_tamper_rejection() {
        let protector = DpapiProtector;
        let clear = b"floq DPAPI round trip";
        let protected = protector.protect(clear).unwrap();
        assert_ne!(protected.as_slice(), clear.as_slice());
        assert_eq!(
            protector.unprotect(&protected).unwrap().as_slice(),
            clear.as_slice()
        );
        let mut tampered = protected;
        tampered[0] ^= 0x80;
        assert!(protector.unprotect(&tampered).is_err());
    }

    #[test]
    fn loader_input_uses_stdin_key_names_and_port() {
        let secrets = RuntimeSecrets {
            better_auth_secret: "authsecret012345678901234567890123".into(),
            encryption_key: "encryptionkey0123456789012345678901".into(),
            local_secret: "localsecret012345678901234567890123".into(),
            memory_url: String::new(),
        };
        let with_memory = secrets.loader_input(8787, "redis://h:6379");
        assert!(with_memory.ends_with(b"FLOQ_PORT=8787\nFLOQ_REDIS_URL=redis://h:6379\n"));
        let loader_input = secrets.loader_input(8787, "");
        let text = String::from_utf8(loader_input.to_vec()).unwrap();
        assert!(text.starts_with("BETTER_AUTH_SECRET="));
        assert!(text.contains("\nFLOQ_ENCRYPTION_KEY="));
        assert!(text.contains("\nFLOQ_LOCAL_SECRET="));
        assert!(text.ends_with("\nFLOQ_PORT=8787\n"));
        assert!(!text.contains("DATABASE_URL"));
    }

    #[test]
    fn stored_file_is_protected_and_round_trips() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("floq-secret-test-{unique}.bin"));
        let store = SecretStore::new(path.clone(), TestProtector);
        let first = store.load_or_create().unwrap();
        let raw = fs::read(&path).unwrap();
        assert!(
            !raw.windows(first.local_secret.len())
                .any(|window| window == first.local_secret.as_bytes())
        );
        let second = store.load_or_create().unwrap();
        assert_eq!(first.local_secret, second.local_secret);
        assert!(second.memory_url.is_empty());
        store.set_memory_url("redis://:pw@localhost:6379").unwrap();
        let third = store.load_existing().unwrap();
        assert_eq!(third.memory_url, "redis://:pw@localhost:6379");
        assert_eq!(first.encryption_key, third.encryption_key, "the keys stay");
        store.set_memory_url("").unwrap();
        assert!(store.load_existing().unwrap().memory_url.is_empty());
        let raw = fs::read(&path).unwrap();
        let mut tampered = raw;
        tampered[0] ^= 1;
        fs::write(&path, tampered).unwrap();
        assert!(store.load_or_create().is_err());
        let _ = fs::remove_file(path);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConsentResult {
    Verified,
    Unavailable,
    Cancelled,
    Failed,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConsentError {
    Cancelled,
    Failed,
}

/// Implements the UX policy around Windows Hello; a native fallback is required when Hello is absent or remote.
pub fn resolve_consent(
    result: ConsentResult,
    remote: bool,
    fallback_confirmed: bool,
) -> Result<(), ConsentError> {
    if remote {
        return if fallback_confirmed {
            Ok(())
        } else {
            Err(ConsentError::Cancelled)
        };
    }
    match result {
        ConsentResult::Verified => Ok(()),
        ConsentResult::Unavailable => {
            if fallback_confirmed {
                Ok(())
            } else {
                Err(ConsentError::Cancelled)
            }
        }
        ConsentResult::Cancelled => Err(ConsentError::Cancelled),
        ConsentResult::Failed => Err(ConsentError::Failed),
    }
}

#[cfg(windows)]
pub fn is_remote_session() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_REMOTESESSION};
    unsafe { GetSystemMetrics(SM_REMOTESESSION) != 0 }
}

#[cfg(windows)]
pub async fn request_windows_hello(hwnd_handle: isize) -> Result<ConsentResult, String> {
    use windows::{
        Security::Credentials::UI::UserConsentVerificationResult,
        Win32::{
            Foundation::HWND,
            System::WinRT::{IUserConsentVerifierInterop, RoGetActivationFactory},
        },
        core::HSTRING,
    };
    if is_remote_session() {
        return Ok(ConsentResult::Unavailable);
    }
    let operation: windows_future::IAsyncOperation<UserConsentVerificationResult> = {
        let hwnd = HWND(hwnd_handle as *mut std::ffi::c_void);
        let factory: IUserConsentVerifierInterop = unsafe {
            RoGetActivationFactory(&HSTRING::from(
                "Windows.Security.Credentials.UI.UserConsentVerifier",
            ))
        }
        .map_err(|_| "Windows Hello is not available in this session".to_string())?;
        unsafe {
            factory.RequestVerificationForWindowAsync(
                hwnd,
                &HSTRING::from("Verify to unlock a Floq vault"),
            )
        }
        .map_err(|_| "Windows Hello could not be opened".to_string())?
    };
    let result = operation
        .await
        .map_err(|_| "Windows Hello verification failed".to_string())?;
    Ok(if result == UserConsentVerificationResult::Verified {
        ConsentResult::Verified
    } else if result == UserConsentVerificationResult::DeviceNotPresent
        || result == UserConsentVerificationResult::NotConfiguredForUser
        || result == UserConsentVerificationResult::DisabledByPolicy
    {
        ConsentResult::Unavailable
    } else if result == UserConsentVerificationResult::Canceled {
        ConsentResult::Cancelled
    } else {
        ConsentResult::Failed
    })
}

#[cfg(windows)]
pub fn native_consent_fallback(hwnd: windows::Win32::Foundation::HWND) -> bool {
    use windows::{
        Win32::UI::WindowsAndMessaging::{IDYES, MB_ICONWARNING, MB_YESNO, MessageBoxW},
        core::w,
    };
    unsafe {
        MessageBoxW(
            Some(hwnd),
            w!(
                "Windows Hello is unavailable. Setting up a Windows PIN adds protection. Continue with this unlocked Windows session?"
            ),
            w!("Floq vault"),
            MB_YESNO | MB_ICONWARNING,
        ) == IDYES
    }
}

#[cfg(test)]
mod consent_tests {
    use super::*;
    #[test]
    fn hello_present_absent_cancelled_and_remote_are_distinguished() {
        assert_eq!(
            resolve_consent(ConsentResult::Verified, false, false),
            Ok(())
        );
        assert_eq!(
            resolve_consent(ConsentResult::Unavailable, false, true),
            Ok(())
        );
        assert_eq!(
            resolve_consent(ConsentResult::Unavailable, false, false),
            Err(ConsentError::Cancelled)
        );
        assert_eq!(
            resolve_consent(ConsentResult::Cancelled, false, true),
            Err(ConsentError::Cancelled)
        );
        assert_eq!(resolve_consent(ConsentResult::Verified, true, true), Ok(()));
        assert_eq!(
            resolve_consent(ConsentResult::Verified, true, false),
            Err(ConsentError::Cancelled)
        );
    }
}
