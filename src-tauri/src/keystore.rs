//! On-device API key storage.
//!
//! Non-Android (desktop preview/tests): plaintext key file, mode 0600, in the
//! app-private config dir.
//! Android: AES-256-GCM ciphertext on disk; the encryption key is a
//! non-exportable AndroidKeyStore key created by the Kotlin `KeyStoreCipher`
//! class and invoked over JNI. Legacy plaintext files are migrated on first
//! read (re-encrypted in place, so the plaintext file is gone).
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

// shortcut: plaintext on disk (0600, app-private dir) on non-Android only; Android uses AndroidKeyStore AES-GCM.
const COMMENT: &str = "# shortcut: plaintext key, upgrade to Android Keystore / stronghold";
const ENC_MAGIC: &str = "# orbit-enc:v1 android-keystore aes-256-gcm";

/// Cipher seam: real implementation is AndroidKeyStore via JNI, tests use a mock.
pub trait KeyCipher {
    fn encrypt(&self, plaintext: &str) -> io::Result<String>;
    fn decrypt(&self, ciphertext: &str) -> io::Result<String>;
}

#[cfg(target_os = "android")]
struct AndroidKeyStoreCipher;

#[cfg(target_os = "android")]
impl KeyCipher for AndroidKeyStoreCipher {
    fn encrypt(&self, plaintext: &str) -> io::Result<String> {
        android_jni::call("encrypt", plaintext)
    }

    fn decrypt(&self, ciphertext: &str) -> io::Result<String> {
        android_jni::call("decrypt", ciphertext)
    }
}

#[cfg(target_os = "android")]
mod android_jni {
    use jni::objects::{JObject, JString, JValue};
    use jni::{JNIEnv, JavaVM};
    use std::io;
    use std::sync::OnceLock;

    const CLASS: &str = "de/st0pfen/openroutermobile/KeyStoreCipher";
    const SIGNATURE: &str = "(Ljava/lang/String;)Ljava/lang/String;";

    static VM: OnceLock<JavaVM> = OnceLock::new();

    fn jvm() -> io::Result<&'static JavaVM> {
        if let Some(vm) = VM.get() {
            return Ok(vm);
        }
        let ctx = ndk_context::android_context();
        // SAFETY: ndk-context provides the process-wide JavaVM created by the app runtime.
        let vm = unsafe { JavaVM::from_raw(ctx.vm().cast()) }
            .map_err(|e| io::Error::new(io::ErrorKind::Other, format!("jni vm: {e}")))?;
        Ok(VM.get_or_init(|| vm))
    }

    // `FindClass` from a native (Rust) thread uses the system class loader and
    // cannot see app classes, so resolve the class through the Android context's
    // class loader explicitly.
    fn load_class<'a>(env: &mut JNIEnv<'a>) -> jni::errors::Result<jni::objects::JClass<'a>> {
        let ctx = ndk_context::android_context();
        // SAFETY: ndk-context exposes the process-wide Context as a global JNI ref;
        // forgetting the wrapper keeps us from deleting that global reference.
        let ctx_obj = unsafe { JObject::from_raw(ctx.context().cast()) };
        let loader = env.call_method(
            &ctx_obj,
            "getClassLoader",
            "()Ljava/lang/ClassLoader;",
            &[],
        )?;
        std::mem::forget(ctx_obj);
        let loader_obj = loader.l()?;
        let name = env.new_string(CLASS.replace('/', "."))?;
        let cls = env.call_method(
            &loader_obj,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[JValue::Object(&name)],
        )?;
        Ok(cls.l()?.into())
    }

    fn invoke(env: &mut JNIEnv, method: &str, input: &str) -> jni::errors::Result<String> {
        let jinput = env.new_string(input)?;
        let input_obj = JObject::from(jinput);
        let obj = JValue::Object(&input_obj);
        let cls = load_class(env)?;
        let result = env.call_static_method(cls, method, SIGNATURE, &[obj])?;
        let out = result.l()?;
        let jout = JString::from(out);
        let text: String = env.get_string(&jout)?.into();
        Ok(text)
    }

    pub(super) fn call(method: &str, input: &str) -> io::Result<String> {
        let vm = jvm()?;
        let mut env = vm
            .attach_current_thread()
            .map_err(|e| io::Error::new(io::ErrorKind::Other, format!("jni attach: {e}")))?;
        invoke(&mut env, method, input)
            .map_err(|e| io::Error::new(io::ErrorKind::Other, format!("keystore {method}: {e}")))
    }
}

