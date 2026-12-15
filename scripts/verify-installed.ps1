# Installed-state audit helper for Game Window Console (Windows 10/11 x64).
# Collects installer SHA-256, OS/DPI/hardware info, installed file checks,
# autostart registry entries, running processes/ports, redacted backend logs,
# and optionally runs the installed EXE with --backend-smoke.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\verify-installed.ps1 `
#     -Installer release\game-window-console-0.1.0-x64-setup.exe -RunSmoke

param(
  [string]$Installer = "",
  [string]$InstalledExe = "",
  [string]$ReportDir = "",
  [switch]$RunSmoke,
  [int]$SmokeTimeoutSec = 60
)

$ErrorActionPreference = "Stop"

if (-not $ReportDir) {
  $ReportDir = Join-Path (Get-Location) ("acceptance-report-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
}
New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
$logsOut = Join-Path $ReportDir "logs"
New-Item -ItemType Directory -Force -Path $logsOut | Out-Null

function Find-InstalledExe {
  $roots = @(
    (Join-Path $env:LOCALAPPDATA "Programs"),
    (Join-Path $env:ProgramFiles "Game Window Console")
  )
  foreach ($root in $roots) {
    if (Test-Path $root) {
      $hit = Get-ChildItem -Path $root -Filter "game-window-console.exe" -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch "\\resources\\backend\\" } | Select-Object -First 1
      if ($hit) { return $hit.FullName }
    }
  }
  return $null
}

function Redact([string]$text) {
  if ($null -eq $text) { return $text }
  return [regex]::Replace($text, '[0-9a-fA-F]{64}', '[REDACTED-64HEX]')
}

$report = [ordered]@{}
$report.generatedAt = (Get-Date).ToString("o")
$report.host = [ordered]@{}
$report.installer = [ordered]@{}
$report.install = [ordered]@{}
$report.display = [ordered]@{}
$report.registry = [ordered]@{}
$report.runtime = [ordered]@{}
$report.smoke = [ordered]@{}
$report.logs = @()

# ---- OS / hardware ----
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$memGb = [math]::Round(($cs.TotalPhysicalMemory / 1GB), 1)
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })
$report.host.computerName = $env:COMPUTERNAME
$report.host.user = $env:USERNAME
$report.host.windowsCaption = $os.Caption
$report.host.windowsVersion = $os.Version
$report.host.windowsBuild = $os.BuildNumber
$report.host.architecture = $os.OSArchitecture
$report.host.manufacturer = $cs.Manufacturer
$report.host.model = $cs.Model
$report.host.cpu = $cpu.Name
$report.host.cores = $cpu.NumberOfCores
$report.host.logicalProcessors = $cs.NumberOfLogicalProcessors
$report.host.memoryGb = $memGb
$report.host.gpus = $gpus
$report.host.nodeOnPath = [bool](Get-Command node -ErrorAction SilentlyContinue)
$report.host.powerShell = $PSVersionTable.PSVersion.ToString()

# ---- Installer hash ----
if ($Installer) {
  if (-not (Test-Path $Installer)) { throw "Installer not found: $Installer" }
  $file = Get-Item $Installer
  $hash = Get-FileHash -Algorithm SHA256 -Path $file.FullName
  $report.installer.path = $file.FullName
  $report.installer.fileName = $file.Name
  $report.installer.version = if ($file.Name -match '(\d+\.\d+\.\d+)') { $Matches[1] } else { "" }
  $report.installer.sizeBytes = $file.Length
  $report.installer.sha256 = $hash.Hash
}

