//! Opens a visible terminal running a CLI's own login command. The executable
//! was found by ModelBridge and the arguments are fixed: nothing from the page
//! reaches the command line.

use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    /// Windows: the command line after the program, passed as it is.
    pub raw: Option<String>,
    pub env: Vec<(String, String)>,
}

/// `env` points the CLI at the account's own config folder.
pub fn login(exe: &Path, args: &[&str], env: Option<(&str, &PathBuf)>) -> Result<Launch, String> {
    let exe_text = exe.to_string_lossy().into_owned();
    if !exe.is_absolute() || !args.iter().all(|a| a.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))) {
        return Err("unsafe login command".into());
    }
    let env: Vec<(String, String)> = env.map(|(k, v)| (k.to_string(), v.to_string_lossy().into_owned())).into_iter().collect();
    if cfg!(windows) {
        // None of these can appear in a real path; cmd would interpret them.
        if exe_text.contains(['"', '%', '^', '&', '|', '<', '>', '\r', '\n']) {
            return Err("unsupported characters in executable path".into());
        }
        // `start` opens a new console, `cmd /k` keeps it open after the login.
        let raw = format!("/d /c start \"\" cmd /k \"{exe_text}\" {}", args.join(" "));
        return Ok(Launch { program: "cmd.exe".into(), args: vec![], raw: Some(raw), env });
    }
    if cfg!(target_os = "macos") {
        let sh = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
        // Terminal.app does not inherit our environment: the variables go on the command line.
        let vars = env.iter().map(|(k, v)| format!("{k}={}", sh(v)));
        let parts: Vec<String> = vars.chain([sh(&exe_text)]).chain(args.iter().map(|a| a.to_string())).collect();
        let script = parts.join(" ").replace('\\', "\\\\").replace('"', "\\\"");
        let run = format!("tell application \"Terminal\" to do script \"{script}\"");
        let args = ["-e", &run, "-e", "tell application \"Terminal\" to activate"].map(String::from).into();
        return Ok(Launch { program: "/usr/bin/osascript".into(), args, raw: None, env: vec![] });
    }
    let vars = env.iter().map(|(k, v)| format!("{k}={v}"));
    let mut all: Vec<String> = vec!["-e".into(), "env".into()];
    all.extend(vars.chain([exe_text]).chain(args.iter().map(|a| a.to_string())));
    Ok(Launch { program: "x-terminal-emulator".into(), args: all, raw: None, env: vec![] })
}

impl Launch {
    pub fn spawn(&self) -> std::io::Result<()> {
        let mut c = std::process::Command::new(&self.program);
        c.args(&self.args).envs(self.env.iter().map(|(k, v)| (k, v)));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            if let Some(raw) = &self.raw {
                c.raw_arg(raw);
            }
            c.creation_flags(0x0800_0000); // hides only the helper `cmd /c`
        }
        c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        c.spawn().map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_a_fixed_command_and_refuses_anything_else() {
        let exe = if cfg!(windows) { r"C:\Program Files\claude.exe" } else { "/opt/it's/claude" };
        let home = PathBuf::from("/data/acc");
        let l = login(Path::new(exe), &["auth", "login"], Some(("CLAUDE_CONFIG_DIR", &home))).unwrap();
        if cfg!(windows) {
            assert_eq!(l.raw.unwrap(), r#"/d /c start "" cmd /k "C:\Program Files\claude.exe" auth login"#);
            assert_eq!(l.env[0].0, "CLAUDE_CONFIG_DIR");
            assert!(login(Path::new(r"C:\a&calc\claude.exe"), &["login"], None).is_err());
        } else {
            assert!(l.args.join(" ").contains("auth login"));
        }
        assert!(login(Path::new("claude"), &["login"], None).is_err());
        assert!(login(Path::new(exe), &["login; rm -rf ~"], None).is_err());
    }
}
