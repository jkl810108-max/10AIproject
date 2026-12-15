# GPUtw SSH 小工具：依提供的 SSH 指令產生專屬金鑰、複製公鑰、測試登入、開 AI 通道。
# 用法：雙擊專案資料夾的 gputw-connect.bat（或 powershell -ExecutionPolicy Bypass -File tools\gputw-ssh.ps1）
# 金鑰存在 %USERPROFILE%\.ssh\gputw_<pod 前 8 碼>；用過的 SSH 記在 %USERPROFILE%\.ssh\gputw-targets.txt。
# 私鑰不會顯示、不會複製、不會上傳；畫面與剪貼簿只有公鑰。

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sshDir = Join-Path $env:USERPROFILE '.ssh'
$listFile = Join-Path $sshDir 'gputw-targets.txt'
$localPort = 11435     # 系統「AI 輔助」預設的本機連接埠
$remotePort = 11434    # Ollama 在執行個體上的連接埠
$keysUrl = 'https://gputw.ai/dashboard/ssh-keys'   # GPUtw 控制台「SSH 金鑰」頁（貼公鑰啟用）

function Pause-Key([string]$msg = '按 Enter 繼續') { [void](Read-Host $msg) }

if (-not (Get-Command ssh -ErrorAction SilentlyContinue) -or -not (Get-Command ssh-keygen -ErrorAction SilentlyContinue)) {
  Write-Host '找不到 ssh / ssh-keygen。請到 Windows「設定 → 系統 → 選用功能」安裝「OpenSSH 用戶端」後再執行。' -ForegroundColor Red
  Pause-Key; exit 1
}
if (-not (Test-Path $sshDir)) { New-Item -ItemType Directory -Path $sshDir | Out-Null }

# 解析 SSH 指令：接受「ssh pod-xxx@ssh.gputw.ai -p 2222」「pod-xxx@ssh.gputw.ai -p 2222」等寫法
function Parse-Target([string]$text) {
  $t = $text.Trim().Replace('\.', '.')
  if ($t -notmatch '([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+)(?=\s|$)') { return $null }
  $user = $Matches[1]; $hostName = $Matches[2]
  $port = 22
  if ($t -match '-p\s*(\d{1,5})') { $port = [int]$Matches[1] }
  if ($port -lt 1 -or $port -gt 65535) { return $null }
  $id = if ($user -match '^pod-([0-9a-fA-F]{8})') { $Matches[1].ToLower() } else { ($user + '_' + $hostName) -replace '[^A-Za-z0-9]', '_' }
  [pscustomobject]@{ User = $user; Host = $hostName; Port = $port; Key = (Join-Path $sshDir ('gputw_' + $id)); Label = ('gputw-' + $id); Line = ('{0}@{1} -p {2}' -f $user, $hostName, $port) }
}

function Load-Targets {
  if (-not (Test-Path $listFile)) { return @() }
  @(Get-Content $listFile -Encoding UTF8 | Where-Object { $_.Trim() } | ForEach-Object { Parse-Target $_ } | Where-Object { $_ })
}

function Save-Target($tg) {
  $lines = @(); if (Test-Path $listFile) { $lines = @(Get-Content $listFile -Encoding UTF8 | Where-Object { $_.Trim() -and $_.Trim() -ne $tg.Line }) }
  Set-Content -Path $listFile -Value (@($tg.Line) + $lines) -Encoding UTF8
}

function Get-KeyChoicePath($tg) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $targetId = '{0}@{1}:{2}' -f $tg.User, $tg.Host.ToLowerInvariant(), $tg.Port
  try { $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($targetId)) }
  finally { $sha.Dispose() }
  $id = [BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant()
  Join-Path $sshDir ('gputw-key-' + $id + '.txt')
}

function Get-TargetKey($tg) {
  $choicePath = Get-KeyChoicePath $tg
  if (Test-Path -LiteralPath $choicePath -PathType Leaf) {
    $name = Get-Content -LiteralPath $choicePath -TotalCount 1 -ErrorAction SilentlyContinue
    if ($name -match '^gputw_[A-Za-z0-9_]+$') {
      $key = Join-Path $sshDir $name
      if (Test-Path -LiteralPath $key -PathType Leaf) { return $key }
    }
  }
  if (Test-Path -LiteralPath $tg.Key -PathType Leaf) { return $tg.Key }
}

