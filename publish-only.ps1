# RelayLens auto-publish (no probe run): sync DB -> build static bundle -> upload.
# Intended for Windows Task Scheduler, hourly.
# IMPORTANT: keep this file pure ASCII. PowerShell 5.1 reads .ps1 as ANSI on this box,
# so any non-ASCII comment breaks parsing.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$probeDir = Join-Path $root 'relaylens\probe'
$tsx = Join-Path $probeDir 'node_modules\.bin\tsx.cmd'
$dist = Join-Path $root 'dist-relay'
$logDir = Join-Path $root 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$log = Join-Path $logDir ('publish-' + (Get-Date -Format 'yyyyMMdd') + '.log')
$hashFile = Join-Path $logDir '.last-publish-hash'
$snap = Join-Path $dist 'data\dashboard-snapshot.json'
$snapGood = Join-Path $logDir '.dash-snapshot.good'
$SNAP_MIN_BYTES = 200000
# Node prints an ExperimentalWarning for node:sqlite on stderr; with $ErrorActionPreference=Stop
# that warning becomes a terminating NativeCommandError. Silence it globally for children.
$env:NODE_OPTIONS = '--no-warnings'
# Children emit UTF-8; without this PowerShell decodes it as ANSI and the log turns
# into mojibake for every Chinese line.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Write-Log([string]$msg) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
  Write-Host $line
  [System.IO.File]::AppendAllText($log, $line + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
}
function Fail([string]$msg) {
  Write-Log ('FAILED: ' + $msg)
  Write-Log '--- publish run aborted ---'
  exit 1
}
# Run a native command, stream its output into the log, return the exit code.
# Never let stderr warnings abort the run: only the exit code decides.
function Invoke-Native([string]$exe, [string[]]$argv, [string]$tag) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & $exe @argv 2>&1
    $code = $LASTEXITCODE
    foreach ($line in $out) { Write-Log ('  ' + $tag + '| ' + $line) }
    return $code
  } finally { $ErrorActionPreference = $prev }
}

Write-Log '--- publish run start ---'

# 0) Local dashboard port: relay_scraper listens on 8906 in practice, build-relay
#    defaults to 8899. Probe both; if neither answers the build falls back to the
#    live read-only API (DASH_FALLBACK) and still writes a usable snapshot.
function Test-LocalPort([int]$port) {
  $c = New-Object System.Net.Sockets.TcpClient
  try { $c.Connect('127.0.0.1', $port); return $true } catch { return $false } finally { $c.Dispose() }
}
$dash = $null
foreach ($p in @(8906, 8899)) { if (Test-LocalPort $p) { $dash = 'http://127.0.0.1:' + $p; break } }
if ($dash) { $env:DASH_URL = $dash; Write-Log ('dashboard source: ' + $dash) }
else { Write-Log 'dashboard source: local unavailable, build will use live fallback' }

# 1) Sync frontend data (DB -> relaylens/probe/data/sites.json). Retry once: the
#    resident scheduler may be writing the SQLite file at the same moment.
$syncOk = $false
for ($i = 1; $i -le 2; $i++) {
  Push-Location $probeDir
  try { $code = Invoke-Native $tsx @('cli.ts', 'sync') 'sync' } finally { Pop-Location }
  if ($code -eq 0) { $syncOk = $true; break }
  Write-Log ('sync attempt ' + $i + ' failed (exit ' + $code + '), retrying in 20s')
  Start-Sleep -Seconds 20
}
if (-not $syncOk) { Fail 'sync failed twice' }

# 2) Build static bundle.
$code = Invoke-Native 'node' @('build-relay.js') 'build'
if ($code -ne 0) { Fail ('build-relay exit ' + $code) }
if (-not (Test-Path (Join-Path $dist 'data\sites.json'))) { Fail 'dist-relay/data/sites.json missing after build' }

