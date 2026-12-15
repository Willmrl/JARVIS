#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod icon;
mod sidecar;

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use jarvis_telemetry::TelemetryCollector;
use jarvis_vision::{CaptureOptions, ScreenCapturer};
use jarvis_win32::os_control::open_external_url;
use jarvis_win32::to_wide_null;
use serde_json::{json, Value};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::windows::WindowExtWindows;
use tao::window::{Icon as TaoIcon, Window, WindowBuilder};
use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon as TrayIconImg, MouseButton, TrayIconBuilder, TrayIconEvent};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2PermissionRequestedEventArgs, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
    COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use webview2_com::PermissionRequestedEventHandler;
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
    KEY_SET_VALUE, REG_SZ,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, SetLayeredWindowAttributes, SetWindowLongPtrW, SystemParametersInfoW,
    GWL_EXSTYLE, LWA_ALPHA, SPI_GETWORKAREA, WS_EX_LAYERED,
};
use wry::http::{header::CONTENT_TYPE, Response};
use wry::{WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

use crate::icon::generate_arc_reactor_rgba;
use crate::sidecar::{AiSidecar, SidecarIncoming};

const BRIDGE_SCRIPT: &str = include_str!("bridge_script.js");

static CAMERA_CAPTURE_AUTHORIZED: AtomicBool = AtomicBool::new(false);

#[derive(Debug)]
enum UserEvent {
    RendererIpc(String),
    Sidecar(SidecarIncoming),
    TelemetryTick(Value),
    TrayMenu(MenuId),
    TrayShow,
    HotKeyPressed(u32),
    StartupRoutinesTick,
    SmokeFinish,
}

fn attach_parent_console_if_needed() {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetStdHandle(nStdHandle: u32) -> isize;
        fn AttachConsole(dwProcessId: u32) -> i32;
    }
    const STD_OUTPUT_HANDLE: u32 = (-11i32) as u32;
    const ATTACH_PARENT_PROCESS: u32 = 0xFFFFFFFF;
    unsafe {
        let h_out = GetStdHandle(STD_OUTPUT_HANDLE);
        if h_out == 0 || h_out == -1 {
            let _ = AttachConsole(ATTACH_PARENT_PROCESS);
        }
    }
}

fn resolve_project_root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        while let Some(dir) = cur {
            if dir.join("src").join("renderer").join("index.html").exists() {
                return dir.to_path_buf();
            }
            cur = dir.parent();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("onnx") => "application/octet-stream",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        _ => "application/octet-stream",
    }
}

fn resolve_protocol_file(root: &Path, uri_path: &str) -> Option<PathBuf> {
    let trimmed = uri_path.trim_start_matches('/');
    let mut rel = PathBuf::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(seg) => rel.push(seg),
            Component::CurDir => {}
            Component::ParentDir => {
                if !rel.pop() {
                    return None;
                }
            }
            _ => return None,
        }
    }
    let full = root.join(&rel);
    if full.is_file() {
        Some(full)
    } else {
        None
    }
}

fn get_primary_work_area() -> (i32, i32, i32, i32) {
    let mut rect = windows_sys::Win32::Foundation::RECT {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1040,
    };
    unsafe {
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            &mut rect as *mut _ as *mut std::ffi::c_void,
            0,
        );
    }
    (
        rect.left,
        rect.top,
        (rect.right - rect.left).max(640),
        (rect.bottom - rect.top).max(480),
    )
}

fn set_window_opacity(window: &Window, alpha: u8) {
    let hwnd = window.hwnd() as HWND;
    if hwnd.is_null() {
        return;
    }
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if (ex & (WS_EX_LAYERED as isize)) == 0 {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_LAYERED as isize));
        }
        SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA);
    }
}

fn apply_autostart_registry(enabled: bool) {
    let subkey = to_wide_null("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    let value_name = to_wide_null("JARVIS_MK9");
    let mut hkey: HKEY = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        ) != 0
        {
            return;
        }
        if enabled {
            if let Ok(exe) = std::env::current_exe() {
                let cmd = format!("\"{}\" --autostart", exe.display());
                let wide = to_wide_null(&cmd);
                let byte_len = (wide.len() * std::mem::size_of::<u16>()) as u32;
                let _ = RegSetValueExW(
                    hkey,
                    value_name.as_ptr(),
                    0,
                    REG_SZ,
                    wide.as_ptr() as *const u8,
                    byte_len,
                );
            }
        } else {
            let _ = RegDeleteValueW(hkey, value_name.as_ptr());
        }
        RegCloseKey(hkey);
    }
}

