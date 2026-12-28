//! Plaintext key file, mode 0600, in the app-private config dir.
use std::fs;
use std::io::{self, Write};
use std::path::Path;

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

pub fn write_key(path: &Path, key: &str) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        // pre-existing files keep their old mode otherwise
        f.set_permissions(fs::Permissions::from_mode(0o600))?;
        writeln!(f, "{COMMENT}")?;
        writeln!(f, "{key}")?;
        f.flush()
    }
    #[cfg(not(unix))]
    {
        fs::write(path, format!("{COMMENT}\n{key}\n"))
    }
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
}
