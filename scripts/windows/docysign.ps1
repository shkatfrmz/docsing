<#
DocySign helper for Windows.

  scripts\windows\docysign.cmd install          Install what is missing, build, create .env
  scripts\windows\docysign.cmd start            Start in this window (Ctrl+C stops)
  scripts\windows\docysign.cmd update           Pull the latest code, rebuild, restart the service
  scripts\windows\docysign.cmd service-install  Run on boot and restart on crash (asks for admin)
  scripts\windows\docysign.cmd service-remove   Stop running on boot
  scripts\windows\docysign.cmd status           Is the service running?
  scripts\windows\docysign.cmd logs             Follow the service's log

Every command that runs the app first installs or updates packages and
rebuilds the frontend, but only when something changed. Node.js and git are
installed with winget when they are missing.
#>
param([Parameter(Position = 0)][string]$Command = "", [switch]$Elevated)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$TaskName = "DocySign"
$LogDir = Join-Path $Root "logs"
$LogFile = Join-Path $LogDir "docysign.log"
$PidFile = Join-Path $LogDir "docysign.pid"
$Runner = Join-Path $PSScriptRoot "run-service.ps1"
$NodeMajorMin = 20

function Say($msg)  { Write-Host "==> $msg" -ForegroundColor Cyan }
function Warn($msg) { Write-Host "warning: $msg" -ForegroundColor Yellow }
function Die($msg)  { Write-Host "error: $msg" -ForegroundColor Red; exit 1 }

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Re-runs this command in an elevated window when admin rights are needed.
function Require-Admin {
  if (Test-Admin) { return }
  if ($Elevated) { Die "Administrator rights are needed for this step." }
  Say "Administrator rights are needed; Windows will ask for permission"
  $argLine = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" $Command -Elevated"
  $p = Start-Process powershell.exe -Verb RunAs -ArgumentList $argLine -Wait -PassThru
  exit $p.ExitCode
}

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}

function Get-NodeMajor {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { return 0 }
  try { return [int](& node -p "process.versions.node.split('.')[0]") } catch { return 0 }
}

function Winget-Install($id, $what) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Die "$what is missing and winget is not available. Install $what yourself, then run this again."
  }
  Say "Installing $what with winget"
  & winget install --id $id -e --silent --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) {  # that code means "already installed"
    Die "winget could not install $what (exit code $LASTEXITCODE)."
  }
  Refresh-Path
}

function Ensure-Node {
  if ((Get-NodeMajor) -ge $NodeMajorMin -and (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { return }
  Winget-Install "OpenJS.NodeJS.LTS" "Node.js (LTS)"
  if ((Get-NodeMajor) -lt $NodeMajorMin) {
    Die "Node.js $NodeMajorMin or later is still not available. Close this window, open a new one, and run this again."
  }
  Say "Node.js $(& node -v) ready"
}

function Ensure-Git {
  if (Get-Command git -ErrorAction SilentlyContinue) { return }
  Winget-Install "Git.Git" "git"
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Die "git is still not available. Close this window, open a new one, and run this again."
  }
}

# One hash for the given files and folders, ignoring node_modules.
function Get-TreeHash([string[]]$paths) {
  $lines = New-Object System.Collections.Generic.List[string]
  foreach ($p in $paths) {
    $full = Join-Path $Root $p
    if (-not (Test-Path $full)) { continue }
    $files = Get-ChildItem -LiteralPath $full -Recurse -File -Force | Where-Object { $_.FullName -notmatch '\\node_modules\\' }
    foreach ($f in $files) {
      $rel = $f.FullName.Substring($Root.Length)
      $lines.Add("$rel " + (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash)
    }
  }
  $sorted = $lines | Sort-Object -CaseSensitive
  $bytes = [Text.Encoding]::UTF8.GetBytes(($sorted -join "`n"))
  $sha = [Security.Cryptography.SHA256]::Create()
  return ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace "-", "").ToLower()
}

function Write-Text($path, $text) {
  [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false)))
}

function Run-Npm([string]$dir, [string[]]$npmArgs) {
  Push-Location (Join-Path $Root $dir)
  try {
    & npm.cmd @npmArgs
    if ($LASTEXITCODE -ne 0) { Die "npm $($npmArgs -join ' ') failed in $dir" }
  } finally { Pop-Location }
}

