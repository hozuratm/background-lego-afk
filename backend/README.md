# 游戏窗口控制台 · 本机后端

单 PC 游戏窗口管理与状态监控工具的后端部分。服务仅监听 `127.0.0.1:8765`，为现有 Electron / 浏览器前端（`../src`、契约见 `../API.md`）提供 HTTP + WebSocket 接口。

合规边界：后端做进程/窗口枚举与用户手动触发的窗口操作、系统资源监控、输入设备状态读取、规则提醒，并允许向游戏窗口发送键盘等输入（自动按键、自动挂机；当前实现为 **窗口消息 PostMessage** 的后台按键投递）。**禁止项**：注入游戏进程、读取或修改游戏内存、挂钩游戏进程、绕过反作弊/TP/Epic 游戏诚信工具、多开、破解、封号规避。对游戏进程只申请 `PROCESS_QUERY_LIMITED_INFORMATION`，不申请任何读写内存的权限。

---

## 1. 后端架构

```text
┌──────────────────────────── Electron / 浏览器前端 (React) ────────────────────────────┐
│  fetch(X-Window-Console: 1, Origin: game-console://app | http://127.0.0.1:5173)       │
│  WebSocket ws://127.0.0.1:8765/api/events                                             │
└───────────────┬───────────────────────────────────────────────────▲───────────────────┘
                │ HTTP (JSON / 204)                                 │ 事件推送
        ┌───────▼────────┐   Origin/Host/标记头校验  CORS/OPTIONS   │
        │  http.mjs      │──────────────────────────────┐          │
        │  ws.mjs        │  /api/events 握手校验 Origin  │          │
        └───────┬────────┘                              ▼          │
                │                              ┌──────────────────┐│
        ┌───────▼──────────────────────────────┤  EventBus        ││
        │              app.mjs (Backend)       │  version/id/at   ││
        │  ConfigStore  RuleStore  Logger      └──────────────────┘│
        │  Monitor ──► RuleEngine ──► NoticeService ──► Toast/声音 │
        │     │            │                                        │
        │     └──► AutomationManager ──► 目标窗口校验/按键释放       │
        └───────┬───────────────────────────────────────────────────┘
                │ Platform 抽象（可替换，测试注入 MockPlatform）
        ┌───────▼───────────────────────────────────────────────────┐
        │  platform/win32.mjs （koffi FFI → user32/kernel32/dwmapi/ │
        │  psapi/advapi32/pdh/winmm/XInput）                        │
        │  进程快照 · 顶层窗口枚举 · DWM 可见边界 · 显示器 · PDH GPU  │
        │  Raw Input / XInput 设备 · PostMessage 按键 · Toast · 蜂鸣 │
        └───────────────────────────────────────────────────────────┘
```

- **分层**：HTTP/WS 接入层 → 核心编排层（含监控循环、规则、提醒、自动挂机）→ 平台抽象层。`platform` 通过构造函数注入，单元/集成测试使用 `test/helpers/mock-platform.mjs`，真实运行为 `Win32Platform`。
- **监控循环**：默认每 500 ms 执行一次 `monitor.refresh()` → `automation.checkTarget()` → `ruleEngine.check(now)`。各规则按自身 `intervalMs`（500–60000 ms）独立调度。
- **状态缓存与按需刷新**：HTTP 读取接口调用 `backend.fresh()`，缓存超过 1000 ms 时触发共享的单次刷新（并发请求复用同一 Promise）。窗口操作会强制重新枚举并校验句柄有效期。
- **时钟注入**：`now` 可注入，测试可用假时钟精确验证失焦阈值、规则间隔与历史时间戳。
- **优雅退出**：`SIGINT/SIGTERM`、`uncaughtException` 时依次关闭 WebSocket 客户端（code 1001）、HTTP 服务器、停止定时器、释放自动挂机按下的按键、关闭 PDH 查询并结束后台 PowerShell 子进程。

## 2. 项目目录结构

```text
backend/
├── package.json                 # koffi、ws 依赖；start / test 脚本
├── package-lock.json
├── server.mjs                   # 入口：startServer()、信号处理、环境变量
├── src/
│   ├── app.mjs                  # Backend 编排、窗口操作流程、输入冲突判断、资源历史
│   ├── http.mjs                 # 路由、JSON 解析（1 MiB 上限）、CORS、错误映射
│   ├── ws.mjs                   # /api/events WebSocket、Origin 白名单、心跳
│   ├── core/
│   │   ├── errors.mjs           # AppError / 常用错误工厂
│   │   ├── util.mjs             # UUID、ISO 时间、稳定 ID、设备名称解析
│   │   ├── keys.mjs             # KeyboardEvent.code → 虚拟键码映射
│   │   ├── validation.mjs       # 布局/配置/规则/自动挂机/limit 校验（纯函数）
│   │   ├── logger.mjs           # 分级日志、内存环形缓冲、按日期+大小滚动、过期清理
│   │   ├── events.mjs           # EventBus（version/id/at/type + notice）
│   │   ├── store.mjs            # ConfigStore / RuleStore，原子写入 JSON
│   │   ├── monitor.mjs          # 进程/窗口/前台/显示器/资源/设备轮询与状态迁移
│   │   ├── rules.mjs            # evaluateRule 纯函数 + RuleEngine 调度
│   │   ├── notices.mjs          # 提醒历史（100 条）与 Toast/声音投递
│   │   └── automation.mjs       # 自动挂机任务状态机（单任务、超时、释放、取消）
│   └── platform/
│       └── win32.mjs            # Win32Platform（koffi FFI 全部底层封装）
├── test/
│   ├── helpers/mock-platform.mjs
│   ├── validation.test.mjs
│   ├── rules.test.mjs
│   ├── logger-config.test.mjs
│   ├── automation.test.mjs
│   ├── integration.test.mjs
│   └── api.test.mjs
├── data/                        # 运行时生成（已 gitignore）
│   ├── config.json
│   ├── rules.json
│   └── logs/backend-YYYY-MM-DD[.N].log
└── README.md
```

