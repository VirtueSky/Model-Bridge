//! Logic behind the desktop window. Free of any window or OS toolkit: effects
//! go through `Shell`, so everything here can be tested without a display.

pub mod integrations;
pub mod ipc;
pub mod prefs;
pub mod strings;
pub mod supervisor;
pub mod terminal;
pub mod toml_block;
pub mod updates;
pub mod usage;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures_util::future::BoxFuture;
use serde_json::Value;

use crate::{core::Core, logger::Logger};

/// What the handlers need from the operating system and the window.
pub trait Shell: Send + Sync {
    fn open_url(&self, url: &str);
    fn open_path(&self, path: &Path);
    fn show_in_folder(&self, path: &Path);
    fn pick_folder(&self) -> BoxFuture<'_, Option<PathBuf>>;
    fn save_file<'a>(&'a self, name: &'a str) -> BoxFuture<'a, Option<PathBuf>>;
    fn launch_terminal(&self, cmd: terminal::Launch) -> std::io::Result<()>;
    /// Pushes an event to the window, if one is open.
    fn emit(&self, event: &str, payload: Value);
    /// Theme, language or login item changed.
    fn prefs_changed(&self);
    fn updates_changed(&self);
    /// Starts the updated app after this one exits.
    fn relaunch(&self) -> Result<(), String>;
}

pub struct Desktop {
    pub core: Arc<Core>,
    pub log: Logger,
    pub prefs: prefs::Prefs,
    pub supervisor: Arc<supervisor::Supervisor>,
    pub integrations: integrations::Integrations,
    pub updates: updates::Updates,
    pub shell: Arc<dyn Shell>,
    pub info: AppInfo,
}

pub struct AppInfo {
    pub packaged: bool,
    /// The `modelbridge` command shipped with the app.
    pub cli_path: Option<PathBuf>,
}
