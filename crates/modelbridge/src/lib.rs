//! ModelBridge without the window: storage, providers, the MCP server, the CLI
//! and the handlers behind the desktop UI. `apps/desktop/src-tauri` adds the
//! window, the tray and the OS integration.

pub mod accounts;
pub mod api_provider;
pub mod artifacts;
pub mod bridge;
pub mod cli;
pub mod cli_provider;
pub mod clients;
pub mod core;
pub mod credentials;
pub mod db;
pub mod desktop;
pub mod error;
pub mod logger;
pub mod proc;
pub mod redact;
pub mod registry;
pub mod repos;
pub mod requests;
pub mod server;
pub mod settings_spec;
pub mod tools;
pub mod types;
pub mod util;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const SERVER_NAME: &str = "modelbridge";