## 3. 技术栈与依赖

| 组件 | 版本/说明 |
| --- | --- |
| Node.js | 24.x（使用内置 `fetch`、`node:test`、ESM） |
| `koffi` | ^2.9（实测 2.16.4），Win32 FFI，附带预编译二进制 |
| `ws` | ^8.18，WebSocket 服务端 |
| 系统 API | `user32.dll`、`kernel32.dll`、`dwmapi.dll`、`psapi.dll`、`advapi32.dll`、`pdh.dll`、`winmm.dll`、`XInput1_4/1_3/9_1_0.dll` |
| 运行环境 | Windows 10/11 x64，Node.js ≥ 22（推荐 24） |

选用 Node.js 的原因：与现有 Electron 前端共用运行时，`npm ci` 即可安装，无需额外 SDK；底层能力全部通过 koffi 调用原生 Win32 API（没有注入、没有原生 hook）。

## 4. 核心模块说明

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 进程识别 | `core/monitor.mjs`、`platform/win32.mjs` | Toolhelp32 快照匹配 `FortniteClient-Win64-Shipping*.exe`（主程序及 `_EAC`/`_BE`/`_EAC_EOS` 子进程），`OpenProcess + GetProcessTimes` 取启动时间；无进程时返回 `running:false`，监控循环捕获异常不崩溃 |
| 窗口管理 | `platform/win32.mjs`、`app.mjs`、`validation.mjs` | `EnumWindows` 只考虑堡垒之夜 PID 的**可见**顶层窗口（优先主进程、`UnrealWindow` 类、含 Fortnite 标题）；`GameWindow.rect` 使用 DWM 可见边界（剔除 Win10/11 不可见边框）；最小化时使用最后已知矩形；`IsHungAppWindow` 判无响应（非阻塞，实测真实卡死窗口约 5 秒后返回 `false`）；窗口操作经互斥队列串行执行；`SetWindowPos`/`ShowWindowAsync` 实现布局、最小化、恢复、置顶；操作前校验 `IsWindow`，失效自动重新枚举 |
| 前台/焦点监控 | `core/monitor.mjs` | `GetForegroundWindow` + 根窗口归属判断；记录失焦起点 `blurSince`（监控内部字段），焦点恢复/窗口丢失时清零 |
| 系统资源 | `platform/win32.mjs`、`core/monitor.mjs` | `GetSystemTimes` 差分算整机 CPU（0–100）；`GlobalMemoryStatusEx` 算已用物理内存；堡垒之夜进程只用 `PROCESS_QUERY_LIMITED_INFORMATION` 句柄做 `GetProcessTimes` 差分 / 核心数归一化、`GetProcessMemoryInfo` 工作集、句柄数；线程数来自进程快照；GPU 用 PDH 英文计数器 `\GPU Engine(*)\Utilization Percentage`，按 GPU（luid）与引擎类型分组求和后取最大值（与任务管理器口径一致，多块 GPU 取最忙的一块），进程 GPU 同样口径；PDH 不可用或失败时 `gpuPercent` 返回 `null`（UI 显示 `—`，不伪造）；历史保留最近 300 采样 |
| 输入设备 | `platform/win32.mjs` | Raw Input (`GetRawInputDeviceList`/`GetRawInputDeviceInfoW`) 枚举键鼠与 HID 手柄，注册表 `DeviceDesc` 取友好名；XInput 1.4/1.3/9.1.0 枚举 0–3 号手柄与粗粒度电量（有线返回 `null`）；单类枚举失败保留其他类别；输入冲突由 `computeInputForeground` 根据前台/最小化/手柄连接计算 |
| 规则引擎 | `core/rules.mjs` | 7 种规则，边沿触发（状态从不满足→满足时提醒一次，恢复后重新武装）；资源与失焦类规则按自身 `intervalMs` 调度，**状态迁移类规则（`process_exit`/`window_hung`/`controller_disconnect`）每个监控周期都评估**，不会被长间隔漏掉；进程在两次评估之间退出并重启（PID 变化）同样提醒；每条规则有 `cooldownMs`（冷却，默认 60 s，`process_exit` 默认 0）与 `lastTriggeredAt`（最近触发时间），冷却期内的重复提醒被抑制；手柄数量没有减少（仅换槽位）不算断开；禁用会重置运行时状态避免补发旧事件 |
| 通知与托盘 | `core/notices.mjs`、`platform/win32.mjs` | 最近 100 条提醒历史；每次提醒推送规则类型事件 + `notification` 事件；按配置用 PowerShell WinRT 发送 Windows Toast（环境变量传参避免注入；使用自己的通知来源 `GameWindowConsole.Backend`，在 `HKCU\Software\Classes\AppUserModelId` 下登记显示名，无需管理员），系统通知与声音有**全局限流**（60 秒内最多 5 次，超出只记录历史）且同时运行的 PowerShell 子进程不超过 3 个，`MessageBeep`/`PlaySound` 声音提醒；托盘与自启由 Electron 主进程负责（前端已有） |
| 自动挂机 | `core/automation.mjs`、`platform/win32.mjs` | 单任务状态机；输入类型支持 `keyboard`（单键重复）、`alternate`（左右两键交替，如先左 A 4 秒再右 D 4 秒循环）、`cycle`（多键顺序循环，如左→右→前→后→空格）、`macro`（键盘鼠标操作录制序列，按步骤循环；步骤数量不设上限）与 `stick`（Windows 后端明确不支持并返回错误）；键盘通过 `PostMessageW(WM_KEYDOWN/WM_KEYUP)` 定向投递到目标窗口句柄（不依赖前台、只影响该窗口）；停止/超时/异常/目标丢失时发送 `WM_KEYUP` 释放按键；每次状态变化推送 `automation_changed` |
| 配置/日志 | `core/store.mjs`、`core/logger.mjs` | `data/config.json`、`data/rules.json` 原子写入（重命名失败时退避重试，仍失败则原地覆盖写入，**绝不先删除原文件**）；损坏时备份为 `.corrupt-<ts>`（最多保留 5 份），配置部分有效时保留有效预设与有效字段；规则最多 100 条；日志 `debug/info/warn/error` 分级、250 ms 批量落盘、按日期命名并按大小轮转（`.1 .2 …`）、按保留天数清理，并限制单日文件数（20）与目录总容量（200 MiB）；不记录任何凭据/令牌 |

