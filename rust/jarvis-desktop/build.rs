use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn find_webview2_loader(dir: &Path, depth: usize) -> Option<PathBuf> {
    if depth > 6 || !dir.is_dir() {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if path.file_name().and_then(|n| n.to_str()) == Some("WebView2Loader.dll") {
                let parent_is_x64 = path
                    .parent()
                    .and_then(|p| p.file_name())
                    .and_then(|n| n.to_str())
                    .map(|s| s.eq_ignore_ascii_case("x64"))
                    .unwrap_or(false);
                if parent_is_x64 {
                    return Some(path);
                }
            }
        } else if path.is_dir() {
            if let Some(found) = find_webview2_loader(&path, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

fn find_in_build_root(build_dir: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(build_dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.starts_with("webview2-com-sys") {
            let candidate = path.join("out").join("x64").join("WebView2Loader.dll");
            if candidate.is_file() {
                return Some(candidate);
            }
            if let Some(found) = find_webview2_loader(&path, 0) {
                return Some(found);
            }
        }
    }
    None
}

fn find_in_cargo_registry() -> Option<PathBuf> {
    let cargo_home = env::var_os("CARGO_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".cargo")))?;
    let src_dir = cargo_home.join("registry").join("src");
    let indices = fs::read_dir(&src_dir).ok()?;
    for index_entry in indices.flatten() {
        let idx_path = index_entry.path();
        if !idx_path.is_dir() {
            continue;
        }
        if let Ok(crates) = fs::read_dir(&idx_path) {
            for crate_entry in crates.flatten() {
                let cpath = crate_entry.path();
                let cname = cpath.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if cname.starts_with("webview2-com-sys-") && cpath.is_dir() {
                    if let Some(found) = find_webview2_loader(&cpath, 0) {
                        return Some(found);
                    }
                }
            }
        }
    }
    None
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");

    let out_dir = match env::var_os("OUT_DIR") {
        Some(v) => PathBuf::from(v),
        None => return,
    };

    // Cargo layouts:
    //   1) target/{profile}/build/jarvis-desktop-<hash>/out
    //   2) target/{profile}/build/jarvis-desktop/<hash>/out
    let mut build_dir = None;
    let mut profile_dir = None;
    for ancestor in out_dir.ancestors() {
        if ancestor.file_name().and_then(|n| n.to_str()) == Some("build") {
            build_dir = Some(ancestor);
            profile_dir = ancestor.parent();
            break;
        }
    }

    let dll_src = build_dir
        .and_then(find_in_build_root)
        .or_else(find_in_cargo_registry);

    let (src_path, target_profile_dir) = match (dll_src, profile_dir) {
        (Some(s), Some(p)) => (s, p),
        _ => {
            println!(
                "cargo:warning=WebView2Loader.dll (x64) could not be located automatically."
            );
            return;
        }
    };

    let dest_main = target_profile_dir.join("WebView2Loader.dll");
    let _ = fs::copy(&src_path, &dest_main);

    if let Some(x64_dir) = src_path.parent() {
        let import_lib = x64_dir.join("WebView2Loader.dll.lib");
        if import_lib.is_file() {
            let _ = fs::copy(&import_lib, out_dir.join("libWebView2Loader.dll.a"));
            let _ = fs::copy(&import_lib, out_dir.join("WebView2Loader.dll.a"));
            println!("cargo:rustc-link-search=native={}", out_dir.display());
        }
    }

    let deps_dir = target_profile_dir.join("deps");
    if deps_dir.is_dir() {
        let dest_deps = deps_dir.join("WebView2Loader.dll");
        let _ = fs::copy(&src_path, &dest_deps);
    }
}
