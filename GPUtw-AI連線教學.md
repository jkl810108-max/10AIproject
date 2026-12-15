# GPUtw AI 連線教學（SSH 金鑰＋通道）

履歷篩選系統與同一台電腦上的其他軟體可以共用這條 Ollama 通道。
GPUtw 只接受 **SSH 金鑰登入，不支援密碼登入**（官方說明：https://gputw.ai/zh-TW/docs/ssh-access ）。

- 執行個體登入位址：`pod-執行個體ID@ssh.gputw.ai`，連接埠 `2222`
- 執行個體重建後 pod 編號會變，請以 GPUtw 控制台「執行個體列」上顯示的指令為準

---

## 〇之一、任何 CMD 視窗都能用的 `gputw` 指令（不綁專案）

已安裝在 `C:\Users\你的帳號\gputw`，並加入 PATH（**新開的** CMD 視窗才生效）。換電腦時執行 `tools\gputw-cli\install.cmd` 安裝。

```
gputw ssh pod-xxxx@ssh.gputw.ai -p 2222      連線（「ssh」可省略，直接貼 GPUtw 給的整行也可以）
gputw tunnel pod-xxxx@ssh.gputw.ai -p 2222   開共用 Ollama 通道
gputw key pod-xxxx@ssh.gputw.ai -p 2222      顯示公鑰與啟用連結
gputw list                                   列出用過的連結；之後用編號：gputw 1、gputw tunnel 1
gputw open                                   開 GPUtw「SSH 金鑰」頁
```

第一次連某個連結時，會自動產生金鑰、顯示公鑰（已複製）與啟用連結，貼到 GPUtw 後按 Enter 就繼續連線。金鑰和清單與下方的 `gputw-connect.bat` 共用。

移除：刪掉 `C:\Users\你的帳號\gputw` 資料夾，並在「編輯帳戶的環境變數 → Path」刪掉那一行。

## 〇、懶人做法：用小工具（建議）

雙擊專案資料夾的 **`gputw-connect.bat`**：

