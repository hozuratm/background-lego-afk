# Windows 前后端联调与安装包验收

## 证据与联调顺序

2026-12-15 现场验证使用独立临时目录、真实 Win32 后端和 `src/api.ts`。Node 加载前端 API 层后成功读取快照、配置、规则、日志和任务状态，WebSocket 建连成功。游戏未启动，窗口为空，检测到 1 台显示器、6 个输入设备，配置版本为 1，任务 idle。后端 69/69 测试通过，前端 TypeScript 检查通过。真实 Electron Origin、游戏运行中的输入效果和安装态尚待验证。仓库内未找到独立 JSON Schema 或历史故障原始日志，以下依据 `backend/src/core/validation.mjs`、两份 API 说明、实现、测试及本次临时服务日志。

| 顺序 | 执行内容与阶段通过条件 |
|---|---|
| 1 身份与连接 | Vite 和 Electron 分别连接临时数据目录启动的服务。health 返回正确服务名，再用受保护的 config 验证 HTTP 鉴权，单独验 WS 握手。 |
| 2 只读监控 | 游戏未启动 → 进程出现 → 窗口出现 → 切换前台。逐项对照进程、资源、设备、窗口与时间，确认“服务在线”和“游戏未运行”可以同时成立。 |
| 3 配置与规则 | 创建规则，保存预设，导出再导入，重启后核对数值。触发一次提醒，对齐历史、WS 和日志。 |
| 4 窗口操作 | 用自有测试窗口在单屏和负坐标副屏应用布局，核对移动、置顶、最小化、恢复与前台保持。全部操作以读回实际窗口为准。 |
| 5 任务与故障 | 用 MockPlatform 验证启动、跨页停止、目标消失、到期、并发与错误。Windows 上分别记录平台投递结果、目标应用接收结果及前台是否受影响。 |
| 6 安装态 | 在干净 Windows 上从安装包重复启动、连接、托盘、重启恢复、退出和升级。保存版本、环境、实际结果及日志。 |

## 接口测试用例

路径统一省略 `/api`。JSON 成功默认 200。操作返回 204 时响应体为空。写入和删除用例只使用隔离测试数据。记录请求、状态码、业务 code、页面结果和读回状态。标有扩展的接口可在服务层验收。

