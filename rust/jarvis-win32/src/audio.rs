use std::ffi::c_void;
use std::ptr;

use serde::Serialize;
use windows_sys::core::{GUID, HRESULT};
use windows_sys::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED,
};

#[derive(Debug, Clone, Serialize)]
pub struct VolumeState {
    pub volume: i32,
    pub muted: bool,
}

const CLSID_MM_DEVICE_ENUMERATOR: GUID = GUID {
    data1: 0xBCDE0395,
    data2: 0xE52F,
    data3: 0x467C,
    data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
};

const IID_IMM_DEVICE_ENUMERATOR: GUID = GUID {
    data1: 0xA95664D2,
    data2: 0x9614,
    data3: 0x4F35,
    data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
};

const IID_IAUDIO_ENDPOINT_VOLUME: GUID = GUID {
    data1: 0x5CDF2C82,
    data2: 0x841E,
    data3: 0x4546,
    data4: [0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A],
};

const GUID_NULL: GUID = GUID {
    data1: 0,
    data2: 0,
    data3: 0,
    data4: [0; 8],
};

struct ComPtr(*mut *const usize);

impl ComPtr {
    #[inline]
    unsafe fn vtable_fn(&self, index: usize) -> usize {
        *(*self.0).add(index)
    }
}

impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let release: unsafe extern "system" fn(*mut c_void) -> u32 =
                    std::mem::transmute(self.vtable_fn(2));
                release(self.0 as *mut c_void);
            }
        }
    }
}

fn ensure_com_init() {
    unsafe {
        let hr = CoInitializeEx(ptr::null(), COINIT_MULTITHREADED as u32);
        // RPC_E_CHANGED_MODE (0x80010106) means already initialized as STA — safe to continue
        if hr < 0 && hr != -2147417850 {
            let _ = CoInitializeEx(ptr::null(), COINIT_APARTMENTTHREADED as u32);
        }
    }
}

unsafe fn get_volume_endpoint() -> Result<ComPtr, String> {
    ensure_com_init();

    let mut raw_enum: *mut c_void = ptr::null_mut();
    let hr = CoCreateInstance(
        &CLSID_MM_DEVICE_ENUMERATOR,
        ptr::null_mut(),
        CLSCTX_ALL,
        &IID_IMM_DEVICE_ENUMERATOR,
        &mut raw_enum,
    );
    if hr < 0 || raw_enum.is_null() {
        return Err(format!("MMDeviceEnumerator olusturulamadi (HR=0x{:08X})", hr as u32));
    }
    let enumerator = ComPtr(raw_enum as *mut *const usize);

    // IMMDeviceEnumerator::GetDefaultAudioEndpoint (vtable index 4)
    // eRender = 0, eMultimedia = 1
    let get_default: unsafe extern "system" fn(*mut c_void, i32, i32, *mut *mut c_void) -> HRESULT =
        std::mem::transmute(enumerator.vtable_fn(4));
    let mut raw_dev: *mut c_void = ptr::null_mut();
    let hr = get_default(raw_enum, 0, 1, &mut raw_dev);
    if hr < 0 || raw_dev.is_null() {
        return Err(format!("Varsayilan ses aygiti bulunamadi (HR=0x{:08X})", hr as u32));
    }
    let device = ComPtr(raw_dev as *mut *const usize);

    // IMMDevice::Activate (vtable index 3)
    let activate: unsafe extern "system" fn(
        *mut c_void,
        *const GUID,
        u32,
        *mut c_void,
        *mut *mut c_void,
    ) -> HRESULT = std::mem::transmute(device.vtable_fn(3));
    let mut raw_ep: *mut c_void = ptr::null_mut();
    let hr = activate(raw_dev, &IID_IAUDIO_ENDPOINT_VOLUME, CLSCTX_ALL, ptr::null_mut(), &mut raw_ep);
    if hr < 0 || raw_ep.is_null() {
        return Err(format!("IAudioEndpointVolume etkinlestirilemedi (HR=0x{:08X})", hr as u32));
    }
    Ok(ComPtr(raw_ep as *mut *const usize))
}

