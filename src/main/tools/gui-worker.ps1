[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IJarvisAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
    int GetMute(out bool pbMute);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IJarvisMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IJarvisMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IJarvisMMDevice ppEndpoint);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class JarvisMMDeviceEnumeratorComObject { }

public static class JarvisGuiDriver {
    [DllImport("winmm.dll")]
    public static extern uint timeBeginPeriod(uint uPeriod);

    [DllImport("winmm.dll")]
    public static extern uint timeEndPeriod(uint uPeriod);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool OpenClipboard(IntPtr hWndNewOwner);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool CloseClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool EmptyClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr GetClipboardData(uint uFormat);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

    [DllImport("user32.dll")]
    public static extern bool IsClipboardFormatAvailable(uint format);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalLock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GlobalUnlock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalFree(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const uint CF_UNICODETEXT = 13;
    const uint GMEM_MOVEABLE = 0x0002;

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion u;
    }

    const uint INPUT_MOUSE = 0;
    const uint INPUT_KEYBOARD = 1;

    const uint MOUSEEVENTF_MOVE = 0x0001;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    const uint MOUSEEVENTF_LEFTUP = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    const uint MOUSEEVENTF_WHEEL = 0x0800;
    const uint MOUSEEVENTF_ABSOLUTE = 0x8000;

    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;

    static readonly int INPUT_SIZE = Marshal.SizeOf(typeof(INPUT));
    static bool dpiInitialized = false;
    static readonly Dictionary<uint, string> procNameCache = new Dictionary<uint, string>();
    static ImageCodecInfo cachedJpegCodec = null;
    static int pasteRestoreGen = 0;

