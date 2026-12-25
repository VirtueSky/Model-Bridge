//! The main window: see-through glass where the system can draw it, created
//! when shown and destroyed when closed, so the tray costs no web view.

use modelbridge::desktop::prefs::Theme;
use tauri::{
    window::{Color, Effect, EffectState, EffectsBuilder},
    AppHandle, Manager, WebviewUrl, WebviewWindowBuilder,
};

use crate::app::App;

pub const LABEL: &str = "main";

/// Windows 11 22H2 is the first version with the acrylic window material.
fn glass() -> bool {
    #[cfg(windows)]
    return windows_version::OsVersion::current().build >= 22621;
    #[cfg(not(windows))]
    return cfg!(target_os = "macos");
}

pub fn theme(t: Theme) -> Option<tauri::Theme> {
    match t {
        Theme::System => None,
        Theme::Light => Some(tauri::Theme::Light),
        Theme::Dark => Some(tauri::Theme::Dark),
    }
}

/// Shows the window, creating it if needed. Never on the main thread's own
/// event handlers: creating a web view there deadlocks on Windows.
pub fn show(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        } else if let Err(e) = create(&app) {
            app.state::<App>().d.log.error("window could not be created", serde_json::json!({ "err": e.to_string() }));
        }
    });
}

fn create(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<App>();
    let glass = glass();
    let platform = if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    let info = serde_json::json!({ "glass": glass, "platform": platform });
    #[allow(unused_mut)]
    let mut b = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::default())
        .title("ModelBridge")
        .inner_size(1180.0, 780.0)
        .min_inner_size(900.0, 600.0)
        .center()
        .theme(theme(state.d.prefs.get().theme))
        .data_directory(state.d.core.data_dir.join("webview"))
        .initialization_script(format!("window.__MODELBRIDGE__ = {info};"))
        // Shown once the page is there, so it never flashes empty.
        .visible(false)
        .on_page_load(|w, p| {
            if p.event() == tauri::webview::PageLoadEvent::Finished {
                let _ = w.show();
                let _ = w.set_focus();
            }
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        // The page never leaves the app.
        .on_navigation(|url| {
            matches!((url.scheme(), url.host_str()), ("tauri", _) | ("http" | "https", Some("tauri.localhost")))
                || (cfg!(debug_assertions) && url.host_str() == Some("localhost"))
        });
    #[cfg(windows)]
    {
        // The page draws the title bar and its buttons.
        b = b.decorations(false).shadow(true);
        #[cfg(debug_assertions)]
        if let Ok(port) = std::env::var("MODELBRIDGE_E2E_CDP") {
            b = b.additional_browser_args(&format!("--remote-debugging-port={port} --remote-allow-origins=*"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        b = b
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(16.0, 24.0));
    }
    if glass {
        let material = if cfg!(target_os = "macos") { Effect::UnderWindowBackground } else { Effect::Acrylic };
        let effects = EffectsBuilder::new().effect(material).state(EffectState::Active).build();
        b = b.transparent(true).background_color(Color(0, 0, 0, 0)).effects(effects);
    }
    b.build()?;
    Ok(())
}
