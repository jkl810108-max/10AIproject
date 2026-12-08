@echo off
chcp 65001 >nul
title 履歷篩選系統（本機）
cd /d "%~dp0"

echo ============================================
echo   履歷篩選系統（本機）
echo   關閉這個視窗就會結束系統。
echo ============================================
echo.

rem 1. 檢查 Node.js（需要 26 以上版本）
where node >nul 2>nul
if errorlevel 1 goto :nonode
for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 26 goto :oldnode

rem 2. 第一次執行：安裝必要套件（之後會略過）
if exist "node_modules\fflate\package.json" if exist "node_modules\unpdf\package.json" goto :run
echo 第一次執行，正在安裝必要套件（需要網路，約 1 分鐘）...
call npm ci --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo [錯誤] 套件安裝失敗。請確認網路連線後再雙擊一次；仍失敗請參考「使用說明.html」。
  pause
  exit /b 1
)
echo.

:run
rem 3. 啟動網頁伺服器，完成後自動開啟瀏覽器
node src/cli.ts serve 3000 --open
if errorlevel 1 (
  echo.
  pause
  exit /b 1
)
echo.
echo 系統已結束。
pause
exit /b 0

:nonode
echo [需要安裝] 這台電腦還沒有安裝 Node.js。
echo 即將開啟 Node.js 下載頁與使用說明。請安裝 26 版以上，裝好後再雙擊本檔案。
echo 下載頁往下捲，按綠色的「Windows 安裝程式 (.msi)」；詳細步驟見「使用說明.html」第一章。
start "" "https://nodejs.org/zh-tw/download"
start "" "%~dp0使用說明.html"
pause
exit /b 1

:oldnode
echo [需要更新] 目前的 Node.js 是 %NODEMAJOR% 版，本系統需要 26 版以上。
echo 即將開啟 Node.js 下載頁。更新後再雙擊本檔案。
echo 下載頁往下捲，按綠色的「Windows 安裝程式 (.msi)」；詳細步驟見「使用說明.html」第一章。
start "" "https://nodejs.org/zh-tw/download"
pause
exit /b 1
