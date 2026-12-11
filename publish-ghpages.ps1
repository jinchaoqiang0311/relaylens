# publish-ghpages.ps1 - Publish dist-relay to GitHub Pages (gh-pages branch)
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File publish-ghpages.ps1
# Prereq: node build-relay.js must have been run first.
$ErrorActionPreference = 'Stop'

# 环境修复:本机 Git for Windows 自带 ssh 找不到 ~/.ssh 密钥(交互式 ssh 可用但 git 调 bundled ssh 失败),
# 导致 "Could not read from remote repository"。用 $env:GIT_SSH_COMMAND 指向系统 OpenSSH(正斜杠:反斜杠会被 git
# 交给的 POSIX shell 当转义符而丢失,造成 "command not found");并显式设 HOME 让 key / known_hosts 可定位。
$env:GIT_SSH_COMMAND = "C:/Windows/System32/OpenSSH/ssh.exe -i C:/Users/Administrator/.ssh/id_ed25519 -o StrictHostKeyChecking=no"
$env:HOME = $env:USERPROFILE

$root = 'c:\Users\Administrator\Desktop\relaylens'
$dist = Join-Path $root 'dist-relay'
$tmp  = Join-Path $env:TEMP 'relaylens-ghpages'
$remote = 'git@github.com:jinchaoqiang0311/relaylens.git'

# 0) preflight: structure + secret scan
$bad = 0
Get-ChildItem (Join-Path $dist '*.html') | ForEach-Object {
  $h = [System.IO.File]::ReadAllText($_.FullName)
  $idx = $h.IndexOf('</html>')
  $residual = if ($idx -ge 0) { $h.Substring($idx + 7).Trim() } else { 'NO-CLOSING-TAG' }
  $o = [regex]::Matches($h, '<script\b').Count
  $c = [regex]::Matches($h, '</script>').Count
  if (($residual -is [string] -and $residual.Length -gt 0) -or $o -ne $c -or -not $h.TrimEnd().EndsWith('</html>')) {
    $bad++; Write-Output ("BAD page: " + $_.Name)
  }
}
$sk = 0; $pem = 0
Get-ChildItem $dist -Recurse -File -Include *.html,*.js,*.css,*.json,*.txt,*.xml,*.svg,*.md | ForEach-Object {
  $txt = [System.IO.File]::ReadAllText($_.FullName)
  $sk += ([regex]::Matches($txt, 'sk-[A-Za-z0-9]{20,}')).Count
  $pem += ([regex]::Matches($txt, '-----BEGIN [A-Z ]*PRIVATE KEY-----')).Count
}
$opsLeak = Test-Path (Join-Path $dist 'ops.html')
Write-Output ("preflight: badPages=" + $bad + " sk=" + $sk + " pem=" + $pem + " opsLeak=" + $opsLeak)
if ($bad -gt 0 -or $sk + $pem -gt 0 -or $opsLeak) { throw 'preflight FAILED, abort publish' }

# 1) stage clean tree
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Path $tmp | Out-Null
Copy-Item (Join-Path $dist '*') $tmp -Recurse
New-Item -ItemType File -Path (Join-Path $tmp '.nojekyll') | Out-Null

# 2) commit gh-pages
Set-Location $tmp
git init -q -b gh-pages
git add -A
git -c user.name='relaylens' -c user.email='relaylens@local' commit -q -m ("publish dist-relay " + (Get-Date -Format 'yyyy-MM-dd HH:mm'))

# 3) push (git writes progress to stderr; do NOT let PS 5.1 turn that into a terminating error)
# gh-pages 每次由 dist-relay 全量重建、历史不连续,必须 force;该分支是纯构建产物,force 是安全的。
# ⚠ 此做法仅限 gh-pages,严禁对 master/main 使用。
# 直接调用 git 推 URL(不建命名 remote:`git remote add` 在本机 -File 语境下会静默失败,直接推 URL 规避)。
# -c 字面量直传 core.sshCommand(系统 OpenSSH + 正斜杠密钥路径,反斜杠会被 git 交给的 POSIX shell 当转义符),
# 不经 $env 也不经变量,彻底规避 powershell -File 下 env 不透传 / 变量为空。
# PS 5.1 下 native stderr 可能被当终止性错误:用 Continue + 2>&1 捕获,只信 $LASTEXITCODE。
# 注意:gh-pages 是纯构建产物,force 安全;严禁用于 master/main。
$ErrorActionPreference = 'Continue'
$pushOut = & git -c 'core.sshCommand=C:/Windows/System32/OpenSSH/ssh.exe -i C:/Users/Administrator/.ssh/id_ed25519 -o StrictHostKeyChecking=no' push --force $remote gh-pages 2>&1
$pushCode = $LASTEXITCODE
$pushOut | Select-Object -Last 3 | ForEach-Object { $_.ToString() }
if ($pushCode -ne 0) { throw "git push failed (exit $pushCode)" }
# verify remote branch updated（直接查 URL，脚本已不设命名 remote）
# 全程保持 Continue:PS5.1 若在 push 后立刻切回 Stop,会把 git 延迟的 native stderr 当终止错误(误报 EXIT=1)
$ref = git ls-remote $remote refs/heads/gh-pages 2>$null
Write-Output ('remote gh-pages -> ' + $ref)
Write-Output ('published gh-pages @ ' + (Get-Date -Format 'yyyy-MM-dd HH:mm'))
# 显式 exit 0:push 失败时上一行已 throw(不会到这里),故此处固定 0
exit 0