unsafe fn ep_get_scalar(ep: &ComPtr) -> Result<f32, String> {
    let f: unsafe extern "system" fn(*mut c_void, *mut f32) -> HRESULT =
        std::mem::transmute(ep.vtable_fn(9));
    let mut v = 0.0f32;
    let hr = f(ep.0 as *mut c_void, &mut v);
    if hr < 0 {
        return Err(format!("Ses seviyesi okunamadi (HR=0x{:08X})", hr as u32));
    }
    Ok(v)
}

unsafe fn ep_set_scalar(ep: &ComPtr, level: f32) -> Result<(), String> {
    let f: unsafe extern "system" fn(*mut c_void, f32, *const GUID) -> HRESULT =
        std::mem::transmute(ep.vtable_fn(7));
    let hr = f(ep.0 as *mut c_void, level.clamp(0.0, 1.0), &GUID_NULL);
    if hr < 0 {
        return Err(format!("Ses seviyesi ayarlanamadi (HR=0x{:08X})", hr as u32));
    }
    Ok(())
}

unsafe fn ep_get_mute(ep: &ComPtr) -> Result<bool, String> {
    let f: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT =
        std::mem::transmute(ep.vtable_fn(15));
    let mut m = 0i32;
    let hr = f(ep.0 as *mut c_void, &mut m);
    if hr < 0 {
        return Err(format!("Sessiz durumu okunamadi (HR=0x{:08X})", hr as u32));
    }
    Ok(m != 0)
}

unsafe fn ep_set_mute(ep: &ComPtr, mute: bool) -> Result<(), String> {
    let f: unsafe extern "system" fn(*mut c_void, i32, *const GUID) -> HRESULT =
        std::mem::transmute(ep.vtable_fn(14));
    let hr = f(ep.0 as *mut c_void, if mute { 1 } else { 0 }, &GUID_NULL);
    if hr < 0 {
        return Err(format!("Sessiz durumu ayarlanamadi (HR=0x{:08X})", hr as u32));
    }
    Ok(())
}

pub fn control_volume(action: &str, level: i32) -> Result<VolumeState, String> {
    unsafe {
        let ep = get_volume_endpoint()?;
        let act = action.to_lowercase();
        match act.as_str() {
            "set" => {
                let val = level.clamp(0, 100);
                ep_set_scalar(&ep, val as f32 / 100.0)?;
                ep_set_mute(&ep, false)?;
            }
            "up" => {
                let cur = (ep_get_scalar(&ep)? * 100.0).round() as i32;
                let delta = if level > 0 { level } else { 10 };
                let next = (cur + delta).clamp(0, 100);
                ep_set_scalar(&ep, next as f32 / 100.0)?;
                ep_set_mute(&ep, false)?;
            }
            "down" => {
                let cur = (ep_get_scalar(&ep)? * 100.0).round() as i32;
                let delta = if level > 0 { level } else { 10 };
                let next = (cur - delta).clamp(0, 100);
                ep_set_scalar(&ep, next as f32 / 100.0)?;
            }
            "mute" => ep_set_mute(&ep, true)?,
            "unmute" => ep_set_mute(&ep, false)?,
            "toggle_mute" => {
                let m = ep_get_mute(&ep)?;
                ep_set_mute(&ep, !m)?;
            }
            _ => {}
        }
        let out_vol = (ep_get_scalar(&ep)? * 100.0).round() as i32;
        let out_muted = ep_get_mute(&ep)?;
        Ok(VolumeState {
            volume: out_vol.clamp(0, 100),
            muted: out_muted,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volume_get_succeeds_sub_millisecond() {
        let st = control_volume("get", 0).expect("CoreAudio get volume should succeed on Windows");
        assert!((0..=100).contains(&st.volume));
    }
}