#[cfg(target_os = "android")]
static ANDROID_CIPHER: AndroidKeyStoreCipher = AndroidKeyStoreCipher;

fn active_cipher() -> Option<&'static dyn KeyCipher> {
    #[cfg(target_os = "android")]
    {
        Some(&ANDROID_CIPHER)
    }
    #[cfg(not(target_os = "android"))]
    {
        None
    }
}

fn parse_plaintext(text: &str) -> Option<String> {
    let key: String = text
        .lines()
        .filter(|l| !l.trim_start().starts_with('#'))
        .collect::<Vec<_>>()
        .join("")
        .trim()
        .to_string();
    if key.is_empty() {
        None
    } else {
        Some(key)
    }
}

fn encrypted_payload(text: &str) -> Option<&str> {
    let mut lines = text.lines().map(str::trim);
    if lines.next() != Some(ENC_MAGIC) {
        return None;
    }
    lines.find(|l| !l.is_empty())
}

pub fn read_key(path: &Path) -> Option<String> {
    read_key_with(path, active_cipher())
}

fn read_key_with(path: &Path, cipher: Option<&dyn KeyCipher>) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    if let Some(payload) = encrypted_payload(&text) {
        let cipher = cipher?;
        let key = cipher.decrypt(payload).ok()?;
        let key = key.trim().to_string();
        return if key.is_empty() { None } else { Some(key) };
    }
    let key = parse_plaintext(&text)?;
    // Legacy plaintext: migrate to encrypted storage in place on Android.
    if let Some(cipher) = cipher {
        let _ = write_key_with(path, &key, Some(cipher));
    }
    Some(key)
}

/// Reject empty keys and keys containing whitespace or control characters.
/// Keys are persisted on a single line; embedded newlines would corrupt the
/// file and spaces are never part of valid OpenRouter API/management keys.
pub fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty() {
        return Err("key must not be empty".to_string());
    }
    if key.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("key must not contain whitespace or control characters".to_string());
    }
    if !(20..=512).contains(&key.len()) {
        return Err(format!(
            "key must be 20 to 512 characters long (got {})",
            key.len()
        ));
    }
    if !key.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return Err("key must contain only printable ASCII characters".to_string());
    }
    Ok(())
}

fn tmp_path(path: &Path) -> PathBuf {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("key");
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    dir.join(format!(".{name}.tmp-{}", std::process::id()))
}

/// Write the key atomically: write a mode-0600 temp file in the same directory
/// and rename it over the target, so readers never see a truncated file and a
/// pre-existing file can't keep looser permissions.
pub fn write_key(path: &Path, key: &str) -> io::Result<()> {
    write_key_with(path, key, active_cipher())
}

fn write_key_with(path: &Path, key: &str, cipher: Option<&dyn KeyCipher>) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = tmp_path(path);
    let _ = fs::remove_file(&tmp);
    let content = match cipher {
        Some(c) => format!("{ENC_MAGIC}\n{}\n", c.encrypt(key)?),
        None => format!("{COMMENT}\n{key}\n"),
    };
    let result = write_and_rename(&tmp, path, &content);
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(unix)]
fn write_and_rename(tmp: &Path, path: &Path, content: &str) -> io::Result<()> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(tmp)?;
    // 0600 is enforced even if a stale temp file somehow existed.
    f.set_permissions(fs::Permissions::from_mode(0o600))?;
    write!(f, "{content}")?;
    f.flush()?;
    f.sync_all()?;
    drop(f);
    fs::rename(tmp, path)
}

#[cfg(not(unix))]
fn write_and_rename(tmp: &Path, path: &Path, content: &str) -> io::Result<()> {
    fs::write(tmp, content)?;
    fs::rename(tmp, path)
}