## 5. Win32 封装要点（`src/platform/win32.mjs`）

- **DPI 感知**：模块加载后立即调用 `SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)`（失败回退 `SetProcessDPIAware`），所有坐标均为虚拟桌面物理像素，允许负坐标。
- **显示器**：`EnumDisplayMonitors + GetMonitorInfoW` 获取工作区与主屏标记；尝试 `QueryDisplayConfig + DisplayConfigGetDeviceInfo` 通过监视器设备路径生成稳定 ID（`mon-<12位哈希>`）和 EDID 友好名；在远程桌面/虚拟显示等 `QueryDisplayConfig` 失败的环境自动回退为 `display-N` 与 `显示器 N`。
- **窗口定位**：恢复最小化/最大化 → 通过 `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` 计算不可见边框内缩量并反向外扩 `SetWindowPos` 参数，使**可见边界**精确等于请求矩形 → 复核实际位置（2px 容差）→ 需要激活时只调用 `SetForegroundWindow`，遵守系统前台锁（不使用 `AttachThreadInput`、`SwitchToThisWindow` 等绕过手段），被拒绝时返回 `409 ACTIVATE_FAILED`。`activate:false` 时使用 `SWP_NOACTIVATE | SWP_NOZORDER` 保留原前台窗口。
- **无响应检测**：`IsHungAppWindow(hwnd)`，由系统维护、不向目标发送消息、不阻塞事件循环；系统判定窗口线程约 5 秒不处理消息后返回 `false`。
- **权限不足归因**：窗口操作或消息投递失败时，通过令牌提权状态（目标进程为管理员而后端不是，即 UIPI）和 `GetLastError` 判断，返回 `403 ACCESS_DENIED` 并提示以相同权限运行后端；其他失败统一为 `409 WINDOW_OPERATION_FAILED`。
- **显示器热插拔**：显示器设备名/位置签名变化时重建设备路径映射；查询失败（映射为空）每 30 秒重试。
- **最小化/恢复**：使用 `ShowWindowAsync` + 短轮询避免无响应窗口阻塞事件循环；恢复超时返回 `409 RESTORE_FAILED`。
- **CPU/内存/GUP**：`GetSystemTimes`、`GlobalMemoryStatusEx`、`GetProcessTimes`、`GetProcessMemoryInfo`、`GetProcessHandleCount`；PDH 查询在构造时初始化并预热，采样结果缓存 250 ms 避免同一轮重复采集；GPU 实例名形如 `pid_1234_luid_..._eng_..._engtype_3D`，按 luid 与引擎类型分组。
- **设备**：Raw Input 键鼠按 VID/PID 去重（组合设备同一物理收发器只显示一项）；无 XInput 手柄时回退列出 HID 游戏手柄（Usage Page 1，Usage 4/5/8）；设备列表缓存 700 ms。
- **后台按键**：`MapVirtualKeyW` 取扫描码，方向键等设置扩展位；`WM_KEYUP` 设置 bit30/31；不使用 `SendInput`、`keybd_event`、全局钩子或任何跨进程内存操作。

## 6. 本地接口

服务地址 `http://127.0.0.1:8765`，事件 `ws://127.0.0.1:8765/api/events`。字段与语义以 `../API.md` 和 `../src/types.ts` 为准。

