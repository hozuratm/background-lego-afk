# 堡垒之夜后台乐高挂机器

**中文名：堡垒之夜后台乐高挂机器**（英文仓库名：Background Lego AFK，GitHub：`hozuratm/background-lego-afk`）

Windows 单 PC 游戏窗口管理和状态监控工具，提供实时连接模式和本地演示模式。

## 1. 前端产品需求补充

- 绿色为正常，黄色为警告，红色为异常，灰色为未检测、未运行或未知。颜色均配文字。后端断开时清理采样数据，保留页面和本地配置。
- 产品名与桌面/开始菜单快捷方式名称为“堡垒之夜后台乐高挂机器”（旧版“游戏窗口控制台”快捷方式在升级安装时自动清理，旧版用户数据目录会迁移到新目录）。应用图标使用 `src/assets/app-icon.png`（生成 `build/icon.ico` 与侧栏品牌图标）；界面隐藏后端连接状态、启动/失败提醒、演示模式入口与日志面板，页面“设置与日志”更名为“设置”。界面采用 Windows 11 Fluent 2 原生桌面风格：浅色 Mica 风格背景、分组导航侧栏与左侧强调条、圆角卡片、Fluent 按钮/输入框/复选框、状态胶囊与 InfoBar 提示；全部使用本地系统字体和内联 SVG 图标，不依赖外部资源。
- 工作区布局采用虚拟桌面物理像素，允许负坐标。全屏前台预设铺满工作区并请求激活窗口，游戏独占全屏由游戏自己控制。双屏预设需要检测到副屏。
- 自动挂机由用户选择输入类型（键盘鼠标操作 / 键盘按键 / 左右交替移动 / 左右前后+空格交替 / 手柄摇杆）、配置保持时间、间隔和运行时限（1–14400 秒，最长 4 小时），然后确认启动。页面默认进入“键盘鼠标操作”录制模式：点击“开始录制”后可录制键盘按键与鼠标左/右/中键点击，步骤数量不设上限，可删除单步或清空；每步按“每步保持时间/步骤间隔”循环执行，适用于“点击 10 次鼠标左键再按一次空格”等组合操作。左右交替移动模式默认先向左（A）4 秒、再向右（D）4 秒循环（切换周期 4200 ms）；左右前后+空格交替模式默认按 左（A）→右（D）→前（W）→后（S）→空格（Space） 的顺序循环，每个按键 4 秒（切换周期 4200 ms）；各按键可分别通过“录制按键”捕获键盘输入或从下拉框选择。输入页提供按键录制：点击录制按钮后按下目标键即自动填入，Esc 取消。运行中从任意页面都可停止。状态查询失败时，保留上次已知任务的停止入口并标记状态未确认。
- 演示模式通过内存模拟采样、窗口动作、提醒规则、日志及任务。桌面设置只在 Electron 实时模式可改。演示配置与实时配置分开。
- 界面提示自动挂机和模拟输入可能违反游戏平台规则并导致账号受限。真实后台输入在目标明确允许的环境中联调。

## 2. 页面信息架构

| 页面 | 内容与操作 |
| --- | --- |
| 总览 | 进程、窗口、前台、系统与游戏资源、设备和最近提醒（不显示后端连接状态、演示模式入口） |
| 窗口布局 | 当前几何、目标显示器、内置与自定义预设、保存当前布局、最小化、恢复、置顶 |
| 监控提醒 | 规则新增、编辑、启停、删除，声音、系统通知和最近 100 条提醒 |
| 输入设备 | 键鼠和手柄、手柄电量、输入冲突、自动挂机模式（单键 / 左右交替移动 / 摇杆）、按键录制与启停 |
| 设置 | 自启、托盘、刷新间隔、配置导入导出、风险提示（界面不显示后端连接状态与日志信息） |

## 3. 组件树

```text
App
├── Sidebar → 页面链接
├── Topbar → 连接 / 演示 / 全局停止
├── Page
│   ├── Dashboard → ResourcePanel → ResourceRow
│   ├── Layouts → 当前窗口 / 布局表单 / 预设
│   ├── Rules → 规则列表 / 编辑 / 通知 / 历史
│   ├── Input → 设备 / 前台冲突 / 自动挂机
│   └── Settings → 桌面 / 服务连接 / 配置 / 日志
└── Toast
```

