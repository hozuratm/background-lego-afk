; NSIS 卸载定制：清理开机自启项与残留进程。数据目录（用户目录下的配置/日志）默认保留。
!macro customUnInstall
  ; 结束仍在运行的应用；其子后端在父进程 stdin 关闭后会自行优雅退出
  nsExec::ExecToLog 'taskkill /F /IM "${APP_EXECUTABLE_FILENAME}"'
  ; 删除 Electron setLoginItemSettings 写入 HKCU Run 的开机自启项：
  ; 打包后 Electron 使用 "electron.app.<app name>" 作为注册表值名，这里按产品名、包名与 AppId 兜底。
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.${PRODUCT_NAME}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCT_NAME}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.game-window-console"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "game-window-console"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.com.gamewindowconsole.app"
!macroend
