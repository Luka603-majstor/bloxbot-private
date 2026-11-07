@echo off
setlocal
cd /d "%~dp0"

if not defined LOCALAPPDATA (
  echo LOCALAPPDATA is not available; refusing to store generated assets in the project folder.
  exit /b 1
)

set "BLOXBOT_PYTHON_HOME=%LOCALAPPDATA%\BloxBot\asset-manager-python"
if not exist "%BLOXBOT_PYTHON_HOME%\Scripts\python.exe" (
  echo Run setup.bat first to install the local service dependencies.
  exit /b 1
)

for /f %%T in ('"%BLOXBOT_PYTHON_HOME%\Scripts\python.exe" -c "import secrets; print(secrets.token_urlsafe(32))"') do set "BLOXBOT_ASSET_TOKEN=%%T"
if not defined BLOXBOT_ASSET_TOKEN (
  echo Failed to create a local service token.
  exit /b 1
)

set "BLOXBOT_ASSET_HOME=%LOCALAPPDATA%\BloxBot\Adaptive"
if not exist "%BLOXBOT_ASSET_HOME%" mkdir "%BLOXBOT_ASSET_HOME%"
if errorlevel 1 exit /b 1

echo Starting the loopback-only Asset Manager at http://127.0.0.1:8765
echo Keep this window open while the service is in use.
"%BLOXBOT_PYTHON_HOME%\Scripts\python.exe" -m asset_manager
