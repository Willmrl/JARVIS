use std::ffi::{c_char, c_int, c_uint, c_void, CStr};
use std::ptr;

use serde::Serialize;
use windows_sys::Win32::Foundation::{FreeLibrary, HMODULE};
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuTelemetry {
    pub name: String,
    pub utilization: u32,
    pub temperature: u32,
    #[serde(rename = "memoryUsedMB")]
    pub memory_used_mb: u64,
    #[serde(rename = "memoryTotalMB")]
    pub memory_total_mb: u64,
}

impl Default for GpuTelemetry {
    fn default() -> Self {
        Self {
            name: "NVIDIA RTX GPU".to_string(),
            utilization: 0,
            temperature: 0,
            memory_used_mb: 0,
            memory_total_mb: 0,
        }
    }
}

#[repr(C)]
struct NvmlUtilization {
    gpu: c_uint,
    memory: c_uint,
}

#[repr(C)]
struct NvmlMemory {
    total: u64,
    free: u64,
    used: u64,
}

type NvmlInitV2 = unsafe extern "C" fn() -> c_int;
type NvmlShutdown = unsafe extern "C" fn() -> c_int;
type NvmlDeviceGetHandleByIndexV2 = unsafe extern "C" fn(c_uint, *mut *mut c_void) -> c_int;
type NvmlDeviceGetName = unsafe extern "C" fn(*mut c_void, *mut c_char, c_uint) -> c_int;
type NvmlDeviceGetUtilizationRates = unsafe extern "C" fn(*mut c_void, *mut NvmlUtilization) -> c_int;
type NvmlDeviceGetTemperature = unsafe extern "C" fn(*mut c_void, c_uint, *mut c_uint) -> c_int;
type NvmlDeviceGetMemoryInfo = unsafe extern "C" fn(*mut c_void, *mut NvmlMemory) -> c_int;

pub struct NvmlReader {
    module: HMODULE,
    device: *mut c_void,
    name: String,
    fn_shutdown: Option<NvmlShutdown>,
    fn_get_util: NvmlDeviceGetUtilizationRates,
    fn_get_temp: NvmlDeviceGetTemperature,
    fn_get_mem: NvmlDeviceGetMemoryInfo,
}

unsafe impl Send for NvmlReader {}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn load_sym<T>(module: HMODULE, name: &[u8]) -> Option<T> {
    let ptr = GetProcAddress(module, name.as_ptr())?;
    Some(std::mem::transmute_copy(&ptr))
}

impl NvmlReader {
    /// Dynamically loads `nvml.dll` in-process so RTX GPU metrics take <0.3ms with zero subprocess spawns.
    pub fn try_init() -> Option<Self> {
        let candidates = [
            "nvml.dll".to_string(),
            format!(
                "{}\\NVIDIA Corporation\\NVSMI\\nvml.dll",
                std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".to_string())
            ),
            format!(
                "{}\\System32\\nvml.dll",
                std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string())
            ),
        ];

        unsafe {
            let mut module: HMODULE = ptr::null_mut();
            for path in &candidates {
                let wide = to_wide_null(path);
                module = LoadLibraryW(wide.as_ptr());
                if !module.is_null() {
                    break;
                }
            }
            if module.is_null() {
                return None;
            }

            let fn_init: NvmlInitV2 = match load_sym(module, b"nvmlInit_v2\0")
                .or_else(|| load_sym(module, b"nvmlInit\0"))
            {
                Some(f) => f,
                None => {
                    FreeLibrary(module);
                    return None;
                }
            };

            if fn_init() != 0 {
                FreeLibrary(module);
                return None;
            }

            let fn_shutdown: Option<NvmlShutdown> = load_sym(module, b"nvmlShutdown\0");
            let fn_get_handle: NvmlDeviceGetHandleByIndexV2 =
                match load_sym(module, b"nvmlDeviceGetHandleByIndex_v2\0")
                    .or_else(|| load_sym(module, b"nvmlDeviceGetHandleByIndex\0"))
                {
                    Some(f) => f,
                    None => {
                        if let Some(sd) = fn_shutdown {
                            sd();
                        }
                        FreeLibrary(module);
                        return None;
                    }
                };

            let mut device: *mut c_void = ptr::null_mut();
            if fn_get_handle(0, &mut device) != 0 || device.is_null() {
                if let Some(sd) = fn_shutdown {
                    sd();
                }
                FreeLibrary(module);
                return None;
            }

            let fn_get_name: Option<NvmlDeviceGetName> = load_sym(module, b"nvmlDeviceGetName\0");
            let fn_get_util: NvmlDeviceGetUtilizationRates =
                match load_sym(module, b"nvmlDeviceGetUtilizationRates\0") {
                    Some(f) => f,
                    None => {
                        if let Some(sd) = fn_shutdown {
                            sd();
                        }
                        FreeLibrary(module);
                        return None;
                    }
                };
            let fn_get_temp: NvmlDeviceGetTemperature =
                match load_sym(module, b"nvmlDeviceGetTemperature\0") {
                    Some(f) => f,
                    None => {
                        if let Some(sd) = fn_shutdown {
                            sd();
                        }
                        FreeLibrary(module);
                        return None;
                    }
                };
            let fn_get_mem: NvmlDeviceGetMemoryInfo =
                match load_sym(module, b"nvmlDeviceGetMemoryInfo\0") {
                    Some(f) => f,
                    None => {
                        if let Some(sd) = fn_shutdown {
                            sd();
                        }
                        FreeLibrary(module);
                        return None;
                    }
                };

            let mut name = "NVIDIA RTX GPU".to_string();
            if let Some(get_name) = fn_get_name {
                let mut buf = [0i8; 96];
                if get_name(device, buf.as_mut_ptr(), buf.len() as u32) == 0 {
                    if let Ok(s) = CStr::from_ptr(buf.as_ptr()).to_str() {
                        let trimmed = s.trim();
                        if !trimmed.is_empty() {
                            name = trimmed.to_string();
                        }
                    }
                }
            }

            Some(Self {
                module,
                device,
                name,
                fn_shutdown,
                fn_get_util,
                fn_get_temp,
                fn_get_mem,
            })
        }
    }

    pub fn read(&self) -> GpuTelemetry {
        let mut util = NvmlUtilization { gpu: 0, memory: 0 };
        let mut temp: c_uint = 0;
        let mut mem = NvmlMemory {
            total: 0,
            free: 0,
            used: 0,
        };
        unsafe {
            let _ = (self.fn_get_util)(self.device, &mut util);
            // NVML_TEMPERATURE_GPU = 0
            let _ = (self.fn_get_temp)(self.device, 0, &mut temp);
            let _ = (self.fn_get_mem)(self.device, &mut mem);
        }
        GpuTelemetry {
            name: self.name.clone(),
            utilization: util.gpu.min(100),
            temperature: temp,
            memory_used_mb: mem.used / (1024 * 1024),
            memory_total_mb: mem.total / (1024 * 1024),
        }
    }
}

impl Drop for NvmlReader {
    fn drop(&mut self) {
        unsafe {
            if let Some(sd) = self.fn_shutdown {
                let _ = sd();
            }
            if !self.module.is_null() {
                FreeLibrary(self.module);
            }
        }
    }
}
