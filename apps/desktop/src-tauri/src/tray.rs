//! Tray icon (menu bar on macOS) showing the real server state.

use modelbridge::desktop::{
    strings::strings,
    supervisor::{State, Status},
    updates::Phase,
};
use tauri::{
    image::Image,
    include_image,
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

use crate::{app, window};

const ID: &str = "main";

fn icon(state: State) -> Image<'static> {
    match state {
        State::Running => include_image!("icons/tray-running.png"),
        State::Stopped => include_image!("icons/tray-stopped.png"),
        State::Starting | State::Stopping => include_image!("icons/tray-starting.png"),
        State::Error => include_image!("icons/tray-error.png"),
    }
}

pub fn tooltip(app: &AppHandle) -> String {
    let d = &app.state::<app::App>().d;
    format!("ModelBridge — {}", strings(d.prefs.get().language).state(d.supervisor.status().state))
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    TrayIconBuilder::with_id(ID)
        .icon(icon(State::Stopped))
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                window::show(tray.app_handle());
            }
        })
        .on_menu_event(|app, e| {
            let d = app.state::<app::App>().d.clone();
            match e.id().as_ref() {
                "open" => window::show(app),
                "start" => drop(tauri::async_runtime::spawn(async move { d.supervisor.start().await })),
                "stop" => drop(tauri::async_runtime::spawn(async move { d.supervisor.stop().await })),
                "copy" => app::copy(d.supervisor.status().endpoint.unwrap_or_default()),
                "updates" => app::open_updates(app),
                "quit" => app::quit(app, None),
                _ => {}
            }
        })
        .build(app)?;
    refresh(app)
}

pub fn refresh(app: &AppHandle) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(ID) else { return Ok(()) };
    let d = &app.state::<app::App>().d;
    let t = strings(d.prefs.get().language);
    let Status { state, owner, endpoint, .. } = d.supervisor.status();
    let update = d.updates.status();
    let from = if owner == Some("external") { t.from_terminal } else { "" };
    let item = |id: &str, text: &str, enabled: bool| MenuItemBuilder::with_id(id, text).enabled(enabled).build(app);
    let busy = matches!(state, State::Starting | State::Stopping);
    let toggle = if busy || state == State::Running { item("stop", t.stop, !busy)? } else { item("start", t.start, true)? };
    let updates = match update.latest {
        Some(v) if matches!(update.status, Phase::Available | Phase::Installed) => t.update_ready.replace("{v}", &v),
        _ => t.check_updates.into(),
    };
    let menu = MenuBuilder::new(app)
        .item(&item("state", &format!("Server: {}{from}", t.state(state)), false)?)
        .separator()
        .items(&[&item("open", t.open, true)?, &toggle, &item("copy", t.copy_endpoint, endpoint.is_some())?])
        .separator()
        .items(&[&item("updates", &updates, true)?, &item("quit", t.quit, true)?])
        .build()?;
    tray.set_menu(Some(menu))?;
    tray.set_icon(Some(icon(state)))?;
    tray.set_tooltip(Some(tooltip(app)))
}
