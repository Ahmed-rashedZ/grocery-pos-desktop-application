@echo off
setlocal
cd /d "%~dp0"
if not exist dist\index.html (
 call npm ci || goto fail
 call npm run build || goto fail
)
py -3.12 -m venv .env || goto fail
.env\Scripts\python.exe -m pip install "pywebview>=6,<7" "pyinstaller>=6.11,<7" "qrcode[pil]==8.2" "cryptography>=44" || goto fail
for /f "delims=" %%i in ('powershell -NoProfile -Command "[Environment]::GetFolderPath('Desktop')"') do set "target=%%i\NIVO"
if not defined target goto fail
.env\Scripts\python.exe -m PyInstaller --noconfirm --clean --windowed --onefile --name NIVO --icon "assets\nivo-icon.ico" --add-data "dist\index.html;dist" --distpath "%target%" desktop.py || goto fail
echo Ready: %target%\NIVO.exe
explorer "%target%"
pause
exit /b 0
:fail
echo Build failed. Install Python 3.12 x64 with Python Launcher, check your internet connection and retry.
pause
exit /b 1
