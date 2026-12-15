use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};
use windows::Win32::{
    Foundation::HWND,
    System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    },
    UI::{Accessibility::*, WindowsAndMessaging::GetForegroundWindow},
};

// A hung accessibility provider must not block input or create a backlog.
static BUSY: AtomicBool = AtomicBool::new(false);
pub struct Snapshot {
    window: HWND,
    receiver: mpsc::Receiver<Vec<Value>>,
}

pub fn start(width: f64, height: f64) -> Option<Snapshot> {
    let window = unsafe { GetForegroundWindow() };
    if window.0.is_null() || BUSY.swap(true, Ordering::AcqRel) {
        return None;
    }
    let (sender, receiver) = mpsc::channel();
    let handle = window.0 as usize;
    let worker = std::thread::Builder::new().spawn(move || {
        let mut items = Vec::new();
        unsafe {
            if CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() {
                let _ = collect(HWND(handle as _), width, height, &mut items);
                CoUninitialize();
            }
        }
        BUSY.store(false, Ordering::Release);
        let _ = sender.send(items);
    });
    if worker.is_err() {
        BUSY.store(false, Ordering::Release);
        return None;
    }
    Some(Snapshot { window, receiver })
}

pub fn finish(snapshot: Option<Snapshot>) -> Vec<Value> {
    let Some(snapshot) = snapshot else {
        return vec![];
    };
    let items = snapshot
        .receiver
        .recv_timeout(Duration::from_millis(90))
        .unwrap_or_default();
    if unsafe { GetForegroundWindow() } == snapshot.window {
        items
    } else {
        vec![]
    }
}

unsafe fn collect(
    window: HWND,
    width: f64,
    height: f64,
    items: &mut Vec<Value>,
) -> windows::core::Result<()> {
    let deadline = Instant::now() + Duration::from_millis(80);
    let api: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
    let root = api.ElementFromHandle(window)?;
    let walker = api.ControlViewWalker()?;
    let mut stack = vec![walker.GetFirstChildElement(&root)?];
    for _ in 0..120 {
        let Some(node) = stack.pop() else { break };
        if Instant::now() >= deadline || items.len() >= 24 {
            break;
        }
        if let Ok(next) = walker.GetNextSiblingElement(&node) {
            stack.push(next);
        }
        if node.CurrentIsPassword().map_or(true, |v| v.as_bool()) {
            continue;
        }
        if let Ok(child) = walker.GetFirstChildElement(&node) {
            stack.push(child);
        }
        #[allow(non_upper_case_globals)] // Windows SDK constant names
        let kind = match node.CurrentControlType() {
            Ok(UIA_ButtonControlTypeId) => "button",
            Ok(UIA_EditControlTypeId) => "edit",
            Ok(UIA_TabItemControlTypeId) => "tab",
            Ok(UIA_CheckBoxControlTypeId) => "checkbox",
            Ok(UIA_HyperlinkControlTypeId) => "link",
            Ok(UIA_MenuItemControlTypeId) => "menu",
            _ => continue,
        };
        if node.CurrentIsOffscreen().map_or(true, |v| v.as_bool())
            || !node.CurrentIsEnabled().is_ok_and(|v| v.as_bool())
        {
            continue;
        }
        let Ok(rect) = node.CurrentBoundingRectangle() else {
            continue;
        };
        let x = (rect.left as f64 + rect.right as f64) / 2.0;
        let y = (rect.top as f64 + rect.bottom as f64) / 2.0;
        if rect.right <= rect.left
            || rect.bottom <= rect.top
            || !(0.0..width).contains(&x)
            || !(0.0..height).contains(&y)
        {
            continue;
        }
        let name: String = node
            .CurrentName()
            .unwrap_or_default()
            .to_string()
            .chars()
            .take(60)
            .collect();
        items.push(json!([
            kind,
            name,
            (x * 1000.0 / width).round() as i32,
            (y * 1000.0 / height).round() as i32
        ]));
    }
    Ok(())
}
