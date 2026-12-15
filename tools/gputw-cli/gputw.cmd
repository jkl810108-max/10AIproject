@echo off
rem gputw: connect to a GPUtw SSH link from any CMD window. Usage: gputw help
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0gputw.ps1" %*