| 接口 | 正常断言 | 边界或失败断言 |
|---|---|---|
| GET /health（扩展） | ok、service、time 正确 | 缺标记头 403，启用令牌后仍允许健康检查 |
| GET /fortnite/status | 启动后 running=true，核对 startedAt | 未运行 false/null，服务在线 |
| GET /fortnite/window | 矩形、显示器、焦点、响应和置顶与现场一致 | 进程存在但无窗口时返回 null，禁用操作 |
| GET /foreground-window | 切换前台，核对 isFortnite 和默认脱敏标题 | 无可读前台时接受 null |
| GET /system/displays | 主副屏 ID、工作区与负坐标正确 | 拔副屏后旧预设提示重新选择 |
| GET /system/resources | CPU/GPU 为百分比，内存为 MiB | 首帧或不可用 GPU 为 null，显示未知，保留真实 0 |
| GET /fortnite/resources | 与整机采样区分，核对进程内存 | 进程退出后返回 null |
| GET /fortnite/resources/history（扩展） | limit=1/300，倒序且不超过限制 | 0、1001 或文字返回 400 INVALID_LIMIT |
| GET /fortnite/resources/stats（扩展） | 固定样本核对当前、平均、峰值、样本数 | 空有效样本的统计值为 null，未运行 game=null |
| POST /window/layout | 有效 rect、displayId、activate=false → 204，复读几何和前台 | 失效屏 400 DISPLAY_NOT_FOUND，越界 INVALID_LAYOUT，目标丢失 404，激活失败 409 后核对位置是否已变 |
| POST /window/minimize | {} → 204，读回 minimized=true | 请求期间目标关闭 404，权限不足按 ACCESS_DENIED 展示 |
| POST /window/restore | 从最小化恢复 → 204，读回状态 | 无响应先确认，取消不发请求，执行失败展示原因 |
| POST /window/topmost | enabled=true/false 各读回一次 | 字符串代替布尔值 400，失效目标 404 |
| GET /monitor（扩展） | 核对 paused、target、tickMs | 暂停时仍显示服务在线，区别采样停止与网络故障 |
| POST /monitor/pause（扩展） | paused=true | 重复暂停状态一致，检查任务状态与采样时间 |
| POST /monitor/resume（扩展） | paused=false，新样本出现 | 重复恢复不产生重复提醒 |
| PUT /monitor/target（扩展） | 单一测试 pid 读回成功 | 多个选择器 400 INVALID_TARGET，任务运行中 409 AUTOMATION_RUNNING |
| DELETE /monitor/target（扩展） | target=null，恢复自动识别 | 任务运行时 409，原状态保持 |
| GET /input/devices | 核对键鼠、手柄与电量 | 热拔设备允许从列表消失，有线电量 null 与 0% 分别显示 |
| GET /input/foreground | 前台切换，读回冲突标记与原因 | 无法判断时 possibleConflict=null |
| GET /input/automation | 核对状态、runId、endsAt | 无窗口 supported=false，查询失败时保留上次 runId 的停止入口 |
| POST /input/automation/start | 模拟平台启动返回 running、ID、期限和状态事件 | 重复启动 409，无窗口 404，保持时间等于间隔 400，Windows 摇杆 UNSUPPORTED_INPUT，手动指定目标 409 |
| POST /input/automation/stop | 匹配 runId 停止，最近已结束 ID 再停验证幂等 | 缺 ID 400 INVALID_RUN_ID，旧 ID 遇新任务 409 RUN_MISMATCH，保持新任务 |
| GET /rules | 读取规则和扩展冷却字段 | 空列表正常，未知可选字段容忍 |
| POST /rules | 七类规则逐项创建，读回服务端 ID 与默认冷却 | 阈值 101%、间隔 499 ms、状态规则非 null 阈值均报 INVALID_RULE，第 101 条报 RULE_LIMIT |
| PUT /rules/{id} | 编辑阈值、启停，复读冷却值 | 无效参数保持原值，未知 ID 返回 RULE_NOT_FOUND |
| DELETE /rules/{id} | 204 后列表移除 | 再删 404，刷新列表 |
| GET /notifications/history | limit=1 对齐仪表盘，100 条以内倒序 | 空数组为空态，101 返回 INVALID_LIMIT |
| POST /notifications/test（扩展） | 返回 Notice，对齐历史及事件的 notice.id | 系统通知禁用时仍能看到内部记录，分别记录系统送达结果 |
| GET /config | 默认 version=1，重启读回修改值 | 沙盒数据目录中载入损坏文件，核对备份、恢复值与日志 |
| PUT /config | 保存完整合法配置，重读一致 | refreshMs=999、版本错误、重复预设 ID 或 201 个预设 → INVALID_CONFIG，原值保持 |
| POST /config/import（扩展） | 中文和负坐标配置导入后读回一致 | 非法 JSON 400，超过 1 MiB 返回 413 |
| POST /config/export（扩展） | 下载可解析 JSON，重新导入语义等价 | 断连或出错禁止把错误响应保存为有效配置 |
| GET /logs | 空筛选和单一 level 核对倒序、limit | 非法 level/limit 报 400，无匹配为空数组 |
| POST /logs/export | level=null 和 warn 分别下载并解析，逐项核对 | 空结果仍是合法数组，非法级别返回 INVALID_LEVEL |
| DELETE /logs | 默认 204，内存列表清空，磁盘日志保留 | 取消确认无请求，仅在测试目录验证 files=true 的文件删除语义 |
| WS /events | 两种合法 Origin，收到 version/id/at/type，通知与历史关联 | 错 Origin 403，错令牌 401，连接上限 503，坏 JSON、重复 ID、未知版本、断线均不崩溃 |

公共用例覆盖 OPTIONS 的 204、允许头和来源，生产来源 `game-console://app`、开发来源 `http://127.0.0.1:5173`、标记头 `X-Window-Console: 1`。缺标记或非法来源/Host 返回 403，受保护接口错令牌返回 401，未知路径 404，错误方法 405，内部错误 500。前端配置文件导入实际走 PUT，导出取前端配置，应与后端两个扩展接口做双向往返验证。

## 正常和异常流程

正常流程从首次快照开始，保存原窗口预设，再应用小窗、切换前台，检查窗口读回和输入冲突提示。配置失焦规则并跨过阈值，按 notice.id 对齐提醒、历史和日志。恢复窗口后再次跨阈值，验证冷却期和重新触发。跨页停止模拟任务并核对后端状态，重启后验证配置和规则持久化。

失败流程保留用户草稿，展示 HTTP 状态和业务原因，再读取受影响对象。ACTIVATE_FAILED 可能已完成移动，分别读位置与前台。启动超时先查任务，删除超时先查列表，导入超时先读配置，避免自动重放写操作。停止出现 RUN_MISMATCH 时展示当前任务，禁止自动停止新 ID。

## 字段兼容和故障恢复

