const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, nativeTheme, net, protocol } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BackendSupervisor } = require('./backend-supervisor.cjs');

const dist = path.resolve(__dirname, '../dist');
const page = 'game-console://app/index.html';
const isConsoleSmoke = process.argv.includes('--console-smoke');
const isBackendSmoke = process.argv.includes('--backend-smoke');
const isAutostartSmoke = process.argv.includes('--autostart-smoke');
const isSmoke = isConsoleSmoke || isBackendSmoke || isAutostartSmoke;
const AUTO_START_FLAG = '--hidden';
const startHidden = process.argv.includes(AUTO_START_FLAG);
const defaultShell = () => ({ autoStart: false, trayEnabled: false, minimizeToTray: false });

// 冒烟测试使用隔离的 userData，避免与正在运行的安装版争用单实例锁；必须在请求单实例锁之前设置。
if (isSmoke) {
  app.setPath('userData', path.join(app.getPath('temp'), 'game-window-console-smoke-' + process.pid));
}

// 产品名从“游戏窗口控制台”改为“堡垒之夜后台乐高挂机器”后，userData 目录随之变化；
// 首次启动时把旧目录中的后端配置/规则/日志、桌面设置与界面本地存储迁移到新目录。
function migrateLegacyUserData() {
  try {
    const appData = app.getPath('appData');
    const legacy = path.join(appData, '游戏窗口控制台');
    const current = app.getPath('userData');
    if (legacy === current || fs.existsSync(current) || !fs.existsSync(legacy)) return;
    fs.mkdirSync(current, { recursive: true });
    for (const name of ['backend', 'desktop-settings.json', 'Local Storage']) {
      const from = path.join(legacy, name);
      if (!fs.existsSync(from)) continue;
      try { fs.cpSync(from, path.join(current, name), { recursive: true }); } catch (error) {
        console.error(`[migrate] 迁移 ${name} 失败：${error?.message || error}`);
      }
    }
  } catch (error) {
    console.error(`[migrate] 迁移旧用户数据失败：${error?.message || error}`);
  }
}
if (!isSmoke) migrateLegacyUserData();

// 单实例：第二个实例只唤起已有窗口，不再启动第二个后端。
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  run();
}

