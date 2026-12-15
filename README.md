# J.A.R.V.I.S. // MK.IX Precision Avionics

Windows için geliştirilmiş **hibrit (Rust + Node.js / WebView2 + Electron fallback)** kişisel sesli yapay zeka asistanı, holografik masaüstü HUD ve otonom bilgisayar kontrol ajanı.

## Mimari Genel Bakış

- **Rust Native Katmanı (`rust/`)**
  - `jarvis-desktop`: WebView2 tabanlı ana HUD penceresi, sistem tepsisi (tray), global kısayollar ve Node.js AI sidecar orkestrasyonu.
  - `jarvis-core`: NDJSON protokolü üzerinden kalıcı çalışan düşük gecikmeli native daemon.
  - `jarvis-win32`: Win32 pencere yönetimi, fare/klavye/makro batch girişi, CoreAudio ses kontrolü, pano ve Geri Dönüşüm Kutusu.
  - `jarvis-vision`: GDI tabanlı hızlı ekran yakalama, JPEG kodlama ve koordinat ızgaralı görsel anotasyon.
  - `jarvis-telemetry`: Win32 ve doğrudan NVML üzerinden CPU, RAM, GPU ve pil telemetrisi.
- **Node.js AI & Orkestrasyon Katmanı (`src/main/`)**
  - `ai/live-session.js`: `@google/genai` ile çift yönlü sesli/görüntülü Gemini Live oturumu (`gemini-4-live`) ve `NON_BLOCKING` arka plan görev köprüsü.
  - `ai/classic-session.js`: Metin/sesli mesaj tabanlı Gemini Flash Lite + `edge-tts-universal` akışı.
  - `ai/autonomous-agent.js`: 0–1000 normalize koordinat ızgaralı *Observe → Think → Act → Verify* otonom ekran ajanı.
  - `ai/nvidia-nim-client.js` & `ai/computer-use-broker.js`: İsteğe bağlı NVIDIA NIM sağlayıcısı, paylaşımlı RPM bütçesi ve tek aktif ekran görevi yöneticisi.
  - `tools/coordinate-mapper.js`: `norm_1000`, `image_px` ve `screen_px` uzayları arasında açık koordinat eşleme.
- **Arayüz & Çevrimdışı Uyandırma (`src/renderer/` & `assets/wakeword/`)**
  - Titanium ve Stark Gold temalı kokpit / mini widget HUD ve `onnxruntime-web` ile sıfır-token çevrimdışı *"Hey Jarvis / Jarvis"* algılama.

## Kurulum ve Başlatma

### Gereksinimler
- Windows 10 / 11 (x64)
- Node.js (v20+ önerilir)
- Rust toolchain + LLVM-MinGW *(yalnızca Rust masaüstü sürümünü derlemek için)*

### Adımlar
1. Bağımlılıkları yükleyin:
   ```bash
   npm install
   ```
2. *(İsteğe bağlı — önerilen)* Rust masaüstü ikililerini derleyin:
   ```bash
   npm run build:rust
   ```
3. Uygulamayı başlatın:
   - Çift tıklayarak: `start-jarvis.bat`
   - Veya komut satırından:
     ```bash
     npm start
     ```
   - Yalnızca Electron yedek modunu çalıştırmak için:
     ```bash
     npm run start:electron
     ```
4. Uygulama açıldığında **Ayarlar** penceresinden **Gemini API** anahtarınızı (ve isteğe bağlı olarak **NVIDIA NIM API** anahtarınızı) girip **KAYDET VE UYGULA** düğmesine basın. Anahtarlar Windows DPAPI ile şifrelenerek yerel `.env` dosyasına kaydedilir.

## Ortam Değişkenleri (`.env.example`)

| Değişken | Açıklama | Varsayılan |
|---|---|---|
| `GEMINI_API_KEY` | Google AI Studio API anahtarı | *(boş)* |
| `JARVIS_LIVE_MODEL` | Gemini Live oturum modeli | `gemini-4-live` |
| `JARVIS_CLASSIC_MODEL` | Klasik & görsel analiz modeli | `gemini-3.5-flash-lite` |
| `JARVIS_CITY` | Hava durumu şehri | `Istanbul` |
| `NVIDIA_API_KEY` | NVIDIA NIM API anahtarı (isteğe bağlı) | *(boş)* |
| `NVIDIA_NIM_BASE_URL` | OpenAI uyumlu NIM uç noktası | `https://integrate.api.nvidia.com/v1` |
| `JARVIS_CU_PROVIDER` | Otonom ekran sağlayıcısı (`gemini` \| `nvidia`) | `gemini` |
| `JARVIS_CU_MODEL` | NVIDIA NIM birincil görsel model kimliği | `nvidia/nemotron-3.5-super-vl-120b-a12b` |
| `JARVIS_CU_FAST_MODEL` | İsteğe bağlı hızlı NIM modeli | *(boş)* |
| `JARVIS_CU_RPM_LIMIT` | NIM istek tavanı (dakika başına) | `36` |

## Testler

Tüm test paketini sıralı çalıştırmak için:
```bash
node --test --test-concurrency=1 tests/*.test.js
```

Rust birim testleri için:
```bash
npm run test:rust
```

## Güvenlik ve Gizlilik

- `.env`, `data/` (WebView2 profili, yerel ayarlar ve hafıza) ve derleme çıktıları (`node_modules/`, `rust/target/`) `.gitignore` ile hariç tutulmuştur.
- Kamera yakalama, dosya silme ve kritik sistem komutları için açık kullanıcı onayı zorunludur.
