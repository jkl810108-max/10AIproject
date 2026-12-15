@echo off
rem Local test mailbox for the mail import feature (no real mailbox, no password).
rem Usage: test-mailbox.bat [folder] [--port 1143] [--login]
cd /d "%~dp0"
node tools\test-imap-server.mjs %*
pause
