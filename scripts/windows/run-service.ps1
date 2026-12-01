# Started by the DocySign scheduled task. Keeps the app running: if it stops
# for any reason, it is started again after a few seconds.
param([Parameter(Mandatory = $true)][string]$Node, [Parameter(Mandatory = $true)][string]$Root)

$logDir = Join-Path $Root "logs"
$log = Join-Path $logDir "docysign.log"
$pidFile = Join-Path $logDir "docysign.pid"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$env:NODE_ENV = "production"

while ($true) {
  Add-Content -Path $log -Value ("---- starting DocySign " + (Get-Date -Format s))
  # cmd.exe appends the app's output to the log file.
  $p = Start-Process -FilePath "cmd.exe" -WindowStyle Hidden -PassThru `
    -WorkingDirectory (Join-Path $Root "backend") `
    -ArgumentList "/c", "`"`"$Node`" server.js >> `"$log`" 2>&1`""
  Set-Content -Path $pidFile -Value $p.Id
  $p.WaitForExit()
  Add-Content -Path $log -Value ("---- DocySign stopped (exit code " + $p.ExitCode + "); restarting in 5 seconds")
  Start-Sleep -Seconds 5
}