# Runs "npm ci" only when package-lock.json changed since the last install.
function Ensure-Packages([string]$dir, [string[]]$flags) {
  $stamp = Join-Path $Root "$dir\node_modules\.docysign-installed"
  $want = (Get-TreeHash @("$dir\package-lock.json", "$dir\package.json")) + "-" + ($flags -join " ") + "-" + (& node -v)
  if ((Test-Path $stamp) -and ((Get-Content -Raw $stamp).Trim() -eq $want)) { return }
  Say "Installing packages in $dir"
  Run-Npm $dir (@("ci") + $flags + @("--no-audit", "--no-fund"))
  Write-Text $stamp $want
}

function Ensure-Build {
  $stamp = Join-Path $Root "frontend\dist\.docysign-build"
  $want = Get-TreeHash @("frontend\src", "frontend\index.html", "frontend\vite.config.js", "frontend\package-lock.json")
  $index = Join-Path $Root "frontend\dist\index.html"
  if ((Test-Path $stamp) -and (Test-Path $index) -and ((Get-Content -Raw $stamp).Trim() -eq $want)) { return }
  Say "Building the frontend"
  Run-Npm "frontend" @("run", "build")
  Write-Text $stamp $want
}

function Get-EnvValue($key) {
  $envFile = Join-Path $Root ".env"
  if (-not (Test-Path $envFile)) { return "" }
  $line = Get-Content $envFile | Where-Object { $_ -match "^\s*$key=" } | Select-Object -Last 1
  if (-not $line) { return "" }
  return ($line -replace "^\s*$key=", "").Trim().Trim('"').Trim("'")
}

function Get-Port {
  $p = Get-EnvValue "PORT"
  if ($p) { return $p } else { return "3001" }
}

# This machine's address on the local network: the adapter with a default
# gateway, skipping virtual ones (Hyper-V, WSL, VPN, VirtualBox, VMware...).
function Get-LanAddress {
  $virtual = 'vEthernet|Hyper-V|WSL|VirtualBox|VMware|Loopback|Bluetooth|TAP|Tailscale|ZeroTier|WireGuard|Docker'
  try {
    $configs = Get-NetIPConfiguration -ErrorAction Stop | Where-Object {
      $_.IPv4DefaultGateway -and $_.IPv4Address -and $_.NetAdapter.Status -eq 'Up' -and
      $_.InterfaceAlias -notmatch $virtual -and $_.InterfaceDescription -notmatch $virtual
    }
    $best = $configs | Sort-Object { $_.IPv4DefaultGateway[0].RouteMetric + $_.NetIPv4Interface.InterfaceMetric } | Select-Object -First 1
    if ($best) { return @($best.IPv4Address)[0].IPAddress }
  } catch {}
  return $null
}

function Ensure-Env {
  $envFile = Join-Path $Root ".env"
  if (Test-Path $envFile) { return }
  $ip = Get-LanAddress
  if (-not $ip) { $ip = "localhost" }
  Say "Creating .env with APP_URL=http://${ip}:3001"
  Say "If people reach this server by another address or name, change APP_URL in $envFile"
  # Only the address and port: everything else (mail, sign-in) is optional and
  # listed in .env.example. Copying that file would set its placeholder values.
  Write-Text $envFile ("# DocySign settings. See .env.example for every option.`r`nAPP_URL=http://${ip}:3001`r`nPORT=3001`r`n")
}

function Prepare {
  Ensure-Node
  Ensure-Packages "backend" @("--omit=dev")
  Ensure-Packages "frontend" @()
  Ensure-Build
  Ensure-Env
}

function Get-Task { return Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }

function Get-ServicePid {
  if (-not (Test-Path $PidFile)) { return $null }
  $id = (Get-Content -Raw $PidFile).Trim()
  if ($id -and (Get-Process -Id $id -ErrorAction SilentlyContinue)) { return [int]$id }
  return $null
}

function Stop-App {
  $task = Get-Task
  if ($task) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
  $id = Get-ServicePid
  # The runner starts the app through cmd.exe; end that whole process tree.
  if ($id) { & taskkill.exe /PID $id /T /F | Out-Null }
  Remove-Item $PidFile -ErrorAction SilentlyContinue
}

