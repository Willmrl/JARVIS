pub mod annotator;
pub mod capture;

pub use annotator::{
    annotate_bgra, compute_fingerprint_diff_percent, create_diff_fingerprint, crop_bgra_region,
    scale_bgra_bilinear, PointNorm, RegionBounds,
};
pub use capture::{CaptureOptions, CaptureResult, ScreenCapturer};