公共组件包括 Panel、Status、Field、Check、Action、Empty 和 Confirm。useConsole 管理连接、轮询、配置、命令反馈和自动挂机状态。

## 4. 路由

Hash 路由分别为 `#/dashboard`、`#/layouts`、`#/rules`、`#/input`、`#/settings`。初始或未知地址打开总览。Electron 与浏览器共用路由。

## 5. 项目目录

```text
electron/                  主进程、preload、桌面设置 IPC、后端进程托管（backend-supervisor.cjs）
src/main.tsx               应用壳及导航
src/{Dashboard,Layouts,Rules,Input,Settings}.tsx
src/{ui.tsx,style.css}     公共组件和样式
src/useConsole.ts          连接与轮询、反馈和配置
src/{types,api}.ts         API 类型、HTTP 和 WebSocket
src/{demo,model}.ts        演示数据和校验
tests/smoke.cjs            Electron 界面冒烟测试（演示模式）
tests/backend-smoke.cjs    Electron 托管真实后端 + 令牌认证 + 页面连接冒烟测试
scripts/                   make-icon.mjs、stage-backend.mjs、verify-installed.ps1
electron-builder.yml       EXE（NSIS x64）打包配置
build/installer.nsh        NSIS 卸载清理（自启项与残留进程）
docs/                      安装态验收记录模板与干净 Windows 验收清单
test/backend-supervisor.test.mjs  后端进程管理器测试
API.md                     后端契约和联调示例
backend/                   本机后端（Node.js + Win32 FFI）：HTTP/WebSocket、监控、规则、自动挂机
backend/README.md          后端架构、接口、配置、测试、运行与限制说明
```

## 6. 技术选型和依赖

React、TypeScript、Vite、Electron。版本由 package-lock.json 锁定。使用 Electron 沙盒和最小化的 IPC 处理自启和托盘。原生 Fetch 和 WebSocket 用于后端连接，默认访问本机 8765 端口。Electron 最小窗体 1024×700。

## 7. 核心页面代码

五个页面位于 `src`。窗口操作成功后按真实返回值重新采样。输入页在启动前校验任务参数和服务能力。窗口无响应的恢复、清空日志和启动后台输入均需要确认。

## 8. API 类型定义

`src/types.ts` 维护请求响应字段、空值、规则类型和事件枚举。完整路径和关键 JSON 示例见 [API.md](API.md)。

## 9. API 请求封装

`src/api.ts` 将请求集中于 `Api`，统一处理连接失败、HTTP 错误、请求超时和取消。界面普通操作使用共享加载状态与反馈。

## 10. WebSocket 事件处理

`subscribeLive` 负责连接、事件类型检查、最近 256 个事件 ID 去重、指数退避重连和释放资源。有效事件触发采样与当前日志或提醒页刷新。默认 1500 ms 轮询，配置范围 1000–60000 ms。每轮请求结束后才调度下一轮。

## 11. 配置和日志

服务连接时读取与更新后端配置，本机缓存最近通过本机保存的设置。离线修改仅保存在本机。重连时显示服务端配置，离线修改不会自动覆盖它。需要迁移时，可在离线模式导出配置，再连接后导入。桌面设置独立保存在 Electron 本机。日志支持按级别筛选、刷新、JSON 导出和确认后清空。

## 12. 运行与联调

在项目目录运行以下命令，建议使用 Node.js 24。

```powershell
npm ci
npm run build
npm start
```

`npm start` 启动 Electron 主进程，由主进程托管后端：不依赖系统 Node，每次启动生成随机访问令牌（经环境变量 `GWC_TOKEN` 传给后端，经受限 IPC 提供给渲染层），数据目录为用户目录 `%APPDATA%\游戏窗口控制台\backend`，并轮询 `http://127.0.0.1:8765/api/health` 校验服务名。后端启动中或失败时页面会显示“后端正在启动…”或“后端启动失败：原因”，可在设置页重试。主进程同时负责单实例锁、异常重启（最多 3 次）与退出时优雅关闭。

