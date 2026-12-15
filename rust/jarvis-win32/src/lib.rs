pub mod audio;
pub mod input;
pub mod os_control;
pub mod window;

use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::Win32::Media::{timeBeginPeriod, timeEndPeriod};
use windows_sys::Win32::UI::WindowsAndMessaging::SetProcessDPIAware;

static FAST_MODE_INIT: AtomicBool = AtomicBool::new(false);

/// Initializes DPI awareness and 1ms Windows multimedia timer resolution once per process.
pub fn init_fast_mode() {
    if !FAST_MODE_INIT.swap(true, Ordering::SeqCst) {
        unsafe {
            SetProcessDPIAware();
            timeBeginPeriod(1);
        }
    }
}

/// Restores default Windows timer resolution on graceful shutdown.
pub fn shutdown_fast_mode() {
    if FAST_MODE_INIT.swap(false, Ordering::SeqCst) {
        unsafe {
            timeEndPeriod(1);
        }
    }
}

/// Encodes a Rust `&str` as a NUL-terminated UTF-16 `Vec<u16>` for Win32 wide APIs.
pub fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Converts a NUL-terminated UTF-16 slice to a Rust `String`.
pub fn from_wide_slice(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

/// Normalizes Turkish characters to ASCII lowercase for fuzzy matching.
pub fn normalize_tr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            'İ' | 'I' | 'ı' => out.push('i'),
            'Ğ' | 'ğ' => out.push('g'),
            'Ü' | 'ü' => out.push('u'),
            'Ş' | 'ş' => out.push('s'),
            'Ö' | 'ö' => out.push('o'),
            'Ç' | 'ç' => out.push('c'),
            c => {
                for lc in c.to_lowercase() {
                    out.push(lc);
                }
            }
        }
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wide_roundtrip_handles_turkish_and_emoji() {
        let original = "Merhaba Şükrü! ÇĞIÖÜ 🚀";
        let wide = to_wide_null(original);
        assert_eq!(*wide.last().unwrap(), 0);
        assert_eq!(from_wide_slice(&wide), original);
    }

    #[test]
    fn normalize_tr_folds_turkish_diacritics() {
        assert_eq!(normalize_tr("  Görev Yöneticisi  "), "gorev yoneticisi");
        assert_eq!(normalize_tr("İSTANBUL ŞİFRESİ"), "istanbul sifresi");
    }
}