# ---- Installed files ----
if (-not $InstalledExe) { $InstalledExe = Find-InstalledExe }
$report.install.exePath = $InstalledExe
$report.install.present = [bool]($InstalledExe -and (Test-Path $InstalledExe))
if ($report.install.present) {
  $exeDir = Split-Path $InstalledExe -Parent
  $res = Join-Path $exeDir "resources"
  $be = Join-Path $res "backend"
  $checks = [ordered]@{}
  $checks.appAsar = Test-Path (Join-Path $res "app.asar")
  $checks.iconIco = Test-Path (Join-Path $res "icon.ico")
  $checks.backendServer = Test-Path (Join-Path $be "server.mjs")
  $checks.backendSrc = Test-Path (Join-Path $be "src\app.mjs")
  $checks.ws = Test-Path (Join-Path $be "node_modules\ws\index.js")
  $checks.koffiNode = Test-Path (Join-Path $be "node_modules\koffi\build\koffi\win32_x64\koffi.node")
  $checks.excludesTests = -not (Test-Path (Join-Path $be "test"))
  $checks.excludesData = -not (Test-Path (Join-Path $be "data"))
  $checks.excludesOtherKoffi = -not (Test-Path (Join-Path $be "node_modules\koffi\build\koffi\linux_x64"))
  $report.install.checks = $checks
  $report.install.exeFileVersion = (Get-Item $InstalledExe).VersionInfo.FileVersion
  $report.install.exeProductName = (Get-Item $InstalledExe).VersionInfo.ProductName
} else {
  $report.install.hint = "Application not installed, or pass -InstalledExe <path>."
}

# ---- Displays / DPI ----
try {
  Add-Type -AssemblyName System.Windows.Forms
  $report.display.screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
    [ordered]@{
      deviceName = $_.DeviceName
      primary = $_.Primary
      bounds = "$($_.Bounds.X),$($_.Bounds.Y) $($_.Bounds.Width)x$($_.Bounds.Height)"
      workingArea = "$($_.WorkingArea.X),$($_.WorkingArea.Y) $($_.WorkingArea.Width)x$($_.WorkingArea.Height)"
    }
  })
} catch {
  $report.display.screens = @()
}
try {
  $dpi = (Get-ItemProperty "HKCU:\Control Panel\Desktop\WindowMetrics" -Name AppliedDPI -ErrorAction Stop).AppliedDPI
  $report.display.appliedDpi = $dpi
  $report.display.scalePercent = [math]::Round(($dpi / 96) * 100)
} catch {
  $report.display.appliedDpi = $null
  $report.display.scalePercent = $null
}

# ---- Autostart registry (HKCU Run) ----
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$runEntries = @()
try {
  $item = Get-ItemProperty -Path $runKey -ErrorAction Stop
  foreach ($prop in $item.PSObject.Properties) {
    if ($prop.Name -match '^(PSPath|PSParentPath|PSChildName|PSDrive|PSProvider)$') { continue }
    $value = [string]$prop.Value
    if ($prop.Name -match 'game|console|electron' -or $value -match 'game-window-console|electron') {
      $runEntries += [ordered]@{ name = $prop.Name; value = Redact $value }
    }
  }
} catch { }
$report.registry.runEntries = $runEntries

# ---- Running processes / port 8765 ----
$procs = @(Get-Process -Name "game-window-console" -ErrorAction SilentlyContinue | ForEach-Object {
  [ordered]@{ id = $_.Id; path = $_.Path }
})
$report.runtime.processes = $procs
$listeners = @()
try {
  $listeners = @(Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction Stop | ForEach-Object {
    [ordered]@{ localAddress = $_.LocalAddress; localPort = $_.LocalPort; owningProcess = $_.OwningProcess }
  })
} catch { }
$report.runtime.listeners8765 = $listeners

