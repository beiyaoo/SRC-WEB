param(
    [string]$NodeExe = '',
    [string]$TaskName = 'SRC-Live'
)
$ErrorActionPreference = 'Stop'
$appRoot = Split-Path -Parent $PSScriptRoot
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run PowerShell as Administrator to install a startup task.'
}
if (-not (Test-Path -LiteralPath (Join-Path $appRoot '.env'))) {
    throw 'Run node deploy/setup.mjs first.'
}
if (-not $NodeExe) { $NodeExe = (Get-Command node.exe -ErrorAction Stop).Source }
$NodeExe = (Resolve-Path -LiteralPath $NodeExe).Path
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    throw "Task $TaskName already exists. It has not been replaced."
}
$startFile = Join-Path $PSScriptRoot 'start.mjs'
$action = New-ScheduledTaskAction -Execute $NodeExe -Argument ('"' + $startFile + '"') -WorkingDirectory $appRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest -Description 'SRC Live website, one Node process' | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Installed and started task: $TaskName"
Write-Host 'Check http://127.0.0.1:8787/api/v1/health and the Task Scheduler status.'
