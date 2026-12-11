# HeyRoute 反向隧道守护（RelayLensHeyrouteTunnel 计划任务拉起，SYSTEM 常驻）
#
# 背景：阿里云服务器(47.102.222.19)直连 heyroute.ai 被网络阻断（DNS 污染 + CF 真实 IP
# 直连被重置），本地机器同样直连不通，只有本地代理软件(127.0.0.1:7888)可达。
# 本脚本用 SSH 反向转发把本地 7888 暴露给服务器 127.0.0.1:17888：
#   ssh -N -R 17888:127.0.0.1:7888 root@47.102.222.19
# 服务器 relay_scraper.py 对 heyroute 站配置 "proxy": "http://127.0.0.1:17888"
# （stations.json 站点级字段），其余站不走隧道。
#
# 可靠性设计（2026-12-11 教训：裸 ssh 进程挂 6 小时后转发链路静默死亡，服务器侧
# 17888 仍在监听但转发超时）：
#   - ServerAliveInterval=30 / CountMax=3：90 秒无响应即判定链路死亡，主动断开重连；
#   - ExitOnForwardFailure=yes：17888 被残留会话占住时立即失败退出（而不是空转发）；
#   - 外层 while 循环断线 10 秒后自动重连，日志写 logs/tunnel-heyroute.log。

param([int]$RetrySec = 10)

$root = Split-Path -Parent $PSScriptRoot
$log  = Join-Path $root "logs\tunnel-heyroute.log"
$key  = Join-Path $root "deploy\aliyun_key"

function Log($m) {
  "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m" |
    Out-File -FilePath $log -Append -Encoding utf8
}

Log "=== tunnel-heyroute guard start (pid $PID) ==="

while ($true) {
  # 优先用 Windows 自带 OpenSSH（其 ACL 校验接受 owner=Administrator/SYSTEM 的密钥）；
  # Git 自带的 MSYS ssh 在 SYSTEM 账户下会把合法密钥误判为 "too open"
  $ssh = Join-Path $env:WINDIR "System32\OpenSSH\ssh.exe"
  if (-not (Test-Path $ssh)) { $ssh = "ssh.exe" }
  Log "ssh dialing ($ssh) -N -R 17888:127.0.0.1:7888 root@47.102.222.19"
  & $ssh -N -R "17888:127.0.0.1:7888" `
      -i $key `
      -o ServerAliveInterval=30 -o ServerAliveCountMax=3 `
      -o ExitOnForwardFailure=yes -o ConnectTimeout=15 `
      -o StrictHostKeyChecking=accept-new `
      -p 22 root@47.102.222.19 2>&1 |
    ForEach-Object { Log "ssh: $_" }
  Log "ssh exited (code $LASTEXITCODE), retry in ${RetrySec}s"
  Start-Sleep -Seconds $RetrySec
}
