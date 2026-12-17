; NSIS 安装/卸载定制：改名迁移旧快捷方式与自启项，卸载时清理自启项与残留进程。数据目录保留。
!macro customInstall
  ; 清理旧版名称的桌面与开始菜单快捷方式（新版由安装器按新名称创建）
  Delete "$DESKTOP\游戏窗口控制台.lnk"
  Delete "$SMPROGRAMS\游戏窗口控制台.lnk"
  ; 若旧版启用了开机自启，迁移到新名称并更新为新安装路径
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.游戏窗口控制台"
  StrCmp $0 "" skip_run_migration
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.${PRODUCT_NAME}" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" --hidden"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.游戏窗口控制台"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "游戏窗口控制台"
  skip_run_migration:
!macroend

!macro customUnInstall
  ; 结束仍在运行的应用；其子后端在父进程 stdin 关闭后会自行优雅退出
  nsExec::ExecToLog 'taskkill /F /IM "${APP_EXECUTABLE_FILENAME}"'
  ; 删除 Electron setLoginItemSettings 写入 HKCU Run 的开机自启项（新名称、旧名称与包名兜底）
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.${PRODUCT_NAME}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCT_NAME}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.游戏窗口控制台"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "游戏窗口控制台"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.game-window-console"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "game-window-console"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.com.gamewindowconsole.app"
!macroend