fn parse_hotkey_string(spec: &str) -> Option<HotKey> {
    let mut mods = Modifiers::empty();
    let mut code: Option<Code> = None;
    for part in spec.split('+') {
        let token = part.trim().to_ascii_lowercase();
        match token.as_str() {
            "ctrl" | "control" | "commandorcontrol" | "cmdorctrl" => mods |= Modifiers::CONTROL,
            "shift" => mods |= Modifiers::SHIFT,
            "alt" => mods |= Modifiers::ALT,
            "super" | "meta" | "win" => mods |= Modifiers::SUPER,
            "space" => code = Some(Code::Space),
            "a" => code = Some(Code::KeyA),
            "b" => code = Some(Code::KeyB),
            "c" => code = Some(Code::KeyC),
            "d" => code = Some(Code::KeyD),
            "e" => code = Some(Code::KeyE),
            "f" => code = Some(Code::KeyF),
            "g" => code = Some(Code::KeyG),
            "h" => code = Some(Code::KeyH),
            "i" => code = Some(Code::KeyI),
            "j" => code = Some(Code::KeyJ),
            "k" => code = Some(Code::KeyK),
            "l" => code = Some(Code::KeyL),
            "m" => code = Some(Code::KeyM),
            "n" => code = Some(Code::KeyN),
            "o" => code = Some(Code::KeyO),
            "p" => code = Some(Code::KeyP),
            "q" => code = Some(Code::KeyQ),
            "r" => code = Some(Code::KeyR),
            "s" => code = Some(Code::KeyS),
            "t" => code = Some(Code::KeyT),
            "u" => code = Some(Code::KeyU),
            "v" => code = Some(Code::KeyV),
            "w" => code = Some(Code::KeyW),
            "x" => code = Some(Code::KeyX),
            "y" => code = Some(Code::KeyY),
            "z" => code = Some(Code::KeyZ),
            "f1" => code = Some(Code::F1),
            "f2" => code = Some(Code::F2),
            "f3" => code = Some(Code::F3),
            "f4" => code = Some(Code::F4),
            "f5" => code = Some(Code::F5),
            "f6" => code = Some(Code::F6),
            "f7" => code = Some(Code::F7),
            "f8" => code = Some(Code::F8),
            "f9" => code = Some(Code::F9),
            "f10" => code = Some(Code::F10),
            "f11" => code = Some(Code::F11),
            "f12" => code = Some(Code::F12),
            _ => {}
        }
    }
    let key_code = code?;
    let opt_mods = if mods.is_empty() { None } else { Some(mods) };
    Some(HotKey::new(opt_mods, key_code))
}

fn eval_emit(webview: &wry::WebView, channel: &str, payload: &Value) {
    let ch_json = serde_json::to_string(channel).unwrap_or_else(|_| "\"\"".to_string());
    let pl_json = serde_json::to_string(payload).unwrap_or_else(|_| "null".to_string());
    let js = format!("window.__jarvisEmit && window.__jarvisEmit({}, {});", ch_json, pl_json);
    let _ = webview.evaluate_script(&js);
}

fn eval_resolve(webview: &wry::WebView, id: u64, ok: bool, data: &Value, error: Option<&str>) {
    let data_json = serde_json::to_string(data).unwrap_or_else(|_| "null".to_string());
    let err_json = match error {
        Some(e) => serde_json::to_string(e).unwrap_or_else(|_| "\"Hata\"".to_string()),
        None => "null".to_string(),
    };
    let js = format!(
        "window.__jarvisResolve && window.__jarvisResolve({}, {}, {}, {});",
        id, ok, data_json, err_json
    );
    let _ = webview.evaluate_script(&js);
}

fn center_window(window: &Window, w: i32, h: i32) {
    let (wx, wy, ww, wh) = get_primary_work_area();
    let x = wx + ((ww - w) / 2).max(0);
    let y = wy + ((wh - h) / 2).max(0);
    window.set_outer_position(PhysicalPosition::new(x, y));
}

fn show_hud(window: &Window) {
    window.set_minimized(false);
    window.set_visible(true);
    window.set_focus();
}