**通用约定**

- 每个真实 HTTP 请求必须携带 `X-Window-Console: 1`。
- `Origin` 若存在，只允许 `game-console://app`、`http://127.0.0.1:5173`；无 `Origin` 的非浏览器客户端允许。
- `Host` 只允许 `127.0.0.1` / `localhost` / `[::1]`（含端口）。
- `OPTIONS` 预检返回 204，允许方法 `GET, POST, PUT, DELETE, OPTIONS`，允许头 `X-Window-Console, Content-Type, Authorization`；如带 `Access-Control-Request-Private-Network: true` 则返回 `Access-Control-Allow-Private-Network: true`。
- 成功：返回 JSON 数据；无响应体操作返回 204。失败：`{"code":"...","message":"中文说明"}`，HTTP 状态码语义化。
- **可选访问令牌**：设置环境变量 `GWC_TOKEN` 后，除 `/api/health` 外所有 HTTP 请求必须带 `Authorization: Bearer <token>`，WebSocket 握手带同样的头或查询参数 `?token=`；缺失或错误返回 `401 UNAUTHORIZED`。默认不启用（与当前前端契约兼容），推荐由 Electron 主进程生成随机令牌并通过 preload 注入前端。
- WebSocket 同样校验 Host，最多 16 个并发连接（超出 `503`），发送缓冲积压超过 1 MiB 的慢客户端会被断开。
- 请求体上限 1 MiB；为空视为 `{}`；非法 JSON 返回 `400 INVALID_JSON`。

**接口清单**

| 方法/路径 | 说明 | 响应 |
| --- | --- | --- |
| GET `/api/fortnite/status` | 堡垒之夜进程状态 | `{running, startedAt}` |
| GET `/api/fortnite/window` | 游戏窗口几何与状态 | `GameWindow \| null` |
| GET `/api/foreground-window` | 当前前台窗口 | `{title, isFortnite} \| null` |
| GET `/api/system/displays` | 显示器与工作区 | `Display[]` |
| POST `/api/window/layout` | 应用布局（校验并重新枚举窗口/显示器） | 204 |
| POST `/api/window/minimize` | 最小化 | 204 |
| POST `/api/window/restore` | 恢复（含无响应确认场景） | 204 |
| POST `/api/window/topmost` | `{enabled:boolean}` 置顶开关 | 204 |
| GET `/api/system/resources` | 整机资源 | `Resources` |
| GET `/api/fortnite/resources` | 游戏进程资源 | `Resources \| null` |
| GET `/api/fortnite/resources/history?limit=300` | 资源历史（倒序，1–1000）*扩展* | `{at,system,game}[]` |
| GET `/api/fortnite/resources/stats` | 当前值/平均值/峰值与线程数、句柄数 *扩展* | `{at,samples,system,game}` |
| GET `/api/monitor` | 监控状态 *扩展* | `{paused,target,tickMs}` |
| POST `/api/monitor/pause` · `/resume` | 暂停/恢复监控（托盘菜单可调用）*扩展* | `{paused,target,tickMs}` |
| PUT `/api/monitor/target` | 手动指定监控目标：`{pid}` / `{processName}` / `{titleContains}` 三选一 *扩展* | `{paused,target,tickMs}` |
| DELETE `/api/monitor/target` | 恢复自动识别 Fortnite *扩展* | `{paused,target,tickMs}` |
| GET `/api/input/devices` | 键鼠/手柄设备 | `InputDevice[]` |
| GET `/api/input/foreground` | 输入冲突判断 | `{possibleConflict, message}` |
| GET `/api/input/automation` | 自动挂机状态 | `AutomationStatus` |
| POST `/api/input/automation/start` | 启动任务 | `AutomationStatus` |
| POST `/api/input/automation/stop` | `{runId}` 停止任务 | `AutomationStatus` |
| GET `/api/rules` | 规则列表（含扩展字段 `cooldownMs`、`lastTriggeredAt`） | `Rule[]` |
| POST `/api/rules` | 新增规则（不含 id） | `Rule` |
| PUT `/api/rules/{id}` | 更新规则（不含 id） | `Rule` |
| DELETE `/api/rules/{id}` | 删除规则 | 204 |
| GET `/api/notifications/history?limit=100` | 提醒历史（1–100，倒序） | `Notice[]` |
| POST `/api/notifications/test` | 生成一条测试提醒 *扩展* | `Notice` |
| GET `/api/config` | 读取配置 | `Config` |
| PUT `/api/config` | 校验并保存配置 | `Config` |
| POST `/api/config/import` | 导入配置（请求体即 Config）*扩展* | `Config` |
| POST `/api/config/export` | 导出配置下载 *扩展* | JSON 附件 |
| GET `/api/logs?limit=200&level=` | 日志（倒序，`level` 可空） | `Log[]` |
| DELETE `/api/logs[?files=true]` | 清空内存日志；`files=true` 同时删除日志文件 | 204 |
| POST `/api/logs/export` | `{level: Level \| null}` 导出 | JSON 附件 |
| GET `/api/health` | 健康检查 *扩展* | `{ok, service, time}` |

**错误码**