    static string GetProcessNameFast(uint pid) {
        if (pid == 0) return "";
        string cached;
        if (procNameCache.TryGetValue(pid, out cached)) return cached;
        string name = "";
        IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hProc != IntPtr.Zero) {
            try {
                StringBuilder sb = new StringBuilder(260);
                uint size = (uint)sb.Capacity;
                if (QueryFullProcessImageName(hProc, 0, sb, ref size)) {
                    name = Path.GetFileNameWithoutExtension(sb.ToString());
                }
            } catch {} finally {
                CloseHandle(hProc);
            }
        }
        if (string.IsNullOrEmpty(name)) {
            try { name = Process.GetProcessById((int)pid).ProcessName; } catch {}
        }
        if (procNameCache.Count > 256) procNameCache.Clear();
        procNameCache[pid] = name;
        return name;
    }

    static ImageCodecInfo GetJpegCodec() {
        if (cachedJpegCodec != null) return cachedJpegCodec;
        foreach (var c in ImageCodecInfo.GetImageEncoders()) {
            if (c.MimeType == "image/jpeg") {
                cachedJpegCodec = c;
                return c;
            }
        }
        return null;
    }

    public static void InitFastMode() {
        if (!dpiInitialized) {
            try { SetProcessDPIAware(); } catch {}
            try { timeBeginPeriod(1); } catch {}
            dpiInitialized = true;
        }
    }

    public static void ShutdownFastMode() {
        try { timeEndPeriod(1); } catch {}
    }

    public static int[] GetScreenAndCursor() {
        InitFastMode();
        int w = Math.Max(1, GetSystemMetrics(0));
        int h = Math.Max(1, GetSystemMetrics(1));
        POINT pt;
        GetCursorPos(out pt);
        return new int[] { pt.X, pt.Y, w, h };
    }

    public static object[] GetForegroundInfo() {
        InitFastMode();
        int w = Math.Max(1, GetSystemMetrics(0));
        int h = Math.Max(1, GetSystemMetrics(1));
        IntPtr hwnd = GetForegroundWindow();
        string title = "";
        string procName = "";
        int pid = 0;
        int rLeft = 0, rTop = 0, rRight = w, rBottom = h;
        if (hwnd != IntPtr.Zero) {
            StringBuilder sb = new StringBuilder(512);
            GetWindowText(hwnd, sb, sb.Capacity);
            title = sb.ToString();
            uint upid = 0;
            GetWindowThreadProcessId(hwnd, out upid);
            pid = (int)upid;
            if (upid > 0) procName = GetProcessNameFast(upid);
            RECT rect;
            if (GetWindowRect(hwnd, out rect)) {
                rLeft = rect.Left; rTop = rect.Top; rRight = rect.Right; rBottom = rect.Bottom;
            }
        }
        return new object[] { title, procName, pid, rLeft, rTop, rRight, rBottom, w, h };
    }

    public static object[] ListVisibleWindows() {
        var results = new List<object[]>();
        EnumWindows((hwnd, lParam) => {
            if (!IsWindowVisible(hwnd)) return true;
            int len = GetWindowTextLength(hwnd);
            if (len <= 0) return true;
            StringBuilder sb = new StringBuilder(Math.Min(256, len + 2));
            GetWindowText(hwnd, sb, sb.Capacity);
            string title = sb.ToString().Trim();
            if (string.IsNullOrEmpty(title)) return true;
            uint upid = 0;
            GetWindowThreadProcessId(hwnd, out upid);
            string procName = upid > 0 ? GetProcessNameFast(upid) : "";
            results.Add(new object[] { procName, (int)upid, title });
            return results.Count < 35;
        }, IntPtr.Zero);
        return results.ToArray();
    }

    public static object[] ManageWindowByQuery(string action, string query) {
        if (string.IsNullOrWhiteSpace(query)) {
            throw new Exception("Pencere islemi icin uygulama veya baslik adi gerekli.");
        }
        string needle = query.Trim().ToLowerInvariant();
        IntPtr foundHwnd = IntPtr.Zero;
        string foundTitle = "";
        string foundProc = "";

        EnumWindows((hwnd, lParam) => {
            if (!IsWindowVisible(hwnd)) return true;
            int len = GetWindowTextLength(hwnd);
            if (len <= 0) return true;
            StringBuilder sb = new StringBuilder(Math.Min(512, len + 2));
            GetWindowText(hwnd, sb, sb.Capacity);
            string title = sb.ToString().Trim();
            if (string.IsNullOrEmpty(title)) return true;
            uint upid = 0;
            GetWindowThreadProcessId(hwnd, out upid);
            string procName = upid > 0 ? GetProcessNameFast(upid) : "";

            if (title.ToLowerInvariant().Contains(needle) || procName.ToLowerInvariant().Contains(needle)) {
                foundHwnd = hwnd;
                foundTitle = title;
                foundProc = procName;
                return false;
            }
            return true;
        }, IntPtr.Zero);

        if (foundHwnd == IntPtr.Zero) {
            throw new Exception("Eslesen acik pencere bulunamadi: " + query);
        }

        string act = (action ?? "focus").ToLowerInvariant();
        int swCode = act == "minimize" ? 6 : (act == "maximize" ? 3 : 9);
        ShowWindow(foundHwnd, swCode);
        if (act == "focus" || act == "maximize") {
            BringWindowToTop(foundHwnd);
            SetForegroundWindow(foundHwnd);
        }
        return new object[] { foundProc, foundTitle, act };
    }

    static IJarvisAudioEndpointVolume GetVolEndpoint() {
        var enumerator = new JarvisMMDeviceEnumeratorComObject() as IJarvisMMDeviceEnumerator;
        IJarvisMMDevice dev;
        enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
        var iid = typeof(IJarvisAudioEndpointVolume).GUID;
        object o;
        dev.Activate(ref iid, 23, IntPtr.Zero, out o);
        return (IJarvisAudioEndpointVolume)o;
    }

    public static object[] ControlVolumeFast(string action, int level) {
        var ep = GetVolEndpoint();
        string act = (action ?? "get").ToLowerInvariant();
        if (act == "set") {
            int val = Math.Max(0, Math.Min(100, level));
            ep.SetMasterVolumeLevelScalar(val / 100.0f, Guid.Empty);
            ep.SetMute(false, Guid.Empty);
        } else if (act == "up") {
            float curF; ep.GetMasterVolumeLevelScalar(out curF);
            int cur = (int)Math.Round(curF * 100);
            int delta = level > 0 ? level : 10;
            int next = Math.Max(0, Math.Min(100, cur + delta));
            ep.SetMasterVolumeLevelScalar(next / 100.0f, Guid.Empty);
            ep.SetMute(false, Guid.Empty);
        } else if (act == "down") {
            float curF; ep.GetMasterVolumeLevelScalar(out curF);
            int cur = (int)Math.Round(curF * 100);
            int delta = level > 0 ? level : 10;
            int next = Math.Max(0, Math.Min(100, cur - delta));
            ep.SetMasterVolumeLevelScalar(next / 100.0f, Guid.Empty);
        } else if (act == "mute") {
            ep.SetMute(true, Guid.Empty);
        } else if (act == "unmute") {
            ep.SetMute(false, Guid.Empty);
        } else if (act == "toggle_mute") {
            bool m; ep.GetMute(out m);
            ep.SetMute(!m, Guid.Empty);
        }
        float outF; ep.GetMasterVolumeLevelScalar(out outF);
        bool outM; ep.GetMute(out outM);
        return new object[] { (int)Math.Round(outF * 100), outM };
    }

    static void SendMouse(int absX, int absY, uint flags, uint mouseData) {
        INPUT inp = new INPUT();
        inp.type = INPUT_MOUSE;
        inp.u.mi.dx = absX;
        inp.u.mi.dy = absY;
        inp.u.mi.mouseData = mouseData;
        inp.u.mi.dwFlags = flags;
        SendInput(1, new INPUT[] { inp }, INPUT_SIZE);
    }

    public static void MoveAbs(int targetAbsX, int targetAbsY, bool smooth) {
        InitFastMode();
        if (!smooth) {
            SendMouse(targetAbsX, targetAbsY, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
            Thread.Sleep(2);
            return;
        }
        int[] cur = GetScreenAndCursor();
        double maxW = Math.Max(1, cur[2] - 1);
        double maxH = Math.Max(1, cur[3] - 1);
        int curAbsX = (int)Math.Round(((double)cur[0] / maxW) * 65535.0);
        int curAbsY = (int)Math.Round(((double)cur[1] / maxH) * 65535.0);
        // Ultra-fast 2-step micro glide (~4ms total with 1ms timer precision)
        int midX = (curAbsX + targetAbsX) / 2;
        int midY = (curAbsY + targetAbsY) / 2;
        SendMouse(midX, midY, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
        Thread.Sleep(2);
        SendMouse(targetAbsX, targetAbsY, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
        Thread.Sleep(2);
    }

    public static void ClickAbs(int targetAbsX, int targetAbsY, string button, int clicks, bool hasTarget) {
        InitFastMode();
        if (hasTarget) {
            SendMouse(targetAbsX, targetAbsY, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
            Thread.Sleep(3);
        }
        uint downFlag = MOUSEEVENTF_LEFTDOWN;
        uint upFlag = MOUSEEVENTF_LEFTUP;
        if (button == "right") { downFlag = MOUSEEVENTF_RIGHTDOWN; upFlag = MOUSEEVENTF_RIGHTUP; }
        else if (button == "middle") { downFlag = MOUSEEVENTF_MIDDLEDOWN; upFlag = MOUSEEVENTF_MIDDLEUP; }

        int count = Math.Max(1, Math.Min(3, clicks));
        for (int i = 0; i < count; i++) {
            SendMouse(0, 0, downFlag, 0);
            Thread.Sleep(6);
            SendMouse(0, 0, upFlag, 0);
            if (i < count - 1) Thread.Sleep(22);
        }
    }

    public static void DragAbs(int fromAbsX, int fromAbsY, int toAbsX, int toAbsY) {
        InitFastMode();
        SendMouse(fromAbsX, fromAbsY, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
        Thread.Sleep(6);
        SendMouse(0, 0, MOUSEEVENTF_LEFTDOWN, 0);
        Thread.Sleep(8);
        int steps = 5;
        for (int i = 1; i <= steps; i++) {
            double t = (double)i / steps;
            int ix = (int)Math.Round(fromAbsX + (toAbsX - fromAbsX) * t);
            int iy = (int)Math.Round(fromAbsY + (toAbsY - fromAbsY) * t);
            SendMouse(ix, iy, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
            Thread.Sleep(3);
        }
        Thread.Sleep(6);
        SendMouse(0, 0, MOUSEEVENTF_LEFTUP, 0);
    }

    public static void Scroll(int delta, int targetAbsX, int targetAbsY, bool hasTarget) {
        InitFastMode();
        if (hasTarget) {
            SendMouse(targetAbsX, targetAbsY, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0);
            Thread.Sleep(5);
        }
        uint wheelData = unchecked((uint)(delta * 120));
        SendMouse(0, 0, MOUSEEVENTF_WHEEL, wheelData);
    }

    static bool TryOpenClipboard() {
        for (int attempt = 0; attempt < 6; attempt++) {
            if (OpenClipboard(IntPtr.Zero)) return true;
            Thread.Sleep(8);
        }
        return false;
    }

    static bool SetClipboardUnicode(string text) {
        if (!TryOpenClipboard()) return false;
        try {
            EmptyClipboard();
            string payload = text ?? "";
            int bytes = (payload.Length + 1) * 2;
            IntPtr hGlobal = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)bytes);
            if (hGlobal == IntPtr.Zero) return false;
            IntPtr ptr = GlobalLock(hGlobal);
            if (ptr == IntPtr.Zero) {
                GlobalFree(hGlobal);
                return false;
            }
            try {
                if (payload.Length > 0) {
                    Marshal.Copy(payload.ToCharArray(), 0, ptr, payload.Length);
                }
                Marshal.WriteInt16(ptr, payload.Length * 2, 0);
            } finally {
                GlobalUnlock(hGlobal);
            }
            if (SetClipboardData(CF_UNICODETEXT, hGlobal) == IntPtr.Zero) {
                GlobalFree(hGlobal);
                return false;
            }
            return true;
        } finally {
            CloseClipboard();
        }
    }

    static bool TryReadClipboardUnicode(out string prevText) {
        prevText = null;
        if (!IsClipboardFormatAvailable(CF_UNICODETEXT)) return false;
        if (!TryOpenClipboard()) return false;
        try {
            IntPtr handle = GetClipboardData(CF_UNICODETEXT);
            if (handle == IntPtr.Zero) return false;
            IntPtr ptr = GlobalLock(handle);
            if (ptr == IntPtr.Zero) return false;
            try {
                prevText = Marshal.PtrToStringUni(ptr);
                return prevText != null;
            } finally {
                GlobalUnlock(handle);
            }
        } finally {
            CloseClipboard();
        }
    }

    static bool ContainsSurrogatePair(string text) {
        if (string.IsNullOrEmpty(text)) return false;
        for (int i = 0; i < text.Length; i++) {
            if (char.IsSurrogate(text[i])) return true;
        }
        return false;
    }

    public static bool PasteUnicode(string text, bool pressEnter, bool clearFirst) {
        if (clearFirst) {
            Shortcut(new int[] { 0x11, 0x41 });
            Thread.Sleep(10);
            Shortcut(new int[] { 0x08 });
            Thread.Sleep(12);
        }
        if (!string.IsNullOrEmpty(text)) {
            int myGen = Interlocked.Increment(ref pasteRestoreGen);
            string previousClip;
            bool hadPrevious = TryReadClipboardUnicode(out previousClip);
            if (!SetClipboardUnicode(text)) {
                return false;
            }
            Thread.Sleep(10);
            Shortcut(new int[] { 0x11, 0x56 }); // Ctrl+V
            // Wait safely for web/Electron app to process WM_PASTE before Enter or returning
            Thread.Sleep(pressEnter ? 68 : 36);
            if (hadPrevious) {
                string clipToRestore = previousClip;
                ThreadPool.QueueUserWorkItem(_ => {
                    Thread.Sleep(160);
                    if (Volatile.Read(ref pasteRestoreGen) == myGen) {
                        try { SetClipboardUnicode(clipToRestore); } catch {}
                    }
                });
            }
        }
        if (pressEnter) {
            Thread.Sleep(14);
            Shortcut(new int[] { 0x0D });
        }
        return true;
    }

    public static void TypeUnicode(string text, bool pressEnter, bool clearFirst, bool useClipboard) {
        InitFastMode();
        if ((useClipboard || ContainsSurrogatePair(text) || (!string.IsNullOrEmpty(text) && (text.Length >= 8 || text.Contains("\n")))) && !string.IsNullOrEmpty(text)) {
            if (PasteUnicode(text, pressEnter, clearFirst)) {
                return;
            }
        }
        if (clearFirst) {
            Shortcut(new int[] { 0x11, 0x41 });
            Thread.Sleep(12);
            Shortcut(new int[] { 0x08 });
            Thread.Sleep(15);
        }
        if (!string.IsNullOrEmpty(text)) {
            // Batch all short-text Unicode keystrokes into a single atomic Win32 SendInput call!
            var inputs = new List<INPUT>(text.Length * 2);
            for (int i = 0; i < text.Length; i++) {
                char ch = text[i];
                if (ch == '\r') continue;
                if (ch == '\n') {
                    if (inputs.Count > 0) {
                        SendInput((uint)inputs.Count, inputs.ToArray(), INPUT_SIZE);
                        inputs.Clear();
                    }
                    Shortcut(new int[] { 0x10, 0x0D });
                    Thread.Sleep(6);
                    continue;
                }
                if (i + 1 < text.Length && char.IsHighSurrogate(ch) && char.IsLowSurrogate(text[i + 1])) {
                    char low = text[i + 1];
                    INPUT hDown = new INPUT(); hDown.type = INPUT_KEYBOARD; hDown.u.ki.wScan = (ushort)ch; hDown.u.ki.dwFlags = KEYEVENTF_UNICODE;
                    INPUT lDown = new INPUT(); lDown.type = INPUT_KEYBOARD; lDown.u.ki.wScan = (ushort)low; lDown.u.ki.dwFlags = KEYEVENTF_UNICODE;
                    INPUT hUp = new INPUT(); hUp.type = INPUT_KEYBOARD; hUp.u.ki.wScan = (ushort)ch; hUp.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
                    INPUT lUp = new INPUT(); lUp.type = INPUT_KEYBOARD; lUp.u.ki.wScan = (ushort)low; lUp.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
                    inputs.Add(hDown); inputs.Add(lDown); inputs.Add(hUp); inputs.Add(lUp);
                    i++;
                    continue;
                }
                INPUT down = new INPUT();
                down.type = INPUT_KEYBOARD;
                down.u.ki.wVk = 0;
                down.u.ki.wScan = (ushort)ch;
                down.u.ki.dwFlags = KEYEVENTF_UNICODE;

                INPUT up = new INPUT();
                up.type = INPUT_KEYBOARD;
                up.u.ki.wVk = 0;
                up.u.ki.wScan = (ushort)ch;
                up.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;

                inputs.Add(down);
                inputs.Add(up);
            }
            if (inputs.Count > 0) {
                SendInput((uint)inputs.Count, inputs.ToArray(), INPUT_SIZE);
                Thread.Sleep(6);
            }
        }
        if (pressEnter) {
            Thread.Sleep(18);
            Shortcut(new int[] { 0x0D });
        }
    }

    public static void ClickAndTypeAbs(int targetAbsX, int targetAbsY, int clicks, string text, bool clearFirst, bool pressEnter, bool useClipboard) {
        ClickAbs(targetAbsX, targetAbsY, "left", clicks, true);
        Thread.Sleep(24);
        TypeUnicode(text, pressEnter, clearFirst, useClipboard);
    }

    public static void Shortcut(int[] vks) {
        if (vks == null || vks.Length == 0) return;
        InitFastMode();
        INPUT[] downs = new INPUT[vks.Length];
        for (int i = 0; i < vks.Length; i++) {
            downs[i].type = INPUT_KEYBOARD;
            downs[i].u.ki.wVk = (ushort)vks[i];
            downs[i].u.ki.dwFlags = 0;
        }
        SendInput((uint)downs.Length, downs, INPUT_SIZE);
        Thread.Sleep(10);
        INPUT[] ups = new INPUT[vks.Length];
        for (int i = 0; i < vks.Length; i++) {
            ups[i].type = INPUT_KEYBOARD;
            ups[i].u.ki.wVk = (ushort)vks[vks.Length - 1 - i];
            ups[i].u.ki.dwFlags = KEYEVENTF_KEYUP;
        }
        SendInput((uint)ups.Length, ups, INPUT_SIZE);
    }

    public static void PressMediaKey(int vk) {
        Shortcut(new int[] { vk });
    }

    public static void ReleaseModifiers() {
        int[] mods = new int[] { 0x10, 0xA0, 0xA1, 0x11, 0xA2, 0xA3, 0x12, 0xA4, 0xA5, 0x5B, 0x5C };
        INPUT[] ups = new INPUT[mods.Length];
        for (int i = 0; i < mods.Length; i++) {
            ups[i].type = INPUT_KEYBOARD;
            ups[i].u.ki.wVk = (ushort)mods[i];
            ups[i].u.ki.dwFlags = KEYEVENTF_KEYUP;
        }
        SendInput((uint)ups.Length, ups, INPUT_SIZE);
    }

    static byte[] ComputeFingerprint48(Bitmap bmp) {
        int g = 48;
        int w = bmp.Width;
        int h = bmp.Height;
        byte[] fp = new byte[g * g * 3];
        BitmapData bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try {
            int stride = Math.Abs(bd.Stride);
            byte[] rowBuf = new byte[stride];
            int pos = 0;
            for (int gy = 0; gy < g; gy++) {
                int py = Math.Min(h - 1, (int)(((gy + 0.5) / g) * h));
                IntPtr rowPtr = IntPtr.Add(bd.Scan0, py * bd.Stride);
                Marshal.Copy(rowPtr, rowBuf, 0, stride);
                for (int gx = 0; gx < g; gx++) {
                    int px = Math.Min(w - 1, (int)(((gx + 0.5) / g) * w));
                    int idx = px * 4;
                    fp[pos++] = rowBuf[idx + 2]; // R
                    fp[pos++] = rowBuf[idx + 1]; // G
                    fp[pos++] = rowBuf[idx];     // B
                }
            }
        } finally {
            bmp.UnlockBits(bd);
        }
        return fp;
    }

    static void DrawGridAndMarkers(Graphics g, int width, int height, bool drawGrid, int left, int top, int right, int bottom, int curX, int curY, bool hasCursor, int lcX, int lcY, bool hasLastClick) {
        int spanX = Math.Max(1, right - left);
        int spanY = Math.Max(1, bottom - top);
        Func<double, float> toPxX = nx => (float)(((nx - left) / spanX) * (width - 1));
        Func<double, float> toPxY = ny => (float)(((ny - top) / spanY) * (height - 1));

        if (drawGrid) {
            int step = (spanX <= 450 || spanY <= 450) ? 50 : 100;
            float fontSize = width >= 1400 ? 11f : 8.5f;
            using (var penCyan = new Pen(Color.FromArgb(95, 0, 225, 255), 1f))
            using (var penDark = new Pen(Color.FromArgb(85, 12, 32, 56), 1f))
            using (var bgBrush = new SolidBrush(Color.FromArgb(200, 8, 16, 28)))
            using (var fgBrush = new SolidBrush(Color.FromArgb(255, 110, 245, 255)))
            using (var font = new Font("Consolas", fontSize, FontStyle.Bold, GraphicsUnit.Pixel)) {
                penCyan.DashPattern = new float[] { 6f, 18f };
                penDark.DashPattern = new float[] { 6f, 18f };
                penDark.DashOffset = 6f;

                int firstX = (int)(Math.Ceiling((double)left / step) * step);
                for (int nx = firstX; nx < right; nx += step) {
                    if (nx <= left + 8 || nx >= right - 8) continue;
                    float px = toPxX(nx);
                    g.DrawLine(penCyan, px, 0, px, height - 1);
                    g.DrawLine(penDark, px, 0, px, height - 1);
                    string lbl = nx.ToString();
                    SizeF sz = g.MeasureString(lbl, font);
                    float bw = sz.Width + 4f;
                    float bh = sz.Height + 1f;
                    float bx = Math.Max(1f, Math.Min(width - bw - 1f, px - bw / 2f));
                    g.FillRectangle(bgBrush, bx, 2f, bw, bh);
                    g.DrawString(lbl, font, fgBrush, bx + 2f, 2f);
                    g.FillRectangle(bgBrush, bx, height - bh - 2f, bw, bh);
                    g.DrawString(lbl, font, fgBrush, bx + 2f, height - bh - 2f);
                }

                int firstY = (int)(Math.Ceiling((double)top / step) * step);
                for (int ny = firstY; ny < bottom; ny += step) {
                    if (ny <= top + 8 || ny >= bottom - 8) continue;
                    float py = toPxY(ny);
                    g.DrawLine(penCyan, 0, py, width - 1, py);
                    g.DrawLine(penDark, 0, py, width - 1, py);
                    string lbl = ny.ToString();
                    SizeF sz = g.MeasureString(lbl, font);
                    float bw = sz.Width + 4f;
                    float bh = sz.Height + 1f;
                    float by = Math.Max(1f, Math.Min(height - bh - 1f, py - bh / 2f));
                    g.FillRectangle(bgBrush, 2f, by, bw, bh);
                    g.DrawString(lbl, font, fgBrush, 4f, by);
                    g.FillRectangle(bgBrush, width - bw - 2f, by, bw, bh);
                    g.DrawString(lbl, font, fgBrush, width - bw, by);
                }
            }
        }

        if (hasLastClick && lcX >= left && lcX <= right && lcY >= top && lcY <= bottom) {
            float px = toPxX(lcX);
            float py = toPxY(lcY);
            float r = width >= 1400 ? 18f : 13f;
            float arm = r * 0.65f;
            using (var halo = new Pen(Color.FromArgb(180, 0, 0, 0), 3.5f))
            using (var pen = new Pen(Color.FromArgb(245, 255, 85, 30), 2.2f)) {
                g.DrawEllipse(halo, px - r, py - r, r * 2, r * 2);
                g.DrawEllipse(pen, px - r, py - r, r * 2, r * 2);
                g.DrawLine(pen, px - arm, py - arm, px + arm, py + arm);
                g.DrawLine(pen, px - arm, py + arm, px + arm, py - arm);
            }
        }

        if (hasCursor && curX >= left && curX <= right && curY >= top && curY <= bottom) {
            float px = toPxX(curX);
            float py = toPxY(curY);
            float r = width >= 1400 ? 15f : 11f;
            float arm = r * 1.35f;
            using (var halo = new Pen(Color.FromArgb(180, 0, 0, 0), 3.5f))
            using (var pen = new Pen(Color.FromArgb(245, 0, 255, 220), 2.0f)) {
                g.DrawEllipse(halo, px - r, py - r, r * 2, r * 2);
                g.DrawEllipse(pen, px - r, py - r, r * 2, r * 2);
                g.DrawLine(pen, px - arm, py, px - 4, py);
                g.DrawLine(pen, px + 4, py, px + arm, py);
                g.DrawLine(pen, px, py - arm, px, py - 4);
                g.DrawLine(pen, px, py + 4, px, py + arm);
            }
        }
    }

    public static object[] CaptureScreenFast(
        int maxW, int maxH, long quality, bool annotateGrid,
        int curX, int curY, bool hasCursor,
        int lcX, int lcY, bool hasLastClick,
        bool hasCrop, int cropX, int cropY, int cropBoxW, int cropBoxH
    ) {
        InitFastMode();
        int sw = Math.Max(1, GetSystemMetrics(0));
        int sh = Math.Max(1, GetSystemMetrics(1));

        using (var full = new Bitmap(sw, sh, PixelFormat.Format32bppArgb))
        using (var gFull = Graphics.FromImage(full)) {
            gFull.CopyFromScreen(0, 0, 0, 0, new Size(sw, sh), CopyPixelOperation.SourceCopy);
            byte[] fpBytes = ComputeFingerprint48(full);

            int regLeft = 0, regTop = 0, regRight = 1000, regBottom = 1000;
            Rectangle srcRect = new Rectangle(0, 0, sw, sh);
            int outW, outH;

            if (hasCrop) {
                int bw = Math.Max(120, Math.Min(800, cropBoxW > 0 ? cropBoxW : 360));
                int bh = Math.Max(120, Math.Min(800, cropBoxH > 0 ? cropBoxH : 360));
                int cx = Math.Max(0, Math.Min(1000, cropX));
                int cy = Math.Max(0, Math.Min(1000, cropY));
                int l = Math.Max(0, Math.Min(1000 - bw, cx - bw / 2));
                int t = Math.Max(0, Math.Min(1000 - bh, cy - bh / 2));
                int r = Math.Max(l + 100, Math.Min(1000, l + bw));
                int b = Math.Max(t + 100, Math.Min(1000, t + bh));
                l = Math.Max(0, r - bw);
                t = Math.Max(0, b - bh);

                int px0 = Math.Max(0, Math.Min(sw - 2, (int)Math.Floor((l / 1000.0) * sw)));
                int py0 = Math.Max(0, Math.Min(sh - 2, (int)Math.Floor((t / 1000.0) * sh)));
                int px1 = Math.Max(px0 + 2, Math.Min(sw, (int)Math.Ceiling((r / 1000.0) * sw)));
                int py1 = Math.Max(py0 + 2, Math.Min(sh, (int)Math.Ceiling((b / 1000.0) * sh)));

                srcRect = new Rectangle(px0, py0, px1 - px0, py1 - py0);
                regLeft = (int)Math.Round(((double)px0 / sw) * 1000.0);
                regTop = (int)Math.Round(((double)py0 / sh) * 1000.0);
                regRight = (int)Math.Round(((double)px1 / sw) * 1000.0);
                regBottom = (int)Math.Round(((double)py1 / sh) * 1000.0);

                outW = srcRect.Width;
                outH = srcRect.Height;
                double cropRatio = Math.Min(1.0, Math.Min(1600.0 / Math.Max(1, outW), 900.0 / Math.Max(1, outH)));
                if (cropRatio < 1.0) {
                    outW = Math.Max(320, (int)Math.Round(outW * cropRatio));
                    outH = Math.Max(180, (int)Math.Round(outH * cropRatio));
                }
            } else {
                double ratio = Math.Min(1.0, Math.Min((double)maxW / sw, (double)maxH / sh));
                outW = Math.Max(320, (int)Math.Round(sw * ratio));
                outH = Math.Max(180, (int)Math.Round(sh * ratio));
            }

            using (var outBmp = new Bitmap(outW, outH, PixelFormat.Format24bppRgb))
            using (var gOut = Graphics.FromImage(outBmp)) {
                gOut.InterpolationMode = InterpolationMode.Bilinear;
                gOut.CompositingQuality = CompositingQuality.HighSpeed;
                gOut.DrawImage(full, new Rectangle(0, 0, outW, outH), srcRect, GraphicsUnit.Pixel);

                if (annotateGrid || hasCursor || hasLastClick || hasCrop) {
                    DrawGridAndMarkers(gOut, outW, outH, annotateGrid || hasCrop, regLeft, regTop, regRight, regBottom, curX, curY, hasCursor, lcX, lcY, hasLastClick);
                }

                using (var ms = new MemoryStream())
                using (var ep = new EncoderParameters(1)) {
                    ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, Math.Max(40L, Math.Min(96L, quality)));
                    outBmp.Save(ms, GetJpegCodec(), ep);
                    return new object[] {
                        Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length),
                        outW, outH, sw, sh,
                        Convert.ToBase64String(fpBytes),
                        regLeft, regTop, regRight, regBottom
                    };
                }
            }
        }
    }
}
"@

function Invoke-GuiOp($opObj) {
    $op = $opObj.op
    if ($op -eq 'move') {
        [JarvisGuiDriver]::MoveAbs([int]$opObj.absX, [int]$opObj.absY, [bool]$opObj.smooth)
    }
    elseif ($op -eq 'click') {
        [JarvisGuiDriver]::ClickAbs([int]$opObj.absX, [int]$opObj.absY, [string]$opObj.button, [int]$opObj.clicks, [bool]$opObj.hasTarget)
    }
    elseif ($op -eq 'click_and_type') {
        [JarvisGuiDriver]::ClickAndTypeAbs([int]$opObj.absX, [int]$opObj.absY, [int]$opObj.clicks, [string]$opObj.text, [bool]$opObj.clearFirst, [bool]$opObj.pressEnter, [bool]$opObj.useClipboard)
    }
    elseif ($op -eq 'drag') {
        [JarvisGuiDriver]::DragAbs([int]$opObj.fromAbsX, [int]$opObj.fromAbsY, [int]$opObj.toAbsX, [int]$opObj.toAbsY)
    }
    elseif ($op -eq 'scroll') {
        [JarvisGuiDriver]::Scroll([int]$opObj.delta, [int]$opObj.absX, [int]$opObj.absY, [bool]$opObj.hasTarget)
    }
    elseif ($op -eq 'type') {
        [JarvisGuiDriver]::TypeUnicode([string]$opObj.text, [bool]$opObj.pressEnter, [bool]$opObj.clearFirst, [bool]$opObj.useClipboard)
    }
    elseif ($op -eq 'shortcut') {
        [int[]]$vks = @($opObj.vks)
        [JarvisGuiDriver]::Shortcut($vks)
    }
    elseif ($op -eq 'sleep') {
        $ms = [Math]::Max(5, [Math]::Min(1500, [int]$opObj.ms))
        [System.Threading.Thread]::Sleep($ms)
    }
    else {
        throw "Unknown batch op: $op"
    }
}

[JarvisGuiDriver]::InitFastMode()
Write-Output '{"ready":true}'

try {
    while ($true) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line) { break }
        $trimmed = $line.Trim()
        if ($trimmed -eq '') { continue }
        $id = 0
        try {
            $req = $trimmed | ConvertFrom-Json
            $id = $req.id
            $op = $req.op
            if ($op -eq 'exit') {
                Write-Output (@{ id = $id; ok = $true } | ConvertTo-Json -Compress)
                break
            }
            elseif ($op -eq 'get_cursor') {
                $d = [JarvisGuiDriver]::GetScreenAndCursor()
                $res = @{ pixelX = $d[0]; pixelY = $d[1]; screenWidth = $d[2]; screenHeight = $d[3] }
                Write-Output (@{ id = $id; ok = $true; data = $res } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'get_foreground') {
                $f = [JarvisGuiDriver]::GetForegroundInfo()
                $res = @{
                    title = [string]$f[0]
                    processName = [string]$f[1]
                    pid = [int]$f[2]
                    left = [int]$f[3]
                    top = [int]$f[4]
                    right = [int]$f[5]
                    bottom = [int]$f[6]
                    screenWidth = [int]$f[7]
                    screenHeight = [int]$f[8]
                }
                Write-Output (@{ id = $id; ok = $true; data = $res } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'list_windows') {
                $wins = [JarvisGuiDriver]::ListVisibleWindows()
                $mapped = @()
                foreach ($w in $wins) {
                    $mapped += @{ ProcessName = [string]$w[0]; Id = [int]$w[1]; MainWindowTitle = [string]$w[2] }
                }
                Write-Output (@{ id = $id; ok = $true; data = @{ windows = $mapped } } | ConvertTo-Json -Compress -Depth 4)
            }
            elseif ($op -eq 'get_state') {
                $d = [JarvisGuiDriver]::GetScreenAndCursor()
                $f = [JarvisGuiDriver]::GetForegroundInfo()
                $wins = [JarvisGuiDriver]::ListVisibleWindows()
                $mapped = @()
                foreach ($w in $wins) {
                    $mapped += @{ ProcessName = [string]$w[0]; Id = [int]$w[1]; MainWindowTitle = [string]$w[2] }
                }
                $res = @{
                    cursor = @{ pixelX = $d[0]; pixelY = $d[1]; screenWidth = $d[2]; screenHeight = $d[3] }
                    foreground = @{
                        title = [string]$f[0]
                        processName = [string]$f[1]
                        pid = [int]$f[2]
                        left = [int]$f[3]
                        top = [int]$f[4]
                        right = [int]$f[5]
                        bottom = [int]$f[6]
                        screenWidth = [int]$f[7]
                        screenHeight = [int]$f[8]
                    }
                    windows = $mapped
                }
                Write-Output (@{ id = $id; ok = $true; data = $res } | ConvertTo-Json -Compress -Depth 5)
            }
            elseif ($op -eq 'manage_window') {
                $r = [JarvisGuiDriver]::ManageWindowByQuery([string]$req.action, [string]$req.titleQuery)
                $res = @{ ProcessName = [string]$r[0]; MainWindowTitle = [string]$r[1]; Action = [string]$r[2] }
                Write-Output (@{ id = $id; ok = $true; data = $res } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'volume') {
                $v = [JarvisGuiDriver]::ControlVolumeFast([string]$req.action, [int]$req.level)
                $res = @{ volume = [int]$v[0]; muted = [bool]$v[1] }
                Write-Output (@{ id = $id; ok = $true; data = $res } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'media_key') {
                [JarvisGuiDriver]::PressMediaKey([int]$req.vk)
                Write-Output (@{ id = $id; ok = $true; data = @{ success = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'batch') {
                $opsList = @($req.ops)
                $delayMs = if ($null -ne $req.interDelayMs) { [Math]::Max(0, [Math]::Min(500, [int]$req.interDelayMs)) } else { 25 }
                for ($bi = 0; $bi -lt $opsList.Count; $bi++) {
                    Invoke-GuiOp $opsList[$bi]
                    if ($bi -lt ($opsList.Count - 1) -and $delayMs -gt 0) {
                        [System.Threading.Thread]::Sleep($delayMs)
                    }
                }
                Write-Output (@{ id = $id; ok = $true; data = @{ executed = $opsList.Count } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'move') {
                [JarvisGuiDriver]::MoveAbs([int]$req.absX, [int]$req.absY, [bool]$req.smooth)
                Write-Output (@{ id = $id; ok = $true; data = @{ moved = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'click') {
                [JarvisGuiDriver]::ClickAbs([int]$req.absX, [int]$req.absY, [string]$req.button, [int]$req.clicks, [bool]$req.hasTarget)
                Write-Output (@{ id = $id; ok = $true; data = @{ clicked = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'click_and_type') {
                [JarvisGuiDriver]::ClickAndTypeAbs([int]$req.absX, [int]$req.absY, [int]$req.clicks, [string]$req.text, [bool]$req.clearFirst, [bool]$req.pressEnter, [bool]$req.useClipboard)
                Write-Output (@{ id = $id; ok = $true; data = @{ clickedAndTyped = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'drag') {
                [JarvisGuiDriver]::DragAbs([int]$req.fromAbsX, [int]$req.fromAbsY, [int]$req.toAbsX, [int]$req.toAbsY)
                Write-Output (@{ id = $id; ok = $true; data = @{ dragged = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'scroll') {
                [JarvisGuiDriver]::Scroll([int]$req.delta, [int]$req.absX, [int]$req.absY, [bool]$req.hasTarget)
                Write-Output (@{ id = $id; ok = $true; data = @{ scrolled = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'type') {
                [JarvisGuiDriver]::TypeUnicode([string]$req.text, [bool]$req.pressEnter, [bool]$req.clearFirst, [bool]$req.useClipboard)
                Write-Output (@{ id = $id; ok = $true; data = @{ typed = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'shortcut') {
                [int[]]$vks = @($req.vks)
                [JarvisGuiDriver]::Shortcut($vks)
                Write-Output (@{ id = $id; ok = $true; data = @{ shortcut = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'release_modifiers') {
                [JarvisGuiDriver]::ReleaseModifiers()
                Write-Output (@{ id = $id; ok = $true; data = @{ released = $true } } | ConvertTo-Json -Compress)
            }
            elseif ($op -eq 'capture_screen' -or $op -eq 'capture_and_state') {
                $maxW = if ($null -ne $req.width) { [int]$req.width } else { 1152 }
                $maxH = if ($null -ne $req.height) { [int]$req.height } else { 648 }
                $qual = if ($null -ne $req.quality) { [long]$req.quality } else { 74 }
                $annGrid = [bool]$req.annotateGrid

                $hasCur = [bool]$req.hasCursor
                $curX = if ($hasCur) { [int]$req.cursorX } else { 0 }
                $curY = if ($hasCur) { [int]$req.cursorY } else { 0 }
                $hasLc = [bool]$req.hasLastClick
                $lcX = if ($hasLc) { [int]$req.lastClickX } else { 0 }
                $lcY = if ($hasLc) { [int]$req.lastClickY } else { 0 }
                $hasCrop = [bool]$req.hasCrop
                $cropX = if ($hasCrop) { [int]$req.cropX } else { 500 }
                $cropY = if ($hasCrop) { [int]$req.cropY } else { 500 }
                $cropBW = if ($hasCrop) { [int]$req.cropBoxW } else { 360 }
                $cropBH = if ($hasCrop) { [int]$req.cropBoxH } else { 360 }

                $stateObj = $null
                if ($op -eq 'capture_and_state') {
                    $d = [JarvisGuiDriver]::GetScreenAndCursor()
                    $f = [JarvisGuiDriver]::GetForegroundInfo()
                    $wins = [JarvisGuiDriver]::ListVisibleWindows()
                    $mapped = @()
                    foreach ($w in $wins) {
                        $mapped += @{ ProcessName = [string]$w[0]; Id = [int]$w[1]; MainWindowTitle = [string]$w[2] }
                    }
                    $curX = [int][Math]::Round(([double]$d[0] / [Math]::Max(1, $d[2])) * 1000.0)
                    $curY = [int][Math]::Round(([double]$d[1] / [Math]::Max(1, $d[3])) * 1000.0)
                    $hasCur = $true
                    $stateObj = @{
                        cursor = @{ pixelX = $d[0]; pixelY = $d[1]; screenWidth = $d[2]; screenHeight = $d[3] }
                        foreground = @{
                            title = [string]$f[0]
                            processName = [string]$f[1]
                            pid = [int]$f[2]
                            left = [int]$f[3]
                            top = [int]$f[4]
                            right = [int]$f[5]
                            bottom = [int]$f[6]
                            screenWidth = [int]$f[7]
                            screenHeight = [int]$f[8]
                        }
                        windows = $mapped
                    }
                }

                $cap = [JarvisGuiDriver]::CaptureScreenFast($maxW, $maxH, $qual, $annGrid, $curX, $curY, $hasCur, $lcX, $lcY, $hasLc, $hasCrop, $cropX, $cropY, $cropBW, $cropBH)
                $shotObj = @{
                    base64 = [string]$cap[0]
                    mimeType = 'image/jpeg'
                    width = [int]$cap[1]
                    height = [int]$cap[2]
                    rawWidth = [int]$cap[3]
                    rawHeight = [int]$cap[4]
                    diffFingerprintBase64 = [string]$cap[5]
                    regionBounds = @{
                        left = [int]$cap[6]
                        top = [int]$cap[7]
                        right = [int]$cap[8]
                        bottom = [int]$cap[9]
                    }
                    annotated = ($annGrid -or $hasCur -or $hasLc -or $hasCrop)
                }
                if ($op -eq 'capture_and_state') {
                    Write-Output (@{ id = $id; ok = $true; data = @{ state = $stateObj; screenshot = $shotObj } } | ConvertTo-Json -Compress -Depth 6)
                } else {
                    Write-Output (@{ id = $id; ok = $true; data = $shotObj } | ConvertTo-Json -Compress -Depth 5)
                }
            }
            else {
                Write-Output (@{ id = $id; ok = $false; error = "Unknown op: $op" } | ConvertTo-Json -Compress)
            }
        } catch {
            $errMsg = $_.Exception.Message
            Write-Output (@{ id = $id; ok = $false; error = $errMsg } | ConvertTo-Json -Compress)
        }
    }
} finally {
    [JarvisGuiDriver]::ShutdownFastMode()
}
