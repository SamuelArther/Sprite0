// Sprite0/win: our own window, graphics, sound and controller layer, talking straight to Windows.
// No SDL, no browser. Everything here is built into every Windows PC:
//   user32  - the window + keyboard
//   gdi32   - drawing the picture (StretchDIBits scales our 256x240 frame up)
//   winmm   - sound out (waveOut)
//   xinput  - Xbox controllers
//   kernel32 - sleeping between frames
// koffi is the bridge that lets JavaScript call these C functions.
import koffi from "koffi";

const user32 = koffi.load("user32.dll");
const gdi32 = koffi.load("gdi32.dll");
const winmm = koffi.load("winmm.dll");
const dwmapi = koffi.load("dwmapi.dll");
const kernel32 = koffi.load("kernel32.dll");
let xinput = null;
for (const name of ["xinput1_4.dll", "xinput9_1_0.dll", "xinput1_3.dll"]) { try { xinput = koffi.load(name); break; } catch {} }

// ---------- function signatures ----------
const WndProc = koffi.proto("intptr __stdcall Sprite0WndProc(void *hwnd, uint32 msg, uintptr wParam, intptr lParam)");
const WNDCLASSEXW = koffi.struct("S0_WNDCLASSEXW", {
  cbSize: "uint32", style: "uint32", lpfnWndProc: koffi.pointer(WndProc), cbClsExtra: "int", cbWndExtra: "int",
  hInstance: "void *", hIcon: "void *", hCursor: "void *", hbrBackground: "void *",
  lpszMenuName: "str16", lpszClassName: "str16", hIconSm: "void *",
});
const W = {
  GetModuleHandleW: kernel32.func("void * __stdcall GetModuleHandleW(str16 name)"),
  Sleep: kernel32.func("void __stdcall Sleep(uint32 ms)"),
  RegisterClassExW: user32.func("uint16 __stdcall RegisterClassExW(const S0_WNDCLASSEXW *wc)"),
  CreateWindowExW: user32.func("void * __stdcall CreateWindowExW(uint32 ex, str16 cls, str16 title, uint32 style, int x, int y, int w, int h, void *parent, void *menu, void *inst, void *param)"),
  DefWindowProcW: user32.func("intptr __stdcall DefWindowProcW(void *hwnd, uint32 msg, uintptr wParam, intptr lParam)"),
  PeekMessageW: user32.func("int __stdcall PeekMessageW(void *msg, void *hwnd, uint32 min, uint32 max, uint32 remove)"),
  TranslateMessage: user32.func("int __stdcall TranslateMessage(void *msg)"),
  DispatchMessageW: user32.func("intptr __stdcall DispatchMessageW(void *msg)"),
  ShowWindow: user32.func("int __stdcall ShowWindow(void *hwnd, int cmd)"),
  DestroyWindow: user32.func("int __stdcall DestroyWindow(void *hwnd)"),
  SetWindowTextW: user32.func("int __stdcall SetWindowTextW(void *hwnd, str16 text)"),
  GetClientRect: user32.func("int __stdcall GetClientRect(void *hwnd, void *rect)"),
  AdjustWindowRectEx: user32.func("int __stdcall AdjustWindowRectEx(void *rect, uint32 style, int menu, uint32 ex)"),
  LoadCursorW: user32.func("void * __stdcall LoadCursorW(void *inst, uintptr id)"),
  GetDC: user32.func("void * __stdcall GetDC(void *hwnd)"),
  ReleaseDC: user32.func("int __stdcall ReleaseDC(void *hwnd, void *dc)"),
  GetAsyncKeyState: user32.func("int16 __stdcall GetAsyncKeyState(int vk)"),
  GetForegroundWindow: user32.func("void * __stdcall GetForegroundWindow()"),
  SetProcessDpiAwarenessContext: user32.func("int __stdcall SetProcessDpiAwarenessContext(intptr ctx)"),
  GetDpiForWindow: user32.func("uint32 __stdcall GetDpiForWindow(void *hwnd)"),
  GetWindowLongPtrW: user32.func("intptr __stdcall GetWindowLongPtrW(void *hwnd, int index)"),
  SetWindowLongPtrW: user32.func("intptr __stdcall SetWindowLongPtrW(void *hwnd, int index, intptr value)"),
  SetWindowPos: user32.func("int __stdcall SetWindowPos(void *hwnd, void *after, int x, int y, int w, int h, uint32 flags)"),
  GetWindowRect: user32.func("int __stdcall GetWindowRect(void *hwnd, void *rect)"),
  MonitorFromWindow: user32.func("void * __stdcall MonitorFromWindow(void *hwnd, uint32 flags)"),
  GetMonitorInfoW: user32.func("int __stdcall GetMonitorInfoW(void *mon, void *info)"),
  GetSystemMetrics: user32.func("int __stdcall GetSystemMetrics(int index)"),
  SendMessageW: user32.func("intptr __stdcall SendMessageW(void *hwnd, uint32 msg, uintptr wParam, intptr lParam)"),
  CreateIconIndirect: user32.func("void * __stdcall CreateIconIndirect(void *info)"),
  CreateBitmap: gdi32.func("void * __stdcall CreateBitmap(int w, int h, uint32 planes, uint32 bits, void *data)"),
  StretchDIBits: gdi32.func("int __stdcall StretchDIBits(void *dc, int x, int y, int w, int h, int sx, int sy, int sw, int sh, void *bits, void *info, uint32 usage, uint32 rop)"),
  SetStretchBltMode: gdi32.func("int __stdcall SetStretchBltMode(void *dc, int mode)"),
  PatBlt: gdi32.func("int __stdcall PatBlt(void *dc, int x, int y, int w, int h, uint32 rop)"),
  DwmFlush: dwmapi.func("int32 __stdcall DwmFlush()"),
  GetCursorPos: user32.func("int __stdcall GetCursorPos(void *point)"),
  ScreenToClient: user32.func("int __stdcall ScreenToClient(void *hwnd, void *point)"),
  ShowCursor: user32.func("int __stdcall ShowCursor(int show)"),
  timeBeginPeriod: winmm.func("uint32 __stdcall timeBeginPeriod(uint32 ms)"),
  waveOutOpen: winmm.func("uint32 __stdcall waveOutOpen(_Out_ void **hwo, uint32 dev, void *fmt, uintptr cb, uintptr inst, uint32 flags)"),
  waveOutPrepareHeader: winmm.func("uint32 __stdcall waveOutPrepareHeader(void *hwo, void *hdr, uint32 size)"),
  waveOutUnprepareHeader: winmm.func("uint32 __stdcall waveOutUnprepareHeader(void *hwo, void *hdr, uint32 size)"),
  waveOutWrite: winmm.func("uint32 __stdcall waveOutWrite(void *hwo, void *hdr, uint32 size)"),
  waveOutReset: winmm.func("uint32 __stdcall waveOutReset(void *hwo)"),
  waveOutClose: winmm.func("uint32 __stdcall waveOutClose(void *hwo)"),
  XInputGetState: xinput ? xinput.func("uint32 __stdcall XInputGetState(uint32 index, void *state)") : null,
};

