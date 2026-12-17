import koffi from 'koffi';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { AppError, notFound } from '../core/errors.mjs';
import { clamp, round1, stableId, parseDeviceDesc, parseHardwareIds } from '../core/util.mjs';
import { toVirtualKey, EXTENDED_KEYS } from '../core/keys.mjs';

const k = koffi;
const load = name => { try { return k.load(name); } catch { return null; } };

const user32 = k.load('user32.dll');
const kernel32 = k.load('kernel32.dll');
const psapi = load('psapi.dll');
const dwmapi = load('dwmapi.dll');
const advapi32 = load('advapi32.dll');
const pdh = load('pdh.dll');
const winmm = load('winmm.dll');

// ---------------------------------------------------------------------------
// 结构体与常量
// ---------------------------------------------------------------------------
const RECT = k.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const POINT = k.struct('POINT', { x: 'long', y: 'long' });
const FILETIME = k.struct('FILETIME', { dwLowDateTime: 'uint32', dwHighDateTime: 'uint32' });
const MEMORYSTATUSEX = k.struct('MEMORYSTATUSEX', {
  dwLength: 'uint32', dwMemoryLoad: 'uint32',
  ullTotalPhys: 'uint64', ullAvailPhys: 'uint64',
  ullTotalPageFile: 'uint64', ullAvailPageFile: 'uint64',
  ullTotalVirtual: 'uint64', ullAvailVirtual: 'uint64', ullAvailExtendedVirtual: 'uint64',
});
const PROCESSENTRY32W = k.struct('PROCESSENTRY32W', {
  dwSize: 'uint32', cntUsage: 'uint32', th32ProcessID: 'uint32', th32DefaultHeapID: 'uintptr_t',
  th32ModuleID: 'uint32', cntThreads: 'uint32', th32ParentProcessID: 'uint32',
  pcPriClassBase: 'long', dwFlags: 'uint32', szExeFile: k.array('char16', 260),
});
const PROCESS_MEMORY_COUNTERS = k.struct('PROCESS_MEMORY_COUNTERS', {
  cb: 'uint32', PageFaultCount: 'uint32',
  PeakWorkingSetSize: 'size_t', WorkingSetSize: 'size_t',
  QuotaPeakPagedPoolUsage: 'size_t', QuotaPagedPoolUsage: 'size_t',
  QuotaPeakNonPagedPoolUsage: 'size_t', QuotaNonPagedPoolUsage: 'size_t',
  PagefileUsage: 'size_t', PeakPagefileUsage: 'size_t',
});
const MONITORINFOEXW = k.struct('MONITORINFOEXW', {
  cbSize: 'uint32', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32', szDevice: k.array('char16', 32),
});
const WINDOWPLACEMENT = k.struct('WINDOWPLACEMENT', {
  length: 'uint32', flags: 'uint32', showCmd: 'uint32',
  ptMinPosition: POINT, ptMaxPosition: POINT, rcNormalPosition: RECT,
});
const RAWINPUTDEVICELIST = k.struct('RAWINPUTDEVICELIST', { hDevice: 'uintptr_t', dwType: 'uint32' });
const PDH_ITEM = k.struct('PDH_ITEM', { szName: 'char16_t *', CStatus: 'uint32', doubleValue: 'double' });
const LUID = k.struct('LUID', { LowPart: 'uint32', HighPart: 'int32' });
const PATH_SRC = k.struct('PATH_SRC', { adapterId: LUID, id: 'uint32', modeInfoIdx: 'uint32', statusFlags: 'uint32' });
const PATH_TGT = k.struct('PATH_TGT', {
  adapterId: LUID, id: 'uint32', modeInfoIdx: 'uint32', outputTechnology: 'uint32', rotation: 'uint32',
  scaling: 'uint32', refreshRateNum: 'uint32', refreshRateDen: 'uint32', scanLineOrdering: 'uint32',
  targetAvailable: 'int32', statusFlags: 'uint32',
});
const PATH = k.struct('PATH', { sourceInfo: PATH_SRC, targetInfo: PATH_TGT, flags: 'uint32' });
const SRC_NAME = k.struct('SRC_NAME', {
  type: 'uint32', size: 'uint32', adapterId: LUID, id: 'uint32', viewGdiDeviceName: k.array('char16', 32),
});
const TGT_NAME = k.struct('TGT_NAME', {
  type: 'uint32', size: 'uint32', adapterId: LUID, id: 'uint32', flags: 'uint32', outputTechnology: 'uint32',
  edidManufactureId: 'uint16', edidProductCodeId: 'uint16', connectorInstance: 'uint32',
  monitorFriendlyDeviceName: k.array('char16', 64), monitorDevicePath: k.array('char16', 128),
});

const SW_HIDE = 0;
const SW_SHOWNORMAL = 1;
const SW_MINIMIZE = 6;
const SW_RESTORE = 9;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const HWND_TOPMOST = -1;
const HWND_NOTOPMOST = -2;
const GWL_EXSTYLE = -20;
const WS_EX_TOPMOST = 0x00000008;
const GA_ROOT = 2;
const MONITORINFOF_PRIMARY = 1;
const WM_KEYDOWN = 0x0100;
const WM_KEYUP = 0x0101;
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const WM_RBUTTONDOWN = 0x0204;
const WM_RBUTTONUP = 0x0205;
const WM_MBUTTONDOWN = 0x0207;
const WM_MBUTTONUP = 0x0208;
const MK_LBUTTON = 0x0001;
const MK_RBUTTON = 0x0002;
const MK_MBUTTON = 0x0010;
const DWM_EXTENDED_FRAME_BOUNDS = 9;
const TH32CS_SNAPPROCESS = 0x00000002;
// 仅申请最小的进程访问权限：绝不申请 PROCESS_VM_READ / PROCESS_QUERY_INFORMATION 等可读取游戏内存的权限。
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TOKEN_QUERY = 0x0008;
const TOKEN_ELEVATION = 20;
const ERROR_ACCESS_DENIED = 5;
const RIDI_DEVICENAME = 0x20000007;
const RIDI_DEVICEINFO = 0x2000000b;
const RIM_TYPEMOUSE = 0;
const RIM_TYPEKEYBOARD = 1;
const RIM_TYPEHID = 2;
const PDH_FMT_DOUBLE = 0x00000200;
const PDH_MORE_DATA = 0x800007d2;
const MAX_TOAST_CHILDREN = 3;
const HKEY_LOCAL_MACHINE = 0x80000002;
const KEY_READ = 0x20019;