| HTTP | code | 场景 |
| --- | --- | --- |
| 400 | `INVALID_LAYOUT` / `DISPLAY_NOT_FOUND` | 布局参数非法 / 显示器不存在 |
| 400 | `INVALID_TARGET` / `RULE_LIMIT` | 监控目标参数非法 / 规则数量超过 100 |
| 401 | `UNAUTHORIZED` | 启用 `GWC_TOKEN` 后缺少或错误的令牌 |
| 400 | `INVALID_CONFIG` / `INVALID_RULE` / `INVALID_AUTOMATION` | 配置/规则/任务校验失败 |
| 400 | `INVALID_JSON` / `INVALID_LEVEL` / `INVALID_LIMIT` / `INVALID_PARAM` / `INVALID_RUN_ID` | 请求格式问题 |
| 403 | `FORBIDDEN` / `FORBIDDEN_ORIGIN` / `FORBIDDEN_HOST` | 缺少标记头 / 来源或主机不允许 |
| 403 | `ACCESS_DENIED` | 权限不足（目标进程权限高于后端，UIPI） |
| 404 | `TARGET_NOT_FOUND` / `RULE_NOT_FOUND` / `NOT_FOUND` | 未找到游戏窗口 / 规则 / 路由 |
| 405 | `METHOD_NOT_ALLOWED` | 方法不支持 |
| 409 | `ACTIVATE_FAILED` / `LAYOUT_NOT_APPLIED` / `RESTORE_FAILED` / `WINDOW_OPERATION_FAILED` | 窗口操作失败（含 Windows 拒绝前台） |
| 409 | `AUTOMATION_RUNNING` / `AUTOMATION_TARGET_NOT_ALLOWED` / `RUN_MISMATCH` / `TARGET_UNRESPONSIVE` / `INPUT_DELIVERY_FAILED` | 自动挂机冲突或投递失败 |
| 400 | `UNSUPPORTED_INPUT` / `UNSUPPORTED_BACKGROUND_INPUT` | 请求类型或平台不支持 |
| 413 | `PAYLOAD_TOO_LARGE` | 请求体超过 1 MiB |
| 500 | `INTERNAL_ERROR` | 未预期异常（仅记录日志，不泄露堆栈） |

**WebSocket 事件**

连接 `ws://127.0.0.1:8765/api/events`（握手单独校验 Origin）。事件格式：

```json
{ "version": 1, "id": "uuid", "at": "2026-12-15T06:00:00.000Z", "type": "window_blur",
  "notice": { "id": "uuid", "at": "...", "kind": "window_blur", "severity": "warn", "message": "..." } }
```

`type` 取值：`process_exit`、`window_blur`、`window_hung`、`cpu_high`、`memory_high`、`gpu_high`、`controller_disconnect`、`notification`、`automation_changed`（契约事件）；扩展事件（前端忽略未知类型）：`fortnite.process_started`、`fortnite.process_exited`、`fortnite.window_found`、`fortnite.window_lost`、`window.focus_changed`、`input.device_connected`、`input.device_disconnected`、`resource.threshold_exceeded`、`monitor_changed`。规则提醒会产生一条 `type=规则类型`（带 `notice`）和一条 `type=notification`（带 `notice`）事件；前端按事件 ID 去重并重新采样。服务端每 30 s 发送 Ping 清理失联客户端，断线重连由前端指数退避处理。

**自动挂机约束**

- 参数：`holdMs` 50–10000 整数；`intervalMs` 整数且严格大于 `holdMs`、≤60000；`durationSeconds` 1–14400 整数（最长 4 小时）；按键使用完整 `KeyboardEvent.code` 支持集合（`Space`、`KeyA–Z`、`Digit0–9`、方向键、`F1–F12` 等）；摇杆 `x/y ∈ [-1,1]` 且不能同时为 0。
- 输入类型：`input.kind` 可为 `keyboard`（`{kind:'keyboard',code}`）、`alternate`（`{kind:'alternate',leftCode,rightCode}`，左右按键必须不同；首次向左 `leftCode`，每次松开后在下一个 `intervalMs` 切换到另一方向，各保持 `holdMs`；界面默认 `KeyA`/`KeyD`、`holdMs=4000`、`intervalMs=4200`）、`cycle`（`{kind:'cycle',codes}`，2–8 个互不相同的受支持按键按顺序循环，界面默认 左 `KeyA`→右 `KeyD`→前 `KeyW`→后 `KeyS`→空格 `Space`，`holdMs=4000`、`intervalMs=4200`）、`macro`（`{kind:'macro',steps}`，每步为 `{type:'key',code}` 或 `{type:'mouse',button:'left'|'right'|'middle'}`，至少 1 步、数量不设上限；依次循环投递，每步保持 `holdMs`、间隔 `intervalMs`；界面默认 `holdMs=60`、`intervalMs=200`）或 `stick`（`{kind:'stick',side,x,y}`）。
- 仅当平台可独立投递且存在应答正常的游戏窗口时 `supported=true`；绝不退化为全局前台输入。
- 同一时间只允许一个任务，重复启动 409；停止必须匹配 `runId`，已结束任务的同 `runId` 停止幂等返回当前状态。
- 目标进程退出时任务立即取消；窗口句柄变更或窗口枚举偶发失败时连续 3 次检查都找不到原窗口才取消（`state:"error"`）；手动指定了监控目标时拒绝启动（`AUTOMATION_TARGET_NOT_ALLOWED`），自动按键只作用于自动识别的游戏窗口；到期自动结束（`state:"idle", message:"已达到运行时限"`）；所有结束路径都会释放已按下的键。
- Windows 后端：`supportsKeyboard=true`（PostMessage 的 `WM_KEYDOWN`/`WM_KEYUP` 窗口消息）、`supportsMouse=true`（PostMessage 的 `WM_LBUTTON*`/`WM_RBUTTON*`/`WM_MBUTTON*` 窗口消息，点击坐标为窗口客户区中心）、`supportsStick=false`（请求摇杆返回 `400 UNSUPPORTED_INPUT`，说明需要虚拟手柄驱动）。

