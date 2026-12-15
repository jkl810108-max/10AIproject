# gputw：在任何 CMD／PowerShell 視窗輸入 GPUtw 的 SSH 連結就能連線（不綁專案）。
#   gputw ssh pod-xxxx@ssh.gputw.ai -p 2222      連線（沒有金鑰會先產生，並顯示公鑰與啟用連結）
#   gputw tunnel pod-xxxx@ssh.gputw.ai -p 2222   開 Ollama 通道（本機 127.0.0.1:11435 → 執行個體 11434）
#   gputw key pod-xxxx@ssh.gputw.ai -p 2222      只顯示公鑰與啟用連結
#   gputw list                                   列出用過的連結；之後可用編號：gputw 1、gputw tunnel 1
#   gputw open                                   用瀏覽器開 GPUtw「SSH 金鑰」頁
# 金鑰：%USERPROFILE%\.ssh\gputw_<pod 前 8 碼>（與專案的 gputw-connect.bat 共用）。私鑰不顯示、不複製。

$Rest = @($args)   # 不用 param()：才不會把「-p 2222」當成參數名稱
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sshDir = Join-Path $env:USERPROFILE '.ssh'
$listFile = Join-Path $sshDir 'gputw-targets.txt'
$keysUrl = 'https://gputw.ai/dashboard/ssh-keys'
$localPort = 11435; $remotePort = 11434

function Usage {
  Write-Host '用法：' -ForegroundColor Cyan
  Write-Host '  gputw ssh pod-xxxx@ssh.gputw.ai -p 2222      連線（「ssh」可省略）'
  Write-Host '  gputw tunnel pod-xxxx@ssh.gputw.ai -p 2222   開 Ollama 通道（127.0.0.1:11435）'
  Write-Host '  gputw key pod-xxxx@ssh.gputw.ai -p 2222      顯示公鑰與啟用連結'
  Write-Host '  gputw list                                   列出用過的連結（之後可用編號，例如 gputw 1）'
  Write-Host '  gputw open                                   開啟 GPUtw「SSH 金鑰」頁'
}

if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) { Write-Host '找不到 ssh：請到「設定 → 系統 → 選用功能」安裝「OpenSSH 用戶端」。' -ForegroundColor Red; exit 1 }
if (-not (Test-Path $sshDir)) { New-Item -ItemType Directory -Path $sshDir | Out-Null }

function Parse-Target([string]$text) {
  $t = $text.Trim()
  if ($t -notmatch '([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+)') { return $null }
  $user = $Matches[1]; $hostName = $Matches[2]; $port = 22
  if ($t -match '-p\s*(\d{1,5})') { $port = [int]$Matches[1] }
  if ($port -lt 1 -or $port -gt 65535) { return $null }
  $id = if ($user -match '^pod-([0-9a-fA-F]{8})') { $Matches[1].ToLower() } else { ($user + '_' + $hostName) -replace '[^A-Za-z0-9]', '_' }
  [pscustomobject]@{ User = $user; Host = $hostName; Port = $port; Key = (Join-Path $sshDir ('gputw_' + $id)); Label = ('gputw-' + $id); Line = ('{0}@{1} -p {2}' -f $user, $hostName, $port) }
}
function Load-Targets { if (-not (Test-Path $listFile)) { return @() }; @(Get-Content $listFile -Encoding UTF8 | Where-Object { $_.Trim() } | ForEach-Object { Parse-Target $_ } | Where-Object { $_ }) }
function Save-Target($tg) {
  $lines = @(); if (Test-Path $listFile) { $lines = @(Get-Content $listFile -Encoding UTF8 | Where-Object { $_.Trim() -and $_.Trim() -ne $tg.Line }) }
  Set-Content -Path $listFile -Value (@($tg.Line) + $lines) -Encoding UTF8
}

function Show-Key($tg) {
  $pub = (Get-Content ($tg.Key + '.pub') -Raw).Trim()
  Write-Host ''
  Write-Host '公鑰（可以給別人看，已複製到剪貼簿）：' -ForegroundColor Cyan
  Write-Host $pub
  try { Set-Clipboard -Value $pub } catch { }
  Write-Host ''
  Write-Host '啟用連結（貼上公鑰並儲存即啟用）：' -ForegroundColor Cyan
  Write-Host ('  ' + $keysUrl)
  $a = Read-Host '要現在用瀏覽器打開嗎？(Y/n)'
  if ($a.Trim() -eq '' -or $a.Trim().ToLower() -eq 'y') { Start-Process $keysUrl }
}

