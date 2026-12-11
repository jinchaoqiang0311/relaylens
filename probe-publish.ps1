# Probe + auto-publish: run any probe, then sync + build + upload to the live site.
# Usage:
#   .\probe-publish.ps1 once --task=health --site=memecode
#   .\probe-publish.ps1 once --task=price  --site=memecode
#   .\probe-publish.ps1 perf --site=memecode --force
#   .\probe-publish.ps1 fingerprint --site=memecode --runs=3
#   .\probe-publish.ps1 once --task=billing --site=memecode --rounds=1   (REAL MONEY)
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ProbeArgs
)
$ErrorActionPreference = 'Stop'
# Node prints an ExperimentalWarning for node:sqlite on stderr; with $ErrorActionPreference=Stop
# that warning becomes a terminating NativeCommandError (see publish-only.ps1 Invoke-Native).
# Silence it at the source so $LASTEXITCODE checks below actually run.
$env:NODE_OPTIONS = '--no-warnings'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$probeDir = Join-Path $root 'relaylens\probe'

if (-not $ProbeArgs -or $ProbeArgs.Count -eq 0) {
  Write-Host 'Usage: .\probe-publish.ps1 <cli.ts subcommand + args>' -ForegroundColor Yellow
  Write-Host '  e.g. .\probe-publish.ps1 once --task=health --site=memecode'
  exit 1
}

# 1) run probe (continue on failure, keep existing data)
Write-Host "`n[1/4] probe: npx tsx cli.ts $($ProbeArgs -join ' ')" -ForegroundColor Cyan
Push-Location $probeDir
try {
  & npx tsx cli.ts @ProbeArgs
  $probeExit = $LASTEXITCODE
} finally {
  Pop-Location
}
if ($probeExit -ne 0) {
  Write-Host "[1/4] probe exit code $probeExit (continuing with existing data)" -ForegroundColor Yellow
}

# 2) sync frontend data (generates data/sites.json)
Write-Host "`n[2/4] sync: npx tsx cli.ts sync" -ForegroundColor Cyan
Push-Location $probeDir
try {
  & npx tsx cli.ts sync
  if ($LASTEXITCODE -ne 0) { throw "sync failed (exit $LASTEXITCODE)" }
} finally {
  Pop-Location
}

# 3) build static bundle dist-relay
Write-Host "`n[3/4] build: node build-relay.js" -ForegroundColor Cyan
& node build-relay.js
if ($LASTEXITCODE -ne 0) { throw "build-relay failed (exit $LASTEXITCODE)" }

# 4) upload to server (tar over ssh, skip rebuild)
Write-Host "`n[4/4] upload dist-relay -> server:/www/wwwroot/aipaihangbang_cn/relay" -ForegroundColor Cyan
$key = Join-Path $root 'deploy\aliyun_key'
& node deploy/deploy.mjs --to=ssh:root@47.102.222.19:/www/wwwroot/aipaihangbang_cn/relay --key="$key" --skip-build
if ($LASTEXITCODE -ne 0) { throw "upload failed (exit $LASTEXITCODE)" }

Write-Host "`n[done] published: https://aipaihangbang.cn/relay/  (data: /relay/data/sites.json)" -ForegroundColor Green
exit 0
