use std::mem::size_of;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

use serde::Deserialize;
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    SetClipboardData,
};
use windows_sys::Win32::Foundation::GlobalFree;
use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT,
};

use crate::init_fast_mode;
use crate::window::get_screen_and_cursor;

const CF_UNICODETEXT: u32 = 13;
static PASTE_RESTORE_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOp {
    pub op: String,
    #[serde(default)]
    pub abs_x: i32,
    #[serde(default)]
    pub abs_y: i32,
    #[serde(default)]
    pub from_abs_x: i32,
    #[serde(default)]
    pub from_abs_y: i32,
    #[serde(default)]
    pub to_abs_x: i32,
    #[serde(default)]
    pub to_abs_y: i32,
    #[serde(default)]
    pub smooth: bool,
    #[serde(default)]
    pub button: String,
    #[serde(default = "default_clicks")]
    pub clicks: i32,
    #[serde(default)]
    pub has_target: bool,
    #[serde(default)]
    pub delta: i32,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub press_enter: bool,
    #[serde(default)]
    pub clear_first: bool,
    #[serde(default)]
    pub use_clipboard: bool,
    #[serde(default)]
    pub vks: Vec<u16>,
    #[serde(default = "default_sleep_ms")]
    pub ms: u64,
}

fn default_clicks() -> i32 {
    1
}
fn default_sleep_ms() -> u64 {
    40
}

#[inline]
fn send_mouse(dx: i32, dy: i32, flags: u32, mouse_data: u32) {
    let inp = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: mouse_data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        SendInput(1, &inp, size_of::<INPUT>() as i32);
    }
}