## 7. 配置文件格式

`backend/data/config.json`（`PUT /api/config` 与前端 `parseConfig` 规则一致）：

```json
{
  "version": 1,
  "refreshMs": 1500,
  "sound": false,
  "windowsNotifications": false,
  "logLevel": "info",
  "presets": [
    {
      "id": "uuid",
      "name": "单屏小窗",
      "displayId": "display-1",
      "rect": { "x": 1280, "y": 680, "width": 640, "height": 360 },
      "activate": false
    }
  ]
}
```

- `refreshMs` 1000–60000 整数；`logLevel` ∈ `debug|info|warn|error`；预设名称 1–64 字符且 id 唯一；矩形必须为安全整数且宽高为正；`displayId` 仅要求非空字符串（允许导入在另一台机器上保存的布局，应用布局时再校验显示器是否存在）。
- 预设中的 `rect` 为虚拟桌面物理像素，与窗口 `GameWindow.rect`（可见边界）一致，便于「保存当前布局」往返一致。

`backend/data/rules.json`：规则数组。首次运行默认两条：

```json
[
  { "id": "rule-process-exit", "kind": "process_exit", "enabled": true, "threshold": null, "intervalMs": 1500, "cooldownMs": 0 },
  { "id": "rule-window-blur", "kind": "window_blur", "enabled": true, "threshold": 60, "intervalMs": 1500, "cooldownMs": 60000 }
]
```

`cooldownMs`（可选，0–3600000，缺省时 `process_exit` 为 0，其余 60000）为同一规则两次提醒的最短间隔；`lastTriggeredAt` 只在接口响应中返回，不写入文件。

规则阈值规则：`window_blur`（秒）、`cpu_high`/`gpu_high`（0–100 百分比）、`memory_high`（MiB）必须为 >0 有限数值；`process_exit`、`window_hung`、`controller_disconnect` 必须为 `null`。CPU/内存/GPU 阈值针对**堡垒之夜进程资源**。

## 8. 异常处理与日志

- 游戏未运行：所有进程/窗口/资源接口返回 `running:false` / `null`，窗口操作返回 `404 TARGET_NOT_FOUND`，不会 500。
- 窗口句柄失效：操作前 `IsWindow`，失效后强制重新枚举；仍无窗口返回 404。
- 权限/前台锁：`ACTIVATE_FAILED` 等明确中文错误码；平台异常统一映射，不向前端泄露堆栈。
- GPU 不可用：`gpuPercent:null`（各接口约定为 `number | null`），无伪造数据；`gpu_high` 规则在值为 null 时不触发。
- 设备枚举部分失败：平台按类别隔离异常，监控保留上一次有效设备列表；单条设备异常跳过。
- WebSocket 断开：前端自动重连；断线期间事件由状态与历史接口补足。
- 后台任务：所有定时器可取消；进程退出/Ctrl+C 时释放按键并停止任务（前端断连不是唯一停止机制）。
- 隐私：非游戏窗口的前台标题默认只暴露进程名（如 `chrome.exe`），不暴露网页/聊天/文档标题；设置 `GWC_FOREGROUND_TITLES=1` 才返回完整标题。
- 休眠唤醒或系统时间跳变（监控间隔异常）后，失焦计时重新开始，避免误报。
- 日志：内存环形缓冲 5000 条（接口最多返回 1000 条），文件按日 `data/logs/backend-YYYY-MM-DD.log` 批量写入，超过 `maxFileSizeMb`（默认 10 MiB）轮转为 `.1 .2 …`，保留默认 7 天；`DELETE /api/logs` 清空内存日志；日志仅包含运行事件（进程启停、窗口迁移、布局操作、规则变更、任务状态），**不记录账号、令牌、凭据、完整个人信息或按键输入内容以外的敏感数据**（任务日志只记录按键代码与时长参数）。

## 9. 测试方案

### 自动化测试

```powershell
cd backend
npm install
npm test
```

共 75 个用例（`node --test`，均可在无游戏、无手柄的本机运行）：

