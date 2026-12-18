@echo off
rem Bat tu cap nhat: moi lan dang nhap Windows se chay git pull an (khong hien cua so).
setlocal
for %%I in ("%~dp0..") do set "EXT=%%~fI"
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\yt-vietsub-update.vbs"
> "%VBS%" echo CreateObject("WScript.Shell").Run "git -C ""%EXT%"" pull --ff-only", 0, False
echo Da bat tu cap nhat cho: %EXT%
echo (file khoi dong: %VBS%)
pause
