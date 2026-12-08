/// WebCraft — Tauri 2 application entry.
///
/// Native modules:
///   pty.rs    — integrated terminal backend (portable-pty)
///   menu.rs   — native menu bar + accelerators (emits menu:* events)
///   fs_ops.rs — IDE-grade filesystem commands (bypass plugin-fs ACL)

mod fs_ops;
mod menu;
mod pty;
mod secrets;
mod sidecar;
mod voice;

use fs_ops::{
    webcraft_exists, webcraft_mkdir, webcraft_read_dir, webcraft_read_file, webcraft_remove,
    webcraft_pick_folder, webcraft_rename, webcraft_write_file,
};
use pty::{pty_input, pty_kill, pty_resize, pty_spawn, PtyState};
use secrets::{secret_delete, secret_get, secret_set};
use sidecar::{webcraft_sidecar_port, SidecarState};
use tauri::Manager;
use voice::{voice_start, voice_stop_transcribe, voice_stt_download, voice_stt_present, VoiceState};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // #region debug log
    sidecar::debug_log("A", "lib.rs:run", "native app entry", "");
    // #endregion
    // #region debug log
    let default_panic_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|location| format!("{}:{}", location.file(), location.line()))
            .unwrap_or_default();
        sidecar::debug_log("F", "lib.rs:panic", "native panic", &location);
        default_panic_hook(info);
    }));
    // #endregion
    tauri::Builder::default()
        // Quit the whole app when the last window is closed. Default Tauri
        // behaviour keeps the binary running in background on macOS — that
        // wastes CPU (Vite/Cargo watchers) and heats the laptop up.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                // #region debug log
                sidecar::debug_log("F", "lib.rs:window", "window close requested", "");
                // #endregion
                let app = window.app_handle().clone();
                app.exit(0);
            } else if let tauri::WindowEvent::Destroyed = event {
                // #region debug log
                sidecar::debug_log("F", "lib.rs:window", "window destroyed", "");
                // #endregion
            }
        })
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .manage(PtyState::default())
        .manage(SidecarState::default())
        .manage(VoiceState::default())
        .invoke_handler(tauri::generate_handler![
            pty_spawn,
            pty_input,
            pty_resize,
            pty_kill,
            webcraft_read_file,
            webcraft_write_file,
            webcraft_read_dir,
            webcraft_mkdir,
            webcraft_remove,
            webcraft_rename,
            webcraft_exists,
            webcraft_pick_folder,
            webcraft_sidecar_port,
            voice_stt_present,
            voice_stt_download,
            voice_start,
            voice_stop_transcribe,
            secret_get,
            secret_set,
            secret_delete,
        ])
        .setup(|app| {
            // #region debug log
            sidecar::debug_log("A", "lib.rs:setup", "setup entered", "");
            // #endregion
            menu::install(app.handle())?;
            // #region debug log
            sidecar::debug_log("A", "lib.rs:setup", "menu installed", "");
            // #endregion
            sidecar::spawn_sidecar(app.state::<SidecarState>());
            // #region debug log
            sidecar::debug_log("A", "lib.rs:setup", "sidecar launch requested", "");
            // #endregion
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running WebCraft");
}
