//! Running other programs: never through a shell, hidden console, and the whole
//! process tree dies when the caller stops waiting.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const MAX_OUTPUT: usize = 8 * 1024 * 1024;

pub type Env = BTreeMap<String, String>;

pub fn process_env() -> Env {
    std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect()
}

/// Removed before running a CLI provider, so it uses its own login and never
/// sees ModelBridge tokens.
const DENIED: [&str; 4] = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"];

/// `denied` entries ending in `*` are prefixes.
pub fn filter_env(base: &Env, denied: &[&str]) -> Env {
    let hit = |k: &str| {
        let k = if cfg!(windows) { k.to_uppercase() } else { k.to_string() };
        k.starts_with("MODELBRIDGE_")
            || DENIED.iter().chain(denied).any(|d| match d.strip_suffix('*') {
                Some(prefix) => k.starts_with(prefix),
                None => k == *d,
            })
    };
    base.iter().filter(|(k, _)| !hit(k)).map(|(k, v)| (k.clone(), v.clone())).collect()
}

pub fn is_executable(p: &Path) -> bool {
    let Ok(m) = std::fs::metadata(p) else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        m.is_file() && m.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    m.is_file()
}

/// Finds a program on PATH. On Windows only real `.exe` files count (a `.cmd`
/// needs a shell); Codex's npm shim is resolved to the binary it wraps.
pub fn find_executable(name: &str, env: &Env) -> Option<PathBuf> {
    let path = env.iter().find(|(k, _)| k.eq_ignore_ascii_case("PATH")).map(|(_, v)| v.as_str())?;
    for dir in std::env::split_paths(path).filter(|d| !d.as_os_str().is_empty()) {
        let exe = dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
        if is_executable(&exe) {
            return Some(exe);
        }
        if cfg!(windows) && name == "codex" && dir.join("codex.cmd").exists() {
            if let Some(exe) = codex_from_npm(&dir) {
                return Some(exe);
            }
        }
    }
    None
}

fn codex_from_npm(dir: &Path) -> Option<PathBuf> {
    let (triple, pkg) = if cfg!(target_arch = "aarch64") {
        ("aarch64-pc-windows-msvc", "codex-win32-arm64")
    } else {
        ("x86_64-pc-windows-msvc", "codex-win32-x64")
    };
    let openai = dir.join("node_modules").join("@openai");
    let nested = openai.join("codex").join("node_modules").join("@openai").join(pkg);
    [
        nested.join("vendor").join(triple).join("bin").join("codex.exe"),
        openai.join(pkg).join("vendor").join(triple).join("bin").join("codex.exe"),
        openai.join("codex").join("vendor").join(triple).join("codex").join("codex.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

/// A std command that never opens a console window.
pub fn hidden(exe: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    #[allow(unused_mut)]
    let mut c = std::process::Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

/// Windows children inherit every inheritable handle, so a background server
/// would keep the caller's output pipe open and the caller would wait forever.
pub fn keep_std_handles() {
    #[cfg(windows)]
    // SAFETY: only clears a flag on our own standard handles.
    unsafe {
        use windows_sys::Win32::{
            Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT},
            System::Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
        };
        for h in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            SetHandleInformation(GetStdHandle(h), HANDLE_FLAG_INHERIT, 0);
        }
    }
}

#[derive(Debug, Default)]
pub struct Output {
    /// `None` when killed.
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub too_large: bool,
}

/// Kills the process tree unless the process already ended, then removes its
/// scratch folder. Runs on a thread because dropping must not block.
struct Guard {
    pid: Option<u32>,
    scratch: Option<tempfile::TempDir>,
}

impl Drop for Guard {
    fn drop(&mut self) {
        let Some(pid) = self.pid.take() else { return };
        let scratch = self.scratch.take();
        std::thread::spawn(move || {
            kill_tree(pid);
            if let Some(dir) = scratch.map(|d| d.keep()) {
                for _ in 0..20 {
                    if std::fs::remove_dir_all(&dir).is_ok() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        });
    }
}

#[cfg(windows)]
fn kill_tree(pid: u32) {
    let _ = hidden("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
}
#[cfg(unix)]
fn kill_tree(pid: u32) {
    // The child leads its own process group.
    let group = -(pid as i32);
    // SAFETY: plain signals to a group we created.
    unsafe {
        libc::kill(group, libc::SIGTERM);
        for _ in 0..30 {
            std::thread::sleep(Duration::from_millis(100));
            if libc::kill(group, 0) != 0 {
                return;
            }
        }
        libc::kill(group, libc::SIGKILL);
    }
}

#[derive(Default)]
pub struct Run<'a> {
    pub env: Option<&'a Env>,
    pub cwd: Option<&'a Path>,
    /// Written to stdin, which is then closed. Prompts never go into argv.
    pub stdin: Option<&'a str>,
    /// Folder removed once the process is gone.
    pub scratch: Option<tempfile::TempDir>,
}

/// Runs to completion. Dropping the future kills the process tree.
pub async fn run(exe: &Path, args: &[String], opts: Run<'_>) -> std::io::Result<Output> {
    let mut cmd = Command::from(hidden(exe));
    cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(env) = opts.env {
        cmd.env_clear().envs(env);
    }
    if let Some(cwd) = opts.cwd {
        cmd.current_dir(cwd);
    }
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn()?;
    let mut guard = Guard { pid: child.id(), scratch: opts.scratch };

    let mut stdin = child.stdin.take();
    let input = opts.stdin.unwrap_or_default().as_bytes();
    let feed = async move {
        // The child may exit without reading its input; that is not an error.
        if let Some(mut s) = stdin.take() {
            let _ = s.write_all(input).await;
        }
    };
    let (Some(out), Some(err)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(std::io::Error::other("no output pipes"));
    };
    let ((), out, err) = tokio::join!(feed, read_capped(out), read_capped(err));
    let (Some(stdout), Some(stderr)) = (out, err) else {
        return Ok(Output { too_large: true, ..Default::default() }); // the guard kills it
    };
    let status = child.wait().await?;
    guard.pid = None;
    Ok(Output {
        code: status.code(),
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
        too_large: false,
    })
}

async fn read_capped(mut r: impl tokio::io::AsyncRead + Unpin) -> Option<Vec<u8>> {
    let mut all = vec![];
    let mut buf = vec![0u8; 16 * 1024]; // on the heap: futures holding this are nested deeply
    loop {
        match r.read(&mut buf).await {
            Ok(0) | Err(_) => return Some(all),
            Ok(n) if all.len() + n > MAX_OUTPUT => return None,
            Ok(n) => all.extend_from_slice(&buf[..n]),
        }
    }
}

/// Short helper commands (`--version`, `git status`…): failures and timeouts become a non-zero code.
pub async fn quick(exe: &Path, args: &[&str], env: Option<&Env>, timeout: Duration) -> Output {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    match tokio::time::timeout(timeout, Box::pin(run(exe, &args, Run { env, ..Default::default() }))).await {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => Output { code: Some(1), stderr: e.to_string(), ..Default::default() },
        Err(_) => Output { code: Some(1), stderr: "timed out".into(), ..Default::default() },
    }
}

pub fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    // SAFETY: the handle is checked and closed.
    unsafe {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED, STILL_ACTIVE},
            System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        };
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED;
        }
        let mut code = 0;
        let ok = GetExitCodeProcess(h, &mut code);
        CloseHandle(h);
        ok != 0 && code == STILL_ACTIVE as u32
    }
    #[cfg(unix)]
    // SAFETY: signal 0 only checks for existence.
    unsafe {
        libc::kill(pid as i32, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
}
