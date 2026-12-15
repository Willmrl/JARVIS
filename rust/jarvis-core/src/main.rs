mod ui_tree;
use std::io::{self, BufRead, BufWriter, Write};

use jarvis_telemetry::TelemetryCollector;
use jarvis_vision::{CaptureOptions, ScreenCapturer};
use jarvis_win32::audio::control_volume;
use jarvis_win32::input::{
    click_abs, click_and_type_abs, drag_abs, execute_batch, move_abs, press_media_key,
    read_clipboard_unicode, release_modifiers, scroll, set_clipboard_unicode, shortcut,
    type_unicode, BatchOp,
};
use jarvis_win32::os_control::{
    close_application, delete_to_recycle_bin, open_application, open_external_url, system_power,
};
use jarvis_win32::window::{
    get_foreground_info, get_screen_and_cursor, get_state, list_visible_windows,
    manage_window_by_query,
};
use jarvis_win32::{init_fast_mode, shutdown_fast_mode};
use serde_json::{json, Value};

fn write_json_line(out: &mut BufWriter<io::StdoutLock<'_>>, val: &Value) {
    if let Ok(line) = serde_json::to_string(val) {
        let _ = writeln!(out, "{}", line);
        let _ = out.flush();
    }
}

fn handle_request(
    req: &Value,
    capturer: &mut ScreenCapturer,
    telemetry: &mut TelemetryCollector,
) -> Result<(Value, bool), String> {
    let op = req
        .get("op")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing op".to_string())?;

    match op {
        "exit" => Ok((json!({ "bye": true }), true)),
        "ping" => Ok((json!({ "pong": true, "engine": "rust" }), false)),

        "get_cursor" => {
            let info = get_screen_and_cursor();
            Ok((serde_json::to_value(info).map_err(|e| e.to_string())?, false))
        }
        "get_foreground" => {
            let info = get_foreground_info();
            Ok((serde_json::to_value(info).map_err(|e| e.to_string())?, false))
        }
        "list_windows" => {
            let wins = list_visible_windows();
            Ok((json!({ "windows": wins }), false))
        }
        "get_state" => {
            let st = get_state();
            Ok((serde_json::to_value(st).map_err(|e| e.to_string())?, false))
        }
        "manage_window" => {
            let action = req.get("action").and_then(|v| v.as_str()).unwrap_or("focus");
            let query = req.get("titleQuery").and_then(|v| v.as_str()).unwrap_or("");
            let res = manage_window_by_query(action, query)?;
            Ok((serde_json::to_value(res).map_err(|e| e.to_string())?, false))
        }
        "volume" => {
            let action = req.get("action").and_then(|v| v.as_str()).unwrap_or("get");
            let level = req.get("level").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let res = control_volume(action, level)?;
            Ok((serde_json::to_value(res).map_err(|e| e.to_string())?, false))
        }
        "media_key" => {
            let vk = req.get("vk").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
            press_media_key(vk);
            Ok((json!({ "success": true }), false))
        }
        "batch" => {
            let ops_val = req.get("ops").cloned().unwrap_or_else(|| json!([]));
            let ops: Vec<BatchOp> =
                serde_json::from_value(ops_val).map_err(|e| format!("Invalid batch ops: {}", e))?;
            let delay = req
                .get("interDelayMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(25);
            let executed = execute_batch(&ops, delay)?;
            Ok((json!({ "executed": executed }), false))
        }
        "move" => {
            let abs_x = req.get("absX").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let abs_y = req.get("absY").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let smooth = req.get("smooth").and_then(|v| v.as_bool()).unwrap_or(false);
            move_abs(abs_x, abs_y, smooth);
            Ok((json!({ "moved": true }), false))
        }
        "click" => {
            let abs_x = req.get("absX").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let abs_y = req.get("absY").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let button = req.get("button").and_then(|v| v.as_str()).unwrap_or("left");
            let clicks = req.get("clicks").and_then(|v| v.as_i64()).unwrap_or(1) as i32;
            let has_target = req.get("hasTarget").and_then(|v| v.as_bool()).unwrap_or(false);
            click_abs(abs_x, abs_y, button, clicks, has_target);
            Ok((json!({ "clicked": true }), false))
        }
        "click_and_type" => {
            let abs_x = req.get("absX").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let abs_y = req.get("absY").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let clicks = req.get("clicks").and_then(|v| v.as_i64()).unwrap_or(1) as i32;
            let text = req.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let clear_first = req.get("clearFirst").and_then(|v| v.as_bool()).unwrap_or(false);
            let press_enter = req.get("pressEnter").and_then(|v| v.as_bool()).unwrap_or(false);
            let use_clipboard = req
                .get("useClipboard")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            click_and_type_abs(
                abs_x,
                abs_y,
                clicks,
                text,
                clear_first,
                press_enter,
                use_clipboard,
            );
            Ok((json!({ "clickedAndTyped": true }), false))
        }
        "drag" => {
            let fx = req.get("fromAbsX").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let fy = req.get("fromAbsY").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let tx = req.get("toAbsX").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let ty = req.get("toAbsY").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            drag_abs(fx, fy, tx, ty);
            Ok((json!({ "dragged": true }), false))
        }
        "scroll" => {
            let delta = req.get("delta").and_then(|v| v.as_i64()).unwrap_or(-3) as i32;
            let abs_x = req.get("absX").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let abs_y = req.get("absY").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let has_target = req.get("hasTarget").and_then(|v| v.as_bool()).unwrap_or(false);
            scroll(delta, abs_x, abs_y, has_target);
            Ok((json!({ "scrolled": true }), false))
        }
        "type" => {
            let text = req.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let press_enter = req.get("pressEnter").and_then(|v| v.as_bool()).unwrap_or(false);
            let clear_first = req.get("clearFirst").and_then(|v| v.as_bool()).unwrap_or(false);
            let use_clipboard = req
                .get("useClipboard")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            type_unicode(text, press_enter, clear_first, use_clipboard);
            Ok((json!({ "typed": true }), false))
        }
        "shortcut" => {
            let vks: Vec<u16> = req
                .get("vks")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_u64().map(|n| n as u16))
                        .collect()
                })
                .unwrap_or_default();
            shortcut(&vks);
            Ok((json!({ "shortcut": true }), false))
        }
        "release_modifiers" => {
            release_modifiers();
            Ok((json!({ "released": true }), false))
        }
        "capture_screen" => {
            let opts: CaptureOptions =
                serde_json::from_value(req.clone()).unwrap_or_default();
            let shot = capturer.capture_screen(&opts)?;
            Ok((serde_json::to_value(shot).map_err(|e| e.to_string())?, false))
        }
        "get_ui_tree" => {
            let info = get_screen_and_cursor();
            let tree = ui_tree::start(info.screen_width as f64, info.screen_height as f64);
            Ok((json!(ui_tree::finish(tree)), false))
        }
        "capture_and_state" => {
            let mut opts: CaptureOptions =
                serde_json::from_value(req.clone()).unwrap_or_default();
            let state = get_state();
            let sw = state.cursor.screen_width.max(1) as f64;
            let sh = state.cursor.screen_height.max(1) as f64;
            let tree = if req["includeUiTree"] == true {
                ui_tree::start(sw, sh)
            } else {
                None
            };
            opts.has_cursor = true;
            opts.cursor_x = ((state.cursor.pixel_x as f64 / sw) * 1000.0).round();
            opts.cursor_y = ((state.cursor.pixel_y as f64 / sh) * 1000.0).round();
            let shot = capturer.capture_screen(&opts)?;
            Ok((json!({ "state": state, "screenshot": shot, "uiTree": ui_tree::finish(tree) }), false))
        }
        "telemetry" => {
            let detailed = req.get("detailed").and_then(|v| v.as_bool()).unwrap_or(false);
            let stats = telemetry.collect(detailed);
            Ok((serde_json::to_value(stats).map_err(|e| e.to_string())?, false))
        }
        "open_app" => {
            let app_name = req.get("appName").and_then(|v| v.as_str()).unwrap_or("");
            let res = open_application(app_name)?;
            Ok((serde_json::to_value(res).map_err(|e| e.to_string())?, false))
        }
        "close_app" => {
            let proc_name = req.get("processName").and_then(|v| v.as_str()).unwrap_or("");
            let res = close_application(proc_name)?;
            Ok((serde_json::to_value(res).map_err(|e| e.to_string())?, false))
        }
        "delete_recycle" => {
            let path = req.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let res = delete_to_recycle_bin(path)?;
            Ok((serde_json::to_value(res).map_err(|e| e.to_string())?, false))
        }
        "system_power" => {
            let action = req.get("action").and_then(|v| v.as_str()).unwrap_or("");
            let res = system_power(action)?;
            Ok((serde_json::to_value(res).map_err(|e| e.to_string())?, false))
        }
        "open_url" => {
            let url = req.get("url").and_then(|v| v.as_str()).unwrap_or("");
            open_external_url(url)?;
            Ok((json!({ "opened": true, "url": url }), false))
        }
        "clipboard_read" => {
            let text = read_clipboard_unicode().unwrap_or_default();
            Ok((json!({ "text": text }), false))
        }
        "clipboard_write" => {
            let text = req.get("text").and_then(|v| v.as_str()).unwrap_or("");
            if !set_clipboard_unicode(text) {
                return Err("Pano yazilamadi.".to_string());
            }
            Ok((json!({ "copied": true, "length": text.chars().count() }), false))
        }
        other => Err(format!("Unknown op: {}", other)),
    }
}

fn main() {
    init_fast_mode();

    let mut capturer = ScreenCapturer::new();
    let mut telemetry = TelemetryCollector::new();

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = BufWriter::new(stdout.lock());

    write_json_line(&mut out, &json!({ "ready": true, "engine": "rust" }));

    for line_res in stdin.lock().lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                write_json_line(
                    &mut out,
                    &json!({ "id": 0, "ok": false, "error": format!("JSON parse error: {}", e) }),
                );
                continue;
            }
        };
        let id = req.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        match handle_request(&req, &mut capturer, &mut telemetry) {
            Ok((data, should_exit)) => {
                write_json_line(&mut out, &json!({ "id": id, "ok": true, "data": data }));
                if should_exit {
                    break;
                }
            }
            Err(err) => {
                write_json_line(&mut out, &json!({ "id": id, "ok": false, "error": err }));
            }
        }
    }

    shutdown_fast_mode();
}
