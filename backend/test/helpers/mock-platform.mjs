import { AppError } from '../../src/core/errors.mjs';

export const defaultDisplays = () => [
  { id: 'mon-a', name: '显示器 1', primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  { id: 'mon-b', name: '显示器 2', primary: false, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
];

/**
 * 可编程的模拟平台，用于接口/规则/自动化测试。
 * 模拟进程启停、窗口状态、前台切换、资源阈值与设备连接/断开。
 */
export class MockPlatform {
  constructor(options = {}) {
    this.clock = options.clock || { now: () => Date.now() };
    this.displays = options.displays || defaultDisplays();
    this.processes = [];
    this.window = null;
    this.foreground = { hwnd: 9001, pid: 9001, title: '桌面', };
    this.systemResources = { cpuPercent: 10, memoryMiB: 8000, gpuPercent: 20 };
    this.gameResources = { cpuPercent: 5, memoryMiB: 3000, gpuPercent: 10 };
    this.devices = [
      { id: 'keyboard:usb', kind: 'keyboard', name: 'USB 键盘', connected: true, batteryPercent: null },
      { id: 'mouse:usb', kind: 'mouse', name: 'USB 鼠标', connected: true, batteryPercent: null },
      { id: 'xinput-0', kind: 'controller', name: 'Xbox 手柄 1', connected: true, batteryPercent: 80 },
    ];
    this.calls = [];
    this.actions = [];
    this.notifications = [];
    this.sounds = 0;
    this.disposed = false;
    this.denyActivate = false;
    this.nextHwnd = 1000;
    this.failNextKeyDown = false;
    this.background = {
      supported: options.supportsBackground !== false,
      supportsKeyboard: true,
      supportsMouse: options.supportsMouse !== false,
      supportsStick: options.supportsStick === true,
      reason: null,
      mouseReason: '当前后端不支持后台鼠标按键投递',
      stickReason: '当前后端不支持后台手柄摇杆投递',
      keyDown: (hwnd, code) => {
        if (this.failNextKeyDown) {
          this.failNextKeyDown = false;
          throw new Error('模拟投递失败');
        }
        this.actions.push({ type: 'keyDown', hwnd, code, at: this.clock.now() });
      },
      keyUp: (hwnd, code) => {
        this.actions.push({ type: 'keyUp', hwnd, code, at: this.clock.now() });
      },
      mouseDown: (hwnd, button) => {
        this.actions.push({ type: 'mouseDown', hwnd, button, at: this.clock.now() });
      },
      mouseUp: (hwnd, button) => {
        this.actions.push({ type: 'mouseUp', hwnd, button, at: this.clock.now() });
      },
      stick: (hwnd, side, x, y) => {
        this.actions.push({ type: 'stick', hwnd, side, x, y, at: this.clock.now() });
      },
      stickReset: (hwnd, side) => {
        this.actions.push({ type: 'stickReset', hwnd, side, at: this.clock.now() });
      },
    };
  }

  // ---- 测试控制 ----
  startGame({ pid = 4242, name = 'FortniteClient-Win64-Shipping.exe', startedAt = new Date(this.clock.now() - 60000), hwnd } = {}) {
    this.processes = [
      { pid, name, startedAt },
      { pid: pid + 1, name: 'FortniteClient-Win64-Shipping_EAC.exe', startedAt },
    ];
    const id = hwnd ?? (this.nextHwnd += 1);
    this.window = {
      hwnd: id, pid, title: 'Fortnite', className: 'UnrealWindow',
      rect: { x: 100, y: 100, width: 800, height: 600 },
      minimized: false, responsive: true, topmost: false,
    };
    this.foreground = { hwnd: id, pid, title: 'Fortnite' };
    return this.window;
  }

  exitGame() {
    this.processes = [];
    const hwnd = this.window?.hwnd;
    this.window = null;
    if (this.foreground && this.foreground.hwnd === hwnd) {
      this.foreground = { hwnd: 9001, pid: 9001, title: '桌面' };
    }
  }

  destroyWindow() {
    const hwnd = this.window?.hwnd;
    this.window = null;
    if (this.foreground && this.foreground.hwnd === hwnd) {
      this.foreground = { hwnd: 9001, pid: 9001, title: '桌面' };
    }
  }

  focusGame() {
    if (!this.window) throw new Error('no game window');
    this.foreground = { hwnd: this.window.hwnd, pid: this.window.pid, title: this.window.title, processName: 'FortniteClient-Win64-Shipping.exe' };
  }

  focusOther(title = '其他游戏', processName = 'other-game.exe') {
    this.foreground = { hwnd: 9002, pid: 9002, title, processName };
  }

  setDevice(id, connected) {
    const device = this.devices.find(d => d.id === id);
    if (device) device.connected = connected;
  }

  addDevice(device) {
    this.devices.push(device);
  }

  removeDevice(id) {
    this.devices = this.devices.filter(d => d.id !== id);
  }

  // ---- 平台接口 ----
  findProcesses() {
    return this.processes.map(p => ({ ...p }));
  }

  findGameWindow(pids) {
    if (!this.window) return null;
    const set = new Set(Array.isArray(pids) ? pids : [pids]);
    if (!set.has(this.window.pid)) return null;
    const { displayId: _ignored, ...rest } = this.window;
    return { ...rest, rect: { ...this.window.rect } };
  }

  getForeground() {
    return this.foreground ? { ...this.foreground } : null;
  }

  listDisplays() {
    return this.displays.map(d => ({ ...d, workArea: { ...d.workArea } }));
  }

  isWindowValid(hwnd) {
    return !!this.window && this.window.hwnd === hwnd;
  }

  async layoutWindow(hwnd, rect, activate) {
    this.calls.push({ method: 'layoutWindow', hwnd, rect: { ...rect }, activate });
    if (!this.window || this.window.hwnd !== hwnd) throw new AppError(404, 'TARGET_NOT_FOUND', '未找到游戏窗口');
    this.window.rect = { ...rect };
    this.window.minimized = false;
    if (activate) {
      if (this.denyActivate) throw new AppError(409, 'ACTIVATE_FAILED', '窗口位置已调整，但 Windows 拒绝将窗口切换到前台');
      this.focusGame();
    }
  }

  async minimizeWindow(hwnd) {
    this.calls.push({ method: 'minimizeWindow', hwnd });
    if (!this.window || this.window.hwnd !== hwnd) throw new AppError(404, 'TARGET_NOT_FOUND', '未找到游戏窗口');
    this.window.minimized = true;
    if (this.foreground.hwnd === hwnd) this.focusOther('桌面');
  }

  async restoreWindow(hwnd) {
    this.calls.push({ method: 'restoreWindow', hwnd });
    if (!this.window || this.window.hwnd !== hwnd) throw new AppError(404, 'TARGET_NOT_FOUND', '未找到游戏窗口');
    this.window.minimized = false;
  }

  async setTopmost(hwnd, enabled) {
    this.calls.push({ method: 'setTopmost', hwnd, enabled });
    if (!this.window || this.window.hwnd !== hwnd) throw new AppError(404, 'TARGET_NOT_FOUND', '未找到游戏窗口');
    this.window.topmost = enabled;
  }

  sampleSystem() {
    return { ...this.systemResources };
  }

  sampleProcess(pid) {
    if (!this.window || this.window.pid !== pid) return null;
    return { ...this.gameResources };
  }

  listDevices() {
    return this.devices.map(d => ({ ...d }));
  }

  notify(title, message) {
    this.notifications.push({ title, message });
    return true;
  }

  playSound() {
    this.sounds += 1;
  }

  dispose() {
    this.disposed = true;
  }
}
