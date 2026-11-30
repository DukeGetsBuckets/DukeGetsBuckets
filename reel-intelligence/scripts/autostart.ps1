<#
.SYNOPSIS
  Start Reel Intelligence automatically when you sign in to Windows (Task Scheduler, current user only).
  Remove with:  Unregister-ScheduledTask -TaskName "Reel Intelligence" -Confirm:$false
#>
param([switch]$Lan)
$Root = Split-Path -Parent $PSScriptRoot
$argList = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Root\scripts\start.ps1`"" + $(if ($Lan) { " -Lan" } else { "" })
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $argList
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName "Reel Intelligence" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host "Reel Intelligence will start automatically at sign-in."