pub fn clear_key(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orm-keystore-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir.join("key")
    }

    /// Reversible fake cipher: proves the encryption seam and format without Android.
    struct MockCipher;

    impl KeyCipher for MockCipher {
        fn encrypt(&self, plaintext: &str) -> io::Result<String> {
            let hex: String = plaintext.bytes().map(|b| format!("{b:02x}")).collect();
            Ok(format!("mock:{hex}"))
        }

        fn decrypt(&self, ciphertext: &str) -> io::Result<String> {
            let hex = ciphertext
                .strip_prefix("mock:")
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "bad mock token"))?;
            if hex.len() % 2 != 0 {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "bad hex"));
            }
            let bytes: Result<Vec<u8>, _> = (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16))
                .collect();
            String::from_utf8(
                bytes.map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?,
            )
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
        }
    }

    const MOCK_KEY_A: &str = "MOCKKEYALPHA0123456789ABCDEFGHIJ";
    const MOCK_KEY_B: &str = "MOCKKEYBRAVO0123456789ABCDEFGHIJ";

    #[test]
    fn cipher_roundtrip_hides_plaintext_and_requires_cipher() {
        let path = tmp("cipher-roundtrip");
        let mock = MockCipher;
        write_key_with(&path, MOCK_KEY_A, Some(&mock)).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.starts_with(ENC_MAGIC));
        assert!(!raw.contains(MOCK_KEY_A));
        assert_eq!(
            read_key_with(&path, Some(&mock)),
            Some(MOCK_KEY_A.to_string())
        );
        // Without a cipher the encrypted file cannot be read.
        assert_eq!(read_key_with(&path, None), None);
        clear_key(&path).unwrap();
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn legacy_plaintext_is_migrated_on_read() {
        let path = tmp("cipher-migrate");
        let mock = MockCipher;
        write_key_with(&path, MOCK_KEY_B, None).unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains(MOCK_KEY_B));
        assert_eq!(
            read_key_with(&path, Some(&mock)),
            Some(MOCK_KEY_B.to_string())
        );
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.starts_with(ENC_MAGIC));
        assert!(!raw.contains(MOCK_KEY_B));
        // Second read decrypts and still yields the key.
        assert_eq!(
            read_key_with(&path, Some(&mock)),
            Some(MOCK_KEY_B.to_string())
        );
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn roundtrip_reads_trimmed_key_and_writes_comment() {
        let path = tmp("roundtrip");
        assert_eq!(read_key(&path), None);
        write_key(&path, "  sk-or-test-123  ").unwrap();
        assert_eq!(read_key(&path), Some("sk-or-test-123".to_string()));
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.starts_with("# shortcut:"));
        assert!(raw.contains("sk-or-test-123"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        clear_key(&path).unwrap();
        assert_eq!(read_key(&path), None);
        clear_key(&path).unwrap(); // idempotent
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn validate_key_accepts_plain_key_and_rejects_whitespace() {
        assert!(validate_key("sk-or-v1-0123456789abcdef0123456789").is_ok());
        assert!(validate_key("my-management-key_12").is_ok());
        assert!(validate_key("non-prefixed_key-with+allowed/chars=").is_ok());
        assert!(validate_key("").is_err());
        assert!(validate_key("sk-or-v1-0123456789abcdef 0123456789").is_err());
        assert!(validate_key("sk-or-v1-0123456789abcdef\ndef0123456789").is_err());
        assert!(validate_key("sk-or-v1-0123456789abcdef\r\ndef0123456789").is_err());
        assert!(validate_key("sk-or-v1-0123456789abcdef\tdef0123456789").is_err());
    }

    #[test]
    fn validate_key_enforces_length_and_ascii_charset() {
        assert!(validate_key(&"a".repeat(19)).is_err());
        assert!(validate_key(&"a".repeat(20)).is_ok());
        assert!(validate_key(&"a".repeat(512)).is_ok());
        assert!(validate_key(&"a".repeat(513)).is_err());
        assert!(validate_key(&format!("sk-or-{}", "ä".repeat(20))).is_err());
        assert!(validate_key(&format!("sk-or-{}", "a\u{7f}".repeat(20))).is_err());
    }

    #[test]
    fn write_key_enforces_mode_0600_on_preexisting_file_and_roundtrips() {
        let path = tmp("preexisting-mode");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "old").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        }
        write_key(&path, "sk-or-v1-roundtrip").unwrap();
        assert_eq!(read_key(&path), Some("sk-or-v1-roundtrip".to_string()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        // Atomic write leaves no temp files behind.
        let entries: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["key".to_string()]);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
