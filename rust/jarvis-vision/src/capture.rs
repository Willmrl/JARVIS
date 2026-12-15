use std::ffi::c_void;
use std::mem::size_of;
use std::ptr;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use jpeg_encoder::{ColorType, Encoder};
use serde::{Deserialize, Serialize};
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
    SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
    SRCCOPY,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SetProcessDPIAware, SM_CXSCREEN, SM_CYSCREEN,
};

use crate::annotator::{
    annotate_bgra, create_diff_fingerprint, scale_bgra_bilinear, PointNorm, RegionBounds,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOptions {
    #[serde(default = "default_width")]
    pub width: usize,
    #[serde(default = "default_height")]
    pub height: usize,
    #[serde(default = "default_quality")]
    pub quality: u8,
    #[serde(default)]
    pub annotate_grid: bool,
    #[serde(default)]
    pub has_cursor: bool,
    #[serde(default)]
    pub cursor_x: f64,
    #[serde(default)]
    pub cursor_y: f64,
    #[serde(default)]
    pub has_last_click: bool,
    #[serde(default)]
    pub last_click_x: f64,
    #[serde(default)]
    pub last_click_y: f64,
    #[serde(default)]
    pub has_crop: bool,
    #[serde(default = "default_mid")]
    pub crop_x: f64,
    #[serde(default = "default_mid")]
    pub crop_y: f64,
    #[serde(default = "default_crop_box")]
    pub crop_box_w: f64,
    #[serde(default = "default_crop_box")]
    pub crop_box_h: f64,
}

fn default_width() -> usize {
    1152
}
fn default_height() -> usize {
    648
}
fn default_quality() -> u8 {
    74
}
fn default_mid() -> f64 {
    500.0
}
fn default_crop_box() -> f64 {
    360.0
}

impl Default for CaptureOptions {
    fn default() -> Self {
        Self {
            width: 1152,
            height: 648,
            quality: 74,
            annotate_grid: false,
            has_cursor: false,
            cursor_x: 0.0,
            cursor_y: 0.0,
            has_last_click: false,
            last_click_x: 0.0,
            last_click_y: 0.0,
            has_crop: false,
            crop_x: 500.0,
            crop_y: 500.0,
            crop_box_w: 360.0,
            crop_box_h: 360.0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    pub base64: String,
    pub mime_type: String,
    pub width: usize,
    pub height: usize,
    pub raw_width: usize,
    pub raw_height: usize,
    pub diff_fingerprint_base64: String,
    pub region_bounds: RegionBounds,
    pub annotated: bool,
}

/// Reusable Win32 GDI DIBSection screen capturer — caches memory DC & framebuffer across calls
/// so warm captures perform zero full-screen allocation (~10-25ms total including JPEG encode).
pub struct ScreenCapturer {
    mem_dc: HDC,
    bitmap: HBITMAP,
    old_obj: HGDIOBJ,
    bits_ptr: *mut u8,
    cached_w: usize,
    cached_h: usize,
    jpeg_buf: Vec<u8>,
}

// Safety: ScreenCapturer is owned by a single thread or protected by Mutex; GDI handles are process-global.
unsafe impl Send for ScreenCapturer {}

impl ScreenCapturer {
    pub fn new() -> Self {
        unsafe {
            SetProcessDPIAware();
        }
        Self {
            mem_dc: ptr::null_mut(),
            bitmap: ptr::null_mut(),
            old_obj: ptr::null_mut(),
            bits_ptr: ptr::null_mut(),
            cached_w: 0,
            cached_h: 0,
            jpeg_buf: Vec::with_capacity(256 * 1024),
        }
    }

    fn release_surface(&mut self) {
        unsafe {
            if !self.mem_dc.is_null() && !self.old_obj.is_null() {
                SelectObject(self.mem_dc, self.old_obj);
                self.old_obj = ptr::null_mut();
            }
            if !self.bitmap.is_null() {
                DeleteObject(self.bitmap as HGDIOBJ);
                self.bitmap = ptr::null_mut();
            }
            if !self.mem_dc.is_null() {
                DeleteDC(self.mem_dc);
                self.mem_dc = ptr::null_mut();
            }
        }
        self.bits_ptr = ptr::null_mut();
        self.cached_w = 0;
        self.cached_h = 0;
    }

    fn ensure_surface(&mut self, screen_dc: HDC, w: usize, h: usize) -> Result<(), String> {
        if self.cached_w == w && self.cached_h == h && !self.bits_ptr.is_null() {
            return Ok(());
        }
        self.release_surface();

        unsafe {
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                return Err("CreateCompatibleDC basarisiz.".to_string());
            }

            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = w as i32;
            // Negative height creates a top-down BGRA DIB matching our scanline order directly!
            bmi.bmiHeader.biHeight = -(h as i32);
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB as u32;

            let mut bits: *mut c_void = ptr::null_mut();
            let bmp = CreateDIBSection(
                mem_dc,
                &bmi,
                DIB_RGB_COLORS,
                &mut bits,
                ptr::null_mut(),
                0,
            );
            if bmp.is_null() || bits.is_null() {
                DeleteDC(mem_dc);
                return Err("CreateDIBSection basarisiz.".to_string());
            }

            let old = SelectObject(mem_dc, bmp as HGDIOBJ);
            self.mem_dc = mem_dc;
            self.bitmap = bmp;
            self.old_obj = old;
            self.bits_ptr = bits as *mut u8;
            self.cached_w = w;
            self.cached_h = h;
        }
        Ok(())
    }

    pub fn capture_screen(&mut self, opts: &CaptureOptions) -> Result<CaptureResult, String> {
        let (sw, sh) = unsafe {
            (
                GetSystemMetrics(SM_CXSCREEN).max(1) as usize,
                GetSystemMetrics(SM_CYSCREEN).max(1) as usize,
            )
        };

        let screen_dc = unsafe { GetDC(ptr::null_mut()) };
        if screen_dc.is_null() {
            return Err("Ekran DC alinamadi.".to_string());
        }

        let ensure_res = self.ensure_surface(screen_dc, sw, sh);
        if let Err(e) = ensure_res {
            unsafe {
                ReleaseDC(ptr::null_mut(), screen_dc);
            }
            return Err(e);
        }

        let blt_ok = unsafe {
            BitBlt(
                self.mem_dc,
                0,
                0,
                sw as i32,
                sh as i32,
                screen_dc,
                0,
                0,
                SRCCOPY,
            ) != 0
        };
        unsafe {
            ReleaseDC(ptr::null_mut(), screen_dc);
        }
        if !blt_ok {
            return Err("GDI BitBlt ekran yakalama basarisiz.".to_string());
        }

        let full_bgra: &[u8] =
            unsafe { std::slice::from_raw_parts(self.bits_ptr, sw * sh * 4) };

        // 48x48 strided RGB diff fingerprint directly from the captured full-res frame (<0.05ms)
        let fp_bytes = create_diff_fingerprint(full_bgra, sw, sh, 48);

        let mut region_bounds = RegionBounds::default();
        let (src_x0, src_y0, crop_w, crop_h, out_w, out_h) = if opts.has_crop {
            let bw = if opts.crop_box_w > 0.0 {
                opts.crop_box_w.clamp(120.0, 800.0)
            } else {
                360.0
            };
            let bh = if opts.crop_box_h > 0.0 {
                opts.crop_box_h.clamp(120.0, 800.0)
            } else {
                360.0
            };
            let cx = opts.crop_x.clamp(0.0, 1000.0);
            let cy = opts.crop_y.clamp(0.0, 1000.0);
            let mut l = (cx - bw * 0.5).round().clamp(0.0, 1000.0 - bw);
            let mut t = (cy - bh * 0.5).round().clamp(0.0, 1000.0 - bh);
            let r = (l + bw).clamp(l + 100.0, 1000.0);
            let b = (t + bh).clamp(t + 100.0, 1000.0);
            l = (r - bw).max(0.0);
            t = (b - bh).max(0.0);

            let px0 = ((l / 1000.0) * sw as f64).floor().clamp(0.0, (sw - 2) as f64) as usize;
            let py0 = ((t / 1000.0) * sh as f64).floor().clamp(0.0, (sh - 2) as f64) as usize;
            let px1 = ((r / 1000.0) * sw as f64).ceil().clamp((px0 + 2) as f64, sw as f64) as usize;
            let py1 = ((b / 1000.0) * sh as f64).ceil().clamp((py0 + 2) as f64, sh as f64) as usize;

            let cw = px1 - px0;
            let ch = py1 - py0;
            region_bounds = RegionBounds {
                left: ((px0 as f64 / sw as f64) * 1000.0).round() as i32,
                top: ((py0 as f64 / sh as f64) * 1000.0).round() as i32,
                right: ((px1 as f64 / sw as f64) * 1000.0).round() as i32,
                bottom: ((py1 as f64 / sh as f64) * 1000.0).round() as i32,
            };

            let mut ow = cw;
            let mut oh = ch;
            let ratio = (1600.0 / ow.max(1) as f64)
                .min(900.0 / oh.max(1) as f64)
                .min(1.0);
            if ratio < 1.0 {
                ow = ((ow as f64 * ratio).round() as usize).max(320);
                oh = ((oh as f64 * ratio).round() as usize).max(180);
            }
            (px0, py0, cw, ch, ow, oh)
        } else {
            let max_w = opts.width.max(320);
            let max_h = opts.height.max(180);
            let ratio = (max_w as f64 / sw as f64)
                .min(max_h as f64 / sh as f64)
                .min(1.0);
            let ow = ((sw as f64 * ratio).round() as usize).max(320);
            let oh = ((sh as f64 * ratio).round() as usize).max(180);
            (0, 0, sw, sh, ow, oh)
        };

        let mut out_bgra =
            scale_bgra_bilinear(full_bgra, sw, sh, src_x0, src_y0, crop_w, crop_h, out_w, out_h);

        let annotated = opts.annotate_grid || opts.has_cursor || opts.has_last_click || opts.has_crop;
        if annotated {
            let cursor = if opts.has_cursor {
                Some(PointNorm {
                    x: opts.cursor_x,
                    y: opts.cursor_y,
                })
            } else {
                None
            };
            let last_click = if opts.has_last_click {
                Some(PointNorm {
                    x: opts.last_click_x,
                    y: opts.last_click_y,
                })
            } else {
                None
            };
            annotate_bgra(
                &mut out_bgra,
                out_w,
                out_h,
                opts.annotate_grid || opts.has_crop,
                cursor,
                last_click,
                region_bounds,
            );
        }

        // Encode directly from BGRA using pure-Rust fast JPEG encoder (ColorType::Bgra skips manual RGB conversion!)
        self.jpeg_buf.clear();
        let quality = opts.quality.clamp(40, 96);
        let encoder = Encoder::new(&mut self.jpeg_buf, quality);
        encoder
            .encode(&out_bgra, out_w as u16, out_h as u16, ColorType::Bgra)
            .map_err(|e| format!("JPEG kodlama hatasi: {}", e))?;

        Ok(CaptureResult {
            base64: BASE64.encode(&self.jpeg_buf),
            mime_type: "image/jpeg".to_string(),
            width: out_w,
            height: out_h,
            raw_width: sw,
            raw_height: sh,
            diff_fingerprint_base64: BASE64.encode(&fp_bytes),
            region_bounds,
            annotated,
        })
    }
}

impl Default for ScreenCapturer {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for ScreenCapturer {
    fn drop(&mut self) {
        self.release_surface();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_gdi_screen_capture_produces_valid_jpeg_and_fingerprint() {
        let mut cap = ScreenCapturer::new();
        let res = cap
            .capture_screen(&CaptureOptions {
                width: 1152,
                height: 648,
                quality: 74,
                annotate_grid: true,
                has_cursor: true,
                cursor_x: 500.0,
                cursor_y: 500.0,
                ..Default::default()
            })
            .expect("GDI BitBlt screen capture should succeed");
        assert!(res.base64.len() > 2000);
        assert!(res.width >= 320 && res.height >= 180);
        assert_eq!(
            BASE64.decode(&res.diff_fingerprint_base64).unwrap().len(),
            48 * 48 * 3
        );
    }
}
