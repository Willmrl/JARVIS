/// Generates the exact 32x32 Monochrome Titanium & Surgical White Precision Core RGBA icon
/// matching `createArcReactorIcon()` in `src/main/main.js`.
pub fn generate_arc_reactor_rgba() -> (Vec<u8>, u32, u32) {
    let size: u32 = 32;
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    let cx = (size as f32 - 1.0) / 2.0;
    let cy = (size as f32 - 1.0) / 2.0;

    for y in 0..size {
        for x in 0..size {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            let px = ((y * size + x) * 4) as usize;

            let (mut r, mut g, mut b, mut a) = (0u8, 0u8, 0u8, 0u8);
            if dist <= 14.5 {
                r = 10;
                g = 11;
                b = 14;
                a = 250;
            }
            if (11.2..=13.4).contains(&dist) {
                r = 248;
                g = 250;
                b = 252;
                a = 255;
            } else if dist <= 4.2 {
                r = 248;
                g = 250;
                b = 252;
                a = 255;
            } else if (7.0..=8.2).contains(&dist) {
                r = 148;
                g = 163;
                b = 184;
                a = 230;
            }
            rgba[px] = r;
            rgba[px + 1] = g;
            rgba[px + 2] = b;
            rgba[px + 3] = a;
        }
    }

    (rgba, size, size)
}
