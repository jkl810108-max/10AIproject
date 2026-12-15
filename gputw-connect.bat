@echo off
rem GPUtw SSH helper: generate a key for an SSH target, copy the public key, test login, open the AI tunnel.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\gputw-ssh.ps1"
if errorlevel 1 pause