#[inline]
fn make_key_input(vk: u16, scan: u16, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

pub fn move_abs(target_abs_x: i32, target_abs_y: i32, smooth: bool) {
    init_fast_mode();
    if !smooth {
        send_mouse(
            target_abs_x,
            target_abs_y,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE,
            0,
        );
        thread::sleep(Duration::from_millis(2));
        return;
    }
    let cur = get_screen_and_cursor();
    let max_w = (cur.screen_width - 1).max(1) as f64;
    let max_h = (cur.screen_height - 1).max(1) as f64;
    let cur_abs_x = ((cur.pixel_x as f64 / max_w) * 65535.0).round() as i32;
    let cur_abs_y = ((cur.pixel_y as f64 / max_h) * 65535.0).round() as i32;
    let mid_x = (cur_abs_x + target_abs_x) / 2;
    let mid_y = (cur_abs_y + target_abs_y) / 2;
    send_mouse(mid_x, mid_y, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
    thread::sleep(Duration::from_millis(2));
    send_mouse(
        target_abs_x,
        target_abs_y,
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE,
        0,
    );
    thread::sleep(Duration::from_millis(2));
}

pub fn click_abs(target_abs_x: i32, target_abs_y: i32, button: &str, clicks: i32, has_target: bool) {
    init_fast_mode();
    if has_target {
        send_mouse(
            target_abs_x,
            target_abs_y,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE,
            0,
        );
        thread::sleep(Duration::from_millis(3));
    }
    let (down_flag, up_flag) = match button {
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
    };

    let count = clicks.clamp(1, 3);
    for i in 0..count {
        send_mouse(0, 0, down_flag, 0);
        thread::sleep(Duration::from_millis(6));
        send_mouse(0, 0, up_flag, 0);
        if i < count - 1 {
            thread::sleep(Duration::from_millis(22));
        }
    }
}

pub fn drag_abs(from_abs_x: i32, from_abs_y: i32, to_abs_x: i32, to_abs_y: i32) {
    init_fast_mode();
    send_mouse(
        from_abs_x,
        from_abs_y,
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE,
        0,
    );
    thread::sleep(Duration::from_millis(6));
    send_mouse(0, 0, MOUSEEVENTF_LEFTDOWN, 0);
    thread::sleep(Duration::from_millis(8));
    let steps = 5;
    for i in 1..=steps {
        let t = i as f64 / steps as f64;
        let ix = (from_abs_x as f64 + (to_abs_x - from_abs_x) as f64 * t).round() as i32;
        let iy = (from_abs_y as f64 + (to_abs_y - from_abs_y) as f64 * t).round() as i32;
        send_mouse(ix, iy, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
        thread::sleep(Duration::from_millis(3));
    }
    thread::sleep(Duration::from_millis(6));
    send_mouse(0, 0, MOUSEEVENTF_LEFTUP, 0);
}

pub fn scroll(delta: i32, target_abs_x: i32, target_abs_y: i32, has_target: bool) {
    init_fast_mode();
    if has_target {
        send_mouse(
            target_abs_x,
            target_abs_y,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE,
            0,
        );
        thread::sleep(Duration::from_millis(5));
    }
    let wheel_data = (delta.wrapping_mul(120)) as u32;
    send_mouse(0, 0, MOUSEEVENTF_WHEEL, wheel_data);
}

fn try_open_clipboard() -> bool {
    for _ in 0..6 {
        unsafe {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                return true;
            }
        }
        thread::sleep(Duration::from_millis(8));
    }
    false
}

pub fn set_clipboard_unicode(text: &str) -> bool {
    if !try_open_clipboard() {
        return false;
    }
    let result = (|| unsafe {
        EmptyClipboard();
        let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        let byte_len = wide.len() * size_of::<u16>();
        let h_global = GlobalAlloc(GMEM_MOVEABLE, byte_len);
        if h_global.is_null() {
            return false;
        }
        let ptr = GlobalLock(h_global) as *mut u16;
        if ptr.is_null() {
            GlobalFree(h_global);
            return false;
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        GlobalUnlock(h_global);
        if SetClipboardData(CF_UNICODETEXT, h_global).is_null() {
            GlobalFree(h_global);
            return false;
        }
        true
    })();
    unsafe {
        CloseClipboard();
    }
    result
}

pub fn read_clipboard_unicode() -> Option<String> {
    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
            return None;
        }
    }
    if !try_open_clipboard() {
        return None;
    }
    let result = (|| unsafe {
        let handle = GetClipboardData(CF_UNICODETEXT);
        if handle.is_null() {
            return None;
        }
        let ptr = GlobalLock(handle) as *const u16;
        if ptr.is_null() {
            return None;
        }
        let mut len = 0usize;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let text = String::from_utf16_lossy(slice);
        GlobalUnlock(handle);
        Some(text)
    })();
    unsafe {
        CloseClipboard();
    }
    result
}

fn contains_surrogate(text: &str) -> bool {
    text.chars().any(|c| (c as u32) > 0xFFFF)
}

pub fn paste_unicode(text: &str, press_enter: bool, clear_first: bool) -> bool {
    if clear_first {
        shortcut(&[0x11, 0x41]);
        thread::sleep(Duration::from_millis(10));
        shortcut(&[0x08]);
        thread::sleep(Duration::from_millis(12));
    }
    if !text.is_empty() {
        let my_gen = PASTE_RESTORE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let previous = read_clipboard_unicode();
        if !set_clipboard_unicode(text) {
            return false;
        }
        thread::sleep(Duration::from_millis(10));
        shortcut(&[0x11, 0x56]); // Ctrl+V
        thread::sleep(Duration::from_millis(if press_enter { 68 } else { 36 }));
        if let Some(prev_clip) = previous {
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(160));
                if PASTE_RESTORE_GEN.load(Ordering::SeqCst) == my_gen {
                    let _ = set_clipboard_unicode(&prev_clip);
                }
            });
        }
    }
    if press_enter {
        thread::sleep(Duration::from_millis(14));
        shortcut(&[0x0D]);
    }
    true
}