// ---------------------------------------------------------------------------
// 函数声明
// ---------------------------------------------------------------------------
const EnumWindowsProc = k.proto('bool __stdcall GwcEnumWindowsProc(uintptr_t hwnd, intptr_t lParam)');
const EnumWindows = user32.func('bool __stdcall EnumWindows(GwcEnumWindowsProc *cb, intptr_t lParam)');
const MonitorEnumProc = k.proto('bool __stdcall GwcMonitorEnumProc(uintptr_t hMon, uintptr_t hdc, RECT *rect, intptr_t data)');
const EnumDisplayMonitors = user32.func('bool __stdcall EnumDisplayMonitors(uintptr_t hdc, void *clip, GwcMonitorEnumProc *cb, intptr_t data)');
const GetMonitorInfoW = user32.func('bool __stdcall GetMonitorInfoW(uintptr_t hMon, _Inout_ MONITORINFOEXW *mi)');
const SetProcessDpiAwarenessContext = user32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr_t ctx)');
const SetProcessDPIAware = user32.func('bool __stdcall SetProcessDPIAware()');
const GetWindowTextLengthW = user32.func('int __stdcall GetWindowTextLengthW(uintptr_t hWnd)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(uintptr_t hWnd, _Out_ void *buf, int max)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(uintptr_t hWnd, _Out_ void *buf, int max)');
const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32_t *pid)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(uintptr_t hWnd)');
const IsWindow = user32.func('bool __stdcall IsWindow(uintptr_t hWnd)');
const IsIconic = user32.func('bool __stdcall IsIconic(uintptr_t hWnd)');
const IsZoomed = user32.func('bool __stdcall IsZoomed(uintptr_t hWnd)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(uintptr_t hWnd, _Out_ RECT *rect)');
const GetClientRect = user32.func('bool __stdcall GetClientRect(uintptr_t hWnd, _Out_ RECT *rect)');
const GetWindowPlacement = user32.func('bool __stdcall GetWindowPlacement(uintptr_t hWnd, _Inout_ WINDOWPLACEMENT *pl)');
const GetWindowLongPtrW = user32.func('intptr_t __stdcall GetWindowLongPtrW(uintptr_t hWnd, int idx)');
const IsHungAppWindow = user32.func('bool __stdcall IsHungAppWindow(uintptr_t hWnd)');
const GetForegroundWindow = user32.func('uintptr_t __stdcall GetForegroundWindow()');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(uintptr_t hWnd)');
const GetAncestor = user32.func('uintptr_t __stdcall GetAncestor(uintptr_t hwnd, uint32_t flags)');
const ShowWindow = user32.func('bool __stdcall ShowWindow(uintptr_t hWnd, int cmd)');
const ShowWindowAsync = user32.func('bool __stdcall ShowWindowAsync(uintptr_t hWnd, int cmd)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(uintptr_t hWnd, intptr_t hWndInsertAfter, int x, int y, int cx, int cy, uint32_t flags)');
const PostMessageW = user32.func('bool __stdcall PostMessageW(uintptr_t hWnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)');
const MapVirtualKeyW = user32.func('uint32_t __stdcall MapVirtualKeyW(uint32_t code, uint32_t mapType)');
const MessageBeep = user32.func('bool __stdcall MessageBeep(uint32_t type)');
const GetRawInputDeviceList = user32.func('uint32_t __stdcall GetRawInputDeviceList(void *list, _Inout_ uint32_t *count, uint32_t size)');
const GetRawInputDeviceInfoW = user32.func('uintptr_t __stdcall GetRawInputDeviceInfoW(uintptr_t hDevice, uint32_t cmd, void *data, _Inout_ uint32_t *size)');
const GetDisplayConfigBufferSizes = user32.func('long __stdcall GetDisplayConfigBufferSizes(uint32_t flags, void *numPath, void *numMode)');
const QueryDisplayConfig = user32.func('long __stdcall QueryDisplayConfig(uint32_t flags, void *numPath, void *paths, void *numMode, void *modes, void *curIdx)');
const DisplayConfigGetDeviceInfo = user32.func('long __stdcall DisplayConfigGetDeviceInfo(void *info)');

const CreateToolhelp32Snapshot = kernel32.func('uintptr_t __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)');
const Process32FirstW = kernel32.func('bool __stdcall Process32FirstW(uintptr_t snap, _Inout_ PROCESSENTRY32W *pe)');
const Process32NextW = kernel32.func('bool __stdcall Process32NextW(uintptr_t snap, _Inout_ PROCESSENTRY32W *pe)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(uintptr_t h)');
const OpenProcess = kernel32.func('uintptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)');
const GetProcessTimes = kernel32.func('bool __stdcall GetProcessTimes(uintptr_t h, _Out_ FILETIME *creation, _Out_ FILETIME *exit, _Out_ FILETIME *kernel, _Out_ FILETIME *user)');
const GetProcessHandleCount = kernel32.func('bool __stdcall GetProcessHandleCount(uintptr_t h, _Out_ uint32_t *count)');
const GetSystemTimes = kernel32.func('bool __stdcall GetSystemTimes(_Out_ void *idle, _Out_ void *kernel, _Out_ void *user)');
const GlobalMemoryStatusEx = kernel32.func('bool __stdcall GlobalMemoryStatusEx(_Inout_ MEMORYSTATUSEX *status)');
const GetCurrentProcess = kernel32.func('uintptr_t __stdcall GetCurrentProcess()');
const GetLastError = kernel32.func('uint32_t __stdcall GetLastError()');
const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(uintptr_t h, uint32_t flags, _Out_ void *buf, _Inout_ uint32_t *size)');
const OpenProcessToken = advapi32 ? advapi32.func('bool __stdcall OpenProcessToken(uintptr_t h, uint32_t access, _Out_ uintptr_t *token)') : null;
const GetTokenInformation = advapi32 ? advapi32.func('bool __stdcall GetTokenInformation(uintptr_t token, uint32_t cls, _Out_ void *info, uint32_t len, _Out_ uint32_t *ret)') : null;

const GetProcessMemoryInfo = psapi
  ? psapi.func('bool __stdcall GetProcessMemoryInfo(uintptr_t h, _Inout_ PROCESS_MEMORY_COUNTERS *pmc, uint32_t cb)')
  : null;
const DwmGetWindowAttribute = dwmapi
  ? dwmapi.func('long __stdcall DwmGetWindowAttribute(uintptr_t hwnd, uint32_t attr, _Out_ RECT *pv, uint32_t size)')
  : null;

const RegOpenKeyExW = advapi32
  ? advapi32.func('long __stdcall RegOpenKeyExW(uintptr_t hKey, const char16_t *sub, uint32_t opt, uint32_t sam, _Out_ uintptr_t *res)')
  : null;
const RegQueryValueExW = advapi32
  ? advapi32.func('long __stdcall RegQueryValueExW(uintptr_t hKey, const char16_t *name, void *reserved, _Out_ uint32_t *type, _Out_ void *data, _Inout_ uint32_t *cb)')
  : null;
const RegCloseKey = advapi32 ? advapi32.func('long __stdcall RegCloseKey(uintptr_t hKey)') : null;

const PdhOpenQueryW = pdh ? pdh.func('long __stdcall PdhOpenQueryW(const char16_t *src, uintptr_t user, _Out_ uintptr_t *query)') : null;
const PdhAddEnglishCounterW = pdh ? pdh.func('long __stdcall PdhAddEnglishCounterW(uintptr_t query, const char16_t *path, uintptr_t user, _Out_ uintptr_t *counter)') : null;
const PdhCollectQueryData = pdh ? pdh.func('long __stdcall PdhCollectQueryData(uintptr_t query)') : null;
const PdhGetFormattedCounterArrayW = pdh ? pdh.func('long __stdcall PdhGetFormattedCounterArrayW(uintptr_t counter, uint32_t fmt, _Inout_ uint32_t *size, _Inout_ uint32_t *count, void *items)') : null;
const PdhCloseQuery = pdh ? pdh.func('long __stdcall PdhCloseQuery(uintptr_t query)') : null;

const PlaySoundW = winmm ? winmm.func('bool __stdcall PlaySoundW(const char16_t *sound, uintptr_t hmod, uint32_t flags)') : null;