# 3) Snapshot guard. A good snapshot is ~1.3MB; anything tiny means the dashboard
#    feed failed and uploading it would overwrite the live fallback with garbage
#    (this actually happened on 2026-11-03: 1.3MB -> 86B). Restore the last known
#    good copy instead so the rest of the bundle can still ship.
if (Test-Path $snap) {
  $snapSize = (Get-Item $snap).Length
  if ($snapSize -ge $SNAP_MIN_BYTES) {
    Copy-Item $snap $snapGood -Force
    Write-Log ('snapshot ok: ' + $snapSize + ' bytes')
  } else {
    Write-Log ('snapshot too small (' + $snapSize + ' bytes), treating as broken')
    if (Test-Path $snapGood) {
      Copy-Item $snapGood $snap -Force
      Write-Log ('snapshot restored from last good copy: ' + (Get-Item $snap).Length + ' bytes')
    } else {
      Fail 'snapshot broken and no known good copy to restore'
    }
  }
} else {
  Write-Log 'snapshot absent in this build'
  if (Test-Path $snapGood) {
    Copy-Item $snapGood $snap -Force
    Write-Log ('snapshot restored from last good copy: ' + (Get-Item $snap).Length + ' bytes')
  }
}

# 4) Change detection: skip the upload when every published byte is identical to
#    the last successful publish (mtime is useless here, build always rewrites).
# Two clock-driven noises have to be masked or the check never fires:
#   - data/sites.json: meta.updated is refreshed by every `cli.ts sync` run;
#   - any .json: timestamps come and go with wall clock.
# So JSON files are hashed with ISO timestamps masked to TS; html/js/css are hashed raw.
# dashboard-snapshot.json IS uploaded, so it must be part of the fingerprint.
# It used to be excluded outright ('its real changes ride along with the next data
# change anyway'), but that assumption was false: when only dashboard data changed,
# the fingerprint stayed identical and the upload was skipped -> live snapshot froze.
# Trade-off: the dashboard recomputes relative fields (change_hours 27.6 -> 27.7),
# so this can trigger an extra upload; a stale live snapshot is worse than that.
function Get-DistFileHash([System.IO.FileInfo]$f) {
  if ($f.Extension -eq '.json') {
    try {
      $txt = [System.IO.File]::ReadAllText($f.FullName)
      $txt = [regex]::Replace($txt, '\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?', 'TS')
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($txt)
    } catch { $bytes = [System.IO.File]::ReadAllBytes($f.FullName) }
  } else {
    $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '') } finally { $sha.Dispose() }
}
function Get-DistFingerprint {
  $sb = New-Object System.Text.StringBuilder
  $files = Get-ChildItem $dist -Recurse -File |
    Where-Object { $_.Name -ne 'DEPLOY.md' -and $_.Name -ne 'robots-snippet.txt' } |
    Sort-Object FullName
  foreach ($f in $files) {
    $h = Get-DistFileHash $f
    [void]$sb.Append($f.FullName.Substring($dist.Length) + '|' + $h + ';')
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    return [BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($sb.ToString()))).Replace('-', '')
  } finally { $sha.Dispose() }
}
$fp = Get-DistFingerprint
if (Test-Path $hashFile) {
  $last = (Get-Content $hashFile -Raw).Trim()
  if ($last -eq $fp) {
    Write-Log 'no content change since last publish, upload skipped'
    Write-Log '--- publish run done (no-op) ---'
    exit 0
  }
}

# 5) Upload.
$key = Join-Path $root 'deploy\aliyun_key'
$target = 'ssh:root@47.102.222.19:/www/wwwroot/aipaihangbang_cn/relay'
$code = Invoke-Native 'node' @('deploy/deploy.mjs', '--skip-build', ('--to=' + $target), ('--key=' + $key)) 'deploy'
if ($code -ne 0) { Fail ('deploy exit ' + $code) }

Set-Content -Path $hashFile -Value $fp -Encoding ASCII
Write-Log ('published, fingerprint ' + $fp.Substring(0, 12))
Write-Log '--- publish run done ---'
exit 0
