use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use windows_sys::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM, POINT, RECT};
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, EnumWindows, GetCursorPos, GetForegroundWindow, GetSystemMetrics,
    GetWindowRect, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
    IsWindowVisible, SetForegroundWindow, ShowWindow, SM_CXSCREEN, SM_CYSCREEN, SW_MAXIMIZE,
    SW_MINIMIZE, SW_RESTORE,
};

use crate::{from_wide_slice, init_fast_mode};

static PROC_NAME_CACHE: Mutex<Option<HashMap<u32, String>>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorScreenInfo {
    pub pixel_x: i32,
    pub pixel_y: i32,
    pub screen_width: i32,
    pub screen_height: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundWindowInfo {
    pub title: String,
    pub process_name: String,
    pub pid: u32,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub screen_width: i32,
    pub screen_height: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct WindowEntry {
    #[serde(rename = "ProcessName")]
    pub process_name: String,
    #[serde(rename = "Id")]
    pub id: u32,
    #[serde(rename = "MainWindowTitle")]
    pub main_window_title: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ManagedWindowResult {
    #[serde(rename = "ProcessName")]
    pub process_name: String,
    #[serde(rename = "MainWindowTitle")]
    pub main_window_title: String,
    #[serde(rename = "Action")]
    pub action: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FullGuiState {
    pub cursor: CursorScreenInfo,
    pub foreground: ForegroundWindowInfo,
    pub windows: Vec<WindowEntry>,
}

pub fn get_process_name_fast(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    if let Ok(guard) = PROC_NAME_CACHE.lock() {
        if let Some(map) = guard.as_ref() {
            if let Some(cached) = map.get(&pid) {
                return cached.clone();
            }
        }
    }

    let mut name = String::new();
    unsafe {
        let h_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if !h_proc.is_null() {
            let mut buf = [0u16; 320];
            let mut size = buf.len() as u32;
            if QueryFullProcessImageNameW(h_proc, 0, buf.as_mut_ptr(), &mut size) != 0 && size > 0 {
                let full_path = String::from_utf16_lossy(&buf[..size as usize]);
                if let Some(stem) = Path::new(&full_path).file_stem().and_then(|s| s.to_str()) {
                    name = stem.to_string();
                }
            }
            CloseHandle(h_proc);
        }
    }

    if let Ok(mut guard) = PROC_NAME_CACHE.lock() {
        let map = guard.get_or_insert_with(HashMap::new);
        if map.len() > 256 {
            map.clear();
        }
        map.insert(pid, name.clone());
    }
    name
}

pub fn get_screen_size() -> (i32, i32) {
    init_fast_mode();
    unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN).max(1);
        let h = GetSystemMetrics(SM_CYSCREEN).max(1);
        (w, h)
    }
}

pub fn get_screen_and_cursor() -> CursorScreenInfo {
    let (w, h) = get_screen_size();
    let mut pt = POINT { x: 0, y: 0 };
    unsafe {
        GetCursorPos(&mut pt);
    }
    CursorScreenInfo {
        pixel_x: pt.x,
        pixel_y: pt.y,
        screen_width: w,
        screen_height: h,
    }
}

pub fn get_foreground_info() -> ForegroundWindowInfo {
    let (w, h) = get_screen_size();
    let mut title = String::new();
    let mut process_name = String::new();
    let mut pid: u32 = 0;
    let (mut left, mut top, mut right, mut bottom) = (0, 0, w, h);

    unsafe {
        let hwnd = GetForegroundWindow();
        if !hwnd.is_null() {
            let mut buf = [0u16; 512];
            let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if len > 0 {
                title = String::from_utf16_lossy(&buf[..len as usize]);
            }
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid > 0 {
                process_name = get_process_name_fast(pid);
            }
            let mut rect = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetWindowRect(hwnd, &mut rect) != 0 {
                left = rect.left;
                top = rect.top;
                right = rect.right;
                bottom = rect.bottom;
            }
        }
    }

    ForegroundWindowInfo {
        title,
        process_name,
        pid,
        left,
        top,
        right,
        bottom,
        screen_width: w,
        screen_height: h,
    }
}

pub fn list_visible_windows() -> Vec<WindowEntry> {
    struct Collector {
        items: Vec<WindowEntry>,
        limit: usize,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let col = &mut *(lparam as *mut Collector);
        if col.items.len() >= col.limit {
            return 0;
        }
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return 1;
        }
        let cap = (len as usize + 2).min(256);
        let mut buf = vec![0u16; cap];
        let written = GetWindowTextW(hwnd, buf.as_mut_ptr(), cap as i32);
        if written <= 0 {
            return 1;
        }
        let title = from_wide_slice(&buf[..written as usize]).trim().to_string();
        if title.is_empty() {
            return 1;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let proc_name = if pid > 0 {
            get_process_name_fast(pid)
        } else {
            String::new()
        };
        col.items.push(WindowEntry {
            process_name: proc_name,
            id: pid,
            main_window_title: title,
        });
        if col.items.len() >= col.limit {
            0
        } else {
            1
        }
    }

    let mut collector = Collector {
        items: Vec::with_capacity(35),
        limit: 35,
    };
    unsafe {
        EnumWindows(Some(enum_proc), &mut collector as *mut Collector as LPARAM);
    }
    collector.items
}

pub fn manage_window_by_query(action: &str, query: &str) -> Result<ManagedWindowResult, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("Pencere islemi icin uygulama veya baslik adi gerekli.".to_string());
    }
    let needle = trimmed.to_lowercase();

    struct MatchCtx {
        needle: String,
        hwnd: HWND,
        title: String,
        proc_name: String,
    }

    unsafe extern "system" fn find_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut MatchCtx);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return 1;
        }
        let cap = (len as usize + 2).min(512);
        let mut buf = vec![0u16; cap];
        let written = GetWindowTextW(hwnd, buf.as_mut_ptr(), cap as i32);
        if written <= 0 {
            return 1;
        }
        let title = from_wide_slice(&buf[..written as usize]).trim().to_string();
        if title.is_empty() {
            return 1;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let proc_name = if pid > 0 {
            get_process_name_fast(pid)
        } else {
            String::new()
        };
        if title.to_lowercase().contains(&ctx.needle)
            || proc_name.to_lowercase().contains(&ctx.needle)
        {
            ctx.hwnd = hwnd;
            ctx.title = title;
            ctx.proc_name = proc_name;
            return 0;
        }
        1
    }

    let mut ctx = MatchCtx {
        needle,
        hwnd: std::ptr::null_mut(),
        title: String::new(),
        proc_name: String::new(),
    };
    unsafe {
        EnumWindows(Some(find_proc), &mut ctx as *mut MatchCtx as LPARAM);
    }

    if ctx.hwnd.is_null() {
        return Err(format!("Eslesen acik pencere bulunamadi: {}", query));
    }

    let act = if action.is_empty() {
        "focus".to_string()
    } else {
        action.to_lowercase()
    };
    let sw_code = match act.as_str() {
        "minimize" => SW_MINIMIZE,
        "maximize" => SW_MAXIMIZE,
        _ => SW_RESTORE,
    };

    unsafe {
        ShowWindow(ctx.hwnd, sw_code);
        if act == "focus" || act == "maximize" {
            BringWindowToTop(ctx.hwnd);
            SetForegroundWindow(ctx.hwnd);
        }
    }

    Ok(ManagedWindowResult {
        process_name: ctx.proc_name,
        main_window_title: ctx.title,
        action: act,
    })
}

pub fn get_state() -> FullGuiState {
    FullGuiState {
        cursor: get_screen_and_cursor(),
        foreground: get_foreground_info(),
        windows: list_visible_windows(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screen_and_cursor_returns_valid_dimensions() {
        let info = get_screen_and_cursor();
        assert!(info.screen_width >= 640);
        assert!(info.screen_height >= 480);
    }

    #[test]
    fn list_visible_windows_succeeds() {
        let wins = list_visible_windows();
        assert!(wins.len() <= 35);
    }
}