| 文件 | 覆盖 |
| --- | --- |
| `test/validation.test.mjs` | 窗口矩形校验、布局校验（负坐标/虚拟桌面/目标显示器/宽高/激活参数）、配置校验（版本/间隔/预设重复/名称/ID）、规则校验、自动挂机参数校验、limit/level 解析、按键映射 |
| `test/rules.test.mjs` | 7 类规则的边沿触发、阈值边界与恢复重新武装、失焦阈值与重复抑制、手柄断开（单个/多个/基线/已断开标记）、RuleEngine 按 `intervalMs` 调度、禁用重置不补发 |
| `test/logger-config.test.mjs` | ConfigStore 默认值/保存/重载/损坏回退、RuleStore CRUD/持久化/跳过无效项、Logger 级别过滤/倒序/导出/清空、文件大小滚动、按天清理 |
| `test/automation.test.mjs` | 任务状态与 supported 说明、重复启动 409、按键循环与释放、左右交替模式（先左后右各保持设定时间并循环、停止释放）、多键循环模式（左→右→前→后→空格顺序循环、停止释放）、键盘鼠标操作模式（10 次左键 + 空格顺序循环、停止释放、平台无鼠标能力时拒绝）、runId 校验与幂等停止、到期自动结束、目标退出/窗口句柄变更取消、投递失败错误态、摇杆平台归中 |
| `test/integration.test.mjs` | 使用 MockPlatform + 假时钟模拟：进程启动/退出、窗口最小化/恢复/前台切换/无响应、资源阈值触发（CPU/内存/GPU，含 null 不触发）、手柄连接/断开、通知与声音配置、设备枚举失败保留旧数据、资源历史 |
| `test/hardening.test.mjs` | 规则冷却与重启检测、状态迁移规则不受间隔限制、通知限流、监控暂停/目标/统计/细分事件/休眠重置/标题脱敏、窗口操作互斥、原子写与配置抢救、规则上限、日志批量刷盘与文件数上限、访问令牌、WebSocket 令牌/Host/连接数上限、`Win32Platform` 只读冒烟（Windows） |
| `test/api.test.mjs` | 真实 HTTP/WebSocket 服务（随机端口）：安全校验（标记头/Origin/CORS 预检/Host/413）、全部接口成功与错误路径、规则/配置持久化、日志导出清空、自动挂机 HTTP 流程、WS 推送规则提醒与 automation_changed、非法 Origin 拒绝 |

### 手动测试清单

| 场景 | 步骤 | 预期 |
| --- | --- | --- |
| 游戏未启动 | 启动后端并打开前端实时模式 | 总览显示「未运行/未找到」，接口不报 500，自动挂机显示服务未就绪 |
| 游戏启动后自动识别 | 启动 `FortniteClient-Win64-Shipping.exe` | 500 ms 内进程状态变为运行中、显示运行时长，窗口卡片出现，输入页显示「堡垒之夜在前台」 |
| 窗口移动和缩放 | 窗口布局页切换「全屏前台」「单屏小窗」或手填坐标 | 窗口按物理像素移动缩放；激活可被 Windows 拒绝并显示明确提示；取消激活时当前前台窗口不变 |
| 双显示器布局 | 连接两块显示器，应用「双屏布局」 | 窗口移动到副屏工作区；负坐标（副屏在主屏左侧）生效；断开副屏后该预设显示不可用 |
| 单显示器小窗布局 | 应用「单屏小窗」 | 窗口停靠工作区右下角 640×360，不抢焦点 |
| 进程退出通知 | 启用进程退出规则，关闭游戏 | 收到「堡垒之夜进程已退出」提醒，历史新增一条，无重复 |
| 窗口失焦提醒 | 启用失焦规则（阈值 10 s），把其他窗口切到前台并保持 10 s | 达到阈值弹出一条提醒并带声音/系统通知（若已开启），切回游戏后再次失焦可再次提醒 |
| 窗口无响应 | 用调试器挂起游戏窗口进程（或在允许的测试窗口上模拟） | 窗口状态显示无响应并提醒一次；恢复后状态恢复 |
| 手柄连接状态 | 连接/断开 XInput 手柄 | 输入页显示手柄与电量（无线粗粒度/有线未知）；断开触发「手柄断开」提醒；无 XInput 时回退列出 HID 手柄 |
| 自动挂机 | 在允许模拟输入的测试窗口/环境中启动键盘任务、切换前台后停止或等待超时 | 目标窗口收到按键消息；切换前台不改为全局输入；停止/超时/目标关闭后按键已释放；摇杆请求返回明确不支持错误 |
| 配置导入导出 | 设置页保存预设并导出；清空后导入该 JSON；再导入非法 JSON | 合法配置恢复并持久化；非法文件提示「配置格式无效」且原配置不变 |
| 日志导出 | 设置页按级别筛选、导出、清空 | 导出内容仅含所选级别且按时间倒序；清空后列表为空；`data/logs/` 仍保留文件日志 |
| 托盘与自启 | 在 Electron 中勾选桌面设置 | 由 Electron 主进程处理（前端现有功能），与后端互不影响 |

## 10. 本地运行与打包

```powershell
# 1. 安装依赖（首次）
cd backend
npm install
cd ..

# 2. 启动后端（默认 http://127.0.0.1:8765，数据目录 backend/data）
npm run backend
# 或：cd backend; npm start

# 3. 启动前端（另开终端）
npm ci
npm run build
npm start
```