浏览器开发模式运行 `npm run dev`，访问终端提示的本机地址；此时不由 Electron 托管后端，需要单独启动一个无令牌后端（仅用于本机浏览器联调）：

```powershell
cd backend
npm install
cd ..
npm run backend
```

注意：单独启动的后端与 `npm start` 托管的后端都监听 `127.0.0.1:8765`，二者不要同时运行；已有进程占用 8765 时 Electron 会提示端口被占用而不会误连。后端测试运行 `npm run backend:test`，详细说明见 [backend/README.md](backend/README.md)。自启（安装态注册 `electron.app.游戏窗口控制台` + `--hidden`）与托盘在 Electron 中验证。

### 打包 Windows EXE

```powershell
npm ci
npm --prefix backend ci
npm run dist
```

产物为 `release/game-window-console-<version>-x64-setup.exe`（NSIS x64，按用户安装，无需管理员）。`npm run dist:dir` 只生成 `release/win-unpacked` 便于快速验证。打包内容：`app.asar` 仅含 `dist`、`electron`、`index.html`、`package.json`；后端以真实文件放在 `resources/backend`（含 `ws` 与仅 `win32_x64` 的 `koffi.node`，排除 `backend/test`、`backend/data` 与其他平台二进制）。离线构建需为 Electron 与 electron-builder 预置缓存，或设置 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR`。安装态验收见 `docs/RELEASE_CHECKLIST_WIN.md` 与 `docs/ACCEPTANCE_TEMPLATE.md`。

## 13. 测试清单

| 运行方式 | 覆盖 |
| --- | --- |
| `npm run build` | TypeScript 严格检查、前端生产构建 |
| `npm run test:browser` | 使用 Windows Edge 运行相同的页面交互测试，可用 CONSOLE_SMOKE_BROWSER 指定 Chromium 浏览器 |
| `npm run test:smoke` | Electron 页面加载、沙盒渲染、路由、窗口最小化和恢复、规则创建、输入页左右交替/左右前后+空格交替模式默认 4 秒、键盘鼠标操作录制（10 次左键 + 空格）与按键录制/Esc 取消、后台任务确认取消与启动、全局停止、日志清空（演示模式） |
| `npm run test:smoke:backend` | Electron 主进程托管真实后端、健康校验、令牌鉴权（HTTP/WS）、页面显示“后端已连接 / WebSocket 已连接”、日志不含令牌 |
| `npm run test:supervisor` | 后端进程管理器：端口占用（其他服务/本服务实例）、健康校验、自动重启与上限、启动超时、优雅关闭与端口释放、失败原因脱敏 |
| `npm run test:autostart` | 开发态/安装态开机自启注册读回（测试后恢复原状态） |
| `npm run backend:test` | 后端 75 个用例（含 stdin 关闭通道的生命周期测试） |
| `scripts/verify-installed.ps1` | 安装态审计：安装包 SHA-256、系统/DPI/硬件、安装文件检查、自启项、进程与端口、脱敏日志、`--backend-smoke` |
| 手工演示 | 1024×700 及高 DPI 布局、Tab/Enter 键操作、双屏和小窗预设、规则阈值边界、配置导出导入与非法文件、日志筛选导出 |
| 真实后端联调 | 连接失败与重连、WS 掉线、窗口几何与热插拔、GPU 缺失、通知投递、托盘和自启 |
| 授权测试窗口 | 背景任务隔离、前台切换、失去投递目标、任务超时、服务断连、按键释放和摇杆归中（仅“自有测试窗口验证”，不宣称真实游戏可接收后台输入） |
| 安装态 | 干净 Windows 10/11 x64 按 `docs/RELEASE_CHECKLIST_WIN.md` 执行，记录写入 `docs/ACCEPTANCE_TEMPLATE.md` 副本 |

## 14. 后端接口清单和数据格式

[API.md](API.md) 包含 HTTP、WebSocket、错误格式、坐标和资源口径，以及后台输入任务的启停与失效约定。实际进程采样、窗口操作、提醒发送和输入投递由本机后端执行。

