//! Updates from GitHub Releases, installed the way Haze (github.com/aprius/Haze,
//! MIT) does: download the bare executable (Windows) or disk image (macOS),
//! check it against the digest GitHub publishes, move the running copy aside,
//! put the new one in its place and restart. No installer runs.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::{
    logger::Logger,
    util::{hex, now_iso, truncate},
    VERSION,
};

const REPOSITORY: &str = "VirtueSky/Model-Bridge";
const MAX_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub received: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Idle,
    Checking,
    UpToDate,
    Available,
    Downloading,
    /// The new version is in place; it runs after a restart.
    Installed,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub current: &'static str,
    /// This copy can replace itself.
    pub supported: bool,
    pub status: Phase,
    pub latest: Option<String>,
    pub name: Option<String>,
    pub notes: String,
    pub published_at: Option<String>,
    pub page_url: String,
    /// `bundle` = installed by the app, `page` = opens the release page.
    pub install_kind: Option<&'static str>,
    pub size: Option<u64>,
    pub skipped: bool,
    pub progress: Option<Progress>,
    pub error: Option<String>,
    pub error_code: Option<&'static str>,
    pub checked_at: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Failure {
    pub code: &'static str,
    pub message: String,
}
fn failure(code: &'static str, message: impl Into<String>) -> Failure {
    Failure { code, message: message.into() }
}
type Result<T> = std::result::Result<T, Failure>;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    assets: Vec<Asset>,
}
#[derive(Deserialize, Clone)]
struct Asset {
    name: String,
    browser_download_url: String,
    size: u64,
    /// `sha256:<hex>`, computed by GitHub on upload.
    digest: Option<String>,
}

/// Name of the file this copy replaces itself with; also in release.yml.
pub fn asset_name(version: &str) -> String {
    if cfg!(target_os = "macos") {
        format!("ModelBridge_{version}_universal.dmg")
    } else {
        format!("ModelBridge_{version}_x64.exe")
    }
}

fn parts(v: &str) -> [u64; 3] {
    let core = v.trim().trim_start_matches(['v', 'V']).split(['-', '+']).next().unwrap_or_default();
    let mut n = core.split('.').map(|p| p.parse().unwrap_or(0));
    [(); 3].map(|()| n.next().unwrap_or(0))
}
fn newer(a: &str, b: &str) -> bool {
    parts(a) > parts(b)
}

/// What gets replaced: the running .exe, or the .app it runs from.
fn target() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let target = if cfg!(target_os = "macos") {
        exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"))?.to_path_buf()
    } else if cfg!(windows) {
        exe
    } else {
        return None;
    };
    // The new copy is staged beside the old one, so the swap is a rename.
    crate::artifacts::writable(target.parent()?).then_some(target)
}

pub struct Updates {
    log: Logger,
    api: String,
    /// Only files under this address are ever installed.
    downloads: String,
    http: reqwest::Client,
    status: Mutex<Status>,
    asset: Mutex<Option<Asset>>,
    /// One check or download at a time.
    op: tokio::sync::Mutex<()>,
}

impl Updates {
    /// `packaged`: development builds only link to the release page.
    /// `test_server` replaces GitHub in test runs.
    pub fn new(log: Logger, packaged: bool, test_server: Option<String>) -> Self {
        let page = format!("https://github.com/{REPOSITORY}/releases");
        let packaged = packaged || test_server.is_some();
        let api = format!("https://api.github.com/repos/{REPOSITORY}/releases/latest");
        let (api, downloads) = match test_server {
            Some(url) => (format!("{url}/latest"), format!("{url}/download/")),
            None => (api, format!("{page}/download/")),
        };
        Updates {
            log,
            http: reqwest::Client::builder()
                .user_agent("ModelBridge")
                .pool_max_idle_per_host(0)
                .connect_timeout(Duration::from_secs(15))
                .build()
                .unwrap_or_default(),
            api,
            downloads,
            status: Mutex::new(Status {
                current: VERSION,
                supported: packaged && target().is_some(),
                status: Phase::Idle,
                latest: None,
                name: None,
                notes: String::new(),
                published_at: None,
                page_url: page,
                install_kind: None,
                size: None,
                skipped: false,
                progress: None,
                error: None,
                error_code: None,
                checked_at: None,
            }),
            asset: Default::default(),
            op: Default::default(),
        }
    }

    pub fn status(&self) -> Status {
        self.status.lock().clone()
    }