fn set_mini_mode(window: &Window, webview: &wry::WebView, is_mini: &mut bool, enabled: bool) -> bool {
    *is_mini = enabled;
    let scale = window.scale_factor().max(1.0);
    let (wx, wy, ww, wh) = get_primary_work_area();
    if enabled {
        window.set_min_inner_size(Some(LogicalSize::new(190.0, 190.0)));
        window.set_inner_size(LogicalSize::new(220.0, 220.0));
        let phys_w = (220.0 * scale).round() as i32;
        let phys_h = (220.0 * scale).round() as i32;
        let pad = (25.0 * scale).round() as i32;
        window.set_outer_position(PhysicalPosition::new(
            wx + ww - phys_w - pad,
            wy + wh - phys_h - pad,
        ));
        window.set_always_on_top(true);
    } else {
        window.set_always_on_top(false);
        window.set_min_inner_size(Some(LogicalSize::new(980.0, 640.0)));
        window.set_inner_size(LogicalSize::new(1280.0, 780.0));
        let phys_w = (1280.0 * scale).round() as i32;
        let phys_h = (780.0 * scale).round() as i32;
        center_window(window, phys_w, phys_h);
    }
    eval_emit(webview, "window:mini-mode-changed", &json!(enabled));
    enabled
}

fn dodge_hud_for_pointer(
    window: &Window,
    webview: &wry::WebView,
    is_mini: &mut bool,
    payload: &Value,
) {
    if !window.is_visible() {
        return;
    }
    let mut raw_points: Vec<(f64, f64)> = Vec::new();
    if let Some(arr) = payload.get("points").and_then(|v| v.as_array()) {
        for p in arr {
            if let (Some(x), Some(y)) = (
                p.get("x").and_then(|v| v.as_f64()),
                p.get("y").and_then(|v| v.as_f64()),
            ) {
                raw_points.push((x, y));
            }
        }
    } else if let (Some(x), Some(y)) = (
        payload.get("x").and_then(|v| v.as_f64()),
        payload.get("y").and_then(|v| v.as_f64()),
    ) {
        raw_points.push((x, y));
    }
    if raw_points.is_empty() {
        return;
    }

    let (disp_w, disp_h) = jarvis_win32::window::get_screen_size();
    let phys_points: Vec<(f64, f64)> = raw_points
        .iter()
        .map(|&(x, y)| ((x / 1000.0) * disp_w as f64, (y / 1000.0) * disp_h as f64))
        .collect();

    let pos = window
        .outer_position()
        .unwrap_or(PhysicalPosition::new(0, 0));
    let sz = window.outer_size();
    let pad = 28.0 * window.scale_factor().max(1.0);
    let bx = pos.x as f64;
    let by = pos.y as f64;
    let bw = sz.width as f64;
    let bh = sz.height as f64;

    let overlaps = phys_points.iter().any(|&(px, py)| {
        px >= bx - pad && px <= bx + bw + pad && py >= by - pad && py <= by + bh + pad
    });
    if !overlaps {
        return;
    }

    if !*is_mini {
        set_mini_mode(window, webview, is_mini, true);
    }

    let scale = window.scale_factor().max(1.0);
    let (wx, wy, ww, wh) = get_primary_work_area();
    let mini_w = 220.0 * scale;
    let mini_h = 220.0 * scale;
    let margin = 25.0 * scale;
    let candidates = [
        (wx as f64 + ww as f64 - mini_w - margin, wy as f64 + margin),
        (wx as f64 + margin, wy as f64 + wh as f64 - mini_h - margin),
        (
            wx as f64 + ww as f64 - mini_w - margin,
            wy as f64 + wh as f64 - mini_h - margin,
        ),
    ];

    let mut best = candidates[0];
    let mut best_dist = -1.0f64;
    for c in candidates {
        let cx = c.0 + mini_w * 0.5;
        let cy = c.1 + mini_h * 0.5;
        let mut min_d = f64::INFINITY;
        for &(px, py) in &phys_points {
            let d = ((cx - px).powi(2) + (cy - py).powi(2)).sqrt();
            if d < min_d {
                min_d = d;
            }
        }
        if min_d > best_dist {
            best_dist = min_d;
            best = c;
        }
    }
    window.set_outer_position(PhysicalPosition::new(
        best.0.round() as i32,
        best.1.round() as i32,
    ));
    thread::sleep(Duration::from_millis(20));
}

fn install_webview2_camera_lock(webview: &wry::WebView) {
    let controller = webview.controller();
    unsafe {
        if let Ok(core) = controller.CoreWebView2() {
            let mut token: i64 = 0;
            let handler = PermissionRequestedEventHandler::create(Box::new(
                move |_sender, args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
                    if let Some(args) = args {
                        let mut kind = Default::default();
                        if args.PermissionKind(&mut kind).is_ok() {
                            if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                                || kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS
                            {
                                let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                            } else if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA {
                                let state = if CAMERA_CAPTURE_AUTHORIZED.load(Ordering::SeqCst) {
                                    COREWEBVIEW2_PERMISSION_STATE_ALLOW
                                } else {
                                    COREWEBVIEW2_PERMISSION_STATE_DENY
                                };
                                let _ = args.SetState(state);
                            }
                        }
                    }
                    Ok(())
                },
            ));
            let _ = core.add_PermissionRequested(&handler, &mut token);
        }
    }
}

