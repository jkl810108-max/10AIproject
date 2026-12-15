@echo off
rem Install the gputw command: copy to %USERPROFILE%\gputw and add that folder to the user PATH.
set "DEST=%USERPROFILE%\gputw"
if not exist "%DEST%" mkdir "%DEST%"
copy /Y "%~dp0gputw.ps1" "%DEST%\" >nul
copy /Y "%~dp0gputw.cmd" "%DEST%\" >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=Join-Path $env:USERPROFILE 'gputw'; $p=[Environment]::GetEnvironmentVariable('Path','User'); if (-not (($p -split ';') -contains $d)) { [Environment]::SetEnvironmentVariable('Path', ($(if ($p) { $p.TrimEnd(';') + ';' } else { '' }) + $d), 'User'); Write-Host 'PATH updated.' } else { Write-Host 'PATH already contains it.' }"
echo.
echo Installed to %DEST%
echo Open a NEW CMD window, then type: gputw help
pause
