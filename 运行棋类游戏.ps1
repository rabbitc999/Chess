<#
.SYNOPSIS
    棋类对战 一键启动（PowerShell 版）
.DESCRIPTION
    等价于此目录下的 运行棋类游戏.bat / 运行棋类游戏.sh
    用法: .\运行棋类游戏.ps1 [传给 start.mjs 的参数...]
#>

# 保证中文输出在控制台正常显示
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# 切换到脚本所在目录（等价 bat 的 cd /d "%~dp0"）
Set-Location -LiteralPath $PSScriptRoot

Write-Host "=============================="
Write-Host "     棋类对战 一键启动"
Write-Host "     中国象棋 + 五子棋"
Write-Host "=============================="
Write-Host ""

# 启动程序，转发所有命令行参数（等价 bat 的 %* / sh 的 "$@"）
& node start.mjs @args

if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "启动失败。请确认已安装 Node.js 并运行过 npm install。"
    Read-Host "按回车键退出"
}