function Wait-Running {
  for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 1
    try {
      $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri "http://127.0.0.1:$(Get-Port)/api/health"
      if ($r.StatusCode -eq 200) { return $true }
    } catch {}
  }
  return $false
}

function Cmd-Install {
  Ensure-Git
  Prepare
  Say "Installed. Start it with: scripts\windows\docysign.cmd start   (or run on boot: scripts\windows\docysign.cmd service-install)"
}

function Cmd-Start {
  Prepare
  if (Get-ServicePid) { Die "DocySign is already running as a service. Use 'status' or 'logs'." }
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri "http://127.0.0.1:$(Get-Port)/api/health"
    if ($r.StatusCode -eq 200) { Die "DocySign is already running on port $(Get-Port)." }
  } catch {}
  Say "Starting DocySign on port $(Get-Port). Ctrl+C stops it."
  Push-Location (Join-Path $Root "backend")
  try { & node server.js } finally { Pop-Location }
}

function Cmd-Update {
  if (Get-Task) { Require-Admin }
  if (Test-Path (Join-Path $Root ".git")) {
    Ensure-Git
    Say "Pulling the latest code"
    & git -C $Root pull --ff-only
    if ($LASTEXITCODE -ne 0) { Die "git pull failed. Local changes? See: git -C `"$Root`" status" }
  } else {
    Warn "Not a git checkout, so nothing to pull. Rebuilding what is here."
  }
  if (Get-Task) { Stop-App }
  Prepare
  if (Get-Task) {
    Say "Restarting the service"
    Start-ScheduledTask -TaskName $TaskName
    if (Wait-Running) { Say "Running on port $(Get-Port)" } else { Die "The service did not start. See: scripts\windows\docysign.cmd logs" }
  } else {
    Say "Updated. Restart DocySign if it is running."
  }
}

function Cmd-ServiceInstall {
  Require-Admin
  Prepare
  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
  $node = (Get-Command node).Source
  Stop-App
  if (Get-Task) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
  Say "Installing the '$TaskName' service (a scheduled task that starts on boot and restarts the app if it stops)"
  $arg = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Runner`" -Node `"$node`" -Root `"$Root`""
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $arg -WorkingDirectory (Join-Path $Root "backend")
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description "Runs DocySign from $Root" | Out-Null
  $port = Get-Port
  if (-not (Get-NetFirewallRule -DisplayName "DocySign" -ErrorAction SilentlyContinue)) {
    Say "Opening port $port in Windows Firewall"
    New-NetFirewallRule -DisplayName "DocySign" -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow | Out-Null
  }
  Start-ScheduledTask -TaskName $TaskName
  if (Wait-Running) {
    Say "DocySign is running on port $port and will start on boot."
  } else {
    Die "The service did not start. See: scripts\windows\docysign.cmd logs"
  }
}

function Cmd-ServiceRemove {
  if (-not (Get-Task)) { Say "The service is not installed."; return }
  Require-Admin
  Stop-App
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Get-NetFirewallRule -DisplayName "DocySign" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Say "Service removed. Your data in backend\data and backend\uploads is untouched."
}

function Cmd-Status {
  if (-not (Get-Task)) { Say "The service is not installed. Use 'service-install' to add it."; return }
  if (Get-ServicePid) { Say "DocySign is running on port $(Get-Port)." }
  else { Warn "DocySign is installed as a service but not running. See: scripts\windows\docysign.cmd logs" }
}

function Cmd-Logs {
  if (-not (Test-Path $LogFile)) { Die "No log yet at $LogFile" }
  Get-Content -Path $LogFile -Tail 100 -Wait
}

switch ($Command) {
  "install"         { Cmd-Install }
  "start"           { Cmd-Start }
  "update"          { Cmd-Update }
  "service-install" { Cmd-ServiceInstall }
  "service-remove"  { Cmd-ServiceRemove }
  "status"          { Cmd-Status }
  "logs"            { Cmd-Logs }
  default {
    Get-Content $PSCommandPath | Select-Object -Skip 1 -First 14 | ForEach-Object { Write-Host $_ }
    exit 1
  }
}
