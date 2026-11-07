@echo off
setlocal
cd /d "%~dp0"

if not defined LOCALAPPDATA (
  echo LOCALAPPDATA is not available; refusing to install Python dependencies.
  exit /b 1
)

set "BLOXBOT_PYTHON_HOME=%LOCALAPPDATA%\BloxBot\asset-manager-python"
if not exist "%BLOXBOT_PYTHON_HOME%\Scripts\python.exe" (
  if not exist "%BLOXBOT_PYTHON_HOME%" mkdir "%BLOXBOT_PYTHON_HOME%"
  if errorlevel 1 exit /b 1
  py -3.14 -m venv "%BLOXBOT_PYTHON_HOME%" 2>nul
  if errorlevel 1 python -m venv "%BLOXBOT_PYTHON_HOME%"
  if errorlevel 1 (
    echo Failed to create the Python virtual environment.
    exit /b 1
  )
)

"%BLOXBOT_PYTHON_HOME%\Scripts\python.exe" -m pip install --upgrade pip
if errorlevel 1 exit /b 1
"%BLOXBOT_PYTHON_HOME%\Scripts\python.exe" -m pip install -r "asset_manager\requirements.txt"
if errorlevel 1 (
  echo Python dependencies could not be installed. See the error above.
  exit /b 1
)

echo BloxBot local Asset Manager dependencies are ready for this Windows user.
