/// WebCraft Node sidecar manager — spawns `packages/server/dist/sidecar.mjs`
/// on app boot, captures its ephemeral port from stdout, and exposes the
/// port to the renderer via `webcraft_sidecar_port` command.
///
/// Lifecycle:
///   - Spawned in setup() with --port 0 (kernel picks free port)
///   - First stdout line "SIDECAR_READY <port>" gives us the bound port
///   - On window CloseRequested we send SIGTERM (handled by on_window_event in lib.rs)
///   - If the binary exits unexpectedly, calls return 0 (renderer knows to retry)

use std::fs::OpenOptions;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::io::{BufRead, BufReader};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// #region debug log
const DEBUG_LOG_PATH: &str =
    r"C:\Users\ADMINI~1\AppData\Local\Temp\debug-agent\debug-c020c0.log";

pub fn debug_log(hypothesis_id: &str, location: &str, message: &str, detail: &str) {
    fn escape(value: &str) -> String {
        value
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
            .replace('\r', "\\r")
    }

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(DEBUG_LOG_PATH)
    {
        let _ = writeln!(
            file,
            "{{\"sessionId\":\"c020c0\",\"runId\":\"baseline-1\",\"hypothesisId\":\"{}\",\"location\":\"{}\",\"message\":\"{}\",\"data\":{{\"detail\":\"{}\"}},\"timestamp\":{}}}",
            escape(hypothesis_id),
            escape(location),
            escape(message),
            escape(detail),
            timestamp
        );
    }
}
// #endregion

#[derive(Default)]
pub struct SidecarState {
    pub port: Arc<Mutex<u16>>,
    pub pid: Arc<Mutex<Option<u32>>>,
}

#[tauri::command]
pub fn webcraft_sidecar_port(state: tauri::State<SidecarState>) -> u16 {
    *state.port.lock().unwrap()
}

/// Locate the sidecar bundle. In dev we use the workspace path (cargo
/// runs from apps/desktop/src-tauri). In production we expect the bundle
/// next to the binary under Resources/.
fn sidecar_bundle_path() -> Option<std::path::PathBuf> {
    let candidates = [
        // dev: webcraft/apps/desktop/src-tauri → ../../packages/server/dist/sidecar.mjs
        "../../packages/server/dist/sidecar.mjs",
        "../../../packages/server/dist/sidecar.mjs",
        // production (bundle.resources ships "sidecar-runtime/" with dist +
        // prod node_modules so the real DB drivers resolve):
        //   macOS  → WebCraft.app/Contents/Resources/sidecar-runtime/…
        //   Windows→ sidecar-runtime/ next to the exe
        //   Linux  → AppImage usr/lib/WebCraft/sidecar-runtime/…
        "sidecar-runtime/dist/sidecar.mjs",
        "../Resources/sidecar-runtime/dist/sidecar.mjs",
        "../lib/WebCraft/sidecar-runtime/dist/sidecar.mjs",
        "../lib/webcraft/sidecar-runtime/dist/sidecar.mjs",
        // legacy single-file layout (older builds)
        "sidecar.mjs",
        "resources/sidecar.mjs",
        "../Resources/sidecar.mjs",
    ];
    for c in candidates.iter() {
        let p = std::path::PathBuf::from(c);
        if p.exists() {
            return Some(p.canonicalize().unwrap_or(p));
        }
        // Also try relative to current_exe
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                let p2 = parent.join(c);
                if p2.exists() {
                    return Some(p2.canonicalize().unwrap_or(p2));
                }
            }
        }
    }
    None
}

