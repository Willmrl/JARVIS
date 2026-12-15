use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegionBounds {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Default for RegionBounds {
    fn default() -> Self {
        Self {
            left: 0,
            top: 0,
            right: 1000,
            bottom: 1000,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct PointNorm {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone)]
pub struct CroppedBitmap {
    pub bgra: Vec<u8>,
    pub width: usize,
    pub height: usize,
    pub region_bounds: RegionBounds,
}

#[inline]
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        '0' => [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
        '1' => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        '2' => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        '3' => [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
        '4' => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        '5' => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        '6' => [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
        '7' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        '8' => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        '9' => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
        'X' => [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
        'Y' => [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
        ':' => [0b00000, 0b00100, 0b00100, 0b00000, 0b00100, 0b00100, 0b00000],
        '.' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100],
        '-' => [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
        _ => [0; 7],
    }
}

#[inline]
fn blend_pixel_bgra(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x: i32,
    y: i32,
    r: u8,
    g: u8,
    b: u8,
    alpha: f32,
) {
    if x < 0 || y < 0 {
        return;
    }
    let ux = x as usize;
    let uy = y as usize;
    if ux >= width || uy >= height {
        return;
    }
    let idx = (uy * width + ux) * 4;
    if alpha >= 0.999 {
        buf[idx] = b;
        buf[idx + 1] = g;
        buf[idx + 2] = r;
        buf[idx + 3] = 255;
        return;
    }
    let inv = 1.0 - alpha;
    buf[idx] = (buf[idx] as f32 * inv + b as f32 * alpha).round() as u8;
    buf[idx + 1] = (buf[idx + 1] as f32 * inv + g as f32 * alpha).round() as u8;
    buf[idx + 2] = (buf[idx + 2] as f32 * inv + r as f32 * alpha).round() as u8;
    buf[idx + 3] = 255;
}

fn draw_rect_bgra(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    r: u8,
    g: u8,
    b: u8,
    alpha: f32,
) {
    let x0 = x.clamp(0, width as i32);
    let y0 = y.clamp(0, height as i32);
    let x1 = (x + w).clamp(0, width as i32);
    let y1 = (y + h).clamp(0, height as i32);
    for py in y0..y1 {
        for px in x0..x1 {
            blend_pixel_bgra(buf, width, height, px, py, r, g, b, alpha);
        }
    }
}

fn draw_hline(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x0: i32,
    x1: i32,
    y: i32,
    r: u8,
    g: u8,
    b: u8,
    alpha: f32,
) {
    if y < 0 || y >= height as i32 {
        return;
    }
    let start = x0.min(x1).clamp(0, width as i32 - 1);
    let end = x0.max(x1).clamp(0, width as i32 - 1);
    for x in start..=end {
        blend_pixel_bgra(buf, width, height, x, y, r, g, b, alpha);
    }
}

fn draw_vline(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x: i32,
    y0: i32,
    y1: i32,
    r: u8,
    g: u8,
    b: u8,
    alpha: f32,
) {
    if x < 0 || x >= width as i32 {
        return;
    }
    let start = y0.min(y1).clamp(0, height as i32 - 1);
    let end = y0.max(y1).clamp(0, height as i32 - 1);
    for y in start..=end {
        blend_pixel_bgra(buf, width, height, x, y, r, g, b, alpha);
    }
}

fn draw_dual_tone_hline(buf: &mut [u8], width: usize, height: usize, y: i32, dash_step: i32, alpha: f32) {
    if y < 0 || y >= height as i32 {
        return;
    }
    let step = dash_step.max(2);
    for x in 0..(width as i32) {
        let bucket = (x / step) % 4;
        if bucket == 0 {
            blend_pixel_bgra(buf, width, height, x, y, 0, 225, 255, alpha);
        } else if bucket == 1 {
            blend_pixel_bgra(buf, width, height, x, y, 12, 32, 56, alpha * 0.9);
        }
    }
}

fn draw_dual_tone_vline(buf: &mut [u8], width: usize, height: usize, x: i32, dash_step: i32, alpha: f32) {
    if x < 0 || x >= width as i32 {
        return;
    }
    let step = dash_step.max(2);
    for y in 0..(height as i32) {
        let bucket = (y / step) % 4;
        if bucket == 0 {
            blend_pixel_bgra(buf, width, height, x, y, 0, 225, 255, alpha);
        } else if bucket == 1 {
            blend_pixel_bgra(buf, width, height, x, y, 12, 32, 56, alpha * 0.9);
        }
    }
}

fn draw_text_bgra(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x: i32,
    y: i32,
    text: &str,
    r: u8,
    g: u8,
    b: u8,
    scale: i32,
) {
    let s = scale.max(1);
    let mut cursor_x = x;
    for ch in text.chars() {
        let glyph = glyph_5x7(ch.to_ascii_uppercase());
        for (row, &bits) in glyph.iter().enumerate() {
            for col in 0..5 {
                if (bits & (1 << (4 - col))) != 0 {
                    for dy in 0..s {
                        for dx in 0..s {
                            blend_pixel_bgra(
                                buf,
                                width,
                                height,
                                cursor_x + col * s + dx,
                                y + (row as i32) * s + dy,
                                r,
                                g,
                                b,
                                1.0,
                            );
                        }
                    }
                }
            }
        }
        cursor_x += 6 * s;
    }
}

fn draw_label_pill(
    buf: &mut [u8],
    width: usize,
    height: usize,
    cx: i32,
    cy: i32,
    text: &str,
    fg_r: u8,
    fg_g: u8,
    fg_b: u8,
    scale: i32,
) {
    let s = scale.max(1);
    let text_w = ((text.len() as i32) * 6 * s - s).max(1);
    let text_h = 7 * s;
    let pad_x = 3 * s;
    let pad_y = 2 * s;
    let box_w = text_w + pad_x * 2;
    let box_h = text_h + pad_y * 2;
    let max_bx = (width as i32 - box_w - 1).max(1);
    let max_by = (height as i32 - box_h - 1).max(1);
    let bx = (cx - box_w / 2).clamp(1, max_bx);
    let by = (cy - box_h / 2).clamp(1, max_by);
    draw_rect_bgra(buf, width, height, bx, by, box_w, box_h, 8, 16, 28, 0.78);
    draw_text_bgra(buf, width, height, bx + pad_x, by + pad_y, text, fg_r, fg_g, fg_b, s);
}

fn draw_circle_outline(
    buf: &mut [u8],
    width: usize,
    height: usize,
    cx: f32,
    cy: f32,
    radius: f32,
    thickness: f32,
    r: u8,
    g: u8,
    b: u8,
    alpha: f32,
) {
    let r_out = radius + thickness * 0.5;
    let r_in = (radius - thickness * 0.5).max(0.0);
    let r_out_sq = r_out * r_out;
    let r_in_sq = r_in * r_in;
    let x0 = (cx - r_out - 1.0).floor().clamp(0.0, (width as f32) - 1.0) as i32;
    let x1 = (cx + r_out + 1.0).ceil().clamp(0.0, (width as f32) - 1.0) as i32;
    let y0 = (cy - r_out - 1.0).floor().clamp(0.0, (height as f32) - 1.0) as i32;
    let y1 = (cy + r_out + 1.0).ceil().clamp(0.0, (height as f32) - 1.0) as i32;
    for py in y0..=y1 {
        let dy = py as f32 - cy;
        for px in x0..=x1 {
            let dx = px as f32 - cx;
            let d2 = dx * dx + dy * dy;
            if d2 >= r_in_sq && d2 <= r_out_sq {
                blend_pixel_bgra(buf, width, height, px, py, r, g, b, alpha);
            }
        }
    }
}

fn draw_marker(
    buf: &mut [u8],
    width: usize,
    height: usize,
    px: f32,
    py: f32,
    color: (u8, u8, u8),
    radius: f32,
    draw_x: bool,
) {
    let (r, g, b) = color;
    draw_circle_outline(buf, width, height, px, py, radius + 2.0, 2.0, 0, 0, 0, 0.7);
    draw_circle_outline(buf, width, height, px, py, radius, 2.5, r, g, b, 0.95);
    let ipx = px.round() as i32;
    let ipy = py.round() as i32;
    if draw_x {
        let arm = (radius * 0.65).round() as i32;
        for d in -arm..=arm {
            blend_pixel_bgra(buf, width, height, ipx + d, ipy + d, r, g, b, 0.95);
            blend_pixel_bgra(buf, width, height, ipx + d, ipy - d, r, g, b, 0.95);
            blend_pixel_bgra(buf, width, height, ipx + d + 1, ipy + d, r, g, b, 0.95);
            blend_pixel_bgra(buf, width, height, ipx + d + 1, ipy - d, r, g, b, 0.95);
        }
    } else {
        let arm = (radius * 1.35).round() as i32;
        draw_hline(buf, width, height, ipx - arm, ipx - 4, ipy, r, g, b, 0.95);
        draw_hline(buf, width, height, ipx + 4, ipx + arm, ipy, r, g, b, 0.95);
        draw_vline(buf, width, height, ipx, ipy - arm, ipy - 4, r, g, b, 0.95);
        draw_vline(buf, width, height, ipx, ipy + 4, ipy + arm, r, g, b, 0.95);
        draw_rect_bgra(buf, width, height, ipx - 1, ipy - 1, 3, 3, r, g, b, 1.0);
    }
}

/// Overlays a dual-tone 0..1000 coordinate grid, edge label pills, cursor crosshair, and last-click marker.
pub fn annotate_bgra(
    bgra: &mut [u8],
    width: usize,
    height: usize,
    grid: bool,
    cursor: Option<PointNorm>,
    last_click: Option<PointNorm>,
    region_bounds: RegionBounds,
) {
    if width == 0 || height == 0 || bgra.len() < width * height * 4 {
        return;
    }
    let left = region_bounds.left.clamp(0, 999);
    let top = region_bounds.top.clamp(0, 999);
    let right = region_bounds.right.clamp(left + 1, 1000);
    let bottom = region_bounds.bottom.clamp(top + 1, 1000);
    let span_x = (right - left) as f64;
    let span_y = (bottom - top) as f64;

    let norm_to_px_x = |nx: f64| ((nx - left as f64) / span_x) * ((width - 1) as f64);
    let norm_to_px_y = |ny: f64| ((ny - top as f64) / span_y) * ((height - 1) as f64);

    if grid {
        let step = if (right - left) <= 450 || (bottom - top) <= 450 {
            50
        } else {
            100
        };
        let label_scale = if width >= 1400 { 2 } else { 1 };

        let first_x = ((left as f64 / step as f64).ceil() as i32) * step;
        let mut nx = first_x;
        while nx < right {
            if nx > left + 8 && nx < right - 8 {
                let px = norm_to_px_x(nx as f64).round() as i32;
                let lbl = nx.to_string();
                draw_dual_tone_vline(bgra, width, height, px, 6, 0.36);
                draw_label_pill(bgra, width, height, px, 10 * label_scale, &lbl, 110, 245, 255, label_scale);
                draw_label_pill(
                    bgra,
                    width,
                    height,
                    px,
                    height as i32 - 10 * label_scale,
                    &lbl,
                    110,
                    245,
                    255,
                    label_scale,
                );
            }
            nx += step;
        }

        let first_y = ((top as f64 / step as f64).ceil() as i32) * step;
        let mut ny = first_y;
        while ny < bottom {
            if ny > top + 8 && ny < bottom - 8 {
                let py = norm_to_px_y(ny as f64).round() as i32;
                let lbl = ny.to_string();
                draw_dual_tone_hline(bgra, width, height, py, 6, 0.36);
                draw_label_pill(bgra, width, height, 18 * label_scale, py, &lbl, 110, 245, 255, label_scale);
                draw_label_pill(
                    bgra,
                    width,
                    height,
                    width as i32 - 18 * label_scale,
                    py,
                    &lbl,
                    110,
                    245,
                    255,
                    label_scale,
                );
            }
            ny += step;
        }
    }

    if let Some(lc) = last_click {
        if lc.x >= left as f64 && lc.x <= right as f64 && lc.y >= top as f64 && lc.y <= bottom as f64 {
            draw_marker(
                bgra,
                width,
                height,
                norm_to_px_x(lc.x) as f32,
                norm_to_px_y(lc.y) as f32,
                (255, 85, 30),
                if width >= 1400 { 18.0 } else { 13.0 },
                true,
            );
        }
    }

    if let Some(cur) = cursor {
        if cur.x >= left as f64 && cur.x <= right as f64 && cur.y >= top as f64 && cur.y <= bottom as f64 {
            draw_marker(
                bgra,
                width,
                height,
                norm_to_px_x(cur.x) as f32,
                norm_to_px_y(cur.y) as f32,
                (0, 255, 220),
                if width >= 1400 { 15.0 } else { 11.0 },
                false,
            );
        }
    }
}

/// Fast bilinear rescaler for BGRA32 images (also handles arbitrary source sub-rectangles directly!).
pub fn scale_bgra_bilinear(
    src: &[u8],
    src_w: usize,
    src_h: usize,
    src_x0: usize,
    src_y0: usize,
    crop_w: usize,
    crop_h: usize,
    dst_w: usize,
    dst_h: usize,
) -> Vec<u8> {
    if crop_w == dst_w && crop_h == dst_h && src_x0 == 0 && src_y0 == 0 && crop_w == src_w && crop_h == src_h {
        return src[..src_w * src_h * 4].to_vec();
    }

    let mut dst = vec![0u8; dst_w * dst_h * 4];
    if crop_w == dst_w && crop_h == dst_h {
        for y in 0..dst_h {
            let s_off = ((src_y0 + y) * src_w + src_x0) * 4;
            let d_off = y * dst_w * 4;
            dst[d_off..d_off + dst_w * 4].copy_from_slice(&src[s_off..s_off + dst_w * 4]);
        }
        return dst;
    }

    let scale_x = crop_w as f32 / dst_w as f32;
    let scale_y = crop_h as f32 / dst_h as f32;
    let max_sx = (src_x0 + crop_w - 1).min(src_w - 1);
    let max_sy = (src_y0 + crop_h - 1).min(src_h - 1);

    // Precompute X sampling tables (x0, x1, weight) once for all rows
    let mut x_table = Vec::with_capacity(dst_w);
    for dx in 0..dst_w {
        let fx = (dx as f32 + 0.5) * scale_x - 0.5;
        let clamped = fx.max(0.0);
        let ix = clamped as usize;
        let frac = ((clamped - ix as f32) * 256.0).round() as u32;
        let sx0 = (src_x0 + ix).min(max_sx);
        let sx1 = (src_x0 + ix + 1).min(max_sx);
        x_table.push((sx0 * 4, sx1 * 4, frac));
    }

    for dy in 0..dst_h {
        let fy = (dy as f32 + 0.5) * scale_y - 0.5;
        let clamped_y = fy.max(0.0);
        let iy = clamped_y as usize;
        let wy = ((clamped_y - iy as f32) * 256.0).round() as u32;
        let iwy = 256 - wy;
        let sy0 = (src_y0 + iy).min(max_sy);
        let sy1 = (src_y0 + iy + 1).min(max_sy);

        let row0 = &src[sy0 * src_w * 4..(sy0 + 1) * src_w * 4];
        let row1 = &src[sy1 * src_w * 4..(sy1 + 1) * src_w * 4];
        let dst_row = &mut dst[dy * dst_w * 4..(dy + 1) * dst_w * 4];

        for (dx, &(o0, o1, wx)) in x_table.iter().enumerate() {
            let iwx = 256 - wx;
            let w00 = iwx * iwy;
            let w10 = wx * iwy;
            let w01 = iwx * wy;
            let w11 = wx * wy;
            let d = dx * 4;
            dst_row[d] = ((row0[o0] as u32 * w00
                + row0[o1] as u32 * w10
                + row1[o0] as u32 * w01
                + row1[o1] as u32 * w11
                + 32768)
                >> 16) as u8;
            dst_row[d + 1] = ((row0[o0 + 1] as u32 * w00
                + row0[o1 + 1] as u32 * w10
                + row1[o0 + 1] as u32 * w01
                + row1[o1 + 1] as u32 * w11
                + 32768)
                >> 16) as u8;
            dst_row[d + 2] = ((row0[o0 + 2] as u32 * w00
                + row0[o1 + 2] as u32 * w10
                + row1[o0 + 2] as u32 * w01
                + row1[o1 + 2] as u32 * w11
                + 32768)
                >> 16) as u8;
            dst_row[d + 3] = 255;
        }
    }

    dst
}

pub fn crop_bgra_region(
    bgra: &[u8],
    width: usize,
    height: usize,
    x: f64,
    y: f64,
    box_w: f64,
    box_h: f64,
) -> Result<CroppedBitmap, String> {
    if width < 2 || height < 2 || bgra.len() < width * height * 4 {
        return Err("Gecersiz bitmap verisi.".to_string());
    }
    let bw = if box_w.is_finite() && box_w > 0.0 {
        box_w.clamp(120.0, 800.0)
    } else {
        360.0
    };
    let bh = if box_h.is_finite() && box_h > 0.0 {
        box_h.clamp(120.0, 800.0)
    } else {
        360.0
    };
    let cx = if x.is_finite() { x.clamp(0.0, 1000.0) } else { 500.0 };
    let cy = if y.is_finite() { y.clamp(0.0, 1000.0) } else { 500.0 };

    let mut left = (cx - bw * 0.5).round().clamp(0.0, 1000.0 - bw);
    let mut top = (cy - bh * 0.5).round().clamp(0.0, 1000.0 - bh);
    let right = (left + bw).clamp(left + 100.0, 1000.0);
    let bottom = (top + bh).clamp(top + 100.0, 1000.0);
    left = (right - bw).max(0.0);
    top = (bottom - bh).max(0.0);

    let px0 = ((left / 1000.0) * width as f64).floor().clamp(0.0, (width - 2) as f64) as usize;
    let py0 = ((top / 1000.0) * height as f64).floor().clamp(0.0, (height - 2) as f64) as usize;
    let px1 = ((right / 1000.0) * width as f64).ceil().clamp((px0 + 2) as f64, width as f64) as usize;
    let py1 = ((bottom / 1000.0) * height as f64).ceil().clamp((py0 + 2) as f64, height as f64) as usize;

    let crop_w = px1 - px0;
    let crop_h = py1 - py0;
    let cropped = scale_bgra_bilinear(bgra, width, height, px0, py0, crop_w, crop_h, crop_w, crop_h);

    Ok(CroppedBitmap {
        bgra: cropped,
        width: crop_w,
        height: crop_h,
        region_bounds: RegionBounds {
            left: ((px0 as f64 / width as f64) * 1000.0).round() as i32,
            top: ((py0 as f64 / height as f64) * 1000.0).round() as i32,
            right: ((px1 as f64 / width as f64) * 1000.0).round() as i32,
            bottom: ((py1 as f64 / height as f64) * 1000.0).round() as i32,
        },
    })
}

/// Generates a compact strided RGB fingerprint (default 48x48 = 6912 bytes) in <0.05ms.
pub fn create_diff_fingerprint(bgra: &[u8], width: usize, height: usize, grid_size: usize) -> Vec<u8> {
    if width == 0 || height == 0 || bgra.len() < width * height * 4 {
        return Vec::new();
    }
    let g = grid_size.clamp(8, 96);
    let mut out = Vec::with_capacity(g * g * 3);
    for gy in 0..g {
        let py = (((gy as f64 + 0.5) / g as f64) * height as f64).floor() as usize;
        let py = py.min(height - 1);
        let row_start = py * width * 4;
        for gx in 0..g {
            let px = (((gx as f64 + 0.5) / g as f64) * width as f64).floor() as usize;
            let px = px.min(width - 1);
            let idx = row_start + px * 4;
            out.push(bgra[idx + 2]); // R
            out.push(bgra[idx + 1]); // G
            out.push(bgra[idx]); // B
        }
    }
    out
}

pub fn compute_fingerprint_diff_percent(fp_a: &[u8], fp_b: &[u8], channel_delta_threshold: u16) -> Option<f64> {
    if fp_a.is_empty() || fp_a.len() != fp_b.len() {
        return None;
    }
    let total = fp_a.len() / 3;
    if total == 0 {
        return None;
    }
    let mut changed = 0usize;
    let mut i = 0;
    while i + 2 < fp_a.len() {
        let delta = (fp_a[i] as i16 - fp_b[i] as i16).unsigned_abs()
            + (fp_a[i + 1] as i16 - fp_b[i + 1] as i16).unsigned_abs()
            + (fp_a[i + 2] as i16 - fp_b[i + 2] as i16).unsigned_abs();
        if delta > channel_delta_threshold {
            changed += 1;
        }
        i += 3;
    }
    Some(((changed as f64 / total as f64) * 10000.0).round() / 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn annotator_draws_visible_grid_on_white_and_computes_diff() {
        let w = 200;
        let h = 100;
        let mut white = vec![255u8; w * h * 4];
        let fp_before = create_diff_fingerprint(&white, w, h, 48);
        assert_eq!(fp_before.len(), 48 * 48 * 3);

        annotate_bgra(
            &mut white,
            w,
            h,
            true,
            Some(PointNorm { x: 500.0, y: 500.0 }),
            Some(PointNorm { x: 250.0, y: 250.0 }),
            RegionBounds::default(),
        );

        let dark_pixels = white
            .chunks_exact(4)
            .filter(|px| px[0] < 240 || px[1] < 240 || px[2] < 240)
            .count();
        assert!(dark_pixels > 50, "Expected visible dual-tone grid and markers on white");

        let fp_after = create_diff_fingerprint(&white, w, h, 48);
        let diff = compute_fingerprint_diff_percent(&fp_before, &fp_after, 36).unwrap();
        assert!(diff > 0.0);
    }

    #[test]
    fn crop_handles_zero_origin() {
        let w = 1000;
        let h = 500;
        let buf = vec![128u8; w * h * 4];
        let cropped = crop_bgra_region(&buf, w, h, 0.0, 0.0, 200.0, 200.0).unwrap();
        assert_eq!(cropped.region_bounds.left, 0);
        assert_eq!(cropped.region_bounds.top, 0);
        assert!(cropped.width >= 100 && cropped.height >= 50);
    }
}
