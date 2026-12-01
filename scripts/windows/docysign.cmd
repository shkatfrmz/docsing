@echo off
rem DocySign helper for Windows. Run "docysign.cmd" with no arguments for the list of commands.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0docysign.ps1" %*
exit /b %ERRORLEVEL%