环境变量：`GWC_PORT`（端口，默认 8765）、`GWC_DATA_DIR`（数据目录，默认 `backend/data`；该目录不可写时自动改用 `%LOCALAPPDATA%\GameWindowConsole\data`）、`GWC_TOKEN`（可选访问令牌）、`GWC_TICK_MS`（监控周期，250–5000，默认 500；`config.refreshMs` 仅是前端刷新间隔）、`GWC_FOREGROUND_TITLES=1`（返回完整前台标题）。前端 `src/api.ts` 固定访问 8765 端口。

打包建议：

- 桌面分发（已实现）：仓库根目录 `electron-builder.yml` 通过 `extraResources` 把后端最小运行时（`server.mjs`、`src/`、`ws`、仅 `win32_x64` 的 `koffi.node`）放到 `resources/backend`；Electron 主进程 `electron/backend-supervisor.cjs` 以 `ELECTRON_RUN_AS_NODE=1` + `process.execPath` 启动 `resources/backend/server.mjs`，通过 `GWC_DATA_DIR` 指向 `app.getPath('userData')/backend`、`GWC_TOKEN` 传入每次启动生成的随机令牌、`GWC_CONTROL_STDIN=1` 启用 stdin `shutdown` 优雅关闭，并在 `before-quit` 时等待子进程退出与端口释放。打包命令：`npm ci && npm --prefix backend ci && npm run dist`。
- 独立分发：使用 Node 单可执行文件（SEA）或 `pkg` 将 `server.mjs` 打包为 `gwc-backend.exe`；koffi 的 `build/koffi/win32_x64` 原生模块需保留在可执行文件同级目录。
- 开机自启后端：可由 Electron 登录项一起拉起，或注册任务计划程序（`node server.mjs`，工作目录 `backend`）。
- 对本机其他进程的隔离：已支持可选令牌 `GWC_TOKEN`。启用时需要前端在请求头加 `Authorization`（当前前端未内置，需由 Electron preload 注入），因此默认关闭。

## 11. 已知限制

1. **后台输入能力有限**：键盘仅通过 `PostMessageW(WM_KEYDOWN/WM_KEYUP)` 向目标窗口投递窗口消息，适用于处理窗口消息的应用/测试窗口；使用 Raw Input/DirectInput 的游戏通常不会读取该消息。**手柄摇杆不支持后台投递**（标准 XInput 为系统全局状态，定向投递需要虚拟手柄驱动如 ViGEmBus，本项目未集成）；请求摇杆时明确返回 `UNSUPPORTED_INPUT`。后端不会退化为全局 `SendInput`。
2. **前台激活受系统限制**：Windows 前景锁可能拒绝后台进程的 `SetForegroundWindow`，此时布局已应用但接口返回 `409 ACTIVATE_FAILED`；后端不会用线程输入附加等手段绕过。
3. **显示器稳定 ID**：`QueryDisplayConfig` 在部分远程桌面/虚拟显示环境返回错误 87，此时回退为 `display-N`（随系统显示编号变化，拔插后可能改变，开发机即属此情形）；正常物理机使用监视器设备路径哈希，热插拔后自动重建映射。
4. **GPU 采样**：依赖 PDH `\GPU Engine(*)\Utilization Percentage`（WDDM 2.0+ 与英文计数器，`PdhAddEnglishCounterW` 在中文系统同样可用）；不可用时返回 `null`。按 GPU 与引擎类型分组后取最大值，口径接近任务管理器，但仍可能有细微差异。
5. **设备枚举**：键鼠按 VID/PID 去重，同型号多只设备可能合并为一项；名称来自注册表 `DeviceDesc`（系统语言决定中英文）；非 XInput 手柄仅有 Raw Input 回退；只列出当前连接设备，不保留已断开设备条目；XInput 电量仅低/中/满/空四档（映射 20/60/100/0），有线为 `null`。
6. **首个采样值**：CPU/进程 CPU 百分比需要两次采样差分，服务刚启动或游戏刚启动后的首个 ~500 ms 可能为 `null`。
7. **窗口无响应检测**：依赖系统的挂起判定，窗口线程约 5 秒不处理消息后才会报告无响应（与 Windows 的“未响应”标记一致）。
8. **Toast 通知**：通过 PowerShell WinRT 以自有 AppId 发送（首次发送时在 HKCU 登记显示名）；脚本以隐藏窗口异步执行，失败不会影响主流程。Toast 的实际弹出效果依赖系统通知与专注助手设置，开发机上只验证了脚本退出码。
9. **平台**：仅在 Windows 10/11 x64 与 Node.js 24 上验证；Linux/macOS 不适用。
10. **并发**：单实例设计，数据文件无跨进程锁；请勿同时启动多个后端实例访问同一 `data` 目录（端口冲突也会阻止第二个实例）。

## 12. 合规声明

本工具仅用于窗口管理、系统与进程资源监控、输入设备状态展示、提醒以及用户手动触发的辅助操作。

- 不注入游戏进程，不读取或修改游戏内存，不挂钩游戏或系统输入，不绕过反作弊、TP、Epic 游戏诚信工具。
- 不提供多开、破解、封号规避功能。
- 允许向游戏窗口发送键盘等输入（自动按键、自动挂机），后端只向自动识别的目标窗口投递窗口消息，不会切换到全局前台输入。是否符合所玩游戏的服务条款由使用者自行判断。