function run() {
  protocol.registerSchemesAsPrivileged([{
    scheme: 'game-console',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  }]);
  // 每次启动生成新的访问令牌，只保存在主进程内存、子进程环境变量和受限 IPC 中，绝不写入日志。
  const authToken = crypto.randomBytes(32).toString('hex');
  let supervisor = null;
  let backendStatus = { state: 'stopped', reason: null, attempt: 0, pid: null };
  let window;
  let tray;
  let shell = defaultShell();
  let quitting = false;
  let shutdownStarted = false;
  let shutdownDone = false;
  const backendLog = {
    info: message => console.log(`[backend] ${message}`),
    warn: message => console.warn(`[backend] ${message}`),
  };

  function backendEntry() {
    return app.isPackaged
      ? path.join(process.resourcesPath, 'backend', 'server.mjs')
      : path.join(__dirname, '..', 'backend', 'server.mjs');
  }

  function iconPath() {
    return app.isPackaged
      ? path.join(process.resourcesPath, 'icon.ico')
      : path.join(__dirname, '..', 'build', 'icon.ico');
  }

  function settingsFile() {
    return path.join(app.getPath('userData'), 'desktop-settings.json');
  }

  function loadDesktopSettings() {
    const loaded = defaultShell();
    try {
      const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
      for (const key of Object.keys(loaded)) if (typeof raw?.[key] === 'boolean') loaded[key] = raw[key];
    } catch { /* 首次启动或文件损坏时使用默认值 */ }
    // 开机自启以系统注册表的实际状态为准，避免与任务管理器中的禁用操作不一致。
    loaded.autoStart = currentAutoStart();
    return loaded;
  }

  function saveDesktopSettings(next) {
    try {
      const file = settingsFile();
      const tmp = `${file}.tmp-${process.pid}`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, file);
    } catch (error) {
      throw new Error(`无法保存桌面设置：${error?.message || error}`);
    }
  }

  function loginItemOptions() {
    // 开发态（electron .）与安装态使用不同的启动路径：
    // 安装态直接注册安装后的 exe；开发态注册 electron.exe 并附带应用目录参数。
    if (app.isPackaged) return { path: process.execPath, args: [AUTO_START_FLAG] };
    return { path: process.execPath, args: [app.getAppPath(), AUTO_START_FLAG] };
  }

  function currentAutoStart() {
    try {
      return !!app.getLoginItemSettings(loginItemOptions()).openAtLogin;
    } catch {
      return false;
    }
  }

  function applyAutoStart(enabled) {
    app.setLoginItemSettings({ openAtLogin: enabled, ...loginItemOptions() });
    if (currentAutoStart() !== enabled) throw new Error('无法更新开机自启设置');
  }

  function setBackendStatus(status) {
    backendStatus = status;
    if (window && !window.isDestroyed()) window.webContents.send('backend:status', status);
  }

  function startBackend() {
    if (supervisor) return;
    supervisor = new BackendSupervisor({
      entry: backendEntry(),
      dataDir: path.join(app.getPath('userData'), 'backend'),
      token: authToken,
      logger: backendLog,
    });
    supervisor.on('status', setBackendStatus);
    backendStatus = supervisor.status();
    supervisor.start();
  }

  function isTrustedSender(event) {
    const frame = event.senderFrame;
    return !!window && !window.isDestroyed() && event.sender === window.webContents && !frame?.parent &&
      frame?.url.split('#')[0] === page;
  }

  function show() {
    if (!window || window.isDestroyed()) createWindow(false);
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  function updateTray() {
    if (!shell.trayEnabled) {
      tray?.destroy();
      tray = undefined;
      return;
    }
    if (tray) return;
    try {
      const file = iconPath();
      tray = new Tray(fs.existsSync(file) ? file : nativeImage.createEmpty());
    } catch (error) {
      console.error(`[tray] 创建托盘图标失败：${error?.message || error}`);
      return;
    }
    tray.setToolTip('堡垒之夜后台乐高挂机器');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开控制台', click: show },
      { label: '退出', click: () => app.quit() },
    ]));
    tray.on('double-click', show);
  }

  function loadSmoke(name) {
    return app.isPackaged
      ? require(path.join(process.resourcesPath, 'smoke', name))
      : require(path.join(__dirname, '..', 'tests', name));
  }

  function createWindow(showWindow) {
    const visible = showWindow ?? (!isSmoke && !(startHidden && shell.trayEnabled));
    const icon = iconPath();
    window = new BrowserWindow({
      width: 1280, height: 850, minWidth: 1024, minHeight: 700,
      show: visible,
      icon: fs.existsSync(icon) ? icon : undefined,
      backgroundColor: '#f3f3f3', autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('did-finish-load', () => {
      if (!window.isDestroyed()) window.webContents.send('backend:status', backendStatus);
    });
    window.on('minimize', event => {
      if (!tray || !shell.minimizeToTray) return;
      event.preventDefault();
      window.hide();
    });
    window.on('close', event => {
      if (quitting || !tray) return;
      event.preventDefault();
      window.hide();
    });
    window.loadURL(page).then(async () => {
      if (isConsoleSmoke) {
        await loadSmoke('smoke.cjs')(window.webContents);
        console.log('Electron 界面冒烟测试通过');
        app.exit(0);
      } else if (isBackendSmoke) {
        await loadSmoke('backend-smoke.cjs')({ window, supervisor, token: authToken, status: () => backendStatus });
        console.log('Electron 后端冒烟测试通过');
        app.exit(0);
      }
    }).catch(error => {
      console.error(error);
      if (isSmoke) app.exit(1);
    });
  }

  function runAutostartSmoke() {
    try {
      const previous = currentAutoStart();
      applyAutoStart(true);
      if (!currentAutoStart()) throw new Error('启用开机自启后读回为 false');
      const info = app.getLoginItemSettings(loginItemOptions());
      const launchItems = (info.launchItems || []).map(item => ({ name: item.name, path: item.path, args: item.args }));
      applyAutoStart(false);
      if (currentAutoStart()) throw new Error('关闭开机自启后读回为 true');
      if (previous !== currentAutoStart()) applyAutoStart(previous);
      console.log('AUTOSTART_SMOKE_OK ' + JSON.stringify({ packaged: app.isPackaged, launchItems }));
      app.exit(0);
    } catch (error) {
      console.error('AUTOSTART_SMOKE_FAIL ' + (error?.message || error));
      app.exit(1);
    }
  }

  app.on('second-instance', () => show());
  app.on('before-quit', event => {
    quitting = true;
    if (shutdownDone) return;
    event.preventDefault();
    if (shutdownStarted) return;
    shutdownStarted = true;
    (async () => {
      try {
        tray?.destroy();
        tray = undefined;
      } catch { /* ignore */ }
      try { await supervisor?.stop(); } catch (error) { console.error(`[backend] 停止失败：${error?.message || error}`); }
      shutdownDone = true;
      app.quit();
    })();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    nativeTheme.themeSource = 'light';
    protocol.handle('game-console', request => {
      const { hostname, pathname } = new URL(request.url);
      if (hostname !== 'app' || request.method !== 'GET' ||
          !/^\/(?:index\.html|assets\/[A-Za-z0-9_.-]+\.(?:js|css|png|jpg|jpeg|svg|webp|ico))$/.test(pathname)) {
        return new Response(null, { status: 404 });
      }
      return net.fetch(pathToFileURL(path.join(dist, pathname.slice(1))).href);
    });
    if (isAutostartSmoke) {
      runAutostartSmoke();
      return;
    }
    shell = isSmoke ? defaultShell() : loadDesktopSettings();
    ipcMain.handle('shell:settings', (event, next) => {
      if (!isTrustedSender(event)) throw new Error('无效请求来源');
      if (!next || ['autoStart', 'trayEnabled', 'minimizeToTray'].some(key => typeof next[key] !== 'boolean')) {
        throw new Error('无效的桌面设置');
      }
      const previous = shell;
      const previousLogin = currentAutoStart();
      const updated = { autoStart: next.autoStart, trayEnabled: next.trayEnabled, minimizeToTray: next.minimizeToTray };
      try {
        if (previousLogin !== updated.autoStart) applyAutoStart(updated.autoStart);
        shell = updated;
        if (!isSmoke) saveDesktopSettings(shell);
        updateTray();
      } catch (error) {
        shell = previous;
        try { if (currentAutoStart() !== previousLogin) applyAutoStart(previousLogin); } catch { /* ignore */ }
        updateTray();
        throw error;
      }
    });
    ipcMain.handle('backend:get-status', () => backendStatus);
    ipcMain.handle('backend:retry', () => {
      if (!supervisor) return backendStatus;
      return supervisor.retry();
    });
    ipcMain.handle('auth:get-token', event => {
      if (!isTrustedSender(event)) throw new Error('无效请求来源');
      return authToken;
    });
    if (!isConsoleSmoke) startBackend();
    if (!isSmoke && shell.trayEnabled) updateTray();
    createWindow();
  });
}