// ---------- constants ----------
const WM_DESTROY = 0x02, WM_CLOSE = 0x10, WM_ERASEBKGND = 0x14, WM_KEYDOWN = 0x100, WM_SYSKEYDOWN = 0x104;
const WS_OVERLAPPEDWINDOW = 0x00cf0000, WS_VISIBLE = 0x10000000, WS_POPUP = 0x80000000;
const CW_USEDEFAULT = 0x80000000 | 0;
export const VK = { ENTER: 0x0d, ESC: 0x1b, LEFT: 0x25, UP: 0x26, RIGHT: 0x27, DOWN: 0x28, X: 0x58, Z: 0x5a, F2: 0x71, F3: 0x72, F11: 0x7a, RSHIFT: 0xa1 };
export const XI = { UP: 0x1, DOWN: 0x2, LEFT: 0x4, RIGHT: 0x8, START: 0x10, BACK: 0x20, A: 0x1000, B: 0x2000, X: 0x4000, Y: 0x8000 };

// make the window sharp on high-DPI screens
try { W.SetProcessDpiAwarenessContext(-4); } catch {}
W.timeBeginPeriod(1); // 1ms sleep precision

// ======================= window =======================
let classDone = false;
const windows = new Map(); // hwnd address -> our window object, for the window procedure