    async fn latest(&self) -> Result<Release> {
        let get = self.http.get(&self.api).header("Accept", "application/vnd.github+json").timeout(Duration::from_secs(15));
        let res = get.send().await.map_err(|_| failure("HTTP", "Could not reach GitHub to check for updates."))?;
        match res.status().as_u16() {
            200 => {}
            404 => return Err(failure("NO_RELEASE", "No release has been published on GitHub yet.")),
            403 | 429 => return Err(failure("RATE_LIMITED", "GitHub is rate limiting update checks. Try again in a few minutes.")),
            s => return Err(failure("HTTP", format!("Could not check for updates (GitHub returned {s})."))),
        }
        res.json().await.map_err(|_| failure("INVALID", "GitHub did not return a valid release."))
    }

    /// Returns true when an automatic check found a version to tell the user about.
    pub async fn check(&self, manual: bool, skipped: Option<&str>, changed: &(dyn Fn() + Sync)) -> bool {
        let _op = self.op.lock().await;
        if self.status().status == Phase::Installed {
            return false; // waiting for the restart
        }
        let known = self.status().latest;
        self.status.lock().status = Phase::Checking;
        changed();
        let result = self.latest().await;
        let mut found = false;
        {
            let mut s = self.status.lock();
            s.checked_at = Some(now_iso());
            (s.error, s.error_code) = (None, None);
            match result {
                Err(e) => {
                    self.log.warn("update check failed", json!({ "manual": manual, "err": e.message }));
                    s.status = Phase::Error;
                    s.error_code = Some(e.code);
                    s.error = Some(e.message);
                }
                Ok(r) => {
                    let latest = r.tag_name.trim_start_matches(['v', 'V']).to_string();
                    let wanted = asset_name(&latest);
                    let asset = r.assets.into_iter().find(|a| a.name == wanted);
                    let available = newer(&latest, VERSION);
                    s.status = if available { Phase::Available } else { Phase::UpToDate };
                    s.skipped = !manual && available && skipped == Some(&latest);
                    found = !manual && available && !s.skipped && known.as_ref() != Some(&latest);
                    s.install_kind = Some(if s.supported && asset.is_some() { "bundle" } else { "page" });
                    s.size = asset.as_ref().map(|a| a.size);
                    s.name = r.name.filter(|n| !n.is_empty()).or(Some(format!("v{latest}")));
                    s.notes = truncate(&r.body.unwrap_or_default(), 4000);
                    s.published_at = r.published_at;
                    if r.html_url.starts_with(&format!("https://github.com/{REPOSITORY}/")) {
                        s.page_url = r.html_url;
                    }
                    s.latest = Some(latest);
                    *self.asset.lock() = asset;
                }
            }
        }
        changed();
        found
    }

    pub fn skip(&self) -> Option<String> {
        let mut s = self.status.lock();
        s.skipped = s.latest.is_some();
        s.latest.clone()
    }