function Save-KeyChoice($tg, [string]$key) {
  try { Set-Content -LiteralPath (Get-KeyChoicePath $tg) -Value (Split-Path -Leaf $key) -Encoding ASCII }
  catch { Write-Host '這次會使用選取的金鑰，但無法儲存選擇。' -ForegroundColor Yellow }
}

function Remove-SavedTarget($tg) {
  $confirm = Read-Host ('要從本機清單刪除 {0} 嗎？(y/N)' -f $tg.Line)
  if ($confirm.Trim() -ne 'y') { return $false }

  try {
    if (Test-Path -LiteralPath $listFile -PathType Leaf) {
      $remaining = @(Get-Content -LiteralPath $listFile -Encoding UTF8 | Where-Object {
        $saved = Parse-Target $_
        -not $saved -or $saved.User -cne $tg.User -or $saved.Host -ine $tg.Host -or $saved.Port -ne $tg.Port
      })
      Set-Content -LiteralPath $listFile -Value $remaining -Encoding UTF8
    }
  } catch {
    Write-Host ('無法更新 SSH 清單：{0}' -f $_.Exception.Message) -ForegroundColor Red
    return $false
  }

  try {
    $choicePath = Get-KeyChoicePath $tg
    if (Test-Path -LiteralPath $choicePath -PathType Leaf) { Remove-Item -LiteralPath $choicePath }
  } catch {
    Write-Host ('SSH 紀錄已刪除，但無法清除這筆連線的金鑰選擇：{0}' -f $_.Exception.Message) -ForegroundColor Yellow
    return $true
  }
  Write-Host '已從本機清單刪除這筆 SSH 紀錄。' -ForegroundColor Green
  return $true
}

function Choose-Target {
  $saved = @(Load-Targets)
  Write-Host ''
  Write-Host '=== GPUtw SSH 小工具 ===' -ForegroundColor Cyan
  if ($saved.Count) {
    Write-Host '用過的 SSH：'
    for ($i = 0; $i -lt $saved.Count; $i++) {
      $key = Get-TargetKey $saved[$i]
      $has = if ($key) { Split-Path -Leaf $key } else { '待選金鑰' }
      Write-Host ('  [{0}] {1}（{2}）' -f ($i + 1), $saved[$i].Line, $has)
    }
    Write-Host '輸入編號選擇，或直接貼上新的 SSH 指令：'
  } else {
    Write-Host '請貼上 GPUtw 執行個體列上的 SSH 指令，例如：'
    Write-Host '  ssh pod-xxxxxxxx-....@ssh.gputw.ai -p 2222'
  }
  Write-Host '輸入 0 可離開。'
  while ($true) {
    $in = Read-Host '>'
    if ($in.Trim() -eq '0') { return }
    if ($in -match '^\s*(\d+)\s*$' -and $saved.Count -and [int]$Matches[1] -ge 1 -and [int]$Matches[1] -le $saved.Count) { return $saved[[int]$Matches[1] - 1] }
    $tg = Parse-Target $in
    if ($tg) { Save-Target $tg; return $tg }
    Write-Host '看不懂這個指令，需要「帳號@主機」，例如 pod-xxxx@ssh.gputw.ai -p 2222。請再貼一次：' -ForegroundColor Yellow
  }
}

function New-TargetKey($tg) {
  if ((Test-Path -LiteralPath $tg.Key) -or (Test-Path -LiteralPath ($tg.Key + '.pub'))) {
    Write-Host '專屬金鑰檔已存在。請選取現有金鑰。' -ForegroundColor Yellow
    return
  }
  Write-Host ''
  Write-Host ('產生新金鑰：{0}' -f $tg.Key) -ForegroundColor Cyan
  Write-Host '接著會問 passphrase（金鑰密碼）：要設就輸入，不設就直接按 Enter 兩次。'
  & ssh-keygen -t ed25519 -C $tg.Label -f $tg.Key | Out-Host
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath ($tg.Key + '.pub') -PathType Leaf)) {
    Write-Host '金鑰沒有產生成功。' -ForegroundColor Red
    return
  }
  Write-Host '金鑰產生完成。' -ForegroundColor Green
  $tg.Key
}

