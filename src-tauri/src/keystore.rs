//! Plaintext key file, mode 0600, in the app-private config dir.
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

// shortcut: plaintext on disk (0600, app-private dir); upgrade to Android Keystore / stronghold if keys must survive root or stronger at-rest protection is required.
const COMMENT: &str = "# shortcut: plaintext key, upgrade to Android Keystore / stronghold";

pub fn read_key(path: &Path) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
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
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = tmp_path(path);
    let _ = fs::remove_file(&tmp);
    let result = write_and_rename(&tmp, path, key);
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(unix)]
fn write_and_rename(tmp: &Path, path: &Path, key: &str) -> io::Result<()> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(tmp)?;
    // 0600 is enforced even if a stale temp file somehow existed.
    f.set_permissions(fs::Permissions::from_mode(0o600))?;
    writeln!(f, "{COMMENT}")?;
    writeln!(f, "{key}")?;
    f.flush()?;
    f.sync_all()?;
    drop(f);
    fs::rename(tmp, path)
}

#[cfg(not(unix))]
fn write_and_rename(tmp: &Path, path: &Path, key: &str) -> io::Result<()> {
    fs::write(tmp, format!("{COMMENT}\n{key}\n"))?;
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
