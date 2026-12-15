# 干净 Windows 10/11 x64 验收清单

适用对象：`release/game-window-console-<version>-x64-setup.exe`。
环境要求：干净的 Windows 10 或 Windows 11 x64（物理机或全新虚拟机快照），标准用户账户（非管理员），**未安装全局 Node.js / npm**。

## 0. 准备

- [ ] 记录验收环境：Windows 版本与内部版本号、x64、DPI/缩放、显示器数量与排列、CPU/内存/GPU、账户类型。
- [ ] 确认 `where node` 无结果。
- [ ] 取得安装包与 SHA-256：`certutil -hashfile game-window-console-<version>-x64-setup.exe SHA256`，与构建记录一致。
- [ ] 复制 `scripts/verify-installed.ps1` 与 `docs/ACCEPTANCE_TEMPLATE.md` 到目标机。
- [ ] 目标机先断网（验证离线首次启动）。

## 1. 安装与首次启动

- [ ] 双击安装包，选择含中文的安装目录或默认目录，完成安装（无需管理员权限，不弹 UAC）。
- [ ] 桌面与开始菜单出现“游戏窗口控制台”快捷方式，图标显示正常。
- [ ] 首次离线启动：窗口出现，短暂显示“后端正在启动…”后变为“后端已连接”。
- [ ] 设置页“服务连接”显示“后端已连接 / WebSocket 已连接”，最后采样时间持续更新。
- [ ] 未启动游戏时页面显示未运行/未找到，接口不报 500。
- [ ] `%APPDATA%\游戏窗口控制台\backend` 下生成 `config.json`、`rules.json` 与 `logs\backend-YYYY-MM-DD.log`。

## 2. 安装内容与内置后端

- [ ] 运行审计脚本：
  `powershell -ExecutionPolicy Bypass -File scripts\verify-installed.ps1 -Installer <安装包路径> -RunSmoke`
- [ ] 输出 `File checks: ALL PASS`，`Smoke: pass`，退出码 0。
- [ ] `resources\backend\server.mjs`、`node_modules\ws\index.js`、`node_modules\koffi\build\koffi\win32_x64\koffi.node`、`resources\icon.ico`、`resources\app.asar` 存在。
- [ ] 不存在 `resources\backend\test`、`resources\backend\data` 以及 linux/darwin 等其他平台的 `koffi.node`。
- [ ] 安装态 `game-window-console.exe --backend-smoke` 退出码 0，输出“Electron 后端冒烟测试通过”。

## 3. 认证与安全

- [ ] 无令牌 `curl http://127.0.0.1:8765/api/rules` 返回 401；错误令牌 401；正确令牌 200（验收记录中不得写入完整令牌）。
- [ ] `/api/health` 免令牌返回 200，`service` 为 `game-window-console-backend`。
- [ ] 非法 `Origin` 与非法 `Host` 返回 403；WebSocket 无/错令牌 401，非法 Origin 403。
- [ ] 启动日志与 `%APPDATA%\游戏窗口控制台\backend\logs` 中不出现 64 位十六进制令牌原文。
- [ ] 页面文本、错误提示中不出现令牌。

## 4. 进程与端口生命周期

- [ ] 其他 HTTP 服务占用 8765 后启动应用：页面显示“后端启动失败：端口 8765 已被其他服务占用…”，不误连。
- [ ] 另一个本后端实例占用 8765：提示端口已被另一个后端实例占用，不显示已连接。
- [ ] 应用运行中再次启动：只唤起已有窗口，不产生第二个后端进程。
- [ ] 结束子后端进程：有限次数内自动重启并恢复“后端已连接”；超过重启上限后显示失败原因，不再无限重启。
- [ ] 托盘菜单“退出”：`game-window-console.exe` 进程全部消失，8765 无 LISTENING，托盘图标消失。

## 5. 功能

- [ ] 窗口布局：单屏小窗、全屏前台、双屏负坐标、最小化、恢复、置顶，读回与预期一致（≤2 px）。
- [ ] 激活被拒绝时提示 `ACTIVATE_FAILED` 且位置已生效。
- [ ] 1024×700 最小窗口与高 DPI（150%/200%）下界面不截断、可操作。
- [ ] 规则：七类规则创建/编辑/启停/删除；冷却生效；重启后规则与预设保留。
- [ ] 通知：系统通知与声音按配置生效；短时间高频提醒被限流。
- [ ] 输入设备：键鼠、手柄、电量显示正确；热拔插后列表更新。
- [ ] 自动挂机（仅自有测试窗口）：启动/跨页停止/超时/目标关闭/前台切换行为符合预期，按键释放；摇杆返回 `UNSUPPORTED_INPUT`。

## 6. 托盘、开机自启与隐藏启动

- [ ] 设置页勾选“开机自动启动”和“关闭窗口后在托盘运行”并保存。
- [ ] `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 出现值名 `electron.app.游戏窗口控制台`，数据为 `"<安装路径>\game-window-console.exe" --hidden`。
- [ ] 重启系统：应用自动启动，无主窗口弹出，托盘图标可见；双击托盘或再次启动快捷方式可打开窗口。
- [ ] 最小化/关闭窗口按“最小化到托盘”设置隐藏到托盘。
- [ ] 关闭“开机自动启动”后该注册表值被移除。

## 7. 升级与卸载

- [ ] 安装新版本覆盖升级：规则、预设、日志保留；自启项仍指向安装后的 exe；升级后首次启动正常。
- [ ] 卸载：应用目录、快捷方式、托盘和残留进程清理干净；HKCU Run 中 `electron.app.游戏窗口控制台` 被删除；无 8765 监听。
- [ ] 用户数据目录按设计保留（`deleteAppDataOnUninstall: false`），如需清理由验收人记录。

## 8. 证据归档

- [ ] 填写 `docs/ACCEPTANCE_TEMPLATE.md` 副本，附 `installed-audit.json`、脱敏后的冒烟输出与后端日志。
- [ ] 记录安装包 SHA-256、Windows 版本、DPI、硬件、每步预期与实际。
- [ ] 确认第 2 节阻断项全部为“否”。

## 9. 放行判定

以下任一出现即阻断发布：启动失败、误投输入、任务状态误报、写请求重放、配置丢失、退出残留后端、令牌泄露、误连其他服务。

- [ ] 全部检查项通过，无阻断项 → 放行并在 `INTEGRATION.md` 更新安装包验收状态。
