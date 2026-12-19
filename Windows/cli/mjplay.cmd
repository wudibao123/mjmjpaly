@echo off
chcp 65001 >nul 2>&1
rem Pass args through an env var: powershell.exe would otherwise eat -P, and --%% stops %%* expanding.
set "MJPLAY_ARGS=%*"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0mjplay.ps1"
exit /b %ERRORLEVEL%