function Choose-Key($tg, [switch]$ShowKey) {
  $keys = @(Get-ChildItem -LiteralPath $sshDir -Filter 'gputw_*.pub' -File | Sort-Object Name | ForEach-Object {
    $key = Join-Path $sshDir $_.BaseName
    if ($_.BaseName -match '^gputw_[A-Za-z0-9_]+$' -and (Test-Path -LiteralPath $key -PathType Leaf)) { $key }
  })
  Write-Host ''
  Write-Host '為這台執行個體選擇已在 GPUtw 啟用的金鑰：' -ForegroundColor Cyan
  for ($i = 0; $i -lt $keys.Count; $i++) {
    Write-Host ('  [{0}] {1}' -f ($i + 1), (Split-Path -Leaf $keys[$i]))
  }
  Write-Host '  [N] 產生此執行個體的專屬金鑰'
  Write-Host '  [0] 取消'
  while ($true) {
    $choice = (Read-Host '請選擇金鑰').Trim()
    if ($choice -eq '0') { return }
    $creating = $choice -eq 'N'
    if ($creating) {
      $key = New-TargetKey $tg
    } else {
      $index = 0
      if (-not [int]::TryParse($choice, [ref]$index) -or $index -lt 1 -or $index -gt $keys.Count) {
        Write-Host '請輸入清單中的金鑰編號、N 或 0。' -ForegroundColor Yellow
        continue
      }
      $key = $keys[$index - 1]
    }
    if ($key) {
      Save-KeyChoice $tg $key
      if ($creating -or $ShowKey) { Show-PublicKey $key }
    }
    return $key
  }
}

function Get-ConnectionKey($tg, [switch]$ShowKey) {
  $key = Get-TargetKey $tg
  if (-not $key) { return (Choose-Key $tg -ShowKey:$ShowKey) }
  if ($ShowKey) { Show-PublicKey $key }
  $key
}

# 啟用連結：GPUtw 控制台「SSH 金鑰」頁；可選擇直接用預設瀏覽器打開
function Show-ActivateLink {
  Write-Host ''
  Write-Host '啟用連結（GPUtw 控制台「SSH 金鑰」頁，貼上公鑰並儲存即啟用）：' -ForegroundColor Cyan
  Write-Host ('  ' + $keysUrl) -ForegroundColor White
  $a = Read-Host '要現在用瀏覽器打開嗎？(Y/n)'
  if ($a.Trim() -eq '' -or $a.Trim().ToLower() -eq 'y') { Start-Process $keysUrl; Write-Host '已開啟瀏覽器（若要求登入，請先登入 GPUtw）。' -ForegroundColor Green }
}

function Show-PublicKey([string]$key) {
  $pubPath = $key + '.pub'
  if (-not (Test-Path -LiteralPath $pubPath -PathType Leaf)) {
    Write-Host '找不到這把金鑰的 .pub 檔。可用 [5] 選擇另一把金鑰。' -ForegroundColor Yellow
    return
  }
  $pub = (Get-Content -LiteralPath $pubPath -Raw).Trim()
  Write-Host ''
  Write-Host '這是公鑰（可以給別人看）：' -ForegroundColor Cyan
  Write-Host $pub -ForegroundColor White
  try { Set-Clipboard -Value $pub; Write-Host '已複製到剪貼簿。' -ForegroundColor Green } catch { Write-Host '（無法自動複製，請手動選取上面那行）' }
  Write-Host ''
  Write-Host '請到 GPUtw 控制台 →「SSH 金鑰」→ 新增，貼上這一行並儲存。'
  Write-Host '並確認執行個體狀態是 RUNNING。私鑰（沒有 .pub 的檔案）絕對不要貼到任何地方。'
  Show-ActivateLink
}