fn main() {
    let started_at = Instant::now();
    let is_smoke_test = std::env::args().any(|a| a == "--smoke-test");
    if is_smoke_test {
        attach_parent_console_if_needed();
    }

    jarvis_win32::init_fast_mode();
    let root_dir = resolve_project_root();

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy: EventLoopProxy<UserEvent> = event_loop.create_proxy();

    let (icon_rgba, icon_w, icon_h) = generate_arc_reactor_rgba();
    let window_icon = TaoIcon::from_rgba(icon_rgba.clone(), icon_w, icon_h).ok();

    let window = WindowBuilder::new()
        .with_title("J.A.R.V.I.S. // MK.IX PRECISION AVIONICS")
        .with_inner_size(LogicalSize::new(1280.0, 780.0))
        .with_min_inner_size(LogicalSize::new(980.0, 640.0))
        .with_decorations(false)
        .with_transparent(true)
        .with_visible(!is_smoke_test)
        .with_window_icon(window_icon)
        .build(&event_loop)
        .expect("Failed to create JARVIS native window");

    let init_scale = window.scale_factor().max(1.0);
    center_window(
        &window,
        (1280.0 * init_scale).round() as i32,
        (780.0 * init_scale).round() as i32,
    );

    let root_for_proto = root_dir.clone();
    let proxy_for_ipc = proxy.clone();

    let webview_user_data_dir = if is_smoke_test {
        std::env::temp_dir().join(format!("jarvis-webview2-smoke-{}", std::process::id()))
    } else {
        root_dir.join("data").join("webview2-profile")
    };
    let _ = fs::create_dir_all(&webview_user_data_dir);
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_user_data_dir);

    let webview = WebViewBuilder::new()
        .with_transparent(true)
        .with_additional_browser_args("--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows")
        .with_initialization_script(BRIDGE_SCRIPT)
        .with_custom_protocol("jarvis".into(), move |_webview_id, request| {
            let uri_path = request.uri().path();
            if let Some(file_path) = resolve_protocol_file(&root_for_proto, uri_path) {
                if let Ok(bytes) = fs::read(&file_path) {
                    return Response::builder()
                        .status(200)
                        .header(CONTENT_TYPE, mime_for_path(&file_path))
                        .header("Cache-Control", "no-store")
                        .body(std::borrow::Cow::Owned(bytes))
                        .unwrap();
                }
            }
            Response::builder()
                .status(404)
                .header(CONTENT_TYPE, "text/plain; charset=utf-8")
                .body(std::borrow::Cow::Owned(b"Not Found".to_vec()))
                .unwrap()
        })
        .with_ipc_handler(move |req| {
            let _ = proxy_for_ipc.send_event(UserEvent::RendererIpc(req.body().to_string()));
        })
        .with_url("http://jarvis.localhost/src/renderer/index.html")
        .build(&window)
        .expect("Failed to build WebView2 instance");

    install_webview2_camera_lock(&webview);

    // Spawn headless Node AI-only sidecar (only for @google/genai, edge-tts-universal, autonomous agent)
    let proxy_for_sidecar = proxy.clone();
    let sidecar = Arc::new(
        AiSidecar::spawn(&root_dir, is_smoke_test, move |msg| {
            let _ = proxy_for_sidecar.send_event(UserEvent::Sidecar(msg));
        })
        .expect("Failed to start Node AI sidecar"),
    );

    // In-process Rust telemetry engine (zero subprocesses, <1ms per sample, direct NVML)
    let telemetry = Arc::new(Mutex::new(TelemetryCollector::new()));
    let capturer = Arc::new(Mutex::new(ScreenCapturer::new()));

    if !is_smoke_test {
        let tel_clone = Arc::clone(&telemetry);
        let proxy_tel = proxy.clone();
        thread::spawn(move || loop {
            let stats = {
                let mut guard = tel_clone.lock().unwrap();
                serde_json::to_value(guard.collect(false)).unwrap_or(Value::Null)
            };
            let _ = proxy_tel.send_event(UserEvent::TelemetryTick(stats));
            thread::sleep(Duration::from_millis(2500));
        });

        let proxy_rt = proxy.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(3500));
            let _ = proxy_rt.send_event(UserEvent::StartupRoutinesTick);
        });
    }

    // System Tray (skipped in smoke test)
    let mut _tray_icon = None;
    let mut tray_show_id: Option<MenuId> = None;
    let mut tray_mini_id: Option<MenuId> = None;
    let mut tray_listen_id: Option<MenuId> = None;
    let mut tray_quit_id: Option<MenuId> = None;

    if !is_smoke_test {
        let item_show = MenuItem::new("HUD Penceresini Goster", true, None);
        let item_mini = MenuItem::new("Mini Arc Reactor Widget", true, None);
        let item_listen = MenuItem::new("Dinlemeyi Ac / Kapat (Alt+Space)", true, None);
        let item_quit = MenuItem::new("JARVIS'i Kapat", true, None);

        tray_show_id = Some(item_show.id().clone());
        tray_mini_id = Some(item_mini.id().clone());
        tray_listen_id = Some(item_listen.id().clone());
        tray_quit_id = Some(item_quit.id().clone());

        let tray_menu = Menu::new();
        let _ = tray_menu.append(&item_show);
        let _ = tray_menu.append(&item_mini);
        let _ = tray_menu.append(&item_listen);
        let _ = tray_menu.append(&PredefinedMenuItem::separator());
        let _ = tray_menu.append(&item_quit);

        if let Ok(t_icon) = TrayIconImg::from_rgba(icon_rgba, icon_w, icon_h) {
            if let Ok(tray) = TrayIconBuilder::new()
                .with_tooltip("J.A.R.V.I.S. MK.IX — Precision Avionics (Rust)")
                .with_icon(t_icon)
                .with_menu(Box::new(tray_menu))
                .build()
            {
                _tray_icon = Some(tray);
            }
        }

        let proxy_menu = proxy.clone();
        MenuEvent::set_event_handler(Some(move |ev: MenuEvent| {
            let _ = proxy_menu.send_event(UserEvent::TrayMenu(ev.id));
        }));
        let proxy_tray = proxy.clone();
        TrayIconEvent::set_event_handler(Some(move |ev: TrayIconEvent| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = ev
            {
                let _ = proxy_tray.send_event(UserEvent::TrayShow);
            }
        }));
    }

    // Global Hotkeys (skipped in smoke test)
    let mut hotkey_manager: Option<GlobalHotKeyManager> = None;
    let mut hk_listen_id: u32 = 0;
    let mut hk_toggle_hud_id: u32 = 0;
    let mut hk_abort_id: u32 = 0;
    let mut hk_mute: Option<HotKey> = None;

    if !is_smoke_test {
        if let Ok(mgr) = GlobalHotKeyManager::new() {
            let hk_listen = HotKey::new(Some(Modifiers::ALT), Code::Space);
            let hk_toggle = HotKey::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyJ);
            let hk_abort = HotKey::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyX);
            if mgr.register(hk_listen).is_ok() {
                hk_listen_id = hk_listen.id();
            }
            if mgr.register(hk_toggle).is_ok() {
                hk_toggle_hud_id = hk_toggle.id();
            }
            if mgr.register(hk_abort).is_ok() {
                hk_abort_id = hk_abort.id();
            }
            hotkey_manager = Some(mgr);

            let proxy_hk = proxy.clone();
            GlobalHotKeyEvent::set_event_handler(Some(move |ev: GlobalHotKeyEvent| {
                if ev.state == HotKeyState::Pressed {
                    let _ = proxy_hk.send_event(UserEvent::HotKeyPressed(ev.id));
                }
            }));
        }
    }

    let mut is_mini_mode = false;
    let mut is_quitting = false;
    let mut hud_capture_depth: u32 = 0;
    let mut pending_camera_host_calls: HashMap<String, u64> = HashMap::new();
    let mut smoke_errors: Vec<String> = Vec::new();
    let mut smoke_dom_ready = false;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if is_quitting || is_smoke_test {
                    sidecar.shutdown();
                    jarvis_win32::shutdown_fast_mode();
                    *control_flow = ControlFlow::Exit;
                } else {
                    window.set_visible(false);
                }
            }
            Event::UserEvent(user_ev) => match user_ev {
                UserEvent::TelemetryTick(stats) => {
                    eval_emit(&webview, "system:telemetry-update", &stats);
                }
                UserEvent::StartupRoutinesTick => {
                    sidecar.invoke(None, "routines:check-startup", Value::Null);
                }
                UserEvent::TrayShow => {
                    show_hud(&window);
                }
                UserEvent::TrayMenu(id) => {
                    if Some(&id) == tray_show_id.as_ref() {
                        if is_mini_mode {
                            set_mini_mode(&window, &webview, &mut is_mini_mode, false);
                        }
                        show_hud(&window);
                    } else if Some(&id) == tray_mini_id.as_ref() {
                        show_hud(&window);
                        let target = !is_mini_mode;
                        set_mini_mode(&window, &webview, &mut is_mini_mode, target);
                    } else if Some(&id) == tray_listen_id.as_ref() {
                        show_hud(&window);
                        eval_emit(&webview, "shortcut:toggle-listen", &Value::Null);
                    } else if Some(&id) == tray_quit_id.as_ref() {
                        is_quitting = true;
                        sidecar.shutdown();
                        jarvis_win32::shutdown_fast_mode();
                        *control_flow = ControlFlow::Exit;
                    }
                }
                UserEvent::HotKeyPressed(id) => {
                    if id == hk_listen_id {
                        show_hud(&window);
                        eval_emit(&webview, "shortcut:toggle-listen", &Value::Null);
                    } else if id == hk_toggle_hud_id {
                        if window.is_visible() && window.is_focused() {
                            window.set_visible(false);
                        } else {
                            show_hud(&window);
                        }
                    } else if id == hk_abort_id {
                        sidecar.invoke(
                            None,
                            "autonomous:abort",
                            json!("Ctrl+Shift+X acil durdurma"),
                        );
                        show_hud(&window);
                        eval_emit(
                            &webview,
                            "autonomous:status",
                            &json!({
                                "running": false,
                                "aborted": true,
                                "reason": "Ctrl+Shift+X acil durdurma"
                            }),
                        );
                    } else if let Some(m_hk) = hk_mute {
                        if id == m_hk.id() {
                            eval_emit(&webview, "shortcut:toggle-mic-mute", &Value::Null);
                        }
                    }
                }
                UserEvent::SmokeFinish => {
                    sidecar.shutdown();
                    jarvis_win32::shutdown_fast_mode();
                    let boot_ms = started_at.elapsed().as_millis();
                    let ok = smoke_errors.is_empty() && smoke_dom_ready;
                    if !ok {
                        eprintln!(
                            "RUST_DESKTOP_SMOKE_FAILED (dom_ready={}): {}",
                            smoke_dom_ready,
                            smoke_errors.join(" | ")
                        );
                    } else {
                        println!("RUST_DESKTOP_SMOKE_OK ({}ms)", boot_ms);
                    }
                    let _ = std::io::stdout().flush();
                    let _ = std::io::stderr().flush();
                    if is_smoke_test {
                        let _ = fs::remove_dir_all(&webview_user_data_dir);
                    }
                    std::process::exit(if ok { 0 } else { 1 });
                }
                UserEvent::Sidecar(incoming) => match incoming {
                    SidecarIncoming::Ready { config } => {
                        if !is_smoke_test {
                            let enabled = config
                                .get("micMuteHotkeyEnabled")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let spec = config
                                .get("micMuteHotkey")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            if enabled && !spec.is_empty() {
                                if let (Some(mgr), Some(parsed)) =
                                    (hotkey_manager.as_ref(), parse_hotkey_string(spec))
                                {
                                    if mgr.register(parsed).is_ok() {
                                        hk_mute = Some(parsed);
                                    }
                                }
                            }
                        }
                    }
                    SidecarIncoming::Response { id, ok, data, error } => {
                        eval_resolve(&webview, id, ok, &data, error.as_deref());
                    }
                    SidecarIncoming::Event { channel, payload } => {
                        eval_emit(&webview, &channel, &payload);
                    }
                    SidecarIncoming::HostCall { id, action, payload } => match action.as_str() {
                        "before_screen_capture" => {
                            let allow_hide_mini = payload
                                .get("allowHideMini")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            if !is_smoke_test
                                && window.is_visible()
                                && (!is_mini_mode || allow_hide_mini)
                            {
                                hud_capture_depth += 1;
                                if hud_capture_depth == 1 {
                                    set_window_opacity(&window, 0);
                                    thread::sleep(Duration::from_millis(22));
                                }
                            }
                            sidecar.respond_host_call(id, true, json!({ "ok": true }), None);
                        }
                        "after_screen_capture" => {
                            if hud_capture_depth > 0 {
                                hud_capture_depth -= 1;
                                if hud_capture_depth == 0 {
                                    set_window_opacity(&window, 255);
                                }
                            }
                            sidecar.respond_host_call(id, true, json!({ "ok": true }), None);
                        }
                        "before_pointer_action" => {
                            if !is_smoke_test {
                                dodge_hud_for_pointer(&window, &webview, &mut is_mini_mode, &payload);
                            }
                            sidecar.respond_host_call(id, true, json!({ "ok": true }), None);
                        }
                        "auto_started" => {
                            let was_mini = is_mini_mode;
                            if !is_mini_mode {
                                set_mini_mode(&window, &webview, &mut is_mini_mode, true);
                            }
                            sidecar.respond_host_call(
                                id,
                                true,
                                json!({ "wasMini": was_mini }),
                                None,
                            );
                        }
                        "auto_finished" => {
                            let restore_full = payload
                                .get("restoreFull")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            if restore_full && is_mini_mode {
                                set_mini_mode(&window, &webview, &mut is_mini_mode, false);
                            }
                            sidecar.respond_host_call(id, true, json!({ "ok": true }), None);
                        }
                        "show_hud_full" => {
                            if is_mini_mode {
                                set_mini_mode(&window, &webview, &mut is_mini_mode, false);
                            }
                            show_hud(&window);
                            sidecar.respond_host_call(id, true, json!({ "ok": true }), None);
                        }
                        "set_autostart" => {
                            if !is_smoke_test {
                                let enabled = payload
                                    .get("enabled")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                apply_autostart_registry(enabled);
                            }
                            sidecar.respond_host_call(id, true, json!({ "ok": true }), None);
                        }
                        "sync_mute_hotkey" => {
                            if !is_smoke_test {
                                if let Some(mgr) = hotkey_manager.as_ref() {
                                    if let Some(prev) = hk_mute.take() {
                                        let _ = mgr.unregister(prev);
                                    }
                                    let enabled = payload
                                        .get("enabled")
                                        .and_then(|v| v.as_bool())
                                        .unwrap_or(false);
                                    let spec = payload
                                        .get("hotkey")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    if enabled && !spec.is_empty() {
                                        if let Some(parsed) = parse_hotkey_string(spec) {
                                            if mgr.register(parsed).is_ok() {
                                                hk_mute = Some(parsed);
                                            }
                                        }
                                    }
                                }
                            }
                            sidecar.respond_host_call(id, true, json!({ "ok": true }), None);
                        }
                        "open_external" => {
                            let url = payload.get("url").and_then(|v| v.as_str()).unwrap_or("");
                            match open_external_url(url) {
                                Ok(()) => sidecar.respond_host_call(
                                    id,
                                    true,
                                    json!({ "opened": true }),
                                    None,
                                ),
                                Err(e) => {
                                    sidecar.respond_host_call(id, false, Value::Null, Some(e))
                                }
                            }
                        }
                        "capture_camera_frame" => {
                            let req_id = format!("cam_{}", id);
                            CAMERA_CAPTURE_AUTHORIZED.store(true, Ordering::SeqCst);
                            pending_camera_host_calls.insert(req_id.clone(), id);
                            eval_emit(
                                &webview,
                                "camera:capture-request",
                                &json!({ "requestId": req_id }),
                            );
                        }
                        "notify" => {
                            eval_emit(&webview, "__host:notify", &payload);
                            sidecar.respond_host_call(id, true, json!({ "ok": true }), None);
                        }
                        _ => {
                            sidecar.respond_host_call(id, true, Value::Null, None);
                        }
                    },
                    SidecarIncoming::Exited => {}
                },
                UserEvent::RendererIpc(body) => {
                    let msg: Value = match serde_json::from_str(&body) {
                        Ok(v) => v,
                        Err(_) => return,
                    };
                    let kind = msg.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    let channel = msg.get("channel").and_then(|v| v.as_str()).unwrap_or("");
                    let args = msg.get("args").cloned().unwrap_or(Value::Null);
                    let id = msg.get("id").and_then(|v| v.as_u64());

                    if kind == "send" {
                        match channel {
                            "window:start-drag" => {
                                let _ = window.drag_window();
                            }
                            "__smoke:error" => {
                                smoke_errors
                                    .push(args.as_str().unwrap_or("Renderer error").to_string());
                            }
                            "__lifecycle:dom-ready" => {
                                smoke_dom_ready = true;
                                if is_smoke_test {
                                    let stats = {
                                        let mut guard = telemetry.lock().unwrap();
                                        serde_json::to_value(guard.collect(false))
                                            .unwrap_or(Value::Null)
                                    };
                                    eval_emit(&webview, "system:telemetry-update", &stats);
                                    let p = proxy.clone();
                                    thread::spawn(move || {
                                        thread::sleep(Duration::from_millis(600));
                                        let _ = p.send_event(UserEvent::SmokeFinish);
                                    });
                                }
                            }
                            "camera:capture-response" => {
                                CAMERA_CAPTURE_AUTHORIZED.store(false, Ordering::SeqCst);
                                if let Some(req_id) =
                                    args.get("requestId").and_then(|v| v.as_str())
                                {
                                    if let Some(host_id) =
                                        pending_camera_host_calls.remove(req_id)
                                    {
                                        if let Some(err) =
                                            args.get("error").and_then(|v| v.as_str())
                                        {
                                            sidecar.respond_host_call(
                                                host_id,
                                                false,
                                                Value::Null,
                                                Some(err.to_string()),
                                            );
                                        } else {
                                            sidecar.respond_host_call(
                                                host_id,
                                                true,
                                                json!({
                                                    "base64": args.get("base64").cloned().unwrap_or(json!("")),
                                                    "mimeType": args.get("mimeType").cloned().unwrap_or(json!("image/jpeg")),
                                                    "width": args.get("width").cloned().unwrap_or(json!(0)),
                                                    "height": args.get("height").cloned().unwrap_or(json!(0)),
                                                }),
                                                None,
                                            );
                                        }
                                    }
                                }
                            }
                            "live:audio-in" | "live:audio-end" | "live:screen-in" => {
                                sidecar.invoke(None, channel, args);
                            }
                            _ => {}
                        }
                        return;
                    }

                    // Handle `invoke` calls: fast native Rust first, AI/SDK delegated to sidecar
                    let req_id = match id {
                        Some(i) => i,
                        None => return,
                    };

                    match channel {
                        "window:control" => {
                            let act = args.as_str().unwrap_or("");
                            match act {
                                "minimize" => window.set_minimized(true),
                                "hide" => window.set_visible(false),
                                "maximize" => window.set_maximized(!window.is_maximized()),
                                "quit" => {
                                    is_quitting = true;
                                    sidecar.shutdown();
                                    jarvis_win32::shutdown_fast_mode();
                                    *control_flow = ControlFlow::Exit;
                                }
                                _ => {}
                            }
                            eval_resolve(&webview, req_id, true, &Value::Null, None);
                        }
                        "window:mini-mode" => {
                            let enabled = args.as_bool().unwrap_or(false);
                            let state = set_mini_mode(&window, &webview, &mut is_mini_mode, enabled);
                            eval_resolve(&webview, req_id, true, &json!(state), None);
                        }
                        "wake:show-hud" => {
                            if is_mini_mode {
                                set_mini_mode(&window, &webview, &mut is_mini_mode, false);
                            }
                            show_hud(&window);
                            eval_resolve(&webview, req_id, true, &json!(true), None);
                        }
                        "shell:open-external" => {
                            let url = args.as_str().unwrap_or("");
                            let ok = open_external_url(url).is_ok();
                            eval_resolve(&webview, req_id, true, &json!(ok), None);
                        }
                        "system:telemetry" => {
                            // Direct in-process Rust telemetry (<1ms!)
                            let stats = {
                                let mut guard = telemetry.lock().unwrap();
                                serde_json::to_value(guard.collect(false)).unwrap_or(Value::Null)
                            };
                            eval_resolve(&webview, req_id, true, &stats, None);
                        }
                        "screen:capture" => {
                            // Direct in-process Rust GDI BitBlt + annotator + JPEG (~18ms!)
                            let hide_hud = args
                                .get("hideHud")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let annotate_grid = args
                                .get("annotateGrid")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let did_hide = hide_hud && !is_smoke_test && window.is_visible() && !is_mini_mode;
                            if did_hide {
                                set_window_opacity(&window, 0);
                                thread::sleep(Duration::from_millis(22));
                            }
                            let opts = CaptureOptions {
                                width: if hide_hud { 1600 } else { 1280 },
                                height: if hide_hud { 900 } else { 720 },
                                quality: if hide_hud { 88 } else { 82 },
                                annotate_grid,
                                ..Default::default()
                            };
                            let cap_res = {
                                let mut guard = capturer.lock().unwrap();
                                guard.capture_screen(&opts)
                            };
                            if did_hide {
                                set_window_opacity(&window, 255);
                            }
                            match cap_res {
                                Ok(shot) => {
                                    let val = serde_json::to_value(shot).unwrap_or(Value::Null);
                                    eval_resolve(&webview, req_id, true, &val, None);
                                }
                                Err(e) => {
                                    eval_resolve(&webview, req_id, false, &Value::Null, Some(&e));
                                }
                            }
                        }
                        _ => {
                            // Forward AI / config / memory / routines / weather / TTS to Node AI sidecar
                            sidecar.invoke(Some(req_id), channel, args);
                        }
                    }
                }
            },
            _ => {}
        }
    });
}
