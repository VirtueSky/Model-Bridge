fn main() {
    // Only this command exists for the page.
    let manifest = tauri_build::AppManifest::new().commands(&["ipc"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("tauri build script");
}
