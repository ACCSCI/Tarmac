#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, State, WindowEvent,
};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const DEFAULT_LOCAL_PORT: u16 = 19787;
const EMBEDDED_SKILL_MD: &str = include_str!("../../../../docs-site/skill/SKILL.md");

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CliSkillStatus {
    cli_installed: bool,
    cli_path: Option<String>,
    cli_in_path: bool,
    skill_installed: bool,
    skill_path: String,
    claude_skill_installed: bool,
    claude_skill_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallActionResult {
    ok: bool,
    message: String,
    status: CliSkillStatus,
}

struct LocalBackendState {
    child: Mutex<Option<Child>>,
    port: Mutex<u16>,
}

#[derive(Serialize)]
struct BackendStatus {
    running: bool,
    url: String,
}

fn is_tarmac_health(port: u16) -> bool {
    let addr = match format!("127.0.0.1:{port}").parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(300)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = format!(
        "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 1024];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return false,
    };
    let resp = String::from_utf8_lossy(&buf[..n]);
    resp.contains("200") && resp.contains("\"ok\":true") && resp.contains("\"runtime\"")
}

fn pick_available_port(preferred: u16) -> Result<u16, String> {
    if TcpListener::bind(("127.0.0.1", preferred)).is_ok() {
        return Ok(preferred);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Failed to allocate local port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read allocated port: {e}"))?
        .port();
    Ok(port)
}

fn find_core_script() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("packages/core/src/server.ts"));
        candidates.push(cwd.join("../../core/src/server.ts"));
    }
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().take(6) {
            candidates.push(ancestor.join("packages/core/src/server.ts"));
            candidates.push(ancestor.join("core/src/server.ts"));
        }
    }
    candidates.into_iter().find(|p| p.exists())
}

fn start_backend_inner(state: &LocalBackendState) -> Result<BackendStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    let mut port_guard = state.port.lock().map_err(|e| e.to_string())?;
    let current_port = *port_guard;

    if let Some(child) = guard.as_mut() {
        if let Ok(None) = child.try_wait() {
            if is_tarmac_health(current_port) {
                return Ok(BackendStatus {
                    running: true,
                    url: format!("http://127.0.0.1:{current_port}"),
                });
            }
        }
    }

    if is_tarmac_health(current_port) {
        return Ok(BackendStatus {
            running: true,
            url: format!("http://127.0.0.1:{current_port}"),
        });
    }

    let port = pick_available_port(DEFAULT_LOCAL_PORT)?;
    *port_guard = port;
    let url = format!("http://127.0.0.1:{port}");

    let script = find_core_script()
        .ok_or_else(|| "Cannot locate packages/core/src/server.ts for local backend".to_string())?;

    let mut cmd = Command::new("bun");
    cmd.arg("run")
        .arg(&script)
        .env("HOST", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("TARMAC_LOCAL_MODE", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start local Tarmac backend via bun: {e}"))?;
    *guard = Some(child);

    let deadline = Instant::now() + Duration::from_secs(12);
    while Instant::now() < deadline {
        if is_tarmac_health(port) {
            return Ok(BackendStatus { running: true, url });
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    Err(format!(
        "Local backend started but did not respond healthy on {url} within 12s"
    ))
}

fn stop_backend_inner(state: &LocalBackendState) {
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
fn start_local_backend(state: State<'_, LocalBackendState>) -> Result<BackendStatus, String> {
    start_backend_inner(&state)
}

#[tauri::command]
fn stop_local_backend(state: State<'_, LocalBackendState>) -> Result<BackendStatus, String> {
    stop_backend_inner(&state);
    let port = state.port.lock().map(|p| *p).unwrap_or(DEFAULT_LOCAL_PORT);
    Ok(BackendStatus {
        running: false,
        url: format!("http://127.0.0.1:{port}"),
    })
}

#[tauri::command]
fn get_backend_status(state: State<'_, LocalBackendState>) -> BackendStatus {
    let port = state.port.lock().map(|p| *p).unwrap_or(DEFAULT_LOCAL_PORT);
    let running = if let Ok(mut guard) = state.child.lock() {
        match guard.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)) && is_tarmac_health(port),
            None => is_tarmac_health(port),
        }
    } else {
        false
    };
    BackendStatus {
        running,
        url: format!("http://127.0.0.1:{port}"),
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("Only http:// and https:// URLs are allowed".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let mut cmd = Command::new("rundll32");
        cmd.args(["url.dll,FileProtocolHandler", trimmed])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        cmd.spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(trimmed)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        return Ok(());
    }
}

#[tauri::command]
fn get_platform() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        return "windows";
    }
    #[cfg(target_os = "macos")]
    {
        return "macos";
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        return "linux";
    }
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> bool {
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        let _ = window.unmaximize();
        false
    } else {
        let _ = window.maximize();
        true
    }
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
fn window_start_dragging(window: tauri::WebviewWindow) {
    let _ = window.start_dragging();
}

fn user_home_dir() -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .ok_or_else(|| "Cannot determine USERPROFILE directory".to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| "Cannot determine HOME directory".to_string())
    }
}