const wndProc = koffi.register((hwnd, msg, wParam, lParam) => {
  const w = windows.get(koffi.address(hwnd));
  if (w) {
    if (msg === WM_CLOSE) { w.open = false; return 0; }
    if (msg === WM_ERASEBKGND) return 1; // we paint everything ourselves, no flicker
    if ((msg === WM_KEYDOWN || msg === WM_SYSKEYDOWN) && !(Number(lParam) & 0x40000000)) { // ignore auto-repeat
      if (w.onKey) w.onKey(Number(wParam));
      if (msg === WM_SYSKEYDOWN && Number(wParam) === 0x79) return 0; // F10 would open a menu
    }
  }
  return W.DefWindowProcW(hwnd, msg, wParam, lParam);
}, koffi.pointer(WndProc));

export function createWindow(title, width, height, opts = {}) {
  const inst = W.GetModuleHandleW(null);
  if (!classDone) {
    W.RegisterClassExW({
      cbSize: koffi.sizeof(WNDCLASSEXW), style: 0x3 /* redraw on resize */, lpfnWndProc: wndProc, cbClsExtra: 0, cbWndExtra: 0,
      hInstance: inst, hIcon: null, hCursor: W.LoadCursorW(null, 32512), hbrBackground: null,
      lpszMenuName: null, lpszClassName: "Sprite0Window", hIconSm: null,
    });
    classDone = true;
  }
  const hwnd = W.CreateWindowExW(0, "Sprite0Window", title, WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 100, 100, null, null, inst, null);
  if (!hwnd) throw new Error("Windows wouldn't make a window");

  // size the window so the INSIDE is width x height (scaled for the screen's DPI), centered on screen
  const dpi = W.GetDpiForWindow(hwnd) || 96;
  const rect = Buffer.alloc(16);
  rect.writeInt32LE(0, 0); rect.writeInt32LE(0, 4); rect.writeInt32LE(Math.round(width * dpi / 96), 8); rect.writeInt32LE(Math.round(height * dpi / 96), 12);
  W.AdjustWindowRectEx(rect, WS_OVERLAPPEDWINDOW, 0, 0);
  const ww = rect.readInt32LE(8) - rect.readInt32LE(0), wh = rect.readInt32LE(12) - rect.readInt32LE(4);
  const sw = W.GetSystemMetrics(0), sh = W.GetSystemMetrics(1);
  W.SetWindowPos(hwnd, null, Math.max(0, (sw - ww) >> 1), Math.max(0, (sh - wh) >> 1), ww, wh, 0x0004 /* no z-order */);
  if (!opts.hidden) W.ShowWindow(hwnd, 5);

  const msg = Buffer.alloc(48);
  const bmi = Buffer.alloc(44);
  let saved = null; // window rect + style before fullscreen

  const win = {
    open: true,
    onKey: null,
    hwnd,
    // handle everything Windows has sent us (clicks, close button, keys...)
    pump() {
      while (W.PeekMessageW(msg, null, 0, 0, 1)) { W.TranslateMessage(msg); W.DispatchMessageW(msg); }
      return win.open;
    },
    focused() { return koffi.address(W.GetForegroundWindow()) === koffi.address(hwnd); },
    keyDown(vk) { return win.focused() && (W.GetAsyncKeyState(vk) & 0x8000) !== 0; },
    // the mouse, as a spot on the last picture drawn: fx/fy are 0..1 across the picture
    // (outside 0..1 = off the picture), left/right = buttons held (only while the window is in front)
    mouse() {
      const p = Buffer.alloc(8);
      W.GetCursorPos(p); W.ScreenToClient(hwnd, p);
      const mx = p.readInt32LE(0), my = p.readInt32LE(4), pic = win.picture;
      const on = win.focused();
      return {
        fx: pic ? (mx - pic.dx) / pic.dw : -1, fy: pic ? (my - pic.dy) / pic.dh : -1,
        left: on && (W.GetAsyncKeyState(0x01) & 0x8000) !== 0, right: on && (W.GetAsyncKeyState(0x02) & 0x8000) !== 0,
      };
    },
    picture: null,
    setTitle(t) { W.SetWindowTextW(hwnd, t); },
    // draw a frame (pixels = 0xAARRGGBB). fills the window as much as it can while keeping the
    // shape right (aspect = how wide the picture should look vs tall), black only where it must be
    draw(pixels, fw, fh, aspect) {
      W.GetClientRect(hwnd, rect);
      const cw = rect.readInt32LE(8), ch = rect.readInt32LE(12);
      if (cw <= 0 || ch <= 0) return; // minimized
      let dw = cw, dh = Math.round(cw / aspect);
      if (dh > ch) { dh = ch; dw = Math.round(ch * aspect); }
      const dx = (cw - dw) >> 1, dy = (ch - dh) >> 1;
      win.picture = { dx, dy, dw, dh };
      bmi.writeUInt32LE(40, 0); bmi.writeInt32LE(fw, 4); bmi.writeInt32LE(-fh, 8); // negative height = top row first
      bmi.writeUInt16LE(1, 12); bmi.writeUInt16LE(32, 14); bmi.writeUInt32LE(0, 16);
      const dc = W.GetDC(hwnd);
      W.SetStretchBltMode(dc, 3); // nearest neighbor: sharp pixels
      const BLACK = 0x00000042;
      if (dy > 0) { W.PatBlt(dc, 0, 0, cw, dy, BLACK); W.PatBlt(dc, 0, dy + dh, cw, ch - dy - dh, BLACK); }
      if (dx > 0) { W.PatBlt(dc, 0, dy, dx, dh, BLACK); W.PatBlt(dc, dx + dw, dy, cw - dx - dw, dh, BLACK); }
      W.StretchDIBits(dc, dx, dy, dw, dh, 0, 0, fw, fh, pixels, bmi, 0, 0x00cc0020);
      W.ReleaseDC(hwnd, dc);
    },
    // borderless fullscreen on whichever monitor the window is on
    toggleFullscreen() {
      if (!saved) {
        const r = Buffer.alloc(16); W.GetWindowRect(hwnd, r);
        saved = { style: W.GetWindowLongPtrW(hwnd, -16), r };
        const mi = Buffer.alloc(40); mi.writeUInt32LE(40, 0);
        W.GetMonitorInfoW(W.MonitorFromWindow(hwnd, 2), mi);
        const l = mi.readInt32LE(4), t = mi.readInt32LE(8), rr = mi.readInt32LE(12), b = mi.readInt32LE(16);
        W.SetWindowLongPtrW(hwnd, -16, WS_POPUP | WS_VISIBLE);
        W.SetWindowPos(hwnd, null, l, t, rr - l, b - t, 0x0020 | 0x0040); // frame changed, show
        W.ShowCursor(0);
      } else {
        const r = saved.r;
        W.SetWindowLongPtrW(hwnd, -16, saved.style);
        W.SetWindowPos(hwnd, null, r.readInt32LE(0), r.readInt32LE(4), r.readInt32LE(8) - r.readInt32LE(0), r.readInt32LE(12) - r.readInt32LE(4), 0x0020 | 0x0040);
        saved = null;
        W.ShowCursor(1);
      }
    },
    // window + taskbar icon from B,G,R,A pixels (size x size)
    setIcon(bgra, size, big = true) {
      const color = W.CreateBitmap(size, size, 1, 32, bgra);
      const mask = W.CreateBitmap(size, size, 1, 1, Buffer.alloc(Math.ceil(size / 16) * 2 * size));
      const info = Buffer.alloc(32);
      info.writeUInt32LE(1, 0); // it's an icon
      info.writeBigUInt64LE(BigInt(koffi.address(mask)), 16);
      info.writeBigUInt64LE(BigInt(koffi.address(color)), 24);
      const icon = W.CreateIconIndirect(info);
      if (icon) W.SendMessageW(hwnd, 0x80 /* WM_SETICON */, big ? 1 : 0, Number(koffi.address(icon)));
    },
    close() { windows.delete(koffi.address(hwnd)); W.DestroyWindow(hwnd); win.open = false; },
  };
  windows.set(koffi.address(hwnd), win);
  return win;
}

