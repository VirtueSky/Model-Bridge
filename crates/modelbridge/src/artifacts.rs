//! Image files inside the user's output folder: canonical containment checks,
//! unique names, never overwrites.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;

use crate::{
    error::{Code, Error, Result},
    util::{contains_path, local_day, real_path},
};

static RELATIVE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d{4}-\d{2}-\d{2}/art_[0-9A-Za-z]{10,40}\.(png|jpg|webp)$").unwrap());

pub struct Stored {
    pub relative_path: String,
    pub absolute_path: String,
    pub size: usize,
}

fn io(message: impl Into<String>) -> Error {
    Error::new(Code::ArtifactIoError, message)
}

fn extension(mime: &str) -> Option<&'static str> {
    match mime {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

/// Magic bytes, so stored files really are the declared type.
fn sniff(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("image/png")
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn real_root(dir: &str) -> Result<PathBuf> {
    real_path(Path::new(dir))
        .ok()
        .filter(|p| p.is_dir())
        .ok_or_else(|| io("The configured artifact output directory does not exist or is not accessible."))
}

pub fn writable(dir: &Path) -> bool {
    tempfile::tempfile_in(dir).is_ok()
}

pub fn check_writable(dir: &str) -> Result<()> {
    if writable(&real_root(dir)?) {
        Ok(())
    } else {
        Err(io("The configured artifact output directory is not writable."))
    }
}

pub fn write(dir: &str, id: &str, data: &[u8], mime: &str, max: usize) -> Result<Stored> {
    let ext = extension(mime).ok_or_else(|| io(format!("Unsupported artifact type: {mime}.")))?;
    if data.is_empty() || data.len() > max {
        return Err(io(format!("Artifact size {} bytes is outside the allowed range (max {max}).", data.len())));
    }
    if sniff(data) != Some(mime) {
        return Err(io(format!("Provider returned data that is not a valid {mime} image.")));
    }
    let root = real_root(dir)?;
    let day = local_day();
    let day_dir = root.join(&day);
    let real_day = std::fs::create_dir_all(&day_dir)
        .and_then(|()| real_path(&day_dir))
        .map_err(|e| io("Could not create the artifact folder.").cause(e))?;
    if real_day != day_dir {
        return Err(io("Refusing to write outside the authorized output directory (symlink or junction detected)."));
    }
    let failed = |e: std::io::Error| io("Writing the artifact file failed.").cause(e);
    let file = real_day.join(format!("{id}.{ext}"));
    let mut tmp = tempfile::Builder::new().prefix(".mb-").tempfile_in(&real_day).map_err(failed)?;
    tmp.write_all(data).and_then(|()| tmp.as_file().sync_all()).map_err(failed)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = tmp.as_file().set_permissions(std::fs::Permissions::from_mode(0o644));
    }
    tmp.persist_noclobber(&file).map_err(|e| failed(e.error))?;
    Ok(Stored { relative_path: format!("{day}/{id}.{ext}"), absolute_path: file.to_string_lossy().into(), size: data.len() })
}

pub fn absolute(dir: &str, relative: &str) -> PathBuf {
    relative.split('/').fold(PathBuf::from(dir), |p, part| p.join(part))
}

/// Canonical path of an existing artifact, refusing anything outside `dir`.
pub fn resolve(dir: &str, relative: &str) -> Result<PathBuf> {
    if !RELATIVE_RE.is_match(relative) {
        return Err(io("Invalid artifact path."));
    }
    let root = real_root(dir)?;
    let real = real_path(&absolute(&root.to_string_lossy(), relative))
        .map_err(|_| io("The artifact file no longer exists (it may have been moved or deleted)."))?;
    if !contains_path(&root, &real) {
        return Err(io("Refusing to read outside the authorized output directory."));
    }
    Ok(real)
}

pub fn read(dir: &str, relative: &str) -> Result<Vec<u8>> {
    std::fs::read(resolve(dir, relative)?).map_err(|e| io("Reading the artifact file failed.").cause(e))
}

pub fn remove(dir: &str, relative: &str) -> Result<()> {
    match resolve(dir, relative) {
        Ok(p) => Ok(std::fs::remove_file(p)?),
        Err(_) if RELATIVE_RE.is_match(relative) && !absolute(dir, relative).exists() => Ok(()),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_once_and_refuses_bad_data_and_paths() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path().to_str().unwrap();
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1];
        let s = write(d, "art_0123456789", &png, "image/png", 100).unwrap();
        assert_eq!(read(d, &s.relative_path).unwrap(), png);
        assert!(write(d, "art_0123456789", &png, "image/png", 100).is_err(), "never overwrites");
        assert!(write(d, "art_0123456780", b"nope", "image/png", 100).is_err());
        assert!(write(d, "art_0123456780", &png, "image/png", 4).is_err());
        assert!(read(d, "../secret.png").is_err());
        remove(d, &s.relative_path).unwrap();
        remove(d, &s.relative_path).unwrap();
        assert!(read(d, &s.relative_path).is_err());
    }
}
