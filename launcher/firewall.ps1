param([switch]$Elevated)
$ErrorActionPreference = 'Stop'
try {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    if ($Elevated) { throw 'Administrator privileges are required.' }
    $argsForAdmin = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $PSCommandPath), '-Elevated')
    $adminProcess = Start-Process -FilePath 'powershell.exe' -ArgumentList $argsForAdmin -Verb RunAs -PassThru -Wait
    exit $adminProcess.ExitCode
  }
  $bundleRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
  $srcSettingsFile = Join-Path $bundleRoot 'data/settings.json'
  if (-not (Test-Path -LiteralPath $srcSettingsFile -PathType Leaf)) { $srcSettingsFile = Join-Path $bundleRoot 'settings.json' }
  $settings = Get-Content -LiteralPath $srcSettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $ports = @($settings.ports.main, $settings.ports.live, $settings.ports.registration)
  foreach ($port in $ports) {
    $number = 0
    if (-not [int]::TryParse([string]$port, [ref]$number) -or $number -lt 1024 -or $number -gt 65535 -or $number -eq $settings.ports.launcher) { throw 'Invalid website ports in settings.json.' }
  }
  if (($ports | Select-Object -Unique).Count -ne 3) { throw 'Website ports must be different.' }
  $httpsMode = $null -ne $settings.publicOrigins
  if ($httpsMode) {
    $ports = @(80, 443)
    $program = (Resolve-Path -LiteralPath (Join-Path $bundleRoot 'runtime\caddy.exe')).Path
  } else {
    $program = (Resolve-Path -LiteralPath (Join-Path $bundleRoot 'runtime\node.exe')).Path
  }
  $hasher = [System.Security.Cryptography.SHA256]::Create()
  try { $id = ([BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($bundleRoot.ToLowerInvariant())))).Replace('-','').Substring(0,12) }
  finally { $hasher.Dispose() }
  $ruleName = 'SRC-Web-IP-' + $id
  $rule = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
  if ($rule) {
    $rule | Set-NetFirewallRule -Enabled True -Action Allow -Direction Inbound -Profile Any
    $rule | Get-NetFirewallPortFilter | Set-NetFirewallPortFilter -Protocol TCP -LocalPort $ports
    $rule | Get-NetFirewallApplicationFilter | Set-NetFirewallApplicationFilter -Program $program
  } else {
    New-NetFirewallRule -Name $ruleName -DisplayName ('SRC Websites TCP ' + ($ports -join ', ')) -Direction Inbound -Action Allow -Enabled True -Profile Any -Protocol TCP -LocalPort $ports -Program $program | Out-Null
  }
  Write-Host ('Allowed website TCP ports: ' + ($ports -join ', ')) -ForegroundColor Green
  Write-Host 'No Minecraft ports or other firewall rules were changed.'
  Write-Host 'If your host provider has a firewall/security group, allow these ports there too.'
  Read-Host 'Press Enter to close'
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}