pub fn type_unicode(text: &str, press_enter: bool, clear_first: bool, use_clipboard: bool) {
    init_fast_mode();
    if !text.is_empty()
        && (use_clipboard || contains_surrogate(text) || text.chars().count() >= 8 || text.contains('\n'))
    {
        if paste_unicode(text, press_enter, clear_first) {
            return;
        }
    }
    if clear_first {
        shortcut(&[0x11, 0x41]);
        thread::sleep(Duration::from_millis(12));
        shortcut(&[0x08]);
        thread::sleep(Duration::from_millis(15));
    }
    if !text.is_empty() {
        let mut inputs: Vec<INPUT> = Vec::with_capacity(text.len() * 2);
        for ch in text.chars() {
            if ch == '\r' {
                continue;
            }
            if ch == '\n' {
                if !inputs.is_empty() {
                    unsafe {
                        SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32);
                    }
                    inputs.clear();
                }
                shortcut(&[0x10, 0x0D]);
                thread::sleep(Duration::from_millis(6));
                continue;
            }
            let mut utf16 = [0u16; 2];
            let units = ch.encode_utf16(&mut utf16);
            if units.len() == 2 {
                inputs.push(make_key_input(0, units[0], KEYEVENTF_UNICODE));
                inputs.push(make_key_input(0, units[1], KEYEVENTF_UNICODE));
                inputs.push(make_key_input(0, units[0], KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                inputs.push(make_key_input(0, units[1], KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
            } else {
                inputs.push(make_key_input(0, units[0], KEYEVENTF_UNICODE));
                inputs.push(make_key_input(0, units[0], KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
            }
        }
        if !inputs.is_empty() {
            unsafe {
                SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32);
            }
            thread::sleep(Duration::from_millis(6));
        }
    }
    if press_enter {
        thread::sleep(Duration::from_millis(18));
        shortcut(&[0x0D]);
    }
}

pub fn click_and_type_abs(
    target_abs_x: i32,
    target_abs_y: i32,
    clicks: i32,
    text: &str,
    clear_first: bool,
    press_enter: bool,
    use_clipboard: bool,
) {
    click_abs(target_abs_x, target_abs_y, "left", clicks, true);
    thread::sleep(Duration::from_millis(24));
    type_unicode(text, press_enter, clear_first, use_clipboard);
}

pub fn shortcut(vks: &[u16]) {
    if vks.is_empty() {
        return;
    }
    init_fast_mode();
    let downs: Vec<INPUT> = vks.iter().map(|&vk| make_key_input(vk, 0, 0)).collect();
    unsafe {
        SendInput(downs.len() as u32, downs.as_ptr(), size_of::<INPUT>() as i32);
    }
    thread::sleep(Duration::from_millis(10));
    let ups: Vec<INPUT> = vks
        .iter()
        .rev()
        .map(|&vk| make_key_input(vk, 0, KEYEVENTF_KEYUP))
        .collect();
    unsafe {
        SendInput(ups.len() as u32, ups.as_ptr(), size_of::<INPUT>() as i32);
    }
}

pub fn press_media_key(vk: u16) {
    shortcut(&[vk]);
}

pub fn release_modifiers() {
    const MODS: [u16; 11] = [0x10, 0xA0, 0xA1, 0x11, 0xA2, 0xA3, 0x12, 0xA4, 0xA5, 0x5B, 0x5C];
    let ups: Vec<INPUT> = MODS
        .iter()
        .map(|&vk| make_key_input(vk, 0, KEYEVENTF_KEYUP))
        .collect();
    unsafe {
        SendInput(ups.len() as u32, ups.as_ptr(), size_of::<INPUT>() as i32);
    }
}

pub fn execute_batch(ops: &[BatchOp], inter_delay_ms: u64) -> Result<usize, String> {
    let delay = inter_delay_ms.min(500);
    for (idx, item) in ops.iter().enumerate() {
        match item.op.as_str() {
            "move" => move_abs(item.abs_x, item.abs_y, item.smooth),
            "click" => click_abs(
                item.abs_x,
                item.abs_y,
                if item.button.is_empty() {
                    "left"
                } else {
                    item.button.as_str()
                },
                item.clicks,
                item.has_target,
            ),
            "click_and_type" => click_and_type_abs(
                item.abs_x,
                item.abs_y,
                item.clicks,
                &item.text,
                item.clear_first,
                item.press_enter,
                item.use_clipboard,
            ),
            "drag" => drag_abs(item.from_abs_x, item.from_abs_y, item.to_abs_x, item.to_abs_y),
            "scroll" => scroll(item.delta, item.abs_x, item.abs_y, item.has_target),
            "type" => type_unicode(&item.text, item.press_enter, item.clear_first, item.use_clipboard),
            "shortcut" => shortcut(&item.vks),
            "sleep" => thread::sleep(Duration::from_millis(item.ms.clamp(5, 1500))),
            other => return Err(format!("Unknown batch op: {}", other)),
        }
        if idx + 1 < ops.len() && delay > 0 {
            thread::sleep(Duration::from_millis(delay));
        }
    }
    Ok(ops.len())
}