    /// Downloads the update and puts it in place of this copy.
    pub async fn install(&self, changed: &(dyn Fn() + Sync)) -> Result<()> {
        let _op = self.op.lock().await;
        let asset = self.asset.lock().clone();
        let s = self.status();
        if s.status == Phase::Installed {
            return Ok(());
        }
        let (Some(asset), Some(target), Phase::Available | Phase::Error) = (asset, target().filter(|_| s.supported), s.status) else {
            return Err(failure("INVALID", "No update can be installed by this copy of the app."));
        };
        let progress = |p: Option<Progress>| {
            let mut s = self.status.lock();
            s.status = Phase::Downloading;
            s.progress = p;
            (s.error, s.error_code) = (None, None);
            drop(s);
            changed();
        };
        progress(Some(Progress { received: 0, total: asset.size }));
        let result = async {
            let dir = target.parent().unwrap_or(Path::new("."));
            let file = self.download(&asset, dir, &|p| progress(Some(p))).await?;
            let place = tokio::task::spawn_blocking(move || put_in_place(file, &target)).await;
            place.unwrap_or_else(|e| Err(e.to_string())).map_err(|e| failure("DOWNLOAD", format!("Could not install the update: {e}")))
        }
        .await;
        {
            let mut s = self.status.lock();
            s.progress = None;
            match &result {
                Ok(()) => s.status = Phase::Installed,
                Err(e) => {
                    self.log.warn("update failed", json!({ "code": e.code, "err": e.message }));
                    s.status = Phase::Available;
                    s.error = Some(e.message.clone());
                    s.error_code = Some(e.code);
                }
            }
        }
        changed();
        if result.is_err() {
            tokio::spawn(async {
                for _ in 0..20 {
                    if remove_leftovers() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
            });
        }
        result
    }

    /// Downloads into `dir`, keeping the file only if size and SHA-256 match.
    async fn download(&self, asset: &Asset, dir: &Path, progress: &(dyn Fn(Progress) + Sync)) -> Result<tempfile::TempPath> {
        if !asset.browser_download_url.starts_with(&self.downloads) || asset.size > MAX_BYTES {
            return Err(failure("INVALID", "Invalid update file."));
        }
        self.fetch(asset, dir, progress).await
    }

    async fn fetch(&self, asset: &Asset, dir: &Path, progress: &(dyn Fn(Progress) + Sync)) -> Result<tempfile::TempPath> {
        let expected = asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).map(str::to_ascii_lowercase);
        let expected = expected.ok_or_else(|| failure("CHECKSUM", "The release has no SHA-256 checksum for this file."))?;
        let broken = |e: &dyn std::fmt::Display| failure("DOWNLOAD", format!("Could not download the update ({e})."));
        let get = self.http.get(&asset.browser_download_url).timeout(Duration::from_secs(30 * 60));
        let mut res = get.send().await.map_err(|e| broken(&e.without_url()))?;
        if !res.status().is_success() {
            return Err(broken(&res.status()));
        }
        let mut file = tempfile::Builder::new().prefix(STAGED).tempfile_in(dir).map_err(|e| broken(&e))?;
        let mut hash = Sha256::new();
        let (mut received, mut reported) = (0u64, 0u64);
        while let Some(chunk) = res.chunk().await.map_err(|e| broken(&e.without_url()))? {
            received += chunk.len() as u64;
            if received > asset.size {
                break;
            }
            hash.update(&chunk);
            file.write_all(&chunk).map_err(|e| broken(&e))?;
            // About every percent: smooth without flooding the page.
            if received - reported >= (asset.size / 100).max(64 * 1024) {
                reported = received;
                progress(Progress { received, total: asset.size });
            }
        }
        if received != asset.size {
            return Err(failure("DOWNLOAD", "The download is incomplete. Try again."));
        }
        if hex(&hash.finalize()) != expected {
            return Err(failure("CHECKSUM", "SHA-256 mismatch; the update was discarded."));
        }
        file.as_file().sync_all().map_err(|e| broken(&e))?;
        Ok(file.into_temp_path())
    }
}

const REPLACED: &str = ".replaced";

/// Windows lets a running .exe be renamed but not overwritten.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn swap_exe(staged: tempfile::TempPath, exe: &Path) -> std::result::Result<(), String> {
    let stamp = chrono::Utc::now().timestamp_millis();
    let aside = PathBuf::from(format!("{}.{stamp}{REPLACED}", exe.display()));
    std::fs::rename(exe, &aside).map_err(|e| e.to_string())?;
    if let Err(e) = staged.persist(exe) {
        let _ = std::fs::rename(&aside, exe);
        return Err(e.to_string());
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn put_in_place(staged: tempfile::TempPath, exe: &Path) -> std::result::Result<(), String> {
    swap_exe(staged, exe)
}

#[cfg(target_os = "macos")]
fn put_in_place(dmg: tempfile::TempPath, app: &Path) -> std::result::Result<(), String> {
    use std::process::Command;
    let run = |c: &mut Command| -> std::result::Result<(), String> {
        let o = c.output().map_err(|e| e.to_string())?;
        if o.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&o.stderr).trim().to_string())
        }
    };
    let tmp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mount = tmp.path().join("mnt");
    std::fs::create_dir(&mount).map_err(|e| e.to_string())?;
    let parent = app.parent().ok_or("the app has no parent folder")?;
    let (staged, old) = (parent.join(".ModelBridge-update.app"), parent.join(".ModelBridge-old.app"));
    for left in [&staged, &old] {
        let _ = std::fs::remove_dir_all(left);
    }
    let attach = ["attach", "-nobrowse", "-readonly", "-noautoopen", "-quiet", "-mountpoint"];
    run(Command::new("hdiutil").args(attach).arg(&mount).arg(&dmg))?;
    let copied = run(Command::new("ditto").arg(mount.join("ModelBridge.app")).arg(&staged));
    let _ = Command::new("hdiutil").args(["detach", "-force", "-quiet"]).arg(&mount).status();
    copied?;
    let _ = Command::new("xattr").args(["-dr", "com.apple.quarantine"]).arg(&staged).status();
    if let Err(e) = run(Command::new("codesign").args(["--verify", "--deep", "--strict"]).arg(&staged)) {
        let _ = std::fs::remove_dir_all(&staged);
        return Err(e);
    }
    std::fs::rename(app, &old).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&staged, app) {
        let _ = std::fs::rename(&old, app);
        return Err(e.to_string());
    }
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