// 进程启动时立即声明 Per-Monitor V2 DPI 感知，确保所有窗口/显示器坐标为物理像素。
let dpiReady = false;
function ensureDpiAwareness() {
  if (dpiReady) return;
  dpiReady = true;
  try {
    if (!SetProcessDpiAwarenessContext(-4)) SetProcessDPIAware();
  } catch { /* ignore */ }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const filetimeToBigInt = ft => (BigInt(ft.dwHighDateTime) << 32n) | BigInt(ft.dwLowDateTime);
const filetimeToMs = ft => Number(filetimeToBigInt(ft) / 10000n) - 11644473600000;
const isFortniteName = name => /^fortniteclient-win64-shipping(?:_[a-z0-9]+)?\.exe$/i.test(String(name || ''));

/** koffi 的 uintptr_t 可能返回 Number 或 BigInt，这里统一判断 INVALID_HANDLE_VALUE / NULL。 */
export function isInvalidHandle(h) {
  if (h === null || h === undefined) return true;
  if (typeof h === 'bigint') return h === 0n || h === 0xffffffffffffffffn || h === 0xffffffffn;
  if (typeof h === 'number') return h === 0 || h < 0 || h === 0xffffffff || h >= 2 ** 64;
  return true;
}

const baseName = p => String(p || '').split(/[\\/]/).pop();

function lastError() {
  try { return Number(GetLastError()); } catch { return 0; }
}

/** 返回进程是否以管理员（提升）权限运行；无法判断返回 null。 */
function tokenElevated(processHandle) {
  if (!OpenProcessToken || !GetTokenInformation) return null;
  const tok = [0];
  try {
    if (!OpenProcessToken(processHandle, TOKEN_QUERY, tok) || !tok[0]) return null;
    const info = Buffer.alloc(4);
    const ret = [0];
    if (!GetTokenInformation(tok[0], TOKEN_ELEVATION, info, 4, ret)) return null;
    return info.readUInt32LE(0) !== 0;
  } catch {
    return null;
  } finally {
    if (tok[0]) { try { CloseHandle(tok[0]); } catch { /* ignore */ } }
  }
}

function enumTopWindows() {
  const hwnds = [];
  const cb = k.register(hwnd => { hwnds.push(hwnd); return true; }, 'GwcEnumWindowsProc *');
  try {
    EnumWindows(cb, 0);
  } finally {
    k.unregister(cb);
  }
  return hwnds;
}

function windowPid(hwnd) {
  const pid = [0];
  GetWindowThreadProcessId(hwnd, pid);
  return pid[0];
}

function windowTitle(hwnd) {
  try {
    const length = GetWindowTextLengthW(hwnd);
    const len = Math.max(0, Math.min(length, 1024));
    const buf = Buffer.alloc((len + 2) * 2);
    const n = GetWindowTextW(hwnd, buf, len + 1);
    return n > 0 ? buf.toString('utf16le', 0, n * 2) : '';
  } catch { return ''; }
}

function windowClassName(hwnd) {
  try {
    const buf = Buffer.alloc(256 * 2);
    const n = GetClassNameW(hwnd, buf, 256);
    return n > 0 ? buf.toString('utf16le', 0, n * 2) : '';
  } catch { return ''; }
}

function rawRect(hwnd) {
  const r = {};
  if (!GetWindowRect(hwnd, r)) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/** 读取窗口可见边界（DWM 扩展框架），剔除 Win10/11 不可见的调整边框。 */
function visibleRawRect(hwnd) {
  const wr = rawRect(hwnd);
  if (!wr) return null;
  if (DwmGetWindowAttribute) {
    try {
      const ext = {};
      if (DwmGetWindowAttribute(hwnd, DWM_EXTENDED_FRAME_BOUNDS, ext, k.sizeof(RECT)) === 0) {
        if (ext.right - ext.left > 0 && ext.bottom - ext.top > 0) {
          return { left: ext.left, top: ext.top, right: ext.right, bottom: ext.bottom };
        }
      }
    } catch { /* ignore */ }
  }
  return wr;
}

function rectFromRaw(r) {
  if (!r) return null;
  const width = r.right - r.left;
  const height = r.bottom - r.top;
  if (!(width > 0 && height > 0)) return null;
  if (r.left <= -30000 || r.top <= -30000) return null;
  return { x: r.left, y: r.top, width, height };
}

// ---------------------------------------------------------------------------
// 输入设备辅助
// ---------------------------------------------------------------------------
class XInputReader {
  constructor() {
    this.getState = null;
    this.getBattery = null;
    for (const dll of ['XInput1_4.dll', 'XInput1_3.dll', 'XInput9_1_0.dll']) {
      const lib = load(dll);
      if (!lib) continue;
      try {
        this.getState = lib.func('uint32_t __stdcall XInputGetState(uint32_t idx, _Out_ void *state)');
      } catch { continue; }
      try {
        this.getBattery = lib.func('uint32_t __stdcall XInputGetBatteryInformation(uint32_t idx, uint8_t devType, _Out_ void *info)');
      } catch { this.getBattery = null; }
      this.dll = dll;
      break;
    }
  }

  list() {
    if (!this.getState) return [];
    const result = [];
    const state = Buffer.alloc(16);
    for (let index = 0; index < 4; index += 1) {
      state.fill(0);
      let code = 0xffffffff;
      try { code = this.getState(index, state); } catch { code = 0xffffffff; }
      if (code !== 0) continue;
      let batteryPercent = null;
      if (this.getBattery) {
        try {
          const info = Buffer.alloc(2);
          const res = this.getBattery(index, 0, info);
          if (res === 0) {
            const type = info[0];
            const level = info[1];
            if (type !== 1) { // 1 = BATTERY_TYPE_WIRED -> 电量不适用
              const levels = { 0: 0, 1: 20, 2: 60, 3: 100 };
              batteryPercent = Object.hasOwn(levels, level) ? levels[level] : null;
            }
          }
        } catch { batteryPercent = null; }
      }
      result.push({
        id: `xinput-${index}`,
        kind: 'controller',
        name: `XInput 手柄 ${index + 1}`,
        connected: true,
        batteryPercent,
      });
    }
    return result;
  }
}

// ---------------------------------------------------------------------------
// GPU / CPU 采样
// ---------------------------------------------------------------------------
class GpuSampler {
  constructor() {
    this.query = null;
    this.counter = null;
    this.primed = false;
    this.lastAt = 0;
    this.last = undefined;
    this.init();
  }

  init() {
    if (!PdhOpenQueryW) return;
    try {
      const q = [0];
      if (PdhOpenQueryW(null, 0, q) !== 0 || !q[0]) return;
      const c = [0];
      const status = PdhAddEnglishCounterW(q[0], '\\GPU Engine(*)\\Utilization Percentage', 0, c);
      if (status !== 0 || !c[0]) { PdhCloseQuery(q[0]); return; }
      this.query = q[0];
      this.counter = c[0];
      PdhCollectQueryData(this.query);
    } catch {
      this.query = null;
      this.counter = null;
    }
  }

  /**
   * 返回 { total, byPid } 或 null（环境不支持/无法获取时返回 null，绝不伪造数据）。
   * 实例名形如 pid_1234_luid_0x00000000_0x0000E8F5_phys_0_eng_0_engtype_3D。
   * 同一 GPU 内按引擎类型求和，再取各引擎类型的最大值（与任务管理器口径一致），多块 GPU 取最忙的一块。
   */
  sample() {
    if (!this.query) return null;
    const now = Date.now();
    if (this.last !== undefined && now - this.lastAt < 250) return this.last;
    this.lastAt = now;
    let result = null;
    try {
      if (PdhCollectQueryData(this.query) !== 0) { this.last = null; return null; }
      const size = [0];
      const count = [0];
      let status = PdhGetFormattedCounterArrayW(this.counter, PDH_FMT_DOUBLE, size, count, null) >>> 0;
      if (status !== 0 && status !== PDH_MORE_DATA) { this.last = null; return null; }
      if (!count[0] || !size[0]) {
        this.last = { total: 0, byPid: new Map() };
        return this.last;
      }
      const buf = Buffer.alloc(size[0]);
      status = PdhGetFormattedCounterArrayW(this.counter, PDH_FMT_DOUBLE, size, count, buf) >>> 0;
      if (status !== 0) { this.last = null; return null; }
      const items = k.decode(buf, PDH_ITEM, count[0]);
      const sums = new Map(); // `${luid}|${engtype}` -> sum
      const pidSums = new Map(); // pid -> Map(`${luid}|${engtype}` -> sum)
      for (const item of items) {
        if (!item || item.CStatus !== 0 || typeof item.doubleValue !== 'number') continue;
        const value = item.doubleValue;
        if (!Number.isFinite(value) || value <= 0) continue;
        const name = String(item.szName || '');
        const luid = /_luid_(0x[0-9a-f]+_0x[0-9a-f]+)/i.exec(name)?.[1]?.toLowerCase() || 'unknown';
        const engType = /_engtype_(.+)$/i.exec(name)?.[1] || 'unknown';
        const key = `${luid}|${engType}`;
        sums.set(key, (sums.get(key) || 0) + value);
        const match = /^pid_(\d+)_/.exec(name);
        if (match) {
          const pid = Number(match[1]);
          let map = pidSums.get(pid);
          if (!map) { map = new Map(); pidSums.set(pid, map); }
          map.set(key, (map.get(key) || 0) + value);
        }
      }
      const maxOf = map => { let m = 0; for (const v of map.values()) m = Math.max(m, v); return m; };
      const byPid = new Map();
      for (const [pid, map] of pidSums) byPid.set(pid, clamp(maxOf(map), 0, 100));
      result = { total: clamp(maxOf(sums), 0, 100), byPid };
    } catch {
      result = null;
    }
    this.last = result;
    return result;
  }

  close() {
    if (this.query && PdhCloseQuery) {
      try { PdhCloseQuery(this.query); } catch { /* ignore */ }
    }
    this.query = null;
    this.counter = null;
    this.last = undefined;
  }
}

// ---------------------------------------------------------------------------
// Win32Platform
// ---------------------------------------------------------------------------
export class Win32Platform {
  constructor({ logger = null } = {}) {
    ensureDpiAwareness();
    this.logger = logger;
    this.cores = Math.max(1, (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length));
    this.cpuPrev = null;
    this.processCpuPrev = new Map();
    this.gpu = new GpuSampler();
    this.xinput = new XInputReader();
    this.lastRects = new Map();
    this.nameCache = new Map();
    this.deviceCache = null;
    this.deviceCacheAt = 0;
    this.displayPathCache = new Map();
    this.displayPathTried = false;
    this.displayPathAt = 0;
    this.displaySig = '';
    this.startTimes = new Map();
    this.selfElevated = null;
    this.children = new Set();
    this.background = {
      supported: true,
      supportsKeyboard: true,
      supportsMouse: true,
      supportsStick: false,
      reason: null,
      keyboardReason: null,
      mouseReason: null,
      stickReason: '当前后端不支持后台手柄摇杆投递：标准 XInput 只能影响系统全局手柄状态，无法定向投递到指定窗口；需要虚拟手柄驱动。',
      keyDown: (hwnd, code) => this.postKey(hwnd, code, true),
      keyUp: (hwnd, code) => this.postKey(hwnd, code, false),
      mouseDown: (hwnd, button) => this.postMouse(hwnd, button, true),
      mouseUp: (hwnd, button) => this.postMouse(hwnd, button, false),
    };
  }

  // ------------------------------ 进程 ------------------------------

  processStartTime(pid) {
    const cached = this.startTimes.get(pid);
    if (cached) return cached;
    const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (!handle) return null;
    try {
      const creation = {}, exit = {}, kernel = {}, user = {};
      if (!GetProcessTimes(handle, creation, exit, kernel, user)) return null;
      const ms = filetimeToMs(creation);
      const date = Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
      if (date) this.startTimes.set(pid, date);
      return date;
    } catch {
      return null;
    } finally {
      CloseHandle(handle);
    }
  }

  /** 进程可执行文件名（仅用只读的 QUERY_LIMITED 句柄），失败返回空串。 */
  processImageName(pid) {
    if (!pid) return '';
    const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (!handle) return '';
    try {
      const buf = Buffer.alloc(1040);
      const size = [520];
      if (!QueryFullProcessImageNameW(handle, 0, buf, size)) return '';
      return baseName(buf.toString('utf16le', 0, Math.min(size[0], 520) * 2));
    } catch {
      return '';
    } finally {
      CloseHandle(handle);
    }
  }

  /**
   * 枚举目标进程。默认匹配 Fortnite；filter 可指定 { pid } 或 { processName }（用于用户手动选择目标）。
   */
  findProcesses(filter = null) {
    const snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (isInvalidHandle(snap)) {
      throw new Error('无法创建进程快照');
    }
    const wantName = filter?.processName ? String(filter.processName).toLowerCase() : null;
    const wantPid = Number.isInteger(filter?.pid) ? filter.pid : null;
    const matches = name => {
      if (wantPid !== null) return false;
      if (wantName) return String(name).toLowerCase() === wantName;
      return isFortniteName(name);
    };
    const found = [];
    try {
      const pe = { dwSize: k.sizeof(PROCESSENTRY32W) };
      if (Process32FirstW(snap, pe)) {
        do {
          const name = pe.szExeFile;
          if (wantPid !== null ? pe.th32ProcessID === wantPid : matches(name)) {
            found.push({ pid: pe.th32ProcessID, name, threads: pe.cntThreads });
          }
        } while (Process32NextW(snap, pe));
      }
    } finally {
      CloseHandle(snap);
    }
    const alive = new Set(found.map(item => item.pid));
    for (const pid of [...this.startTimes.keys()]) if (!alive.has(pid)) this.startTimes.delete(pid);
    return found.map(item => ({ ...item, startedAt: this.processStartTime(item.pid) }));
  }

  // ------------------------------ 窗口 ------------------------------

  /**
   * 显示器设备路径映射。显示器配置（设备名/位置）变化时立即重建；
   * 上次查询失败（映射为空）时每 30 秒重试一次，不再永久缓存。
   */
  displayPaths(signature = '') {
    const now = Date.now();
    const changed = signature !== this.displaySig;
    const retry = this.displayPathCache.size === 0 && now - this.displayPathAt > 30000;
    if (this.displayPathTried && !changed && !retry) return this.displayPathCache;
    this.displaySig = signature;
    this.displayPathTried = true;
    this.displayPathAt = now;
    this.displayPathCache = new Map();
    try {
      const np = Buffer.alloc(4);
      const nm = Buffer.alloc(4);
      if (GetDisplayConfigBufferSizes(2, np, nm) !== 0) return this.displayPathCache;
      const pathCount = np.readUInt32LE(0);
      const modeCount = nm.readUInt32LE(0);
      if (!pathCount || pathCount > 64) return this.displayPathCache;
      const pathsPtr = k.alloc(PATH, pathCount + 4);
      const modesPtr = k.alloc('uint64', Math.max(1, (modeCount + 4) * 8));
      try {
        const nP = Buffer.alloc(4);
        const nM = Buffer.alloc(4);
        const cur = Buffer.alloc(4);
        nP.writeUInt32LE(pathCount + 4);
        nM.writeUInt32LE(modeCount + 4);
        if (QueryDisplayConfig(2, nP, pathsPtr, nM, modesPtr, cur) !== 0) return this.displayPathCache;
        const count = Math.min(nP.readUInt32LE(0), pathCount + 4);
        const paths = k.decode(pathsPtr, PATH, count);
        for (const p of paths) {
          const src = k.alloc(SRC_NAME, 1);
          const tgt = k.alloc(TGT_NAME, 1);
          try {
            k.encode(src, SRC_NAME, { type: 1, size: k.sizeof(SRC_NAME), adapterId: p.sourceInfo.adapterId, id: p.sourceInfo.id });
            k.encode(tgt, TGT_NAME, { type: 2, size: k.sizeof(TGT_NAME), adapterId: p.targetInfo.adapterId, id: p.targetInfo.id });
            const r1 = DisplayConfigGetDeviceInfo(src);
            const r2 = DisplayConfigGetDeviceInfo(tgt);
            if (r1 !== 0 || r2 !== 0) continue;
            const s = k.decode(src, SRC_NAME);
            const t = k.decode(tgt, TGT_NAME);
            if (!s.viewGdiDeviceName) continue;
            const path = String(t.monitorDevicePath || '').replace(/\0+$/, '');
            const friendly = String(t.monitorFriendlyDeviceName || '').replace(/\0+$/, '');
            if (path) this.displayPathCache.set(String(s.viewGdiDeviceName).toUpperCase(), { path, friendly });
          } finally {
            k.free(src);
            k.free(tgt);
          }
        }
      } finally {
        k.free(pathsPtr);
        k.free(modesPtr);
      }
    } catch { /* 查询失败时回退到 GDI 设备名标识 */ }
    return this.displayPathCache;
  }

  listDisplays() {
    const infos = [];
    const cb = k.register((hMon) => {
      const mi = { cbSize: k.sizeof(MONITORINFOEXW) };
      if (GetMonitorInfoW(hMon, mi)) infos.push(mi);
      return true;
    }, 'GwcMonitorEnumProc *');
    try {
      EnumDisplayMonitors(0, null, cb, 0);
    } finally {
      k.unregister(cb);
    }
    const signature = infos.map(mi => `${String(mi.szDevice || '').replace(/\0+$/, '')}@${mi.rcMonitor.left},${mi.rcMonitor.top},${mi.rcMonitor.right},${mi.rcMonitor.bottom}`).sort().join('|');
    const paths = this.displayPaths(signature);
    const used = new Set();
    const displays = infos.map((mi, index) => {
      const device = String(mi.szDevice || '').replace(/\0+$/, '');
      const numMatch = /DISPLAY(\d+)/i.exec(device);
      const num = numMatch ? numMatch[1] : String(index + 1);
      const mapped = paths.get(device.toUpperCase()) || null;
      let id = mapped?.path ? stableId('mon', mapped.path, `display-${num}`) : `display-${num}`;
      if (used.has(id)) id = `${id}-${index + 1}`;
      used.add(id);
      const name = (mapped?.friendly && mapped.friendly.trim()) || `显示器 ${num}`;
      const primary = !!(mi.dwFlags & MONITORINFOF_PRIMARY);
      return {
        id,
        name,
        primary,
        workArea: {
          x: mi.rcWork.left,
          y: mi.rcWork.top,
          width: mi.rcWork.right - mi.rcWork.left,
          height: mi.rcWork.bottom - mi.rcWork.top,
        },
      };
    });
    // 主显示器优先，其余按物理位置排序，保证界面顺序稳定。
    return displays.sort((a, b) => Number(b.primary) - Number(a.primary) ||
      a.workArea.x - b.workArea.x || a.workArea.y - b.workArea.y);
  }

  getForeground() {
    let hwnd = GetForegroundWindow();
    if (!hwnd) return null;
    const root = GetAncestor(hwnd, GA_ROOT);
    if (root) hwnd = root;
    const title = windowTitle(hwnd) || windowClassName(hwnd);
    const pid = windowPid(hwnd);
    return { hwnd, pid, title, processName: this.processImageName(pid) };
  }

  /** 按标题片段查找可见顶层窗口所属进程（用于用户手动指定监控目标）。 */
  findWindowByTitle(text) {
    const needle = String(text || '').toLowerCase();
    if (!needle) return null;
    for (const hwnd of enumTopWindows()) {
      if (!IsWindowVisible(hwnd)) continue;
      if (windowTitle(hwnd).toLowerCase().includes(needle)) return { pid: windowPid(hwnd), hwnd };
    }
    return null;
  }

  /**
   * 查找游戏窗口：只考虑可见的顶层窗口，优先主进程（mainPid）的窗口，
   * 其次 UnrealWindow 类名与标题特征。titleContains 用于用户手动指定的目标。
   */
  findGameWindow(pids, mainPid = null, options = {}) {
    const pidSet = new Set(Array.isArray(pids) ? pids : [pids]);
    if (!pidSet.size) return null;
    const needle = options?.titleContains ? String(options.titleContains).toLowerCase() : null;
    let best = null;
    let bestScore = -1;
    for (const hwnd of enumTopWindows()) {
      const pid = windowPid(hwnd);
      if (!pidSet.has(pid)) continue;
      if (!IsWindowVisible(hwnd)) continue;
      const title = windowTitle(hwnd);
      if (needle && !title.toLowerCase().includes(needle)) continue;
      const className = windowClassName(hwnd);
      let score = 100;
      if (mainPid !== null && pid === mainPid) score += 60;
      if (title) score += 50;
      if (className === 'UnrealWindow') score += 40;
      if (/fortnite|堡垒之夜/i.test(title)) score += 30;
      if (score > bestScore) {
        bestScore = score;
        best = { hwnd, pid, title, className };
      }
    }
    if (!best) return null;
    const { hwnd } = best;
    const minimized = !!IsIconic(hwnd);
    let rect = null;
    if (!minimized) {
      rect = rectFromRaw(visibleRawRect(hwnd));
      if (rect) this.rememberRect(hwnd, rect);
    }
    if (!rect) rect = this.lastRects.get(hwnd) || null;
    if (!rect) {
      const pl = { length: k.sizeof(WINDOWPLACEMENT) };
      if (GetWindowPlacement(hwnd, pl)) {
        const r = pl.rcNormalPosition;
        rect = rectFromRaw({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      }
    }
    if (!rect) rect = { x: 0, y: 0, width: 0, height: 0 };
    const exStyle = Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
    const topmost = (exStyle & WS_EX_TOPMOST) === WS_EX_TOPMOST;
    return {
      hwnd,
      title: best.title,
      className: best.className,
      rect,
      minimized,
      responsive: this.isResponsive(hwnd),
      topmost,
    };
  }

  rememberRect(hwnd, rect) {
    if (this.lastRects.size > 256) this.lastRects.clear();
    this.lastRects.set(hwnd, rect);
  }

  /**
   * 窗口是否响应：IsHungAppWindow 由系统维护，不向目标发送消息，不会阻塞事件循环。
   * 系统已判定窗口无响应（线程 5 秒内不处理消息）才返回 false。
   */
  isResponsive(hwnd) {
    try {
      return !IsHungAppWindow(hwnd);
    } catch {
      return null;
    }
  }

  isWindowValid(hwnd) {
    return !!hwnd && !!IsWindow(hwnd);
  }

  /**
   * 操作失败后的错误归因。目标进程以管理员权限运行而本后端不是（UIPI）、
   * 或 GetLastError 为拒绝访问时，返回明确的 403 ACCESS_DENIED；否则返回 409 WINDOW_OPERATION_FAILED。
   */
  explainFailure(hwnd, message, errorCode = lastError()) {
    let gap = false;
    try {
      if (this.selfElevated === null) this.selfElevated = tokenElevated(GetCurrentProcess());
      const pid = windowPid(hwnd);
      const handle = pid ? OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) : 0;
      if (handle) {
        try { gap = tokenElevated(handle) === true && this.selfElevated === false; } finally { CloseHandle(handle); }
      }
    } catch { /* ignore */ }
    if (gap || errorCode === ERROR_ACCESS_DENIED) {
      return new AppError(403, 'ACCESS_DENIED',
        `${message}：权限不足。目标窗口所属进程的权限高于本后端，请以相同权限（管理员）运行后端。`);
    }
    return new AppError(409, 'WINDOW_OPERATION_FAILED', `${message}（错误码 ${errorCode}）`);
  }

  frameInsets(hwnd) {
    const zero = { left: 0, top: 0, right: 0, bottom: 0 };
    const wr = rawRect(hwnd);
    if (!wr || !DwmGetWindowAttribute) return zero;
    try {
      const ext = {};
      if (DwmGetWindowAttribute(hwnd, DWM_EXTENDED_FRAME_BOUNDS, ext, k.sizeof(RECT)) !== 0) return zero;
      const norm = v => (Number.isFinite(v) && v > 0 && v <= 64 ? Math.round(v) : 0);
      return {
        left: norm(ext.left - wr.left),
        top: norm(ext.top - wr.top),
        right: norm(wr.right - ext.right),
        bottom: norm(wr.bottom - ext.bottom),
      };
    } catch {
      return zero;
    }
  }

  /**
   * 请求窗口前台显示。只使用 SetForegroundWindow，遵守系统的前台锁：
   * 不附加其他线程的输入队列，也不使用 SwitchToThisWindow 等绕过手段。
   */
  bringToForeground(hwnd) {
    if (GetForegroundWindow() === hwnd) return true;
    try { SetForegroundWindow(hwnd); } catch { /* ignore */ }
    return GetForegroundWindow() === hwnd;
  }

  async layoutWindow(hwnd, rect, activate) {
    if (!IsWindow(hwnd)) throw notFound('TARGET_NOT_FOUND', '游戏窗口已失效');
    if (IsIconic(hwnd) || IsZoomed(hwnd)) {
      ShowWindowAsync(hwnd, SW_RESTORE);
      for (let i = 0; i < 12 && IsWindow(hwnd) && (IsIconic(hwnd) || IsZoomed(hwnd)); i += 1) await sleep(30);
    }
    if (!IsWindow(hwnd)) throw notFound('TARGET_NOT_FOUND', '游戏窗口已失效');
    if (IsIconic(hwnd) || IsZoomed(hwnd)) throw new AppError(409, 'RESTORE_FAILED', '窗口处于最小化或最大化且未能恢复');
    const insets = this.frameInsets(hwnd);
    const outer = {
      x: rect.x - insets.left,
      y: rect.y - insets.top,
      width: rect.width + insets.left + insets.right,
      height: rect.height + insets.top + insets.bottom,
    };
    const ok = SetWindowPos(hwnd, 0, outer.x, outer.y, outer.width, outer.height, SWP_NOZORDER | SWP_NOACTIVATE);
    if (!ok) throw this.explainFailure(hwnd, '窗口位置调整失败');
    // 校验实际结果（比较可见边界，允许 2px 的边框/系统取整误差）
    const actual = rectFromRaw(visibleRawRect(hwnd));
    const tolerance = 2;
    if (!actual || Math.abs(actual.x - rect.x) > tolerance || Math.abs(actual.y - rect.y) > tolerance ||
        Math.abs(actual.width - rect.width) > tolerance || Math.abs(actual.height - rect.height) > tolerance) {
      const info = actual ? `实际 (${actual.x}, ${actual.y}) ${actual.width}×${actual.height}` : '无法读取窗口位置';
      throw new AppError(409, 'LAYOUT_NOT_APPLIED', `窗口未能调整到目标位置（${info}）`);
    }
    this.rememberRect(hwnd, actual);
    if (activate && !this.bringToForeground(hwnd)) {
      throw new AppError(409, 'ACTIVATE_FAILED', '窗口位置已调整，但 Windows 拒绝将窗口切换到前台');
    }
  }

  async minimizeWindow(hwnd) {
    if (!IsWindow(hwnd)) throw notFound('TARGET_NOT_FOUND', '游戏窗口已失效');
    if (IsIconic(hwnd)) return;
    if (!ShowWindowAsync(hwnd, SW_MINIMIZE)) {
      if (!IsWindow(hwnd)) throw notFound('TARGET_NOT_FOUND', '游戏窗口已失效');
      ShowWindow(hwnd, SW_MINIMIZE);
    }
    for (let i = 0; i < 10 && IsWindow(hwnd) && !IsIconic(hwnd); i += 1) await sleep(30);
    if (!IsWindow(hwnd)) throw notFound('TARGET_NOT_FOUND', '游戏窗口已失效');
    if (!IsIconic(hwnd)) throw this.explainFailure(hwnd, '窗口未能最小化，可能无响应或权限不足', 0);
  }

  async restoreWindow(hwnd) {
    if (!IsWindow(hwnd)) throw notFound('TARGET_NOT_FOUND', '游戏窗口已失效');
    const wasMinimized = !!IsIconic(hwnd);
    if (!ShowWindowAsync(hwnd, SW_RESTORE)) {
      if (!IsWindow(hwnd)) throw notFound('TARGET_NOT_FOUND', '游戏窗口已失效');
      ShowWindow(hwnd, SW_RESTORE);
    }
    if (wasMinimized) {
      for (let i = 0; i < 10 && IsIconic(hwnd); i += 1) await sleep(50);
      if (IsIconic(hwnd)) throw new AppError(409, 'RESTORE_FAILED', '窗口未能恢复，可能无响应');
    }
  }

  async setTopmost(hwnd, enabled) {
    if (!IsWindow(hwnd)) throw notFound('TARGET_NOT_FOUND', '游戏窗口已失效');
    const ok = SetWindowPos(hwnd, enabled ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    if (!ok) throw this.explainFailure(hwnd, '设置置顶状态失败');
    const actual = (Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) & WS_EX_TOPMOST) === WS_EX_TOPMOST;
    if (actual !== enabled) {
      throw this.explainFailure(hwnd, enabled ? '窗口未能置顶' : '窗口未能取消置顶', 0);
    }
  }

  // ------------------------------ 资源 ------------------------------

  sampleSystemCpu() {
    const idle = Buffer.alloc(8);
    const kernel = Buffer.alloc(8);
    const user = Buffer.alloc(8);
    if (!GetSystemTimes(idle, kernel, user)) return null;
    const cur = {
      idle: idle.readBigUInt64LE(0),
      kernel: kernel.readBigUInt64LE(0),
      user: user.readBigUInt64LE(0),
    };
    const prev = this.cpuPrev;
    this.cpuPrev = cur;
    if (!prev) return null;
    const dIdle = cur.idle - prev.idle;
    const dKernel = cur.kernel - prev.kernel;
    const dUser = cur.user - prev.user;
    const total = dKernel + dUser;
    if (total <= 0n) return null;
    const busy = total - dIdle;
    if (busy < 0n) return null;
    return clamp(Number((busy * 10000n) / total) / 100, 0, 100);
  }

  sampleSystemMemoryMiB() {
    try {
      const status = { dwLength: k.sizeof(MEMORYSTATUSEX) };
      if (!GlobalMemoryStatusEx(status)) return null;
      const used = Number(status.ullTotalPhys - status.ullAvailPhys);
      return used / (1024 * 1024);
    } catch {
      return null;
    }
  }

  sampleSystem() {
    const gpu = this.gpu.sample();
    return {
      cpuPercent: this.sampleSystemCpu(),
      memoryMiB: this.sampleSystemMemoryMiB(),
      gpuPercent: gpu ? round1(gpu.total) : null,
    };
  }

  sampleProcess(pid) {
    const gpu = this.gpu.sample();
    const gpuPercent = gpu ? round1(clamp(gpu.byPid.get(pid) || 0, 0, 100)) : null;
    const base = { cpuPercent: null, memoryMiB: null, gpuPercent, threads: null, handles: null };
    // 只申请 PROCESS_QUERY_LIMITED_INFORMATION：足够读取 CPU 时间、工作集与句柄数，且不具备读写游戏内存的能力。
    const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (!handle) return base;
    try {
      try {
        const creation = {}, exit = {}, kernel = {}, user = {};
        if (GetProcessTimes(handle, creation, exit, kernel, user)) {
          const cpu = filetimeToBigInt(kernel) + filetimeToBigInt(user);
          const nowMs = Date.now();
          const prev = this.processCpuPrev.get(pid);
          this.processCpuPrev.set(pid, { cpu, at: nowMs });
          if (prev && nowMs > prev.at) {
            const deltaMs = Number(cpu - prev.cpu) / 10000;
            if (deltaMs >= 0) {
              base.cpuPercent = clamp((deltaMs / (nowMs - prev.at)) / this.cores * 100, 0, 100);
            }
          }
          // 清理长时间未采样的进程记录
          if (this.processCpuPrev.size > 32) {
            for (const [key, value] of this.processCpuPrev) {
              if (nowMs - value.at > 60000) this.processCpuPrev.delete(key);
            }
          }
        }
      } catch { /* ignore */ }
      try {
        if (GetProcessMemoryInfo) {
          const pmc = { cb: k.sizeof(PROCESS_MEMORY_COUNTERS) };
          if (GetProcessMemoryInfo(handle, pmc, pmc.cb)) base.memoryMiB = Number(pmc.WorkingSetSize) / (1024 * 1024);
        }
      } catch { /* ignore */ }
      try {
        const count = [0];
        if (GetProcessHandleCount(handle, count)) base.handles = count[0];
      } catch { /* ignore */ }
    } finally {
      CloseHandle(handle);
    }
    return base;
  }

  // ------------------------------ 输入设备 ------------------------------

  friendlyNameForPath(path) {
    const cached = this.nameCache.get(path);
    // 查询失败得到的空名称 10 秒后允许重试，避免设备刚插入时注册表尚未就绪而永久显示通用名称。
    if (cached !== undefined && (cached.name || Date.now() - cached.at < 10000)) return cached.name;
    let name = '';
    try {
      if (RegOpenKeyExW && RegQueryValueExW && RegCloseKey) {
        const cleaned = String(path).replace(/^\\\\\?\\/, '').replace(/#\{[^}]+\}$/, '');
        const parts = cleaned.split('#').filter(Boolean);
        if (parts.length >= 3) {
          const sub = `SYSTEM\\CurrentControlSet\\Enum\\${parts.join('\\')}`;
          const h = [0];
          if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, sub, 0, KEY_READ, h) === 0) {
            try {
              const type = [0];
              const size = [512];
              const buf = Buffer.alloc(512);
              if (RegQueryValueExW(h[0], 'DeviceDesc', null, type, buf, size) === 0) {
                const raw = buf.toString('utf16le', 0, Math.min(size[0], 512)).replace(/\0+$/, '');
                const desc = parseDeviceDesc(raw);
                if (desc && !desc.startsWith('@')) name = desc;
              }
            } finally {
              RegCloseKey(h[0]);
            }
          }
        }
      }
    } catch { /* ignore */ }
    if (this.nameCache.size > 500) this.nameCache.clear();
    this.nameCache.set(path, { name, at: Date.now() });
    return name;
  }

  rawInputDevices() {
    const size = k.sizeof(RAWINPUTDEVICELIST);
    const count = [0];
    GetRawInputDeviceList(null, count, size);
    if (!count[0] || count[0] > 2048) return [];
    const buf = Buffer.alloc(size * count[0]);
    const actual = [count[0]];
    const result = GetRawInputDeviceList(buf, actual, size);
    if (result === 0xffffffff || result === -1 || !actual[0]) return [];
    const list = k.decode(buf, RAWINPUTDEVICELIST, actual[0]);
    const devices = [];
    for (const item of list) {
      if (!item.hDevice) continue;
      try {
        const charCount = [0];
        GetRawInputDeviceInfoW(item.hDevice, RIDI_DEVICENAME, null, charCount);
        if (!charCount[0] || charCount[0] > 2048) continue;
        const strBuf = Buffer.alloc((charCount[0] + 1) * 2);
        const cbSize = [charCount[0] + 1];
        const r = GetRawInputDeviceInfoW(item.hDevice, RIDI_DEVICENAME, strBuf, cbSize);
        if (Number(r) < 0) continue;
        const path = strBuf.toString('utf16le', 0, charCount[0] * 2).replace(/\0+$/, '');
        if (!path) continue;
        const device = { type: item.dwType, path, usagePage: 0, usage: 0 };
        if (item.dwType === RIM_TYPEHID) {
          const infoBuf = Buffer.alloc(32);
          infoBuf.writeUInt32LE(32, 0);
          const infoSize = [32];
          const ir = GetRawInputDeviceInfoW(item.hDevice, RIDI_DEVICEINFO, infoBuf, infoSize);
          if (Number(ir) >= 0 && infoBuf.readUInt32LE(4) === RIM_TYPEHID) {
            device.usagePage = infoBuf.readUInt16LE(20);
            device.usage = infoBuf.readUInt16LE(22);
          }
        }
        devices.push(device);
      } catch { /* 跳过单个异常设备 */ }
    }
    return devices;
  }

  listDevices() {
    const now = Date.now();
    if (this.deviceCache && now - this.deviceCacheAt < 700) return this.deviceCache.map(d => ({ ...d }));
    const devices = [];
    try {
      const raw = this.rawInputDevices();
      const groups = new Map();
      for (const item of raw) {
        let kind = null;
        if (item.type === RIM_TYPEKEYBOARD) kind = 'keyboard';
        else if (item.type === RIM_TYPEMOUSE) kind = 'mouse';
        if (!kind) continue;
        const { vid, pid } = parseHardwareIds(item.path);
        const key = vid && pid ? `${vid}:${pid}` : item.path.replace(/#\{[^}]+\}$/, '');
        const groupKey = `${kind}:${key}`;
        const existing = groups.get(groupKey);
        if (!existing) {
          let name = this.friendlyNameForPath(item.path);
          const label = kind === 'keyboard' ? '键盘' : '鼠标';
          if (!name) name = vid && pid ? `${label} (VID_${vid}&PID_${pid})` : label;
          // 名称可能不是键盘/鼠标（如组合设备的鼠标集合），做温和修正
          if (kind === 'keyboard' && !/键盘|keyboard/i.test(name)) name = `${name}（键盘）`;
          if (kind === 'mouse' && !/鼠标|mouse|pointing/i.test(name)) name = `${name}（鼠标）`;
          groups.set(groupKey, {
            id: `${kind}:${key.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            kind,
            name,
            connected: true,
            batteryPercent: null,
          });
        }
      }
      for (const device of groups.values()) devices.push(device);

      const xinput = this.xinput.list();
      for (const device of xinput) devices.push(device);
      if (xinput.length === 0) {
        // 无 XInput 手柄时，回退列出 Raw Input 中的 HID 游戏手柄
        const seen = new Set();
        for (const item of raw) {
          if (item.type !== RIM_TYPEHID || item.usagePage !== 1 || ![4, 5, 8].includes(item.usage)) continue;
          const { vid, pid } = parseHardwareIds(item.path);
          const key = vid && pid ? `${vid}:${pid}` : item.path.replace(/#\{[^}]+\}$/, '');
          if (seen.has(key)) continue;
          seen.add(key);
          const name = this.friendlyNameForPath(item.path) || (vid && pid ? `游戏手柄 (VID_${vid}&PID_${pid})` : '游戏手柄');
          devices.push({
            id: `hid-gamepad:${key.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            kind: 'controller',
            name,
            connected: true,
            batteryPercent: null,
          });
        }
      }
    } catch (error) {
      this.logger?.warn(`设备枚举部分失败：${error?.message || error}`);
    }
    this.deviceCache = devices;
    this.deviceCacheAt = now;
    return devices.map(d => ({ ...d }));
  }

  // ------------------------------ 后台输入（仅窗口消息） ------------------------------

  postKey(hwnd, code, down) {
    if (!hwnd || !IsWindow(hwnd)) throw new Error('目标窗口已失效');
    const vk = toVirtualKey(code);
    if (vk === null) throw new Error('不支持的按键代码');
    const scan = Number(MapVirtualKeyW(vk, 0)) & 0xff;
    let lParam = 1 | (scan << 16);
    if (EXTENDED_KEYS.has(code)) lParam |= (1 << 24);
    if (!down) lParam = (lParam | 0xc0000000) >>> 0;
    const ok = PostMessageW(hwnd, down ? WM_KEYDOWN : WM_KEYUP, vk, lParam);
    if (!ok) throw this.explainFailure(hwnd, '向目标窗口投递消息失败');
    return true;
  }

  postMouse(hwnd, button, down) {
    if (!hwnd || !IsWindow(hwnd)) throw new Error('目标窗口已失效');
    const table = {
      left: { down: WM_LBUTTONDOWN, up: WM_LBUTTONUP, flag: MK_LBUTTON },
      right: { down: WM_RBUTTONDOWN, up: WM_RBUTTONUP, flag: MK_RBUTTON },
      middle: { down: WM_MBUTTONDOWN, up: WM_MBUTTONUP, flag: MK_MBUTTON },
    };
    const entry = table[button];
    if (!entry) throw new Error('不支持的鼠标按键');
    // 以客户区中心作为点击坐标（仅通过窗口消息投递，不使用全局 SendInput / mouse_event）。
    const rect = {};
    let x = 0;
    let y = 0;
    if (GetClientRect(hwnd, rect)) {
      const width = rect.right - rect.left;
      const height = rect.bottom - rect.top;
      if (width > 0 && height > 0) {
        x = Math.floor(width / 2);
        y = Math.floor(height / 2);
      }
    }
    const lParam = ((y & 0xffff) << 16) | (x & 0xffff);
    const ok = PostMessageW(hwnd, down ? entry.down : entry.up, down ? entry.flag : 0, lParam);
    if (!ok) throw this.explainFailure(hwnd, '向目标窗口投递鼠标消息失败');
    return true;
  }

  // ------------------------------ 通知 / 声音 ------------------------------

  notify(title, message) {
    if (process.platform !== 'win32') return false;
    // 同时运行的 PowerShell 子进程数量有上限，避免通知风暴拉起大量进程。
    if (this.children.size >= MAX_TOAST_CHILDREN) return false;
    const appId = 'GameWindowConsole.Backend';
    const script = [
      "$ErrorActionPreference='Stop'",
      // 在当前用户（HKCU，无需管理员）下注册自己的通知来源，使 Toast 显示为“游戏窗口控制台”而非 PowerShell。
      `$k='HKCU:\\Software\\Classes\\AppUserModelId\\${appId}'`,
      "if(-not (Test-Path $k)){ New-Item -Path $k -Force | Out-Null; New-ItemProperty -Path $k -Name DisplayName -Value '堡垒之夜后台乐高挂机器' -PropertyType String -Force | Out-Null }",
      '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
      "$t=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
      "$n=$t.GetElementsByTagName('text')",
      "$n.Item(0).AppendChild($t.CreateTextNode($env:GWC_TOAST_TITLE)) | Out-Null",
      "$n.Item(1).AppendChild($t.CreateTextNode($env:GWC_TOAST_MESSAGE)) | Out-Null",
      '$toast=[Windows.UI.Notifications.ToastNotification]::new($t)',
      `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${appId}').Show($toast)`,
    ].join('; ');
    try {
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
        windowsHide: true, stdio: 'ignore',
        env: { ...process.env, GWC_TOAST_TITLE: String(title).slice(0, 100), GWC_TOAST_MESSAGE: String(message).slice(0, 300) },
      });
      this.children.add(child);
      const done = () => this.children.delete(child);
      child.on('exit', done);
      child.on('error', done);
      return true;
    } catch {
      return false;
    }
  }

  playSound() {
    try {
      if (PlaySoundW && PlaySoundW('SystemExclamation', 0, 0x00010001 /*ALIAS|ASYNC*/)) return;
    } catch { /* ignore */ }
    try { MessageBeep(0x30); } catch { /* ignore */ }
  }

  // ------------------------------ 生命周期 ------------------------------

  dispose() {
    this.gpu.close();
    for (const child of this.children) {
      try { child.kill(); } catch { /* ignore */ }
    }
    this.children.clear();
  }
}

export default Win32Platform;
