@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==============================
echo     棋类对战 一键启动
echo     中国象棋 + 五子棋
echo ==============================
echo.
node start.mjs %*
if errorlevel 1 (
  echo.
  echo 启动失败。请确认已安装 Node.js 并运行过 npm install。
  pause
)