1. 貼上 GPUtw 執行個體列上的 SSH 指令（例如 `ssh pod-xxxx@ssh.gputw.ai -p 2222`），用過的會記住，下次輸入編號即可
2. 選 `[2]` 測試登入。若這台沒有專屬金鑰，選擇一把已在 GPUtw 啟用的金鑰。工具會記住這台執行個體的選擇，之後可用 `[5]` 更換。
3. 第一次要建立金鑰時，從金鑰清單選 `[N]`。產生後會顯示並複製公鑰，貼到 GPUtw 的 [SSH 金鑰頁](https://gputw.ai/dashboard/ssh-keys) 並儲存。要再次複製可選 `[1]`。
4. 選 `[3]` 開共用 Ollama 通道。看到 `AI-TUNNEL-READY` 後保持視窗開啟，再到篩選系統的「AI 輔助」用本機 `11435` 載入模型。
5. 要清除舊連線，先選該筆 SSH，再按 `[6]` 並輸入 `y`。工具會移除這筆本機連線紀錄與金鑰選擇，然後回到 SSH 清單。

下面第一～五節是手動做法，工具出問題時再照著做。

---

## 一、第一次設定（每台電腦做一次）

### 步驟 1：產生金鑰

開 PowerShell，執行：

```powershell
ssh-keygen -t ed25519 -C "gputw-recruit-demo"
```

會依序問三件事：

| 畫面顯示 | 怎麼做 |
|---|---|
| `Enter file in which to save the key (C:\Users\你的帳號/.ssh/id_ed25519):` | 直接按 Enter（用預設位置） |
| `Enter passphrase (empty for no passphrase):` | 要設金鑰密碼就輸入；不設就直接按 Enter |
| `Enter same passphrase again:` | 再輸入一次（或再按 Enter） |

出現一個方框圖案（randomart）就完成了。

> 如果出現 `Overwrite (y/n)?`，代表這台電腦已經有金鑰。輸入 `n`，直接用原本那把，跳到步驟 2。

產生的兩個檔案（在 `C:\Users\你的帳號\.ssh\`）：

- `id_ed25519.pub`：**公鑰**，要貼到 GPUtw，可以給別人看
- `id_ed25519`：**私鑰**，絕對不要貼到任何地方、不要傳給任何人

### 步驟 2：複製公鑰

```powershell
Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub
```

複製顯示出來的**整行**，開頭是 `ssh-ed25519 AAAA…`，結尾是 `gputw-recruit-demo`。

### 步驟 3：把公鑰加到 GPUtw

1. 登入 GPUtw 控制台
2. 打開「**SSH 金鑰**」頁：https://gputw.ai/dashboard/ssh-keys
3. 新增金鑰，貼上步驟 2 的整行，儲存

新增後會立即套用到執行中的執行個體，不用重新部署。

### 步驟 4：確認執行個體在執行中

在控制台的執行個體列表，確認狀態是 **RUNNING**。停止中的請先啟動，等一兩分鐘。

### 步驟 5：測試登入

```powershell
ssh pod-執行個體ID@ssh.gputw.ai -p 2222
```

- 第一次連線若問 `Are you sure you want to continue connecting (yes/no)?`，輸入 `yes`
- 若步驟 1 有設金鑰密碼，會問 `Enter passphrase for key`，輸入那個密碼
- 看到遠端的命令列（例如 `root@…#`）就成功

順便確認 Ollama 和模型：

```bash
ollama list
```

確認完輸入 `exit` 離開。

---

## 二、每次要用 AI 功能時

### 步驟 6：開 SSH 通道（視窗不要關）

開一個 PowerShell，執行：

```powershell
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 127.0.0.1:11435:127.0.0.1:11434 -p 2222 pod-執行個體ID@ssh.gputw.ai
```

保持通道視窗開啟，另開 PowerShell 執行 `Invoke-RestMethod http://127.0.0.1:11435/api/tags`。看到回傳的 `models` 就表示能透過通道讀取 Ollama 模型。

### 步驟 7：開系統

雙擊資料夾裡的 `啟動系統.bat`。

### 步驟 8：系統內設定（只有第一次要做）

左側選單「系統」→「AI 輔助」：

1. 選「本地模型」
2. 「位址」保持 `127.0.0.1`，連接埠 `11435`（步驟 6 開的通道）
3. 按「載入模型」
4. 選模型（建議用中文較好的 `qwen2.5:7b`，見第四節）
5. 按「儲存設定」

### 步驟 9：使用 AI 功能

儲存後，各頁會出現「✦」開頭的 AI 按鈕。AI 只給建議，要您看過、確認後才會存；系統不會寄信。

### 其他軟體共用通道

同一台電腦上的寫作工具可以和履歷篩選系統使用同一個通道。寫作工具若支援 Ollama，服務位址填 `http://127.0.0.1:11435`。若支援 OpenAI 相容 API，Base URL 填 `http://127.0.0.1:11435/v1`，API Key 欄位必填時填 `ollama`。模型名稱選 Ollama 清單中的完整名稱，例如 `gemma4-e4b-ud-q6:latest`。

---

## 三、遇到問題時

| 看到的訊息 | 原因 | 怎麼處理 |
|---|---|---|
| 跳出 `password:` | GPUtw 沒有密碼可以輸入；代表金鑰沒被接受，或執行個體沒在執行 | **按 Ctrl+C 取消，不要亂輸入。** 確認步驟 3（公鑰還在）、步驟 4（RUNNING）、pod 編號沒變 |
| `Permission denied (password,publickey)` | 同上 | 同上 |
| `server gave bad signature for RSA key 0: incorrect signature` | GPUtw 伺服器金鑰的警告 | **不影響使用，可忽略** |
| `Connection reset by peer`，回到 `PS C:\...>` | 通道斷了（閒置太久或執行個體停止） | 確認執行個體在執行中，重新執行步驟 6 |
| `administratively prohibited` 或 `open failed` | GPUtw 不允許連接埠轉送 | 改用其他連線方式（需另外研究） |
| `bind … Address already in use` | 本機 11435 已被占用（可能已經開過一個通道） | 關掉舊的通道視窗再開；或確認舊通道其實還能用 |
| 系統顯示「連不到 127.0.0.1:11435」 | 通道沒開或已斷 | 重新執行步驟 6，再按一次 |
| 系統顯示「AI 超過 … 秒沒有回應」 | 模型第一次載入較慢 | 稍等再按一次；或在「AI 輔助」把等候上限調高 |
| 系統顯示「沒有模型」或「AI 服務回報錯誤（404）」 | 選的模型在 GPUtw 上不存在（例如執行個體重建後模型沒了） | 「AI 輔助」重新載入模型並改選 |

---

## 四、換成中文較好的模型（建議）

`deepseek-r1:1.5b` 太小，常寫出英文或錯誤數字。登入執行個體（步驟 5）後執行：

```bash
ollama pull qwen2.5:7b
```

（約 4.7 GB；GPU 記憶體不夠可改 `qwen2.5:3b`）

下載完回到系統「AI 輔助」→「載入模型」→ 改選新模型 → 儲存。

---

## 五、換電腦時

新電腦要重做步驟 1～3（產生新金鑰、把新公鑰加到 GPUtw）。舊電腦不用了，可以在 GPUtw「SSH 金鑰」頁刪掉舊的公鑰。
