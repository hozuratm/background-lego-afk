# 本机后端接口

服务地址为 `http://127.0.0.1:8765`，事件地址为 `ws://127.0.0.1:8765/api/events`。前端和后端以 `src/types.ts` 为共享字段规范。

## 请求与响应

请求携带 `X-Window-Console: 1`。有请求体时使用 `Content-Type: application/json`。成功响应直接返回 JSON 数据，文中标为无响应体的操作使用 204。错误采用适当的 HTTP 状态码，响应示例为 `{"code":"TARGET_NOT_FOUND","message":"未找到游戏窗口"}`。时间使用带时区的 ISO 8601 字符串。列表按时间倒序，未提供的可选测量值使用 `null`。

服务仅监听 loopback。浏览器开发时允许来源 `http://127.0.0.1:5173`，Electron 使用 `game-console://app`。CORS 逐个验证来源，响应中允许请求头 `X-Window-Console, Content-Type` 及所需方法。处理 OPTIONS 预检，并验证真实请求的 Origin 和标记头。WebSocket 握手独立检查 Origin。上线前按发行方式增加本机客户端身份认证。来源和静态标记用于限制浏览器跨站调用，不能认证本机进程。

| 方法与路径 | 请求体或参数 | 200/204 响应 |
| --- | --- | --- |
| GET /api/fortnite/status | — | FortniteStatus |
| GET /api/fortnite/window | — | GameWindow 或 null |
| POST /api/window/layout | Layout | 204 |
| POST /api/window/minimize | {} | 204 |
| POST /api/window/restore | {} | 204 |
| POST /api/window/topmost | { enabled: boolean } | 204 |
| GET /api/foreground-window | — | Foreground 或 null |
| GET /api/system/resources | — | Resources |
| GET /api/fortnite/resources | — | Resources 或 null |
| GET /api/system/displays | — | Display[] |
| GET /api/input/devices | — | InputDevice[] |
| GET /api/input/foreground | — | InputForeground |
| GET /api/input/automation | — | AutomationStatus |
| POST /api/input/automation/start | AutomationProfile | AutomationStatus |
| POST /api/input/automation/stop | { runId: string } | AutomationStatus |
| GET /api/rules | — | Rule[] |
| POST /api/rules | Rule 去除 id | Rule |
| PUT /api/rules/{id} | Rule 去除 id | Rule |
| DELETE /api/rules/{id} | — | 204 |
| GET /api/notifications/history | limit=1 或 100 | Notice[] |
| GET /api/config | — | Config |
| PUT /api/config | Config | 保存后的 Config |
| GET /api/logs | limit=200&level= | Log[] |
| POST /api/logs/export | { level: Level 或 null } | JSON 下载内容 |
| DELETE /api/logs | — | 204 |

## 采样和窗口

```json
{
  "displayId": "monitor-a",
  "rect": { "x": -1600, "y": 24, "width": 640, "height": 360 },
  "activate": false
}
```

`rect` 使用 Windows 虚拟桌面的物理像素。显示器返回工作区和稳定 ID。后端在执行前重新验证当前目标窗口和显示器，处理 DPI 和窗口边框，定位窗口由后端负责。使用 `activate: false` 时保留已有前台窗口。请求激活被 Windows 拒绝时返回明确错误或失败说明。采样 CPU 和 GPU 范围 0–100，CPU 以整机算力归一化，内存单位 MiB。响应示例 `{"cpuPercent":4.5,"memoryMiB":3184,"gpuPercent":null}`。

输入冲突是后端的判断结果，可返回 `{"possibleConflict":null,"message":"系统未提供设备归属信息"}`。设备返回稳定 ID、类别、名称、连接状态及可选电量。前台窗口响应包含 `title` 和 `isFortnite`。

## 自动挂机与后台输入

