const os = require('os');
const si = require('systeminformation');
const { execFile } = require('child_process');
const { getSharedRustCore } = require('../native-bridge');

let prevCpuTimes = null;
let cachedBattery = { hasBattery: false, percent: 100, isCharging: false };
let lastBatteryAt = 0;
let cachedGpu = null;
let lastGpuAt = 0;

function sampleCpuPercentFast() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.irq + t.idle;
  }
  if (!prevCpuTimes) {
    prevCpuTimes = { idle, total };
    return null;
  }
  const dIdle = idle - prevCpuTimes.idle;
  const dTotal = total - prevCpuTimes.total;
  prevCpuTimes = { idle, total };
  if (dTotal <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 100)));
}

function queryNvidiaGpu() {
  return new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      [
        '--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 2500, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolve(null);
        const line = stdout.trim().split(/\r?\n/)[0];
        if (!line) return resolve(null);
        const parts = line.split(',').map((s) => s.trim());
        if (parts.length < 5) return resolve(null);
        resolve({
          name: parts[0],
          utilization: Number(parts[1]) || 0,
          temperature: Number(parts[2]) || 0,
          memoryUsedMB: Number(parts[3]) || 0,
          memoryTotalMB: Number(parts[4]) || 0,
        });
      }
    );
  });
}

async function getSystemStats({ detailed = false } = {}) {
  // Fast native Rust path: Win32 GetSystemTimes + GlobalMemoryStatusEx + GetSystemPowerStatus + direct NVML (<1ms, zero subprocesses)
  try {
    const rust = getSharedRustCore();
    if (rust.isAvailable()) {
      const nativeStats = await rust.send('telemetry', { detailed: Boolean(detailed) }, 3000);
      if (nativeStats && typeof nativeStats.cpuPercent === 'number') {
        return nativeStats;
      }
    }
  } catch {
    // Fall back cleanly to Node/systeminformation below
  }

  const now = Date.now();
  const fastCpu = sampleCpuPercentFast();
  const needBattery = detailed || now - lastBatteryAt > 30000;
  const needGpu = detailed || now - lastGpuAt > 5000;

  const [cpuLoad, battery, gpu, fsList, procs] = await Promise.all([
    fastCpu === null ? si.currentLoad().catch(() => ({ currentLoad: 0 })) : Promise.resolve({ currentLoad: fastCpu }),
    needBattery
      ? si.battery().catch(() => cachedBattery)
      : Promise.resolve(cachedBattery),
    needGpu ? queryNvidiaGpu() : Promise.resolve(cachedGpu),
    detailed ? si.fsSize().catch(() => []) : Promise.resolve([]),
    detailed ? si.processes().catch(() => ({ list: [] })) : Promise.resolve({ list: [] }),
  ]);

  if (needBattery && battery) {
    cachedBattery = battery;
    lastBatteryAt = now;
  }
  if (needGpu) {
    cachedGpu = gpu;
    lastGpuAt = now;
  }

  const totalMem = os.totalmem() || 1;
  const usedMem = Math.max(0, totalMem - os.freemem());
  const cpuPercent = Math.round(cpuLoad.currentLoad || 0);
  const ramTotalGB = Number((totalMem / 1024 ** 3).toFixed(1));
  const ramUsedGB = Number((usedMem / 1024 ** 3).toFixed(1));
  const ramPercent = Math.round((usedMem / totalMem) * 100);

  const summary = {
    cpuPercent,
    ramPercent,
    ramUsedGB,
    ramTotalGB,
    battery: {
      hasBattery: Boolean(battery.hasBattery),
      percent: Math.round(battery.percent ?? 100),
      isCharging: Boolean(battery.isCharging),
    },
    gpu: gpu || {
      name: 'NVIDIA RTX GPU',
      utilization: 0,
      temperature: 0,
      memoryUsedMB: 0,
      memoryTotalMB: 0,
    },
    timestamp: new Date().toISOString(),
  };

  if (detailed) {
    summary.disks = fsList.slice(0, 4).map((d) => ({
      mount: d.mount,
      usedPercent: Math.round(d.use || 0),
      sizeGB: Number(((d.size || 0) / 1024 ** 3).toFixed(0)),
    }));
    summary.topProcesses = (procs.list || [])
      .sort((a, b) => (b.cpu || 0) - (a.cpu || 0))
      .slice(0, 5)
      .map((p) => ({
        name: p.name,
        cpuPercent: Number((p.cpu || 0).toFixed(1)),
        memPercent: Number((p.mem || 0).toFixed(1)),
      }));
  }

  return summary;
}

const WMO_TR = {
  0: 'Acik ve gunesli',
  1: 'Cogunlukla acik',
  2: 'Parcali bulutlu',
  3: 'Kapali ve bulutlu',
  45: 'Sisli',
  48: 'Kırağıli sis',
  51: 'Hafif ciseleme',
  53: 'Orta ciseleme',
  55: 'Yogun ciseleme',
  61: 'Hafif yagmurlu',
  63: 'Yagmurlu',
  65: 'Siddetli yagmurlu',
  71: 'Hafif kar yagisli',
  73: 'Kar yagisli',
  75: 'Yogun kar yagisli',
  80: 'Saganak yagisli',
  95: 'Gok gurultulu firtina',
};

async function getWeather(city = 'Istanbul') {
  const cleanCity = String(city || 'Istanbul').trim();
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanCity)}&count=1&language=tr&format=json`;
  const geoRes = await fetch(geoUrl);
  if (!geoRes.ok) throw new Error('Sehir konum bilgisi alinamadi.');
  const geoJson = await geoRes.json();

  if (!geoJson.results || geoJson.results.length === 0) {
    throw new Error(`Sehir bulunamadi: ${cleanCity}`);
  }

  const loc = geoJson.results[0];
  const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&timezone=auto`;
  const wxRes = await fetch(wxUrl);
  if (!wxRes.ok) throw new Error('Hava durumu verisi alinamadi.');
  const wx = await wxRes.json();
  const cur = wx.current || {};

  return {
    city: loc.name,
    country: loc.country || '',
    temperatureC: Math.round(cur.temperature_2m ?? 0),
    feelsLikeC: Math.round(cur.apparent_temperature ?? 0),
    humidityPercent: Math.round(cur.relative_humidity_2m ?? 0),
    windKmh: Math.round(cur.wind_speed_10m ?? 0),
    condition: WMO_TR[cur.weather_code] || 'Degisken',
  };
}

module.exports = {
  getSystemStats,
  getWeather,
};