export const sleep = (ms) => W.Sleep(ms);
// wait until the screen's next refresh (vsync), so every frame lands cleanly
export const waitVsync = () => W.DwmFlush();

// ======================= sound (waveOut) =======================
// a ring of buffers in native memory. each emulated frame's samples go in one buffer,
// Windows plays them in order and marks each one "done" when it's finished.
export function openAudio(rate = 48000, buffers = 16, maxSamples = 2048) {
  const fmt = Buffer.alloc(18);
  fmt.writeUInt16LE(3, 0);            // WAVE_FORMAT_IEEE_FLOAT
  fmt.writeUInt16LE(1, 2);            // mono
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * 4, 8);
  fmt.writeUInt16LE(4, 12); fmt.writeUInt16LE(32, 14); fmt.writeUInt16LE(0, 16);
  const out = [null];
  if (W.waveOutOpen(out, 0xffffffff, fmt, 0, 0, 0) !== 0) return null;
  const hwo = out[0];
  const HDR = 48;
  const slots = [];
  for (let i = 0; i < buffers; i++) {
    const data = koffi.alloc("float", maxSamples);
    const hdr = koffi.alloc("uint8", HDR);
    slots.push({ data, hdr, view: new Float32Array(koffi.view(data, maxSamples * 4)), hv: new DataView(koffi.view(hdr, HDR)), busy: false, prepared: false, len: 0 });
  }
  let next = 0;
  const done = (s) => (s.hv.getUint32(24, true) & 1) !== 0; // WHDR_DONE
  return {
    rate,
    // how many samples are still waiting to be played
    queued() {
      let n = 0;
      for (const s of slots) { if (s.busy && done(s)) s.busy = false; if (s.busy) n += s.len; }
      return n;
    },
    write(samples) {
      const s = slots[next];
      if (s.busy && !done(s)) return false; // all full: drop (shouldn't happen, we pace on queued())
      if (s.prepared) W.waveOutUnprepareHeader(hwo, s.hdr, HDR);
      const n = Math.min(samples.length, maxSamples);
      s.view.set(samples.subarray(0, n)); s.len = n;
      s.hv.setBigUint64(0, BigInt(koffi.address(s.data)), true); // lpData
      s.hv.setUint32(8, n * 4, true);  // dwBufferLength
      s.hv.setUint32(12, 0, true); s.hv.setBigUint64(16, 0n, true);
      s.hv.setUint32(24, 0, true);     // dwFlags
      s.hv.setUint32(28, 0, true);
      W.waveOutPrepareHeader(hwo, s.hdr, HDR); s.prepared = true;
      W.waveOutWrite(hwo, s.hdr, HDR); s.busy = true;
      next = (next + 1) % slots.length;
      return true;
    },
    close() {
      W.waveOutReset(hwo);
      for (const s of slots) { if (s.prepared) W.waveOutUnprepareHeader(hwo, s.hdr, HDR); koffi.free(s.data); koffi.free(s.hdr); }
      W.waveOutClose(hwo);
    },
  };
}

// ======================= Xbox controllers (XInput) =======================
// asking about an empty slot is slow, so empty slots only get re-checked every 2 seconds
const xstate = Buffer.alloc(16);
const lastMiss = [0, 0, 0, 0];
export function readPads() {
  const pads = [];
  if (!W.XInputGetState) return pads;
  const now = Date.now();
  for (let i = 0; i < 4; i++) {
    if (now - lastMiss[i] < 2000) continue;
    if (W.XInputGetState(i, xstate) !== 0) { lastMiss[i] = now; continue; }
    pads.push({ buttons: xstate.readUInt16LE(4), lx: xstate.readInt16LE(8), ly: xstate.readInt16LE(10) });
  }
  return pads;
}