/// Find a usable `node` binary. The BUNDLED runtime (node-runtime resource)
/// wins — the app must work on machines without Node installed. System
/// installs are the fallback for dev builds without the resource.
fn locate_node() -> Option<String> {
    // Bundled runtime, relative to the executable (per-platform layouts).
    let bundled = [
        "../Resources/node-runtime/node",    // macOS .app
        "node-runtime/node.exe",             // Windows install dir
        "node-runtime/node",                 // generic / dev staging
        "../lib/WebCraft/node-runtime/node", // Linux AppImage
        "../lib/webcraft/node-runtime/node",
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            for c in bundled.iter() {
                let p = parent.join(c);
                if p.exists() {
                    return p.to_str().map(String::from);
                }
            }
        }
    }
    let candidates = [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
    ];
    for c in candidates.iter() {
        if std::path::Path::new(c).exists() {
            return Some(c.to_string());
        }
    }
    // nvm: ~/.nvm/versions/node/<latest>/bin/node
    if let Some(home) = std::env::var_os("HOME") {
        let nvm = std::path::PathBuf::from(home).join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(&nvm) {
            let mut versions: Vec<_> = entries.flatten().collect();
            // Numeric semver sort — lexicographic ordering picks v9 over
            // v10 and would launch an ancient Node.
            versions.sort_by_key(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                name.trim_start_matches('v')
                    .split('.')
                    .map(|p| p.parse::<u32>().unwrap_or(0))
                    .collect::<Vec<u32>>()
            });
            if let Some(last) = versions.last() {
                let bin = last.path().join("bin/node");
                if bin.exists() {
                    return bin.to_str().map(String::from);
                }
            }
        }
    }
    Some("node".to_string())
}

pub fn spawn_sidecar(state: tauri::State<SidecarState>) {
    let bundle = match sidecar_bundle_path() {
        Some(p) => p,
        None => {
            // #region debug log
            debug_log("B", "sidecar.rs:spawn_sidecar", "bundle not found", "");
            // #endregion
            eprintln!("[sidecar] bundle not found — LSP/RAG/MCP unavailable");
            return;
        }
    };
    // #region debug log
    debug_log("B", "sidecar.rs:spawn_sidecar", "bundle located", &bundle.display().to_string());
    // #endregion
    let node = match locate_node() {
        Some(n) => n,
        None => {
            // #region debug log
            debug_log("B", "sidecar.rs:spawn_sidecar", "node binary not found", "");
            // #endregion
            eprintln!("[sidecar] node binary not found");
            return;
        }
    };
    // #region debug log
    debug_log("C", "sidecar.rs:spawn_sidecar", "launching sidecar", &node);
    // #endregion
    eprintln!("[sidecar] spawning {} {}", node, bundle.display());
    let mut node_command = Command::new(&node);
    node_command
        .arg(bundle)
        .arg("--port")
        .arg("0")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    node_command.creation_flags(CREATE_NO_WINDOW);
    let child = node_command.spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => {
            // #region debug log
            debug_log("C", "sidecar.rs:spawn_sidecar", "spawn failed", &e.to_string());
            // #endregion
            eprintln!("[sidecar] spawn failed: {}", e);
            return;
        }
    };
    *state.pid.lock().unwrap() = Some(child.id());
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");

    let port_handle = state.port.clone();
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().flatten() {
            if let Some(rest) = line.strip_prefix("SIDECAR_READY ") {
                if let Ok(p) = rest.trim().parse::<u16>() {
                    *port_handle.lock().unwrap() = p;
                    // #region debug log
                    debug_log("C", "sidecar.rs:stdout", "sidecar ready", &p.to_string());
                    // #endregion
                    eprintln!("[sidecar] ready on 127.0.0.1:{}", p);
                }
            } else {
                eprintln!("[sidecar] {}", line);
            }
        }
    });
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().flatten() {
            eprintln!("[sidecar:err] {}", line);
        }
    });

    // Reap child on process exit
    thread::spawn(move || {
        let status = child.wait();
        // #region debug log
        let detail = match status {
            Ok(status) => format!("success={}, code={:?}", status.success(), status.code()),
            Err(error) => format!("wait failed: {}", error),
        };
        debug_log("C", "sidecar.rs:child", "sidecar exit status", &detail);
        // #endregion
        // #region debug log
        debug_log("C", "sidecar.rs:child", "sidecar exited", "");
        // #endregion
        eprintln!("[sidecar] exited");
    });
}
