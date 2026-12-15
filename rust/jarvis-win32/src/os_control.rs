use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr;

use serde::Serialize;
use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Power::SetSuspendState;
use windows_sys::Win32::System::Shutdown::LockWorkStation;
use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
use windows_sys::Win32::UI::Shell::{
    SHFileOperationW, ShellExecuteW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
    FO_DELETE, SHFILEOPSTRUCTW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::window::list_visible_windows;
use crate::{from_wide_slice, normalize_tr, to_wide_null};

#[derive(Debug, Clone, Serialize)]
pub struct OpenAppResult {
    pub opened: bool,
    pub app: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CloseAppResult {
    pub closed: bool,
    pub process: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteRecycleResult {
    pub deleted: bool,
    pub moved_to_recycle_bin: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PowerResult {
    pub executed: bool,
    pub action: String,
}

fn app_alias(key: &str) -> Option<&'static str> {
    match key {
        "chrome" | "google chrome" => Some("chrome.exe"),
        "tarayici" | "edge" | "microsoft edge" => Some("msedge.exe"),
        "notepad" | "not defteri" => Some("notepad.exe"),
        "calc" | "hesap" | "hesap makinesi" | "calculator" => Some("calc.exe"),
        "paint" => Some("mspaint.exe"),
        "explorer" | "dosya gezgini" | "dosyalar" => Some("explorer.exe"),
        "cmd" => Some("cmd.exe"),
        "powershell" => Some("powershell.exe"),
        "terminal" | "windows terminal" => Some("wt.exe"),
        "settings" | "ayarlar" => Some("ms-settings:"),
        "spotify" => Some("spotify:"),
        "discord" => Some("Discord.exe"),
        "steam" => Some("steam://open/main"),
        "vscode" | "vs code" | "visual studio code" => Some("code"),
        "taskmgr" | "gorev yoneticisi" => Some("taskmgr.exe"),
        "word" => Some("winword.exe"),
        "excel" => Some("excel.exe"),
        "powerpoint" => Some("powerpnt.exe"),
        _ => None,
    }
}

fn shell_execute_open(target: &str, params: Option<&str>) -> Result<(), String> {
    let verb = to_wide_null("open");
    let file = to_wide_null(target);
    let p_wide = params.map(to_wide_null);
    let p_ptr = p_wide.as_ref().map_or(ptr::null(), |v| v.as_ptr());
    let ret = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            p_ptr,
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if (ret as isize) > 32 {
        Ok(())
    } else {
        Err(format!("Uygulama baslatilamadi ({}): {}", ret as isize, target))
    }
}

fn resolve_known_executable(target: &str) -> Option<(PathBuf, Vec<String>)> {
    let sys_root = env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    let sys32 = Path::new(&sys_root).join("System32").join(target);
    if sys32.exists() {
        return Some((sys32, vec![]));
    }
    let win_dir = Path::new(&sys_root).join(target);
    if win_dir.exists() {
        return Some((win_dir, vec![]));
    }

    let pf = env::var("PROGRAMFILES").unwrap_or_else(|_| "C:\\Program Files".to_string());
    let pf86 = env::var("PROGRAMFILES(X86)").unwrap_or_else(|_| "C:\\Program Files (x86)".to_string());
    let local = env::var("LOCALAPPDATA").unwrap_or_default();

    let candidates: Vec<(PathBuf, Vec<String>)> = match target {
        "chrome.exe" => vec![
            (Path::new(&pf).join("Google\\Chrome\\Application\\chrome.exe"), vec![]),
            (Path::new(&pf86).join("Google\\Chrome\\Application\\chrome.exe"), vec![]),
            (Path::new(&local).join("Google\\Chrome\\Application\\chrome.exe"), vec![]),
        ],
        "msedge.exe" => vec![
            (Path::new(&pf86).join("Microsoft\\Edge\\Application\\msedge.exe"), vec![]),
            (Path::new(&pf).join("Microsoft\\Edge\\Application\\msedge.exe"), vec![]),
        ],
        "Discord.exe" => vec![(
            Path::new(&local).join("Discord\\Update.exe"),
            vec!["--processStart".to_string(), "Discord.exe".to_string()],
        )],
        _ => vec![],
    };

    candidates.into_iter().find(|(p, _)| p.exists())
}

fn find_start_menu_shortcut(query_lower: &str) -> Option<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(pd) = env::var("ProgramData") {
        dirs.push(PathBuf::from(pd).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    if let Ok(ad) = env::var("APPDATA") {
        dirs.push(PathBuf::from(ad).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }

    fn walk(dir: &Path, needle: &str, depth: usize) -> Option<PathBuf> {
        if depth > 5 {
            return None;
        }
        let entries = fs::read_dir(dir).ok()?;
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if let Some(found) = walk(&p, needle, depth + 1) {
                    return Some(found);
                }
            } else if p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("lnk"))
                .unwrap_or(false)
            {
                if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                    if stem.to_lowercase().contains(needle) || normalize_tr(stem).contains(needle) {
                        return Some(p);
                    }
                }
            }
        }
        None
    }

    let norm_query = normalize_tr(query_lower);
    for d in dirs {
        if let Some(found) = walk(&d, &norm_query, 0) {
            return Some(found);
        }
    }
    None
}

pub fn open_application(app_name: &str) -> Result<OpenAppResult, String> {
    let raw = app_name.trim();
    if raw.is_empty() {
        return Err("Uygulama adi belirtilmedi.".to_string());
    }
    let key = normalize_tr(raw);

    if let Some(mapped) = app_alias(&key) {
        if mapped.contains(':') {
            shell_execute_open(mapped, None)?;
            return Ok(OpenAppResult {
                opened: true,
                app: raw.to_string(),
                target: Some(mapped.to_string()),
                detail: None,
            });
        }
        if let Some((exe, args)) = resolve_known_executable(mapped) {
            if Command::new(&exe).args(&args).spawn().is_ok() {
                return Ok(OpenAppResult {
                    opened: true,
                    app: raw.to_string(),
                    target: Some(mapped.to_string()),
                    detail: None,
                });
            }
        }
        if shell_execute_open(mapped, None).is_ok() {
            return Ok(OpenAppResult {
                opened: true,
                app: raw.to_string(),
                target: Some(mapped.to_string()),
                detail: None,
            });
        }
    }

    if let Some(lnk) = find_start_menu_shortcut(&raw.to_lowercase()) {
        let base = lnk
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(raw)
            .to_string();
        shell_execute_open(&lnk.to_string_lossy(), None)?;
        return Ok(OpenAppResult {
            opened: true,
            app: raw.to_string(),
            target: None,
            detail: Some(format!("SHORTCUT:{}", base)),
        });
    }

    shell_execute_open(raw, None)?;
    Ok(OpenAppResult {
        opened: true,
        app: raw.to_string(),
        target: None,
        detail: Some(format!("DIRECT:{}", raw)),
    })
}

pub fn close_application(process_name: &str) -> Result<CloseAppResult, String> {
    let raw = process_name
        .trim()
        .trim_end_matches(".exe")
        .trim_end_matches(".EXE");
    if raw.is_empty() {
        return Err("Kapatilacak uygulama adi belirtilmedi.".to_string());
    }
    let needle = raw.to_lowercase();
    let self_pid = std::process::id();

    let mut matched_pids: Vec<(u32, String)> = Vec::new();
    let mut seen_pids: HashSet<u32> = HashSet::new();

    // 1. Match by running process name via ToolHelp snapshot
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap != INVALID_HANDLE_VALUE && !snap.is_null() {
            let mut pe: PROCESSENTRY32W = std::mem::zeroed();
            pe.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snap, &mut pe) != 0 {
                loop {
                    let exe = from_wide_slice(&pe.szExeFile);
                    let stem = exe
                        .trim_end_matches(".exe")
                        .trim_end_matches(".EXE")
                        .to_string();
                    if pe.th32ProcessID != self_pid && stem.to_lowercase().contains(&needle) {
                        if seen_pids.insert(pe.th32ProcessID) {
                            matched_pids.push((pe.th32ProcessID, stem));
                        }
                    }
                    if Process32NextW(snap, &mut pe) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
    }

    // 2. Also match by visible window title
    for w in list_visible_windows() {
        if w.id != self_pid
            && (w.main_window_title.to_lowercase().contains(&needle)
                || w.process_name.to_lowercase().contains(&needle))
        {
            if seen_pids.insert(w.id) {
                matched_pids.push((w.id, w.process_name));
            }
        }
    }

    if matched_pids.is_empty() {
        return Err(format!("Calisan eslesen uygulama bulunamadi: {}", raw));
    }

    let mut closed_names: Vec<String> = Vec::new();
    let mut any_closed = false;
    for (pid, name) in matched_pids {
        unsafe {
            let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if !h.is_null() {
                if TerminateProcess(h, 1) != 0 {
                    any_closed = true;
                    if !closed_names.contains(&name) && !name.is_empty() {
                        closed_names.push(name);
                    }
                }
                CloseHandle(h);
            }
        }
    }

    if !any_closed {
        return Err(format!("Uygulama sonlandirilamadi (yetki gerekebilir): {}", raw));
    }

    Ok(CloseAppResult {
        closed: true,
        process: closed_names.join(", "),
    })
}

pub fn delete_to_recycle_bin(file_path: &str) -> Result<DeleteRecycleResult, String> {
    let p = Path::new(file_path);
    if !p.exists() {
        return Err(format!("Silinecek dosya veya klasor bulunamadi: {}", file_path));
    }
    // SHFileOperationW requires double-NUL terminated UTF-16 path
    let mut double_null: Vec<u16> = file_path.encode_utf16().collect();
    double_null.push(0);
    double_null.push(0);

    let mut op: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
    op.wFunc = FO_DELETE;
    op.pFrom = double_null.as_ptr();
    op.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI) as u16;

    let res = unsafe { SHFileOperationW(&mut op) };
    if res != 0 {
        return Err(format!("Geri Donusum Kutusuna tasinamadi (kod: {})", res));
    }

    Ok(DeleteRecycleResult {
        deleted: true,
        moved_to_recycle_bin: true,
        path: file_path.to_string(),
    })
}

pub fn system_power(action: &str) -> Result<PowerResult, String> {
    let act = action.trim().to_lowercase();
    match act.as_str() {
        "lock" => unsafe {
            if LockWorkStation() == 0 {
                return Err("Oturum kilitlenemedi.".to_string());
            }
            Ok(PowerResult {
                executed: true,
                action: "lock".to_string(),
            })
        },
        "sleep" => unsafe {
            if SetSuspendState(0, 0, 0) == 0 {
                return Err("Uyku moduna gecilemedi.".to_string());
            }
            Ok(PowerResult {
                executed: true,
                action: "sleep".to_string(),
            })
        },
        "restart" => {
            Command::new("shutdown.exe")
                .args(["/r", "/t", "0"])
                .spawn()
                .map_err(|e| format!("Yeniden baslatilamadi: {}", e))?;
            Ok(PowerResult {
                executed: true,
                action: "restart".to_string(),
            })
        }
        "shutdown" => {
            Command::new("shutdown.exe")
                .args(["/s", "/t", "0"])
                .spawn()
                .map_err(|e| format!("Kapatilamadi: {}", e))?;
            Ok(PowerResult {
                executed: true,
                action: "shutdown".to_string(),
            })
        }
        _ => Err(format!("Desteklenmeyen guc islemi: {}", action)),
    }
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let clean = url.trim();
    if !(clean.starts_with("http://") || clean.starts_with("https://")) {
        return Err("Yalnizca http veya https adresleri acilabilir.".to_string());
    }
    shell_execute_open(clean, None)
}
