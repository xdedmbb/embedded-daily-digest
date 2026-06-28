# 安装日报定时任务 — 每 30 分钟检查
# 右键 → 以管理员身份运行 PowerShell → 执行此脚本

$taskName = "ObsidianDailyDigest"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$scriptPath = Join-Path $scriptDir "daily-digest.js"
$nodePath = (Get-Command node -ErrorAction SilentlyContinue).Source

if (-not $nodePath) {
    Write-Host "[ERROR] node not found in PATH" -ForegroundColor Red
    pause
    exit 1
}

# 删除旧任务
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

# 创建新任务：登录时触发 + 每30分钟重复
$action = New-ScheduledTaskAction -Execute $nodePath -Argument "`"$scriptPath`""
$trigger = New-ScheduledTaskTrigger -AtLogon -RandomDelay (New-TimeSpan -Minutes 1)
$trigger.Repetition = (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 30) -RepetitionDuration ([TimeSpan]::MaxValue)).Repetition
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RunOnlyIfNetworkAvailable:$false
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force

Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host "  Task '$taskName' installed!" -ForegroundColor Green
Write-Host "  Runs every 30 min after login." -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green
Write-Host ""
Write-Host "Check logs: $scriptDir\digest.log"
Write-Host "Test now:   node `"$scriptPath`""
pause