$sshOpts = @('-o', 'IdentitiesOnly=yes', '-o', 'PreferredAuthentications=publickey', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=20')

function Test-Login($tg) {
  $key = Get-ConnectionKey $tg
  if (-not $key) { return }
  Write-Host ''
  Write-Host ('使用 {0} 測試登入…' -f (Split-Path -Leaf $key)) -ForegroundColor Cyan
  & ssh -i $key @sshOpts -p $tg.Port -- ('{0}@{1}' -f $tg.User, $tg.Host) 'echo LOGIN-OK; if command -v ollama >/dev/null 2>&1; then ollama list || :; else echo OLLAMA-NOT-INSTALLED; fi'
  if ($LASTEXITCODE -eq 0) { Write-Host '登入成功。' -ForegroundColor Green; return }
  Write-Host '登入失敗。請確認：公鑰已加到 GPUtw「SSH 金鑰」頁、執行個體是 RUNNING、SSH 指令的 pod 編號正確。' -ForegroundColor Red
  Write-Host ('  啟用連結：' + $keysUrl) -ForegroundColor White
  Write-Host '可按 [5] 更換金鑰後再試。' -ForegroundColor Yellow
}

function Open-Tunnel($tg) {
  foreach ($listener in [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()) {
    if ($listener.Port -eq $localPort -and $listener.Address.IPAddressToString -in @('127.0.0.1', '0.0.0.0', '::')) {
      Write-Host ('本機連接埠 {0} 已被占用。若已有通道，可先到系統載入模型清單。要重開通道，請先關閉占用該埠的程式。' -f $localPort) -ForegroundColor Red
      return
    }
  }
  $key = Get-ConnectionKey $tg
  if (-not $key) { return }
  Write-Host ''
  Write-Host ('使用 {0} 建立 AI 通道：本機 127.0.0.1:{1} → 執行個體 {2}' -f (Split-Path -Leaf $key), $localPort, $remotePort) -ForegroundColor Cyan
  Write-Host '看到 AI-TUNNEL-READY 後，保持此視窗開啟。同一台電腦上的軟體可共用以下位址。'
  Write-Host ('  Ollama API          http://127.0.0.1:{0}' -f $localPort)
  Write-Host ('  OpenAI 相容 Base URL http://127.0.0.1:{0}/v1' -f $localPort)
  Write-Host '要結束通道請按 Ctrl+C。'
  & ssh -i $key @sshOpts -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o PermitLocalCommand=yes -o 'LocalCommand=echo AI-TUNNEL-READY' -L ('127.0.0.1:{0}:127.0.0.1:{1}' -f $localPort, $remotePort) -p $tg.Port -- ('{0}@{1}' -f $tg.User, $tg.Host)
  if ($LASTEXITCODE -eq 255) {
    Write-Host 'SSH 通道未能建立或已中斷，請查看上方錯誤。若金鑰被拒絕，可按 [5] 更換。' -ForegroundColor Red
    return
  }
  Write-Host '通道已結束（斷線或被關閉）。' -ForegroundColor Yellow
}

$tg = Choose-Target
while ($tg) {
  Write-Host ''
  Write-Host ('目前：{0}' -f $tg.Line) -ForegroundColor Cyan
  $currentKey = Get-TargetKey $tg
  $keyName = if ($currentKey) { Split-Path -Leaf $currentKey } else { '待選擇' }
  Write-Host ('使用金鑰：{0}' -f $keyName)
  Write-Host '  [1] 顯示並複製公鑰＋啟用連結（貼到 GPUtw「SSH 金鑰」頁）'
  Write-Host '  [2] 測試登入（並列出 Ollama 模型）'
  Write-Host '  [3] 開共用 Ollama 通道（本機軟體可共用）'
  Write-Host '  [4] 換一個 SSH'
  Write-Host '  [5] 更換此執行個體的金鑰'
  Write-Host '  [6] 刪除這筆 SSH 紀錄'
  Write-Host '  [0] 離開'
  switch ((Read-Host '請選擇').Trim()) {
    '1' { [void](Get-ConnectionKey $tg -ShowKey) }
    '2' { Test-Login $tg }
    '3' { Open-Tunnel $tg }
    '4' { $tg = Choose-Target }
    '5' { [void](Choose-Key $tg) }
    '6' { if (Remove-SavedTarget $tg) { $tg = Choose-Target } }
    '0' { exit 0 }
    default { Write-Host '請輸入 0～6。' -ForegroundColor Yellow }
  }
}
