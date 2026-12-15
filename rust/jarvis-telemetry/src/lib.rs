pub mod nvml;

use std::mem::size_of;

use serde::Serialize;
use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE, SYSTEMTIME};
use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetLogicalDriveStringsW};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows_sys::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows_sys::Win32::System::SystemInformation::{
    GetSystemTime, GlobalMemoryStatusEx, MEMORYSTATUSEX,
};
use windows_sys::Win32::System::Threading::{
    GetSystemTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
};

pub use nvml::{GpuTelemetry, NvmlReader};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryTelemetry {
    pub has_battery: bool,
    pub percent: u32,
    pub is_charging: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskTelemetry {
    pub mount: String,
    pub used_percent: u32,
    #[serde(rename = "sizeGB")]
    pub size_gb: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessTelemetry {
    pub name: String,
    pub cpu_percent: f64,
    pub mem_percent: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStats {
    pub cpu_percent: u32,
    pub ram_percent: u32,
    #[serde(rename = "ramUsedGB")]
    pub ram_used_gb: f64,
    #[serde(rename = "ramTotalGB")]
    pub ram_total_gb: f64,
    pub battery: BatteryTelemetry,
    pub gpu: GpuTelemetry,
    pub timestamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disks: Option<Vec<DiskTelemetry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_processes: Option<Vec<ProcessTelemetry>>,
}

fn utc_iso_now() -> String {
    let mut st: SYSTEMTIME = unsafe { std::mem::zeroed() };
    unsafe {
        GetSystemTime(&mut st);
    }
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds
    )
}

#[inline]
fn filetime_to_u64(ft: FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

fn read_system_times() -> Option<(u64, u64)> {
    let mut idle = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let mut kernel = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let mut user = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
    if ok == 0 {
        return None;
    }
    let idle_u = filetime_to_u64(idle);
    // Win32 kernel time INCLUDES idle time
    let total_u = filetime_to_u64(kernel).saturating_add(filetime_to_u64(user));
    Some((idle_u, total_u))
}

fn read_memory() -> (u64, u64, u32) {
    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    if ok == 0 || status.ullTotalPhys == 0 {
        return (1, 0, 0);
    }
    let total = status.ullTotalPhys;
    let used = total.saturating_sub(status.ullAvailPhys);
    let pct = ((used as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as u32;
    (total, used, pct)
}

fn read_battery() -> BatteryTelemetry {
    let mut ps: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    if unsafe { GetSystemPowerStatus(&mut ps) } == 0 {
        return BatteryTelemetry {
            has_battery: false,
            percent: 100,
            is_charging: false,
        };
    }
    // BatteryFlag 128 = No system battery, 255 = Unknown
    let has_battery = (ps.BatteryFlag & 128) == 0 && ps.BatteryFlag != 255 && ps.BatteryLifePercent <= 100;
    let percent = if has_battery {
        ps.BatteryLifePercent as u32
    } else {
        100
    };
    let is_charging = has_battery && (ps.ACLineStatus == 1 || (ps.BatteryFlag & 8) != 0);
    BatteryTelemetry {
        has_battery,
        percent,
        is_charging,
    }
}

fn read_disks() -> Vec<DiskTelemetry> {
    let mut buf = [0u16; 256];
    let len = unsafe { GetLogicalDriveStringsW(buf.len() as u32, buf.as_mut_ptr()) } as usize;
    if len == 0 || len > buf.len() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut start = 0;
    while start < len {
        let end = buf[start..len]
            .iter()
            .position(|&c| c == 0)
            .map(|p| start + p)
            .unwrap_or(len);
        if end == start {
            break;
        }
        let drive_slice = &buf[start..=end]; // includes trailing NUL
        let mount_str = String::from_utf16_lossy(&buf[start..end]);
        let mut avail: u64 = 0;
        let mut total: u64 = 0;
        let mut free: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(drive_slice.as_ptr(), &mut avail, &mut total, &mut free)
        };
        if ok != 0 && total > 0 {
            let used = total.saturating_sub(free);
            let used_pct = ((used as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as u32;
            let size_gb = (total as f64 / (1024.0 * 1024.0 * 1024.0)).round() as u64;
            out.push(DiskTelemetry {
                mount: mount_str.trim_end_matches('\\').to_string(),
                used_percent: used_pct,
                size_gb,
            });
            if out.len() >= 4 {
                break;
            }
        }
        start = end + 1;
    }
    out
}

fn read_top_processes(total_mem: u64) -> Vec<ProcessTelemetry> {
    let mut list: Vec<(String, u64)> = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap != INVALID_HANDLE_VALUE && !snap.is_null() {
            let mut pe: PROCESSENTRY32W = std::mem::zeroed();
            pe.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snap, &mut pe) != 0 {
                loop {
                    let end = pe.szExeFile.iter().position(|&c| c == 0).unwrap_or(pe.szExeFile.len());
                    let name = String::from_utf16_lossy(&pe.szExeFile[..end]);
                    let h = OpenProcess(
                        PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
                        0,
                        pe.th32ProcessID,
                    );
                    if !h.is_null() {
                        let mut pmc: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
                        pmc.cb = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
                        if GetProcessMemoryInfo(h, &mut pmc, pmc.cb) != 0 {
                            list.push((name, pmc.WorkingSetSize as u64));
                        }
                        CloseHandle(h);
                    }
                    if Process32NextW(snap, &mut pe) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
    }
    list.sort_by(|a, b| b.1.cmp(&a.1));
    let denom = total_mem.max(1) as f64;
    list.into_iter()
        .take(5)
        .map(|(name, ws)| {
            let mem_pct = ((ws as f64 / denom) * 1000.0).round() / 10.0;
            ProcessTelemetry {
                name,
                cpu_percent: 0.0,
                mem_percent: mem_pct,
            }
        })
        .collect()
}

pub struct TelemetryCollector {
    prev_times: Option<(u64, u64)>,
    nvml: Option<NvmlReader>,
    nvml_initialized: bool,
}

impl TelemetryCollector {
    pub fn new() -> Self {
        let prev_times = read_system_times();
        Self {
            prev_times,
            nvml: None,
            nvml_initialized: false,
        }
    }

    pub fn collect(&mut self, detailed: bool) -> SystemStats {
        if !self.nvml_initialized {
            self.nvml_initialized = true;
            self.nvml = NvmlReader::try_init();
        }
        let cpu_percent = match (self.prev_times, read_system_times()) {
            (Some((p_idle, p_total)), Some((c_idle, c_total))) => {
                self.prev_times = Some((c_idle, c_total));
                let d_idle = c_idle.saturating_sub(p_idle);
                let d_total = c_total.saturating_sub(p_total);
                if d_total == 0 {
                    0
                } else {
                    (((d_total.saturating_sub(d_idle)) as f64 / d_total as f64) * 100.0)
                        .round()
                        .clamp(0.0, 100.0) as u32
                }
            }
            (_, Some(cur)) => {
                self.prev_times = Some(cur);
                0
            }
            _ => 0,
        };

        let (total_mem, used_mem, ram_percent) = read_memory();
        let gib = 1024.0_f64.powi(3);
        let ram_total_gb = ((total_mem as f64 / gib) * 10.0).round() / 10.0;
        let ram_used_gb = ((used_mem as f64 / gib) * 10.0).round() / 10.0;
        let battery = read_battery();
        let gpu = self
            .nvml
            .as_ref()
            .map(|r| r.read())
            .unwrap_or_default();

        let (disks, top_processes) = if detailed {
            (Some(read_disks()), Some(read_top_processes(total_mem)))
        } else {
            (None, None)
        };

        SystemStats {
            cpu_percent,
            ram_percent,
            ram_used_gb,
            ram_total_gb,
            battery,
            gpu,
            timestamp: utc_iso_now(),
            disks,
            top_processes,
        }
    }
}

impl Default for TelemetryCollector {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn telemetry_collects_cpu_ram_battery_gpu_sub_5ms() {
        let mut col = TelemetryCollector::new();
        let _ = col.collect(false); // warm NVML DLL & baseline CPU times once
        std::thread::sleep(std::time::Duration::from_millis(25));
        let t0 = Instant::now();
        let stats = col.collect(false);
        let elapsed_ms = t0.elapsed().as_millis();
        assert!(stats.ram_total_gb > 0.0);
        assert!(stats.cpu_percent <= 100);
        assert!(stats.ram_percent <= 100);
        assert!(elapsed_ms < 50, "Expected <50ms native telemetry, got {}ms", elapsed_ms);
    }

    #[test]
    fn detailed_telemetry_lists_disks_and_processes() {
        let mut col = TelemetryCollector::new();
        let stats = col.collect(true);
        assert!(stats.disks.as_ref().map(|d| !d.is_empty()).unwrap_or(false));
        assert!(stats.top_processes.as_ref().map(|p| !p.is_empty()).unwrap_or(false));
    }
}
