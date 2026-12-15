const FUNCTION_DECLARATIONS = [
  // === TIER 1: ANINDA CALISAN GUVENLI ARACLAR ===
  {
    name: 'open_application',
    description: 'Bilgisayarda bir masaustu uygulamasini acar (ornegin Chrome, Spotify, Discord, VS Code, Notepad, Hesap Makinesi, Steam, Ayarlar, Terminal).',
    parameters: {
      type: 'OBJECT',
      properties: {
        app_name: { type: 'STRING', description: 'Acilacak uygulamanin adi (or. Chrome, Spotify, Notepad, VS Code).' },
      },
      required: ['app_name'],
    },
  },
  {
    name: 'open_url',
    description: 'Verilen web sitesi adresini varsayilan tarayicida acar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        url: { type: 'STRING', description: 'Acilacak tam web adresi (or. https://github.com).' },
      },
      required: ['url'],
    },
  },
  {
    name: 'play_youtube',
    description: 'YouTube uzerinde istenen video, sarki veya icerigi arar ve tarayicida oynatmak uzere acar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'YouTube arama sorgusu veya sarki/video adi.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_web',
    description: 'Internet uzerinden hizli bilgi arar ve isterse Google aramasini tarayicida acar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Aranacak konu veya soru.' },
        open_in_browser: { type: 'BOOLEAN', description: 'Sonuclari tarayicida da acsin mi?' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_weather',
    description: 'Belirtilen sehir icin anlik hava durumunu getirir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        city: { type: 'STRING', description: 'Sehir adi (or. Istanbul, Ankara, Izmir).' },
      },
    },
  },
  {
    name: 'control_volume',
    description: 'Bilgisayarin ana ses seviyesini ayarlar, artirir, azaltir veya sessize alir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: {
          type: 'STRING',
          enum: ['get', 'set', 'up', 'down', 'mute', 'unmute', 'toggle_mute'],
          description: 'Ses islemi turu.',
        },
        level: { type: 'NUMBER', description: 'set/up/down icin yuzde degeri (0-100).' },
      },
      required: ['action'],
    },
  },
  {
    name: 'control_media',
    description: 'Calan muzigi veya videoyu duraklatir/oynatir, sonraki veya onceki parcaya gecer.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: {
          type: 'STRING',
          enum: ['play_pause', 'next', 'previous', 'stop'],
          description: 'Medya kontrol komutu.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'control_brightness',
    description: 'Dizustu bilgisayar ekran parlakligini 0 ile 100 arasinda ayarlar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        level: { type: 'NUMBER', description: 'Parlaklik yuzdesi (0-100).' },
      },
      required: ['level'],
    },
  },
  {
    name: 'manage_window',
    description: 'Acik pencereleri listeler veya adi verilen pencereyi one getirir, kucultur ya da buyutur.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['list', 'focus', 'minimize', 'maximize'] },
        title_query: { type: 'STRING', description: 'Pencere basligi veya uygulama adi.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'capture_and_analyze_screen',
    description: 'JARVIS penceresini gecici olarak gizleyip yuksek cozunurluklu ve 0-1000 koordinat izgarali anlik ekran goruntusunu yakalar; aktif uygulamayi, ekrandaki yazilari, sohbetleri, hatalari ve tiklanabilir ogelerin (x, y) koordinatlarini detayli analiz eder. Kucuk bir bolgeyi yakindan okumak icin istege bagli region_x/region_y verilebilir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        question: { type: 'STRING', description: 'Ekrana dair yanitlanacak soru, okunacak yazi veya bulunacak oge/buton istegi.' },
        region_x: { type: 'NUMBER', description: 'Istege bagli: yakinlastirilacak bolgenin merkez X koordinati (0-1000).' },
        region_y: { type: 'NUMBER', description: 'Istege bagli: yakinlastirilacak bolgenin merkez Y koordinati (0-1000).' },
        region_size: { type: 'NUMBER', description: 'Istege bagli: yakinlastirma kutu boyutu (120-800, varsayilan 400).' },
      },
    },
  },
  {
    name: 'get_system_stats',
    description: 'Bilgisayarin CPU, RAM, NVIDIA RTX GPU sicakligi/kullanimi, pil, disk ve en cok kaynak tuketen islemleri raporlar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        detailed: { type: 'BOOLEAN', description: 'Disk ve en yogun islemler dahil detayli rapor.' },
      },
    },
  },
  {
    name: 'clipboard_action',
    description: 'Windows panosunu (clipboard) okur veya panoya metin kopyalar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['read', 'write'] },
        text: { type: 'STRING', description: 'write seceneginde panoya kopyalanacak metin.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'file_manager',
    description: 'Guvenli kullanici klasorlerinde (Masaustu, Belgeler, Indirilenler, JARVIS/data) dosya listeler, okur, yazar veya arar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['list', 'read', 'write', 'search'] },
        path: { type: 'STRING', description: 'Klasor veya dosya yolu (or. Desktop/not.txt veya Masaustu).' },
        content: { type: 'STRING', description: 'write islemi icin dosya icerigi.' },
        query: { type: 'STRING', description: 'search islemi icin dosya adi parcasi.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'list_timers',
    description: 'Aktif zamanlayicilari id, mesaj ve bitis zamani ile listele.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'cancel_timer',
    description: 'Listeden secilen zamanlayiciyi id ile iptal et.',
    parameters: { type: 'OBJECT', properties: { id: { type: 'STRING' } }, required: ['id'] },
  },
  {
    name: 'set_timer_or_reminder',
    description: 'Belirtilen saniye veya dakika sonrasi icin zamanlayici/hatirlatici kurar; sure dolunca bildirim ve sesli anons yapar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        seconds: { type: 'NUMBER', description: 'Geri sayim suresi (saniye cinsinden).' },
        message: { type: 'STRING', description: 'Sure doldugunda okunacak hatirlatici mesaji.' },
      },
      required: ['seconds', 'message'],
    },
  },
  {
    name: 'memory_action',
    description: 'YALNIZCA kullanici acikca "bu bilgiyi kaydet / aklinda tut" dediginde kisisel bilgileri kaydeder, listeler veya siler. Siradan sohbetleri kaydetmek icin kullanma.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['remember', 'list', 'forget', 'add_note'] },
        key: { type: 'STRING', description: 'Bilgi basligi veya anahtar.' },
        value: { type: 'STRING', description: 'Kaydedilecek deger veya not icerigi.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'routine_action',
    description: 'Kullanici acikca istediginde bilgisayar acilisinda veya her gun belirli saatte okunacak program/brifing kaydeder, listeler, acar/kapatir veya siler (or. "her gun bilgisayarimi ilk actigimda TikTok serinizi unutmayin efendim de").',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['add', 'list', 'delete', 'toggle'] },
        id: { type: 'STRING', description: 'delete veya toggle icin rutin ID veya baslik.' },
        title: { type: 'STRING', description: 'Kisa program basligi.' },
        message: { type: 'STRING', description: 'Tetiklendiginde JARVIS tarafindan soylenecek tam mesaj.' },
        trigger_type: {
          type: 'STRING',
          enum: ['on_startup_daily', 'on_every_startup', 'daily_time', 'weekly_time'],
          description: 'on_startup_daily: gunde ilk acilista bir kez; on_every_startup: her acilista; daily_time: her gun belirli saatte; weekly_time: haftanin belirli gunlerinde.',
        },
        time: { type: 'STRING', description: 'daily_time veya weekly_time icin HH:MM saati (or. 09:00).' },
        days: {
          type: 'ARRAY',
          items: { type: 'NUMBER' },
          description: 'weekly_time icin gunler (0=Pazar, 1=Pazartesi ... 6=Cumartesi).',
        },
        enabled: { type: 'BOOLEAN', description: 'toggle islemi icin aktiflik durumu.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'switch_persona',
    description: 'JARVIS konusma kisiligini Klasik JARVIS (Efendim hitapli) ile Samimi Gunluk Turkce arasinda degistirir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        mode: {
          type: 'STRING',
          enum: ['classic_jarvis', 'casual_turkish'],
          description: 'Hedef kisilik modu.',
        },
      },
      required: ['mode'],
    },
  },

  {
    name: 'switch_control_mode',
    description: 'JARVIS kontrol yetkisini Tam Otonom Mod (onaysiz dogrudan kontrol) ile Akilli Onayli Mod arasinda degistirir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        mode: {
          type: 'STRING',
          enum: ['full_autonomous', 'smart_confirm'],
          description: 'Hedef kontrol modu.',
        },
      },
      required: ['mode'],
    },
  },
  {
    name: 'gui_mouse_action',
    description: 'Ekrandaki fare imlecini hareket ettirir, tiklar, cift tiklar, sag tiklar, tiklayip metin yazar (click_and_type), surukler veya kaydirir. Koordinatlar 0-1000 arasinda normallestirilmistir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: {
          type: 'STRING',
          enum: ['move', 'click', 'double_click', 'right_click', 'click_and_type', 'drag', 'scroll', 'get_position'],
          description: 'Fare eylemi.',
        },
        x: { type: 'NUMBER', description: 'Hedef X koordinati (0 en sol, 1000 en sag).' },
        y: { type: 'NUMBER', description: 'Hedef Y koordinati (0 en ust, 1000 en alt).' },
        to_x: { type: 'NUMBER', description: 'drag icin bitis X koordinati (0-1000).' },
        to_y: { type: 'NUMBER', description: 'drag icin bitis Y koordinati (0-1000).' },
        button: { type: 'STRING', enum: ['left', 'right', 'middle'] },
        scroll_delta: { type: 'NUMBER', description: 'scroll icin tekerlek adimi (or. -4 asagi, +4 yukari).' },
        text: { type: 'STRING', description: 'click_and_type icin tiklandiktan sonra yazilacak metin.' },
        clear_first: { type: 'BOOLEAN', description: 'click_and_type oncesinde kutudaki mevcut metni temizle (Ctrl+A + Backspace).' },
        press_enter: { type: 'BOOLEAN', description: 'click_and_type sonrasinda Enter tusuna bas.' },
        use_clipboard: { type: 'BOOLEAN', description: 'Web sohbet kutulari (TikTok/Instagram/WhatsApp DM) veya emoji icin pano yapistirma (Ctrl+V) kullan.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'gui_keyboard_action',
    description: 'Klavyeden Turkce karakterler dahil metin yazar veya klavye kisayolu (or. ctrl+c, alt+tab, enter) gonderir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['type', 'shortcut'] },
        text: { type: 'STRING', description: 'type eylemi icin yazilacak metin.' },
        clear_first: { type: 'BOOLEAN', description: 'Yazmadan once mevcut metni temizle (Ctrl+A + Backspace).' },
        press_enter: { type: 'BOOLEAN', description: 'Metni yazdiktan sonra Enter tusuna basilsin mi?' },
        use_clipboard: { type: 'BOOLEAN', description: 'Web contenteditable sohbet kutulari veya emoji icin pano yapistirma (Ctrl+V) kullan.' },
        keys: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'shortcut eylemi icin tus listesi (or. ["ctrl","c"] veya ["alt","tab"]).',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'autonomous_screen_task',
    description: 'Ekrani yuksek cozunurluk ve koordinat izgarasiyla adim adim gorup fare ve klavyeyi aktif kullanarak cok adimli bir bilgisayar/web gorevini BASTAN SONA tamamlar ve sonucu gorsel olarak dogrular. Ornekler: TikTok/Instagram/WhatsApp/Discord uzerinden belirli bir kisiye belirli bir mesaji yazip gonderme, bir sitede arama yapip sonuca tiklama, buton/menu gezinme, form doldurma. goal parametresine kullanicinin istedigi TUM ayrintilari (platform, hedef kisi, tam mesaj metni, gonderme/tiklama eylemi) eksiksiz yaz!',
    parameters: {
      type: 'OBJECT',
      properties: {
        goal: { type: 'STRING', description: 'Tamamlanacak ucundan ucuna ayrintili hedef (platform, hedef kisi, mesaj metni ve son dogrulama dahil).' },
        max_steps: { type: 'NUMBER', description: 'Maksimum adim sayisi (varsayilan 20, en fazla 40).' },
      },
      required: ['goal'],
    },
  },

  // === TIER 2: KRITIK SISTEM & GUI ARACLARI (SMART_CONFIRM MODUNDA ONAY ISTER) ===
  {
    name: 'run_powershell_command',
    description: 'Onemli sistem komutlari icin kullanici onayindan sonra PowerShell komutu calistirir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        command: { type: 'STRING', description: 'Calistirilacak PowerShell komutu.' },
        reason: { type: 'STRING', description: 'Bu komutun neden calistirildiginin Turkce kisa aciklamasi.' },
      },
      required: ['command', 'reason'],
    },
  },
  {
    name: 'delete_file',
    description: 'Kullanici onayindan sonra belirtilen dosya veya klasoru guvenli sekilde Geri Donusum Kutusuna tasir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', description: 'Silinecek dosya veya klasor yolu (or. Desktop/test.txt).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'close_application',
    description: 'Kullanici onayindan sonra calisan bir uygulamayi/sureci kapatir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        process_name: { type: 'STRING', description: 'Kapatilacak uygulama veya surec adi (or. notepad, chrome).' },
      },
      required: ['process_name'],
    },
  },
  {
    name: 'capture_and_analyze_camera',
    description: 'YALNIZCA kullanici acikca "kamerama bak", "kamerayi ac", "kameradan ne goruyorsun", "elimdekine/buna bak" diyerek kamerasina bakmani istediginde cagirilir. Kullanicidan ZORUNLU onay aldiktan sonra kamerayi tek karelik kisa bir an icin acar, goruntuyu yakalar, kamerayi derhal kapatir ve gordugunu (or. elde tutulan kalem, nesne, yazi, kisi) analiz eder. Kullanici acikca istemedikce ASLA cagirma!',
    parameters: {
      type: 'OBJECT',
      properties: {
        question: {
          type: 'STRING',
          description: 'Kamerada neye bakilacagi veya kullanicinin sordugu soru (or. "Kameraya gosterilen nesne nedir?").',
        },
      },
    },
  },
  {
    name: 'system_power',
    description: 'Kullanici onayindan sonra bilgisayari kilitler, uyku moduna alir, yeniden baslatir veya kapatir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['lock', 'sleep', 'restart', 'shutdown'] },
      },
      required: ['action'],
    },
  },
];

const TIER2_TOOLS = new Set([
  'run_powershell_command',
  'delete_file',
  'close_application',
  'system_power',
  'gui_mouse_action',
  'gui_keyboard_action',
  'autonomous_screen_task',
  'capture_and_analyze_camera',
]);

// Tools that MUST ALWAYS require explicit user approval even in full_autonomous mode
const ALWAYS_CONFIRM_TOOLS = new Set(['capture_and_analyze_camera', 'delete_file']);

/**
 * Returns function declarations for Gemini Live sessions, optionally marking
 * `autonomous_screen_task` as NON_BLOCKING without mutating shared FUNCTION_DECLARATIONS.
 */
function getLiveFunctionDeclarations({ nonBlocking = true } = {}) {
  return FUNCTION_DECLARATIONS.map((decl) => {
    if (nonBlocking && decl.name === 'autonomous_screen_task') {
      return {
        ...decl,
        behavior: 'NON_BLOCKING',
      };
    }
    return { ...decl };
  });
}

module.exports = {
  FUNCTION_DECLARATIONS,
  TIER2_TOOLS,
  ALWAYS_CONFIRM_TOOLS,
  getLiveFunctionDeclarations,
};
