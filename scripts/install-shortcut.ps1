# Creates the "Jimo" shortcut on the desktop: it starts Jimo with no console window
# (scripts/Jimo.vbs) and uses Jimo's own icon (app/jimo.ico).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\install-shortcut.ps1
$root = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath("Desktop")
$link = Join-Path $desktop "Jimo.lnk"
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($link)
$s.TargetPath = Join-Path $env:WINDIR "System32\wscript.exe"
$s.Arguments = '"' + (Join-Path $root "scripts\Jimo.vbs") + '"'
$s.WorkingDirectory = $root
$s.IconLocation = (Join-Path $root "app\jimo.ico") + ",0"
$s.Description = "Start Jimo, the trench copilot"
$s.Save()
Write-Output "Shortcut created: $link"