启动示例为 `{"input":{"kind":"keyboard","code":"Space"},"holdMs":100,"intervalMs":3000,"durationSeconds":300}`。左右交替移动使用 `{"kind":"alternate","leftCode":"KeyA","rightCode":"KeyD"}` 作为 input（先按 leftCode 保持 holdMs，松开后在下一个 intervalMs 按 rightCode 保持 holdMs，左右循环；leftCode 与 rightCode 必须为不同且受支持的按键，默认界面为 A/D、holdMs=4000、intervalMs=4200）。多键循环使用 `{"kind":"cycle","codes":["KeyA","KeyD","KeyW","KeyS","Space"]}` 作为 input（按 codes 顺序依次按下，每个保持 holdMs、间隔 intervalMs 循环；2–8 个互不相同的受支持按键；界面默认左 A、右 D、前 W、后 S、空格 Space，holdMs=4000、intervalMs=4200）。键盘鼠标操作使用 `{"kind":"macro","steps":[{"type":"mouse","button":"left"},{"type":"key","code":"Space"}]}` 作为 input（按 steps 顺序循环执行，每步保持 holdMs、间隔 intervalMs；step 为 `{"type":"key","code"}` 或 `{"type":"mouse","button":"left"|"right"|"middle"}`；至少 1 步，步骤数量不设上限，仅受 1 MiB 请求体限制；界面默认 holdMs=60、intervalMs=200）。摇杆请求使用 `{"kind":"stick","side":"left","x":0.4,"y":0}` 作为 input。按键使用 KeyboardEvent.code 命名。摇杆轴为 -1 至 1，两个轴不可同时为 0。保持时间 50–10000 ms，间隔严格大于保持时间且最多 60000 ms，运行时限 1–14400 秒（最长 4 小时）。后端重新验证所有字段和目标能力。

```json
{
  "supported": true,
  "state": "running",
  "runId": "run-abc",
  "message": "后台任务运行中",
  "endsAt": "2026-12-15T06:05:00.000Z"
}
```

- 后端只有在确认可独立投递给目标窗口时才应报告支持。投递不可用时，返回 `supported: false` 或针对请求返回明确错误。避免把任务自动转到系统前台输入。
- 同一目标只允许一个任务。重复启动返回 409。停止校验 runId，防止停止新任务。对已停止的同 ID 请求，可幂等返回当前状态。
- 目标退出、变更或失去独立投递能力时，取消任务。正常停止、超时和执行异常时释放所有由任务按下的键并将摇杆归中。后端控制任务时限。前端退出或断连时不能作为唯一的停止机制。
- 每次任务状态变化均推送 `automation_changed`。前端按状态接口校准。运行中响应应总是提供 runId 和 endsAt。
- 联调可使用允许模拟输入的测试窗口，核对切换前台后目标和其他窗口的输入记录。界面展示游戏平台规则和账号风险提示。

## 规则与配置

规则示例为 `{"id":"r1","kind":"window_blur","enabled":true,"threshold":60,"intervalMs":1500}`。进程退出、窗口无响应和手柄断开使用 null 阈值。失焦阈值以秒计，CPU 和 GPU 以百分比计，内存以 MiB 计。规则检测间隔 500–60000 ms。规则评估、重复提醒抑制、声音及 Windows 通知由后端负责。提醒响应包含 id、at、kind、severity 和 message。

配置示例为 `{"version":1,"refreshMs":1500,"sound":false,"windowsNotifications":false,"logLevel":"info","presets":[]}`。导入仅替换该配置体。日志包含 id、at、level 和 message。导出 level 为 null 表示全部级别，清空接口清理全部级别日志。

## 事件

```json
{
  "version": 1,
  "id": "event-uuid",
  "at": "2026-12-15T06:00:00.000Z",
  "type": "window_blur"
}
```

type 可为 `process_exit`、`window_blur`、`window_hung`、`cpu_high`、`memory_high`、`gpu_high`、`controller_disconnect`、`notification`、`automation_changed`。新通知可附带 notice。前端收到事件后重新采样。重连期间可能丢失的事件由状态和历史接口补足。