const STAGED: &str = ".modelbridge-update-";

/// Deletes copies that earlier updates moved aside and unfinished downloads.
/// Returns false if some are still in use: an old copy running as a client's
/// bridge, or a download a virus scanner is reading.
pub fn remove_leftovers() -> bool {
    let Some(target) = target() else { return true };
    let (Some(dir), Some(name)) = (target.parent(), target.file_name()) else { return true };
    let name = name.to_string_lossy();
    let mut clean = true;
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let file = e.file_name();
        let file = file.to_string_lossy();
        if file.starts_with(STAGED) || (file.starts_with(&*name) && file.ends_with(REPLACED)) {
            clean &= std::fs::remove_file(e.path()).is_ok();
        }
    }
    clean
}

/// Starts the new copy once this process has ended.
pub fn spawn_relaunch() -> std::result::Result<(), String> {
    let target = target().ok_or("this copy cannot update itself")?;
    let pid = std::process::id();
    let mut cmd = if cfg!(windows) {
        let path = target.to_string_lossy().replace('\'', "''");
        let script = format!("Wait-Process -Id {pid} -ErrorAction SilentlyContinue; Start-Process -FilePath '{path}'");
        let mut c = crate::proc::hidden("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
        c
    } else {
        let mut c = std::process::Command::new("/bin/sh");
        c.args(["-c", r#"while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; exec open "$2""#, "sh", &pid.to_string()]);
        c.arg(&target);
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut c, 0);
        c
    };
    let null = std::process::Stdio::null;
    cmd.stdin(null()).stdout(null()).stderr(null()).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::sha256_hex;

    #[test]
    fn compares_versions() {
        assert!(newer("v0.2.0", "0.1.9") && newer("0.1.10", "0.1.9") && newer("1.0", "0.9.9"));
        assert!(!newer("0.1.4", "0.1.4") && !newer("0.1.3", "0.1.4") && !newer("0.1.4-beta.1", "0.1.4"));
    }

    #[test]
    fn swaps_and_keeps_the_old_copy_aside() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("ModelBridge.exe");
        std::fs::write(&exe, "old").unwrap();
        let mut staged = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
        staged.write_all(b"new").unwrap();
        swap_exe(staged.into_temp_path(), &exe).unwrap();
        assert_eq!(std::fs::read_to_string(&exe).unwrap(), "new");
        let aside = std::fs::read_dir(dir.path()).unwrap().flatten().find(|e| e.file_name().to_string_lossy().ends_with(REPLACED));
        assert_eq!(std::fs::read_to_string(aside.unwrap().path()).unwrap(), "old");
    }

    #[tokio::test]
    async fn keeps_only_a_verified_download() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/x", l.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let (mut s, _) = l.accept().await.unwrap();
                let _ = s.read(&mut [0; 2048]).await;
                let _ = s.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 4\r\nconnection: close\r\n\r\ndata").await;
            }
        });
        let u = Updates::new(Logger::new(None, "", false), true, None);
        let dir = tempfile::tempdir().unwrap();
        let asset = |size: u64, digest: Option<String>| Asset { name: "x".into(), browser_download_url: url.clone(), size, digest };
        let good = Some(format!("sha256:{}", sha256_hex(b"data")));
        assert!(u.fetch(&asset(4, good.clone()), dir.path(), &|_| {}).await.is_ok());
        for (a, code) in [
            (asset(4, Some(format!("sha256:{}", sha256_hex(b"evil")))), "CHECKSUM"),
            (asset(4, None), "CHECKSUM"),
            (asset(9, good.clone()), "DOWNLOAD"),
        ] {
            assert_eq!(u.fetch(&a, dir.path(), &|_| {}).await.unwrap_err().code, code);
        }
        // Only files of this repository are ever installed.
        assert_eq!(u.download(&asset(4, good), dir.path(), &|_| {}).await.unwrap_err().code, "INVALID");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0, "nothing left behind");
    }
}