| 当前差异或故障 | 所需行为及验收断言 |
|---|---|
| 前端写死 8765，HTTP/WS 未传 GWC_TOKEN，异常仅保留 message | 使用同一启动配置和凭据管理两条通道。前端保存 status、code、message，区分超时、401、权限拒绝和离线。health 成功且 config 为 401 时提示鉴权失败。 |
| `snapshot()` 的 Promise.all 使单路失败清空整页 | 服务健康与卡片分别记录，旧数据标出最后成功时间。令资源接口单独返回 500，设备、前台和其他卡片继续可读。 |
| Windows 内部区分键盘与摇杆，对外只给总 supported，手动目标也可能报告 true。前端仅允许 idle 启动，后端允许错误恢复后显式重试 | 增加可选分输入能力与禁用原因。旧后端采取保守展示，允许用户在重新核对目标后重试。物理手柄已连接、定向摇杆可用、目标收到输入分别验证。 |
| 配置 `version=1`，前端校验宽于后端 | 共享合法与非法样本。预设≤200、ID 长 1–128、显示器 ID 长 1–256、名称非空且≤64，宽高 1–32768，坐标和边界为安全整数。应用时再查显示器和虚拟桌面。未知版本保留原文件并提示升级。区分 null、缺字段与 0，保持 MiB、%、ms、s 单位。 |
| 规则扩展 cooldownMs、lastTriggeredAt | 前者可写，更新时保留。后者只读，写入时剔除。响应忽略未知可选字段，必需字段类型错误记为该接口协议错误。用自定义冷却值验证编辑及启停往返。 |
| 同一提醒可有多个事件 ID，窗口/设备等扩展事件前端当前忽略 | 按 event.id 去重传输，按 notice.id 去重提醒，合并高频刷新。兼容未来 type，未知版本降级轮询。读回状态为最终依据。 |
| 后端重启或命令执行中断线 | 标记旧数据过期、任务未知。先验证服务身份和认证，再重读配置、规则、监控目标、窗口、任务和当前实例历史。废弃旧 runId，恢复后不自动启动任务。离线草稿与服务端配置比对后再决定覆盖。 |
| 仅 WS 掉线 | HTTP 继续轮询，显示事件通道离线。现有重连从 1 秒退避到 15 秒，当前 onopen 只更新标志。重连需立即校准快照、任务和历史，补齐断线期间仍可查到的记录。 |
| 未启动、只有进程、窗口消失或重新出现 | 页面区分三种状态，保留系统与设备数据。目标消失立即禁用窗口操作，出现后重新枚举。后端对进程退出立即结束任务，对窗口暂失经连续三次检查确认，界面以状态查询结论为准。 |
| 权限不足、失去响应、显示器/设备拔出 | 显示中文原因及错误码，必要时确认恢复。旧显示器预设需要重新绑定。断开事件与当前设备列表分别展示。 |
| UI 表示清空全部日志，后端默认仅清内存 | 标明清除范围，磁盘删除单独确认。保存排障证据后在临时数据目录验证。 |

## Windows .exe 放行标准

1. 锁文件干净构建产出版本化 x64 安装文件，记录版本和 SHA-256。安装内容包含渲染资源、主进程、preload、后端及 ws/koffi 原生依赖，在安装态实际加载成功。当前项目脚本仅构建前端，桌面入口尚未托管服务。
2. 在无全局 Node/npm 的干净 Windows 10/11 x64 标准用户环境，首次离线启动进入可操作页面，配置与日志写入用户目录。验证中文路径、升级保留规则与预设、卸载后自启和托盘清理。
3. 主进程管理后端就绪、退出和异常恢复。端口占用、重复启动和服务崩溃分别有可诊断结果，不能误连或终止其他服务。关闭应用后核对所拥有的子进程、端口和托盘均释放。
4. 从安装态验证 HTTP/WS 认证、断线恢复、自启、托盘、1024×700、高 DPI、单屏小窗和双屏负坐标。读回布局与预期一致，激活被拒绝时正确报告部分成功。
5. 验证采样缺失、游戏未启动、窗口消失、任务超时与跨页停止。若产品声称目标游戏能接收后台输入，须提供目标实际接收且前台未受影响的证据。Windows 当前摇杆按能力不可用验收。
6. 验收记录附安装包哈希、Windows 版本、DPI、硬件、步骤、预期与实际、脱敏日志。启动失败、误投输入、任务状态误报、写请求重放、配置丢失、退出残留后端均阻断发布。安装包当前待验。


## 实施状态（2026-12-16）

以下为代码与开发机自动化验证结果；**干净 Windows 10/11 x64 安装态验收仍待人工执行**，按 `docs/RELEASE_CHECKLIST_WIN.md` 与 `docs/ACCEPTANCE_TEMPLATE.md` 记录。