fn local_bin_dir() -> Result<PathBuf, String> {
    Ok(user_home_dir()?.join(".local").join("bin"))
}

fn cli_bin_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "tarmac.exe"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "tarmac"
    }
}

fn find_cli_in_path() -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    let bin = cli_bin_name();
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn compute_cli_skill_status() -> CliSkillStatus {
    let home = user_home_dir().ok();
    let in_path_bin = find_cli_in_path();

    let mut fallback_candidates: Vec<PathBuf> = Vec::new();
    if let Some(ref h) = home {
        fallback_candidates.push(h.join(".local").join("bin").join(cli_bin_name()));
    }
    #[cfg(target_os = "windows")]
    if let Some(local_app) = std::env::var_os("LOCALAPPDATA") {
        fallback_candidates.push(
            PathBuf::from(local_app)
                .join("Tarmac")
                .join("bin")
                .join(cli_bin_name()),
        );
    }

    let resolved_cli = in_path_bin
        .clone()
        .or_else(|| fallback_candidates.into_iter().find(|p| p.is_file()));

    let (agents_skill_file, claude_skill_file) = match &home {
        Some(h) => (
            h.join(".agents").join("skills").join("tarmac").join("SKILL.md"),
            h.join(".claude").join("skills").join("tarmac").join("SKILL.md"),
        ),
        None => (
            PathBuf::from("~/.agents/skills/tarmac/SKILL.md"),
            PathBuf::from("~/.claude/skills/tarmac/SKILL.md"),
        ),
    };

    CliSkillStatus {
        cli_installed: resolved_cli.is_some(),
        cli_path: resolved_cli.map(|p| p.to_string_lossy().to_string()),
        cli_in_path: in_path_bin.is_some(),
        skill_installed: agents_skill_file.is_file(),
        skill_path: agents_skill_file.to_string_lossy().to_string(),
        claude_skill_installed: claude_skill_file.is_file(),
        claude_skill_path: claude_skill_file.to_string_lossy().to_string(),
    }
}

