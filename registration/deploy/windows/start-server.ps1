$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
Set-Location -LiteralPath $projectRoot
$nodeBinary = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path -LiteralPath $nodeBinary)) { throw "Node.js not found at $nodeBinary" }
$logDirectory = Join-Path $projectRoot 'logs'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
$logFile = Join-Path $logDirectory ('server-' + (Get-Date -Format 'yyyy-MM-dd') + '.log')

$ErrorActionPreference = 'Continue'
& $nodeBinary --env-file=.env server.mjs *>> $logFile
exit $LASTEXITCODE