function Ensure-Key($tg) {
  if (Test-Path $tg.Key) { return $false }
  Write-Host ('這個連結還沒有金鑰，產生新金鑰：{0}' -f $tg.Key) -ForegroundColor Cyan
  Write-Host '問 passphrase（金鑰密碼）時，不設就直接按 Enter 兩次。'
  & ssh-keygen -t ed25519 -C $tg.Label -f $tg.Key
  if (-not (Test-Path ($tg.Key + '.pub'))) { Write-Host '金鑰沒有產生成功。' -ForegroundColor Red; exit 1 }
  Show-Key $tg
  [void](Read-Host '在 GPUtw 貼好公鑰並儲存後，按 Enter 繼續連線')
  return $true
}

$opts = @('-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=30')

# 解析：第一個字可能是子指令；其餘是 SSH 連結或用過的編號
$words = @($Rest | Where-Object { $_ -ne $null -and $_ -ne '' })
$cmd = 'ssh'
if ($words.Count -and $words[0].ToLower() -in @('ssh', 'tunnel', 'key', 'list', 'open', 'help', '-h', '--help', '/?')) { $cmd = $words[0].ToLower(); $words = @($words | Select-Object -Skip 1) }
if ($cmd -in @('help', '-h', '--help', '/?')) { Usage; exit 0 }
if ($cmd -eq 'open') { Start-Process $keysUrl; Write-Host ('已開啟 ' + $keysUrl); exit 0 }
$saved = Load-Targets
if ($cmd -eq 'list' -or ($words.Count -eq 0)) {
  if (-not $saved.Count) { Write-Host '還沒有用過的連結。'; Usage; exit 0 }
  Write-Host '用過的連結：' -ForegroundColor Cyan
  for ($i = 0; $i -lt $saved.Count; $i++) { Write-Host ('  [{0}] {1}{2}' -f ($i + 1), $saved[$i].Line, $(if (Test-Path $saved[$i].Key) { '' } else { '（尚無金鑰）' })) }
  if ($cmd -eq 'list') { exit 0 }
  Usage; exit 0
}
$text = ($words -join ' ')
if ($text -match '^\s*(\d+)\s*$' -and [int]$Matches[1] -ge 1 -and [int]$Matches[1] -le $saved.Count) { $tg = $saved[[int]$Matches[1] - 1] }
else {
  $tg = Parse-Target $text
  if (-not $tg) { Write-Host ('看不懂這個連結：{0}' -f $text) -ForegroundColor Red; Usage; exit 1 }
}
Save-Target $tg
$dest = '{0}@{1}' -f $tg.User, $tg.Host

if ($cmd -eq 'key') {
  if (-not (Ensure-Key $tg)) { Show-Key $tg }
  exit 0
}
[void](Ensure-Key $tg)
if ($cmd -eq 'tunnel') {
  Write-Host ('開啟通道：本機 127.0.0.1:{0} → {1} 的 {2}。游標停住就是成功，視窗不要關；Ctrl+C 結束。' -f $localPort, $tg.Line, $remotePort) -ForegroundColor Cyan
  & ssh -i $tg.Key @opts -N -o ExitOnForwardFailure=yes -L ('127.0.0.1:{0}:127.0.0.1:{1}' -f $localPort, $remotePort) -p $tg.Port $dest
} else {
  Write-Host ('連線到 {0}（離開請輸入 exit）' -f $tg.Line) -ForegroundColor Cyan
  & ssh -i $tg.Key @opts -p $tg.Port $dest
}
if ($LASTEXITCODE -eq 255) {
  Write-Host ''
  Write-Host '連線失敗。請確認：公鑰已加到 GPUtw「SSH 金鑰」頁、執行個體是 RUNNING、連結的 pod 編號正確。' -ForegroundColor Red
  Write-Host ('  看公鑰與啟用連結：gputw key {0}' -f $tg.Line)
}
exit $LASTEXITCODE
