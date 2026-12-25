#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! ModelBridge desktop app. Two modes in one executable:
//! `ModelBridge --cli …` is the command line (no window, no tray), anything
//! else is the app. The MCP server runs inside the app's own process, and the
//! window (with its web view) exists only while it is open.

mod app;
#[cfg(windows)]
mod console;
mod tray;
mod window;

fn main() {
    let mut args = std::env::args_os().skip(1).peekable();
    if args.peek().is_some_and(|a| a == "--cli") {
        #[cfg(windows)]
        console::attach();
        std::process::exit(modelbridge::cli::main(args.skip(1)));
    }
    app::run();
}