- B2 主进程托管后端：`electron/backend-supervisor.cjs` 用 `ELECTRON_RUN_AS_NODE=1` + `process.execPath` 启动后端，数据目录为 `app.getPath('userData')/backend`；启动前检查端口占用（其他服务 / 另一个本服务实例均拒绝误连），轮询 `/api/health` 并校验 `service === "game-window-console-backend"`；异常退出最多重启 3 次；`before-quit` 通过 stdin `shutdown` 优雅关闭，超时强杀并等待端口释放；`requestSingleInstanceLock` 单实例。前端在就绪前显示“后端正在启动…”或“后端启动失败：原因”，设置页可重试。
- B4 认证贯通：主进程每次启动生成随机令牌，环境变量传给后端，通过受限 IPC（校验主窗口来源）供渲染层获取；前端 HTTP 带 `Authorization: Bearer`，WebSocket 带 `?token=`；无/错令牌返回 401，非法 Origin/Host 返回 403；日志与页面不出现令牌。
- B1 打包：新增 `electron-builder.yml`、`scripts/stage-backend.mjs`、`scripts/make-icon.mjs`、`build/icon.ico` 与 `npm run dist`。`app.asar` 仅含前端构建产物、主进程与 preload；后端置于 `resources/backend`（含 `ws` 与 `win32_x64/koffi.node`，已排除 `backend/test`、`backend/data` 与其他平台 koffi）。开发机已验证 `release/win-unpacked/game-window-console.exe --backend-smoke` 通过（真实 koffi 加载、令牌鉴权、页面与 WebSocket 连接；该验证针对 0.1.0 构建；0.1.1 及之后打包时本机旧实例占用 8765，因此新版本仅重跑 `--console-smoke` 与全部后端测试），并产出 `release/game-window-console-0.1.3-x64-setup.exe`（SHA-256 `9940a87880e3eaf831581e70dc854994b9cda2accfb22c2b03efdfa00cf295e5`；0.1.1 新增输入页按键录制与“左右交替移动”模式（先左 A 4 秒、再右 D 4 秒循环）；0.1.2 将运行时限上限提高到 14400 秒（4 小时）；0.1.3 新增“左右前后+空格交替”五键循环模式（左 A→右 D→前 W→后 S→空格 Space，每个按键 4 秒、切换周期 4200 ms）；0.1.4 新增“键盘鼠标操作”录制模式（默认进入录制，支持键盘按键与鼠标左/右/中键，步骤数量不设上限，按步骤循环执行，可组合“10 次左键 + 空格”等操作）；0.1.5 界面升级为 Windows 11 Fluent 2 原生桌面风格（浅色主题、分组导航侧栏、圆角卡片、Fluent 控件与状态胶囊，内联 SVG 图标，不引用外部字体或 CDN）；0.1.6 UI 更名为“堡垒之夜后台乐高挂机器”，应用图标改为用户提供图标（`src/assets/app-icon.png` → `build/icon.ico`、侧栏品牌图标），隐藏界面中的后端连接状态/提醒、演示模式入口，设置页更名为“设置”并隐藏日志与服务连接信息）；0.1.7 将 productName 与快捷方式名称改为“堡垒之夜后台乐高挂机器”，安装时清理旧名快捷方式并迁移旧版 userData/开机自启项）。
- B3 自启/托盘/卸载：安装态注册 `process.execPath` + `--hidden`（注册表值名 `electron.app.游戏窗口控制台`）；开发态注册 electron.exe + 应用目录；支持 `--hidden` 且有托盘时隐藏启动；桌面设置持久化到 `userData/desktop-settings.json`；托盘与窗口图标使用 `build/icon.ico`；`build/installer.nsh` 在卸载时结束残留进程并删除 HKCU Run 自启项。开发机已验证打包态 `--autostart-smoke` 注册/读回/清理通过，NSIS 安装与卸载实测仍待干净环境验收。
- B5 验收脚本：新增 `tests/backend-smoke.cjs`、`scripts/verify-installed.ps1`、`docs/ACCEPTANCE_TEMPLATE.md`、`docs/RELEASE_CHECKLIST_WIN.md`。后台输入能力在文档中仅记为“自有测试窗口验证”。
- 自动化结果（开发机）：`npm run backend:test` 73/73；`npm run test:supervisor` 8/8；`npm run test:smoke` 通过；`npm run test:smoke:backend` 在开发态与 `release/win-unpacked` 均通过；`npm run test:autostart` 开发态与打包态通过。令牌、真实游戏接收与干净系统安装/卸载/自启重启效果仍待人工验收。