# ---- Optional installed EXE smoke test ----
if ($RunSmoke) {
  if (-not $report.install.present) {
    $report.smoke.status = "skipped"
    $report.smoke.reason = "installed exe not found"
  } else {
    $stdout = Join-Path $ReportDir "smoke-stdout.txt"
    $stderr = Join-Path $ReportDir "smoke-stderr.txt"
    $p = Start-Process -FilePath $InstalledExe -ArgumentList "--backend-smoke" -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    # Cache Handle so ExitCode is populated after WaitForExit(timeout) in Windows PowerShell 5.1
    $null = $p.Handle
    $finished = $p.WaitForExit($SmokeTimeoutSec * 1000)
    if (-not $finished) {
      try { $p.Kill() } catch { }
      $report.smoke.status = "timeout"
    } else {
      $report.smoke.exitCode = $p.ExitCode
      $report.smoke.status = if ($p.ExitCode -eq 0) { "pass" } else { "fail" }
    }
    if (Test-Path $stdout) {
      $outText = Redact (Get-Content -Raw -Encoding UTF8 -Path $stdout)
      $report.smoke.stdout = $outText.Trim()
      Set-Content -Path (Join-Path $ReportDir "smoke-stdout.redacted.txt") -Value $outText -Encoding UTF8
    }
    if (Test-Path $stderr) {
      $errText = Redact (Get-Content -Raw -Encoding UTF8 -Path $stderr)
      $report.smoke.stderr = $errText.Trim()
      Set-Content -Path (Join-Path $ReportDir "smoke-stderr.redacted.txt") -Value $errText -Encoding UTF8
    }
  }
} else {
  $report.smoke.status = "not-run"
}

# ---- Backend logs from user data dirs (redacted copy) ----
$candidates = @()
if ($env:APPDATA) {
  $candidates += Get-ChildItem -Path $env:APPDATA -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    Join-Path $_.FullName "backend\logs"
  }
}
if ($env:LOCALAPPDATA) {
  $candidates += Join-Path $env:LOCALAPPDATA "GameWindowConsole\data\logs"
}
foreach ($dir in ($candidates | Select-Object -Unique)) {
  if (-not (Test-Path $dir)) { continue }
  $files = Get-ChildItem -Path $dir -Filter "backend-*.log" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 5
  foreach ($f in $files) {
    $text = Redact (Get-Content -Raw -Encoding UTF8 -Path $f.FullName)
    $target = Join-Path $logsOut $f.Name
    Set-Content -Path $target -Value $text -Encoding UTF8
    $report.logs += [ordered]@{ source = $f.FullName; copiedTo = $target; bytes = $f.Length }
  }
}

$jsonPath = Join-Path $ReportDir "installed-audit.json"
$report | ConvertTo-Json -Depth 8 | Set-Content -Path $jsonPath -Encoding UTF8

Write-Host ""
Write-Host "==== Installed-state audit ===="
Write-Host ("Report dir : " + $ReportDir)
Write-Host ("JSON       : " + $jsonPath)
Write-Host ("OS         : " + $report.host.windowsCaption + " " + $report.host.windowsVersion + " (" + $report.host.architecture + ")")
Write-Host ("DPI        : " + $report.display.appliedDpi + " (" + $report.display.scalePercent + "%)")
Write-Host ("Installer  : " + $report.installer.fileName + " SHA256=" + $report.installer.sha256)
Write-Host ("Installed  : " + $report.install.present + " " + $report.install.exePath)
if ($report.install.checks) {
  $failed = @($report.install.checks.GetEnumerator() | Where-Object { -not $_.Value } | ForEach-Object { $_.Key })
  Write-Host ("File checks: " + $(if ($failed.Count -eq 0) { "ALL PASS" } else { "FAILED: " + ($failed -join ", ") }))
}
Write-Host ("Run entries: " + $runEntries.Count)
Write-Host ("Processes  : " + $procs.Count + ", listeners on 8765: " + $listeners.Count)
Write-Host ("Smoke      : " + $report.smoke.status)
Write-Host ""

if ($report.smoke.status -eq "fail" -or $report.smoke.status -eq "timeout") { exit 1 }
if ($report.install.checks) {
  $bad = @($report.install.checks.GetEnumerator() | Where-Object { -not $_.Value })
  if ($bad.Count -gt 0) { exit 2 }
}
exit 0
