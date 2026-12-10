@echo off
rem ===================================================================
rem  Recruit system launcher (double-click to start).
rem  KEEP THIS FILE ASCII-ONLY. cmd.exe mis-reads UTF-8 (chcp 65001)
rem  batch lines after a goto and runs pieces of Chinese text as
rem  commands (2026-12-10). All Chinese messages are in src\launcher\
rem  and are only displayed with "type".
rem  Must stay CRLF (see .gitattributes: *.bat -text).
rem ===================================================================
chcp 65001 >nul
cd /d "%~dp0"
set "MSG=%~dp0src\launcher"
call :settitle
type "%MSG%\banner.txt"
echo.

rem 1. Node.js 26 or later is required
where node >nul 2>nul
if errorlevel 1 goto nonode
set NODEMAJOR=0
for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 26 goto oldnode

rem 2. First run: install packages, then continue straight to start
if exist "node_modules\fflate\package.json" if exist "node_modules\unpdf\package.json" goto run
type "%MSG%\installing.txt"
set npm_config_update_notifier=false
call npm ci --no-audit --no-fund --loglevel=error
if errorlevel 1 goto installfail
call :settitle
type "%MSG%\installed.txt"
echo.

:run
rem 3. Start the web server and open the browser.
rem    Exit code 3 = the system is already running (browser opened).
node src/cli.ts serve 3000 --open
if errorlevel 3 goto already
if errorlevel 1 goto runfail
type "%MSG%\ended.txt"
pause
exit /b 0

:already
type "%MSG%\already.txt"
timeout /t 8 /nobreak >nul
exit /b 0

:runfail
type "%MSG%\runfail.txt"
pause >nul
exit /b 1

:installfail
type "%MSG%\installfail.txt"
pause
exit /b 1

:nonode
type "%MSG%\nonode.txt"
call :opendownload
timeout /t 10 /nobreak >nul
exit /b 1

:oldnode
echo Node.js v%NODEMAJOR%
type "%MSG%\oldnode.txt"
call :opendownload
timeout /t 10 /nobreak >nul
exit /b 1

:opendownload
start "" "https://nodejs.org/zh-tw/download"
for /f "usebackq delims=" %%f in ("%MSG%\guide-name.txt") do start "" "%~dp0%%f"
exit /b 0

:settitle
for /f "usebackq delims=" %%t in ("%MSG%\title.txt") do title %%t
exit /b 0