fn find_prebuilt_cli_binary() -> Option<PathBuf> {
    let bin = cli_bin_name();
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(bin));
        }
        for ancestor in exe.ancestors().take(6) {
            candidates.push(ancestor.join("dist").join(bin));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("dist").join(bin));
        candidates.push(cwd.join("../../dist").join(bin));
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn find_cli_source_entry() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("packages/cli/src/index.ts"));
        candidates.push(cwd.join("../../cli/src/index.ts"));
    }
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().take(6) {
            candidates.push(ancestor.join("packages/cli/src/index.ts"));
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

#[cfg(target_os = "windows")]
fn ensure_windows_user_path(dir: &Path) {
    let dir_str = dir.to_string_lossy().to_string();
    let already = std::env::var("PATH")
        .unwrap_or_default()
        .to_lowercase()
        .contains(&dir_str.to_lowercase());

    let escaped = dir_str.replace('\'', "''");
    let script = format!(
        "$p = [Environment]::GetEnvironmentVariable('Path', 'User'); \
         if (-not $p) {{ [Environment]::SetEnvironmentVariable('Path', '{escaped}', 'User') }} \
         elseif (($p -split ';') -notcontains '{escaped}') {{ [Environment]::SetEnvironmentVariable('Path', \"$p;{escaped}\", 'User') }}"
    );
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let _ = Command::new("powershell")
        .args(["-NoProfile", "-Command", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();

    if !already {
        if let Ok(curr) = std::env::var("PATH") {
            std::env::set_var("PATH", format!("{dir_str};{curr}"));
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn ensure_windows_user_path(_dir: &Path) {}

#[tauri::command]
fn get_cli_skill_status() -> CliSkillStatus {
    compute_cli_skill_status()
}

#[tauri::command]
fn install_agent_skill() -> Result<InstallActionResult, String> {
    let home = user_home_dir()?;
    let agents_dir = home.join(".agents").join("skills").join("tarmac");
    let claude_root = home.join(".claude").join("skills");
    let claude_dir = claude_root.join("tarmac");

    std::fs::create_dir_all(&agents_dir)
        .map_err(|e| format!("Failed to create {}: {e}", agents_dir.display()))?;
    std::fs::create_dir_all(&claude_root)
        .map_err(|e| format!("Failed to create {}: {e}", claude_root.display()))?;

    let target_skill = agents_dir.join("SKILL.md");
    std::fs::write(&target_skill, EMBEDDED_SKILL_MD)
        .map_err(|e| format!("Failed to write {}: {e}", target_skill.display()))?;

    if !claude_dir.exists() {
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let _ = Command::new("cmd")
                .args([
                    "/c",
                    "mklink",
                    "/J",
                    &claude_dir.to_string_lossy(),
                    &agents_dir.to_string_lossy(),
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        #[cfg(unix)]
        {
            let _ = std::os::unix::fs::symlink(&agents_dir, &claude_dir);
        }
    }

    let claude_skill = claude_dir.join("SKILL.md");
    let needs_copy = !claude_skill.is_file()
        || std::fs::read_to_string(&claude_skill).ok().as_deref() != Some(EMBEDDED_SKILL_MD);
    if needs_copy {
        std::fs::create_dir_all(&claude_dir)
            .map_err(|e| format!("Failed to create {}: {e}", claude_dir.display()))?;
        std::fs::write(&claude_skill, EMBEDDED_SKILL_MD)
            .map_err(|e| format!("Failed to write {}: {e}", claude_skill.display()))?;
    }

    let status = compute_cli_skill_status();
    Ok(InstallActionResult {
        ok: true,
        message: format!("Installed Tarmac Agent Skill to {}", status.skill_path),
        status,
    })
}

#[tauri::command]
fn install_tarmac_cli() -> Result<InstallActionResult, String> {
    let bin_dir = local_bin_dir()?;
    std::fs::create_dir_all(&bin_dir)
        .map_err(|e| format!("Failed to create {}: {e}", bin_dir.display()))?;
    let target = bin_dir.join(cli_bin_name());

    let install_source_label: String;

    if let Some(prebuilt) = find_prebuilt_cli_binary() {
        let same_file = prebuilt.canonicalize().ok() == target.canonicalize().ok();
        if !same_file {
            std::fs::copy(&prebuilt, &target).map_err(|e| {
                format!(
                    "Failed to copy {} -> {}: {e}",
                    prebuilt.display(),
                    target.display()
                )
            })?;
        }
        install_source_label = format!("copied from {}", prebuilt.display());
    } else if let Some(entry) = find_cli_source_entry() {
        let mut cmd = Command::new("bun");
        cmd.arg("build")
            .arg(&entry)
            .arg("--compile")
            .arg("--outfile")
            .arg(&target)
            .stdin(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd
            .output()
            .map_err(|e| format!("Failed to invoke bun build for CLI: {e}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(format!("bun build failed: {}", err.trim()));
        }
        install_source_label = format!("compiled from {}", entry.display());
    } else {
        #[cfg(target_os = "windows")]
        {
            let target_escaped = target.to_string_lossy().replace('\'', "''");
            let ps_script = format!(
                "$ErrorActionPreference='Stop'; \
                 $zip=Join-Path $env:TEMP ('tarmac-cli-' + [guid]::NewGuid().ToString('N') + '.zip'); \
                 $ext=Join-Path $env:TEMP ('tarmac-ext-' + [guid]::NewGuid().ToString('N')); \
                 try {{ \
                   Invoke-WebRequest -Uri 'https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-windows-x64.zip' -OutFile $zip -UseBasicParsing; \
                   Expand-Archive -Path $zip -DestinationPath $ext -Force; \
                   $bin=Get-ChildItem -Path $ext -Recurse -Filter 'tarmac.exe' | Select-Object -First 1; \
                   if (-not $bin) {{ throw 'tarmac.exe not found in release archive' }}; \
                   Copy-Item $bin.FullName '{target_escaped}' -Force; \
                 }} finally {{ \
                   Remove-Item $zip -Force -ErrorAction SilentlyContinue; \
                   Remove-Item $ext -Recurse -Force -ErrorAction SilentlyContinue; \
                 }}"
            );
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let output = Command::new("powershell")
                .args(["-NoProfile", "-Command", &ps_script])
                .stdin(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("Failed to run PowerShell downloader: {e}"))?;
            if !output.status.success() {
                let err = String::from_utf8_lossy(&output.stderr);
                return Err(format!("Failed to download Tarmac CLI release: {}", err.trim()));
            }
            install_source_label = "downloaded from GitHub Releases".to_string();
        }
        #[cfg(not(target_os = "windows"))]
        {
            let target_triple = if cfg!(target_os = "macos") {
                if cfg!(target_arch = "aarch64") {
                    "darwin-arm64"
                } else {
                    "darwin-x64"
                }
            } else if cfg!(target_arch = "aarch64") {
                "linux-arm64"
            } else {
                "linux-x64"
            };
            let url = format!(
                "https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-{target_triple}.tar.gz"
            );
            let target_escaped = target.to_string_lossy().replace('\'', "'\\''");
            let sh_script = format!(
                "set -euo pipefail; \
                 tmp=\"$(mktemp -d)\"; trap 'rm -rf \"$tmp\"' EXIT; \
                 curl -fsSL '{url}' -o \"$tmp/pkg.tar.gz\"; \
                 tar -xzf \"$tmp/pkg.tar.gz\" -C \"$tmp\"; \
                 cp \"$tmp/tarmac-{target_triple}/tarmac\" '{target_escaped}'; \
                 chmod 0755 '{target_escaped}'"
            );
            let output = Command::new("bash")
                .args(["-c", &sh_script])
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("Failed to run bash downloader: {e}"))?;
            if !output.status.success() {
                let err = String::from_utf8_lossy(&output.stderr);
                return Err(format!("Failed to download Tarmac CLI release: {}", err.trim()));
            }
            install_source_label = "downloaded from GitHub Releases".to_string();
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(&target) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = std::fs::set_permissions(&target, perms);
        }
    }

    ensure_windows_user_path(&bin_dir);
    let status = compute_cli_skill_status();
    Ok(InstallActionResult {
        ok: true,
        message: format!("Installed CLI to {} ({install_source_label})", target.display()),
        status,
    })
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn main() {
    tauri::Builder::default()
        .manage(LocalBackendState {
            child: Mutex::new(None),
            port: Mutex::new(DEFAULT_LOCAL_PORT),
        })
        .invoke_handler(tauri::generate_handler![
            start_local_backend,
            stop_local_backend,
            get_backend_status,
            open_external_url,
            get_platform,
            window_minimize,
            window_toggle_maximize,
            window_close,
            window_start_dragging,
            get_cli_skill_status,
            install_tarmac_cli,
            install_agent_skill
        ])
        .setup(|app| {
            let show_item =
                MenuItem::with_id(app, "show", "打开 Tarmac / Open Tarmac", true, None::<&str>)?;
            let mode_local = MenuItem::with_id(
                app,
                "mode_local",
                "切换到本机模式 / Switch to Local Mode",
                true,
                None::<&str>,
            )?;
            let mode_cloud = MenuItem::with_id(
                app,
                "mode_cloud",
                "切换到云端模式 / Switch to Cloud Mode",
                true,
                None::<&str>,
            )?;
            let hide_item = MenuItem::with_id(
                app,
                "hide",
                "隐藏到托盘 / Hide to Tray",
                true,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 / Quit", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&show_item, &mode_local, &mode_cloud, &hide_item, &quit_item],
            )?;

            let icon_bytes = include_bytes!("../icons/icon.png");
            let tray_icon = Image::from_bytes(icon_bytes)?;

            TrayIconBuilder::with_id("tarmac-tray")
                .icon(tray_icon)
                .tooltip("Tarmac · Local & Cloud Control Plane")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "mode_local" => {
                        show_main_window(app);
                        let _ = app.emit("tarmac:switch-mode", "local");
                    }
                    "mode_cloud" => {
                        show_main_window(app);
                        let _ = app.emit("tarmac:switch-mode", "cloud");
                    }
                    "hide" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.hide();
                        }
                    }
                    "quit" => {
                        let state = app.state::<LocalBackendState>();
                        stop_backend_inner(&state);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
            }

            show_main_window(app.handle());

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Tarmac desktop application");
}
